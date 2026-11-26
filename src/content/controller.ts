import { AutoScheduler, describeNotice, type Candidate } from '../shared/autoScheduler';
import { clampRect, clampResize, resolveGeometry, toStored, type Rect, type ResolvedRect } from '../shared/geometry';
import { randomId } from '../shared/hash';
import type { ClientCommand } from '../shared/messages';
import { isSystemicError, type ClientState, type ServerEvent, type TemplateId } from '../shared/types';
import { choicesUnchanged, isEmptyTextField, readFieldContext, writeFieldReply, type ChoiceGroup } from './fieldReply';
import { PortClient } from './port';
import { SelectionWatcher, type SelectionSnapshot, type SnapCause } from './selection';
import { createStore, type Store } from './store';

export interface ViewState {
  visible: boolean;
  minimized: boolean;
  server: ClientState | null;
  snapshot: SelectionSnapshot | null;
  button: { x: number; y: number } | null;
  auto: { readyAt: number | null; queued: boolean; notice: string | null };
  confirmAuto: boolean;
  toast: string | null;
  toastInHiddenWindow: boolean;
  fieldReply: { stage: 'pick' } | { stage: 'review'; text: string; truncated: boolean; groupCount: number } | null;
  unread: boolean;
  rect: ResolvedRect;
  opacity: number;
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

export class Controller {
  readonly store: Store<ViewState>;
  private readonly port: PortClient;
  private readonly watcher: SelectionWatcher;
  private readonly scheduler: AutoScheduler;
  private awaitingAck = false;
  private lastSettledSystemic = false;
  private geometryReady = false;
  private disposed = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private opacityTimer: ReturnType<typeof setTimeout> | null = null;
  private fieldTarget: { field: HTMLInputElement | HTMLTextAreaElement; groups: ChoiceGroup[]; url: string; edited: AbortController } | null = null;
  private fieldRequest: { id: string; timer: ReturnType<typeof setTimeout>; accepted: boolean } | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly container: HTMLElement,
    private readonly teardown: () => void,
  ) {
    this.store = createStore<ViewState>({
      visible: true,
      minimized: false,
      server: null,
      snapshot: null,
      button: null,
      auto: { readyAt: null, queued: false, notice: null },
      confirmAuto: false,
      toast: null,
      toastInHiddenWindow: false,
      fieldReply: null,
      unread: false,
      rect: resolveGeometry(null, window.innerWidth, window.innerHeight),
      opacity: 95,
    });

    this.port = new PortClient({
      onEvent: (e) => this.onEvent(e),
      onDisconnect: (orphaned) => this.onDisconnect(orphaned),
      hello: () => ({ type: 'HELLO', visible: this.store.get().visible, minimized: this.store.get().minimized }),
    });

    this.scheduler = new AutoScheduler({
      clock: {
        now: () => performance.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      },
      isBusy: () => this.isBusy(),
      isProcessed: (h) => this.store.get().server?.dialog.processed.includes(h) ?? false,
      blockReason: () => this.autoBlockReason(),
      currentHash: () => this.watcher.currentHash(),
      send: (c) => this.sendAuto(c),
      onRateLimited: () => this.send({ type: 'AUTO_PAUSE', reason: 'слишком частые автозапросы' }),
      onChange: () => this.syncAuto(),
    });

    this.watcher = new SelectionWatcher({
      isOwnNode: (n) => !!n && (n === this.host || this.host.contains(n)),
      isOwnEvent: (e) => e.composedPath().includes(this.host),
      isOwnOrEditable: (el) => el === this.host || el.matches(EDITABLE) || (el instanceof HTMLElement && el.isContentEditable),
      maxChars: () => this.store.get().server?.prefs.maxSelectionChars ?? 10000,
      onSnapshot: (s, cause) => this.onSnapshot(s, cause),
      onCleared: () => this.onCleared(),
      onPagePointerDown: () => this.onCleared(),
      onViewportChange: () => this.onViewportChange(),
      onVisibility: (v) => this.onVisibility(v),
      onPageHide: () => this.onPageHide(),
      onPageShow: (persisted) => {
        if (persisted) this.port.ensure();
      },
    });
  }

  start(): void {
    this.watcher.start();
    this.port.ensure();
    this.watcher.emitInitial();
  }

  // ——— окно ———

  toggle(): void {
    if (this.store.get().visible) this.hide();
    else this.show();
  }

  show(): void {
    this.store.set({ visible: true, rect: clampRect(this.store.get().rect, innerWidth, innerHeight) });
    this.reportWindow();
    this.watcher.emitInitial();
  }

  /** «Скрыть»: FloatAI спит — кнопки нет, автоотправка на паузе. */
  hide(): void {
    this.cancelFieldSetup();
    this.store.set({ visible: false, snapshot: null, button: null, confirmAuto: false });
    this.scheduler.cancel();
    this.syncScheduler();
    this.reportWindow();
  }

  minimize(): void {
    this.cancelFieldSetup();
    this.store.set({ minimized: true });
    this.reportWindow();
  }

  expand(): void {
    this.store.set({ minimized: false, unread: false });
    this.reportWindow();
  }

  setRect(r: Rect): void {
    this.store.set({ rect: clampRect(r, innerWidth, innerHeight) });
  }

  resizeRect(r: Rect): void {
    this.store.set({ rect: clampResize(r, innerWidth, innerHeight) });
  }

  commitRect(): void {
    this.send({ type: 'SAVE_UI', geometry: toStored(this.store.get().rect, innerWidth, innerHeight) });
  }

  setOpacity(v: number): void {
    this.store.set({ opacity: Math.min(100, Math.max(20, Math.round(v))) });
    if (this.opacityTimer) clearTimeout(this.opacityTimer);
    this.opacityTimer = setTimeout(() => this.send({ type: 'SAVE_UI', opacity: this.store.get().opacity }), 400);
  }

  // ——— запросы ———

  ask(template?: TemplateId): void {
    const s = this.store.get();
    const snap = s.snapshot;
    if (!snap || snap.tooLong || !s.server) return;
    if (this.isBusy()) {
      this.toast('Идёт запрос — дождитесь ответа или нажмите «Стоп»');
      return;
    }
    const t = template ?? s.server.prefs.template;
    if (template && template !== s.server.prefs.template) this.send({ type: 'SAVE_UI', template });
    this.scheduler.takeForManual(snap.hash);
    this.awaitingAck = true;
    if (!this.send({ type: 'SUBMIT_QUOTE', clientId: randomId(), kind: 'manual', text: snap.text, hiddenExcluded: snap.hiddenExcluded, template: t })) {
      this.awaitingAck = false;
    }
    this.store.set({ snapshot: null, button: null });
  }

  sendFollowup(text: string): boolean {
    if (this.isBusy()) return false;
    this.awaitingAck = true;
    const ok = this.send({ type: 'SUBMIT_FOLLOWUP', clientId: randomId(), text });
    if (!ok) this.awaitingAck = false;
    return ok;
  }

  retry(turnId: string): void {
    if (this.isBusy()) return;
    this.awaitingAck = true;
    if (!this.send({ type: 'RETRY', clientId: randomId(), turnId })) this.awaitingAck = false;
  }

  stop(): void {
    this.resetFieldReply();
    this.scheduler.cancel();
    this.send({ type: 'STOP' });
  }

  clear(): void {
    this.resetFieldReply();
    this.scheduler.cancel();
    this.send({ type: 'CLEAR_DIALOG' });
  }

  startFieldReply(): void {
    const s = this.store.get();
    if (!s.server?.api.ready || s.server.site.excluded || this.isBusy() || this.fieldRequest) return;
    this.cancelFieldSetup();
    this.scheduler.cancel();
    this.store.set({ fieldReply: { stage: 'pick' } });
    document.addEventListener('click', this.onFieldClick, true);
  }

  private onFieldClick = (e: MouseEvent): void => {
    if (!e.isTrusted || e.composedPath().includes(this.host)) return;
    const field = e.target;
    if (!isEmptyTextField(field)) return;
    const s = this.store.get();
    if (!s.server?.api.ready || s.server.site.excluded) return this.cancelFieldSetup();
    const excerpt = readFieldContext(field, this.host, s.server.prefs.maxSelectionChars);
    if (!excerpt.text) {
      this.toast(excerpt.optionsTooLong
        ? 'Варианты не помещаются в лимит текста. Увеличьте лимит в настройках.'
        : 'Рядом с полем нет текста. Выберите другое поле.');
      return;
    }
    const edited = new AbortController();
    field.addEventListener('input', () => edited.abort(), { signal: edited.signal, once: true });
    for (const group of excerpt.groups) {
      for (const { input } of group.options) {
        input.addEventListener('change', () => edited.abort(), { signal: edited.signal, once: true });
      }
    }
    this.fieldTarget = { field, groups: excerpt.groups, url: location.href, edited };
    document.removeEventListener('click', this.onFieldClick, true);
    this.store.set({ fieldReply: { stage: 'review', text: excerpt.text, truncated: excerpt.truncated, groupCount: excerpt.groups.length } });
  };

  submitFieldReply(): void {
    const s = this.store.get();
    const target = this.fieldTarget;
    if (s.fieldReply?.stage !== 'review' || !target || this.isBusy() || !s.server?.api.ready || s.server.site.excluded) return;
    if (target.edited.signal.aborted || location.href !== target.url || !isEmptyTextField(target.field) ||
      !choicesUnchanged(target.groups, this.host)) {
      this.cancelFieldSetup();
      this.toast('Поле или варианты изменились. Выберите поле снова.');
      return;
    }
    const id = randomId();
    const timer = setTimeout(() => this.finishFieldReply('Ответ не получен. Проверьте историю FloatAI.'), 190_000);
    this.fieldRequest = { id, timer, accepted: false };
    this.awaitingAck = true;
    const sent = this.send({
      type: 'SUBMIT_QUOTE', kind: 'manual', clientId: id, text: s.fieldReply.text,
      template: 'custom', hiddenExcluded: false, fieldReply: target.groups.length ? 'mixed' : true,
    });
    if (!sent) {
      this.awaitingAck = false;
      this.finishFieldReply('Не удалось отправить запрос. Откройте FloatAI и попробуйте снова.');
      return;
    }
    this.store.set({ fieldReply: null });
    this.hide();
  }

  cancelFieldSetup(): void {
    document.removeEventListener('click', this.onFieldClick, true);
    if (!this.fieldRequest) {
      this.fieldTarget?.edited.abort();
      this.fieldTarget = null;
    }
    if (this.store.get().fieldReply) this.store.set({ fieldReply: null });
  }

  private resetFieldReply(): void {
    if (this.fieldRequest) clearTimeout(this.fieldRequest.timer);
    this.fieldRequest = null;
    this.cancelFieldSetup();
  }

  private finishFieldReply(message: string): void {
    this.resetFieldReply();
    this.toast(message, true);
  }

  private applyFieldReply(st: ClientState): void {
    const request = this.fieldRequest;
    const target = this.fieldTarget;
    if (!request || !target) return;
    const turn = st.dialog.branches.flatMap((branch) => branch.turns).find((t) => t.turnId === request.id);
    if (!turn) {
      if (request.accepted) this.resetFieldReply();
      return;
    }
    request.accepted = true;
    if (turn.status === 'pending') return;
    if (turn.status !== 'done' || turn.refusal || turn.truncated || !turn.answer) {
      this.finishFieldReply(turn.error?.message ?? 'Провайдер не вернул полный черновик. Откройте FloatAI.');
      return;
    }
    const wasEdited = target.edited.signal.aborted;
    this.resetFieldReply();
    const inserted = !wasEdited && !st.site.excluded && location.href === target.url &&
      document.visibilityState === 'visible' && document.hasFocus() && writeFieldReply(target.field, turn.answer, target.groups, this.host);
    if (!inserted) {
      this.toast(target.groups.length ? 'Проверьте ответ в FloatAI и заполните задание вручную.' :
        'Черновик готов в FloatAI. Проверьте поле перед вставкой.', true);
    }
  }

  // ——— автоотправка ———

  requestEnableAuto(): void {
    this.store.set({ confirmAuto: true });
  }

  cancelEnableAuto(): void {
    this.store.set({ confirmAuto: false });
  }

  confirmEnableAuto(): void {
    this.store.set({ confirmAuto: false });
    this.send({ type: 'AUTO_ENABLE' });
  }

  disableAuto(): void {
    this.scheduler.cancel();
    this.send({ type: 'AUTO_DISABLE' });
  }

  pauseAuto(): void {
    this.scheduler.cancel();
    this.send({ type: 'AUTO_PAUSE', reason: 'пауза' });
  }

  resumeAuto(): void {
    this.send({ type: 'AUTO_RESUME' });
  }

  setDelay(ms: number): void {
    this.send({ type: 'SET_DELAY', delayMs: ms });
  }

  setTemplate(template: TemplateId): void {
    this.send({ type: 'SAVE_UI', template });
  }

  setTranslateLang(translateLang: string): void {
    this.send({ type: 'SAVE_UI', translateLang });
  }

  setCustomInstruction(customInstruction: string): void {
    this.send({ type: 'SAVE_UI', customInstruction });
  }

  // ——— прочее ———

  openOptions(): void {
    this.send({ type: 'OPEN_OPTIONS' });
  }

  excludeSite(): void {
    this.scheduler.cancel();
    this.send({ type: 'EXCLUDE_THIS_SITE' });
  }

  async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.toast('Скопировано');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.setProperty('position', 'fixed');
      ta.style.setProperty('opacity', '0');
      this.container.appendChild(ta); // внутри shadow root — текст не попадает в DOM страницы
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      this.toast(ok ? 'Скопировано' : 'Не удалось скопировать');
    }
  }

  toast(message: string, toastInHiddenWindow = false): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.store.set({ toast: message, toastInHiddenWindow });
    this.toastTimer = setTimeout(() => this.store.set({ toast: null, toastInHiddenWindow: false }), 3500);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resetFieldReply();
    this.watcher.stop();
    this.scheduler.configure({ enabled: false, paused: true, delayMs: 2000 });
    this.port.disconnect();
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.opacityTimer) clearTimeout(this.opacityTimer);
    this.teardown();
  }

  // ——— внутреннее ———

  private send(cmd: ClientCommand): boolean {
    if (this.disposed) return false;
    return this.port.send(cmd);
  }

  private isBusy(): boolean {
    return this.awaitingAck || !!this.store.get().server?.dialog.busy;
  }

  private reportWindow(): void {
    const s = this.store.get();
    this.send({ type: 'WINDOW_STATE', visible: s.visible, minimized: s.minimized });
  }

  private autoBlockReason(): string | null {
    const s = this.store.get();
    if (!s.visible) return 'окно скрыто';
    if (document.visibilityState !== 'visible') return 'вкладка неактивна';
    if (!document.hasFocus()) return 'окно браузера неактивно';
    if (!s.server?.api.ready) return 'API не готов';
    if (s.server.site.excluded) return 'сайт исключён';
    return null;
  }

  private sendAuto(c: Candidate): void {
    const template = this.store.get().server?.prefs.template ?? 'explain';
    this.awaitingAck = true;
    if (!this.send({ type: 'SUBMIT_QUOTE', clientId: randomId(), kind: 'auto', text: c.text, hiddenExcluded: c.hiddenExcluded, template })) {
      this.awaitingAck = false;
    }
  }

  private syncAuto(): void {
    const c = this.scheduler.candidate;
    const max = this.store.get().server?.prefs.maxSelectionChars ?? 10000;
    this.store.set({ auto: { readyAt: c?.readyAt ?? null, queued: c?.queued ?? false, notice: describeNotice(this.scheduler.notice, max) } });
  }

  private syncScheduler(): void {
    const s = this.store.get();
    const a = s.server?.auto;
    this.scheduler.configure({
      enabled: !!a?.enabled && !s.server?.site.excluded,
      paused: !!a?.paused || !s.visible,
      delayMs: a?.delayMs ?? 2000,
    });
  }

  private onEvent(e: ServerEvent): void {
    if (this.disposed) return;
    if (e.type === 'STATE') this.applyState(e.state);
    else if (e.type === 'SETTLED') this.lastSettledSystemic = !e.ok && isSystemicError(e.category);
    else if (e.type === 'NOTICE') {
      if (this.fieldRequest && e.clientId === this.fieldRequest.id) {
        this.awaitingAck = false;
        this.finishFieldReply(e.message);
      } else this.toast(e.message);
    }
  }

  private applyState(st: ClientState): void {
    const prev = this.store.get();
    const wasBusy = !!prev.server?.dialog.busy;
    this.awaitingAck = false;
    const patch: Partial<ViewState> = { server: st };
    if (!this.geometryReady) {
      // Сохранённая геометрия применяется один раз — другие вкладки не двигают это окно.
      this.geometryReady = true;
      patch.rect = resolveGeometry(st.prefs.geometry, innerWidth, innerHeight);
      patch.opacity = st.prefs.opacity;
    }
    if (wasBusy && !st.dialog.busy && prev.minimized) patch.unread = true;
    if (!st.api.ready || st.site.excluded) {
      patch.snapshot = null;
      patch.button = null;
    }
    this.store.set(patch);
    this.applyFieldReply(st);
    this.syncScheduler();
    if (wasBusy && !st.dialog.busy) {
      const systemic = this.lastSettledSystemic;
      this.lastSettledSystemic = false;
      this.scheduler.onSettled(systemic);
    }
  }

  private onDisconnect(orphaned: boolean): void {
    if (orphaned) {
      this.dispose();
      return;
    }
    // Ждали ответа, а worker перезапустился: переподключаемся, чтобы узнать судьбу запроса.
    if (!this.disposed && this.isBusy()) setTimeout(() => this.port.ensure(), 250);
  }

  private onSnapshot(snap: SelectionSnapshot | null, cause: SnapCause): void {
    const s = this.store.get();
    if (!s.visible || s.fieldReply) return;
    this.store.set({ snapshot: snap, button: snap ? this.buttonPosition() : null });
    if (cause === 'initial') return; // уже существующее выделение не уходит автоматически
    this.scheduler.offer(
      snap ? { hash: snap.hash, text: snap.text, hiddenExcluded: snap.hiddenExcluded, tooLong: snap.tooLong, length: snap.length } : null,
    );
  }

  private onCleared(): void {
    const s = this.store.get();
    if (s.snapshot || s.button) this.store.set({ snapshot: null, button: null });
    this.scheduler.cancel();
  }

  private onViewportChange(): void {
    const s = this.store.get();
    const patch: Partial<ViewState> = { rect: clampRect(s.rect, innerWidth, innerHeight) };
    if (s.snapshot) patch.button = this.buttonPosition();
    this.store.set(patch);
  }

  private onVisibility(visible: boolean): void {
    if (!visible) {
      this.scheduler.cancel(); // уход со вкладки сбрасывает кандидата
      return;
    }
    // Вкладка снова на экране: обновляем состояние (настройки могли измениться в другой вкладке).
    this.send({ type: 'HELLO', visible: this.store.get().visible, minimized: this.store.get().minimized });
  }

  private onPageHide(): void {
    this.resetFieldReply();
    this.scheduler.cancel();
    if (this.port.connected) this.send({ type: 'LEAVING' });
    this.port.disconnect();
  }

  private buttonPosition(): { x: number; y: number } | null {
    const r = this.watcher.currentRect();
    if (!r) return null;
    const vw = innerWidth;
    const vh = innerHeight;
    if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) return null;
    const W = 236;
    const H = 34;
    const x = Math.min(Math.max(8, r.right - 24), vw - W - 8);
    let y = r.bottom + 8;
    if (y + H > vh - 8) y = Math.max(8, r.top - H - 8);
    return { x, y };
  }
}
