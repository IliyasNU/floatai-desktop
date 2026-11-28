import { describe, expect, it } from 'vitest';
import {
  clearAllDialogs, deleteDialogsForTab, loadDialog, loadTurnImages, newDialog, recoverInterrupted, saveDialog, trimDialog,
} from '../../src/background/dialogStore';
import { createMemoryKV, type KV } from '../../src/background/storage';
import { readQuestionReply } from '../../src/shared/answerReply';
import {
  ATTACHMENTS_MAX_BYTES, DIALOG_ATTACHMENTS_MAX_BYTES, DIALOG_MAX_BYTES, DIALOGS_MAX_BYTES,
} from '../../src/shared/constants';
import type { Dialog, Turn } from '../../src/shared/types';

const utf8 = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;
const image = (n: number, size = 150 * 1024): string => `data:image/png;base64,${String(n).repeat(size).slice(0, size)}`;

function heavyTurn(id: string, images = 2): Turn {
  return {
    turnId: id,
    kind: 'manual',
    quote: {
      text: 'Вопрос '.repeat(2800), length: 19600, hash: `h-${id}`, hiddenExcluded: false, template: 'custom',
      translateLang: 'русский', customInstruction: '', choiceHint: 'question',
    },
    images: Array.from({ length: images }, (_, i) => image(i)),
    status: 'done',
    answer: 'Ответ😀'.repeat(24000),
    startedAt: 1,
  };
}

/** Total bytes of what is stored, counted as chrome.storage does: key plus JSON value. */
async function storedBytes(kv: KV): Promise<number> {
  const all = await kv.get(null);
  return Object.entries(all).reduce((n, [k, v]) => n + k.length + utf8(v), 0);
}

describe('storage budgets', () => {
  it('a single oversized turn with images, a long quote and a long answer fits the dialog budget', () => {
    const d = newDialog('doc', 1, 'https://e.com');
    d.branches.push({ branchId: 'b', source: 'manual', turns: [heavyTurn('t0', 0)] });
    expect(utf8(d)).toBeGreaterThan(DIALOG_MAX_BYTES);
    trimDialog(d);
    expect(utf8(d)).toBeLessThanOrEqual(DIALOG_MAX_BYTES);
    const turn = d.branches[0]!.turns[0]!;
    expect(turn.storageTrimmed).toBe(true);
    expect(turn.truncated).toBe(true);
  });

  it('a JSON reply cut for storage is never read as a valid answer', () => {
    const d = newDialog('doc', 1, 'https://e.com');
    const turn = heavyTurn('t0', 0);
    turn.answer = JSON.stringify({ answer: 2, reason: 'x'.repeat(400_000) });
    d.branches.push({ branchId: 'b', source: 'manual', turns: [turn] });
    trimDialog(d);
    expect(utf8(d)).toBeLessThanOrEqual(DIALOG_MAX_BYTES);
    expect(readQuestionReply(d.branches[0]!.turns[0]!)).toMatchObject({ ok: false, problem: 'truncated' });
  });

  it('images live in their own keys: saving a follow-up does not rewrite them', async () => {
    const kv = createMemoryKV();
    const writes: string[] = [];
    const set = kv.set.bind(kv);
    kv.set = async (items) => { writes.push(JSON.stringify(items)); return set(items); };
    const d = newDialog('img', 11, 'https://e.com');
    d.branches.push({ branchId: 'b', source: 'manual', turns: [heavyTurn('t0', 4)] });
    expect(await saveDialog(d, kv)).toBe(true);
    const first = writes.at(-1)!;
    const loaded = (await loadDialog('img', kv))!;
    expect(loaded.branches[0]!.turns[0]!.images).toBeUndefined();
    expect(loaded.branches[0]!.turns[0]!.attachments).toHaveLength(4);
    expect(await loadTurnImages('img', loaded.branches[0]!.turns[0]!, kv)).toEqual([image(0), image(1), image(2), image(3)]);
    loaded.branches[0]!.turns.push({ turnId: 't1', kind: 'followup', question: 'ещё', status: 'pending', startedAt: 2 });
    expect(await saveDialog(loaded, kv)).toBe(true);
    expect(first).toContain('data:image');
    expect(writes.at(-1)!).not.toContain('data:image');
    expect(first.length - writes.at(-1)!.length).toBeGreaterThan(4 * 150 * 1024);
  });

  it('keeps the attachments of one dialog within budget, dropping the oldest first and saying so', async () => {
    const kv = createMemoryKV();
    const d = newDialog('many', 12, 'https://e.com');
    for (let b = 0; b < 4; b++) d.branches.push({ branchId: `b${b}`, source: 'manual', turns: [heavyTurn(`t${b}`, 4)] });
    for (const branch of d.branches) branch.turns[0]!.answer = 'short';
    expect(await saveDialog(d, kv)).toBe(true);
    const saved = (await loadDialog('many', kv))!;
    const kept = saved.branches.flatMap((b) => b.turns).flatMap((t) => t.attachments ?? []);
    expect(kept.reduce((n, a) => n + a.bytes, 0)).toBeLessThanOrEqual(DIALOG_ATTACHMENTS_MAX_BYTES);
    const turns = saved.branches.flatMap((b) => b.turns);
    expect(turns.at(-1)?.attachments).toHaveLength(4);
    expect(turns.some((t) => t.imagesDropped)).toBe(true);
    // Only referenced images stay in storage.
    const keys = Object.keys(await kv.get(null)).filter((k) => k.startsWith('att:'));
    expect(keys).toHaveLength(kept.length);
  });

  it('keeps the total of all dialogs and images within budget by evicting the least recent dialogs', async () => {
    const kv = createMemoryKV();
    for (let i = 0; i < 12; i++) {
      const d = newDialog(`d${i}`, 100 + i, 'https://e.com');
      d.branches.push({ branchId: 'b', source: 'manual', turns: [heavyTurn('t', 6)] });
      await saveDialog(d, kv);
    }
    const all = await kv.get(null);
    const meta = Object.entries(all).filter(([k]) => k.startsWith('dlg:')).reduce((n, [, v]) => n + utf8(v), 0);
    const att = Object.entries(all).filter(([k]) => k.startsWith('att:')).reduce((n, [, v]) => n + utf8(v), 0);
    expect(meta).toBeLessThanOrEqual(DIALOGS_MAX_BYTES);
    expect(att).toBeLessThanOrEqual(ATTACHMENTS_MAX_BYTES * 1.01);
    expect(await storedBytes(kv)).toBeLessThan(10 * 1024 * 1024);
    expect(await loadDialog('d11', kv)).not.toBeNull();
    expect(await loadDialog('d0', kv)).toBeNull();
  });

  it('clearing, closing a tab and recovery leave no orphaned images', async () => {
    const kv = createMemoryKV();
    const a = newDialog('a', 21, 'https://e.com');
    a.branches.push({ branchId: 'b', source: 'manual', turns: [heavyTurn('t', 2)] });
    const b = newDialog('b', 22, 'https://e.com');
    b.branches.push({ branchId: 'b', source: 'manual', turns: [heavyTurn('t', 2)] });
    await saveDialog(a, kv);
    await saveDialog(b, kv);
    await kv.set({ 'att:gone:x': image(9), 'att:b:stray': image(8) });
    await recoverInterrupted(kv);
    let keys = Object.keys(await kv.get(null)).filter((k) => k.startsWith('att:'));
    expect(keys.sort()).toEqual(keys.filter((k) => k.startsWith('att:a:') || k.startsWith('att:b:')).sort());
    expect(keys).toHaveLength(4);
    await deleteDialogsForTab(21, kv);
    keys = Object.keys(await kv.get(null)).filter((k) => k.startsWith('att:'));
    expect(keys.every((k) => k.startsWith('att:b:'))).toBe(true);
    await clearAllDialogs(kv);
    expect(Object.keys(await kv.get(null)).filter((k) => k.startsWith('att:') || k.startsWith('dlg:'))).toEqual([]);
  });

  it('counts Unicode by its UTF-8 size', () => {
    const d: Dialog = newDialog('u', 1, 'https://e.com');
    d.branches.push({ branchId: 'b', source: 'manual', turns: [{ ...heavyTurn('t', 0), answer: '𝔘'.repeat(120_000), quote: undefined, question: 'q' }] });
    trimDialog(d);
    expect(utf8(d)).toBeLessThanOrEqual(DIALOG_MAX_BYTES);
    expect(d.branches[0]!.turns[0]!.answer!.length).toBeGreaterThan(1000);
    // Never cuts a surrogate pair in half.
    expect(d.branches[0]!.turns[0]!.answer).not.toMatch(/[\uD800-\uDBFF]$/);
  });
});
