import { describe, expect, it } from 'vitest';
import {
  numberWithUnit, parseNumberUnit, problemText, quoteUnitSpec, readQuestionReply, UNIT_SPEC_HEADER, type UnitSpec,
} from '../../src/shared/answerReply';
import { UNIT_INSTRUCTION } from '../../src/shared/choiceHint';
import { buildQuoteRequest } from '../../src/shared/contextBuilder';
import type { Turn } from '../../src/shared/types';

const spec: UnitSpec = { units: [{ id: 'U1', text: 'km' }, { id: 'U2', text: 'm' }, { id: 'U3', text: 'cm' }], unitPosition: 'after' };
const quoteOf = (value: UnitSpec): string => `A running track is 2.5 kilometres long. How long is the track?\n\n${UNIT_SPEC_HEADER}\n${JSON.stringify(value)}`;

function turn(answer: string, extra: Partial<Turn> = {}, value = spec): Turn {
  const text = quoteOf(value);
  return {
    turnId: 't1',
    kind: 'manual',
    quote: { text, length: text.length, hash: 'h', hiddenExcluded: false, template: 'custom', translateLang: 'русский', customInstruction: '', choiceHint: 'unit' },
    status: 'done',
    answer,
    startedAt: 0,
    ...extra,
  };
}

describe('the list of units in a quote', () => {
  it('reads back the units, their position and the unit the user chose', () => {
    expect(quoteUnitSpec(quoteOf(spec))).toEqual(spec);
    const filled: UnitSpec = { ...spec, unitPosition: 'before', filled: 'U2' };
    expect(quoteUnitSpec(quoteOf(filled))).toEqual(filled);
  });

  it('refuses a list it did not build', () => {
    expect(quoteUnitSpec('A question without units')).toBeNull();
    expect(quoteUnitSpec(quoteOf({ ...spec, units: [] }))).toBeNull();
    expect(quoteUnitSpec(quoteOf({ ...spec, units: [{ id: 'U1', text: 'km' }, { id: 'U1', text: 'm' }] }))).toBeNull();
    expect(quoteUnitSpec(quoteOf({ ...spec, units: [{ id: 'X1', text: 'km' }] }))).toBeNull();
    expect(quoteUnitSpec(quoteOf({ ...spec, filled: 'U9' }))).toBeNull();
    expect(quoteUnitSpec(quoteOf({ ...spec, unitPosition: 'left' as never }))).toBeNull();
  });
});

describe('a reply with a number and a unit', () => {
  const parse = (value: unknown, unitSpec = spec) => parseNumberUnit(JSON.stringify(value), unitSpec);

  it('takes a plain number as a string or a JSON number, with a sign, decimals or an exponent', () => {
    expect(parse({ number: '2.5', unitId: 'U1' })).toEqual({ ok: true, value: { number: '2.5', unit: 'U1' } });
    expect(parse({ number: 2500, unitId: 'U2' })).toEqual({ ok: true, value: { number: '2500', unit: 'U2' } });
    expect(parse({ number: '-0.75', unitId: 'U3' })).toEqual({ ok: true, value: { number: '-0.75', unit: 'U3' } });
    expect(parse({ number: '−4', unitId: 'U3' })).toEqual({ ok: true, value: { number: '-4', unit: 'U3' } });
    expect(parse({ number: ' 2.5e5 ', unitId: 'U3' })).toEqual({ ok: true, value: { number: '2.5e5', unit: 'U3' } });
    expect(parse({ number: 1.5e-7, unitId: 'U1' })).toEqual({ ok: true, value: { number: '1.5e-7', unit: 'U1' } });
    expect(parse({ number: '.5', unitId: 'U1', reason: 'half a kilometre' })).toEqual({ ok: true, value: { number: '.5', unit: 'U1' } });
    expect(parseNumberUnit('```json\n{"number":"2.5","unitId":"U1"}\n```', spec)).toEqual({ ok: true, value: { number: '2.5', unit: 'U1' } });
  });

  it('refuses anything that is not one plain number, before the page changes', () => {
    for (const number of ['2,5', '1,250', '2.5 km', '$5', '1 000', '2.', '', 'about 2', '0x10', 'Infinity', '1e', '1'.repeat(41)]) {
      expect(parse({ number, unitId: 'U1' })).toMatchObject({ ok: false, problem: 'bad_format' });
    }
    expect(parse({ number: true, unitId: 'U1' })).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parse({ number: ['2.5'], unitId: 'U1' })).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseNumberUnit('The track is {"number":"2.5","unitId":"U1"}', spec)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseNumberUnit('2.5 km', spec)).toMatchObject({ ok: false, problem: 'bad_format' });
  });

  it('needs a unit from the question’s own list, and only the known keys', () => {
    expect(parse({ number: '2.5' })).toMatchObject({ ok: false, problem: 'bad_format', detail: 'в JSON нет идентификатора единицы unitId' });
    expect(parse({ number: '2.5', unitId: 1 })).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parse({ number: '2.5', unitId: 'km' })).toMatchObject({ ok: false, problem: 'invalid_option', detail: 'единицы km нет в вопросе' });
    expect(parse({ number: '2.5', unitId: 'U4' })).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parse({ number: '2.5', unitId: 'U1', unit: 'km' })).toMatchObject({ ok: false, problem: 'bad_format', detail: 'лишнее поле unit' });
    expect(parse({ answer: '2.5' })).toMatchObject({ ok: false, problem: 'bad_format', detail: 'в JSON нет поля number' });
  });

  it('keeps the unit the user already chose', () => {
    const filled = { ...spec, filled: 'U2' };
    expect(parse({ number: '2500', unitId: 'U2' }, filled)).toEqual({ ok: true, value: { number: '2500', unit: 'U2' } });
    expect(parse({ number: '2.5', unitId: 'U1' }, filled)).toMatchObject({ ok: false, problem: 'invalid_option', detail: 'пользователь уже выбрал единицу U2' });
  });

  it('reads a reply without an answer as missing information, with its reason', () => {
    expect(parse({ number: null, reason: 'No unit is given' })).toEqual({ ok: false, problem: 'no_answer', detail: undefined, reason: 'No unit is given' });
  });
});

describe('the reply as the chat and the page read it', () => {
  it('names the unit by its label, in the order the page shows them', () => {
    expect(readQuestionReply(turn('{"number":"2.5","unitId":"U1"}'))).toEqual({
      ok: true, value: { kind: 'unit', number: '2.5', unit: 'U1', label: 'km', unitPosition: 'after' },
    });
    const before = readQuestionReply(turn('{"number":"36","unitId":"U1"}', {}, { units: [{ id: 'U1', text: '€' }, { id: 'U2', text: '$' }], unitPosition: 'before' }));
    expect(before).toEqual({ ok: true, value: { kind: 'unit', number: '36', unit: 'U1', label: '€', unitPosition: 'before' } });
    expect(numberWithUnit('36', '€', 'before')).toBe('€ 36');
    expect(numberWithUnit('2.5', 'km', 'after')).toBe('2.5 km');
  });

  it('explains a bad reply, and the provider’s own problems come first', () => {
    const bad = readQuestionReply(turn('{"number":"2.5","unitId":"U7"}'));
    expect(bad).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(problemText(bad as { problem: 'invalid_option'; detail: string })).toContain('единицы U7 нет в вопросе');
    expect(readQuestionReply(turn('{"number":"2.5","unitId":"U1"}', { refusal: true }))).toEqual({ ok: false, problem: 'refusal' });
    expect(readQuestionReply(turn('{"number":"2.5","unitId":"U1"}', { truncated: true }))).toEqual({ ok: false, problem: 'truncated' });
    const broken = turn('{"number":"2.5","unitId":"U1"}');
    broken.quote!.text = 'A question whose list of units was lost';
    expect(readQuestionReply(broken)).toMatchObject({ ok: false, problem: 'invalid_option' });
  });
});

describe('the request for a number with a unit', () => {
  it('uses the question instruction with the unit schema and the course context', () => {
    const messages = buildQuoteRequest({ systemPrompt: 'Read carefully.', courseContext: 'Use SI units.' }, turn(''));
    const user = messages.find(({ role }) => role === 'user')?.content;
    expect(typeof user).toBe('string');
    expect(user).toContain(UNIT_INSTRUCTION);
    expect(user).toContain(`${UNIT_SPEC_HEADER}\n${JSON.stringify(spec)}`);
    expect(user).toContain('Use SI units.');
    expect(UNIT_INSTRUCTION).toContain('{"number":"12.5","unitId":"U1"}');
    expect(UNIT_INSTRUCTION).toContain('{"number":null,"reason":"чего не хватает"}');
  });
});
