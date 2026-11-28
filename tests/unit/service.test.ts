import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveApi } from '../../src/background/apiConfig';
import { handleOptions } from '../../src/background/optionsHandlers';
import { connections } from '../../src/background/runtime';
import { clearDialog, pushState, setAutoEnabled, submitFollowup, submitQuote } from '../../src/background/service';
import { saveSettings, saveUiPrefs } from '../../src/background/settingsStore';
import { fakeConn, installFakeChrome, lastState } from './fakeChrome';

const okResponse = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }), { status: 200 });

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let docSeq = 0;

beforeEach(async () => {
  installFakeChrome();
  fetchMock = vi.fn<typeof fetch>(async () => okResponse('Объяснение'));
  vi.stubGlobal('fetch', fetchMock);
  await saveApi({ baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: 'sk-secret-key-123' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  connections.clear();
});

function newConn() {
  const conn = fakeConn(`doc-${++docSeq}`);
  connections.set(conn.documentId, conn);
  return conn;
}

const quote = (text: string, kind: 'manual' | 'auto' = 'manual') => ({
  clientId: `client-${Math.random().toString(16).slice(2, 10)}`,
  kind,
  text,
  hiddenExcluded: false,
  template: 'explain' as const,
});

describe('worker: путь запроса', () => {
  it('одна цитата — ровно один запрос; ключ не попадает в сообщения окну', async () => {
    const conn = newConn();
    await submitQuote(conn, quote('Сложный абзац'));
    await vi.waitFor(() => expect(conn.events.some((e) => e.type === 'SETTLED')).toBe(true));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.example.com/v1/chat/completions');
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> };
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(body.messages[1]?.content).toContain('Сложный абзац');

    const st = lastState(conn.events);
    const turn = st.dialog.branches[0]?.turns[0];
    expect(turn?.status).toBe('done');
    expect(turn?.answer).toBe('Объяснение');
    expect(st.dialog.busy).toBe(false);
    expect(JSON.stringify(conn.events)).not.toContain('sk-secret-key-123');
    expect(JSON.stringify(conn.events)).not.toContain('api.example.com/v1');
  });

  it('уточняющий вопрос использует предыдущий обмен', async () => {
    const conn = newConn();
    await submitQuote(conn, quote('Цитата для уточнения'));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    await submitFollowup(conn, { clientId: 'client-followup-1', text: 'А что значит второе предложение?' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    const body = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { messages: Array<{ role: string; content: string }> };
    expect(body.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(body.messages[1]?.content).toContain('Цитата для уточнения');
    expect(body.messages[3]?.content).toBe('А что значит второе предложение?');
  });

  it('пока идёт запрос, второй не отправляется; повтор того же clientId игнорируется', async () => {
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    const conn = newConn();
    const first = quote('Первый');
    await submitQuote(conn, first);
    await submitQuote(conn, first); // повторная доставка
    await submitQuote(conn, quote('Второй'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(conn.events.some((e) => e.type === 'NOTICE')).toBe(true);
    release(okResponse('ok'));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(lastState(conn.events).dialog.branches).toHaveLength(1);
  });

  it('очистка во время запроса: запоздалый ответ не появляется', async () => {
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve))); // abort игнорируется
    const conn = newConn();
    await submitQuote(conn, quote('Будет очищено'));
    expect(lastState(conn.events).dialog.busy).toBe(true);
    await clearDialog(conn);
    release(okResponse('СТАРЫЙ ОТВЕТ'));
    await new Promise((r) => setTimeout(r, 30));
    const st = lastState(conn.events);
    expect(st.dialog.branches).toHaveLength(0);
    expect(JSON.stringify(conn.events.slice(-3))).not.toContain('СТАРЫЙ ОТВЕТ');
    expect(conn.events.some((e) => e.type === 'SETTLED')).toBe(false);
  });

  it('автозапрос без включённого режима не отправляется', async () => {
    const conn = newConn();
    await submitQuote(conn, quote('Авто без гранта', 'auto'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('автозапрос после явного включения — один запрос', async () => {
    const conn = newConn();
    await setAutoEnabled(conn, true);
    expect(lastState(conn.events).auto.enabled).toBe(true);
    await submitQuote(conn, quote('Авто с грантом', 'auto'));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastState(conn.events).dialog.branches[0]?.source).toBe('auto');
  });

  it('images go with a field reply only when it answers a question', async () => {
    const conn = newConn();
    const image = 'data:image/webp;base64,AAAA';
    const fieldQuote = { ...quote('What color is the square?'), template: 'custom' as const, images: [image], fieldReply: true as const };
    await submitQuote(conn, fieldQuote);
    await submitQuote(conn, { ...quote('Answer without a field'), fieldAnswer: 'text' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(conn.events.filter((e) => e.type === 'NOTICE')).toHaveLength(2);

    await submitQuote(conn, { ...fieldQuote, clientId: 'client-question-1', fieldAnswer: 'text' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { messages: Array<{ role: string; content: unknown }> };
    expect(body.messages.at(-1)?.content).toEqual([
      { type: 'text', text: expect.stringContaining('Верни только JSON-объект {"answer":"…"}') },
      { type: 'text', text: '[Изображение 1]' },
      { type: 'image_url', image_url: { url: image } },
    ]);
    expect(lastState(conn.events).dialog.branches[0]?.turns[0]?.quote?.fieldAnswer).toBe('text');
  });

  it('sends the course context with a question and never with a reading action', async () => {
    const context = 'Category B: submitting the same work twice without permission.';
    await saveSettings({ courseContext: context });
    const conn = newConn();
    const question = 'Which category is it?\n\nВарианты ответа:\nВариант 1: Category A\nВариант 2: Category B';
    await submitQuote(conn, { ...quote(question), template: 'custom', choiceHint: 'question' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    await submitQuote(conn, quote('Абзац для объяснения'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    const [asked, explained] = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string }> });
    expect(asked?.messages[0]?.content).toContain('общие знания');
    expect(asked?.messages[1]?.content).toContain(context);
    expect(explained?.messages[0]?.content).not.toContain('общие знания');
    expect(JSON.stringify(explained)).not.toContain(context);
    const turns = lastState(conn.events).dialog.branches.map((branch) => branch.turns[0]);
    expect(turns[0]?.quote?.courseContextChars).toBe(context.length);
    expect(turns[1]?.quote?.courseContextChars).toBeUndefined();
    // The page gets the length only, never the course text.
    expect(JSON.stringify(conn.events)).not.toContain(context);
  });

  it('sends a changed answer trigger to open windows with the other preferences intact', async () => {
    await saveSettings({ template: 'summary', maxSelectionChars: 3000, answerTrigger: 'selection' });
    const geometry = { ax: 'l' as const, ay: 't' as const, dx: 24, dy: 24, width: 420, height: 500 };
    await saveUiPrefs({ opacity: 80, geometry });
    const conn = newConn();
    await pushState(conn);
    const before = lastState(conn.events).prefs;
    expect(before.answerTrigger).toBe('selection');

    const result = await handleOptions({ type: 'OPT_SAVE_SETTINGS', settings: { answerTrigger: 'click' } });
    expect(result).toMatchObject({ ok: true, view: { settings: { answerTrigger: 'click', template: 'summary' } } });
    expect(lastState(conn.events).prefs).toEqual({ ...before, answerTrigger: 'click' });
    expect(before).toMatchObject({ template: 'summary', maxSelectionChars: 3000, opacity: 80, geometry });

    await handleOptions({ type: 'OPT_SAVE_SETTINGS', settings: { autoDelayMs: 500 } });
    expect(lastState(conn.events).prefs.answerTrigger).toBe('click');
    await handleOptions({ type: 'OPT_RESET' });
    expect(lastState(conn.events).prefs.answerTrigger).toBe('click');
  });

  it('refuses a click request when click mode is off and tells the page the current mode', async () => {
    await saveSettings({ answerTrigger: 'selection' });
    const conn = newConn();
    const click = { ...quote('Which planet is red?'), template: 'custom' as const, choiceHint: 'question' as const, trigger: 'click' as const };
    await submitQuote(conn, click);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(conn.events.at(-2)).toEqual({ type: 'NOTICE', message: 'Режим «По клику» выключен в настройках', clientId: click.clientId });
    expect(lastState(conn.events).prefs.answerTrigger).toBe('selection');

    await saveSettings({ answerTrigger: 'click' });
    // A click answers a question. Text picked from a selection or a box without a question is not a click request.
    await submitQuote(conn, { ...click, clientId: 'client-click-hint', choiceHint: true });
    await submitQuote(conn, { ...quote('Draft a reply'), template: 'custom', fieldReply: true, trigger: 'click' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(conn.events.slice(-2)).toEqual([
      expect.objectContaining({ type: 'NOTICE', message: 'Некорректное действие для выделенного текста' }),
      expect.objectContaining({ type: 'NOTICE', message: 'Некорректное действие для выделенного текста' }),
    ]);

    await submitQuote(conn, { ...click, clientId: 'client-click-ok' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastState(conn.events).dialog.branches[0]?.turns[0]).toMatchObject({ turnId: 'client-click-ok', quote: { choiceHint: 'question' } });
  });

  it('без разрешения на хост API запрос не уходит, пользователь видит действие', async () => {
    const env = installFakeChrome({ permission: false });
    await saveApi({ baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: 'sk-secret-key-123' });
    const conn = newConn();
    await submitQuote(conn, quote('Нет разрешения'));
    expect(fetchMock).not.toHaveBeenCalled();
    const turn = lastState(conn.events).dialog.branches[0]?.turns[0];
    expect(turn?.error).toMatchObject({ category: 'permission', openOptions: true });
    expect(env.state.permission).toBe(false);
  });
});
