import { describe, expect, it } from 'vitest';
import {
  MATCH_SPEC_HEADER, parseChoiceText, parseMatch, parseMultipleChoice, parseQuestionChoice, problemText, problemTitle, quoteMatchSpec,
  quoteOptions, readQuestionReply, type MatchSpec,
} from '../../src/shared/answerReply';
import type { ChoiceHintKind, Turn } from '../../src/shared/types';

const quote = 'Which planet is known as the Red Planet?\n\nВарианты ответа:\nВариант 1: a. Mars\nВариант 2: b. Venus';
const options = quoteOptions(quote);

// The example from a real report: course categories the model cannot know without the course.
const categories = 'Which category does submitting the same assignment for two courses without permission fall under?\n\n' +
  'Варианты ответа:\nВариант 1: a. Category A\nВариант 2: b. Category B\nВариант 3: c. Category C\nВариант 4: d. Not plagiarism';

function turn(choiceHint: ChoiceHintKind, text: string, answer: string, extra: Partial<Turn> = {}): Turn {
  return {
    turnId: 't1',
    kind: 'manual',
    quote: { text, length: text.length, hash: 'h', hiddenExcluded: false, template: 'custom', translateLang: 'русский', customInstruction: '', choiceHint },
    status: 'done',
    answer,
    startedAt: 0,
    ...extra,
  };
}

describe('single choice', () => {
  it('accepts the option number, a numbered string, a fenced reply and a leading think block', () => {
    expect(parseQuestionChoice('{"answer":1}', options)).toEqual({ ok: true, value: 1 });
    expect(parseQuestionChoice('```json\n{"answer":"2"}\n```', options)).toEqual({ ok: true, value: 2 });
    expect(parseQuestionChoice('{"answer":"Вариант 2"}', options)).toEqual({ ok: true, value: 2 });
    expect(parseQuestionChoice('<think>Mars is red.</think>\n{"answer":1}', options)).toEqual({ ok: true, value: 1 });
  });

  it('accepts an exact option label and a number that agrees with its label', () => {
    expect(parseQuestionChoice('{"answer":"Venus"}', options)).toEqual({ ok: true, value: 2 });
    expect(parseQuestionChoice('{"answer":"b. Venus"}', options)).toEqual({ ok: true, value: 2 });
    expect(parseQuestionChoice('{"answer":"1. Mars"}', options)).toEqual({ ok: true, value: 1 });
  });

  it('tells "not enough data" apart from a broken reply', () => {
    expect(parseQuestionChoice('{"answer":null}', options)).toEqual({ ok: false, problem: 'no_answer' });
    expect(parseQuestionChoice('{"answer":null,"reason":"Нужны определения категорий курса"}', options))
      .toMatchObject({ ok: false, problem: 'no_answer', reason: 'Нужны определения категорий курса' });
    expect(parseQuestionChoice('The answer is {"answer":1}', options)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseQuestionChoice('{"answer":1', options)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseQuestionChoice('Mars', options)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseQuestionChoice('{"choice":1}', options)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseQuestionChoice('{"answer":true}', options)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseQuestionChoice('{"answer":1.5}', options)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseQuestionChoice('[1]', options)).toMatchObject({ ok: false, problem: 'bad_format' });
  });

  it('never picks an option that is not in the question', () => {
    expect(parseQuestionChoice('{"answer":0}', options)).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseQuestionChoice('{"answer":3}', options)).toMatchObject({ ok: false, problem: 'invalid_option', detail: 'номер 3, а вариантов 2' });
    expect(parseQuestionChoice('{"answer":"Jupiter"}', options)).toMatchObject({ ok: false, problem: 'invalid_option' });
    // A number and a label that disagree choose nothing.
    expect(parseQuestionChoice('{"answer":"1. Venus"}', options)).toMatchObject({ ok: false, problem: 'invalid_option' });
  });

  it('maps an image marker to the one option that holds it', () => {
    const pictures = quoteOptions('Pick the red square [Изображение 1]\n\nВарианты ответа:\nВариант 1: [Изображение 2]\nВариант 2: [Изображение 3]');
    expect(parseQuestionChoice('{"answer":"[Изображение 3]"}', pictures)).toEqual({ ok: true, value: 2 });
    // The condition picture is not an option.
    expect(parseQuestionChoice('{"answer":"[Изображение 1]"}', pictures)).toMatchObject({ ok: false, problem: 'invalid_option' });
  });

  it('reads options when the question text is empty and the list starts the quote', () => {
    expect(quoteOptions('Варианты ответа:\nВариант 1: Yes\nВариант 2: No')).toEqual(['Yes', 'No']);
    expect(quoteOptions('No options here')).toEqual([]);
  });
});

describe('multiple choice', () => {
  it('accepts distinct numbers inside the list', () => {
    expect(parseMultipleChoice('{"answers":[1,3]}', 4)).toEqual({ ok: true, value: [1, 3] });
  });

  it('tells an empty list, a broken list, and wrong numbers apart', () => {
    expect(parseMultipleChoice('{"answers":[],"reason":"нет данных"}', 4)).toMatchObject({ ok: false, problem: 'no_answer', reason: 'нет данных' });
    expect(parseMultipleChoice('{"answers":"1,3"}', 4)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseMultipleChoice('{"answers":[1,"x"]}', 4)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseMultipleChoice('{"answer":[1]}', 4)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseMultipleChoice('{"answers":[1,5]}', 4)).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseMultipleChoice('{"answers":[2,2]}', 4)).toMatchObject({ ok: false, problem: 'invalid_option' });
  });
});

describe('choice text from a selection', () => {
  it('reads the copied option text or says why not', () => {
    expect(parseChoiceText('{"answer":"b) Venus"}')).toEqual({ ok: true, value: 'b) Venus' });
    expect(parseChoiceText('{"answer":null}')).toMatchObject({ ok: false, problem: 'no_answer' });
    expect(parseChoiceText('{"answer":""}')).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseChoiceText('Venus')).toMatchObject({ ok: false, problem: 'bad_format' });
  });
});

describe('a finished turn', () => {
  it('reports the provider refusal, a cut reply, and an empty reply before parsing', () => {
    expect(readQuestionReply(turn('question', quote, 'I cannot help with that.', { refusal: true }))).toEqual({ ok: false, problem: 'refusal' });
    expect(readQuestionReply(turn('question', quote, '{"answer":', { truncated: true }))).toEqual({ ok: false, problem: 'truncated' });
    expect(readQuestionReply(turn('question', quote, '   '))).toEqual({ ok: false, problem: 'empty' });
  });

  it('gives the chat and the page the same verdict', () => {
    expect(readQuestionReply(turn('question', quote, '{"answer":2}'))).toEqual({ ok: true, value: { kind: 'choice', number: 2, label: 'b. Venus' } });
    expect(readQuestionReply(turn('multiple', quote, '{"answers":[2,1]}'))).toEqual({
      ok: true, value: { kind: 'multiple', options: [{ number: 2, label: 'b. Venus' }, { number: 1, label: 'a. Mars' }] },
    });
    expect(readQuestionReply(turn(true, 'Q? a) yes b) no', '{"answer":"a) yes"}'))).toEqual({ ok: true, value: { kind: 'text', text: 'a) yes' } });
    expect(readQuestionReply(turn('question', categories, '{"answer":null}'))).toMatchObject({ ok: false, problem: 'no_answer' });
    expect(readQuestionReply(turn('question', categories, '{"answer":5}'))).toMatchObject({ ok: false, problem: 'invalid_option' });
  });

  it('is not about other turns', () => {
    expect(readQuestionReply({ ...turn('question', quote, '{"answer":1}'), status: 'error' })).toBeNull();
    const reading = turn('question', quote, 'text');
    delete reading.quote!.choiceHint;
    expect(readQuestionReply(reading)).toBeNull();
  });

  it('explains each problem without repeating the raw reply', () => {
    const texts = (['refusal', 'truncated', 'empty', 'no_answer', 'bad_format', 'invalid_option'] as const).map((problem) => problemText({ problem }));
    expect(new Set(texts).size).toBe(6);
    expect(problemText({ problem: 'no_answer', reason: 'нужны определения' })).toContain('нужны определения');
    expect(problemText({ problem: 'no_answer' })).toContain('Контекст курса');
    expect(texts.join(' ')).not.toContain('Модель не указала вариант');
    for (const problem of ['refusal', 'truncated', 'empty', 'no_answer', 'bad_format', 'invalid_option'] as const) {
      expect(problemTitle(problem).length).toBeLessThan(60);
    }
  });
});

describe('drag and drop matches', () => {
  const spec: MatchSpec = {
    slots: [{ id: 'S1', group: 1 }, { id: 'S2', group: 1 }, { id: 'S3', group: 2 }, { id: 'S4', group: 2 }],
    items: [
      { id: 'I1', group: 1, text: 'Red', reusable: false },
      { id: 'I2', group: 1, text: 'Red', reusable: false },
      { id: 'I3', group: 1, text: 'Blue', reusable: false },
      { id: 'I4', group: 2, text: 'shape', reusable: true },
      { id: 'I5', group: 2, text: 'colours', reusable: false },
    ],
  };

  it('accepts one compatible item for every place, in place order', () => {
    expect(parseMatch('{"matches":{"S2":"I3","S1":"I1","S3":"I4","S4":"I5"}}', spec)).toEqual({
      ok: true,
      value: [{ slot: 'S1', item: 'I1' }, { slot: 'S2', item: 'I3' }, { slot: 'S3', item: 'I4' }, { slot: 'S4', item: 'I5' }],
    });
  });

  it('keeps items with the same label apart by their IDs', () => {
    expect(parseMatch('{"matches":{"S1":"I1","S2":"I2","S3":"I5","S4":"I4"}}', spec)).toMatchObject({ ok: true });
  });

  it('lets a reusable item fill several places and refuses a second use of the others', () => {
    expect(parseMatch('{"matches":{"S1":"I1","S2":"I3","S3":"I4","S4":"I4"}}', spec)).toMatchObject({ ok: true });
    expect(parseMatch('{"matches":{"S1":"I3","S2":"I3","S3":"I4","S4":"I5"}}', spec))
      .toMatchObject({ ok: false, problem: 'invalid_option', detail: 'элемент I3 можно использовать только один раз' });
  });

  it('refuses unknown places and items, the wrong group, and missing places', () => {
    const full = { S1: 'I1', S2: 'I3', S3: 'I4', S4: 'I5' };
    const reply = (matches: Record<string, unknown>) => JSON.stringify({ matches });
    expect(parseMatch(reply({ ...full, S9: 'I1' }), spec)).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseMatch(reply({ ...full, S1: 'I9' }), spec)).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseMatch(reply({ ...full, S1: 'I5' }), spec)).toMatchObject({ ok: false, problem: 'invalid_option', detail: 'элемент I5 не подходит к месту S1' });
    expect(parseMatch(reply({ S1: 'I1', S2: 'I3' }), spec)).toMatchObject({ ok: false, problem: 'invalid_option', detail: 'не заполнены места S3, S4' });
    expect(parseMatch(reply({ ...full, S1: 1 }), spec)).toMatchObject({ ok: false, problem: 'bad_format' });
  });

  it('tells "not enough data" and a wrong shape apart', () => {
    expect(parseMatch('{"matches":null,"reason":"нет правил оформления"}', spec)).toMatchObject({ ok: false, problem: 'no_answer', reason: 'нет правил оформления' });
    expect(parseMatch('{"matches":[["S1","I1"]]}', spec)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseMatch('{"S1":"I1"}', spec)).toMatchObject({ ok: false, problem: 'bad_format' });
    expect(parseMatch('S1 → I1', spec)).toMatchObject({ ok: false, problem: 'bad_format' });
  });

  it('leaves filled places alone and counts their items as used', () => {
    const partly: MatchSpec = { ...spec, slots: [{ id: 'S1', group: 1, filled: 'I3' }, ...spec.slots.slice(1)] };
    expect(parseMatch('{"matches":{"S2":"I1","S3":"I4","S4":"I5"}}', partly)).toMatchObject({ ok: true });
    // Repeating what is already there is harmless; anything else in a filled place is refused.
    expect(parseMatch('{"matches":{"S1":"I3","S2":"I1","S3":"I4","S4":"I5"}}', partly)).toMatchObject({ ok: true });
    expect(parseMatch('{"matches":{"S1":"I2","S2":"I1","S3":"I4","S4":"I5"}}', partly)).toMatchObject({ ok: false, problem: 'invalid_option' });
    expect(parseMatch('{"matches":{"S2":"I3","S3":"I4","S4":"I5"}}', partly)).toMatchObject({ ok: false, problem: 'invalid_option' });
  });

  it('reads the description back from the quote that FloatAI sent', () => {
    const text = `Complete: [S1] and [S2] are [S3].\n\n${MATCH_SPEC_HEADER}\n${JSON.stringify(spec)}`;
    expect(quoteMatchSpec(text)).toEqual(spec);
    expect(quoteMatchSpec('no description')).toBeNull();
    expect(quoteMatchSpec(`x\n\n${MATCH_SPEC_HEADER}\n{"slots":[{"id":"bad"}],"items":[]}`)).toBeNull();
    const reply = readQuestionReply(turn('match', text, '{"matches":{"S1":"I2","S2":"I3","S3":"I4","S4":"I4"}}'));
    expect(reply).toEqual({
      ok: true,
      value: {
        kind: 'match',
        matches: [
          { slot: 'S1', item: 'I2', label: 'Red' }, { slot: 'S2', item: 'I3', label: 'Blue' },
          { slot: 'S3', item: 'I4', label: 'shape' }, { slot: 'S4', item: 'I4', label: 'shape' },
        ],
      },
    });
  });
});
