import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoScheduler, type AutoSnapshot, type Candidate, type Clock } from '../../src/shared/autoScheduler';

/** Управляемые часы: время двигается только вручную. */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (h) => {
      timers.delete(h as number);
    },
  };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].fn();
    }
    now = target;
  };
  return { clock, advance, get now() { return now; } };
}

const snap = (text: string, extra: Partial<AutoSnapshot> = {}): AutoSnapshot => ({
  hash: `h:${text}`,
  text,
  hiddenExcluded: false,
  tooLong: false,
  length: text.length,
  ...extra,
});

function setup(delayMs = 2000) {
  const t = fakeClock();
  const state = { busy: false, processed: new Set<string>(), current: null as string | null, block: null as string | null };
  const sent: Candidate[] = [];
  const onRateLimited = vi.fn();
  const s = new AutoScheduler({
    clock: t.clock,
    isBusy: () => state.busy,
    isProcessed: (h) => state.processed.has(h),
    blockReason: () => state.block,
    currentHash: () => state.current,
    send: (c) => {
      sent.push(c);
      state.processed.add(c.hash);
      state.busy = true;
    },
    onRateLimited,
    onChange: () => undefined,
  });
  s.configure({ enabled: true, paused: false, delayMs });
  const select = (text: string, extra: Partial<AutoSnapshot> = {}) => {
    state.current = `h:${text}`;
    s.offer(snap(text, extra));
  };
  const settle = (systemic = false) => {
    state.busy = false;
    s.onSettled(systemic);
  };
  return { t, s, state, sent, select, settle, onRateLimited };
}

describe('AutoScheduler', () => {
  let env: ReturnType<typeof setup>;
  beforeEach(() => {
    env = setup();
  });

  it('выключенный режим не отправляет ничего', () => {
    env.s.configure({ enabled: false, paused: false, delayMs: 2000 });
    env.select('Абзац');
    env.t.advance(10_000);
    expect(env.sent).toHaveLength(0);
  });

  it('стабильное выделение даёт ровно один запрос после задержки', () => {
    env.select('Абзац');
    env.t.advance(1999);
    expect(env.sent).toHaveLength(0);
    env.t.advance(1);
    expect(env.sent.map((c) => c.text)).toEqual(['Абзац']);
    env.select('Абзац'); // повторное событие того же выделения
    env.t.advance(5000);
    expect(env.sent).toHaveLength(1);
  });

  it('повторные события того же выделения не перезапускают отсчёт', () => {
    env.select('Абзац');
    env.t.advance(1500);
    env.select('Абзац');
    env.t.advance(500);
    expect(env.sent).toHaveLength(1);
  });

  it('A → B → C во время обработки A: отправляется только C и только после ответа на A', () => {
    env.select('A');
    env.t.advance(2000);
    expect(env.sent.map((c) => c.text)).toEqual(['A']);
    env.select('B');
    env.t.advance(500);
    env.select('C');
    env.t.advance(2000); // задержка C истекла, но A ещё в работе
    expect(env.s.candidate?.queued).toBe(true);
    expect(env.sent).toHaveLength(1);
    env.settle();
    expect(env.sent.map((c) => c.text)).toEqual(['A', 'C']);
  });

  it('если A ответил раньше, C ждёт окончания своей задержки', () => {
    env.select('A');
    env.t.advance(2000);
    env.select('C');
    env.t.advance(500);
    env.settle();
    expect(env.sent).toHaveLength(1);
    env.t.advance(1499);
    expect(env.sent).toHaveLength(1);
    env.t.advance(1);
    expect(env.sent.map((c) => c.text)).toEqual(['A', 'C']);
  });

  it('клик по странице в конце задержки снимает кандидата', () => {
    env.select('Абзац');
    env.t.advance(1950);
    env.s.cancel(); // pointerdown на странице
    env.t.advance(5000);
    expect(env.sent).toHaveLength(0);
  });

  it('ручной клик по той же цитате снимает ожидание автоотправки', () => {
    env.select('Абзац');
    env.t.advance(1999);
    env.s.takeForManual('h:Абзац');
    env.t.advance(5000);
    expect(env.sent).toHaveLength(0);
  });

  it('пауза сбрасывает кандидата, возобновление не отправляет старое выделение', () => {
    env.select('Абзац');
    env.t.advance(1000);
    env.s.configure({ enabled: true, paused: true, delayMs: 2000 });
    env.t.advance(5000);
    env.s.configure({ enabled: true, paused: false, delayMs: 2000 });
    env.t.advance(5000);
    expect(env.sent).toHaveLength(0);
  });

  it('уход со вкладки или неактивное окно: проверка перед отправкой не проходит', () => {
    env.select('Абзац');
    env.state.block = 'вкладка неактивна';
    env.t.advance(2000);
    expect(env.sent).toHaveLength(0);
    expect(env.s.notice).toEqual({ kind: 'dropped', reason: 'вкладка неактивна' });
  });

  it('текст изменился к моменту отправки — кандидат удаляется', () => {
    env.select('Абзац');
    env.state.current = 'h:другое';
    env.t.advance(2000);
    expect(env.sent).toHaveLength(0);
  });

  it('слишком длинное выделение не становится кандидатом', () => {
    env.select('Огромный', { tooLong: true, length: 12345 });
    env.t.advance(5000);
    expect(env.sent).toHaveLength(0);
    expect(env.s.notice).toEqual({ kind: 'too_long', length: 12345 });
  });

  it('уже обработанный текст повторно автоматически не уходит', () => {
    env.state.processed.add('h:Абзац');
    env.select('Абзац');
    env.t.advance(5000);
    expect(env.sent).toHaveLength(0);
    expect(env.s.notice).toEqual({ kind: 'processed' });
  });

  it('системная ошибка сбрасывает ожидающего кандидата', () => {
    env.select('A');
    env.t.advance(2000);
    env.select('B');
    env.t.advance(2000);
    env.settle(true);
    env.t.advance(5000);
    expect(env.sent.map((c) => c.text)).toEqual(['A']);
  });

  it('смена задержки перезапускает отсчёт', () => {
    env.select('Абзац');
    env.t.advance(1500);
    env.s.configure({ enabled: true, paused: false, delayMs: 5000 });
    env.t.advance(4999);
    expect(env.sent).toHaveLength(0);
    env.t.advance(1);
    expect(env.sent).toHaveLength(1);
  });

  it('не больше 20 автозапросов в минуту', () => {
    for (let i = 0; i < 21; i++) {
      env.select(`P${i}`);
      env.t.advance(2000);
      env.settle();
    }
    expect(env.sent).toHaveLength(20);
    expect(env.onRateLimited).toHaveBeenCalledTimes(1);
  });

  it('снятие выделения очищает кандидата', () => {
    env.select('Абзац');
    env.s.offer(null);
    env.t.advance(5000);
    expect(env.sent).toHaveLength(0);
  });
});
