/**
 * Second review of the conversation context: what earlier turns are sent, that the last question is never lost,
 * and that images and text attachments stay within the limits even when a caller passes more.
 */
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_TEXT_MAX, buildMessages, HISTORY_MAX_IMAGES, MAX_IMAGES_PER_TURN, type Turn } from '../../src/core/conversation';
import type { Attachment, MessagePart } from '../../src/core/types';

describe('5. conversation context', () => {
  const user = (id: string, text: string, attachments?: Attachment[]): Turn => ({ id, role: 'user', text, attachments });
  const answer = (id: string, text: string, failed = false): Turn => ({ id, role: 'assistant', text, failed });
  const textOf = (c: string | MessagePart[]) => (typeof c === 'string' ? c : c.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join(''));

  it('leaves out stopped and failed answers and their questions, keeps the last question', () => {
    const m = buildMessages('', [
      user('1', 'first'), answer('2', 'good'),
      user('3', 'stopped one'), answer('4', 'partial te', true),
      user('5', 'failed one'), answer('6', '', true),
      user('7', 'current'),
    ]);
    expect(m.map((x) => [x.role, textOf(x.content)])).toEqual([
      ['system', expect.any(String)],
      ['user', 'first'],
      ['assistant', 'good'],
      ['user', 'current'],
    ]);
  });

  it('keeps the last question even when it has no answer pair before it', () => {
    const m = buildMessages('', [answer('0', 'orphan'), user('1', 'q1'), user('2', 'q2')]);
    expect(textOf(m[m.length - 1]!.content)).toBe('q2');
    expect(m.filter((x) => x.role === 'user')).toHaveLength(1);
  });

  it('sends at most MAX_IMAGES_PER_TURN images with the question, whatever the caller passes', () => {
    const img = (i: number): Attachment => ({ kind: 'image', data: `data:image/png;base64,AAA${i}`, source: 's' });
    const m = buildMessages('', [user('1', 'look', Array.from({ length: MAX_IMAGES_PER_TURN + 3 }, (_, i) => img(i)))]);
    const parts = m[m.length - 1]!.content as MessagePart[];
    expect(parts.filter((p) => p.type === 'image_url')).toHaveLength(MAX_IMAGES_PER_TURN);
  });

  it('keeps each text attachment within ATTACHMENT_TEXT_MAX, whatever the caller passes', () => {
    const big: Attachment = { kind: 'text', data: 'z'.repeat(ATTACHMENT_TEXT_MAX * 3), source: 's' };
    const m = buildMessages('', [user('1', 'read', [big, big])]);
    const sent = textOf(m[m.length - 1]!.content);
    expect(sent.length).toBeLessThan(ATTACHMENT_TEXT_MAX * 2 + 2000);
    expect(sent).toMatch(/обрезан/);
  });

  it('bounds images taken from the history', () => {
    const img = (i: number): Attachment => ({ kind: 'image', data: `data:image/png;base64,B${i}`, source: 's' });
    const turns: Turn[] = [];
    for (let k = 0; k < 5; k++) turns.push(user(`u${k}`, `q${k}`, [img(k), img(k + 10)]), answer(`a${k}`, `a${k}`));
    turns.push(user('last', 'now', [img(99)]));
    const m = buildMessages('', turns);
    const images = m.flatMap((x) => (Array.isArray(x.content) ? x.content.filter((p) => p.type === 'image_url') : []));
    expect(images.length).toBeLessThanOrEqual(HISTORY_MAX_IMAGES);
  });
});
