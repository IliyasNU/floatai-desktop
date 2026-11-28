import type {
  ActiveRequest, ApiView, Branch, Dialog, ChoiceHintKind, ClientState, ErrorCategory, ErrorInfo, FieldAnswerKind, FieldReplyKind, Settings, TemplateId,
  Turn,
} from '../shared/types';
import { isSystemicError } from '../shared/types';
import { ANSWER_MAX_CHARS, ANY_MAX_PER_MINUTE, AUTO_MAX_PER_MINUTE, QUESTION_MAX_CHARS } from '../shared/constants';
import { FIELD_REPLY_CONTRACT, isQuestionQuote } from '../shared/answerReply';
import { branchContext, buildFollowupMessages, buildQuoteRequest, contextFromSettings, type ChatMessage } from '../shared/contextBuilder';
import { charLength, hashText, randomId } from '../shared/hash';
import { chatCompletion, type AdapterResult } from './adapter';
import { apiView, getApiSession, notReadyText, type ApiSession } from './apiConfig';
import { findTurn, loadDialog, loadTurnImages, newDialog, recoverInterrupted, saveDialog, StorageFullError } from './dialogStore';
import { diag, recordSample } from './diag';
import { withLock } from './mutex';
import { getAuto, isExcluded, RateLimiter, setAuto } from './policy';
import { abortDocument, connections, finishRequest, post, startRequest, type AbortReason, type Conn } from './runtime';
import { getSettings, getUiPrefs } from './settingsStore';

const autoLimiter = new RateLimiter(AUTO_MAX_PER_MINUTE);
const anyLimiter = new RateLimiter(ANY_MAX_PER_MINUTE);

let readyPromise: Promise<void> | null = null;

/** Восстановление журнала выполняется до обработки любых команд. */
export function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = recoverInterrupted().then(
      (n) => {
        if (n) diag({ event: 'recover', count: n });
      },
      () => undefined,
    );
  }
  return readyPromise;
}

export function notice(conn: Conn, message: string, clientId?: string): void {
  post(conn, { type: 'NOTICE', message, clientId });
}

const STORAGE_FULL = 'Не удалось сохранить историю: хранилище браузера переполнено. Очистите диалоги в настройках';

/**
 * Results the worker received but the browser refused to store, by document. The chat shows them until the dialog is
 * saved again, so a received answer is never lost silently and the window never waits for ever. They live only as long
 * as this worker; after a restart, recovery marks the stored request as interrupted.
 */
const unsaved = new Map<string, { requestId: string; dialog: Dialog }>();

/** The dialog as the user should see it: the stored one, or the unsaved result of its running request. */
async function currentDialog(documentId: string): Promise<Dialog | null> {
  const stored = await loadDialog(documentId);
  const memo = unsaved.get(documentId);
  if (memo && stored?.activeRequest?.requestId === memo.requestId && stored.dialogId === memo.dialog.dialogId) {
    return structuredClone(memo.dialog);
  }
  unsaved.delete(documentId);
  return stored;
}

/** A branch whose turns carry their images again, for a request. A turn whose images are gone is marked so. */
async function withImages(documentId: string, branch: Branch): Promise<Branch> {
  const turns = await Promise.all(branch.turns.map(async (turn) => {
    if (!turn.attachments?.length) return turn;
    const images = await loadTurnImages(documentId, turn);
    return images ? { ...turn, images } : { ...turn, attachments: undefined, imagesDropped: true };
  }));
  return { ...branch, turns };
}

export async function buildClientState(conn: Conn): Promise<ClientState> {
  const [settings, ui, session, dialog, auto] = await Promise.all([
    getSettings(),
    getUiPrefs(),
    getApiSession(),
    currentDialog(conn.documentId),
    getAuto(conn.documentId),
  ]);
  const api = await apiView(session);
  const excluded = isExcluded(conn.host, settings.exclusions);
  return {
    api,
    dialog: {
      dialogId: dialog?.dialogId ?? '',
      // The request context (course text, system instruction) stays in the worker.
      branches: dialog?.branches.map(({ context: _context, ...branch }) => ({
        ...branch,
        // Image data and storage IDs stay in the worker; the page gets the count.
        turns: branch.turns.map(({ images, attachments, ...turn }) => {
          const count = images?.length ?? attachments?.length ?? 0;
          return count && turn.quote ? { ...turn, quote: { ...turn.quote, imageCount: count } } : turn;
        }),
      })) ?? [],
      busy: !!dialog?.activeRequest,
      busyTurnId: dialog?.activeRequest?.turnId ?? null,
      processed: dialog?.processed ?? [],
      trimmed: dialog?.trimmed ?? false,
    },
    auto: {
      enabled: !!auto?.enabled && !excluded,
      paused: !!auto?.paused,
      pauseReason: auto?.pauseReason,
      delayMs: settings.autoDelayMs,
    },
    prefs: {
      template: settings.template,
      translateLang: settings.translateLang,
      customInstruction: settings.customInstruction,
      maxSelectionChars: settings.maxSelectionChars,
      answerTrigger: settings.answerTrigger,
      opacity: ui.opacity,
      geometry: ui.geometry,
      diagnostics: settings.diagnostics,
    },
    site: { host: conn.host, excluded },
  };
}

export async function pushState(conn: Conn): Promise<void> {
  try {
    post(conn, { type: 'STATE', state: await buildClientState(conn) });
  } catch {
    // хранилище недоступно (расширение выгружается) — окно получит состояние при следующем подключении
  }
}

export async function broadcastAll(): Promise<void> {
  await Promise.all([...connections.values()].map((c) => pushState(c)));
}

function notReadyError(view: ApiView): ErrorInfo {
  return {
    category: view.reason === 'no_permission' ? 'permission' : 'not_configured',
    message: notReadyText(view),
    openOptions: true,
    retryable: true,
  };
}

/**
 * The request for the first turn of a branch. It takes the context from the current settings and keeps it in the branch,
 * so follow-ups use the same course context and policy. The quote notes how much course context went with it and which
 * policy, and the chat shows both. A retry of the first turn calls this again: it sends today's settings and the note
 * shows them.
 */
function startBranchRequest(settings: Settings, branch: Branch, turn: Turn, images = turn.images): ChatMessage[] {
  const context = contextFromSettings(settings, turn.quote);
  branch.context = context;
  if (turn.quote) {
    const question = context.mode === 'question' && isQuestionQuote(turn.quote);
    turn.quote.courseContextChars = question ? charLength(context.courseContext) || undefined : undefined;
    turn.quote.answerPolicy = question ? context.policy : undefined;
  }
  return buildQuoteRequest(context, { ...turn, images });
}

function failTurn(turn: Turn, error: ErrorInfo): void {
  turn.status = 'error';
  turn.error = error;
  turn.finishedAt = Date.now();
}

function abortError(reason: string | null): ErrorInfo {
  switch (reason as AbortReason | null) {
    case 'left':
      return { category: 'interrupted', message: 'Прервано: страница закрыта или обновлена', retryable: true };
    case 'config':
      return { category: 'interrupted', message: 'Прервано: настройки API изменились', retryable: true };
    case 'permission':
      return { category: 'permission', message: 'Разрешение на доступ к API отозвано', openOptions: true, retryable: true };
    default:
      return {
        category: 'aborted',
        message: 'Остановлено. Провайдер мог успеть обработать и списать запрос',
        retryable: true,
      };
  }
}

interface Job {
  req: ActiveRequest;
  messages: ChatMessage[];
  session: ApiSession;
  timeoutSec: number;
}

export async function pauseAuto(conn: Conn, reason: string): Promise<void> {
  const rec = await getAuto(conn.documentId);
  if (!rec?.enabled || rec.paused) return;
  await setAuto(conn.documentId, { ...rec, paused: true, pauseReason: reason });
  diag({ event: 'auto_pause' });
  await pushState(conn);
}

/** Сетевой запрос вне мьютекса; результат принимается только если диалог и запрос не сменились. */
async function runRequest(documentId: string, job: Job): Promise<void> {
  const { req, messages, session, timeoutSec } = job;
  const controller = startRequest(req.requestId, documentId, session.host);
  let result: AdapterResult;
  try {
    result = await chatCompletion(
      { endpoint: session.endpoint, apiKey: session.apiKey, model: session.model, timeoutMs: timeoutSec * 1000, host: session.host },
      messages,
      controller.signal,
    );
  } finally {
    finishRequest(req.requestId);
  }
  const reason = controller.signal.aborted ? String(controller.signal.reason ?? 'stop') : null;
  diag({
    event: 'request',
    category: result.ok ? 'ok' : result.error.category,
    status: result.ok ? result.status : result.error.status,
    durationMs: result.durationMs,
    kind: req.kind,
  });
  void recordSample({
    phase: 'request', ms: result.durationMs, kind: req.kind, ok: result.ok,
    category: result.ok ? 'ok' : result.error.category, usage: result.ok ? result.usage : undefined,
  });

  let storageFailed = false;
  const settled = await withLock(documentId, async (): Promise<{ ok: boolean; category?: ErrorCategory } | null> => {
    const d = await currentDialog(documentId);
    if (!d || d.dialogId !== req.dialogId || d.activeRequest?.requestId !== req.requestId) {
      diag({ event: 'late_drop' });
      return null;
    }
    d.activeRequest = null;
    const found = findTurn(d, req.turnId);
    let outcome: { ok: boolean; category?: ErrorCategory } | null = null;
    if (found) {
      const t = found.turn;
      t.finishedAt = Date.now();
      if (result.ok) {
        t.status = 'done';
        t.answer = result.content.slice(0, ANSWER_MAX_CHARS);
        t.truncated = result.truncated || result.content.length > ANSWER_MAX_CHARS;
        t.refusal = result.refusal;
        t.usage = result.usage;
        t.error = undefined;
        outcome = { ok: true };
      } else {
        const err = result.error.category === 'aborted' ? abortError(reason) : result.error;
        t.status = err.category === 'aborted' ? 'aborted' : err.category === 'interrupted' ? 'interrupted' : 'error';
        t.error = err;
        outcome = { ok: false, category: err.category };
      }
    }
    if (!result.ok && req.quoteHash) d.processed = d.processed.filter((h) => h !== req.quoteHash);
    try {
      const started = performance.now();
      if (!(await saveDialog(d))) {
        diag({ event: 'late_drop' });
        return null;
      }
      void recordSample({ phase: 'storage', ms: performance.now() - started, count: 1 });
      unsaved.delete(documentId);
    } catch (e) {
      if (!(e instanceof StorageFullError)) throw e;
      unsaved.set(documentId, { requestId: req.requestId, dialog: structuredClone(d) });
      storageFailed = true;
    }
    return outcome;
  });

  const conn = connections.get(documentId);
  if (!conn) return;
  if (storageFailed) notice(conn, 'Ответ получен, но не сохранён в истории: хранилище браузера переполнено. Скопируйте его сейчас');
  if (settled) {
    post(conn, { type: 'SETTLED', turnId: req.turnId, ok: settled.ok, category: settled.category, kind: req.kind });
    if (!settled.ok && req.kind === 'auto' && isSystemicError(settled.category)) {
      await pauseAuto(conn, 'ошибка API');
    }
  }
  await pushState(conn);
}

function launch(documentId: string, job: Job | null): void {
  if (job) void runRequest(documentId, job);
}

export interface QuoteCommand {
  clientId: string;
  kind: 'manual' | 'auto';
  text: string;
  images?: string[];
  hiddenExcluded: boolean;
  template: TemplateId;
  fieldReply?: FieldReplyKind;
  fieldAnswer?: FieldAnswerKind;
  choiceHint?: ChoiceHintKind;
  /** Set when a click on a Moodle question started the request. */
  trigger?: 'click';
}

export async function submitQuote(conn: Conn, cmd: QuoteCommand): Promise<void> {
  await ensureReady();
  const reject = (message: string): void => notice(conn, message, cmd.clientId);
  const settings = await getSettings();
  if (isExcluded(conn.host, settings.exclusions)) return reject('Сайт в исключениях — отправка отключена');
  const text = cmd.text.trim();
  const length = charLength(text);
  if (!length) return reject('Нет текста для отправки');
  if (length > settings.maxSelectionChars) {
    return reject(`Текст длиннее лимита: ${length} / ${settings.maxSelectionChars}`);
  }
  const pageAction = cmd.fieldReply || cmd.choiceHint;
  if ((pageAction && cmd.kind !== 'manual') || (cmd.fieldReply && cmd.choiceHint) || (cmd.fieldAnswer && !cmd.fieldReply)) {
    return reject('Некорректное действие для выделенного текста');
  }
  if (cmd.trigger === 'click') {
    // A click answers one Moodle question: its box or its numbered choices.
    if (cmd.choiceHint === true || (!cmd.choiceHint && !cmd.fieldAnswer)) return reject('Некорректное действие для выделенного текста');
    // A page whose port slept may still hold the old mode. Refuse, then send it the current one.
    if (settings.answerTrigger !== 'click') {
      reject('Режим «По клику» выключен в настройках');
      return pushState(conn);
    }
  }
  // A field reply may carry images only for one question, where the client reads them from the question text.
  if (cmd.images && (cmd.kind !== 'manual' || (cmd.fieldReply && !cmd.fieldAnswer))) {
    return reject('Изображения отправляются по выделению вручную');
  }
  if (cmd.kind === 'auto') {
    const auto = await getAuto(conn.documentId);
    if (!auto?.enabled || auto.paused || !conn.visible) return;
    const tab = await chrome.tabs.get(conn.tabId).catch(() => null);
    if (!tab?.active) return;
    if (!autoLimiter.allow(conn.documentId)) return pauseAuto(conn, 'слишком частые автозапросы');
  }
  if (!anyLimiter.allow(conn.documentId)) return reject('Слишком много запросов за минуту — подождите');

  const session = await getApiSession();
  const view = await apiView(session);
  const quoteHash = hashText(text);
  const job = await withLock(conn.documentId, async (): Promise<Job | null> => {
    const d = (await currentDialog(conn.documentId)) ?? newDialog(conn.documentId, conn.tabId, conn.origin);
    if (d.seenClientIds.includes(cmd.clientId)) return null;
    d.seenClientIds.push(cmd.clientId);
    if (d.activeRequest) {
      await saveDialog(d);
      reject('Идёт запрос — дождитесь ответа или нажмите «Стоп»');
      return null;
    }
    const turn: Turn = {
      turnId: pageAction ? cmd.clientId : randomId(),
      kind: cmd.kind,
      quote: {
        text,
        length,
        hash: quoteHash,
        hiddenExcluded: cmd.hiddenExcluded,
        template: cmd.template,
        translateLang: settings.translateLang,
        customInstruction: settings.customInstruction,
        fieldReply: cmd.fieldReply,
        fieldAnswer: cmd.fieldAnswer,
        choiceHint: cmd.choiceHint,
        // A question box answers in the JSON contract; a plain draft stays plain text.
        replyContract: cmd.fieldAnswer ? FIELD_REPLY_CONTRACT : undefined,
      },
      status: 'pending',
      startedAt: Date.now(),
      images: cmd.images,
    };
    const branch: Branch = { branchId: randomId(), source: cmd.kind, turns: [turn] };
    d.branches.push(branch);
    if (!view.ready || !session) {
      failTurn(turn, notReadyError(view));
      await saveDialog(d);
      return null;
    }
    const req: ActiveRequest = {
      requestId: randomId(),
      dialogId: d.dialogId,
      branchId: branch.branchId,
      turnId: turn.turnId,
      kind: cmd.kind,
      startedAt: Date.now(),
      quoteHash: pageAction || cmd.images ? undefined : quoteHash,
    };
    d.activeRequest = req;
    if (req.quoteHash && !d.processed.includes(req.quoteHash)) d.processed.push(req.quoteHash);
    const messages = startBranchRequest(settings, branch, turn);
    // журнал фиксируется до сетевой отправки
    if (!(await saveDialog(d))) {
      reject('История диалога изменилась — повторите запрос');
      return null;
    }
    return { req, messages, session, timeoutSec: settings.timeoutSec };
  }).catch(storageRefused(conn, cmd.clientId));
  await pushState(conn);
  if (!job && cmd.kind === 'auto' && !view.ready) await pauseAuto(conn, 'API не готов');
  launch(conn.documentId, job);
}

export async function submitFollowup(conn: Conn, cmd: { clientId: string; text: string }): Promise<void> {
  await ensureReady();
  const text = cmd.text.trim();
  if (!text) return;
  if (charLength(text) > QUESTION_MAX_CHARS) return notice(conn, 'Вопрос длиннее 4 000 символов');
  const settings = await getSettings();
  if (isExcluded(conn.host, settings.exclusions)) return notice(conn, 'Сайт в исключениях — отправка отключена');
  if (!anyLimiter.allow(conn.documentId)) return notice(conn, 'Слишком много запросов за минуту — подождите');
  const session = await getApiSession();
  const view = await apiView(session);
  const job = await withLock(conn.documentId, async (): Promise<Job | null> => {
    const d = (await currentDialog(conn.documentId)) ?? newDialog(conn.documentId, conn.tabId, conn.origin);
    if (d.seenClientIds.includes(cmd.clientId)) return null;
    d.seenClientIds.push(cmd.clientId);
    if (d.activeRequest) {
      await saveDialog(d);
      notice(conn, 'Идёт запрос — дождитесь ответа или нажмите «Стоп»');
      return null;
    }
    let branch = d.branches[d.branches.length - 1];
    if (!branch) {
      branch = { branchId: randomId(), source: 'chat', turns: [], context: contextFromSettings(settings, undefined) };
      d.branches.push(branch);
    }
    const turn: Turn = { turnId: randomId(), kind: 'followup', question: text, status: 'pending', startedAt: Date.now() };
    branch.turns.push(turn);
    if (!view.ready || !session) {
      failTurn(turn, notReadyError(view));
      await saveDialog(d);
      return null;
    }
    // A follow-up uses the context its branch started with, never a newer one from settings.
    const messages = buildFollowupMessages(branchContext(branch, settings), await withImages(conn.documentId, branch), turn.turnId);
    const req: ActiveRequest = {
      requestId: randomId(),
      dialogId: d.dialogId,
      branchId: branch.branchId,
      turnId: turn.turnId,
      kind: 'followup',
      startedAt: Date.now(),
    };
    d.activeRequest = req;
    if (!(await saveDialog(d))) {
      notice(conn, 'История диалога изменилась — повторите запрос');
      return null;
    }
    return { req, messages, session, timeoutSec: settings.timeoutSec };
  }).catch(storageRefused(conn));
  await pushState(conn);
  launch(conn.documentId, job);
}

export async function retryTurn(conn: Conn, cmd: { clientId: string; turnId: string }): Promise<void> {
  await ensureReady();
  const settings = await getSettings();
  if (isExcluded(conn.host, settings.exclusions)) return notice(conn, 'Сайт в исключениях — отправка отключена');
  if (!anyLimiter.allow(conn.documentId)) return notice(conn, 'Слишком много запросов за минуту — подождите');
  const session = await getApiSession();
  const view = await apiView(session);
  const job = await withLock(conn.documentId, async (): Promise<Job | null> => {
    const d = await currentDialog(conn.documentId);
    if (!d || d.seenClientIds.includes(cmd.clientId)) return null;
    d.seenClientIds.push(cmd.clientId);
    const found = findTurn(d, cmd.turnId);
    if (d.activeRequest || !found || found.turn.status === 'pending' || found.turn.status === 'done') {
      await saveDialog(d);
      if (d.activeRequest) notice(conn, 'Идёт запрос — дождитесь ответа или нажмите «Стоп»');
      return null;
    }
    const { branch, turn, index } = found;
    if (!view.ready || !session) {
      failTurn(turn, notReadyError(view));
      await saveDialog(d);
      return null;
    }
    // A retry sends the same request again. If storage had to shorten its text or drop its images, it cannot.
    const full = await withImages(conn.documentId, branch);
    const first = index === 0 ? full.turns[0] : undefined;
    if (first?.quote?.storageTrimmed || first?.imagesDropped) {
      await saveDialog(d);
      notice(conn, first.imagesDropped
        ? 'Изображения этого вопроса удалены из истории, чтобы уложиться в лимит. Задайте вопрос заново'
        : 'Текст этого вопроса сокращён в истории, чтобы уложиться в лимит. Выделите его заново');
      return null;
    }
    turn.status = 'pending';
    turn.error = undefined;
    turn.startedAt = Date.now();
    turn.finishedAt = undefined;
    // Retry of the first turn: a new request with today's settings, shown on the quote. Retry of a later turn: the branch
    // context, as for any follow-up.
    const messages =
      index === 0 && turn.quote
        ? startBranchRequest(settings, branch, turn, first?.images)
        : buildFollowupMessages(branchContext(branch, settings), full, turn.turnId);
    const quoteHash = turn.quote?.fieldReply || turn.quote?.choiceHint || turn.images ? undefined : turn.quote?.hash;
    const req: ActiveRequest = {
      requestId: randomId(),
      dialogId: d.dialogId,
      branchId: branch.branchId,
      turnId: turn.turnId,
      kind: turn.kind,
      startedAt: Date.now(),
      quoteHash,
    };
    d.activeRequest = req;
    if (quoteHash && !d.processed.includes(quoteHash)) d.processed.push(quoteHash);
    if (!(await saveDialog(d))) {
      notice(conn, 'История диалога изменилась — повторите запрос');
      return null;
    }
    return { req, messages, session, timeoutSec: settings.timeoutSec };
  }).catch(storageRefused(conn));
  await pushState(conn);
  launch(conn.documentId, job);
}

/** A request whose journal the browser refused to store is not sent: nothing waits, and the user is told why. */
function storageRefused(conn: Conn, clientId?: string): (e: unknown) => null {
  return (e) => {
    if (!(e instanceof StorageFullError)) throw e;
    notice(conn, STORAGE_FULL, clientId);
    return null;
  };
}

export async function stopRequest(conn: Conn): Promise<void> {
  if (abortDocument(conn.documentId, 'stop') > 0) return; // результат запишет runRequest
  await withLock(conn.documentId, async () => {
    const d = await currentDialog(conn.documentId);
    if (!d?.activeRequest) return;
    const found = findTurn(d, d.activeRequest.turnId);
    if (found) {
      found.turn.status = 'aborted';
      found.turn.error = abortError('stop');
      found.turn.finishedAt = Date.now();
    }
    d.activeRequest = null;
    await saveDialog(d).catch(() => false);
  });
  await pushState(conn);
}

/** Очистка: новый dialogId, поэтому запоздалый ответ старого запроса будет отброшен. */
export async function clearDialog(conn: Conn): Promise<void> {
  await withLock(conn.documentId, async () => {
    abortDocument(conn.documentId, 'clear');
    unsaved.delete(conn.documentId);
    await saveDialog(newDialog(conn.documentId, conn.tabId, conn.origin)).catch(() => false);
  });
  await pushState(conn);
}

export async function setAutoEnabled(conn: Conn, on: boolean): Promise<void> {
  if (on) {
    const settings = await getSettings();
    if (isExcluded(conn.host, settings.exclusions)) return notice(conn, 'Сайт в исключениях');
    const view = await apiView(await getApiSession());
    if (!view.ready) return notice(conn, 'Сначала настройте API');
    await setAuto(conn.documentId, {
      enabled: true,
      paused: !conn.visible,
      pauseReason: conn.visible ? undefined : 'окно скрыто',
      tabId: conn.tabId,
    });
  } else {
    await setAuto(conn.documentId, null);
  }
  await pushState(conn);
}

export async function setAutoPaused(conn: Conn, paused: boolean, reason?: string): Promise<void> {
  const rec = await getAuto(conn.documentId);
  if (rec?.enabled) {
    if (!paused) {
      const view = await apiView(await getApiSession());
      if (!view.ready) {
        notice(conn, 'Сначала настройте API');
        await pushState(conn);
        return;
      }
    }
    await setAuto(conn.documentId, { ...rec, paused, pauseReason: paused ? (reason ?? 'пауза') : undefined });
  }
  await pushState(conn);
}

export async function setWindowState(conn: Conn, visible: boolean, minimized: boolean): Promise<void> {
  conn.visible = visible;
  conn.minimized = minimized;
  if (!visible) await pauseAuto(conn, 'окно скрыто');
  await pushState(conn);
}

/** Документ ушёл (pagehide, навигация, закрытие): ожидание отменяется, грант автоотправки снимается. */
export async function documentLeft(conn: Conn): Promise<void> {
  abortDocument(conn.documentId, 'left');
  await setAuto(conn.documentId, null);
  autoLimiter.forget(conn.documentId);
  anyLimiter.forget(conn.documentId);
}
