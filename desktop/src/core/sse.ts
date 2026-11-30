/**
 * Incremental parser for Server-Sent Events as providers send them for `stream: true`.
 * Feed it decoded text in any chunk sizes; it returns the `data:` payload of every complete event.
 */
export class SseParser {
  private buffer = '';
  private data: string[] = [];

  push(chunk: string): string[] {
    this.buffer += chunk;
    const out: string[] = [];
    for (;;) {
      const m = /\r\n|\r|\n/.exec(this.buffer);
      if (!m) break;
      // A lone \r at the very end may be the first half of \r\n: wait for the next chunk.
      if (m[0] === '\r' && m.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, m.index);
      this.buffer = this.buffer.slice(m.index + m[0].length);
      if (line === '') {
        if (this.data.length) out.push(this.data.join('\n'));
        this.data = [];
      } else if (line.startsWith('data:')) {
        this.data.push(line.slice(5).replace(/^ /, ''));
      }
      // comments (":"), "event:", "id:" and "retry:" lines are ignored
    }
    return out;
  }

  /** Whatever is left when the stream ends without a final blank line. */
  flush(): string[] {
    const out = this.buffer.length ? this.push('\n') : [];
    if (this.data.length) out.push(this.data.join('\n'));
    this.data = [];
    this.buffer = '';
    return out;
  }
}
