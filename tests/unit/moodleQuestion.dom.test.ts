// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clickedQuestion, questionTarget, selectedQuestion } from '../../src/content/fieldReply';
import { isInteractive } from '../../src/content/questionClick';

// jsdom has no layout: every element outside a `hidden` subtree gets one box.
beforeEach(() => {
  document.body.textContent = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});

/** One Moodle question: `.que` with its text in `.qtext` and the answer controls in `.answer`. */
function question(id: string, answer: string, text = `Question ${id} text`): string {
  return `<div class="que" id="${id}">
    <div class="info"><span class="qno">${id}</span> Not yet answered</div>
    <div class="qtext"><p>${text}</p></div>
    <div class="ablock"><div class="answer">${answer}</div></div>
  </div>`;
}

function render(...questions: string[]): void {
  const form = document.createElement('form');
  // Test markup only; the extension never parses page HTML.
  form.innerHTML = `<p id="outside">Quiz navigation</p>${questions.join('')}`;
  document.body.append(form);
}

const radio = (name: string, label: string, checked = false): string =>
  `<label><input type="radio" name="${name}"${checked ? ' checked' : ''}> ${label}</label>`;
const checkbox = (name: string, label: string, checked = false): string =>
  `<label><input type="checkbox" name="${name}"${checked ? ' checked' : ''}> ${label}</label>`;
// Moodle keeps a hidden, checked "Clear my choice" radio next to the options of a single-answer question.
const clearChoice = (name: string): string =>
  `<div class="qtype_multichoice_clearchoice sr-only" aria-hidden="true"><input type="radio" name="${name}" checked> Clear my choice</div>`;

const el = (selector: string): Element => document.querySelector(selector)!;

function rangeOver(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Range {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

const textOf = (selector: string): Text => el(selector).firstChild as Text;

describe('questionTarget', () => {
  it('finds the only empty text or number box', () => {
    render(question('q1', '<input type="text" id="a1">'), question('q2', '<input type="number" id="a2">'), question('q3', '<textarea id="a3"></textarea>'));
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'field', field: el('#a1') });
    expect(questionTarget(el('#q2'))).toEqual({ kind: 'field', field: el('#a2') });
    expect(questionTarget(el('#q3'))).toEqual({ kind: 'field', field: el('#a3') });
  });

  it('refuses a filled, read-only or second answer box', () => {
    render(
      question('q1', '<input type="text" value="Paris">'),
      question('q2', '<input type="text" readonly>'),
      question('q3', '<input type="text"> <input type="text">'),
    );
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'error', message: 'Поле ответа уже заполнено' });
    expect(questionTarget(el('#q2'))).toEqual({ kind: 'error', message: 'Поле ответа недоступно для вставки' });
    expect(questionTarget(el('#q3'))).toMatchObject({ kind: 'error', message: expect.stringContaining('несколько полей') });
  });

  it('takes one unanswered radio group and ignores the hidden clear choice', () => {
    render(question('q1', radio('q1:answer', 'a. Mars') + radio('q1:answer', 'b. Venus') + clearChoice('q1:answer')));
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'choice' });
  });

  it('leaves an answered radio question and several radio groups to the user', () => {
    render(
      question('q1', radio('q1:answer', 'a. Mars', true) + radio('q1:answer', 'b. Venus')),
      question('q2', radio('q2:color', 'Red') + radio('q2:color', 'Blue') + radio('q2:shape', 'Circle') + radio('q2:shape', 'Square')),
    );
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'error', message: 'Вариант уже выбран. Измените ответ вручную' });
    expect(questionTarget(el('#q2'))).toMatchObject({ kind: 'error', message: expect.stringContaining('несколько групп') });
  });

  it('takes unanswered checkboxes and refuses checked ones or a mix with radios', () => {
    render(
      question('q1', checkbox('c0', 'a. 2') + checkbox('c1', 'b. 4') + checkbox('c2', 'c. 5')),
      question('q2', checkbox('c0', 'a. 2', true) + checkbox('c1', 'b. 4')),
      question('q3', checkbox('c0', 'a. 2') + radio('r', 'Yes') + radio('r', 'No')),
    );
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'choice' });
    expect(questionTarget(el('#q2'))).toEqual({ kind: 'error', message: 'Вариант уже выбран. Измените ответ вручную' });
    expect(questionTarget(el('#q3'))).toEqual({ kind: 'error', message: 'В вопросе несколько типов вариантов' });
  });

  it('skips hidden and disabled controls', () => {
    render(
      question('q1', '<div hidden><input type="text"></div>'),
      question('q2', `${radio('q2:answer', 'a. Mars')}<label><input type="radio" name="q2:answer" disabled> b. Venus</label>`),
    );
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'unsupported' });
    expect(questionTarget(el('#q2'))).toEqual({ kind: 'unsupported' });
  });

  it('reports a question without a box or choices as unsupported, and names a list of an unknown question type', () => {
    render(question('q1', '<select><option>Red</option><option>Blue</option></select>'), question('q2', ''));
    expect(questionTarget(el('#q1'))).toEqual({ kind: 'error', message: 'FloatAI не знает этот тип вопроса с выпадающими списками. Ответьте вручную' });
    expect(questionTarget(el('#q2'))).toEqual({ kind: 'unsupported' });
  });
});

describe('selectedQuestion', () => {
  beforeEach(() => {
    render(question('q1', '<input type="text">', 'What is the capital of France?'), question('q2', '<input type="number">', 'Solve 3x + 5 = 20.'));
  });

  it('names the question under a few selected words', () => {
    const text = textOf('#q1 .qtext p');
    expect(selectedQuestion(rangeOver(text, 12, text, 19))).toEqual({ kind: 'question', question: el('#q1') });
  });

  it('ignores a triple click that ends at the start of the next question', () => {
    const range = document.createRange();
    range.selectNodeContents(el('#q1'));
    range.setEnd(textOf('#q2 .info span'), 0);
    expect(selectedQuestion(range)).toEqual({ kind: 'question', question: el('#q1') });
  });

  it('refuses a selection over two questions or beyond the question', () => {
    expect(selectedQuestion(rangeOver(textOf('#q1 .qtext p'), 0, textOf('#q2 .qtext p'), 5))).toMatchObject({
      kind: 'error', message: expect.stringContaining('несколько вопросов'),
    });
    expect(selectedQuestion(rangeOver(textOf('#outside'), 0, textOf('#q1 .qtext p'), 4))).toMatchObject({
      kind: 'error', message: expect.stringContaining('выходит за пределы вопроса'),
    });
  });

  it('returns none outside every question', () => {
    const text = textOf('#outside');
    expect(selectedQuestion(rangeOver(text, 0, text, 4))).toEqual({ kind: 'none' });
  });
});

describe('clickedQuestion', () => {
  it('names the question whose text was clicked', () => {
    render(question('q1', '<input type="text">', 'What is the <b id="word">capital</b> of France?'), question('q2', '<input type="number">'));
    expect(clickedQuestion(el('#word'))).toEqual({ kind: 'question', question: el('#q1') });
    expect(clickedQuestion(el('#q2 .qtext p'))).toEqual({ kind: 'question', question: el('#q2') });
  });

  it('returns none outside the question text', () => {
    render(question('q1', '<input type="text" id="a1">'));
    for (const selector of ['#outside', '#q1 .info', '#q1 .answer', '#a1']) expect(clickedQuestion(el(selector))).toEqual({ kind: 'none' });
    document.body.insertAdjacentHTML('beforeend', '<div class="qtext"><p id="loose">Not in a question</p></div>');
    expect(clickedQuestion(el('#loose'))).toEqual({ kind: 'none' });
  });

  it('refuses a question with several texts or a nested question', () => {
    render(
      `<div class="que" id="q1"><div class="qtext"><p id="first">Part one</p></div><div class="qtext"><p>Part two</p></div></div>`,
      `<div class="que" id="q2"><div class="qtext"><p id="outer">Outer text</p>${question('q3', '<input type="text">')}</div></div>`,
    );
    for (const selector of ['#first', '#outer', '#q3 .qtext p']) {
      expect(clickedQuestion(el(selector))).toMatchObject({ kind: 'error', message: expect.stringContaining('структура неоднозначна') });
    }
  });
});

describe('isInteractive', () => {
  it('treats links, buttons, controls, labels and widgets as the page’s own clicks', () => {
    document.body.innerHTML = `<div class="qtext">
      <p id="plain">Plain <b id="bold">text</b> <img id="picture" alt=""></p>
      <a href="#x"><span id="in-link">link</span></a> <button><span id="in-button">button</span></button>
      <label><span id="in-label">label</span></label> <input id="box"> <select id="list"><option>1</option></select>
      <span role="button" id="widget">widget</span> <span tabindex="0" id="focusable">formula</span>
      <span contenteditable="true" id="editable">edit</span> <details><summary id="summary">more</summary></details>
      <span tabindex="-1" id="script-focus">script focus</span> <a id="anchor">anchor without href</a>
      <span style="cursor: pointer" id="pointer">clickable</span>
    </div>`;
    for (const id of ['in-link', 'in-button', 'in-label', 'box', 'list', 'widget', 'focusable', 'editable', 'summary', 'pointer']) {
      expect(isInteractive(el(`#${id}`)), id).toBe(true);
    }
    for (const id of ['plain', 'bold', 'picture', 'script-focus', 'anchor']) expect(isInteractive(el(`#${id}`)), id).toBe(false);
  });
});
