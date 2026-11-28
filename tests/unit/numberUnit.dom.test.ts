// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { questionTarget } from '../../src/content/fieldReply';
import { applyNumberUnit, readNumberUnit, sameNumberUnit, type NumberUnitQuestion } from '../../src/content/numberUnit';
import { quoteUnitSpec, UNIT_SPEC_HEADER } from '../../src/shared/answerReply';

const host = document.createElement('div');

beforeEach(() => {
  document.body.textContent = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});

type Options = {
  type?: string;
  display?: 'radio' | 'select';
  before?: boolean;
  value?: string;
  chosen?: string;
  text?: string;
};

/** A Moodle 4.5 numerical question with a separate unit control, as question/type/numerical/renderer.php prints it. */
function numberQuestion(slot: number, units: string[], { type = 'numerical', display = 'radio', before = false, value = '', chosen, text = 'A running track is 2.5 kilometres long. How long is the track?' }: Options = {}): string {
  const name = `q7:${slot}`;
  const box = `<input type="text" name="${name}_answer" id="${name}_answer" size="30" class="form-control d-inline"${value ? ` value="${value}"` : ''}>`;
  const unit = display === 'radio'
    ? `<span class="unitchoices">${units.map((label, index) => `<label for="${name}_unit_${index + 1}" class="unitchoice"><input type="radio" id="${name}_unit_${index + 1}" value="${label}" name="${name}_unit"${label === chosen ? ' checked' : ''}>${label}</label>`).join(' ')}</span>`
    : `<label class="accesshide" for="menu${name}_unit">Select one unit</label><select id="menu${name}_unit" class="select custom-select menu${name}_unit" name="${name}_unit"><option value="">Choose...</option>${units.map((label) => `<option value="${label}"${label === chosen ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
  return `<div id="question-7-${slot}" class="que ${type} deferredfeedback notyetanswered">
    <div class="info"><h3 class="no">Question <span class="qno">${slot}</span></h3><div class="state">Not yet answered</div>
      <div class="grade">Marked out of 1.00</div><div class="questionflag"><a href="#">Flag question</a></div></div>
    <div class="content"><div class="formulation clearfix"><h4 class="accesshide">Question text</h4>
      <input type="hidden" name="${name}_:sequencecheck" value="1">
      <div class="qtext"><div class="clearfix"><p>${text}</p></div></div>
      <div class="ablock d-flex flex-wrap align-items-center"><label for="${name}_answer">Answer: <span class="sr-only">Question ${slot}</span></label>
        <span class="answer">${before ? `${unit} ${box}` : `${box} ${unit}`}</span></div>
    </div></div>
  </div>`;
}

function render(...questions: string[]): HTMLFormElement {
  const form = document.createElement('form');
  form.id = 'responseform';
  // Test markup only; the extension never parses page HTML.
  form.innerHTML = `<nav id="quiz-nav">Quiz navigation <a href="#">Finish attempt ...</a></nav>${questions.join('')}<input type="submit" name="next" value="Next page">`;
  document.body.append(form);
  return form;
}

const el = <T extends Element = HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const box = (slot: number): HTMLInputElement => el(`#question-7-${slot} input[type="text"]`);
const radios = (slot: number): HTMLInputElement[] => Array.from(document.querySelectorAll<HTMLInputElement>(`#question-7-${slot} input[type="radio"]`));
const list = (slot: number): HTMLSelectElement => el(`#question-7-${slot} select`);

function read(slot: number): NumberUnitQuestion {
  const result = readNumberUnit(el(`#question-7-${slot}`), host);
  if ('error' in result) throw new Error(result.error);
  return result;
}

const errorOf = (slot: number): string => {
  const result = readNumberUnit(el(`#question-7-${slot}`), host);
  return 'error' in result ? result.error : '';
};

describe('reading a number with a separate unit', () => {
  it('sends the condition and the visible units with their IDs, and leaves out the quiz chrome', () => {
    render(numberQuestion(16, ['km', 'm', 'cm']), numberQuestion(17, ['€', '$'], { display: 'select', before: true, text: 'Three museum tickets cost 12 euros each.' }));
    const track = read(16);
    expect(track.box).toBe(box(16));
    expect(track.units.map(({ id, text, element }) => [id, text, element])).toEqual([['U1', 'km', radios(16)[0]], ['U2', 'm', radios(16)[1]], ['U3', 'cm', radios(16)[2]]]);
    const [condition, json] = track.text.split(`\n\n${UNIT_SPEC_HEADER}\n`);
    expect(condition).toBe('A running track is 2.5 kilometres long. How long is the track?');
    expect(JSON.parse(json ?? '')).toEqual({ units: [{ id: 'U1', text: 'km' }, { id: 'U2', text: 'm' }, { id: 'U3', text: 'cm' }], unitPosition: 'after' });
    expect(quoteUnitSpec(track.text)).toEqual(JSON.parse(json ?? ''));
    expect(track.text).not.toMatch(/Question 16|Not yet answered|Marked out|Flag question|Answer:|sequencecheck|museum|Finish attempt|Next page|Quiz navigation/);

    // A list before the box: the placeholder is not a unit, and the order of the options gives the IDs.
    const tickets = read(17);
    expect(tickets.unitPosition).toBe('before');
    expect(tickets.units.map(({ id, text }) => [id, text])).toEqual([['U1', '€'], ['U2', '$']]);
    expect(tickets.text).not.toMatch(/Choose|Select one unit|running track/);
    expect(quoteUnitSpec(tickets.text)).toEqual({ units: [{ id: 'U1', text: '€' }, { id: 'U2', text: '$' }], unitPosition: 'before' });
  });

  it('keeps a unit the user already chose and sends it as filled', () => {
    render(numberQuestion(1, ['km', 'm'], { chosen: 'm' }), numberQuestion(2, ['km', 'm'], { display: 'select', chosen: 'km' }));
    expect(read(1).filled).toBe('U2');
    expect(quoteUnitSpec(read(1).text)?.filled).toBe('U2');
    expect(read(2).filled).toBe('U1');
  });

  it('does not guess a unit for a number the user typed, and sends nothing for a complete answer', () => {
    render(numberQuestion(1, ['km', 'm'], { value: '2.5' }), numberQuestion(2, ['km', 'm'], { display: 'select', value: '2.5', chosen: 'km' }));
    expect(errorOf(1)).toBe('Число уже введено, а единица не выбрана. Выберите единицу сами или очистите поле');
    expect(errorOf(2)).toBe('Ответ уже введён. Измените его вручную');
  });

  it('refuses units it cannot tell apart and controls it cannot link to the box', () => {
    render(
      numberQuestion(1, ['km', 'KM']),
      numberQuestion(2, ['km', 'm'], { display: 'select' }),
      numberQuestion(3, ['km', 'm']),
      numberQuestion(4, ['km', 'm']),
      numberQuestion(5, ['km', 'm'], { display: 'select' }),
      numberQuestion(6, ['km', 'm']),
      numberQuestion(7, ['km', 'm']),
    );
    expect(errorOf(1)).toBe('Единица «KM» повторяется. Ответьте вручную');
    el('#question-7-2 option').remove();
    expect(errorOf(2)).toBe('В списке единиц нет пустого варианта «Выбрать». Ответьте вручную');
    // A unit radio that belongs to another question, a box with another name, or a second way to pick a unit.
    radios(3)[1]!.name = 'q7:99_unit';
    expect(errorOf(3)).toBe('Не удалось связать поле для числа с выбором единицы. Ответьте вручную');
    box(4).name = 'q7:4_other';
    expect(errorOf(4)).toBe('Не удалось связать поле для числа с выбором единицы. Ответьте вручную');
    el('#question-7-5 .answer').insertAdjacentHTML('beforeend', '<span class="unitchoices"><label><input type="radio" name="q7:5_unit" value="km">km</label></span>');
    expect(errorOf(5)).toBe('В вопросе несколько способов выбрать единицу. Ответьте вручную');
    el('#question-7-6 .answer').insertAdjacentHTML('beforeend', '<input type="text" name="q7:6_extra">');
    expect(errorOf(6)).toBe('В вопросе должно быть одно поле для числа. Ответьте вручную');
    radios(7)[0]!.disabled = true;
    expect(errorOf(7)).toBe('Часть единиц недоступна. Ответьте вручную');
  });

  it('reads the right question type, and a review page is read-only', () => {
    render(numberQuestion(1, ['km', 'm'], { type: 'calculated' }), numberQuestion(2, ['L', 'mL'], { type: 'calculatedsimple', display: 'select' }));
    expect(questionTarget(el('#question-7-1'))).toEqual({ kind: 'unit' });
    expect(questionTarget(el('#question-7-2'))).toEqual({ kind: 'unit' });
    box(1).readOnly = true;
    for (const radio of radios(1)) radio.disabled = true;
    expect(questionTarget(el('#question-7-1'))).toEqual({ kind: 'error', message: 'Вопрос открыт только для просмотра' });
  });
});

describe('filling a number with a separate unit', () => {
  function events(...targets: Element[]): string[] {
    const seen: string[] = [];
    for (const target of targets) {
      for (const type of ['input', 'change', 'click']) {
        target.addEventListener(type, (e) => seen.push(`${(e.target as HTMLInputElement).name}:${type}`));
      }
    }
    return seen;
  }

  it('writes the number and clicks the unit radio, with the events a user causes', () => {
    render(numberQuestion(16, ['km', 'm', 'cm']));
    const saved = read(16);
    const seen = events(box(16), ...radios(16));
    expect(applyNumberUnit(saved, { number: '2.5', unit: 'U1' }, host)).toEqual({ ok: true, keptUnit: false });
    expect(box(16).value).toBe('2.5');
    expect(radios(16).map(({ checked }) => checked)).toEqual([true, false, false]);
    expect(seen).toEqual(['q7:16_answer:input', 'q7:16_answer:change', 'q7:16_unit:click', 'q7:16_unit:input', 'q7:16_unit:change']);
  });

  it('stops before the unit when a handler of the box disables or hides the unit control', () => {
    const halfway = { ok: false, message: 'Страница изменила вопрос во время заполнения: число вписано, а единица не выбрана. Проверьте ответ' };
    const cases: Array<['select' | 'radio', (q: Element) => void]> = [
      ['select', (q) => { q.querySelector('select')!.disabled = true; }],
      ['select', (q) => { const s = q.querySelector('select')!; const f = document.createElement('fieldset'); s.before(f); f.append(s); f.disabled = true; }],
      ['radio', (q) => { q.querySelector<HTMLElement>('.unitchoices')!.hidden = true; }],
    ];
    for (const [display, change] of cases) {
      document.body.textContent = '';
      render(numberQuestion(18, ['km', 'm'], { display }));
      const saved = read(18);
      box(18).addEventListener('change', () => change(el('#question-7-18')));
      expect(applyNumberUnit(saved, { number: '2.5', unit: 'U1' }, host)).toEqual(halfway);
      expect(box(18).value).toBe('2.5');
      const unitChosen = display === 'select' ? list(18).selectedIndex > 0 : radios(18).some(({ checked }) => checked);
      expect(unitChosen).toBe(false);
    }
  });

  it('chooses the unit in a list before the box', () => {
    render(numberQuestion(17, ['€', '$'], { display: 'select', before: true }));
    const saved = read(17);
    const seen = events(box(17), list(17));
    expect(applyNumberUnit(saved, { number: '36', unit: 'U1' }, host)).toEqual({ ok: true, keptUnit: false });
    expect(box(17).value).toBe('36');
    expect(list(17).value).toBe('€');
    expect(seen).toEqual(['q7:17_answer:input', 'q7:17_answer:change', 'q7:17_unit:input', 'q7:17_unit:change']);
  });

  it('writes only the number next to the unit the user chose, and refuses another unit', () => {
    render(numberQuestion(1, ['km', 'm'], { display: 'select', chosen: 'm' }), numberQuestion(2, ['km', 'm'], { chosen: 'm' }));
    expect(applyNumberUnit(read(2), { number: '2.5', unit: 'U1' }, host)).toEqual({ ok: false, message: 'Ответ не подходит к вопросу' });
    expect(box(2).value).toBe('');
    expect(radios(2).map(({ checked }) => checked)).toEqual([false, true]);
    expect(applyNumberUnit(read(1), { number: '2500', unit: 'U2' }, host)).toEqual({ ok: true, keptUnit: true });
    expect([box(1).value, list(1).value]).toEqual(['2500', 'm']);
  });

  it('changes nothing for a number Moodle would not read or a unit the question does not have', () => {
    render(numberQuestion(1, ['km', 'm']));
    const saved = read(1);
    for (const answer of [{ number: '2,5', unit: 'U1' }, { number: '2.5 km', unit: 'U1' }, { number: '2.5', unit: 'U3' }]) {
      expect(applyNumberUnit(saved, answer, host)).toEqual({ ok: false, message: 'Ответ не подходит к вопросу' });
    }
    box(1).maxLength = 3;
    expect(applyNumberUnit(read(1), { number: '2500', unit: 'U2' }, host)).toEqual({ ok: false, message: 'Ответ не подходит к вопросу' });
    expect(box(1).value).toBe('');
    expect(radios(1).some(({ checked }) => checked)).toBe(false);
  });

  it('leaves the question alone when the user or the page changed it after FloatAI read it', () => {
    render(
      numberQuestion(1, ['km', 'm']), numberQuestion(2, ['km', 'm']), numberQuestion(3, ['km', 'm'], { display: 'select' }),
      numberQuestion(4, ['km', 'm']), numberQuestion(5, ['km', 'm']),
    );
    const changed = { ok: false, message: 'Вопрос или ответ на странице изменился' };
    const [one, two, three, four, five] = [1, 2, 3, 4, 5].map(read);
    // The user typed a number, picked a unit, or the page rebuilt the list, replaced a unit or the whole question.
    box(1).value = '3';
    expect(applyNumberUnit(one!, { number: '2.5', unit: 'U1' }, host)).toEqual(changed);
    expect(box(1).value).toBe('3');
    radios(2)[1]!.checked = true;
    expect(applyNumberUnit(two!, { number: '2.5', unit: 'U1' }, host)).toEqual(changed);
    list(3).append(new Option('mi', 'mi'));
    expect(applyNumberUnit(three!, { number: '2.5', unit: 'U1' }, host)).toEqual(changed);
    radios(4)[0]!.closest('label')!.replaceWith(radios(4)[0]!.closest('label')!.cloneNode(true));
    expect(applyNumberUnit(four!, { number: '2.5', unit: 'U1' }, host)).toEqual(changed);
    el('#question-7-5').remove();
    expect(applyNumberUnit(five!, { number: '2.5', unit: 'U1' }, host)).toEqual(changed);
    expect([box(2).value, box(3).value, box(4).value]).toEqual(['', '', '']);
    expect(sameNumberUnit(read(3), read(3))).toBe(true);
  });

  it('stops and says so when the page replaces the units while FloatAI writes the number', () => {
    render(numberQuestion(1, ['km', 'm']));
    const saved = read(1);
    box(1).addEventListener('input', () => {
      const group = el('#question-7-1 .unitchoices');
      group.replaceWith(group.cloneNode(true));
    });
    expect(applyNumberUnit(saved, { number: '2.5', unit: 'U1' }, host)).toEqual({
      ok: false, message: 'Страница изменила вопрос во время заполнения: число вписано, а единица не выбрана. Проверьте ответ',
    });
    expect(box(1).value).toBe('2.5');
    expect(radios(1).some(({ checked }) => checked)).toBe(false);
  });
});
