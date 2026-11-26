import { describe, expect, it } from 'vitest';
import { describeQuestionChoice, parseQuestionChoice } from '../../src/shared/choiceHint';
import { buildQuoteMessages } from '../../src/shared/contextBuilder';
import type { Turn } from '../../src/shared/types';

const quote = 'Which planet is known as the Red Planet?\n\nВарианты ответа:\nВариант 1: a. Mars\nВариант 2: b. Venus';

describe('question choices', () => {
  it('reads the option number or an image marker from the reply', () => {
    expect(parseQuestionChoice('{"answer":1}')).toBe(1);
    expect(parseQuestionChoice('```json\n{"answer":"2"}\n```')).toBe(2);
    expect(parseQuestionChoice('{"answer":"Вариант 2"}')).toBe(2);
    expect(parseQuestionChoice('{"answer":"[Изображение 3]"}')).toBe('[Изображение 3]');
    expect(parseQuestionChoice('{"answer":null}')).toBeNull();
    expect(parseQuestionChoice('{"answer":0}')).toBeNull();
    expect(parseQuestionChoice('{"answer":"Mars"}')).toBeNull();
    expect(parseQuestionChoice('Mars')).toBeNull();
  });

  it('shows the chosen option line in the chat', () => {
    expect(describeQuestionChoice(quote, '{"answer":1}')).toBe('Вариант 1: a. Mars');
    expect(describeQuestionChoice(quote, '{"answer":3}')).toBeNull();
    expect(describeQuestionChoice('No options here', '{"answer":1}')).toBeNull();
  });

  it('asks for the option number when options come from a question', () => {
    const turn: Turn = {
      turnId: 'q0',
      kind: 'manual',
      quote: {
        text: quote, length: quote.length, hash: 'h', hiddenExcluded: false, template: 'custom',
        translateLang: 'русский', customInstruction: '', choiceHint: 'question',
      },
      status: 'pending',
      startedAt: 0,
      images: ['data:image/webp;base64,AAAA'],
    };
    const [message] = buildQuoteMessages('', turn);
    const content = JSON.stringify(message?.content);
    expect(content).toContain('номером выбранного варианта');
    expect(content).toContain('Вариант 2: b. Venus');
    expect(content).not.toContain('верни в answer только его метку');
  });
});
