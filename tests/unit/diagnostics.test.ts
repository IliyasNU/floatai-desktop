import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveApi } from '../../src/background/apiConfig';
import { cleanSample, readSamples, recordSample } from '../../src/background/diag';
import { handleOptions } from '../../src/background/optionsHandlers';
import { connections } from '../../src/background/runtime';
import { submitQuote } from '../../src/background/service';
import { saveSettings } from '../../src/background/settingsStore';
import { parseChatResponse } from '../../src/shared/classifyError';
import { DIAG_MAX_SAMPLES, readUsage, summarize } from '../../src/shared/diagnostics';
import { ClientCommandSchema } from '../../src/shared/messages';
import { fakeConn, installFakeChrome, lastState } from './fakeChrome';

const KEY = 'sk-diag-secret-key-99';

describe('provider usage', () => {
  it('keeps the counts a provider sends and tolerates missing or unknown fields', () => {
    expect(readUsage({ prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, prompt_tokens_details: { cached_tokens: 100 },
      completion_tokens_details: { reasoning_tokens: 12 }, cost: 0.12, extra: 'x' }))
      .toEqual({ prompt: 120, completion: 30, total: 150, cached: 100, reasoning: 12 });
    expect(readUsage({ input_tokens: 5, output_tokens: 7 })).toEqual({ prompt: 5, completion: 7 });
    expect(readUsage({ prompt_tokens: 'many', completion_tokens: -1 })).toBeUndefined();
    expect(readUsage(null)).toBeUndefined();
    expect(readUsage(undefined)).toBeUndefined();
    const body = JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } });
    expect(parseChatResponse(body)).toMatchObject({ ok: true, usage: { prompt: 3, completion: 1 } });
    expect(parseChatResponse(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }))).toMatchObject({ ok: true, usage: undefined });
  });
});

describe('the local diagnostics log', () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  beforeEach(async () => {
    installFakeChrome();
    fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'Объяснение' }, finish_reason: 'stop' }], usage: { prompt_tokens: 42, completion_tokens: 7 },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await saveApi({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: KEY });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    connections.clear();
  });

  it('records nothing while it is off, which is the default', async () => {
    await recordSample({ phase: 'extract', ms: 3 });
    expect(await readSamples()).toEqual([]);
  });

  it('records request timings and token counts without any key, text or address, and the turn keeps the counts', async () => {
    await saveSettings({ diagnostics: true });
    const conn = fakeConn('diag-doc', 501);
    connections.set(conn.documentId, conn);
    await submitQuote(conn, { clientId: 'd1', kind: 'manual', text: 'Секретная цитата', hiddenExcluded: false, template: 'explain' });
    await vi.waitFor(() => expect(lastState(conn.events).dialog.busy).toBe(false));
    await vi.waitFor(async () => expect((await readSamples()).some((s) => s.phase === 'request')).toBe(true));
    const samples = await readSamples();
    expect(samples.find((s) => s.phase === 'request')).toMatchObject({ kind: 'manual', ok: true, category: 'ok', usage: { prompt: 42, completion: 7 } });
    expect(samples.some((s) => s.phase === 'storage')).toBe(true);
    const log = JSON.stringify(samples);
    for (const secret of [KEY, 'Секретная цитата', 'Объяснение', 'api.example.com', 'example.com', 'Bearer']) expect(log).not.toContain(secret);
    expect(lastState(conn.events).dialog.branches[0]?.turns[0]?.usage).toEqual({ prompt: 42, completion: 7 });
    expect(lastState(conn.events).prefs.diagnostics).toBe(true);
  });

  it('keeps at most the last samples, and turning it off or clearing removes them', async () => {
    await saveSettings({ diagnostics: true });
    for (let i = 0; i < DIAG_MAX_SAMPLES + 20; i++) await recordSample({ phase: 'apply', ms: i });
    const samples = await readSamples();
    expect(samples).toHaveLength(DIAG_MAX_SAMPLES);
    expect(samples[0]?.ms).toBe(20);
    expect(summarize(samples).phases.find((p) => p.phase === 'apply')).toMatchObject({ count: DIAG_MAX_SAMPLES, maxMs: DIAG_MAX_SAMPLES + 19 });
    await handleOptions({ type: 'OPT_DIAG_CLEAR' });
    expect(await readSamples()).toEqual([]);
    await recordSample({ phase: 'apply', ms: 1 });
    await handleOptions({ type: 'OPT_SAVE_SETTINGS', settings: { diagnostics: false } });
    expect(await readSamples()).toEqual([]);
  });

  it('accepts only numbers and fixed names from the page', () => {
    const page = { type: 'DIAG', phase: 'apply', ms: 12, kind: 'select', ok: true };
    expect(ClientCommandSchema.safeParse(page).success).toBe(true);
    expect(ClientCommandSchema.safeParse({ ...page, text: 'answer' }).success).toBe(false);
    expect(ClientCommandSchema.safeParse({ ...page, phase: 'request' }).success).toBe(false);
    expect(ClientCommandSchema.safeParse({ ...page, kind: 'https://moodle.example/quiz' }).success).toBe(false);
    const cleaned = cleanSample({ phase: 'extract', ms: 1.234, kind: 'bogus' as never, url: 'https://x' } as never);
    expect(cleaned).toEqual({ at: expect.any(Number), phase: 'extract', ms: 1.2 });
  });
});
