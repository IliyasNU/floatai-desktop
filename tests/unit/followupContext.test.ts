import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveApi } from '../../src/background/apiConfig';
import { connections } from '../../src/background/runtime';
import { retryTurn, submitFollowup, submitQuote } from '../../src/background/service';
import { saveSettings } from '../../src/background/settingsStore';
import { FOLLOWUP_QUESTION_NOTE } from '../../src/shared/contextBuilder';
import { BEST_EFFORT_QUESTION_PROMPT, DEFAULT_SYSTEM_PROMPT, QUESTION_SYSTEM_PROMPT } from '../../src/shared/templates';
import { fakeConn, installFakeChrome, lastState } from './fakeChrome';

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200 });
const failResponse = () => new Response(JSON.stringify({ error: { message: 'busy' } }), { status: 503 });

type Body = { messages: Array<{ role: string; content: unknown }> };
const KEY = 'sk-followup-key-777';
const COURSE = 'Category B: submitting the same work twice without permission.';
const QUESTION = 'Which category is it?\n\nВарианты ответа:\nВариант 1: Category A\nВариант 2: Category B';

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let session: ReturnType<typeof installFakeChrome>['session'];
let seq = 0;

beforeEach(async () => {
  ({ session } = installFakeChrome());
  fetchMock = vi.fn<typeof fetch>(async () => okResponse('{"answer":2}'));
  vi.stubGlobal('fetch', fetchMock);
  await saveApi({ baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: KEY });
});

afterEach(() => {
  vi.unstubAllGlobals();
  connections.clear();
});

function newConn() {
  const conn = fakeConn(`ctx-doc-${++seq}`, 900 + seq);
  connections.set(conn.documentId, conn);
  return conn;
}

const bodyOf = (call: number): Body => JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body)) as Body;
const text = (b: Body): string => JSON.stringify(b.messages);

async function askQuestion(conn: ReturnType<typeof newConn>): Promise<void> {
  await submitQuote(conn, {
    clientId: `q-${seq}`, kind: 'manual', text: QUESTION, hiddenExcluded: false, template: 'custom', choiceHint: 'question',
  });
  await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
}

async function followup(conn: ReturnType<typeof newConn>, id: string, question: string): Promise<void> {
  await submitFollowup(conn, { clientId: id, text: question });
  await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
}

describe('follow-ups keep the context of their question', () => {
  it('a follow-up to a question carries its course definitions and policy, and asks for plain text', async () => {
    await saveSettings({ courseContext: COURSE, answerPolicy: 'strict' });
    const conn = newConn();
    await askQuestion(conn);
    fetchMock.mockResolvedValueOnce(okResponse('Потому что это повторная сдача.'));
    await followup(conn, 'f1', 'Почему B?');
    const body = bodyOf(1);
    expect(body.messages[0]).toEqual({ role: 'system', content: `${QUESTION_SYSTEM_PROMPT}\n\n${FOLLOWUP_QUESTION_NOTE}` });
    expect(String(body.messages[1]?.content)).toContain(COURSE);
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(body.messages.at(-1)?.content).toBe('Почему B?');
    expect(text(body)).not.toContain(DEFAULT_SYSTEM_PROMPT);
  });

  it('settings changed after the question do not rewrite the context of its follow-ups', async () => {
    await saveSettings({ courseContext: COURSE, answerPolicy: 'strict' });
    const conn = newConn();
    await askQuestion(conn);
    await saveSettings({ courseContext: 'Category B: something else entirely.', answerPolicy: 'best_effort', systemPrompt: 'New reading rule' });
    await followup(conn, 'f2', 'А A?');
    const body = text(bodyOf(1));
    expect(body).toContain(COURSE);
    expect(body).not.toContain('something else entirely');
    expect(body).toContain(QUESTION_SYSTEM_PROMPT.slice(0, 40));
    expect(body).not.toContain(BEST_EFFORT_QUESTION_PROMPT.slice(60, 120));
  });

  it('a reading branch keeps the system instruction it started with', async () => {
    await saveSettings({ systemPrompt: 'Old reading rule' });
    const conn = newConn();
    await submitQuote(conn, { clientId: 'r1', kind: 'manual', text: 'Абзац', hiddenExcluded: false, template: 'explain' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    await saveSettings({ systemPrompt: 'New reading rule', courseContext: COURSE });
    await followup(conn, 'r2', 'Подробнее');
    expect(bodyOf(1).messages[0]).toEqual({ role: 'system', content: 'Old reading rule' });
    expect(text(bodyOf(1))).not.toContain(COURSE);
  });

  it('retry of a failed follow-up uses the branch context; retry of a failed question uses current settings and says so', async () => {
    await saveSettings({ courseContext: COURSE, answerPolicy: 'strict' });
    const conn = newConn();
    fetchMock.mockResolvedValueOnce(failResponse());
    await askQuestion(conn);
    const first = lastState(conn.events).dialog.branches[0]?.turns[0];
    expect(first?.status).toBe('error');
    await saveSettings({ courseContext: 'Updated definitions.', answerPolicy: 'best_effort' });
    await retryTurn(conn, { clientId: 'rt1', turnId: first!.turnId });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(text(bodyOf(1))).toContain('Updated definitions.');
    const retried = lastState(conn.events).dialog.branches[0]?.turns[0];
    expect(retried?.quote).toMatchObject({ courseContextChars: 'Updated definitions.'.length, answerPolicy: 'best_effort' });

    fetchMock.mockResolvedValueOnce(failResponse());
    await followup(conn, 'f3', 'Почему?');
    const failed = lastState(conn.events).dialog.branches[0]?.turns[1];
    expect(failed?.status).toBe('error');
    await saveSettings({ courseContext: 'Third version.' });
    await retryTurn(conn, { clientId: 'rt2', turnId: failed!.turnId });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    const body = text(bodyOf(3));
    expect(body).toContain('Updated definitions.');
    expect(body).not.toContain('Third version.');
  });

  it('a dialog stored by an earlier version, without a snapshot, still takes follow-ups', async () => {
    await saveSettings({ courseContext: COURSE });
    const conn = newConn();
    const dialog = {
      dialogId: 'legacy', documentId: conn.documentId, tabId: conn.tabId, origin: conn.origin, activeRequest: null,
      processed: [], seenClientIds: [], trimmed: false, updatedAt: 1,
      branches: [{
        branchId: 'b', source: 'manual',
        turns: [{
          turnId: 't0', kind: 'manual', status: 'done', answer: '{"answer":2}', startedAt: 1,
          quote: { text: QUESTION, length: 10, hash: 'h', hiddenExcluded: false, template: 'custom', translateLang: 'русский',
            customInstruction: '', choiceHint: 'question', answerPolicy: 'strict' },
        }],
      }],
    };
    await session.set({ [`dlg:${conn.documentId}`]: dialog, dlgIndex: { [conn.documentId]: { tabId: conn.tabId, updatedAt: 1, active: false } } });
    await followup(conn, 'f4', 'Почему?');
    const body = bodyOf(0);
    expect(body.messages[0]?.content).toContain(QUESTION_SYSTEM_PROMPT.slice(0, 40));
    // Today's course text is not put in place of the unknown text the old request had.
    expect(text(body)).not.toContain(COURSE);
    expect(lastState(conn.events).dialog.branches[0]?.turns[1]?.status).toBe('done');
  });

  it('the snapshot keeps no key and the page never receives the course text', async () => {
    await saveSettings({ courseContext: COURSE });
    const conn = newConn();
    await askQuestion(conn);
    await followup(conn, 'f5', 'Почему?');
    const stored = JSON.stringify(await session.get(null));
    expect(stored).toContain(COURSE);
    expect(stored).not.toContain(KEY);
    expect(JSON.stringify(conn.events)).not.toContain(COURSE);
    expect(JSON.stringify(conn.events)).not.toContain('"context"');
  });
});
