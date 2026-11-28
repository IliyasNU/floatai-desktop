import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveApi } from '../../src/background/apiConfig';
import { clearAllDialogs, deleteDialogsForTab, loadDialog, newDialog, recoverInterrupted, saveDialog } from '../../src/background/dialogStore';
import { handleOptions } from '../../src/background/optionsHandlers';
import { connections } from '../../src/background/runtime';
import { submitFollowup, submitQuote } from '../../src/background/service';
import { createMemoryKV, type KV } from '../../src/background/storage';
import type { Dialog } from '../../src/shared/types';
import { fakeConn, installFakeChrome, lastState } from './fakeChrome';
import { drain, gate } from './gate';

const INDEX = 'dlgIndex';
const dialogWrite = (documentId: string) => (items: unknown): boolean =>
  !!items && typeof items === 'object' && `dlg:${documentId}` in items;

function withHistory(documentId: string, tabId: number): Dialog {
  const d = newDialog(documentId, tabId, 'https://example.com');
  d.branches.push({
    branchId: 'b1',
    source: 'manual',
    turns: [{ turnId: 't1', kind: 'followup', question: 'secret question', status: 'done', answer: 'secret answer', startedAt: 1 }],
  });
  return d;
}

async function storedIds(kv: KV): Promise<string[]> {
  return Object.keys(await kv.get(null)).filter((k) => k.startsWith('dlg:')).sort();
}

async function indexIds(kv: KV): Promise<string[]> {
  const idx = (await kv.get(INDEX))[INDEX] as Record<string, unknown> | undefined;
  return Object.keys(idx ?? {}).sort();
}

describe('shared dialog index', () => {
  it('two documents saved at once both reach the index, and closing a tab removes its history', async () => {
    const kv = createMemoryKV();
    await Promise.all([saveDialog(withHistory('a', 1), kv), saveDialog(withHistory('b', 2), kv)]);
    expect(await indexIds(kv)).toEqual(['a', 'b']);
    expect(await deleteDialogsForTab(1, kv)).toEqual(['a']);
    expect(await deleteDialogsForTab(2, kv)).toEqual(['b']);
    expect(await storedIds(kv)).toEqual([]);
  });

  it('many documents saved at once all reach the index', async () => {
    const kv = createMemoryKV();
    await Promise.all(Array.from({ length: 12 }, (_, i) => saveDialog(withHistory(`d${i}`, 100 + i), kv)));
    expect(await indexIds(kv)).toHaveLength(12);
    expect(await storedIds(kv)).toHaveLength(12);
  });

  it('a save that is writing while its tab closes leaves no history behind', async () => {
    const kv = gate(createMemoryKV());
    await saveDialog(withHistory('x', 5), kv);
    const late = withHistory('x', 5);
    const hold = kv.holdNext('set', dialogWrite('x'));
    const saving = saveDialog(late, kv);
    await hold.reached;
    const closing = deleteDialogsForTab(5, kv);
    await Promise.race([closing, drain()]);
    hold.release();
    await Promise.all([saving, closing]);
    expect(await loadDialog('x', kv)).toBeNull();
    expect(await storedIds(kv)).toEqual([]);
    expect(await indexIds(kv)).toEqual([]);
  });

  it('a save that is writing while all history is cleared does not bring the history back', async () => {
    const kv = gate(createMemoryKV());
    await saveDialog(withHistory('y', 6), kv);
    const loaded = await loadDialog('y', kv);
    if (!loaded) throw new Error('not saved');
    loaded.branches[0]!.turns.push({ turnId: 't2', kind: 'followup', question: 'more', status: 'done', answer: 'more', startedAt: 2 });
    const hold = kv.holdNext('set', dialogWrite('y'));
    const saving = saveDialog(loaded, kv);
    await hold.reached;
    const clearing = clearAllDialogs(kv);
    await Promise.race([clearing, drain()]);
    hold.release();
    await Promise.all([saving, clearing]);
    expect(await loadDialog('y', kv)).toBeNull();
    expect(await storedIds(kv)).toEqual([]);
  });

  it('a dialog read before a clear is not saved over the cleared history', async () => {
    const kv = createMemoryKV();
    await saveDialog(withHistory('z', 7), kv);
    const stale = await loadDialog('z', kv);
    await clearAllDialogs(kv);
    if (!stale) throw new Error('not saved');
    await saveDialog(stale, kv);
    expect(JSON.stringify(await kv.get(null))).not.toContain('secret answer');
  });

  it('a new dialog for a tab that has closed is refused', async () => {
    const kv = createMemoryKV();
    await deleteDialogsForTab(300, kv);
    expect(await saveDialog(withHistory('late', 300), kv)).toBe(false);
    expect(await storedIds(kv)).toEqual([]);
  });

  it('a document lock held around an index change does not deadlock with clearing and closing', async () => {
    const { withLock } = await import('../../src/background/mutex');
    const kv = createMemoryKV();
    const work = Array.from({ length: 6 }, (_, i) => withLock(`doc-${i}`, () => saveDialog(withHistory(`doc-${i}`, 400 + i), kv)));
    await Promise.all([...work, clearAllDialogs(kv), deleteDialogsForTab(401, kv), recoverInterrupted(kv)]);
    expect(await loadDialog('doc-1', kv)).toBeNull();
  });

  it('recovery removes stored dialogs that the index lost', async () => {
    const kv = createMemoryKV();
    await saveDialog(withHistory('kept', 201), kv);
    await kv.set({ 'dlg:orphan': withHistory('orphan', 9) });
    await recoverInterrupted(kv);
    expect(await storedIds(kv)).toEqual(['dlg:kept']);
  });
});

describe('dialog races through the worker', () => {
  const okResponse = (content: string) =>
    new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200 });

  let session: ReturnType<typeof gate>;
  beforeEach(async () => {
    const fake = installFakeChrome();
    session = gate(fake.session as unknown as KV);
    (chrome.storage as unknown as { session: KV }).session = session;
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('ответ')));
    await saveApi({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-dialog-race-1' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    connections.clear();
  });

  it('a follow-up that is being written while the user clears all dialogs does not restore the old history', async () => {
    const conn = fakeConn('doc-race', 3);
    connections.set(conn.documentId, conn);
    await submitQuote(conn, { clientId: 'c1', kind: 'manual', text: 'Old private quote', hiddenExcluded: false, template: 'explain' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    const hold = session.holdNext('set', dialogWrite('doc-race'));
    const followup = submitFollowup(conn, { clientId: 'c2', text: 'next' });
    await hold.reached;
    const clearing = handleOptions({ type: 'OPT_CLEAR_DIALOGS' });
    await Promise.race([clearing, drain()]);
    hold.release();
    await Promise.all([followup, clearing]);
    await drain();
    expect(JSON.stringify(await session.get(null))).not.toContain('Old private quote');
  });
});
