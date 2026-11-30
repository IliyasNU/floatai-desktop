import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MOCK_KEY = 'mock-key-7c1e5a90f3b24d68';
/** A reply callback may return this to make the provider fail with HTTP 500. */
export const HTTP_500 = '__mock_http_500__';

export interface Recorded {
  path: string;
  auth: string | undefined;
  body: { model?: string; stream?: boolean; messages?: Array<{ role: string; content: unknown }> } | null;
}

/**
 * An OpenAI-compatible fake provider on 127.0.0.1. The last user message picks the behaviour:
 * [slow] streams slowly, [error500] fails, [drop] breaks the connection mid-stream, [hang] never answers,
 * [multiline] answers with two lines. Anything else streams "Ответ: <info>".
 */
export async function startMockProvider(reply?: (body: Recorded['body']) => string | undefined, delayMs: () => number = () => 0): Promise<{ url: string; requests: Recorded[]; close: () => Promise<void> }> {
  const requests: Recorded[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    req.on('end', () => {
      let body: Recorded['body'] = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      requests.push({ path: req.url ?? '', auth: req.headers.authorization, body });
      if (req.headers.authorization !== `Bearer ${MOCK_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-vision' }, { id: 'mock-small' }] }));
        return;
      }
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || !body) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
        return;
      }
      const msgs = body.messages ?? [];
      const last = msgs[msgs.length - 1];
      const parts = Array.isArray(last?.content) ? (last.content as Array<{ type: string; text?: string }>) : [{ type: 'text', text: String(last?.content ?? '') }];
      const text = parts.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n');
      const images = parts.filter((p) => p.type === 'image_url').length;

      if (text.includes('[error500]')) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock server failure' } }));
        return;
      }
      if (text.includes('[hang]')) return;

      let answer = `Ответ: images=${images} turns=${msgs.length}`;
      if (text.includes('[multiline]')) answer = 'Первая строка ответа\nВторая строка ответа';
      if (text.includes('[short]')) answer = 'Короткий ответ 42';
      answer = reply?.(body) ?? answer;
      if (answer === HTTP_500) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mock server failure' } }));
        return;
      }
      if (!body.stream) {
        const send = () => { if (!res.destroyed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answer }, finish_reason: 'stop' }] })); } };
        if (delayMs() > 0) setTimeout(send, delayMs()); else send();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      const slow = text.includes('[slow]');
      const drop = text.includes('[drop]');
      const pieces = slow ? Array.from({ length: 60 }, (_, i) => `часть${i} `) : answer.match(/.{1,4}/gs) ?? [answer];
      let i = 0;
      const tick = (): void => {
        if (res.destroyed) return;
        if (drop && i === 3) {
          res.socket?.destroy();
          return;
        }
        if (i < pieces.length) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i] } }] })}\n\n`);
          i++;
          setTimeout(tick, slow ? 150 : 5);
          return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      };
      tick();
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}
