import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveApi } from '../../src/background/apiConfig';
import { connections } from '../../src/background/runtime';
import { retryTurn, submitFollowup, submitQuote } from '../../src/background/service';
import { fakeConn, installFakeChrome, lastState } from './fakeChrome';
import { heldFetch } from './gate';

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200 });
const image = (n: number): string => `data:image/png;base64,${String(n).repeat(4000)}`;

let session: ReturnType<typeof installFakeChrome>['session'];
let failing = false;
let seq = 0;

beforeEach(async () => {
  ({ session } = installFakeChrome());
  const set = session.set.bind(session);
  session.set = async (items) => {
    if (failing) throw new Error('QUOTA_BYTES quota exceeded');
    return set(items);
  };
  failing = false;
  await saveApi({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-storage-fail-1' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  connections.clear();
});

function newConn() {
  const conn = fakeConn(`sf-doc-${++seq}`, 700 + seq);
  connections.set(conn.documentId, conn);
  return conn;
}

const quote = (text: string, images?: string[]) => ({
  clientId: `c-${Math.random().toString(16).slice(2)}`, kind: 'manual' as const, text, images, hiddenExcluded: false, template: 'explain' as const,
});

describe('storage failures', () => {
  it('a received answer the browser refuses to store is still shown, not left pending, and the user is told', async () => {
    const provider = heldFetch();
    vi.stubGlobal('fetch', provider.fetch);
    const conn = newConn();
    await submitQuote(conn, quote('Абзац'));
    await provider.started;
    failing = true;
    provider.reply(okResponse('Важный ответ'));
    await vi.waitFor(() => expect(conn.events.some((e) => e.type === 'SETTLED')).toBe(true));
    const turn = lastState(conn.events).dialog.branches[0]?.turns[0];
    expect(turn?.status).toBe('done');
    expect(turn?.answer).toBe('Важный ответ');
    expect(lastState(conn.events).dialog.busy).toBe(false);
    expect(conn.events).toContainEqual(expect.objectContaining({ type: 'NOTICE', message: expect.stringContaining('не сохранён') }));

    // Once storage works again, the next request builds on the shown answer.
    failing = false;
    vi.stubGlobal('fetch', vi.fn(async () => okResponse('Дальше')));
    await submitFollowup(conn, { clientId: 'next', text: 'Ещё?' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(lastState(conn.events).dialog.branches[0]?.turns.map((t) => t.answer)).toEqual(['Важный ответ', 'Дальше']);
    expect(JSON.stringify(await session.get(null))).toContain('Важный ответ');
  });

  it('a request whose journal cannot be stored is not sent and nothing waits', async () => {
    const fetchMock = vi.fn(async () => okResponse('x'));
    vi.stubGlobal('fetch', fetchMock);
    const conn = newConn();
    failing = true;
    const q = quote('Абзац');
    await submitQuote(conn, q);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(conn.events).toContainEqual({ type: 'NOTICE', message: expect.stringContaining('хранилище браузера переполнено'), clientId: q.clientId });
  });
});

describe('images kept apart from the dialog record', () => {
  it('a follow-up sends the stored images of its question again, and the page gets only their count', async () => {
    const fetchMock = vi.fn(async () => okResponse('ok'));
    vi.stubGlobal('fetch', fetchMock);
    const conn = newConn();
    await submitQuote(conn, quote('[Изображение 1] что на картинке?', [image(1), image(2)]));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    const record = (await session.get(`dlg:${conn.documentId}`))[`dlg:${conn.documentId}`];
    expect(JSON.stringify(record)).not.toContain('data:image');
    await submitFollowup(conn, { clientId: 'f', text: 'А цвет?' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const body = String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body);
    expect(body).toContain(image(1));
    expect(body).toContain(image(2));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(lastState(conn.events).dialog.branches[0]?.turns[0]?.quote?.imageCount).toBe(2);
    expect(JSON.stringify(conn.events)).not.toContain('data:image');
    expect(JSON.stringify(conn.events)).not.toContain('"attachments"');
  });

  it('a retry is refused when storage had to drop the images of its question', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const conn = newConn();
    await submitQuote(conn, quote('[Изображение 1] вопрос', [image(3)]));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    const turn = lastState(conn.events).dialog.branches[0]!.turns[0]!;
    expect(turn.status).toBe('error');
    const keys = Object.keys(await session.get(null)).filter((k) => k.startsWith('att:'));
    await session.remove(keys);
    await retryTurn(conn, { clientId: 'r', turnId: turn.turnId });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(conn.events.at(-2)).toEqual({ type: 'NOTICE', message: expect.stringContaining('Изображения этого вопроса удалены'), clientId: undefined });
  });
});
