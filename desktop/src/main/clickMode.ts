import type { WindowFacts } from '../core/target';
import { HelperError, type HelperClient } from '../platform/windows/helperClient';
import type { MainEvent } from '../shared/ipc';
import type { MoodleService } from './moodle';

export class ClickMode {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private epoch = 0;
  private polling = false;
  private running = false;
  private activeSequence: number | null = null;
  private session = 0;
  private enabled = false;
  private auto = false;
  constructor(private helper: HelperClient, private service: MoodleService, private emit: (event: MainEvent) => void,
    private hide: () => void, private blocked: () => boolean, private disabled: () => void = () => undefined) {}

  async configure(enabled: boolean, auto: boolean): Promise<void> {
    this.stop(); this.enabled = enabled; this.auto = auto;
    const epoch = this.epoch;
    try { await this.helper.request('mouseWatch', { enabled }); }
    catch (error) {
      if (epoch !== this.epoch) return;
      this.stop(); throw error;
    }
    if (epoch !== this.epoch || !enabled) return;
    this.session = this.helper.sessionId;
    this.schedule(epoch);
  }
  stop(): void { this.epoch++; this.enabled = false; clearTimeout(this.timer); this.service.cancel(); }
  private schedule(epoch: number): void {
    this.timer = setTimeout(() => void this.poll(epoch), 200);
  }
  private async poll(epoch: number): Promise<void> {
    if (epoch !== this.epoch || !this.enabled) return;
    if (this.polling || !this.helper.idle) { this.schedule(epoch); return; }
    this.polling = true;
    try {
      if (this.session !== this.helper.sessionId) throw new Error('Системный помощник перезапустился. Включите режим клика заново');
      const r = await this.helper.request<{ sequence: number; click?: { window: WindowFacts; sequence: number; hits: string[]; ageMs: number } }>('mousePoll', {}, 4000);
      if (epoch !== this.epoch || !this.enabled) return;
      if (this.activeSequence !== null && r.sequence !== this.activeSequence) this.service.cancel();
      if (!this.running && !this.service.active && !this.blocked() && r.click?.hits.length && r.click.ageMs < 2500) {
        this.running = true; this.activeSequence = r.click.sequence;
        void this.process(r.click, epoch).finally(() => { this.running = false; this.activeSequence = null; });
      }
    } catch (error) {
      if (epoch !== this.epoch) return;
      if (error instanceof HelperError && error.code === 'watch_timeout') {
        // The click is skipped, never retried later; say so instead of staying silent.
        this.emit({ type: 'moodle-status', message: 'Не удалось быстро определить вопрос под курсором. Кликните по условию ещё раз' });
        return;
      }
      this.stop();
      void this.helper.request('mouseWatch', { enabled: false }).catch(() => undefined);
      this.disabled();
      this.emit({ type: 'notice', message: 'Режим клика остановлен: системный помощник недоступен. Включите режим заново', tone: 'error' });
    } finally {
      this.polling = false;
      if (epoch === this.epoch && this.enabled) this.schedule(epoch);
    }
  }
  private async process(click: { window: WindowFacts; sequence: number }, epoch: number): Promise<void> {
    let questionRead = false;
    try {
      this.hide();
      const page = await this.service.read(click.window, click.sequence);
      if (epoch !== this.epoch) return;
      questionRead = true;
      this.emit({ type: 'moodle-page', page });
      const qid = page.selected!;
      const q = page.questions.find((q) => q.id === qid)!;
      if (!this.auto || q.reason) {
        this.service.releaseClick();
        this.emit({ type: 'moodle-status', message: q.reason ?? 'Вопрос выбран. Откройте панель Moodle, чтобы проверить его и получить ответ' });
        return;
      }
      if (q.imageCount) {
        this.emit({ type: 'moodle-status', message: 'Подготавливаю изображения выбранного вопроса…' });
        await this.service.prepare(page.id, qid);
        if (epoch !== this.epoch) { this.service.cancel(); return; }
      }
      this.emit({ type: 'moodle-status', message: 'Получаю ответ на выбранный вопрос…' });
      const answer = await this.service.solve(page.id, qid, '');
      if (epoch !== this.epoch) { this.service.cancel(); return; }
      const applied = await this.service.apply(answer.id);
      this.emit({ type: 'moodle-status', message: applied.complete ? `Ответ применён: ${applied.applied}. Страница не отправлялась` : `Применение остановлено. Подтверждено: ${applied.applied}. Проверьте вопрос вручную` });
    } catch (error) {
      if (epoch !== this.epoch) return;
      // Expected stale clicks and unsupported elements must never steal focus or retry a paid request.
      this.emit({ type: 'moodle-status', message: questionRead && error instanceof Error ? `Ответ не применён: ${error.message.slice(0, 600)}` : 'Действие отменено или вопрос недоступен. Кликните по условию заново либо используйте панель Moodle' });
    }
  }
}
