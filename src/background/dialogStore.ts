import type { Branch, Dialog, Turn } from '../shared/types';
import { DIALOG_MAX_BYTES, DIALOG_MAX_TURNS, MAX_DIALOGS, PROCESSED_MAX } from '../shared/constants';
import { randomId } from '../shared/hash';
import { sessionKV, type KV } from './storage';

type IndexEntry = { tabId: number; updatedAt: number; active: boolean };
type Index = Record<string, IndexEntry>;

const dlgKey = (documentId: string): string => `dlg:${documentId}`;
const INDEX_KEY = 'dlgIndex';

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

async function loadIndex(kv: KV): Promise<Index> {
  const r = await kv.get(INDEX_KEY);
  const idx = r[INDEX_KEY];
  return idx && typeof idx === 'object' ? (idx as Index) : {};
}

export async function loadDialog(documentId: string, kv: KV = sessionKV()): Promise<Dialog | null> {
  const r = await kv.get(dlgKey(documentId));
  const d = r[dlgKey(documentId)];
  return isDialog(d) ? d : null;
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

export async function saveDialog(d: Dialog, kv: KV = sessionKV()): Promise<void> {
  trimDialog(d);
  d.updatedAt = Date.now();
  const idx = await loadIndex(kv);
  idx[d.documentId] = { tabId: d.tabId, updatedAt: d.updatedAt, active: !!d.activeRequest };
  const evict = pickEvictions(idx, d.documentId);
  for (const id of evict) delete idx[id];
  await kv.set({ [dlgKey(d.documentId)]: d, [INDEX_KEY]: idx });
  if (evict.length) await kv.remove(evict.map(dlgKey));
}

export async function deleteDialogsForTab(tabId: number, kv: KV = sessionKV()): Promise<string[]> {
  const idx = await loadIndex(kv);
  const ids = Object.keys(idx).filter((id) => idx[id]?.tabId === tabId);
  if (!ids.length) return [];
  for (const id of ids) delete idx[id];
  await kv.set({ [INDEX_KEY]: idx });
  await kv.remove(ids.map(dlgKey));
  return ids;
}

export async function clearAllDialogs(kv: KV = sessionKV()): Promise<void> {
  const idx = await loadIndex(kv);
  await kv.remove([...Object.keys(idx).map(dlgKey), INDEX_KEY]);
}

/**
 * Старт worker: запросы `in_flight` предыдущего экземпляра потеряны.
 * Ход помечается «Запрос прерван», автоповтора нет — повторить можно только вручную.
 */
export async function recoverInterrupted(kv: KV = sessionKV(), now = Date.now()): Promise<number> {
  const idx = await loadIndex(kv);
  let recovered = 0;
  for (const id of Object.keys(idx)) {
    const d = await loadDialog(id, kv);
    if (!d) {
      delete idx[id];
      continue;
    }
    const req = d.activeRequest;
    if (!req) continue;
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
    idx[id] = { tabId: d.tabId, updatedAt: d.updatedAt, active: false };
    await kv.set({ [dlgKey(id)]: d });
    recovered++;
  }
  await kv.set({ [INDEX_KEY]: idx });
  return recovered;
}
