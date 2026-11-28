import { describe, expect, it } from 'vitest';
import {
  parseSelectMatch, problemText, quoteSelectSpec, readQuestionReply, SELECT_SPEC_HEADER, type SelectSpec,
} from '../../src/shared/answerReply';
import { SELECT_MATCH_INSTRUCTION } from '../../src/shared/choiceHint';
import { buildQuoteRequest } from '../../src/shared/contextBuilder';
import type { Turn } from '../../src/shared/types';

// Five scenarios and two categories, like a "Safety or Security" exercise. R3 is already answered by the user.
const spec: SelectSpec = {
  rows: [
    { id: 'R1', text: 'A robot malfunctions and damages the production line.', options: ['O1', 'O2'] },
    { id: 'R2', text: 'A software bug stops a medical device.', options: ['O1', 'O2'] },
    { id: 'R3', text: 'A power outage shuts a server down.', options: ['O1', 'O2'], filled: 'O1' },
    { id: 'R4', text: 'Ransomware encrypts critical files.', options: ['O1', 'O2'] },
    { id: 'R5', text: 'An attacker reads a bank database.', options: ['O2', 'O1'] },
  ],
  options: [{ id: 'O1', text: 'Safety' }, { id: 'O2', text: 'Security' }],
};
const quote = `Categorize each scenario as Safety or Security.\n\n${SELECT_SPEC_HEADER}\n${JSON.stringify(spec)}`;

const reply = (selections: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ selections, ...extra });
const valid = [
  { rowId: 'R5', optionId: 'O2' },
  { rowId: 'R1', optionId: 'O1' },
  { rowId: 'R2', optionId: 'O1' },
  { rowId: 'R4', optionId: 'O2' },
];

function turn(answer: string, extra: Partial<Turn> = {}): Turn {
  return {
    turnId: 't1',
    kind: 'manual',
    quote: { text: quote, length: quote.length, hash: 'h', hiddenExcluded: false, template: 'custom', translateLang: 'русский', customInstruction: '', choiceHint: 'select' },
    status: 'done',
    answer,
    startedAt: 0,
    ...extra,
  };
}

describe('the description of rows and options in a quote', () => {
  it('is read back as sent', () => {
    expect(quoteSelectSpec(quote)).toEqual(spec);
  });

  it('is refused when it is broken or names an unknown option', () => {
    expect(quoteSelectSpec('Categorize each scenario.')).toBeNull();
    expect(quoteSelectSpec(`${SELECT_SPEC_HEADER}\n{"rows":[`)).toBeNull();
    const unknown = { ...spec, rows: [{ id: 'R1', text: 'x', options: ['O9'] }] };
    expect(quoteSelectSpec(`${SELECT_SPEC_HEADER}\n${JSON.stringify(unknown)}`)).toBeNull();
    const twice = { ...spec, rows: [spec.rows[0], spec.rows[0]] };
    expect(quoteSelectSpec(`${SELECT_SPEC_HEADER}\n${JSON.stringify(twice)}`)).toBeNull();
    const foreignFilled = { ...spec, rows: [{ id: 'R1', text: 'x', options: ['O1'], filled: 'O2' }] };
    expect(quoteSelectSpec(`${SELECT_SPEC_HEADER}\n${JSON.stringify(foreignFilled)}`)).toBeNull();
  });
});

describe('a reply with selections', () => {
  it('names one option for every empty row, may use one category several times, and comes back in row order', () => {
    expect(parseSelectMatch(reply(valid), spec)).toEqual({
      ok: true,
      value: [{ row: 'R1', option: 'O1' }, { row: 'R2', option: 'O1' }, { row: 'R4', option: 'O2' }, { row: 'R5', option: 'O2' }],
    });
    expect(parseSelectMatch(`\`\`\`json\n${reply(valid)}\n\`\`\``, spec).ok).toBe(true);
  });

  it('reports a model that lacks data, with its reason', () => {
    expect(parseSelectMatch(reply(null, { reason: 'No definition of Safety in the course' }), spec)).toEqual({
      ok: false, problem: 'no_answer', detail: undefined, reason: 'No definition of Safety in the course',
    });
    expect(parseSelectMatch(reply([], { reason: 'Not enough context' }), spec)).toMatchObject({ ok: false, problem: 'no_answer' });
  });

  it('refuses a reply that is not the JSON asked for', () => {
    const cases: Array<[string, string]> = [
      ['R1 is Safety, R2 is Safety.', 'ответ не является JSON-объектом'],
      [`Here you go: ${reply(valid)}`, 'ответ не является JSON-объектом'],
      ['{"selections":', 'ответ не является JSON-объектом'],
      ['{"answer":1}', 'в JSON нет поля selections'],
      ['{"selections":{"R1":"O1"}}', 'selections должен быть массивом'],
      [reply(['R1:O1']), 'элемент selections не объект'],
      [reply([{ rowId: 'R1' }]), 'каждый элемент должен содержать только rowId и optionId'],
      [reply([{ rowId: 'R1', optionId: 1 }]), 'каждый элемент должен содержать только rowId и optionId'],
      [reply([{ rowId: 'R1', optionId: 'O1', note: 'sure' }]), 'каждый элемент должен содержать только rowId и optionId'],
    ];
    for (const [raw, detail] of cases) expect(parseSelectMatch(raw, spec)).toMatchObject({ ok: false, problem: 'bad_format', detail });
  });

  it('refuses unknown, repeated, filled, missing rows and options outside the row list or the placeholder', () => {
    const cases: Array<[unknown, string]> = [
      [[...valid, { rowId: 'R9', optionId: 'O1' }], 'строки R9 нет в вопросе'],
      [[...valid, { rowId: 'R1', optionId: 'O2' }], 'строка R1 указана дважды'],
      [[...valid, { rowId: 'R3', optionId: 'O1' }], 'строка R3 уже заполнена'],
      [[...valid, { rowId: 'R3', optionId: 'O2' }], 'строка R3 уже заполнена'],
      [valid.slice(1), 'не заполнены строки R5'],
      [[], 'не заполнены строки R1, R2, R4, R5'],
      [[{ rowId: 'R1', optionId: 'O3' }], 'варианта O3 нет в списке строки R1'],
      [[{ rowId: 'R1', optionId: 'O0' }], 'варианта O0 нет в списке строки R1'],
      [[{ rowId: 'R1', optionId: 'Safety' }], 'варианта Safety нет в списке строки R1'],
      [[{ rowId: 'R1', optionId: '0' }], 'варианта 0 нет в списке строки R1'],
    ];
    for (const [selections, detail] of cases) {
      expect(parseSelectMatch(reply(selections), spec)).toMatchObject({ ok: false, problem: 'invalid_option', detail });
    }
    // An option of the question that this row's list does not offer.
    const narrow: SelectSpec = { ...spec, rows: [{ id: 'R1', text: 'x', options: ['O1'] }] };
    expect(parseSelectMatch(reply([{ rowId: 'R1', optionId: 'O2' }]), narrow)).toMatchObject({ problem: 'invalid_option', detail: 'варианта O2 нет в списке строки R1' });
  });
});

describe('a finished select turn', () => {
  it('shows each row text with the chosen option and no internal IDs', () => {
    const read = readQuestionReply(turn(reply(valid)));
    expect(read).toEqual({
      ok: true,
      value: {
        kind: 'select',
        selections: [
          { row: 'R1', option: 'O1', rowText: 'A robot malfunctions and damages the production line.', label: 'Safety' },
          { row: 'R2', option: 'O1', rowText: 'A software bug stops a medical device.', label: 'Safety' },
          { row: 'R4', option: 'O2', rowText: 'Ransomware encrypts critical files.', label: 'Security' },
          { row: 'R5', option: 'O2', rowText: 'An attacker reads a bank database.', label: 'Security' },
        ],
      },
    });
  });

  it('explains a broken reply in the chat and never parses a refusal', () => {
    const bad = readQuestionReply(turn(reply([{ rowId: 'R1', optionId: 'O7' }])));
    expect(bad).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(problemText(bad as { problem: 'invalid_option'; detail: string })).toContain('варианта O7 нет в списке строки R1');
    expect(readQuestionReply(turn(reply(valid), { refusal: true }))).toEqual({ ok: false, problem: 'refusal' });
    expect(readQuestionReply(turn(reply(valid), { truncated: true }))).toEqual({ ok: false, problem: 'truncated' });
  });
});

describe('the request for a matching question', () => {
  it('uses the question instruction, the select schema and the course context', () => {
    const messages = buildQuoteRequest({ systemPrompt: 'reading', courseContext: 'Safety: accidents. Security: attacks.' }, turn(''), 'abcd');
    const user = String(messages[1]?.content);
    expect(user.startsWith(SELECT_MATCH_INSTRUCTION)).toBe(true);
    expect(user).toContain('{"selections":[{"rowId":"R1","optionId":"O2"}');
    expect(user).toContain('{"selections":null,"reason":"чего не хватает"}');
    expect(user).toContain('Safety: accidents. Security: attacks.');
    expect(user).toContain(`<<<Q-abcd\n${quote}\nQ-abcd>>>`);
  });
});
