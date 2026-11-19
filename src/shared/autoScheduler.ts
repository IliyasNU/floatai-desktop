import { AUTO_MAX_PER_MINUTE } from './constants';

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AutoSnapshot {
  hash: string;
  text: string;
  hiddenExcluded: boolean;
  tooLong: boolean;
  length: number;
}

export interface Candidate extends AutoSnapshot {
  readyAt: number;
  /** Задержка истекла, но идёт другой запрос: отправим после него. */
  queued: boolean;
}

export type AutoNotice =
  | { kind: 'processed' }
  | { kind: 'too_long'; length: number }
  | { kind: 'dropped'; reason: string }
  | { kind: 'rate_limited' };

export interface AutoDeps {
  clock: Clock;
  isBusy(): boolean;
  isProcessed(hash: string): boolean;
  /** Причина, по которой отправлять нельзя (окно скрыто, вкладка неактивна…), или null. */
  blockReason(): string | null;
  /** hash текущего выделения — повторная проверка текста перед отправкой. */
  currentHash(): string | null;
  send(candidate: Candidate): void;
  onRateLimited(): void;
  onChange(): void;
}

export interface AutoConfig {
  enabled: boolean;
  paused: boolean;
  delayMs: number;
}

/**
 * Автоотправка: один кандидат (последнее выделение) и локальный таймер.
 * Не зависит от DOM и chrome.* — проверяется unit-тестами с управляемыми часами.
 */
export class AutoScheduler {
  private cfg: AutoConfig = { enabled: false, paused: false, delayMs: 2000 };
  private cand: Candidate | null = null;
  private timer: unknown = null;
  private sent: number[] = [];
  private noticeValue: AutoNotice | null = null;

  constructor(
    private readonly deps: AutoDeps,
    private readonly maxPerMinute = AUTO_MAX_PER_MINUTE,
  ) {}

  get candidate(): Candidate | null {
    return this.cand;
  }

  get notice(): AutoNotice | null {
    return this.noticeValue;
  }

  get active(): boolean {
    return this.cfg.enabled && !this.cfg.paused;
  }

  get config(): AutoConfig {
    return this.cfg;
  }

  configure(next: AutoConfig): void {
    const delayChanged = next.delayMs !== this.cfg.delayMs;
    this.cfg = { ...next };
    if (!this.active) {
      this.drop(null);
      return;
    }
    if (delayChanged && this.cand) {
      // Смена задержки перезапускает отсчёт текущего кандидата.
      this.cand.readyAt = this.deps.clock.now() + this.cfg.delayMs;
      if (!this.cand.queued) this.arm(this.cfg.delayMs);
      this.deps.onChange();
    }
  }

  /** Новое состояние выделения после доверенного жеста (null — выделение снято). */
  offer(snap: AutoSnapshot | null): void {
    if (!this.active) return;
    if (!snap) {
      this.drop(null);
      return;
    }
    if (this.cand && this.cand.hash === snap.hash) return; // то же выделение — ничего
    if (snap.tooLong) {
      this.drop({ kind: 'too_long', length: snap.length });
      return;
    }
    if (this.deps.isProcessed(snap.hash)) {
      this.drop({ kind: 'processed' });
      return;
    }
    this.cand = { ...snap, readyAt: this.deps.clock.now() + this.cfg.delayMs, queued: false };
    this.noticeValue = null;
    this.arm(this.cfg.delayMs);
    this.deps.onChange();
  }

  /** pointerdown на странице, скрытие вкладки, «Стоп», уход со страницы. */
  cancel(): void {
    this.drop(null);
  }

  /** Ручной клик по той же цитате снимает ожидание автоотправки. */
  takeForManual(hash: string): void {
    if (this.cand?.hash === hash) this.drop(null);
  }

  /** Активный запрос завершился. Системная ошибка сбрасывает кандидата. */
  onSettled(systemic: boolean): void {
    if (systemic) {
      this.drop(null);
      return;
    }
    const c = this.cand;
    if (!c || !this.active) return;
    c.queued = false;
    const wait = c.readyAt - this.deps.clock.now();
    if (wait <= 0) this.fire();
    else {
      this.arm(wait);
      this.deps.onChange();
    }
  }

  private arm(ms: number): void {
    this.disarm();
    this.timer = this.deps.clock.setTimeout(() => {
      this.timer = null;
      this.fire();
    }, Math.max(0, ms));
  }

  private disarm(): void {
    if (this.timer !== null) {
      this.deps.clock.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private drop(notice: AutoNotice | null): void {
    const changed = this.cand !== null || this.noticeValue !== notice;
    this.disarm();
    this.cand = null;
    this.noticeValue = notice;
    if (changed) this.deps.onChange();
  }

  private fire(): void {
    const c = this.cand;
    if (!c || !this.active) return;
    if (this.deps.isBusy()) {
      c.queued = true;
      this.deps.onChange();
      return;
    }
    const reason = this.deps.blockReason();
    if (reason) {
      this.drop({ kind: 'dropped', reason });
      return;
    }
    if (this.deps.currentHash() !== c.hash) {
      this.drop({ kind: 'dropped', reason: 'выделение изменилось' });
      return;
    }
    if (this.deps.isProcessed(c.hash)) {
      this.drop({ kind: 'processed' });
      return;
    }
    const now = this.deps.clock.now();
    this.sent = this.sent.filter((t) => now - t < 60_000);
    if (this.sent.length >= this.maxPerMinute) {
      this.drop({ kind: 'rate_limited' });
      this.deps.onRateLimited();
      return;
    }
    this.sent.push(now);
    this.cand = null;
    this.noticeValue = null;
    this.deps.send(c);
    this.deps.onChange();
  }
}

export function describeNotice(n: AutoNotice | null, maxChars: number): string | null {
  if (!n) return null;
  switch (n.kind) {
    case 'processed':
      return 'уже обработано';
    case 'too_long':
      return `слишком длинное: ${n.length.toLocaleString('ru-RU')} / ${maxChars.toLocaleString('ru-RU')}`;
    case 'dropped':
      return `не отправлено — ${n.reason}`;
    case 'rate_limited':
      return 'слишком частые автозапросы';
  }
}
