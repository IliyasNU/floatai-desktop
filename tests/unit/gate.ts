import type { KV } from '../../src/background/storage';

type Op = 'get' | 'set' | 'remove';
type Match = (arg: unknown) => boolean;

export interface Hold {
  /** Resolves when the held call has started; the call itself waits for `release`. */
  reached: Promise<void>;
  release(): void;
}

/**
 * Holds chosen storage calls of a KV so a test can run another operation in between. Deterministic: nothing depends on
 * timers or sleeps. `holdNext('set', match)` holds the next `set` whose argument matches until `release()`.
 */
export function gate(kv: KV): KV & { holdNext(op: Op, match?: Match): Hold } {
  const waiting: { op: Op; match: Match; hold: { resolveReached(): void; released: Promise<void> } }[] = [];
  const wrap = <A extends unknown[], R>(op: Op, fn: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    const index = waiting.findIndex((w) => w.op === op && w.match(args[0]));
    if (index >= 0) {
      const [w] = waiting.splice(index, 1);
      w!.hold.resolveReached();
      await w!.hold.released;
    }
    return fn(...args);
  };
  const target = kv as KV & { holdNext(op: Op, match?: Match): Hold };
  const get = kv.get.bind(kv);
  const set = kv.set.bind(kv);
  const remove = kv.remove.bind(kv);
  target.get = wrap('get', get);
  target.set = wrap('set', set);
  target.remove = wrap('remove', remove);
  target.holdNext = (op, match = () => true) => {
    let resolveReached!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((r) => (resolveReached = r));
    const released = new Promise<void>((r) => (release = r));
    waiting.push({ op, match, hold: { resolveReached, released } });
    return { reached, release };
  };
  return target;
}

/** Lets every queued promise job and zero-delay task run. Not a sleep: it waits for no wall-clock time. */
export async function drain(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setTimeout(r, 0));
}

/** A fetch whose reply the test sends when it wants. */
export function heldFetch(): { fetch: typeof fetch; started: Promise<void>; reply(r: Response): void } {
  let reply!: (r: Response) => void;
  let start!: () => void;
  const started = new Promise<void>((r) => (start = r));
  const response = new Promise<Response>((r) => (reply = r));
  const fetchImpl = (async () => {
    start();
    return response;
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, started, reply };
}
