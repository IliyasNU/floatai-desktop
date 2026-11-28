// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FIELD_REPLY_CONTRACT, parseFieldAnswer, parseMixedField, problemTitle, quoteGroupSizes, readQuestionReply,
} from '../../src/shared/answerReply';
import { readFieldContext, writeFieldReply } from '../../src/content/fieldReply';
import type { QuoteInfo, Turn } from '../../src/shared/types';

beforeEach(() => {
  document.body.textContent = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});

const quote = (patch: Partial<QuoteInfo> = {}): QuoteInfo => ({
  text: 'What is the capital of France?', length: 30, hash: 'h', hiddenExcluded: false, template: 'custom',
  translateLang: 'русский', customInstruction: '', fieldReply: true, fieldAnswer: 'text', replyContract: FIELD_REPLY_CONTRACT, ...patch,
});
const turn = (answer: string, patch: Partial<Turn> = {}, q: Partial<QuoteInfo> = {}): Turn => ({
  turnId: 't', kind: 'manual', quote: quote(q), status: 'done', answer, startedAt: 1, ...patch,
});

describe('the reply contract of a question box', () => {
  it('reads each result state the same way for the chat and the page', () => {
    expect(readQuestionReply(turn('{"answer":"Paris"}'))).toEqual({ ok: true, value: { kind: 'field', text: 'Paris', choices: [], draft: false } });
    expect(readQuestionReply(turn('{"answer":null,"reason":"Missing data"}'))).toEqual({ ok: false, problem: 'no_answer', reason: 'Missing data', detail: undefined });
    expect(readQuestionReply(turn('{"answer":"Paris"}', { refusal: true }))).toMatchObject({ ok: false, problem: 'refusal' });
    expect(readQuestionReply(turn('{"answer":"Par', { truncated: true }))).toMatchObject({ ok: false, problem: 'truncated' });
    expect(readQuestionReply(turn('   '))).toMatchObject({ ok: false, problem: 'empty' });
    expect(readQuestionReply(turn('Paris'))).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(readQuestionReply(turn('{"answer":'))).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(readQuestionReply(turn('{"text":"Paris"}'))).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(readQuestionReply(turn('{"answer":["Paris"]}'))).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(readQuestionReply(turn('{"answer":"   "}'))).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(problemTitle('no_answer')).toBe('Модели не хватило данных');
  });

  it('accepts a task whose own answer is JSON, because the answer is a string inside the contract', () => {
    const answer = '{"answer":null,"reason":"x"}';
    expect(parseFieldAnswer(JSON.stringify({ answer }))).toEqual({ ok: true, value: answer });
    expect(parseFieldAnswer('```json\n{"answer":"[1, 2, 3]"}\n```')).toEqual({ ok: true, value: '[1, 2, 3]' });
    expect(parseFieldAnswer('{"answer":12.5}')).toEqual({ ok: true, value: '12.5' });
  });

  it('reads a turn saved before the contract as before, and a plain draft as its text', () => {
    expect(readQuestionReply(turn('Paris', {}, { replyContract: undefined }))).toMatchObject({ ok: true, value: { kind: 'field', text: 'Paris', draft: true } });
    expect(readQuestionReply(turn('Plain draft', {}, { fieldAnswer: undefined, replyContract: undefined })))
      .toMatchObject({ ok: true, value: { text: 'Plain draft', draft: true } });
  });

  it('checks a mixed reply against the groups of its quote', () => {
    const text = 'Task\n\nВарианты по группам:\nГруппа 1: Where?\n1. North\n2. South\n\nГруппа 2:\n1. Yes\n2. No\n3. Maybe';
    expect(quoteGroupSizes(text)).toEqual([2, 3]);
    expect(parseMixedField('{"text":"Go","choices":[2,3]}', [2, 3])).toEqual({ ok: true, value: { text: 'Go', choices: [2, 3] } });
    expect(parseMixedField('{"text":"Go","choices":[3,1]}', [2, 3])).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseMixedField('{"text":"Go","choices":[1]}', [2, 3])).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseMixedField('{"text":"Go","choices":[]}', [2, 3])).toMatchObject({ ok: false, problem: 'no_answer' });
    expect(parseMixedField('{"text":null,"choices":[],"reason":"No data"}', [2, 3])).toMatchObject({ ok: false, problem: 'no_answer', reason: 'No data' });
    expect(parseMixedField('Go south', [2, 3])).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(readQuestionReply(turn('{"text":"Go","choices":[1,1]}', {}, { text, fieldReply: 'mixed' })))
      .toEqual({ ok: true, value: { kind: 'field', text: 'Go', choices: [1, 1], draft: false } });
  });
});

describe('writing a checked reply into a box', () => {
  function moodleBox(type = 'text', max?: number): HTMLInputElement {
    document.body.innerHTML = `<div class="que shortanswer"><div class="qtext">Capital?</div>
      <input id="a" type="${type}"${max ? ` maxlength="${max}"` : ''}></div>`;
    return document.getElementById('a') as HTMLInputElement;
  }

  it('writes the answer of a no-answer reply nowhere: the page path only writes a parsed answer', () => {
    const field = moodleBox();
    const reply = readQuestionReply(turn('{"answer":null,"reason":"Missing data"}'));
    expect(reply?.ok).toBe(false);
    expect(field.value).toBe('');
  });

  it('keeps number validation, maxlength and the empty-box check', () => {
    const host = document.createElement('div');
    const number = moodleBox('number');
    expect(writeFieldReply(number, { text: 'twelve', choices: [] }, [], host).ok).toBe(false);
    expect(writeFieldReply(number, { text: '12,5', choices: [] }, [], host).ok).toBe(true);
    expect(number.value).toBe('12.5');
    expect(writeFieldReply(number, { text: '13', choices: [] }, [], host).ok).toBe(false);
    const short = moodleBox('text', 3);
    expect(writeFieldReply(short, { text: 'Paris', choices: [] }, [], host).ok).toBe(false);
    expect(short.value).toBe('');
  });

  it('writes a JSON answer that the task asked for as text', () => {
    const host = document.createElement('div');
    const field = moodleBox();
    const reply = readQuestionReply(turn(JSON.stringify({ answer: '{"x":1}' })));
    if (!reply?.ok || reply.value.kind !== 'field') throw new Error('not read');
    expect(writeFieldReply(field, reply.value, [], host).ok).toBe(true);
    expect(field.value).toBe('{"x":1}');
  });

  it('stops before a radio group that a handler of the box changed or disabled, and reports the partial fill', () => {
    const changes: Array<() => void> = [
      () => { (document.querySelector('input[value="n"]') as HTMLInputElement).checked = true; },
      () => { (document.querySelector('fieldset') as HTMLFieldSetElement).disabled = true; },
      () => { (document.querySelector('input[value="s"]') as HTMLInputElement).closest('label')!.hidden = true; },
    ];
    for (const change of changes) {
      document.body.innerHTML = `<div id="task"><fieldset><legend>Where?</legend>
        <label><input type="radio" name="g" value="n"> North</label><label><input type="radio" name="g" value="s"> South</label></fieldset>
        <textarea id="t"></textarea></div>`;
      const host = document.createElement('div');
      const field = document.getElementById('t') as HTMLTextAreaElement;
      const context = readFieldContext(field, host, 5000);
      field.addEventListener('change', change);
      expect(writeFieldReply(field, { text: 'Go', choices: [2] }, context.groups, host)).toEqual({ ok: false, done: 1, total: 2 });
      expect(field.value).toBe('Go');
      expect((document.querySelector('input[value="s"]') as HTMLInputElement).checked).toBe(false);
    }
  });

  it('a mixed reply needs one option per group read from the page', () => {
    document.body.innerHTML = `<fieldset><legend>Where?</legend>
      <label><input type="radio" name="g" value="n"> North</label><label><input type="radio" name="g" value="s"> South</label>
      <textarea id="t"></textarea></fieldset>`;
    const host = document.createElement('div');
    const field = document.getElementById('t') as HTMLTextAreaElement;
    const context = readFieldContext(field, host, 5000);
    expect(context.groups).toHaveLength(1);
    expect(quoteGroupSizes(context.text)).toEqual([2]);
    expect(writeFieldReply(field, { text: 'Go', choices: [] }, context.groups, host).ok).toBe(false);
    expect(writeFieldReply(field, { text: 'Go', choices: [2] }, context.groups, host).ok).toBe(true);
    expect((document.querySelector('input[value="s"]') as HTMLInputElement).checked).toBe(true);
  });
});
