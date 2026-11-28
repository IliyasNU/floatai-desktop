import type { Branch, Dialog, Turn } from '../shared/types';
import {
  ATTACHMENTS_MAX_BYTES, DIALOG_ATTACHMENTS_MAX_BYTES, DIALOG_MAX_BYTES, DIALOG_MAX_TURNS, DIALOGS_MAX_BYTES, MAX_DIALOGS, PROCESSED_MAX,
} from '../shared/constants';
import { randomId } from '../shared/hash';
import { withLock } from './mutex';
import { sessionKV, storedKeys, type KV } from './storage';

/**
 * Dialog records (`dlg:<documentId>`) share one index (`dlgIndex`). Images are stored apart, one key per image
 * (`att:<documentId>:<id>`), so the record that is rewritten on every change holds text only.
 *
 * Locks:
 * - a document lock, keyed by the documentId, serializes the read-modify-write of one dialog (service.ts);
 * - INDEX_LOCK serializes every change of the shared index and of images: save, tab deletion, clearing, eviction and
 *   recovery.
 * Order: a document lock may be held while INDEX_LOCK is taken, never the other way round. Code that holds INDEX_LOCK
 * never waits for a document lock, so the two cannot deadlock.
 *
 * Each save raises the dialog revision `rev` and records it in the index. A dialog read before a clear, an eviction or
 * the closing of its tab no longer matches the index, and its save is refused, so a late request cannot bring cleared
 * history back.
 *
 * Budgets (constants.ts) are enforced on every save, in this order: images of the dialog (oldest turns first, never the
 * running turn), turns and branches (oldest first), then the text of stored answers and quotes (oldest first). A
 * shortened answer is marked `truncated` and `storageTrimmed`, so a cut JSON reply is never read as a valid answer.
 * Then the least recent other dialogs are evicted until the totals fit.
 */
export const INDEX_LOCK = 'dlg-index';

type IndexEntry = {
  tabId: number;
  updatedAt: number;
  active: boolean;
  dialogId?: string;
  rev?: number;
  /** UTF-8 bytes of the stored record. */
  bytes?: number;
  /** Image IDs the record refers to, and their bytes. */
  att?: string[];
  attBytes?: number;
};
type Index = Record<string, IndexEntry>;

const DLG_PREFIX = 'dlg:';
const ATT_PREFIX = 'att:';
const dlgKey = (documentId: string): string => `${DLG_PREFIX}${documentId}`;
const attKey = (documentId: string, id: string): string => `${ATT_PREFIX}${documentId}:${id}`;
const attDocument = (key: string): string => key.slice(ATT_PREFIX.length, key.lastIndexOf(':'));
const INDEX_KEY = 'dlgIndex';

/** Tabs closed during this worker's life. A late save for them is refused. Chrome does not reuse tab IDs in a session. */
const closedTabs = new Set<number>();
const CLOSED_TABS_MAX = 1000;

function rememberClosed(tabId: number): void {
  closedTabs.add(tabId);
  while (closedTabs.size > CLOSED_TABS_MAX) closedTabs.delete(closedTabs.values().next().value as number);
}

/** The browser refused a write even after FloatAI freed space. The caller decides what the user sees. */
export class StorageFullError extends Error {}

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

/** The images of a turn for a request: inline data of a new turn, or its stored attachments. Null if any is gone. */
export async function loadTurnImages(documentId: string, turn: Turn, kv: KV = sessionKV()): Promise<string[] | null> {
  if (turn.images?.length) return turn.images;
  const list = turn.attachments ?? [];
  if (!list.length) return turn.imagesDropped ? null : [];
  const keys = list.map(({ id }) => attKey(documentId, id));
  const r = await kv.get(keys);
  const images = keys.map((k) => r[k]);
  return images.every((v): v is string => typeof v === 'string') ? images : null;
}

export function findTurn(d: Dialog, turnId: string): { branch: Branch; turn: Turn; index: number } | null {
  for (const branch of d.branches) {
    const index = branch.turns.findIndex((t) => t.turnId === turnId);
    const turn = branch.turns[index];
    if (turn) return { branch, turn, index };
  }
  return null;
}

const encoder = new TextEncoder();
const utf8 = (s: string): number => encoder.encode(s).length;
const byteSize = (d: Dialog): number => utf8(JSON.stringify(d));
const turnCount = (d: Dialog): number => d.branches.reduce((n, b) => n + b.turns.length, 0);
const allTurns = (d: Dialog): Turn[] => d.branches.flatMap((b) => b.turns);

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

/** The longest start of `text` that takes at most `bytes` in UTF-8. Never splits a code point. */
function headBytes(text: string, bytes: number): string {
  let used = 0;
  let out = '';
  for (const ch of text) {
    const size = utf8(ch);
    if (used + size > bytes) break;
    used += size;
    out += ch;
  }
  return out;
}

/**
 * Shortens stored text until the record fits: answers first, then quotes, oldest first. The running turn keeps its
 * quote, which its request needs. Returns false if nothing more can be shortened.
 */
function shrinkText(d: Dialog): boolean {
  const running = d.activeRequest?.turnId;
  const turns = allTurns(d);
  const excess = byteSize(d) - DIALOG_MAX_BYTES;
  if (excess <= 0) return false;
  for (const turn of turns) {
    if (turn.status === 'pending' || !turn.answer) continue;
    const keep = Math.max(0, utf8(turn.answer) - excess - 64);
    turn.answer = headBytes(turn.answer, keep);
    turn.truncated = true;
    turn.storageTrimmed = true;
    return true;
  }
  for (const turn of turns) {
    const quote = turn.quote;
    if (turn.turnId === running || !quote?.text) continue;
    quote.text = headBytes(quote.text, Math.max(0, utf8(quote.text) - excess - 64));
    quote.storageTrimmed = true;
    return true;
  }
  return false;
}

/** Лимиты истории: ≤ 30 ходов и ≤ 300 КБ на запись диалога, без изображений. */
export function trimDialog(d: Dialog): void {
  while (turnCount(d) > DIALOG_MAX_TURNS && dropOldest(d)) d.trimmed = true;
  while (byteSize(d) > DIALOG_MAX_BYTES && dropOldest(d)) d.trimmed = true;
  while (byteSize(d) > DIALOG_MAX_BYTES && shrinkText(d)) d.trimmed = true;
  if (d.processed.length > PROCESSED_MAX) d.processed = d.processed.slice(-PROCESSED_MAX);
  if (d.seenClientIds.length > PROCESSED_MAX) d.seenClientIds = d.seenClientIds.slice(-PROCESSED_MAX);
}

/**
 * Removes the images of the oldest turns until the dialog's images fit `max`. The running turn keeps its images, and
 * the first turn of the last branch, which its follow-ups send again, goes last.
 */
function dropImages(d: Dialog, max: number): void {
  const running = d.activeRequest?.turnId;
  const pinned = d.branches.at(-1)?.turns[0]?.turnId;
  const order = allTurns(d).filter((t) => t.attachments?.length && t.turnId !== running);
  order.sort((a, b) => Number(a.turnId === pinned) - Number(b.turnId === pinned));
  let total = allTurns(d).reduce((n, t) => n + (t.attachments ?? []).reduce((m, a) => m + a.bytes, 0), 0);
  for (const turn of order) {
    if (total <= max) break;
    total -= (turn.attachments ?? []).reduce((m, a) => m + a.bytes, 0);
    turn.attachments = undefined;
    turn.imagesDropped = true;
    d.trimmed = true;
  }
}

/** LRU: сверх лимитов вытесняются самые давние диалоги без активного запроса. */
export function pickEvictions(idx: Index, keepId: string, max = MAX_DIALOGS): string[] {
  const ids = Object.keys(idx);
  const candidates = ids
    .filter((id) => id !== keepId && !idx[id]?.active)
    .sort((a, b) => (idx[a]?.updatedAt ?? 0) - (idx[b]?.updatedAt ?? 0));
  let count = ids.length;
  let bytes = ids.reduce((n, id) => n + (idx[id]?.bytes ?? 0), 0);
  let att = ids.reduce((n, id) => n + (idx[id]?.attBytes ?? 0), 0);
  const out: string[] = [];
  for (const id of candidates) {
    if (count <= max && bytes <= DIALOGS_MAX_BYTES && att <= ATTACHMENTS_MAX_BYTES) break;
    out.push(id);
    count--;
    bytes -= idx[id]?.bytes ?? 0;
    att -= idx[id]?.attBytes ?? 0;
  }
  return out;
}

/** Keys of a document's dialog record and images, as the index knows them. */
const documentKeys = (id: string, entry: IndexEntry | undefined): string[] => [dlgKey(id), ...(entry?.att ?? []).map((a) => attKey(id, a))];

/**
 * Saves a dialog the caller holds the document lock for. Returns false and writes nothing if the dialog is stale: it was
 * read before its history was cleared or evicted, another save replaced it, or its tab has closed. A new dialog
 * (`newDialog`, revision 0) may replace whatever is stored. Throws StorageFullError if the browser refuses the write
 * even after FloatAI freed space.
 */
export function saveDialog(d: Dialog, kv: KV = sessionKV()): Promise<boolean> {
  return withLock(INDEX_LOCK, async () => {
    if (closedTabs.has(d.tabId)) return false;
    const idx = await loadIndex(kv);
    const entry = idx[d.documentId];
    const base = d.rev ?? 0;
    if (base > 0 && (!listed(entry, d) || (entry?.rev !== undefined && entry.rev !== base))) return false;

    // New images go into their own keys, written together with the record that refers to them.
    const blobs: Record<string, string> = {};
    for (const turn of allTurns(d)) {
      if (!turn.images?.length) continue;
      turn.attachments = turn.images.map((data) => {
        const id = randomId(8);
        blobs[id] = data;
        return { id, bytes: utf8(JSON.stringify(data)) };
      });
      turn.images = undefined;
    }
    const write = async (emergency: boolean): Promise<void> => {
      dropImages(d, emergency ? 0 : DIALOG_ATTACHMENTS_MAX_BYTES);
      trimDialog(d);
      const referenced = allTurns(d).flatMap((t) => t.attachments ?? []);
      const ids = new Set(referenced.map((a) => a.id));
      const saved: Dialog = { ...d, rev: base + 1, updatedAt: Date.now() };
      const next: IndexEntry = {
        tabId: d.tabId, updatedAt: saved.updatedAt, active: !!d.activeRequest, dialogId: d.dialogId, rev: saved.rev,
        bytes: byteSize(saved), att: [...ids], attBytes: referenced.reduce((n, a) => n + a.bytes, 0),
      };
      const nextIdx: Index = { ...idx, [d.documentId]: next };
      const evict = emergency
        ? Object.keys(nextIdx).filter((id) => id !== d.documentId && !nextIdx[id]?.active)
        : pickEvictions(nextIdx, d.documentId);
      const stale = [
        ...(entry?.att ?? []).filter((id) => !ids.has(id)).map((id) => attKey(d.documentId, id)),
        ...evict.flatMap((id) => documentKeys(id, idx[id])),
      ];
      for (const id of evict) delete nextIdx[id];
      const items: Record<string, unknown> = { [dlgKey(d.documentId)]: saved, [INDEX_KEY]: nextIdx };
      for (const [id, data] of Object.entries(blobs)) if (ids.has(id)) items[attKey(d.documentId, id)] = data;
      // Free space first when the browser already refused: the old images and evicted dialogs go before the write.
      if (emergency && stale.length) await kv.remove(stale);
      await kv.set(items);
      if (!emergency && stale.length) await kv.remove(stale);
      d.rev = saved.rev;
      d.updatedAt = saved.updatedAt;
    };
    try {
      await write(false);
    } catch {
      try {
        await write(true);
      } catch {
        throw new StorageFullError('storage refused the dialog');
      }
    }
    return true;
  });
}

/** The tab closed: its dialogs and their images go, and no later save for this tab is accepted. */
export function deleteDialogsForTab(tabId: number, kv: KV = sessionKV()): Promise<string[]> {
  return withLock(INDEX_LOCK, async () => {
    rememberClosed(tabId);
    const idx = await loadIndex(kv);
    const ids = Object.keys(idx).filter((id) => idx[id]?.tabId === tabId);
    if (!ids.length) return [];
    const keys = ids.flatMap((id) => documentKeys(id, idx[id]));
    for (const id of ids) delete idx[id];
    await kv.set({ [INDEX_KEY]: idx });
    await kv.remove(keys);
    return ids;
  });
}

/** Removes every dialog and image, including records the index lost. Dialogs read before this can no longer be saved. */
export function clearAllDialogs(kv: KV = sessionKV()): Promise<void> {
  return withLock(INDEX_LOCK, async () => {
    const keys = (await storedKeys(kv)).filter((k) => k.startsWith(DLG_PREFIX) || k.startsWith(ATT_PREFIX));
    await kv.remove([...keys, INDEX_KEY]);
  });
}

/**
 * Старт worker: запросы `in_flight` предыдущего экземпляра потеряны.
 * Ход помечается «Запрос прерван», автоповтора нет — повторить можно только вручную.
 * Recovery also drops index entries without a record, records without an index entry, and images that no listed
 * dialog refers to. It changes the index under INDEX_LOCK, then each interrupted dialog under its document lock, in the
 * usual order.
 */
export async function recoverInterrupted(kv: KV = sessionKV(), now = Date.now()): Promise<number> {
  const ids = await withLock(INDEX_LOCK, async () => {
    const idx = await loadIndex(kv);
    const keys = await storedKeys(kv);
    const records = new Set(keys.filter((k) => k.startsWith(DLG_PREFIX)).map((k) => k.slice(DLG_PREFIX.length)));
    const orphans = [...records].filter((id) => !idx[id]);
    const lost = Object.keys(idx).filter((id) => !records.has(id));
    for (const id of lost) delete idx[id];
    const strayImages = keys.filter((k) => {
      if (!k.startsWith(ATT_PREFIX)) return false;
      const entry = idx[attDocument(k)];
      return !entry?.att?.some((id) => attKey(attDocument(k), id) === k);
    });
    if (lost.length) await kv.set({ [INDEX_KEY]: idx });
    if (orphans.length || strayImages.length) await kv.remove([...orphans.map(dlgKey), ...strayImages]);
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
      return saveDialog(d, kv).catch(() => false);
    });
    if (done) recovered++;
  }
  return recovered;
}
