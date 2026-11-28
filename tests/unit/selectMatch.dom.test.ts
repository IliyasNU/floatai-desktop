// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clickedQuestion, questionTarget, selectedQuestion } from '../../src/content/fieldReply';
import { isInteractive } from '../../src/content/questionClick';
import {
  applySelectMatch, isMatchQuestion, readSelectMatch, sameSelectMatch, type SelectMatchQuestion,
} from '../../src/content/selectMatch';
import { SELECT_SPEC_HEADER, quoteSelectSpec } from '../../src/shared/answerReply';

const host = document.createElement('div');

beforeEach(() => {
  document.body.textContent = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});

type Option = [value: string, label: string, attributes?: string];
type Row = { text: string; options?: Option[]; selected?: string };

const SCENARIOS = [
  'A manufacturing robot malfunctions, damaging the production line.',
  'A software bug causes a critical medical device to stop functioning unexpectedly.',
  'A power outage causes a server to shut down, resulting in data loss.',
  'A ransomware attack encrypts critical files and demands payment for decryption.',
  "An attacker gains unauthorized access to a bank's database to steal customer information.",
];
// Opaque values, as a shuffled Moodle attempt has: nothing about the answer can be read from them.
const CATEGORIES: Option[] = [['7', 'Safety'], ['3', 'Security']];

/** A Moodle 4.5 matching question as question/type/match/renderer.php prints it. */
function matchQuestion(id: string, rows: Row[], { type = 'match', placeholder = 'Choose...', condition = 'Read the following scenarios and categorize each one as either relating to Safety or relating to Security.', aria = true } = {}): string {
  const prefix = `q${id}`;
  const body = rows.map(({ text, options = CATEGORIES, selected = '0' }, key) => {
    const textId = `${prefix}_sub${key}_itemtext`;
    const describedBy = aria ? ` aria-describedby="${key === 0 ? `${prefix}_qtext ` : ''}${textId}"` : '';
    const list = [['0', placeholder] as Option, ...options].map(([value, label, attributes = '']) =>
      `<option value="${value}"${value === selected ? ' selected' : ''}${attributes ? ` ${attributes}` : ''}>${label}</option>`).join('');
    return `<tr class="r${key % 2}" role="presentation">
      <td class="text" id="${textId}" role="presentation"><p>${text}</p></td>
      <td class="control" role="presentation"><label class="accesshide" for="menu${prefix}_sub${key}">Answer ${key + 1}</label><select id="menu${prefix}_sub${key}" class="select custom-select ms-1" name="${prefix}_sub${key}"${describedBy}>${list}</select> </td>
    </tr>`;
  }).join('');
  return `<div class="que ${type} deferredfeedback notyetanswered" id="question-${id}">
    <div class="info"><h3 class="no">Question <span class="qno">${id}</span></h3><div class="state">Not yet answered</div>
      <div class="grade">Marked out of 1.00</div><div class="questionflag"><a href="#">Flag question</a></div></div>
    <div class="content"><div class="formulation clearfix">
      <h4 class="accesshide">Question text</h4>
      <input type="hidden" name="${prefix}_:sequencecheck" value="1">
      <div class="qtext" id="${prefix}_qtext"><p>${condition}</p></div>
      <div class="ablock"><table class="answer" role="presentation"><tbody role="presentation">${body}</tbody></table></div>
    </div></div>
  </div>`;
}

const scenarios = (selected: Record<number, string> = {}): Row[] => SCENARIOS.map((text, index) => ({ text, selected: selected[index] }));

function render(...questions: string[]): HTMLFormElement {
  const form = document.createElement('form');
  form.id = 'responseform';
  // Test markup only; the extension never parses page HTML.
  form.innerHTML = `<nav id="nav"><select id="jump"><option value="0">Choose...</option><option value="1">Page 2</option></select>
    <a href="#">Finish attempt ...</a></nav>${questions.join('')}<input type="submit" name="next" value="Next page">`;
  document.body.append(form);
  return form;
}

const el = <T extends Element = Element>(selector: string): T => document.querySelector<T>(selector)!;
const lists = (question: string): HTMLSelectElement[] => Array.from(document.querySelectorAll<HTMLSelectElement>(`${question} select`));
const values = (question: string): string[] => lists(question).map(({ value }) => value);

function read(question: string): SelectMatchQuestion {
  const result = readSelectMatch(el(question), host);
  if ('error' in result) throw new Error(result.error);
  return result;
}

const errorOf = (question: string): string => {
  const result = readSelectMatch(el(question), host);
  return 'error' in result ? result.error : '';
};

describe('telling a matching question from other lists', () => {
  it('fills Moodle matching questions and names other questions with lists', () => {
    render(
      matchQuestion('1', scenarios()),
      matchQuestion('2', scenarios(), { type: 'randomsamatch' }),
      `<div class="que gapselect" id="question-3"><div class="qtext"><p>Water boils at <span class="control"><select name="q3_p1"><option value="">&nbsp;</option><option value="1">100</option></select></span> degrees.</p></div></div>`,
      `<div class="que multianswer" id="question-4"><div class="qtext"><p>Pick <span class="subquestion"><select name="q4_sub1_answer"><option value=""></option><option value="0">red</option></select></span>.</p></div></div>`,
      `<div class="que numerical" id="question-5"><div class="qtext"><p>How long?</p></div><div class="ablock"><input type="text" id="length"><select name="q5_unit"><option>m</option><option>cm</option></select></div></div>`,
      `<div class="que plugin" id="question-6"><div class="qtext"><p>Choose a colour.</p></div><div class="ablock"><select><option>Red</option><option>Blue</option></select></div></div>`,
      `<div class="que shortanswer" id="question-7"><div class="qtext"><p>Capital of France?</p></div><div class="ablock"><input type="text" id="capital"></div></div>`,
    );
    expect(questionTarget(el('#question-1'))).toEqual({ kind: 'select' });
    expect(questionTarget(el('#question-2'))).toEqual({ kind: 'select' });
    // Lists inside the passage belong to the missing words adapter, never to the matching rows.
    expect(questionTarget(el('#question-3'))).toEqual({ kind: 'gapselect' });
    expect(questionTarget(el('#question-4'))).toEqual({ kind: 'cloze' });
    // A number with its own unit list goes to the number and unit adapter, never to the matching lists.
    expect(questionTarget(el('#question-5'))).toEqual({ kind: 'unit' });
    expect(questionTarget(el('#question-6'))).toEqual({ kind: 'error', message: 'FloatAI не знает этот тип вопроса Moodle («plugin»). Ответьте вручную' });
    expect(questionTarget(el('#question-7'))).toEqual({ kind: 'field', field: el('#capital') });
    // The type comes from Moodle's class on the question, not from a list alone.
    expect(isMatchQuestion(el('#question-7'))).toBe(false);
    expect(isMatchQuestion(el('#question-2'))).toBe(true);
  });

  it('does not guess when a matching question has an unexpected structure', () => {
    render(
      `<div class="que match" id="question-1"><div class="qtext"><p>Match the capital.</p></div><div class="ablock"><select><option value="0">Choose...</option><option value="1">Paris</option></select></div></div>`,
      `<div class="que match" id="question-2"><div class="qtext"><p>One.</p></div><div class="qtext"><p>Two.</p></div></div>`,
    );
    expect(errorOf('#question-1')).toBe('Не найдены строки вопроса на сопоставление. Ответьте вручную');
    expect(errorOf('#question-2')).toBe('Не удалось определить условие вопроса: структура неоднозначна. Ответьте вручную');
  });
});

describe('reading a matching question', () => {
  it('sends the condition and each row with its own list, and leaves out the quiz chrome and neighbouring questions', () => {
    render(matchQuestion('1', scenarios()), matchQuestion('2', [{ text: 'Paris', options: [['5', 'France'], ['9', 'Italy']] }]));
    const question = read('#question-1');
    expect(question.rows.map(({ id, text, filled }) => [id, text, filled])).toEqual(SCENARIOS.map((text, index) => [`R${index + 1}`, text, undefined]));
    expect(question.rows.map(({ select }) => select)).toEqual(lists('#question-1'));
    expect(question.options).toEqual([{ id: 'O1', text: 'Safety' }, { id: 'O2', text: 'Security' }]);
    const [condition, json] = question.text.split(`\n\n${SELECT_SPEC_HEADER}\n`);
    expect(condition).toBe('Read the following scenarios and categorize each one as either relating to Safety or relating to Security.');
    expect(JSON.parse(json ?? '')).toEqual(quoteSelectSpec(question.text));
    expect(quoteSelectSpec(question.text)?.rows[0]).toEqual({ id: 'R1', text: SCENARIOS[0], options: ['O1', 'O2'] });
    expect(question.text).not.toMatch(/Question 1|Not yet answered|Marked out|Flag question|Answer 1|Choose\.\.\.|Page 2|Finish attempt|Next page|Paris|France|sequencecheck|"7"|"3"/);
    expect(question.images).toEqual([]);
  });

  it('keeps option IDs tied to the option, not its position, when lists show options in another order', () => {
    render(matchQuestion('1', [
      { text: 'First', options: [['a91f', 'Safety'], ['0c2e', 'Security']] },
      { text: 'Second', options: [['0c2e', 'Security'], ['a91f', 'Safety']] },
      { text: 'Third', options: [['0c2e', 'Security'], ['a91f', 'Safety'], ['x', 'Privacy']] },
    ]));
    const question = read('#question-1');
    expect(question.options).toEqual([{ id: 'O1', text: 'Safety' }, { id: 'O2', text: 'Security' }, { id: 'O3', text: 'Privacy' }]);
    expect(quoteSelectSpec(question.text)?.rows.map(({ options }) => options)).toEqual([['O1', 'O2'], ['O2', 'O1'], ['O2', 'O1', 'O3']]);
    expect(question.rows[1]?.options.map(({ id, option }) => [id, option.value])).toEqual([['O2', '0c2e'], ['O1', 'a91f']]);
  });

  it('tells the placeholder by its markup and value in any language, and keeps filled rows as they are', () => {
    render(matchQuestion('1', scenarios({ 1: '3', 3: '7' }), { placeholder: 'Выбрать...' }));
    const question = read('#question-1');
    expect(question.rows.map(({ filled }) => filled)).toEqual([undefined, 'O2', undefined, 'O1', undefined]);
    expect(quoteSelectSpec(question.text)?.rows[1]).toEqual({ id: 'R2', text: SCENARIOS[1], options: ['O1', 'O2'], filled: 'O2' });
    expect(question.text).not.toContain('Выбрать');
  });

  it('treats an option with a placeholder-like label but a real value as a real option', () => {
    render(matchQuestion('1', [{ text: 'Pick the default', options: [['4', 'Choose...'], ['6', 'Other']] }]));
    expect(read('#question-1').options).toEqual([{ id: 'O1', text: 'Choose...' }, { id: 'O2', text: 'Other' }]);
  });

  it('leaves out hidden and disabled options', () => {
    render(matchQuestion('1', [{ text: 'Row', options: [['1', 'Safety'], ['2', 'Old', 'disabled'], ['4', 'Gone', 'hidden'], ['3', 'Security']] }]));
    expect(read('#question-1').options.map(({ text }) => text)).toEqual(['Safety', 'Security']);
  });

  it('refuses all filled, read-only, ambiguous or unlinked lists', () => {
    render(
      matchQuestion('1', scenarios({ 0: '7', 1: '7', 2: '3', 3: '3', 4: '3' })),
      matchQuestion('2', [{ text: 'Row', options: [['1', 'Safety'], ['2', 'safety']] }]),
      matchQuestion('3', [{ text: 'Row', options: [['1', 'Safety'], ['1', 'Security']] }]),
      matchQuestion('4', [{ text: 'Row', options: [['1', 'Safety'], ['2', 'Security']] }]),
      matchQuestion('5', [{ text: 'Row', selected: '2', options: [['1', 'Safety'], ['2', 'Security', 'disabled']] }]),
      matchQuestion('6', [{ text: 'One' }, { text: 'Two' }]),
      matchQuestion('7', [{ text: 'Row' }]),
    );
    expect(errorOf('#question-1')).toBe('Все списки уже заполнены. Измените ответ вручную');
    expect(errorOf('#question-2')).toBe('В списке строки 1 вариант «safety» повторяется. Ответьте вручную');
    expect(errorOf('#question-3')).toBe('Варианты в списке строки 1 неоднозначны. Ответьте вручную');
    el('#question-4 option').remove();
    expect(errorOf('#question-4')).toBe('В списке строки 1 нет пустого варианта «Выбрать». Ответьте вручную');
    expect(errorOf('#question-5')).toBe('В строке 1 выбран недоступный вариант. Ответьте вручную');
    // aria-describedby names the other row: the link between a list and its text is unclear.
    el('#menuq6_sub1').setAttribute('aria-describedby', 'q6_sub0_itemtext');
    expect(errorOf('#question-6')).toBe('Не удалось связать список с текстом строки. Ответьте вручную');
    el<HTMLSelectElement>('#question-7 select').disabled = true;
    expect(errorOf('#question-7')).toBe('Вопрос открыт только для просмотра');
  });

  it('links a list to its own row without aria-describedby, as older Moodle versions print it', () => {
    render(matchQuestion('1', scenarios(), { aria: false }));
    expect(read('#question-1').rows.map(({ cell }) => cell.id)).toEqual(SCENARIOS.map((_, key) => `q1_sub${key}_itemtext`));
  });

  it('numbers images of the condition first, then of the rows', () => {
    render(matchQuestion('1', [{ text: 'Sign <img src="data:image/png;base64,AAAA" alt="sign">' }, { text: 'Lock' }], { condition: 'What do the pictures show? <img src="data:image/png;base64,BBBB" alt="intro">' }));
    vi.spyOn(HTMLImageElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 10, height: 10 } as DOMRect);
    const question = read('#question-1');
    expect(question.images.map(({ element }) => element.alt)).toEqual(['intro', 'sign']);
    expect(question.text).toContain('What do the pictures show? [Изображение 1]');
    expect(quoteSelectSpec(question.text)?.rows[0]?.text).toBe('Sign [Изображение 2]');
  });
});

describe('naming the question', () => {
  it('takes a click on the condition or on a row text, but not on a list or its cell', () => {
    render(matchQuestion('1', scenarios()));
    const question = el('#question-1');
    expect(clickedQuestion(el('#q1_qtext p'))).toEqual({ kind: 'question', question });
    expect(clickedQuestion(el('#q1_sub2_itemtext p'))).toEqual({ kind: 'question', question });
    expect(clickedQuestion(el('#q1_sub2_itemtext'))).toEqual({ kind: 'question', question });
    expect(clickedQuestion(el('#question-1 td.control'))).toEqual({ kind: 'none' });
    expect(clickedQuestion(el('#question-1 .info .state'))).toEqual({ kind: 'none' });
    for (const control of ['#menuq1_sub0', '#menuq1_sub0 option', '#question-1 label.accesshide', '#question-1 .questionflag a']) {
      expect(isInteractive(el(control))).toBe(true);
    }
  });

  it('ignores row-like cells outside a matching question', () => {
    document.body.innerHTML = '<div class="que essay" id="q"><div class="qtext">Essay</div><table class="answer"><tr><td class="text" id="cell">Cell</td></tr></table></div>';
    expect(clickedQuestion(el('#cell'))).toEqual({ kind: 'none' });
  });

  it('takes a few selected words of one row', () => {
    render(matchQuestion('1', scenarios()), matchQuestion('2', scenarios()));
    const text = el('#q2_sub3_itemtext p').firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 18);
    expect(selectedQuestion(range)).toEqual({ kind: 'question', question: el('#question-2') });
  });
});

describe('choosing options on the page', () => {
  function watch(form: HTMLFormElement): string[] {
    const events: string[] = [];
    for (const type of ['input', 'change', 'submit']) {
      form.addEventListener(type, (event) => {
        if (type === 'submit') event.preventDefault();
        events.push(`${type}:${(event.target as Element).getAttribute('name') ?? (event.target as Element).id}`);
      });
    }
    return events;
  }

  const all = [
    { row: 'R1', option: 'O1' }, { row: 'R2', option: 'O1' }, { row: 'R3', option: 'O1' }, { row: 'R4', option: 'O2' }, { row: 'R5', option: 'O2' },
  ];

  it('fills only the empty lists with bubbling input and change events and touches nothing else', () => {
    const form = render(matchQuestion('1', scenarios({ 2: '3' })), matchQuestion('2', scenarios()));
    const events = watch(form);
    const question = read('#question-1');
    const result = applySelectMatch(question, all.filter(({ row }) => row !== 'R3'), host);
    expect(result).toEqual({ ok: true });
    expect(values('#question-1')).toEqual(['7', '7', '3', '3', '3']);
    expect(lists('#question-1').map((select) => select.options[select.selectedIndex]?.text)).toEqual(['Safety', 'Safety', 'Security', 'Security', 'Security']);
    expect(events).toEqual(['q1_sub0', 'q1_sub1', 'q1_sub3', 'q1_sub4'].flatMap((name) => [`input:${name}`, `change:${name}`]));
    expect(values('#question-2')).toEqual(['0', '0', '0', '0', '0']);
    expect(el<HTMLSelectElement>('#jump').value).toBe('0');
  });

  describe('checks each list again right before its own write', () => {
    const run = (change: (second: HTMLSelectElement, question: Element) => void) => {
      document.body.textContent = '';
      const form = render(matchQuestion('1', scenarios()));
      const question = read('#question-1');
      const [first, second] = lists('#question-1');
      first!.addEventListener('change', () => change(second!, el('#question-1')));
      const result = applySelectMatch(question, all, host);
      return { result, form, second: second! };
    };
    const partial = { ok: false, message: 'Страница изменила списки во время заполнения: выбрано 1 из 5. Проверьте ответ' };

    it('a handler of the first list disables the second: the second keeps its empty entry', () => {
      const { result, second } = run((s) => { s.disabled = true; });
      expect(result).toEqual(partial);
      expect(second.value).toBe('0');
      expect(values('#question-1')).toEqual(['7', '0', '0', '0', '0']);
    });

    it('a handler disables the fieldset around the second list', () => {
      const { result, second } = run((s) => {
        const fieldset = document.createElement('fieldset');
        s.parentElement!.insertBefore(fieldset, s);
        fieldset.append(s);
        fieldset.disabled = true;
      });
      expect(result).toEqual(partial);
      expect(second.value).toBe('0');
    });

    it('a handler hides the second list, moves it out of the question, or changes its planned option', () => {
      const changes: Array<(s: HTMLSelectElement) => void> = [
        (s) => { s.hidden = true; },
        (s) => { document.body.append(s); },
        (s) => { s.options[1]!.textContent = 'Security'; s.options[2]!.textContent = 'Safety'; },
        (s) => { s.options[1]!.value = '9'; },
        (s) => { s.value = '3'; },
      ];
      for (const change of changes) {
        const { result, second } = run(change);
        expect(result).toEqual(partial);
        expect(second.selectedIndex === 0 || second.value === '3').toBe(true);
      }
    });

    it('a list disabled before the first write stops the whole plan, so nothing changes', () => {
      render(matchQuestion('1', scenarios()));
      const question = read('#question-1');
      lists('#question-1')[3]!.closest('td')!.innerHTML += '';
      const target = lists('#question-1')[3]!;
      const fieldset = document.createElement('fieldset');
      target.before(fieldset); fieldset.append(target); fieldset.disabled = true;
      expect(applySelectMatch(question, all, host).ok).toBe(false);
      expect(values('#question-1')).toEqual(['0', '0', '0', '0', '0']);
    });
  });

  it('changes nothing when the user changed a list, the page replaced a list or its options, or the question is gone', () => {
    const cases: Array<(question: Element) => void> = [
      (question) => { question.querySelector('select')!.value = '3'; },
      (question) => {
        const select = question.querySelectorAll('select')[2]!;
        select.replaceWith(select.cloneNode(true));
      },
      (question) => {
        const select = question.querySelectorAll('select')[4]!;
        const option = select.options[1]!;
        option.replaceWith(option.cloneNode(true));
      },
      (question) => { question.querySelector('.qtext p')!.append(' Updated.'); },
      (question) => { question.remove(); },
    ];
    for (const change of cases) {
      document.body.textContent = '';
      render(matchQuestion('1', scenarios()));
      const question = read('#question-1');
      change(el('#question-1') ?? question.question);
      const before = lists('#question-1').map(({ value }) => value);
      expect(applySelectMatch(question, all, host)).toEqual({ ok: false, message: 'Вопрос или ответ на странице изменился' });
      expect(lists('#question-1').map(({ value }) => value)).toEqual(before);
    }
  });

  it('refuses selections that do not fit the question before it changes anything', () => {
    render(matchQuestion('1', scenarios({ 2: '3' })));
    const question = read('#question-1');
    for (const selections of [all, all.slice(1), [...all.slice(0, 2), { row: 'R4', option: 'O9' }, all[4]!]]) {
      expect(applySelectMatch(question, selections, host)).toEqual({ ok: false, message: 'Сопоставление не подходит к вопросу' });
      expect(values('#question-1')).toEqual(['0', '0', '3', '0', '0']);
    }
  });

  it('stops and does not report success when a page handler replaces a list while FloatAI fills the question', () => {
    const form = render(matchQuestion('1', scenarios()));
    const question = read('#question-1');
    form.addEventListener('change', (event) => {
      const select = event.target as HTMLSelectElement;
      if (select.name === 'q1_sub1') select.replaceWith(select.cloneNode(true));
    });
    expect(applySelectMatch(question, all, host)).toEqual({
      ok: false, message: 'Страница изменила списки во время заполнения: выбрано 1 из 5. Проверьте ответ',
    });
    expect(values('#question-1')).toEqual(['7', '0', '0', '0', '0']);
  });

  it('stops when a page handler sets another option', () => {
    const form = render(matchQuestion('1', scenarios()));
    const question = read('#question-1');
    form.addEventListener('change', (event) => {
      const select = event.target as HTMLSelectElement;
      if (select.name === 'q1_sub0') select.value = '0';
    });
    expect(applySelectMatch(question, all, host)).toEqual({ ok: false, message: 'Страница изменила список во время заполнения' });
    expect(values('#question-1')).toEqual(['0', '0', '0', '0', '0']);
  });

  it('compares a saved reading with the page', () => {
    render(matchQuestion('1', scenarios()));
    const saved = read('#question-1');
    expect(sameSelectMatch(saved, read('#question-1'))).toBe(true);
    lists('#question-1')[0]!.value = '7';
    expect(sameSelectMatch(saved, read('#question-1'))).toBe(false);
  });
});
