// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { applyCloze, readCloze, type ClozeQuestion } from '../../src/content/cloze';
import { clickedQuestion, questionTarget } from '../../src/content/fieldReply';
import type { ClozeAnswer } from '../../src/shared/clozeReply';

const folder = path.resolve('tests/fixtures/cloze');
const index = JSON.parse(fs.readFileSync(path.join(folder, 'index.json'), 'utf8')) as {
  fixtures: { id: string; file: string; state: string; readonly: boolean; prefill: Record<string, string | string[]> }[];
};
const oracle = JSON.parse(fs.readFileSync(path.join(folder, 'expected-answers.json'), 'utf8')) as {
  questions: { id: string; parts: { ordinal: number; answer: string | string[] }[] }[];
};
const host = document.createElement('div');
beforeEach(() => {
  document.body.id = '';
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return (this.closest('[hidden]') ? [] : [{ width: 10, height: 10 }]) as unknown as DOMRectList;
  });
});
function load(file: string): Element {
  const doc = new DOMParser().parseFromString(fs.readFileSync(path.join(folder, file), 'utf8'), 'text/html');
  document.body.id = doc.body.id;
  document.body.innerHTML = doc.body.innerHTML;
  return document.querySelector('.que')!;
}
function proposal(read: ClozeQuestion, id: string): ClozeAnswer[] {
  const expected = oracle.questions.find((q) => q.id === id)!;
  return read.spec.parts.flatMap((p, i): ClozeAnswer[] => {
    if (p.filled) return [];
    const answer = expected.parts[i]!.answer;
    return [p.kind === 'text' ? { partId: p.id, value: answer as string } : {
      partId: p.id, optionIds: (Array.isArray(answer) ? answer : [answer]).map((text) => p.options!.find((o) => o.text === text)!.id),
    }];
  });
}
function read(file = 'C01-empty.html'): ClozeQuestion {
  const result = readCloze(load(file), host);
  if ('error' in result) throw new Error(result.error);
  return result;
}

describe('actual Moodle 4.5 Cloze renderer fixtures', () => {
  for (const fixture of index.fixtures) it(fixture.file, () => {
    const question = load(fixture.file);
    expect(questionTarget(question).kind).toBe(fixture.readonly ? 'error' : 'cloze');
    const result = readCloze(question, host);
    const expected = oracle.questions.find((q) => q.id === fixture.id)!;
    if (fixture.readonly || Object.keys(fixture.prefill).length === expected.parts.length) {
      expect(result).toHaveProperty('error'); return;
    }
    if ('error' in result) throw new Error(result.error);
    expect(result.parts).toHaveLength(expected.parts.length);
    expect(result.text).not.toMatch(/Question text|Answer \d|Not yet answered|Incomplete answer|sequencecheck|Manual draft/);
    for (const p of result.spec.parts) expect(result.passage).toContain(`[${p.id}]`);
    expect(applyCloze(result, proposal(result, fixture.id), host)).toEqual({ ok: true });
    const values = result.parts.map((p) => p.controls[0]!.value);
    for (const [ordinal, value] of Object.entries(fixture.prefill)) {
      const p = result.parts[Number(ordinal) - 1]!;
      if (Array.isArray(value)) {
        expect(p.controls.filter((c) => c instanceof HTMLInputElement && c.checked).flatMap((c) => [...(c.labels ?? [])].map((l) => l.textContent))).toEqual(value);
      } else if (p.spec.kind === 'text') expect(values[Number(ordinal) - 1]).toBe(value);
    }
  });

  it('accepts passage clicks without .qtext but leaves choice labels and controls alone', () => {
    const q = load('C01-empty.html');
    expect(clickedQuestion(q.querySelector('p')!)).toEqual({ kind: 'question', question: q });
    expect(clickedQuestion(q.querySelector('label')!)).toEqual({ kind: 'none' });
  });

  it('prevalidates all parts and protects delayed replies and identity replacements', () => {
    let q = read();
    expect(applyCloze(q, proposal(q, 'C01').slice(0, 2), host).ok).toBe(false);
    expect(q.parts[0]!.controls[0]!.value).toBe('');
    q.parts[1]!.controls[0]!.value = 'manual';
    expect(applyCloze(q, proposal(q, 'C01'), host).ok).toBe(false);
    q = read();
    q.parts[0]!.controls[0]!.replaceWith(q.parts[0]!.controls[0]!.cloneNode(true));
    expect(applyCloze(q, proposal(q, 'C01'), host).ok).toBe(false);
  });

  it('stops honestly when an event changes another part during application', () => {
    const q = read();
    q.parts[0]!.controls[0]!.addEventListener('input', () => { q.parts[1]!.controls[0]!.value = 'manual'; });
    expect(applyCloze(q, proposal(q, 'C01'), host)).toMatchObject({ ok: false });
    expect(q.parts[0]!.controls[0]!.value).toBe('Paris');
    expect(q.parts[1]!.controls[0]!.value).toBe('manual');
  });

  it('stops before a part that an earlier part disabled, and keeps what it wrote', () => {
    const q = read();
    const second = q.parts[1]!.controls[0]!;
    q.parts[0]!.controls[0]!.addEventListener('change', () => { second.disabled = true; });
    expect(applyCloze(q, proposal(q, 'C01'), host)).toMatchObject({ ok: false });
    expect(q.parts[0]!.controls[0]!.value).toBe('Paris');
    expect(second.value).toBe('');
  });

  for (let n = 1; n <= 10; n++) it(`boundary B${n}`, () => {
    const boundary = JSON.parse(fs.readFileSync(path.join(folder, 'boundary/index.json'), 'utf8')) as { cases: { id: string; file: string }[] };
    const item = boundary.cases[n - 1]!;
    const result = readCloze(load(`boundary/${item.file}`), host);
    expect('error' in result).toBe(![1, 2, 8].includes(n));
  });
});
