import { describe, expect, it } from 'vitest';
import { GAP_SPEC_HEADER, parseGapSelect, parseSelectMatch, problemText, quoteGapSpec, readQuestionReply, type GapSpec } from '../../src/shared/answerReply';
import { GAP_SELECT_INSTRUCTION } from '../../src/shared/choiceHint';
import { buildQuoteRequest } from '../../src/shared/contextBuilder';
import type { Turn } from '../../src/shared/types';

// Five blanks in three groups. "0" (O3) is offered by two groups. B2 is already answered by the user.
const spec: GapSpec = {
  blanks: [
    { id: 'B1', options: ['O1', 'O2', 'O3'] },
    { id: 'B2', options: ['O1', 'O2', 'O3'], filled: 'O3' },
    { id: 'B3', options: ['O4', 'O5', 'O3'] },
    { id: 'B4', options: ['O3', 'O4', 'O5'] },
    { id: 'B5', options: ['O6', 'O7'] },
  ],
  options: [
    { id: 'O1', text: '50' }, { id: 'O2', text: '100' }, { id: 'O3', text: '0' },
    { id: 'O4', text: '1' }, { id: 'O5', text: '2' }, { id: 'O6', text: 'Venus' }, { id: 'O7', text: 'Mars' },
  ],
};
const passage = 'Water boils at [B1] degrees, and it freezes at [B2] degrees.\nPlanet | Moons\nMars | [B3]\nEarth | [B4]\nThe Red Planet is [B5].';
const quote = `${passage}\n\n${GAP_SPEC_HEADER}\n${JSON.stringify(spec)}`;

const reply = (blanks: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ blanks, ...extra });
const valid = [
  { blankId: 'B5', optionId: 'O7' },
  { blankId: 'B1', optionId: 'O2' },
  { blankId: 'B3', optionId: 'O5' },
  { blankId: 'B4', optionId: 'O4' },
];

function turn(answer: string, extra: Partial<Turn> = {}): Turn {
  return {
    turnId: 't1',
    kind: 'manual',
    quote: { text: quote, length: quote.length, hash: 'h', hiddenExcluded: false, template: 'custom', translateLang: 'русский', customInstruction: '', choiceHint: 'gapselect' },
    status: 'done',
    answer,
    startedAt: 0,
    ...extra,
  };
}

describe('the description of blanks in a quote', () => {
  it('is read back as sent', () => {
    expect(quoteGapSpec(quote)).toEqual(spec);
  });

  it('is refused when it is broken, names an unknown option, repeats a blank or an option, or fills a blank with a foreign option', () => {
    expect(quoteGapSpec(passage)).toBeNull();
    expect(quoteGapSpec(`${GAP_SPEC_HEADER}\n{"blanks":[`)).toBeNull();
    for (const blanks of [
      [{ id: 'B1', options: ['O9'] }],
      [spec.blanks[0], spec.blanks[0]],
      [{ id: 'B1', options: ['O1', 'O1'] }],
      [{ id: 'B1', options: ['O1'], filled: 'O2' }],
      [{ id: 'R1', options: ['O1'] }],
    ]) {
      expect(quoteGapSpec(`${GAP_SPEC_HEADER}\n${JSON.stringify({ ...spec, blanks })}`)).toBeNull();
    }
  });
});

describe('a reply for the blanks', () => {
  it('names one option for every empty blank, may repeat an option, and comes back in blank order', () => {
    expect(parseGapSelect(reply(valid), spec)).toEqual({
      ok: true,
      value: [{ blank: 'B1', option: 'O2' }, { blank: 'B3', option: 'O5' }, { blank: 'B4', option: 'O4' }, { blank: 'B5', option: 'O7' }],
    });
    // "0" is in the lists of B1 and B3: the same option may serve both.
    const twice = [{ blankId: 'B1', optionId: 'O3' }, { blankId: 'B3', optionId: 'O3' }, { blankId: 'B4', optionId: 'O4' }, { blankId: 'B5', optionId: 'O7' }];
    expect(parseGapSelect(reply(twice), spec).ok).toBe(true);
  });

  it('reports a model that lacks data, with its reason', () => {
    expect(parseGapSelect(reply(null, { reason: 'No data about moons' }), spec)).toEqual({ ok: false, problem: 'no_answer', detail: undefined, reason: 'No data about moons' });
  });

  it('refuses a reply that is not the JSON asked for', () => {
    const cases: Array<[string, string]> = [
      ['B1 is 100, B3 is 2.', 'ответ не является JSON-объектом'],
      [`Sure: ${reply(valid)}`, 'ответ не является JSON-объектом'],
      ['{"blanks":', 'ответ не является JSON-объектом'],
      [JSON.stringify({ selections: valid }), 'в JSON нет поля blanks'],
      ['{"blanks":{"B1":"O2"}}', 'blanks должен быть массивом'],
      [reply(['B1:O2']), 'элемент blanks не объект'],
      [reply([{ blankId: 'B1' }]), 'каждый элемент должен содержать только blankId и optionId'],
      [reply([{ blankId: 'B1', optionId: 'O2', selector: '#q1_p1' }]), 'каждый элемент должен содержать только blankId и optionId'],
      [reply([{ blankId: 'B1', value: '1' }]), 'каждый элемент должен содержать только blankId и optionId'],
    ];
    for (const [raw, detail] of cases) expect(parseGapSelect(raw, spec)).toMatchObject({ ok: false, problem: 'bad_format', detail });
  });

  it('refuses unknown, repeated, filled or missing blanks and options from another blank, without a partial answer', () => {
    const cases: Array<[unknown, string]> = [
      [[...valid, { blankId: 'B9', optionId: 'O1' }], 'пропуска B9 нет в вопросе'],
      [[...valid, { blankId: 'B1', optionId: 'O1' }], 'пропуск B1 указан дважды'],
      [[...valid, { blankId: 'B2', optionId: 'O3' }], 'пропуск B2 уже заполнен'],
      [valid.slice(1), 'не заполнены пропуски B5'],
      [[], 'не заполнены пропуски B1, B3, B4, B5'],
      // O7 (Mars) belongs to B5 only.
      [[{ blankId: 'B1', optionId: 'O7' }, ...valid.slice(2)], 'варианта O7 нет в списке пропуска B1'],
      [[{ blankId: 'B1', optionId: '1' }], 'варианта 1 нет в списке пропуска B1'],
      [[{ blankId: 'B1', optionId: '100' }], 'варианта 100 нет в списке пропуска B1'],
    ];
    for (const [blanks, detail] of cases) expect(parseGapSelect(reply(blanks), spec)).toMatchObject({ ok: false, problem: 'invalid_option', detail });
  });

  it('keeps the matching messages as they were', () => {
    const rows = { rows: [{ id: 'R1', text: 'x', options: ['O1'] }], options: [{ id: 'O1', text: 'Safety' }] };
    expect(parseSelectMatch('{"selections":[{"rowId":"R1","optionId":"O2"}]}', rows)).toMatchObject({ detail: 'варианта O2 нет в списке строки R1' });
    expect(parseSelectMatch('{"selections":[]}', rows)).toMatchObject({ detail: 'не заполнены строки R1' });
  });
});

describe('a finished missing words turn', () => {
  it('shows each blank with the chosen text', () => {
    expect(readQuestionReply(turn(reply(valid)))).toEqual({
      ok: true,
      value: {
        kind: 'gapselect',
        answers: [
          { blank: 'B1', option: 'O2', label: '100' },
          { blank: 'B3', option: 'O5', label: '2' },
          { blank: 'B4', option: 'O4', label: '1' },
          { blank: 'B5', option: 'O7', label: 'Mars' },
        ],
      },
    });
  });

  it('explains a broken reply and never parses a refusal or a cut reply', () => {
    const bad = readQuestionReply(turn(reply([{ blankId: 'B1', optionId: 'O7' }])));
    expect(bad).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(problemText(bad as { problem: 'invalid_option'; detail: string })).toContain('варианта O7 нет в списке пропуска B1');
    expect(readQuestionReply(turn(reply(valid), { refusal: true }))).toEqual({ ok: false, problem: 'refusal' });
    expect(readQuestionReply(turn(reply(valid), { truncated: true }))).toEqual({ ok: false, problem: 'truncated' });
  });
});

describe('the request for a missing words question', () => {
  it('uses the question instruction, the blanks schema and the course context', () => {
    const messages = buildQuoteRequest({ systemPrompt: 'reading', courseContext: 'Units are degrees Celsius.' }, turn(''), 'abcd');
    const user = String(messages[1]?.content);
    expect(user.startsWith(GAP_SELECT_INSTRUCTION)).toBe(true);
    expect(user).toContain('{"blanks":[{"blankId":"B1","optionId":"O2"}');
    expect(user).toContain('{"blanks":null,"reason":"чего не хватает"}');
    expect(user).toContain('Units are degrees Celsius.');
    expect(user).toContain(`<<<Q-abcd\n${quote}\nQ-abcd>>>`);
    expect(user).not.toMatch(/selector|value=/);
  });
});
