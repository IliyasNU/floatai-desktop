import type { DiagSample, TokenUsage } from './diagnostics';

export const TEMPLATE_IDS = ['explain', 'summary', 'translate', 'analyze', 'custom'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

/**
 * How the user starts an answer to a question on the page.
 * `selection`: select the question text and press the answer shortcut. `click`: click the question text.
 */
export const ANSWER_TRIGGERS = ['selection', 'click'] as const;
export type AnswerTrigger = (typeof ANSWER_TRIGGERS)[number];

/** Обычные настройки (storage.local). Base URL и модель здесь — только для предзаполнения формы. */
export interface Settings {
  baseUrl: string;
  model: string;
  systemPrompt: string;
  timeoutSec: number;
  maxSelectionChars: number;
  template: TemplateId;
  customInstruction: string;
  translateLang: string;
  autoDelayMs: number;
  exclusions: string[];
  /** Settings saved before this option existed read as `selection`. */
  answerTrigger: AnswerTrigger;
  /** Missing legacy values default to best_effort on settings read. */
  answerPolicy?: 'best_effort' | 'strict';
  /** Course definitions and rules the user pasted. Sent only with requests that answer a question on the page. */
  courseContext: string;
  /** Load quietly on permitted HTTPS pages, including after browser restarts. */
  autoStart: boolean;
  /** Keep a local log of timings and token counts (shared/diagnostics.ts). Off unless the user turns it on. */
  diagnostics: boolean;
}

/** Позиция окна относительно ближайших краёв viewport. */
export interface StoredGeometry {
  ax: 'l' | 'r';
  ay: 't' | 'b';
  dx: number;
  dy: number;
  width: number;
  height: number;
}

export interface UiPrefs {
  geometry: StoredGeometry | null;
  opacity: number;
}

export type ErrorCategory =
  | 'not_configured'
  | 'permission'
  | 'auth'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'bad_response'
  | 'model'
  | 'provider'
  | 'interrupted'
  | 'aborted';

export interface ErrorInfo {
  category: ErrorCategory;
  message: string;
  status?: number;
  retryAfterSec?: number;
  openOptions?: boolean;
  retryable: boolean;
}

export type RequestKind = 'manual' | 'auto' | 'followup';
export type FieldReplyKind = true | 'mixed';
/**
 * `question`: numbered options read from one Moodle question. `true`: options copied from the selected text.
 * `multiple`: checkboxes of one Moodle question. `match`: places and items of one Moodle drag-and-drop question.
 * `select`: rows and drop-down lists of one Moodle matching question.
 * `unit`: the number box and the separate unit list or unit radios of one Moodle numerical or calculated question.
 * `gapselect`: the blanks with drop-down lists in the passage of one Moodle "Select missing words" question.
 */
export type ChoiceHintKind = true | 'question' | 'multiple' | 'match' | 'select' | 'unit' | 'gapselect' | 'cloze' | 'ordering' | 'markers' | 'essay';
/** Set when the box needs the exact answer to a question (for example in Moodle). `number` is for a numeric box. */
export type FieldAnswerKind = 'text' | 'number';
export type TurnStatus = 'pending' | 'done' | 'error' | 'aborted' | 'interrupted';

export interface QuoteInfo {
  text: string;
  imageCount?: number;
  length: number;
  hash: string;
  hiddenExcluded: boolean;
  template: TemplateId;
  translateLang: string;
  customInstruction: string;
  fieldReply?: FieldReplyKind;
  fieldAnswer?: FieldAnswerKind;
  choiceHint?: ChoiceHintKind;
  /** Length of the course context sent with this question, if any. */
  courseContextChars?: number;
  /** The reply contract the request asked for (FIELD_REPLY_CONTRACT). Missing in turns saved by earlier versions. */
  replyContract?: string;
  /** The quote text was shortened to keep the history within its storage budget. It cannot be sent again. */
  storageTrimmed?: boolean;
  answerPolicy?: 'best_effort' | 'strict';
}

export interface Turn {
  turnId: string;
  kind: RequestKind;
  quote?: QuoteInfo;
  /**
   * Image data of a new turn. The first save moves it into attachments (dialogStore.ts), so the dialog record that is
   * rewritten on every change holds no image data. Dialogs saved by earlier versions may still hold it here.
   */
  images?: string[];
  /** Images stored in their own keys, in marker order. */
  attachments?: { id: string; bytes: number }[];
  /** The images of this turn were removed to keep the history within its storage budget. */
  imagesDropped?: boolean;
  question?: string;
  status: TurnStatus;
  answer?: string;
  /** Set by the provider's length limit, or when FloatAI shortened the stored answer (`storageTrimmed`). */
  truncated?: boolean;
  /** FloatAI shortened this answer to keep the history within its storage budget. The answer counts as cut. */
  storageTrimmed?: boolean;
  refusal?: boolean;
  /** The provider's token counts for this reply, if it sent them. */
  usage?: TokenUsage;
  error?: ErrorInfo;
  startedAt: number;
  finishedAt?: number;
}

/**
 * The request context a branch started with: what the worker sent besides the quote. Follow-ups and retries of later
 * turns use it, so a later change in settings does not rewrite the context of earlier requests. Bounded by the settings
 * limits (SYSTEM_PROMPT_MAX, COURSE_CONTEXT_MAX). Holds no key and never reaches the page.
 * - `reading`: explain, summarize, translate, analyze, custom, and chat without a quote: the user's system instruction.
 * - `question`: a question on the page: the answer policy and the course context sent with it.
 */
export type BranchContext =
  | { v: 1; mode: 'reading'; systemPrompt: string }
  | { v: 1; mode: 'question'; policy: 'best_effort' | 'strict'; courseContext: string };

/** Ветка: новая цитата (ручная или авто) или вопрос без цитаты, плюс уточнения к ней. */
export interface Branch {
  branchId: string;
  source: 'manual' | 'auto' | 'chat';
  turns: Turn[];
  /** Missing in branches saved by earlier versions: see `branchContext` in contextBuilder.ts. */
  context?: BranchContext;
}

/** A branch as the page sees it: without its request context. */
export type BranchView = Omit<Branch, 'context'>;

/** Журнал активного запроса: пишется до сетевой отправки. */
export interface ActiveRequest {
  requestId: string;
  dialogId: string;
  branchId: string;
  turnId: string;
  kind: RequestKind;
  startedAt: number;
  quoteHash?: string;
}

export interface Dialog {
  dialogId: string;
  documentId: string;
  tabId: number;
  origin: string;
  branches: Branch[];
  activeRequest: ActiveRequest | null;
  /** hash цитат, уже обработанных или находящихся в работе. */
  processed: string[];
  seenClientIds: string[];
  trimmed: boolean;
  updatedAt: number;
  /** Stored revision, raised by every save. 0 or missing: a new dialog that was never saved. */
  rev?: number;
}

export interface AutoRecord {
  enabled: boolean;
  paused: boolean;
  pauseReason?: string;
  tabId: number;
}

export type ApiReason = 'no_config' | 'no_model' | 'no_key' | 'no_permission';

export interface ApiView {
  ready: boolean;
  reason?: ApiReason;
  host: string | null;
}

export interface DialogView {
  dialogId: string;
  branches: BranchView[];
  busy: boolean;
  busyTurnId: string | null;
  processed: string[];
  trimmed: boolean;
}

/** Всё, что worker сообщает окну. Ключа, Base URL и заголовков здесь нет — только хост для показа. */
export interface ClientState {
  api: ApiView;
  dialog: DialogView;
  auto: { enabled: boolean; paused: boolean; pauseReason?: string; delayMs: number };
  prefs: {
    template: TemplateId;
    translateLang: string;
    customInstruction: string;
    maxSelectionChars: number;
    answerTrigger: AnswerTrigger;
    opacity: number;
    geometry: StoredGeometry | null;
    /** The page reports its own timings only while this is on. */
    diagnostics: boolean;
  };
  site: { host: string; excluded: boolean };
}

export type ServerEvent =
  | { type: 'STATE'; state: ClientState }
  | { type: 'SETTLED'; turnId: string; ok: boolean; category?: ErrorCategory; kind: RequestKind }
  | { type: 'NOTICE'; message: string; clientId?: string };

export interface VerifiedStatus {
  ok: boolean;
  message: string;
  at: number;
}

export interface OptionsView {
  settings: Settings;
  api: {
    baseUrl: string;
    host: string | null;
    endpoint: string | null;
    model: string;
    hasKey: boolean;
    permission: boolean;
    verified: VerifiedStatus | null;
  };
}

export type OptionsResponse =
  | { ok: true; view: OptionsView; message?: string; models?: string[]; diagnostics?: DiagSample[] }
  | { ok: false; error: string; view?: OptionsView };

/** Категории, после которых автоотправка встаёт на паузу. */
export const SYSTEMIC_ERRORS: readonly ErrorCategory[] = ['not_configured', 'permission', 'auth', 'rate_limit', 'model'];

export function isSystemicError(category: ErrorCategory | undefined): boolean {
  return category !== undefined && SYSTEMIC_ERRORS.includes(category);
}
