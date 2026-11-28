import type { Branch, Dialog, Turn } from '../shared/types';
import { DIALOG_MAX_BYTES, DIALOG_MAX_TURNS, MAX_DIALOGS, PROCESSED_MAX } from '../shared/constants';
import { randomId } from '../shared/hash';
import { withLock } from './mutex';
import { sessionKV, storedKeys, type KV } from './storage';

/**
 * Dialog records (`dlg:<documentId>`) share one index (`dlgIndex`). Locks:
 * - a document lock, keyed by the documentId, serializes the read-modify-write of one dialog (service.ts);
 * - INDEX_LOCK serializes every change of the shared index: save, tab deletion, clearing, eviction and recovery.
 * Order: a document lock may be held while INDEX_LOCK is taken, never the other way round. Code that holds INDEX_LOCK
 * never waits for a document lock, so the two cannot deadlock.
 *
 * Each save raises the dialog revision `rev` and records it in the index. A dialog read before a clear, an eviction or
 * the closing of its tab no longer matches the index, and its save is refused, so a late request cannot bring cleared
 * history back.
 */
export const INDEX_LOCK = 'dlg-index';

type IndexEntry = { tabId: number; updatedAt: number; active: boolean; dialogId?: string; rev?: number };
type Index = Record<string, IndexEntry>;

const DLG_PREFIX = 'dlg:';
const dlgKey = (documentId: string): string => `${DLG_PREFIX}${documentId}`;
const INDEX_KEY = 'dlgIndex';

/** Tabs closed during this worker's life. A late save for them is refused. Chrome does not reuse tab IDs in a session. */
const closedTabs = new Set<number>();
const CLOSED_TABS_MAX = 1000;

function rememberClosed(tabId: number): void {
  closedTabs.add(tabId);
  while (closedTabs.size > CLOSED_TABS_MAX) closedTabs.delete(closedTabs.values().next().value as number);
}

export function newDialog(documentId: string, tabId: number, origin: string): Dialog {
  return {
    dialogId: randomId(),
    documentId,
    tabId,
    origin,
    branches: [],
    activeRequest: null,
    processed: [],
    seenClientIds: [],
    trimmed: false,
    updatedAt: Date.now(),
  };
}

function isDialog(v: unknown): v is Dialog {
  return !!v && typeof v === 'object' && typeof (v as Dialog).dialogId === 'string' && Array.isArray((v as Dialog).branches);
}

const asIndex = (v: unknown): Index => (v && typeof v === 'object' ? (v as Index) : {});

async function loadIndex(kv: KV): Promise<Index> {
  return asIndex((await kv.get(INDEX_KEY))[INDEX_KEY]);
}

/** Whether the index still lists this dialog. Entries written before revisions existed carry no dialogId or rev. */
function listed(entry: IndexEntry | undefined, d: Dialog): boolean {
  return !!entry && (entry.dialogId === undefined || entry.dialogId === d.dialogId);
}

/**
 * The stored dialog of a document. A record that the index does not list (left behind by an old version or a failed
 * write) reads as no dialog, so nothing is ever saved on top of it.
 */
export async function loadDialog(documentId: string, kv: KV = sessionKV()): Promise<Dialog | null> {
  const r = await kv.get([dlgKey(documentId), INDEX_KEY]);
  const d = r[dlgKey(documentId)];
  if (!isDialog(d) || !listed(asIndex(r[INDEX_KEY])[documentId], d)) return null;
  // A dialog saved before revisions existed counts as saved once.
  d.rev ??= 1;
  return d;
}

export function findTurn(d: Dialog, turnId: string): { branch: Branch; turn: Turn; index: number } | null {
  for (const branch of d.branches) {
    const index = branch.turns.findIndex((t) => t.turnId === turnId);
    const turn = branch.turns[index];
    if (turn) return { branch, turn, index };
  }
  return null;
}

const byteSize = (d: Dialog): number => new TextEncoder().encode(JSON.stringify(d)).length;
const turnCount = (d: Dialog): number => d.branches.reduce((n, b) => n + b.turns.length, 0);

/** Удаляет самую старую ветку (кроме активной) или старейший незакреплённый ход единственной ветки. */
function dropOldest(d: Dialog): boolean {
  const activeBranch = d.activeRequest?.branchId;
  const first = d.branches[0];
  if (!first) return false;
  if (d.branches.length > 1 && first.branchId !== activeBranch) {
    d.branches.shift();
    return true;
  }
  const b = d.branches.length > 1 ? d.branches[d.branches.length - 1] : first;
  if (!b || b.turns.length <= 2) return false;
  const victim = b.turns[1];
  if (!victim || victim.turnId === d.activeRequest?.turnId) return false;
  b.turns.splice(1, 1);
  return true;
}

/** Лимиты истории: ≤ 30 ходов и ≤ 300 КБ на диалог. */
export function trimDialog(d: Dialog): void {
  while (turnCount(d) > DIALOG_MAX_TURNS && dropOldest(d)) d.trimmed = true;
  while (byteSize(d) > DIALOG_MAX_BYTES && dropOldest(d)) d.trimmed = true;
  if (d.processed.length > PROCESSED_MAX) d.processed = d.processed.slice(-PROCESSED_MAX);
  if (d.seenClientIds.length > PROCESSED_MAX) d.seenClientIds = d.seenClientIds.slice(-PROCESSED_MAX);
}

/** LRU: сверх лимита вытесняются самые давние диалоги без активного запроса. */
export function pickEvictions(idx: Index, keepId: string, max = MAX_DIALOGS): string[] {
  const ids = Object.keys(idx);
  if (ids.length <= max) return [];
  return ids
    .filter((id) => id !== keepId && !idx[id]?.active)
    .sort((a, b) => (idx[a]?.updatedAt ?? 0) - (idx[b]?.updatedAt ?? 0))
    .slice(0, ids.length - max);
}

/**
 * Saves a dialog the caller holds the document lock for. Returns false and writes nothing if the dialog is stale: it was
 * read before its history was cleared or evicted, another save replaced it, or its tab has closed. A new dialog
 * (`newDialog`, revision 0) may replace whatever is stored.
 */
export function saveDialog(d: Dialog, kv: KV = sessionKV()): Promise<boolean> {
  trimDialog(d);
  return withLock(INDEX_LOCK, async () => {
    if (closedTabs.has(d.tabId)) return false;
    const idx = await loadIndex(kv);
    const entry = idx[d.documentId];
    const base = d.rev ?? 0;
    if (base > 0 && (!listed(entry, d) || (entry?.rev !== undefined && entry.rev !== base))) return false;
    const saved: Dialog = { ...d, rev: base + 1, updatedAt: Date.now() };
    idx[d.documentId] = { tabId: d.tabId, updatedAt: saved.updatedAt, active: !!d.activeRequest, dialogId: d.dialogId, rev: saved.rev };
    const evict = pickEvictions(idx, d.documentId);
    for (const id of evict) delete idx[id];
    await kv.set({ [dlgKey(d.documentId)]: saved, [INDEX_KEY]: idx });
    d.rev = saved.rev;
    d.updatedAt = saved.updatedAt;
    if (evict.length) await kv.remove(evict.map(dlgKey));
    return true;
  });
}

/** The tab closed: its dialogs go, and no later save for this tab is accepted. */
export function deleteDialogsForTab(tabId: number, kv: KV = sessionKV()): Promise<string[]> {
  return withLock(INDEX_LOCK, async () => {
    rememberClosed(tabId);
    const idx = await loadIndex(kv);
    const ids = Object.keys(idx).filter((id) => idx[id]?.tabId === tabId);
    if (!ids.length) return [];
    for (const id of ids) delete idx[id];
    await kv.set({ [INDEX_KEY]: idx });
    await kv.remove(ids.map(dlgKey));
    return ids;
  });
}

/** Removes every dialog, including records the index lost. Dialogs read before this can no longer be saved. */
export function clearAllDialogs(kv: KV = sessionKV()): Promise<void> {
  return withLock(INDEX_LOCK, async () => {
    const keys = (await storedKeys(kv)).filter((k) => k.startsWith(DLG_PREFIX));
    await kv.remove([...keys, INDEX_KEY]);
  });
}

/**
 * Старт worker: запросы `in_flight` предыдущего экземпляра потеряны.
 * Ход помечается «Запрос прерван», автоповтора нет — повторить можно только вручную.
 * Recovery also drops index entries without a record and records without an index entry. It changes the index under
 * INDEX_LOCK, then each interrupted dialog under its document lock, in the usual order.
 */
export async function recoverInterrupted(kv: KV = sessionKV(), now = Date.now()): Promise<number> {
  const ids = await withLock(INDEX_LOCK, async () => {
    const idx = await loadIndex(kv);
    const keys = await storedKeys(kv);
    const records = new Set(keys.filter((k) => k.startsWith(DLG_PREFIX)).map((k) => k.slice(DLG_PREFIX.length)));
    const orphans = [...records].filter((id) => !idx[id]);
    const lost = Object.keys(idx).filter((id) => !records.has(id));
    for (const id of lost) delete idx[id];
    if (lost.length) await kv.set({ [INDEX_KEY]: idx });
    if (orphans.length) await kv.remove(orphans.map(dlgKey));
    return Object.keys(idx);
  });
  let recovered = 0;
  for (const id of ids) {
    const done = await withLock(id, async () => {
      const d = await loadDialog(id, kv);
      const req = d?.activeRequest;
      if (!d || !req) return false;
      const found = findTurn(d, req.turnId);
      if (found && found.turn.status === 'pending') {
        found.turn.status = 'interrupted';
        found.turn.finishedAt = now;
        found.turn.error = {
          category: 'interrupted',
          message: 'Запрос прерван: фоновый процесс расширения был перезапущен. Провайдер мог успеть обработать запрос',
          retryable: true,
        };
      }
      if (req.quoteHash) d.processed = d.processed.filter((h) => h !== req.quoteHash);
      d.activeRequest = null;
      return saveDialog(d, kv);
    });
    if (done) recovered++;
  }
  return recovered;
}
