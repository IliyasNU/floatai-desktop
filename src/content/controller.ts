import { AutoScheduler, describeNotice, type Candidate } from '../shared/autoScheduler';
import { clampRect, clampResize, resolveGeometry, toStored, type Rect, type ResolvedRect } from '../shared/geometry';
import { DEFAULT_ANSWER_TRIGGER, DEFAULT_OPACITY, OPACITY_MAX, OPACITY_MIN } from '../shared/constants';
import { parseChoiceText, problemTitle, providerProblem, readQuestionReply, type QuestionReply, type ReplyProblem } from '../shared/answerReply';
import { randomId } from '../shared/hash';
import type { ClientCommand } from '../shared/messages';
import { imageMarker } from '../shared/selectionImage';
import {
  isSystemicError, type AnswerTrigger, type ClientState, type FieldAnswerKind, type ServerEvent, type TemplateId, type Turn,
} from '../shared/types';
import { isReadError, type ApplyResult, type ApplySpec, type ReadSpec, type ReplyOf } from './adapterFlow';
import { applyDdwtos, readDdwtos, type DdwtosQuestion } from './dragDrop';
import type { SelectedImage } from './extract';
import {
  checkOption, choicesUnchanged, chosenOption, clickedQuestion, fieldAnswerKind, isEmptyTextField, optionOwner, optionWritable, questionTarget, readFieldContext,
  readQuestionChoice, readQuestionCondition, readSelectedRadios, sameQuestionChoice, sameQuestionCondition, selectedQuestion,
  selectMatchedRadio, writeFieldReply, type ChoiceGroup, type FieldContext, type QuestionChoice, type QuestionCondition, type TextField,
} from './fieldReply';
import { BEHAVIOUR_CONTROLS } from './moodleTypes';
import { applyGapSelect, readGapSelect, type GapSelectQuestion } from './gapSelect';
import { applyEssay, readEssay, watchEssayEdits, type EssayQuestion } from './essay';
import { applyCloze, readCloze, type ClozeQuestion } from './cloze';
import { applyOrdering, readOrdering, watchOrderingEdits, type OrderingQuestion } from './ordering';
import { applyImageDrop, readImageDrop, type ImageDropQuestion } from './imageDrop';
import { applyMarkers, readMarkers, type MarkerQuestion } from './markers';
import { applyNumberUnit, readNumberUnit, type NumberUnitQuestion } from './numberUnit';
import { PortClient } from './port';
import { unsupportedQuestionMedia } from './questionMedia';
import { PlainClickWatcher } from './questionClick';
import { applySelectMatch, readSelectMatch, type SelectMatchQuestion } from './selectMatch';
import { SelectionWatcher, type SelectionSnapshot, type SnapCause } from './selection';
import { encodeSelectedImages, sameSelectedImages } from './selectionImages';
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
  fieldReply:
    | { stage: 'pick' }
    | { stage: 'review'; text: string; truncated: boolean; groupCount: number; imageCount: number; question: boolean }
    | null;
  unread: boolean;
  rect: ResolvedRect;
  opacity: number;
  /** Turns whose question is still on the page, so «Повторить запрос» can ask again and fill it. */
  retryable: string[];
}

const EDITABLE = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

type FieldTarget = {
  kind: 'field';
  field: TextField;
  groups: ChoiceGroup[];
  url: string;
  edited: AbortController;
  /** The Moodle question that owns the field, with the text and images sent for it. */
  question: Element | null;
  condition: QuestionCondition | null;
  answer: FieldAnswerKind | undefined;
  /** `command` is the answer shortcut, which reports through the toolbar icon title. `preview` is «Ответить в поле». */
  source: 'command' | 'preview';
};
type HighlightTarget = {
  kind: 'highlight';
  range: Range;
  url: string;
  text: string;
  images: SelectedImage[];
  radios: ReturnType<typeof readSelectedRadios>;
};
/** A single-answer Moodle question, read before the request. The selection is gone by the time the reply arrives. */
type ChoiceTarget = {
  kind: 'choice';
  url: string;
  choice: QuestionChoice;
  changed: AbortController;
};
/** A Moodle "Drag and drop into text" question, read before the request. */
type MatchTarget = {
  kind: 'match';
  url: string;
  dd: DdwtosQuestion;
  /** Aborts when the user drags an item or uses the keyboard in the question. */
  changed: AbortController;
};
/** A Moodle matching question with a drop-down list in each row, read before the request. */
type SelectTarget = {
  kind: 'select';
  url: string;
  lists: SelectMatchQuestion;
  /** Aborts when any list of the question changes, even if the user puts it back. */
  changed: AbortController;
};
/** A Moodle "Select missing words" question, read before the request. */
type GapTarget = {
  kind: 'gapselect';
  url: string;
  gaps: GapSelectQuestion;
  /** Aborts when any list of the question changes, even if the user puts it back. */
  changed: AbortController;
};
/** A Moodle numerical or calculated question with a separate unit control, read before the request. */
type UnitTarget = {
  kind: 'unit';
  url: string;
  numberUnit: NumberUnitQuestion;
  /** Aborts when the user types in the box or picks a unit while waiting, even if the user takes it back. */
  changed: AbortController;
};
type PageRequest = {
  id: string;
  timer: ReturnType<typeof setTimeout>;
  accepted: boolean;
  target: FieldTarget | HighlightTarget | ChoiceTarget | MatchTarget | SelectTarget | UnitTarget | GapTarget | ClozeTarget | OrderingTarget | ImageTarget | MarkerTarget | EssayTarget;
};
type EssayTarget = { kind: 'essay'; url: string; essay: EssayQuestion; changed: AbortController };
type ClozeTarget = { kind: 'cloze'; url: string; cloze: ClozeQuestion; changed: AbortController };
type OrderingTarget = { kind: 'ordering'; url: string; ordering: OrderingQuestion; changed: AbortController };
type ImageTarget = { kind: 'imageDrop'; url: string; dd: ImageDropQuestion; changed: AbortController };
type MarkerTarget = { kind: 'markers'; url: string; markers: MarkerQuestion; changed: AbortController };

/** How many failed questions keep a «Повторить запрос» button. */
const RETRY_MAX = 10;

const sameRect = (a: ResolvedRect, b: ResolvedRect): boolean =>
  a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height && a.compact === b.compact;
const samePoint = (a: { x: number; y: number } | null, b: { x: number; y: number } | null): boolean =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y);

const isReply = <K extends QuestionReply['kind']>(reply: QuestionReply, kind: K): reply is ReplyOf<K> => reply.kind === kind;

/** Edit tracking for list questions: a choice in any list of the question while the model works wins over the reply. */
function watchLists(question: Element, changed: AbortController): void {
  const touched = (e: Event): void => {
    if (e.target instanceof HTMLSelectElement) changed.abort();
  };
  for (const type of ['input', 'change']) question.addEventListener(type, touched, { capture: true, signal: changed.signal });
}

const SELECT_READ: ReadSpec<SelectMatchQuestion> = {
  read: readSelectMatch,
  text: (q) => q.text,
  images: (q) => q.images,
  hiddenExcluded: (q) => q.hiddenExcluded,
  watch: (q, changed) => watchLists(q.question, changed),
};

const GAP_READ: ReadSpec<GapSelectQuestion> = {
  read: readGapSelect,
  text: (q) => q.text,
  images: (q) => q.images,
  hiddenExcluded: (q) => q.hiddenExcluded,
  watch: (q, changed) => watchLists(q.question, changed),
};

const UNIT_READ: ReadSpec<NumberUnitQuestion> = {
  read: readNumberUnit,
  text: (q) => q.text,
  images: (q) => q.images,
  hiddenExcluded: (q) => q.hiddenExcluded,
  // A number the user types or a unit the user picks while the model works wins over the reply, even if taken back.
  watch: (q, changed) => {
    const touched = (e: Event): void => {
      const control = e.target;
      if ((control instanceof HTMLInputElement || control instanceof HTMLSelectElement) && !control.closest(BEHAVIOUR_CONTROLS)) changed.abort();
    };
    for (const type of ['input', 'change']) q.question.addEventListener(type, touched, { capture: true, signal: changed.signal });
  },
};

function sameRange(current: Range | null, saved: Range): boolean {
  return !!current && current.startContainer === saved.startContainer && current.startOffset === saved.startOffset &&
    current.endContainer === saved.endContainer && current.endOffset === saved.endOffset;
}

export class Controller {
  readonly store: Store<ViewState>;
  private readonly port: PortClient;
  private readonly watcher: SelectionWatcher;
  private readonly clicks: PlainClickWatcher;
  private readonly stopOrderingTracking = watchOrderingEdits();
  private readonly scheduler: AutoScheduler;
  private awaitingAck = false;
  private lastSettledSystemic = false;
  private geometryReady = false;
  private disposed = false;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private opacityTimer: ReturnType<typeof setTimeout> | null = null;
  private fieldTarget: FieldTarget | null = null;
  private pageRequest: PageRequest | null = null;
  private pendingHighlight: { range: Range; url: string } | null = null;
  /** The shortcut found no selection before the worker state arrived: report it with the state. */
  private noSelectionPending = false;
  /** FloatAI is moving drag-and-drop items on the page. Nothing else starts meanwhile. */
  private applying = false;
  /** Questions whose reply could not be used, by turn. The user may ask again with an explicit button. */
  private readonly retryQuestions = new Map<string, Element>();
  /** A click the bootstrap saw before this engine loaded. Answered once, when the worker state arrives. */
  private pendingClick: { target: Element; url: string; at: number } | null = null;
  private uiAskedAt = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly container: HTMLElement,
    visible: boolean,
    private readonly teardown: () => void,
    /** Whether ui.js has drawn the window. Without it the engine works with the window hidden. */
    private readonly uiReady: () => boolean = () => true,
  ) {
    this.store = createStore<ViewState>({
      visible,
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
      opacity: DEFAULT_OPACITY,
      retryable: [],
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

    // Listens only while click mode is on: see `syncClickTrigger`.
    this.clicks = new PlainClickWatcher({
      isOwnEvent: (e) => e.composedPath().includes(this.host),
      accepts: (target) => this.answerTrigger() === 'click' && !this.store.get().fieldReply && clickedQuestion(target).kind !== 'none',
      onClick: (target, url) => this.answerClickedQuestion(target, url),
    });
  }

  start(): void {
    this.store.subscribe(this.checkUi);
    this.watcher.start();
    this.port.ensure();
    this.watcher.emitInitial();
    this.checkUi();
  }

  /**
   * Asks the worker for ui.js once the window or a message shown with the window hidden is needed. At most every two
   * seconds while it has not arrived, for example after a worker restart.
   */
  private checkUi = (): void => {
    if (this.disposed || this.uiReady()) return;
    const s = this.store.get();
    if (!s.visible && !(s.toast && s.toastInHiddenWindow)) return;
    const now = Date.now();
    if (now - this.uiAskedAt < 2000) return;
    this.uiAskedAt = now;
    if (!this.send({ type: 'LOAD_UI' })) this.uiAskedAt = 0;
  };

  /** The bootstrap's click on a question, from before this engine loaded. It counts only on the same page and soon. */
  answerPendingClick(click: { target: Element; url: string; at: number }): void {
    if (Date.now() - click.at > 10_000) return;
    this.pendingClick = click;
    if (this.store.get().server) this.takePendingClick();
  }

  private takePendingClick(): void {
    const click = this.pendingClick;
    this.pendingClick = null;
    if (click && click.target.isConnected && location.href === click.url && Date.now() - click.at <= 10_000) {
      this.answerClickedQuestion(click.target, click.url);
    }
  }

  // ——— окно ———

  toggle(): void {
    const { visible, minimized } = this.store.get();
    if (visible && minimized) this.expand();
    else if (visible) this.hide();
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
    this.store.set({ visible: false, minimized: false, unread: false, snapshot: null, button: null, confirmAuto: false });
    this.scheduler.cancel();
    this.syncScheduler();
    this.reportWindow();
  }

  minimize(): void {
    const auto = this.store.get().server?.auto;
    if (!auto?.enabled || auto.paused) {
      this.hide();
      return;
    }
    this.cancelFieldSetup();
    this.store.set({ minimized: true });
    this.reportWindow();
  }

  expand(): void {
    this.store.set({ minimized: false, unread: false });
    this.reportWindow();
  }

  setRect(r: Rect): void {
    this.setRectIfChanged(clampRect(r, innerWidth, innerHeight));
  }

  resizeRect(r: Rect): void {
    this.setRectIfChanged(clampResize(r, innerWidth, innerHeight));
  }

  /** Geometry updates keep the old object when the window did not move, so nothing renders for them. */
  private setRectIfChanged(rect: ResolvedRect): void {
    if (!sameRect(rect, this.store.get().rect)) this.store.set({ rect });
  }

  commitRect(): void {
    this.send({ type: 'SAVE_UI', geometry: toStored(this.store.get().rect, innerWidth, innerHeight) });
  }

  setOpacity(v: number): void {
    this.store.set({ opacity: Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, Math.round(v))) });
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
    let images: string[] | undefined;
    if (snap.images.length) {
      const current = this.watcher.currentSnapshot();
      if (current?.text !== snap.text || !sameSelectedImages(current.images, snap.images)) {
        this.toast('Выделение изменилось. Выделите текст и картинки заново');
        return;
      }
      const encoded = encodeSelectedImages(snap.images);
      if ('error' in encoded) {
        this.toast(encoded.error);
        return;
      }
      images = encoded.data;
    }
    const t = template ?? s.server.prefs.template;
    if (template && template !== s.server.prefs.template) this.send({ type: 'SAVE_UI', template });
    this.scheduler.takeForManual(snap.hash);
    this.awaitingAck = true;
    if (!this.send({ type: 'SUBMIT_QUOTE', clientId: randomId(), kind: 'manual', text: snap.text, images, hiddenExcluded: snap.hiddenExcluded, template: t })) {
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
    this.resetPageRequest();
    this.scheduler.cancel();
    this.send({ type: 'STOP' });
  }

  clear(): void {
    this.resetPageRequest();
    this.scheduler.cancel();
    this.send({ type: 'CLEAR_DIALOG' });
  }

  startFieldReply(): void {
    const s = this.store.get();
    if (!s.server?.api.ready || s.server.site.excluded || this.isBusy()) return;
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
    this.fieldTarget = this.bindField(field, excerpt, 'preview');
    document.removeEventListener('click', this.onFieldClick, true);
    this.store.set({
      fieldReply: {
        stage: 'review',
        text: excerpt.text,
        truncated: excerpt.truncated,
        groupCount: excerpt.groups.length,
        imageCount: excerpt.condition?.images.length ?? 0,
        question: !!excerpt.question,
      },
    });
  };

  /** Ties a request to its field before anything is sent. Any typing in the field cancels the insert, even if erased. */
  private bindField(field: TextField, excerpt: FieldContext, source: FieldTarget['source']): FieldTarget {
    const edited = new AbortController();
    field.addEventListener('input', () => edited.abort(), { signal: edited.signal, once: true });
    for (const group of excerpt.groups) {
      for (const { input } of group.options) {
        input.addEventListener('change', () => edited.abort(), { signal: edited.signal, once: true });
      }
    }
    const { question, condition, groups } = excerpt;
    return { kind: 'field', field, groups, url: location.href, edited, question, condition, answer: fieldAnswerKind(field, question), source };
  }

  private questionUnchanged({ question, condition, field }: FieldTarget): boolean {
    if (!question || !condition) return true;
    return question.isConnected && question.contains(field) &&
      sameQuestionCondition(condition, readQuestionCondition(question, this.host));
  }

  submitFieldReply(): void {
    const s = this.store.get();
    const target = this.fieldTarget;
    if (s.fieldReply?.stage !== 'review' || !target || this.isBusy() || !s.server?.api.ready || s.server.site.excluded) return;
    if (target.edited.signal.aborted || location.href !== target.url || !isEmptyTextField(target.field) ||
      !choicesUnchanged(target.groups, this.host) || !this.questionUnchanged(target)) {
      this.cancelFieldSetup();
      this.toast('Поле, вопрос или варианты изменились. Выберите поле снова.');
      return;
    }
    const encoded = encodeSelectedImages(target.condition?.images ?? [], 'question');
    if ('error' in encoded) {
      this.toast(encoded.error);
      return;
    }
    this.fieldTarget = null;
    this.startPageRequest(target, s.fieldReply.text, target.condition?.hiddenExcluded ?? false, encoded.data.length ? encoded.data : undefined);
  }

  cancelFieldSetup(): void {
    document.removeEventListener('click', this.onFieldClick, true);
    this.fieldTarget?.edited.abort();
    this.fieldTarget = null;
    if (this.store.get().fieldReply) this.store.set({ fieldReply: null });
  }

  /**
   * How the user starts an answer on this page. Every worker state carries the saved setting, so a change in settings
   * arrives here with the next state: at once over an open port, or when the tab is shown again.
   */
  answerTrigger(): AnswerTrigger {
    return this.store.get().server?.prefs.answerTrigger ?? DEFAULT_ANSWER_TRIGGER;
  }

  highlightChoice(range = this.watcher.currentRange()): void {
    if (this.store.get().visible) this.hide();
    this.store.set({ toast: null, toastInHiddenWindow: false });
    if (!range || !sameRange(this.watcher.currentRange(), range)) {
      this.reportNoSelection();
      return;
    }
    this.scheduler.cancel();
    const selection = { range: range.cloneRange(), url: location.href };
    if (this.store.get().server) this.submitHighlight(selection);
    else {
      this.pendingHighlight = selection;
      this.port.ensure();
    }
  }

  /**
   * The shortcut found no selection. In click mode that is how the user loads FloatAI on a page, so the toolbar icon
   * says to click a question instead. The mode is known once the worker state arrives.
   */
  private reportNoSelection(): void {
    const { server } = this.store.get();
    if (!server) {
      this.noSelectionPending = true;
      this.port.ensure();
      return;
    }
    this.noSelectionPending = false;
    this.reportChoiceStatus(server.prefs.answerTrigger === 'click'
      ? 'Режим «По клику»: нажмите на текст вопроса'
      : 'Выделите текст одного вопроса');
  }

  /**
   * The worker state, if a page action started on `url` can be sent now. Otherwise reports why through the toolbar icon.
   * Says nothing if the user has already left the page or the window.
   */
  private pageActionState(url: string): ClientState | null {
    if (location.href !== url || document.visibilityState !== 'visible' || !document.hasFocus()) return null;
    const { server } = this.store.get();
    if (this.isBusy()) this.reportChoiceStatus('Дождитесь текущего ответа');
    else if (!server?.api.ready || server.site.excluded) this.reportChoiceStatus('Проверьте подключение и исключения в настройках');
    else return server;
    return null;
  }

  private submitHighlight(selection: { range: Range; url: string }): void {
    const server = this.pageActionState(selection.url);
    if (!server) return;
    if (!sameRange(this.watcher.currentRange(), selection.range)) return this.reportChoiceStatus('Выделите текст одного вопроса');
    // In Moodle the selection names one question, and FloatAI answers that question. A Moodle question it cannot fill
    // never falls back to highlighting text in the selection.
    const selected = selectedQuestion(selection.range);
    if (selected.kind === 'error') return this.reportChoiceStatus(selected.message);
    if (selected.kind === 'question') {
      if (!this.answerQuestion(selected.question, server.prefs.maxSelectionChars)) {
        this.reportChoiceStatus('В вопросе нет поля или вариантов, которые FloatAI умеет заполнять');
      }
      return;
    }
    const snapshot = this.watcher.currentSnapshot();
    if (!snapshot) return this.reportChoiceStatus('Выделите вопрос вместе с вариантами ответа');
    if (snapshot.tooLong) return this.reportChoiceStatus('Сократите выделение до одного вопроса с вариантами');
    const encoded = encodeSelectedImages(snapshot.images);
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const radios = readSelectedRadios(selection.range);
    const target: HighlightTarget = { kind: 'highlight', ...selection, text: snapshot.text, images: snapshot.images, radios };
    this.startPageRequest(target, snapshot.text, snapshot.hiddenExcluded, encoded.data.length ? encoded.data : undefined);
  }

  /**
   * Click mode: a plain click on the text of a Moodle question answers that question, as the shortcut does for a selection.
   * `PlainClickWatcher` has already left out double clicks, drags, and clicks on links, buttons, choices and fields.
   */
  private answerClickedQuestion(target: Element, url: string): void {
    if (this.answerTrigger() !== 'click') return;
    const clicked = clickedQuestion(target);
    if (clicked.kind === 'none') return;
    const server = this.pageActionState(url);
    if (!server) return;
    if (this.store.get().visible) this.hide();
    this.store.set({ toast: null, toastInHiddenWindow: false });
    this.scheduler.cancel();
    if (clicked.kind === 'error') return this.reportChoiceStatus(clicked.message);
    if (!this.answerQuestion(clicked.question, server.prefs.maxSelectionChars, 'click')) {
      this.reportChoiceStatus('В вопросе нет поля или вариантов, которые FloatAI умеет заполнять');
    }
  }

  /** Click mode listens to page clicks only while it is on in settings. */
  private syncClickTrigger(): void {
    if (!this.disposed && this.answerTrigger() === 'click') this.clicks.start();
    else this.clicks.stop();
  }

  /**
   * Answers one Moodle question, however the user named it: puts the reply into its only empty box or checks its choices.
   * Check `pageActionState` first. Returns false and does nothing if the question has no box or choices FloatAI fills.
   */
  private answerQuestion(question: Element, limit: number, trigger: AnswerTrigger = 'selection'): boolean {
    const target = questionTarget(question);
    if (target.kind === 'unsupported') return false;
    if (target.kind !== 'error' && unsupportedQuestionMedia(question)) {
      this.reportChoiceStatus('В условии есть неподдерживаемое медиа или формат формулы. Ответьте вручную');
      return true;
    }
    if (target.kind === 'error') this.reportChoiceStatus(target.message);
    else if (target.kind === 'field') this.submitQuestionField(target.field, limit, trigger);
    else if (target.kind === 'match') this.submitQuestionMatch(question, limit, trigger);
    else if (target.kind === 'select') this.submitQuestionSelect(question, limit, trigger);
    else if (target.kind === 'unit') this.submitQuestionUnit(question, limit, trigger);
    else if (target.kind === 'gapselect') this.submitQuestionGaps(question, limit, trigger);
    else if (target.kind === 'essay') this.submitQuestionEssay(question, limit, trigger);
    else if (target.kind === 'cloze') this.submitQuestionCloze(question, limit, trigger);
    else if (target.kind === 'ordering') this.submitQuestionOrdering(question, limit, trigger);
    else if (target.kind === 'imageDrop') this.submitQuestionImage(question, limit, trigger);
    else if (target.kind === 'markers') this.submitQuestionMarkers(question, limit, trigger);
    else this.submitQuestionChoice(question, limit, trigger);
    return true;
  }

  /**
   * The common request lifecycle of a question adapter (adapterFlow.ts): read the question, check the text budget,
   * encode its images, start edit tracking, then send. Any refusal is reported and sends nothing.
   */
  private submitWith<T extends object>(
    spec: ReadSpec<T>, question: Element, limit: number, trigger: AnswerTrigger,
    target: (read: T, changed: AbortController) => PageRequest['target'],
  ): void {
    const read = spec.read(question, this.host);
    if (isReadError(read)) return this.reportChoiceStatus(read.error);
    const text = spec.text(read);
    if (Array.from(text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(spec.images(read), 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    spec.watch(read, changed);
    this.clearSelection();
    this.startPageRequest(target(read, changed), text, spec.hiddenExcluded(read), encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionSelect(question: Element, limit: number, trigger: AnswerTrigger): void {
    this.submitWith(SELECT_READ, question, limit, trigger, (lists, changed): SelectTarget => ({ kind: 'select', url: location.href, lists, changed }));
  }

  private submitQuestionEssay(question: Element, limit: number, trigger: AnswerTrigger): void {
    const essay = readEssay(question, this.host);
    if ('error' in essay) return this.reportChoiceStatus(essay.error);
    if (Array.from(essay.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(essay.condition.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    watchEssayEdits(essay, changed);
    this.clearSelection();
    this.startPageRequest({ kind: 'essay', url: location.href, essay, changed }, essay.text, essay.condition.hiddenExcluded,
      encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionOrdering(question: Element, limit: number, trigger: AnswerTrigger): void {
    const ordering = readOrdering(question, this.host);
    if ('error' in ordering) return this.reportChoiceStatus(ordering.error);
    if (Array.from(ordering.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(ordering.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    for (const type of ['pointerdown', 'keydown', 'click', 'input', 'change']) ordering.list.addEventListener(type, () => changed.abort(), { capture: true, signal: changed.signal });
    this.clearSelection();
    this.startPageRequest({ kind: 'ordering', url: location.href, ordering, changed }, ordering.text, ordering.hiddenExcluded,
      encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionCloze(question: Element, limit: number, trigger: AnswerTrigger): void {
    const cloze = readCloze(question, this.host);
    if ('error' in cloze) return this.reportChoiceStatus(cloze.error);
    if (Array.from(cloze.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(cloze.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    const touched = (e: Event): void => {
      if (e.target instanceof Element && e.target.matches('input,select,textarea') && !e.target.closest(BEHAVIOUR_CONTROLS)) changed.abort();
    };
    for (const type of ['input', 'change']) question.addEventListener(type, touched, { capture: true, signal: changed.signal });
    this.clearSelection();
    this.startPageRequest({ kind: 'cloze', url: location.href, cloze, changed }, cloze.text, cloze.hiddenExcluded,
      encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionGaps(question: Element, limit: number, trigger: AnswerTrigger): void {
    this.submitWith(GAP_READ, question, limit, trigger, (gaps, changed): GapTarget => ({ kind: 'gapselect', url: location.href, gaps, changed }));
  }

  private submitQuestionUnit(question: Element, limit: number, trigger: AnswerTrigger): void {
    this.submitWith(UNIT_READ, question, limit, trigger, (numberUnit, changed): UnitTarget => ({ kind: 'unit', url: location.href, numberUnit, changed }));
  }

  private submitQuestionMarkers(question: Element, limit: number, trigger: AnswerTrigger): void {
    const markers = readMarkers(question, this.host);
    if ('error' in markers) return this.reportChoiceStatus(markers.error);
    if (Array.from(markers.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(markers.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    const touched = (e: Event): void => { if (e.isTrusted && e.target instanceof Element && e.target.closest('.marker')) changed.abort(); };
    for (const type of ['pointerdown', 'keydown', 'touchstart']) question.addEventListener(type, touched, { capture: true, passive: true, signal: changed.signal });
    this.clearSelection();
    this.startPageRequest({ kind: 'markers', url: location.href, markers, changed }, markers.text, markers.hiddenExcluded,
      encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionImage(question: Element, limit: number, trigger: AnswerTrigger): void {
    const dd = readImageDrop(question, this.host);
    if ('error' in dd) return this.reportChoiceStatus(dd.error);
    if (Array.from(dd.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(dd.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    const touched = (e: Event): void => {
      if (e.isTrusted && e.target instanceof Element && e.target.closest('.draghome,.dropzone')) changed.abort();
    };
    for (const type of ['pointerdown', 'keydown', 'touchstart']) question.addEventListener(type, touched, { capture: true, passive: true, signal: changed.signal });
    this.clearSelection();
    this.startPageRequest({ kind: 'imageDrop', url: location.href, dd, changed }, dd.text, dd.hiddenExcluded,
      encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionMatch(question: Element, limit: number, trigger: AnswerTrigger): void {
    const dd = readDdwtos(question, this.host);
    if ('error' in dd) return this.reportChoiceStatus(dd.error);
    if (Array.from(dd.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(dd.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    // Hidden inputs fire no events when the widget moves an item, so a trusted drag or key in the question counts as a change.
    const touched = (e: Event): void => {
      if (e.isTrusted && e.target instanceof Element && e.target.closest('span.draghome, span.drop')) changed.abort();
    };
    for (const type of ['pointerdown', 'keydown', 'touchstart']) {
      question.addEventListener(type, touched, { capture: true, passive: true, signal: changed.signal });
    }
    this.clearSelection();
    const target: MatchTarget = { kind: 'match', url: location.href, dd, changed };
    this.startPageRequest(target, dd.text, dd.hiddenExcluded, encoded.data.length ? encoded.data : undefined, trigger);
  }

  private submitQuestionField(field: TextField, limit: number, trigger: AnswerTrigger): void {
    const excerpt = readFieldContext(field, this.host, limit);
    if (!excerpt.text) {
      return this.reportChoiceStatus(excerpt.optionsTooLong
        ? 'Варианты не помещаются в лимит текста. Увеличьте лимит в настройках'
        : 'В вопросе нет текста для отправки');
    }
    if (excerpt.truncated) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(excerpt.condition?.images ?? [], 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const target = this.bindField(field, excerpt, 'command');
    this.clearSelection();
    const images = encoded.data.length ? encoded.data : undefined;
    this.startPageRequest(target, excerpt.text, excerpt.condition?.hiddenExcluded ?? false, images, trigger);
  }

  private submitQuestionChoice(question: Element, limit: number, trigger: AnswerTrigger): void {
    const choice = readQuestionChoice(question, this.host);
    if ('error' in choice) return this.reportChoiceStatus(choice.error);
    if (Array.from(choice.text).length > limit) return this.reportChoiceStatus('Вопрос длиннее лимита текста. Увеличьте лимит в настройках');
    const encoded = encodeSelectedImages(choice.images, 'question');
    if ('error' in encoded) return this.reportChoiceStatus(encoded.error);
    const changed = new AbortController();
    // An answer the user picks while the model works wins over the reply.
    question.addEventListener('change', () => changed.abort(), { signal: changed.signal, once: true });
    this.clearSelection();
    const target: ChoiceTarget = { kind: 'choice', url: location.href, choice, changed };
    this.startPageRequest(target, choice.text, choice.condition.hiddenExcluded, encoded.data.length ? encoded.data : undefined, trigger);
  }

  /** The question and its target are saved, so the selection can go before the request. A new selection is the user's. */
  private clearSelection(): void {
    document.getSelection()?.removeAllRanges();
  }

  private startPageRequest(
    target: PageRequest['target'], text: string, hiddenExcluded: boolean, images?: string[], trigger: AnswerTrigger = 'selection',
  ): void {
    const id = randomId();
    const timer = setTimeout(() => this.finishPageRequest('Ответ не получен. Проверьте историю FloatAI.'), 190_000);
    this.pageRequest = { id, timer, accepted: false, target };
    this.awaitingAck = true;
    const action = target.kind === 'field'
      ? { fieldReply: target.groups.length ? 'mixed' as const : true as const, fieldAnswer: target.answer }
      : target.kind === 'match' || target.kind === 'imageDrop' ? { choiceHint: 'match' as const }
      : target.kind === 'select' ? { choiceHint: 'select' as const }
      : target.kind === 'unit' ? { choiceHint: 'unit' as const }
      : target.kind === 'gapselect' ? { choiceHint: 'gapselect' as const }
      : target.kind === 'essay' ? { choiceHint: 'essay' as const }
      : target.kind === 'cloze' ? { choiceHint: 'cloze' as const }
      : target.kind === 'ordering' ? { choiceHint: 'ordering' as const }
      : target.kind === 'markers' ? { choiceHint: 'markers' as const }
      : { choiceHint: target.kind === 'choice' ? (target.choice.multiple ? 'multiple' as const : 'question' as const) : true as const };
    // The worker refuses a click request if click mode is off in settings by now.
    const via = trigger === 'click' ? { trigger: 'click' as const } : {};
    if (!this.send({ type: 'SUBMIT_QUOTE', kind: 'manual', clientId: id, text, images, template: 'custom', hiddenExcluded, ...action, ...via })) {
      this.awaitingAck = false;
      this.finishPageRequest('Не удалось отправить запрос. Откройте FloatAI и попробуйте снова.');
      return;
    }
    if (target.kind === 'field' && target.source === 'preview') this.hide();
    else this.reportChoiceStatus('Ожидание ответа');
  }

  private resetPageRequest(): void {
    if (this.pageRequest) {
      clearTimeout(this.pageRequest.timer);
      const { target } = this.pageRequest;
      if (target.kind === 'field') target.edited.abort();
      else if (target.kind === 'choice' || target.kind === 'match' || target.kind === 'select' || target.kind === 'unit' ||
        target.kind === 'gapselect' || target.kind === 'cloze' || target.kind === 'ordering' || target.kind === 'imageDrop' || target.kind === 'markers' || target.kind === 'essay') target.changed.abort();
    }
    this.pageRequest = null;
    this.pendingHighlight = null;
    this.cancelFieldSetup();
  }

  private finishPageRequest(message: string): void {
    const target = this.pageRequest?.target;
    this.resetPageRequest();
    if (target?.kind === 'highlight') this.reportChoiceStatus('Не удалось обработать вариант. Проверьте историю FloatAI');
    else if (target?.kind === 'choice') this.reportChoiceStatus(`Вариант не отмечен: ${message}`.slice(0, 160));
    else if (target?.kind === 'match' || target?.kind === 'imageDrop') this.reportChoiceStatus(`Элементы не расставлены: ${message}`.slice(0, 160));
    else if (target?.kind === 'select') this.reportChoiceStatus(`Списки не заполнены: ${message}`.slice(0, 160));
    else if (target?.kind === 'unit') this.reportChoiceStatus(`Ответ не вставлен: ${message}`.slice(0, 160));
    else if (target?.kind === 'gapselect') this.reportChoiceStatus(`Пропуски не заполнены: ${message}`.slice(0, 160));
    else if (target?.kind === 'cloze') this.reportChoiceStatus(`Cloze не заполнен: ${message}`.slice(0, 160));
    else if (target?.kind === 'ordering') this.reportChoiceStatus(`Порядок не изменён: ${message}`.slice(0, 160));
    else if (target?.kind === 'essay') this.reportChoiceStatus(`Черновик не вставлен: ${message}`.slice(0, 160));
    else if (target?.kind === 'markers') this.reportChoiceStatus(`Маркеры не размещены: ${message}`.slice(0, 160));
    else if (target?.source === 'command') this.reportChoiceStatus(`Ответ не вставлен: ${message}`.slice(0, 160));
    else this.toast(message, true);
  }

  /** The Moodle question of a page action, if it has one. */
  private static questionOf(target: PageRequest['target']): Element | null {
    if (target.kind === 'choice') return target.choice.question;
    if (target.kind === 'match' || target.kind === 'imageDrop') return target.dd.question;
    if (target.kind === 'select') return target.lists.question;
    if (target.kind === 'unit') return target.numberUnit.question;
    if (target.kind === 'gapselect') return target.gaps.question;
    if (target.kind === 'cloze') return target.cloze.question;
    if (target.kind === 'ordering') return target.ordering.question;
    if (target.kind === 'essay') return target.essay.question;
    if (target.kind === 'markers') return target.markers.question;
    if (target.kind === 'field') return target.question;
    return null;
  }

  /** Keeps the question of a reply that could not be used, so the chat can offer to ask again. */
  private offerRetry(turnId: string, question: Element | null): void {
    if (!question) return;
    for (const [id, element] of this.retryQuestions) if (!element.isConnected) this.retryQuestions.delete(id);
    this.retryQuestions.set(turnId, question);
    while (this.retryQuestions.size > RETRY_MAX) this.retryQuestions.delete(this.retryQuestions.keys().next().value as string);
    this.store.set({ retryable: [...this.retryQuestions.keys()] });
  }

  /**
   * «Повторить запрос» under a reply that could not be used: one new paid request for the same question. FloatAI reads the
   * question again first, so an answer the user gave meanwhile or a replaced question stops it, as with the shortcut.
   */
  retryQuestion(turnId: string): void {
    const question = this.retryQuestions.get(turnId);
    this.retryQuestions.delete(turnId);
    this.store.set({ retryable: [...this.retryQuestions.keys()] });
    if (!question?.isConnected) {
      this.toast('Вопрос на странице изменился. Запустите ответ заново сочетанием клавиш или кликом');
      return;
    }
    const server = this.pageActionState(location.href);
    if (!server) {
      this.toast('Сейчас запрос отправить нельзя. Проверьте подключение и дождитесь текущего ответа');
      return;
    }
    this.hide();
    this.store.set({ toast: null, toastInHiddenWindow: false });
    this.scheduler.cancel();
    if (!this.answerQuestion(question, server.prefs.maxSelectionChars)) {
      this.reportChoiceStatus('В вопросе нет поля или вариантов, которые FloatAI умеет заполнять');
    }
  }

  private applyPageReply(st: ClientState): void {
    const request = this.pageRequest;
    if (!request) return;
    const turn = st.dialog.branches.flatMap((branch) => branch.turns).find((t) => t.turnId === request.id);
    if (!turn) {
      if (request.accepted) this.resetPageRequest();
      return;
    }
    request.accepted = true;
    if (turn.status === 'pending') return;
    const { target } = request;
    // The provider's own verdict comes first: a refusal or a cut reply is never parsed or applied.
    const provider = turn.status === 'done' ? providerProblem(turn) : null;
    if (turn.status !== 'done' || provider || !turn.answer) {
      this.finishPageRequest(provider ? `${problemTitle(provider)}. Ответ сохранён в чате FloatAI` : turn.error?.message ?? 'Ответ не получен');
      this.offerRetry(turn.turnId, Controller.questionOf(target));
      return;
    }
    const canApply = !st.site.excluded && location.href === target.url &&
      document.visibilityState === 'visible' && document.hasFocus();
    if (target.kind === 'highlight') {
      this.resetPageRequest();
      if (canApply) this.applyHighlight(target, turn.answer);
      else this.reportChoiceStatus('Подсказка сохранена в чате');
      return;
    }
    if (target.kind === 'choice') {
      this.applyQuestionChoice(target, turn, canApply);
      return;
    }
    if (target.kind === 'match' || target.kind === 'imageDrop') {
      this.applyQuestionMatch(target, turn, canApply);
      return;
    }
    if (target.kind === 'select') {
      this.applyQuestionSelect(target, turn, canApply);
      return;
    }
    if (target.kind === 'gapselect') {
      this.applyQuestionGaps(target, turn, canApply);
      return;
    }
    if (target.kind === 'essay') {
      const wasChanged = target.changed.signal.aborted;
      this.resetPageRequest();
      const reply = readQuestionReply(turn);
      if (!reply?.ok || reply.value.kind !== 'essay') {
        if (canApply && !wasChanged) this.offerRetry(turn.turnId, target.essay.question);
        this.reportChoiceStatus(`${problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')}. Ответ — в чате FloatAI`);
      } else if (!canApply || wasChanged) {
        this.reportChoiceStatus(`${!canApply ? 'Вкладка неактивна' : 'Черновик изменён вручную'}. Ответ — в чате FloatAI`);
      } else {
        const touched = new AbortController(), listening = new AbortController();
        const documents = [document, target.essay.editor?.body.ownerDocument].filter((d): d is Document => !!d);
        for (const doc of documents) for (const type of ['pointerdown', 'keydown', 'touchstart', 'input']) {
          doc.addEventListener(type, (e) => { if (e.isTrusted) touched.abort(); }, { capture: true, passive: true, signal: listening.signal });
        }
        this.applying = true;
        void applyEssay(target.essay, reply.value.text, this.host, touched.signal).catch(() =>
          ({ ok: false as const, message: 'Вставка прервана. Проверьте черновик' })).then((result) => {
          listening.abort(); this.applying = false;
          this.reportChoiceStatus(result.ok ? 'Черновик эссе вставлен' : `${result.message}. Ответ — в чате FloatAI`);
        });
      }
      return;
    }
    if (target.kind === 'markers') {
      const wasChanged = target.changed.signal.aborted;
      this.resetPageRequest();
      const reply = readQuestionReply(turn);
      if (!reply?.ok || reply.value.kind !== 'markers') {
        if (canApply && !wasChanged) this.offerRetry(turn.turnId, target.markers.question);
        this.reportChoiceStatus(`${problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')}. Ответ — в чате FloatAI`);
      } else if (!canApply || wasChanged) {
        this.reportChoiceStatus(`${!canApply ? 'Вкладка неактивна' : 'Маркеры изменены вручную'}. Ответ — в чате FloatAI`);
      } else {
        const touched = new AbortController(), listening = new AbortController();
        for (const type of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(type, (e) => { if (e.isTrusted) touched.abort(); }, { capture: true, passive: true, signal: listening.signal });
        this.applying = true;
        void applyMarkers(target.markers, reply.value.placements, this.host, touched.signal).catch(() =>
          ({ ok: false as const, message: 'Размещение маркеров прервано. Проверьте точки' })).then((result) => {
          listening.abort(); this.applying = false;
          this.reportChoiceStatus(result.ok ? 'Маркеры размещены на изображении' : `${result.message}. Ответ — в чате FloatAI`);
        });
      }
      return;
    }
    if (target.kind === 'ordering') {
      const wasChanged = target.changed.signal.aborted;
      this.resetPageRequest();
      const reply = readQuestionReply(turn);
      if (!reply?.ok || reply.value.kind !== 'ordering') {
        if (canApply && !wasChanged) this.offerRetry(turn.turnId, target.ordering.question);
        this.reportChoiceStatus(`${problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')}. Ответ — в чате FloatAI`);
      } else if (!canApply || wasChanged) {
        this.reportChoiceStatus(`${!canApply ? 'Вкладка неактивна' : 'Порядок изменён вручную'}. Ответ — в чате FloatAI`);
      } else {
        let result: ReturnType<typeof applyOrdering>;
        try { result = applyOrdering(target.ordering, reply.value.order, this.host); }
        catch { result = { ok: false, message: 'Перестановка прервана. Проверьте порядок' }; }
        this.reportChoiceStatus(result.ok ? 'Элементы упорядочены на странице' : result.message);
      }
      return;
    }
    if (target.kind === 'cloze') {
      const wasChanged = target.changed.signal.aborted;
      this.resetPageRequest();
      const reply = readQuestionReply(turn);
      if (!reply?.ok || reply.value.kind !== 'cloze') {
        if (canApply && !wasChanged) this.offerRetry(turn.turnId, target.cloze.question);
        this.reportChoiceStatus(`${problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')}. Ответ — в чате FloatAI`);
      } else if (!canApply || wasChanged) {
        this.reportChoiceStatus(`${!canApply ? 'Вкладка неактивна' : 'Ответ изменён вручную'}. Ответ — в чате FloatAI`);
      } else {
        let result: ReturnType<typeof applyCloze>;
        try { result = applyCloze(target.cloze, reply.value.answers, this.host); }
        catch { result = { ok: false, message: 'Заполнение Cloze прервано. Проверьте поля' }; }
        this.reportChoiceStatus(result.ok ? 'Cloze заполнен на странице' : `${result.message}. Ответ — в чате FloatAI`.slice(0, 160));
      }
      return;
    }
    if (target.kind === 'unit') {
      this.applyQuestionUnit(target, turn, canApply);
      return;
    }
    const wasEdited = target.edited.signal.aborted;
    this.resetPageRequest();
    // The same reading as the chat: a reply that says it has no answer, or is not the contract, is never written.
    const reply = readQuestionReply(turn);
    const field = reply?.ok && reply.value.kind === 'field' ? reply.value : null;
    const written = canApply && !wasEdited && field && this.questionUnchanged(target)
      ? writeFieldReply(target.field, field, target.groups, this.host) : null;
    const problem = !canApply ? 'Вкладка неактивна'
      : wasEdited ? 'Поле изменено вручную'
      : !field ? problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')
      : !written ? 'Вопрос на странице изменился'
      : written.ok ? null
      : written.done ? `Страница изменила вопрос во время заполнения: сделано ${written.done} из ${written.total}. Проверьте ответ`
      : 'Ответ не подходит для поля или поле уже заполнено';
    if (!field && canApply && !wasEdited && reply && !reply.ok) this.offerRetry(turn.turnId, target.question);
    if (target.source === 'command') {
      this.reportChoiceStatus(problem ? `${problem}. Ответ сохранён в чате FloatAI` : 'Ответ вставлен в поле');
    } else if (problem) {
      this.toast(target.groups.length ? 'Проверьте ответ в FloatAI и заполните задание вручную.' :
        'Черновик готов в FloatAI. Проверьте поле перед вставкой.', true);
    }
  }

  /**
   * Checks the chosen radio only if the saved question is still on the page and still unanswered. The reply is read with
   * the same checks as the chat, so an invalid reply checks nothing and the chat says why.
   */
  private applyQuestionChoice(target: ChoiceTarget, turn: Turn, canApply: boolean): void {
    const wasChanged = target.changed.signal.aborted;
    this.resetPageRequest();
    const { choice } = target;
    const current = choice.question.isConnected ? readQuestionChoice(choice.question, this.host) : null;
    const same = !!current && !('error' in current) && sameQuestionChoice(choice, current);
    const reply = readQuestionReply(turn);
    const numbers = !reply?.ok ? [] : reply.value.kind === 'choice' ? [reply.value.number]
      : reply.value.kind === 'multiple' ? reply.value.options.map(({ number }) => number) : [];
    const options = numbers.map((number) => chosenOption(choice, number));
    const invalid: ReplyProblem | null = !reply ? 'bad_format' : !reply.ok ? reply.problem
      : !options.length || options.some((option) => !option) ? 'invalid_option' : null;
    // Every option is checked before the first click, and again right before its own click.
    const steps = options.flatMap((option) => (option ? [{ option, owner: optionOwner(option, choice.question) }] : []));
    const blocked = !canApply || wasChanged || !same || current.checked || invalid ? null
      : steps.some(({ option, owner }) => !optionWritable(option, owner) || option.input.checked) ? 'Вариант недоступен' : null;
    let done = 0;
    if (canApply && !wasChanged && same && !current.checked && !invalid && !blocked) {
      for (const { option, owner } of steps) {
        if (!checkOption(option, owner)) break;
        done++;
      }
    }
    const problem = !canApply ? 'Вкладка неактивна'
      : wasChanged || (same && current.checked) ? 'Ответ изменён вручную'
      : !same ? 'Вопрос на странице изменился'
      : invalid ? problemTitle(invalid)
      : blocked ?? (done === steps.length ? null
        : done ? `Страница изменила вопрос во время выбора: отмечено ${done} из ${steps.length}. Проверьте ответ` : 'Вариант недоступен');
    if (invalid && same && !wasChanged) this.offerRetry(turn.turnId, choice.question);
    this.reportChoiceStatus(problem ? `${problem}. Ответ сохранён в чате FloatAI` : 'Вариант отмечен на странице');
  }

  /**
   * Fills the places of a drag-and-drop question through the Moodle widget. Every pair was checked against the question
   * before this point. Reports success only when the hidden answers Moodle saves hold the proposed items.
   */
  private applyQuestionMatch(target: MatchTarget | ImageTarget, turn: Turn, canApply: boolean): void {
    const wasChanged = target.changed.signal.aborted;
    this.resetPageRequest();
    const { dd } = target;
    const reply = readQuestionReply(turn);
    if (!reply?.ok || reply.value.kind !== 'match') {
      if (canApply && !wasChanged) this.offerRetry(turn.turnId, dd.question);
      this.reportChoiceStatus(`${problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')}. Ответ сохранён в чате FloatAI`);
      return;
    }
    if (!canApply || wasChanged) {
      this.reportChoiceStatus(`${!canApply ? 'Вкладка неактивна' : 'Ответ изменён вручную'}. Соответствие — в чате FloatAI`);
      return;
    }
    const touched = new AbortController();
    const listening = new AbortController();
    const onTouch = (e: Event): void => {
      if (e.isTrusted) touched.abort();
    };
    for (const type of ['pointerdown', 'keydown', 'touchstart']) {
      (target.kind === 'imageDrop' ? document : dd.question).addEventListener(type, onTouch, { capture: true, passive: true, signal: listening.signal });
    }
    this.applying = true;
    const task = target.kind === 'imageDrop' ? applyImageDrop(target.dd, reply.value.matches, this.host, touched.signal)
      : applyDdwtos(target.dd, reply.value.matches, this.host, touched.signal);
    void task.then(
      (result) => result,
      () => ({ ok: false as const, message: 'Не удалось расставить элементы' }),
    ).then((result) => {
      listening.abort();
      this.applying = false;
      this.reportChoiceStatus(result.ok ? 'Элементы расставлены на странице' : `${result.message}. Соответствие — в чате FloatAI`);
    });
  }

  /**
   * The common apply lifecycle of a question adapter (adapterFlow.ts). The reply is read with the same checks as the
   * chat; a reply that cannot be used changes nothing and keeps «Повторить запрос». Nothing changes if the tab is not
   * active or the user changed the answer while waiting. Then the adapter's native write runs, and its result is
   * reported. An asynchronous write stops when the user touches the page, and nothing else starts meanwhile.
   */
  private applyWith<K extends QuestionReply['kind']>(spec: ApplySpec<K>, turn: Turn, canApply: boolean, wasChanged: boolean): void {
    const reply = readQuestionReply(turn);
    if (!reply?.ok || !isReply(reply.value, spec.kind)) {
      if (canApply && !wasChanged) this.offerRetry(turn.turnId, spec.question);
      this.reportChoiceStatus(`${problemTitle(reply && !reply.ok ? reply.problem : 'bad_format')}${spec.suffix.invalid}`);
      return;
    }
    if (!canApply || wasChanged) {
      this.reportChoiceStatus(`${!canApply ? 'Вкладка неактивна' : spec.changed}${spec.suffix.skipped}`);
      return;
    }
    const report = (result: ApplyResult): void =>
      this.reportChoiceStatus(result.ok ? spec.done(result) : `${result.message}${spec.suffix.failed}`.slice(0, 160));
    const touched = new AbortController();
    const listening = new AbortController();
    for (const target of spec.listen?.targets ?? []) {
      for (const type of spec.listen?.events ?? []) {
        target.addEventListener(type, (e) => { if (e.isTrusted) touched.abort(); }, { capture: true, passive: true, signal: listening.signal });
      }
    }
    let outcome: ApplyResult | Promise<ApplyResult>;
    try {
      outcome = spec.apply(reply.value, touched.signal);
    } catch {
      outcome = { ok: false, message: spec.interrupted };
    }
    if (!(outcome instanceof Promise)) {
      listening.abort();
      report(outcome);
      return;
    }
    this.applying = true;
    void outcome.catch((): ApplyResult => ({ ok: false, message: spec.interrupted })).then((result) => {
      listening.abort();
      this.applying = false;
      report(result);
    });
  }

  /**
   * Chooses the proposed option in each empty list of a matching question. Every row and option was checked against the
   * question before this point, and nothing changes if the user touched a list or the page replaced the question.
   */
  private applyQuestionSelect(target: SelectTarget, turn: Turn, canApply: boolean): void {
    const wasChanged = target.changed.signal.aborted;
    this.resetPageRequest();
    const { lists } = target;
    this.applyWith({
      kind: 'select', question: lists.question, changed: 'Ответ изменён вручную',
      suffix: { invalid: '. Ответ сохранён в чате FloatAI', skipped: '. Сопоставление — в чате FloatAI', failed: '. Сопоставление — в чате FloatAI' },
      interrupted: 'Не удалось выбрать варианты', done: () => 'Списки заполнены на странице',
      apply: (reply) => applySelectMatch(lists, reply.selections, this.host),
    }, turn, canApply, wasChanged);
  }

  /**
   * Picks the proposed option in each empty blank of a "Select missing words" question. Every blank and option was checked
   * against the question before this point, and nothing changes if the user touched a list or the page replaced it.
   */
  private applyQuestionGaps(target: GapTarget, turn: Turn, canApply: boolean): void {
    const wasChanged = target.changed.signal.aborted;
    this.resetPageRequest();
    const { gaps } = target;
    this.applyWith({
      kind: 'gapselect', question: gaps.question, changed: 'Ответ изменён вручную',
      suffix: { invalid: '. Ответ сохранён в чате FloatAI', skipped: '. Ответ — в чате FloatAI', failed: '. Ответ — в чате FloatAI' },
      interrupted: 'Не удалось выбрать варианты', done: () => 'Пропуски заполнены на странице',
      apply: (reply) => applyGapSelect(gaps, reply.answers, this.host),
    }, turn, canApply, wasChanged);
  }

  /**
   * Writes the proposed number and chooses the proposed unit. The reply was checked against the units the model saw, and
   * nothing changes if the user typed in the box or picked a unit while waiting, or the page replaced the question.
   */
  private applyQuestionUnit(target: UnitTarget, turn: Turn, canApply: boolean): void {
    const wasChanged = target.changed.signal.aborted;
    this.resetPageRequest();
    const { numberUnit } = target;
    this.applyWith({
      kind: 'unit', question: numberUnit.question, changed: 'Ответ изменён вручную',
      suffix: { invalid: '. Ответ сохранён в чате FloatAI', skipped: '. Ответ сохранён в чате FloatAI', failed: '. Ответ сохранён в чате FloatAI' },
      interrupted: 'Не удалось вписать ответ', done: (result) => result.message ?? 'Число и единица вписаны на странице',
      apply: (reply): ApplyResult => {
        const result = applyNumberUnit(numberUnit, { number: reply.number, unit: reply.unit }, this.host);
        return result.ok ? { ok: true, message: result.keptUnit ? 'Число вписано на странице, ваша единица оставлена' : 'Число и единица вписаны на странице' } : result;
      },
    }, turn, canApply, wasChanged);
  }

  private applyHighlight(target: HighlightTarget, reply: string): void {
    const selection = document.getSelection();
    const snapshot = this.watcher.currentSnapshot();
    if (!selection || !sameRange(this.watcher.currentRange(), target.range) || snapshot?.text !== target.text ||
      !sameSelectedImages(snapshot.images, target.images)) {
      this.reportChoiceStatus('Выделение изменилось. Подсказка сохранена в чате');
      return;
    }
    const parsed = parseChoiceText(reply);
    if (!parsed.ok) {
      this.reportChoiceStatus(`${problemTitle(parsed.problem)}. Подсказка сохранена в чате`);
      return;
    }
    const answer = parsed.value;
    const image = target.images.find((_, index) => answer === imageMarker(index + 1))?.element;
    const match = image ? document.createRange() : this.watcher.findAnswer(target.range, answer);
    if (!match) {
      this.reportChoiceStatus('Вариант не найден. Выделите один вопрос вместе со всеми вариантами');
      return;
    }
    if (image) match.selectNode(image);
    const result = selectMatchedRadio(target.radios, match, image);
    if (result === 'selected') {
      this.reportChoiceStatus('Вариант отмечен на странице');
      return;
    }
    if (result === 'unavailable') {
      this.reportChoiceStatus('Радиокнопка изменилась или недоступна. Проверьте подсказку в чате');
      return;
    }
    selection.removeAllRanges();
    selection.addRange(match);
    this.reportChoiceStatus('Вариант выделен');
  }

  private reportChoiceStatus(message: string): void {
    this.send({ type: 'CHOICE_STATUS', message });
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
    this.resetPageRequest();
    this.watcher.stop();
    this.clicks.stop();
    this.stopOrderingTracking();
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
    return this.awaitingAck || this.applying || !!this.pageRequest || !!this.store.get().server?.dialog.busy;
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
    const auto = { readyAt: c?.readyAt ?? null, queued: c?.queued ?? false, notice: describeNotice(this.scheduler.notice, max) };
    const cur = this.store.get().auto;
    if (cur.readyAt !== auto.readyAt || cur.queued !== auto.queued || cur.notice !== auto.notice) this.store.set({ auto });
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
      if (this.pageRequest && e.clientId === this.pageRequest.id) {
        this.awaitingAck = false;
        this.finishPageRequest(e.message);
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
    this.syncClickTrigger();
    if (this.pendingClick) this.takePendingClick();
    if (this.noSelectionPending) this.reportNoSelection();
    this.applyPageReply(st);
    const pending = this.pendingHighlight;
    if (pending) {
      this.pendingHighlight = null;
      this.submitHighlight(pending);
    }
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
    if (!this.disposed && (this.isBusy() || this.pendingHighlight)) setTimeout(() => this.port.ensure(), 250);
  }

  private onSnapshot(snap: SelectionSnapshot | null, cause: SnapCause): void {
    const s = this.store.get();
    if (!s.visible || s.fieldReply) return;
    this.store.set({ snapshot: snap, button: snap ? this.buttonPosition() : null });
    if (cause === 'initial') return; // уже существующее выделение не уходит автоматически
    this.scheduler.offer(
      snap && !snap.images.length
        ? { hash: snap.hash, text: snap.text, hiddenExcluded: snap.hiddenExcluded, tooLong: snap.tooLong, length: snap.length }
        : null,
    );
  }

  private onCleared(): void {
    const s = this.store.get();
    if (s.snapshot || s.button) this.store.set({ snapshot: null, button: null });
    this.scheduler.cancel();
  }

  /** Scroll and resize: only a window that really moves, or a selection button that moves, is a change. */
  private onViewportChange(): void {
    const s = this.store.get();
    const patch: Partial<ViewState> = {};
    const rect = clampRect(s.rect, innerWidth, innerHeight);
    if (!sameRect(rect, s.rect)) patch.rect = rect;
    if (s.snapshot) {
      const button = this.buttonPosition();
      if (!samePoint(button, s.button)) patch.button = button;
    }
    if (Object.keys(patch).length) this.store.set(patch);
  }

  private onVisibility(visible: boolean): void {
    if (!visible) {
      this.pendingHighlight = null;
      this.clicks.cancel();
      this.scheduler.cancel(); // уход со вкладки сбрасывает кандидата
      return;
    }
    // Вкладка снова на экране: обновляем состояние (настройки могли измениться в другой вкладке).
    this.send({ type: 'HELLO', visible: this.store.get().visible, minimized: this.store.get().minimized });
  }

  private onPageHide(): void {
    this.resetPageRequest();
    this.clicks.cancel();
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
