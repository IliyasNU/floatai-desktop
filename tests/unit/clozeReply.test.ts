import { describe, expect, it } from 'vitest';
import { CLOZE_SPEC_HEADER, parseCloze, quoteClozeSpec, type ClozeSpec } from '../../src/shared/clozeReply';

const spec: ClozeSpec = { parts: [
  { id: 'P1', kind: 'text' },
  { id: 'P2', kind: 'single', options: [{ id: 'O1', text: 'Yes' }, { id: 'O2', text: 'No' }] },
  { id: 'P3', kind: 'multiple', options: [{ id: 'O3', text: '2' }, { id: 'O4', text: '5' }] },
  { id: 'P4', kind: 'text', filled: true },
] };
const parts = [{ partId: 'P1', value: 'Paris' }, { partId: 'P2', optionIds: ['O1'] }, { partId: 'P3', optionIds: ['O3', 'O4'] }];
describe('Cloze structured replies', () => {
  it('checks quote metadata and preserves text exactly', () => {
    expect(quoteClozeSpec(`${CLOZE_SPEC_HEADER}\n${JSON.stringify(spec)}`)).toEqual(spec);
    expect(parseCloze(JSON.stringify({ parts }), spec)).toEqual({ ok: true, value: parts });
  });
  it.each([
    parts.slice(1), [...parts, { partId: 'P4', value: 'overwrite' }], [parts[0], parts[0], parts[2]],
    [parts[0], { partId: 'P2', optionIds: ['O3'] }, parts[2]],
    [parts[0], { partId: 'P2', optionIds: ['O1', 'O2'] }, parts[2]],
    [parts[0], parts[1], { partId: 'P3', optionIds: ['O3', 'O3'] }],
    [{ partId: 'P1', value: 5 }, parts[1], parts[2]],
    [{ partId: 'P1', value: 'a\nb' }, parts[1], parts[2]],
  ])('rejects an invalid complete response', (...invalid) => {
    expect(parseCloze(JSON.stringify({ parts: invalid }), spec).ok).toBe(false);
  });
  it('distinguishes insufficient context and malformed content', () => {
    expect(parseCloze('{"parts":null,"reason":"Need context"}', spec)).toMatchObject({ problem: 'no_answer' });
    expect(parseCloze('Paris', spec)).toMatchObject({ problem: 'bad_format' });
  });
});
