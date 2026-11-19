import { describe, expect, it } from 'vitest';
import {
  deleteDialogsForTab,
  findTurn,
  loadDialog,
  newDialog,
  pickEvictions,
  recoverInterrupted,
  saveDialog,
  trimDialog,
} from '../../src/background/dialogStore';
import { createMemoryKV } from '../../src/background/storage';
import type { Dialog, Turn } from '../../src/shared/types';

const turn = (id: string, status: Turn['status'] = 'done'): Turn => ({
  turnId: id,
  kind: 'followup',
  question: `q-${id}`,
  status,
  answer: status === 'done' ? `a-${id}` : undefined,
  startedAt: 1,
});

function dialogWithPending(): Dialog {
  const d = newDialog('doc-1', 7, 'https://example.com');
  d.branches.push({ branchId: 'b1', source: 'manual', turns: [turn('t0', 'pending')] });
  d.processed.push('hash-1');
  d.activeRequest = { requestId: 'r1', dialogId: d.dialogId, branchId: 'b1', turnId: 't0', kind: 'manual', startedAt: 1, quoteHash: 'hash-1' };
  return d;
}

describe('dialogStore', () => {
  it('сохраняет и загружает диалог по documentId', async () => {
    const kv = createMemoryKV();
    const d = dialogWithPending();
    await saveDialog(d, kv);
    const loaded = await loadDialog('doc-1', kv);
    expect(loaded?.dialogId).toBe(d.dialogId);
    expect(await loadDialog('doc-2', kv)).toBeNull();
  });

  it('после перезапуска worker запрос in_flight становится «Запрос прерван» без автоповтора', async () => {
    const kv = createMemoryKV();
    await saveDialog(dialogWithPending(), kv);
    expect(await recoverInterrupted(kv)).toBe(1);
    const d = await loadDialog('doc-1', kv);
    expect(d?.activeRequest).toBeNull();
    const t = d ? findTurn(d, 't0')?.turn : undefined;
    expect(t?.status).toBe('interrupted');
    expect(t?.error).toMatchObject({ category: 'interrupted', retryable: true });
    expect(d?.processed).not.toContain('hash-1'); // текст можно отправить снова
    expect(await recoverInterrupted(kv)).toBe(0); // идемпотентно
  });

  it('лимит истории: не больше 30 ходов, старые ветки уходят первыми', () => {
    const d = newDialog('doc', 1, 'https://e.com');
    for (let b = 0; b < 4; b++) {
      d.branches.push({ branchId: `b${b}`, source: 'manual', turns: Array.from({ length: 10 }, (_, i) => turn(`b${b}t${i}`)) });
    }
    trimDialog(d);
    expect(d.branches.reduce((n, b) => n + b.turns.length, 0)).toBeLessThanOrEqual(30);
    expect(d.branches[0]?.branchId).toBe('b1');
    expect(d.trimmed).toBe(true);
  });

  it('в единственной ветке удаляются старейшие незакреплённые ходы, первый ход остаётся', () => {
    const d = newDialog('doc', 1, 'https://e.com');
    d.branches.push({ branchId: 'b', source: 'manual', turns: Array.from({ length: 35 }, (_, i) => turn(`t${i}`)) });
    trimDialog(d);
    const ids = d.branches[0]?.turns.map((t) => t.turnId) ?? [];
    expect(ids).toHaveLength(30);
    expect(ids[0]).toBe('t0');
    expect(ids[1]).toBe('t6');
  });

  it('LRU не вытесняет диалог с активным запросом и текущий диалог', () => {
    const idx: Record<string, { tabId: number; updatedAt: number; active: boolean }> = {};
    for (let i = 0; i < 22; i++) idx[`d${i}`] = { tabId: i, updatedAt: i, active: i === 0 };
    const evict = pickEvictions(idx, 'd1', 20);
    expect(evict).toEqual(['d2', 'd3']);
  });

  it('закрытие вкладки удаляет её диалоги', async () => {
    const kv = createMemoryKV();
    await saveDialog(newDialog('a', 1, 'https://a.com'), kv);
    await saveDialog(newDialog('b', 2, 'https://b.com'), kv);
    expect(await deleteDialogsForTab(1, kv)).toEqual(['a']);
    expect(await loadDialog('a', kv)).toBeNull();
    expect(await loadDialog('b', kv)).not.toBeNull();
  });
});
