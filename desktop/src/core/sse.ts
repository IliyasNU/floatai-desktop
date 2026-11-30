/** Thrown when one line or one event grows past the limit, so a broken stream cannot fill memory. */
export class SseEventTooLarge extends Error {
  constructor() {
    super('Server-Sent Event is too large');
  }
}

/** Largest line or event (in UTF-16 characters) the parser keeps. A normal chunk of a chat answer is far smaller. */
export const SSE_MAX_EVENT_CHARS = 1024 * 1024;

/**
 * Incremental parser for Server-Sent Events as providers send them for `stream: true`.
 * Feed it decoded text in any chunk sizes; it returns the `data:` payload of every complete event.
 * LF, CRLF and CR line ends are accepted, also when a CRLF pair is split between chunks.
 * A line or an event longer than `maxEventChars` throws SseEventTooLarge.
 */
export class SseParser {
  private buffer = '';
  private data: string[] = [];
  private dataChars = 0;
  /** Length of the buffer start already known to hold no line end, so a long line is not scanned again. */
  private scanned = 0;

  constructor(private readonly maxEventChars = SSE_MAX_EVENT_CHARS) {}

  push(chunk: string): string[] {
    this.buffer += chunk;
    const out: string[] = [];
    for (;;) {
      const end = this.lineEnd();
      if (end < 0) break;
      const line = this.buffer.slice(0, end);
      const width = this.buffer[end] === '\r' && this.buffer[end + 1] === '\n' ? 2 : 1;
      this.buffer = this.buffer.slice(end + width);
      this.scanned = 0;
      if (line === '') {
        if (this.data.length) out.push(this.data.join('\n'));
        this.data = [];
        this.dataChars = 0;
      } else if (line === 'data' || line.startsWith('data:')) {
        // "data" without a colon is a data line with an empty value
        const value = line.slice(5).replace(/^ /, '');
        this.dataChars += value.length + 1;
        if (this.dataChars > this.maxEventChars) throw new SseEventTooLarge();
        this.data.push(value);
      }
      // comments (":"), "event:", "id:" and "retry:" lines are ignored
    }
    if (this.buffer.length > this.maxEventChars) throw new SseEventTooLarge();
    return out;
  }

  /** Whatever is left when the stream ends without a final blank line. */
  flush(): string[] {
    const out = this.buffer.length ? this.push('\n') : [];
    if (this.data.length) out.push(this.data.join('\n'));
    this.data = [];
    this.dataChars = 0;
    this.buffer = '';
    this.scanned = 0;
    return out;
  }

  /** Index of the next line end, or -1. A lone \r at the very end may be the first half of \r\n: wait for more. */
  private lineEnd(): number {
    for (let i = this.scanned; i < this.buffer.length; i++) {
      const c = this.buffer.charCodeAt(i);
      if (c === 10) return i;
      if (c === 13) {
        if (i === this.buffer.length - 1) {
          this.scanned = i;
          return -1;
        }
        return i;
      }
    }
    this.scanned = this.buffer.length;
    return -1;
  }
}
