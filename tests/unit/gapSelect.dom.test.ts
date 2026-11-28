// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clickedQuestion, questionTarget, selectedQuestion } from '../../src/content/fieldReply';
import { applyGapSelect, readGapSelect, sameGapSelect, type GapSelectQuestion } from '../../src/content/gapSelect';
import { isInteractive } from '../../src/content/questionClick';
import { GAP_SPEC_HEADER, quoteGapSpec } from '../../src/shared/answerReply';

const host = document.createElement('div');

beforeEach(() => {
  document.body.textContent = '';
  document.body.id = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});

type Option = [value: string, label: string, attributes?: string];
type Blank = { group: number; options: Option[]; selected?: string };

/**
 * A Moodle 4.5 "Select missing words" question as question/type/gapselect/renderer.php prints it. `{N}` in the passage
 * stands for blank N. Option values are choice keys in a shuffled order and say nothing about the answer.
 */
function gapQuestion(id: string, passage: string, blanks: Blank[], { placeholder = '&nbsp;', type = 'gapselect' } = {}): string {
  const prefix = `q${id}`;
  const html = passage.replace(/\{(\d+)\}/g, (_, n: string) => {
    const { group, options, selected = '' } = blanks[Number(n) - 1]!;
    const list = [['', placeholder] as Option, ...options].map(([value, label, attributes = '']) =>
      `<option value="${value}"${value === selected ? ' selected="selected"' : ''}${attributes ? ` ${attributes}` : ''}>${label}</option>`).join('');
    return `<span class="control group${group}"><label class="sr-only" for="${prefix}_p${n}">Blank ${n} Question ${id}</label>` +
      `<select id="${prefix}_p${n}" class="custom-select place${n}" name="${prefix}:1_p${n}">${list}</select> </span>`;
  });
  return `<div class="que ${type} deferredfeedback notyetanswered" id="question-${id}">
    <div class="info"><h3 class="no">Question <span class="qno">${id}</span></h3><div class="state">Not yet answered</div>
      <div class="grade">Marked out of 1.00</div><div class="questionflag"><a href="#">Flag question</a></div></div>
    <div class="content"><div class="formulation clearfix">
      <h4 class="accesshide">Question text</h4>
      <input type="hidden" name="${prefix}:1_:sequencecheck" value="1">
      <div class="qtext">${html}</div>
    </div></div>
  </div>`;
}

// Three groups: temperatures, moon counts, planets. "0" is a choice in two groups. 50 and Venus are distractors.
const TEMPERATURES: Option[] = [['3', '50'], ['1', '100'], ['2', '0']];
const MOONS: Option[] = [['2', '1'], ['1', '2'], ['3', '0']];
const PLANETS: Option[] = [['2', 'Venus'], ['1', 'Mars']];
const PASSAGE = '<p>Water boils at {1} degrees Celsius at sea level, and it freezes at {2} degrees.</p>' +
  '<table><tbody><tr><th>Planet</th><th>Moons</th></tr><tr><td>Mars</td><td>{3}</td></tr><tr><td>Earth</td><td>{4}</td></tr></tbody></table>' +
  '<p>The Red Planet is {5}.</p>';
const science = (selected: Record<number, string> = {}): Blank[] => [
  { group: 1, options: TEMPERATURES, selected: selected[1] },
  { group: 1, options: TEMPERATURES, selected: selected[2] },
  // Moodle shows one order for a whole group; the reader must not depend on it.
  { group: 2, options: MOONS, selected: selected[3] },
  { group: 2, options: [MOONS[2]!, MOONS[0]!, MOONS[1]!], selected: selected[4] },
  { group: 3, options: PLANETS, selected: selected[5] },
];

function render(...questions: string[]): HTMLFormElement {
  const form = document.createElement('form');
  form.id = 'responseform';
  // Test markup only; the extension never parses page HTML.
  form.innerHTML = `<nav id="nav"><select id="jump"><option value="">Jump to...</option><option value="1">Page 2</option></select>
    <a href="#">Finish attempt ...</a></nav>${questions.join('')}<input type="submit" name="next" value="Next page">`;
  document.body.append(form);
  return form;
}

const el = <T extends Element = Element>(selector: string): T => document.querySelector<T>(selector)!;
const lists = (question: string): HTMLSelectElement[] => Array.from(document.querySelectorAll<HTMLSelectElement>(`${question} select`));
const values = (question: string): string[] => lists(question).map(({ value }) => value);

function read(question: string): GapSelectQuestion {
  const result = readGapSelect(el(question), host);
  if ('error' in result) throw new Error(result.error);
  return result;
}

const errorOf = (question: string): string => {
  const result = readGapSelect(el(question), host);
  return 'error' in result ? result.error : '';
};

describe('reading a missing words question', () => {
  it('keeps paragraphs and table rows readable with a label in place of each blank', () => {
    render(gapQuestion('1', PASSAGE, science()));
    const question = read('#question-1');
    const [passage, json] = question.text.split(`\n\n${GAP_SPEC_HEADER}\n`);
    expect(passage).toBe('Water boils at [B1] degrees Celsius at sea level, and it freezes at [B2] degrees.\n' +
      'Planet | Moons\nMars | [B3]\nEarth | [B4]\nThe Red Planet is [B5].');
    expect(JSON.parse(json ?? '')).toEqual(quoteGapSpec(question.text));
    expect(question.blanks.map(({ id, select }) => [id, select])).toEqual(lists('#question-1').map((select, index) => [`B${index + 1}`, select]));
    expect(question.hiddenExcluded).toBe(false);
  });

  it('gives each text one ID across groups and shuffled lists, and lists only the options of each blank', () => {
    render(gapQuestion('1', PASSAGE, science()));
    const question = read('#question-1');
    expect(question.options).toEqual([
      { id: 'O1', text: '50' }, { id: 'O2', text: '100' }, { id: 'O3', text: '0' },
      { id: 'O4', text: '1' }, { id: 'O5', text: '2' }, { id: 'O6', text: 'Venus' }, { id: 'O7', text: 'Mars' },
    ]);
    expect(quoteGapSpec(question.text)?.blanks).toEqual([
      { id: 'B1', options: ['O1', 'O2', 'O3'] },
      { id: 'B2', options: ['O1', 'O2', 'O3'] },
      { id: 'B3', options: ['O4', 'O5', 'O3'] },
      { id: 'B4', options: ['O3', 'O4', 'O5'] },
      { id: 'B5', options: ['O6', 'O7'] },
    ]);
    // The same text in two groups is two different options on the page; each blank maps to its own one.
    expect(question.blanks[0]!.options.find(({ id }) => id === 'O3')!.option.value).toBe('2');
    expect(question.blanks[2]!.options.find(({ id }) => id === 'O3')!.option.value).toBe('3');
  });

  it('leaves out the quiz chrome, the hidden blank labels, the empty entry, navigation and other questions', () => {
    render(gapQuestion('1', PASSAGE, science()), gapQuestion('2', '<p>The capital of Italy is {1}.</p>', [{ group: 1, options: [['1', 'Rome'], ['2', 'Paris']] }]));
    const { text } = read('#question-1');
    expect(text).not.toMatch(/Question 1|Not yet answered|Marked out|Flag question|Blank 1|Jump to|Page 2|Finish attempt|Next page|Italy|Rome|sequencecheck|&nbsp;/);
    expect(text).not.toMatch(/"value"|"3"/);
  });

  it('tells the empty entry by its place and value in any language, and keeps blanks the user filled', () => {
    render(gapQuestion('1', PASSAGE, science({ 2: '2', 5: '1' }), { placeholder: 'Выберите...' }));
    const question = read('#question-1');
    expect(question.blanks.map(({ filled }) => filled)).toEqual([undefined, 'O3', undefined, undefined, 'O7']);
    expect(quoteGapSpec(question.text)?.blanks[1]).toEqual({ id: 'B2', options: ['O1', 'O2', 'O3'], filled: 'O3' });
    expect(question.text).not.toContain('Выберите');
  });

  it('leaves out hidden and disabled options', () => {
    render(gapQuestion('1', '<p>Pick {1}.</p>', [{ group: 1, options: [['1', 'Red'], ['2', 'Old', 'disabled'], ['3', 'Gone', 'hidden'], ['4', 'Blue']] }]));
    expect(read('#question-1').options.map(({ text }) => text)).toEqual(['Red', 'Blue']);
  });

  it('refuses all filled, ambiguous, misplaced or unclear blanks', () => {
    render(
      gapQuestion('1', '<p>A {1} and {2}.</p>', [{ group: 1, options: [['1', 'x'], ['2', 'y']], selected: '1' }, { group: 1, options: [['1', 'x'], ['2', 'y']], selected: '2' }]),
      gapQuestion('2', '<p>A {1}.</p>', [{ group: 1, options: [['1', 'Red'], ['2', 'red']] }]),
      gapQuestion('3', '<p>A {1}.</p>', [{ group: 1, options: [['1', 'Red'], ['2', 'Blue']] }]),
      gapQuestion('4', '<p>See [B1] below: {1}.</p>', [{ group: 1, options: [['1', 'Red'], ['2', 'Blue']] }]),
      `<div class="que gapselect" id="question-5"><div class="qtext"><p>Pick one.</p></div><div class="ablock"><select><option value=""></option><option value="1">Red</option></select></div></div>`,
      `<div class="que gapselect" id="question-6"><div class="qtext"><p>Pick <select><option value=""></option><option value="1">Red</option></select>.</p></div></div>`,
    );
    expect(errorOf('#question-1')).toBe('Все пропуски уже заполнены. Измените ответ вручную');
    expect(errorOf('#question-2')).toBe('В списке пропуска 1 вариант «red» повторяется. Ответьте вручную');
    el('#question-3 option').remove();
    expect(errorOf('#question-3')).toBe('В списке пропуска 1 нет пустого варианта «Выбрать». Ответьте вручную');
    expect(errorOf('#question-4')).toBe('В тексте вопроса уже есть метки вида [B1]. Ответьте вручную');
    expect(errorOf('#question-5')).toBe('В вопросе есть списки вне текста с пропусками. Ответьте вручную');
    expect(errorOf('#question-6')).toBe('Не удалось прочитать пропуски вопроса. Ответьте вручную');
  });

  it('treats a review page or locked lists as read-only, and does not handle Cloze lists', () => {
    render(
      gapQuestion('1', PASSAGE, science()),
      gapQuestion('2', '<p>The capital of France is {1}.</p>', [{ group: 1, options: [['1', 'Paris'], ['2', 'Rome']] }], { type: 'multianswer' }),
    );
    expect(questionTarget(el('#question-1'))).toEqual({ kind: 'gapselect' });
    expect(questionTarget(el('#question-2'))).toEqual({ kind: 'cloze' });
    for (const select of lists('#question-1')) select.disabled = true;
    expect(questionTarget(el('#question-1'))).toEqual({ kind: 'error', message: 'Вопрос открыт только для просмотра' });
    for (const select of lists('#question-1')) select.disabled = false;
    document.body.id = 'page-mod-quiz-review';
    expect(questionTarget(el('#question-1'))).toEqual({ kind: 'error', message: 'Вопрос открыт только для просмотра' });
  });
});

describe('naming the question', () => {
  it('takes a click on the passage or a few selected words, but a click on a list stays the user’s', () => {
    render(gapQuestion('1', PASSAGE, science()), gapQuestion('2', '<p>The capital of Italy is {1}.</p>', [{ group: 1, options: [['1', 'Rome']] }]));
    const question = el('#question-1');
    expect(clickedQuestion(el('#question-1 .qtext p'))).toEqual({ kind: 'question', question });
    expect(clickedQuestion(el('#question-1 .qtext td'))).toEqual({ kind: 'question', question });
    for (const control of ['#q1_p1', '#q1_p1 option', '#question-1 label.sr-only']) expect(isInteractive(el(control))).toBe(true);
    const words = el('#question-1 .qtext p').firstChild as Text;
    const range = document.createRange();
    range.setStart(words, 0);
    range.setEnd(words, 11);
    expect(selectedQuestion(range)).toEqual({ kind: 'question', question });
  });
});

describe('choosing options in the blanks', () => {
  function watch(form: HTMLFormElement): string[] {
    const events: string[] = [];
    for (const type of ['input', 'change', 'submit']) {
      form.addEventListener(type, (event) => {
        if (type === 'submit') event.preventDefault();
        events.push(`${type}:${(event.target as Element).id}`);
      });
    }
    return events;
  }

  const answers = [
    { blank: 'B1', option: 'O2' }, { blank: 'B3', option: 'O5' }, { blank: 'B4', option: 'O4' }, { blank: 'B5', option: 'O7' },
  ];

  it('fills only the empty blanks with bubbling events and leaves the user’s blank, other questions and the navigation alone', () => {
    const form = render(gapQuestion('1', PASSAGE, science({ 2: '2' })), gapQuestion('2', '<p>The capital of Italy is {1}.</p>', [{ group: 1, options: [['1', 'Rome']] }]));
    const events = watch(form);
    const question = read('#question-1');
    expect(applyGapSelect(question, answers, host)).toEqual({ ok: true });
    expect(values('#question-1')).toEqual(['1', '2', '1', '2', '1']);
    expect(lists('#question-1').map((select) => select.options[select.selectedIndex]?.text)).toEqual(['100', '0', '2', '1', 'Mars']);
    expect(events).toEqual(['q1_p1', 'q1_p3', 'q1_p4', 'q1_p5'].flatMap((id) => [`input:${id}`, `change:${id}`]));
    expect(values('#question-2')).toEqual(['']);
    expect(el<HTMLSelectElement>('#jump').value).toBe('');
  });

  it('lets one option fill several blanks when their lists offer it', () => {
    render(gapQuestion('1', '<p>{1} and {2} are both primary colours.</p>', [
      { group: 1, options: [['1', 'Red'], ['2', 'Green']] }, { group: 1, options: [['1', 'Red'], ['2', 'Green']] },
    ]));
    expect(applyGapSelect(read('#question-1'), [{ blank: 'B1', option: 'O1' }, { blank: 'B2', option: 'O1' }], host)).toEqual({ ok: true });
    expect(values('#question-1')).toEqual(['1', '1']);
  });

  it('changes nothing when the user changed a blank, or the page replaced a list, removed an option or changed the passage', () => {
    const cases: Array<(question: Element) => void> = [
      (question) => { question.querySelector('select')!.value = '3'; },
      (question) => {
        const select = question.querySelectorAll('select')[2]!;
        select.replaceWith(select.cloneNode(true));
      },
      (question) => { question.querySelectorAll('select')[4]!.options[1]!.remove(); },
      (question) => { question.querySelector('.qtext p')!.append(' Updated.'); },
      (question) => { question.remove(); },
    ];
    for (const change of cases) {
      document.body.textContent = '';
      render(gapQuestion('1', PASSAGE, science()));
      const question = read('#question-1');
      change(el('#question-1') ?? question.question);
      const before = values('#question-1');
      expect(applyGapSelect(question, [...answers, { blank: 'B2', option: 'O3' }], host)).toEqual({ ok: false, message: 'Вопрос или ответ на странице изменился' });
      expect(values('#question-1')).toEqual(before);
    }
  });

  it('refuses answers that do not fit the blanks before it changes anything', () => {
    render(gapQuestion('1', PASSAGE, science({ 2: '2' })));
    const question = read('#question-1');
    const cases = [
      answers.slice(1),
      [...answers, { blank: 'B2', option: 'O1' }],
      [...answers.slice(0, 3), { blank: 'B5', option: 'O1' }],
      [...answers, { blank: 'B1', option: 'O2' }],
    ];
    for (const selections of cases) {
      expect(applyGapSelect(question, selections, host)).toEqual({ ok: false, message: 'Ответ не подходит к пропускам вопроса' });
      expect(values('#question-1')).toEqual(['', '2', '', '', '']);
    }
  });

  it('stops, reports a partial fill and undoes nothing when a page handler replaces a list while FloatAI fills', () => {
    const form = render(gapQuestion('1', PASSAGE, science({ 2: '2' })));
    const question = read('#question-1');
    form.addEventListener('change', (event) => {
      const select = event.target as HTMLSelectElement;
      if (select.id === 'q1_p3') select.replaceWith(select.cloneNode(true));
    });
    expect(applyGapSelect(question, answers, host)).toEqual({
      ok: false, message: 'Страница изменила списки во время заполнения: выбрано 1 из 4. Проверьте ответ',
    });
    expect(values('#question-1')).toEqual(['1', '2', '', '', '']);
  });

  it('stops before a list that a handler of an earlier list disabled, with its fieldset or itself', () => {
    for (const disable of [(s: HTMLSelectElement) => { s.disabled = true; }, (s: HTMLSelectElement) => {
      const fieldset = document.createElement('fieldset'); s.before(fieldset); fieldset.append(s); fieldset.disabled = true;
    }]) {
      const form = render(gapQuestion('1', PASSAGE, science({ 2: '2' })));
      const question = read('#question-1');
      form.addEventListener('change', (event) => {
        if ((event.target as HTMLSelectElement).id === 'q1_p1') disable(el<HTMLSelectElement>('#q1_p3'));
      });
      expect(applyGapSelect(question, answers, host)).toEqual({
        ok: false, message: 'Страница изменила списки во время заполнения: выбрано 1 из 4. Проверьте ответ',
      });
      expect(el<HTMLSelectElement>('#q1_p3').value).toBe('');
      document.body.textContent = '';
    }
  });

  it('compares a saved reading with the page', () => {
    render(gapQuestion('1', PASSAGE, science()));
    const saved = read('#question-1');
    expect(sameGapSelect(saved, read('#question-1'))).toBe(true);
    lists('#question-1')[0]!.value = '1';
    expect(sameGapSelect(saved, read('#question-1'))).toBe(false);
  });
});
