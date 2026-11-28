import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ApiView, BranchView as BranchData, ClientState, QuoteInfo, Turn } from '../../shared/types';
import { templateLabel } from '../../shared/templates';
import { formatNumber } from '../../shared/hash';
import { hasFieldContract, numberWithUnit, problemText, questionChoiceLine, readQuestionReply, type QuestionReply } from '../../shared/answerReply';
import { useCtl, useTick } from './context';
import { Markdown } from './Markdown';

const API_TEXT: Record<NonNullable<ApiView['reason']>, string> = {
  no_config: 'API не настроен. Укажите адрес провайдера, модель и ключ.',
  no_model: 'Не указана модель.',
  no_key: 'Введите ключ API.',
  no_permission: 'Нет разрешения на доступ к провайдеру.',
};

function ApiNotice({ api }: { api: ApiView }) {
  const ctl = useCtl();
  const text = api.reason === 'no_permission' && api.host ? `Нет разрешения на доступ к ${api.host}.` : API_TEXT[api.reason ?? 'no_config'];
  return (
    <div className="fa-notice fa-notice--warn">
      <p>{text}</p>
      <button type="button" className="fa-btn fa-btn--primary" onClick={() => ctl.openOptions()}>
        Открыть настройки
      </button>
    </div>
  );
}

function QuoteCard({ turn }: { turn: Turn }) {
  const [open, setOpen] = useState(false);
  const q = turn.quote;
  if (!q) return null;
  const long = q.text.length > 420 || q.text.split('\n').length > 6;
  return (
    <div className="fa-quote">
      <div className="fa-quote__meta">
        <span className="fa-chip">
          {q.choiceHint === 'match' ? 'Перетаскивание' : q.choiceHint === 'select' ? 'Сопоставление'
            : q.choiceHint === 'unit' ? 'Число и единица' : q.choiceHint === 'gapselect' ? 'Пропущенные слова'
              : q.choiceHint === 'essay' ? 'Черновик эссе' : q.choiceHint === 'cloze' ? 'Составной вопрос' : q.choiceHint ? 'Подсказка'
            : q.fieldAnswer ? 'Ответ для поля'
            : q.fieldReply ? 'Черновик для поля' : templateLabel(q.template, q.translateLang)}
        </span>
        <span className={`fa-badge fa-badge--${turn.kind}`}>{turn.kind === 'auto' ? 'авто' : 'вручную'}</span>
        <span className="fa-muted">{formatNumber(q.length)} симв.</span>
        {q.answerPolicy === 'best_effort' && <span className="fa-muted" title="Модель может опираться на предположения. Проверьте ответ">Наиболее вероятный ответ</span>}
        {!!q.imageCount && <span className="fa-muted">{q.imageCount} изобр.</span>}
        {!!q.courseContextChars && (
          <span className="fa-muted" title="Вместе с вопросом отправлен контекст курса из настроек">
            + контекст курса {formatNumber(q.courseContextChars)} симв.
          </span>
        )}
        {q.hiddenExcluded && <span className="fa-muted">скрытый текст исключён</span>}
      </div>
      <blockquote className={`fa-quote__text fa-selectable${long && !open ? ' is-clamped' : ''}`}>{q.text}</blockquote>
      {long && (
        <button type="button" className="fa-link" onClick={() => setOpen(!open)}>
          {open ? 'Свернуть' : 'Показать полностью'}
        </button>
      )}
    </div>
  );
}

function RetryButton({ turn, busy }: { turn: Turn; busy: boolean }) {
  const ctl = useCtl();
  const ra = turn.error?.retryAfterSec;
  const left = ra && turn.finishedAt ? Math.ceil((turn.finishedAt + ra * 1000 - Date.now()) / 1000) : 0;
  useTick(left > 0 ? 1000 : 0);
  return (
    <button
      type="button"
      className="fa-btn fa-btn--sm"
      disabled={busy || left > 0}
      onClick={(e) => {
        if (e.nativeEvent.isTrusted) ctl.retry(turn.turnId);
      }}
    >
      {left > 0 ? `Повторить через ${left} с` : 'Повторить'}
    </button>
  );
}

/** A new paid request for a question that is still on the page. Its reply fills the question if it is still unanswered. */
function QuestionRetryButton({ turn, busy }: { turn: Turn; busy: boolean }) {
  const ctl = useCtl();
  return (
    <button
      type="button"
      className="fa-btn fa-btn--sm"
      disabled={busy}
      title="Новый платный запрос к модели. FloatAI снова прочитает вопрос на странице и заполнит его, если ответа ещё нет"
      onClick={(e) => {
        if (e.nativeEvent.isTrusted) ctl.retryQuestion(turn.turnId);
      }}
    >
      Повторить запрос
    </button>
  );
}

/** The provider's text as it came, shown as plain text. It never holds the key or request headers. */
function RawReply({ text }: { text: string }) {
  const ctl = useCtl();
  return (
    <details className="fa-raw">
      <summary>Исходный ответ модели</summary>
      <pre className="fa-raw__text fa-selectable">{text}</pre>
      <button type="button" className="fa-btn fa-btn--sm" onClick={() => void ctl.copy(text)}>
        Копировать исходный ответ
      </button>
    </details>
  );
}

function replyLines(reply: QuestionReply): string {
  switch (reply.kind) {
    case 'choice':
      return questionChoiceLine(reply.number, reply.label);
    case 'multiple':
      return reply.options.map(({ number, label }) => questionChoiceLine(number, label)).join('\n');
    case 'essay':
    case 'text':
      return reply.text;
    case 'field':
      return reply.choices.length ? `${reply.text}\nВарианты по группам: ${reply.choices.join(', ')}` : reply.text;
    case 'match':
      return reply.matches.map(({ slot, label }) => `${slot} → ${label}`).join('\n');
    case 'select':
      return reply.selections.map(({ rowText, label }) => `${rowText} → ${label}`).join('\n');
    case 'unit':
      return numberWithUnit(reply.number, reply.label, reply.unitPosition);
    case 'gapselect':
      return reply.answers.map(({ blank, label }) => `[${blank}] → ${label}`).join('\n');
    case 'cloze':
    case 'ordering':
    case 'markers':
      return reply.lines.join('\n');
  }
}

/** A reply to a question on the page: what the model chose, or why FloatAI could not use it, and the raw reply. */
function QuestionAnswerView({ turn, busy, retry }: { turn: Turn; busy: boolean; retry: boolean }) {
  const ctl = useCtl();
  // Parsed again only when the reply or the quote it is checked against changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reply = useMemo(() => readQuestionReply(turn), [turn.status, turn.answer, turn.truncated, turn.refusal, turn.quote]);
  if (!reply) return null;
  const raw = turn.answer ?? '';
  if (!reply.ok) {
    return (
      <div className="fa-answer" role="status">
        <p className="fa-warn-text">{problemText(reply)}</p>
        {raw.trim() ? <RawReply text={raw} /> : <p className="fa-muted">Провайдер не вернул текст.</p>}
        <div className="fa-answer__foot">{retry && <QuestionRetryButton turn={turn} busy={busy} />}</div>
      </div>
    );
  }
  const text = replyLines(reply.value);
  return (
    <div className="fa-answer">
      {reply.value.kind === 'match' && <p className="fa-muted">Место → элемент. Метки мест показаны в тексте вопроса выше.</p>}
      {reply.value.kind === 'select' && <p className="fa-muted">Строка → выбранный вариант.</p>}
      {reply.value.kind === 'unit' && <p className="fa-muted">Число и единица измерения.</p>}
      {reply.value.kind === 'gapselect' && <p className="fa-muted">Пропуск → выбранный вариант. Метки пропусков показаны в тексте вопроса выше.</p>}
      <p className="fa-plain fa-selectable">{text}</p>
      <RawReply text={raw} />
      <div className="fa-answer__foot">
        <button type="button" className="fa-btn fa-btn--sm" onClick={() => void ctl.copy(text)}>
          Копировать
        </button>
      </div>
    </div>
  );
}

function AnswerView({ turn, busy, retry }: { turn: Turn; busy: boolean; retry: boolean }) {
  const ctl = useCtl();
  useTick(turn.status === 'pending' ? 1000 : 0);
  if (turn.status === 'pending') {
    const sec = Math.max(0, Math.floor((Date.now() - turn.startedAt) / 1000));
    return (
      <div className="fa-answer fa-answer--pending" aria-live="polite">
        <span className="fa-spinner" aria-hidden />
        <span>Ожидание ответа… {sec} с</span>
        <button type="button" className="fa-btn fa-btn--sm" title="Прекращает ожидание; провайдер мог уже начать обработку" onClick={() => ctl.stop()}>
          Стоп
        </button>
      </div>
    );
  }
  // Replies that fill the page are read with the same checks the page uses. A plain draft stays Markdown.
  if (turn.status === 'done' && (turn.quote?.choiceHint || hasFieldContract(turn.quote))) {
    return <QuestionAnswerView turn={turn} busy={busy} retry={retry} />;
  }
  if (turn.status === 'done') {
    const answer = turn.answer ?? '';
    return (
      <div className="fa-answer">
        <div className="fa-md fa-selectable">
          <Markdown text={answer} />
        </div>
        <div className="fa-answer__foot">
          {turn.truncated && (
            <span className="fa-muted">
              {turn.storageTrimmed ? 'Ответ сокращён, чтобы история уложилась в лимит хранения' : 'Ответ обрезан провайдером (лимит длины)'}
            </span>
          )}
          {turn.refusal && <span className="fa-muted">Отказ модели</span>}
          {turn.usage?.prompt !== undefined && turn.usage.completion !== undefined && (
            <span className="fa-muted" title="Числа, которые прислал провайдер">
              Токены: {formatNumber(turn.usage.prompt)} → {formatNumber(turn.usage.completion)}
            </span>
          )}
          <button type="button" className="fa-btn fa-btn--sm" onClick={() => void ctl.copy(answer)}>
            Копировать
          </button>
        </div>
      </div>
    );
  }
  const err = turn.error;
  return (
    <div className={`fa-answer fa-answer--${turn.status}`} role="status">
      <p className="fa-error-text">{err?.message ?? 'Ошибка'}</p>
      <div className="fa-row">
        {retry ? <QuestionRetryButton turn={turn} busy={busy} /> : err?.retryable !== false && <RetryButton turn={turn} busy={busy} />}
        {err?.openOptions && (
          <button type="button" className="fa-btn fa-btn--sm" onClick={() => ctl.openOptions()}>
            Открыть настройки
          </button>
        )}
      </div>
    </div>
  );
}

const sameQuote = (a: QuoteInfo | undefined, b: QuoteInfo | undefined): boolean =>
  a === b || (!!a && !!b && a.text === b.text && a.length === b.length && a.imageCount === b.imageCount &&
    a.courseContextChars === b.courseContextChars && a.answerPolicy === b.answerPolicy && a.hiddenExcluded === b.hiddenExcluded &&
    a.template === b.template && a.translateLang === b.translateLang && a.choiceHint === b.choiceHint &&
    a.fieldReply === b.fieldReply && a.fieldAnswer === b.fieldAnswer && a.replyContract === b.replyContract && a.storageTrimmed === b.storageTrimmed);

/**
 * Every worker state carries new turn objects, even for turns that did not change. A turn renders again only when what
 * it shows changed: its status, text, error, or the busy and retry controls under it.
 */
function sameTurn(a: Turn, b: Turn): boolean {
  return a === b || (a.turnId === b.turnId && a.status === b.status && a.answer === b.answer && a.question === b.question &&
    a.truncated === b.truncated && a.refusal === b.refusal && a.storageTrimmed === b.storageTrimmed && a.startedAt === b.startedAt &&
    a.finishedAt === b.finishedAt && a.error?.message === b.error?.message && a.error?.retryable === b.error?.retryable &&
    a.error?.retryAfterSec === b.error?.retryAfterSec && a.error?.openOptions === b.error?.openOptions && sameQuote(a.quote, b.quote) &&
    a.usage?.prompt === b.usage?.prompt && a.usage?.completion === b.usage?.completion);
}

type TurnProps = { turn: Turn; busy: boolean; retry: boolean };

const TurnView = memo(function TurnView({ turn, busy, retry }: TurnProps) {
  return (
    <article className="fa-turn">
      {turn.quote ? <QuoteCard turn={turn} /> : <div className="fa-question fa-selectable">{turn.question}</div>}
      <AnswerView turn={turn} busy={busy} retry={retry} />
    </article>
  );
}, (a: TurnProps, b: TurnProps) => a.busy === b.busy && a.retry === b.retry && sameTurn(a.turn, b.turn));

function BranchView({ branch, first, busy, retryable }: { branch: BranchData; first: boolean; busy: boolean; retryable: string[] }) {
  return (
    <section className="fa-branch">
      {!first && (
        <div className="fa-divider">
          <span>{branch.source === 'chat' ? 'Новый вопрос' : 'Новая цитата'}</span>
        </div>
      )}
      {branch.turns.map((t) => <TurnView key={t.turnId} turn={t} busy={busy} retry={retryable.includes(t.turnId)} />)}
    </section>
  );
}

/**
 * The history. It takes only the worker state and the retry list, so moving the window, scrolling the page or typing
 * a draft never renders it again.
 */
export const Messages = memo(function Messages({ srv, retryable }: { srv: ClientState | null; retryable: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const branches = srv?.dialog.branches ?? [];
  const last = branches[branches.length - 1]?.turns.at(-1);
  const marker = `${branches.length}:${last?.turnId ?? ''}:${last?.status ?? ''}`;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && followLatest.current) el.scrollTop = el.scrollHeight;
  }, [marker]);

  const jumpToLatest = (): void => {
    const el = ref.current;
    if (!el) return;
    followLatest.current = true;
    setShowJump(false);
    el.scrollTop = el.scrollHeight;
    el.focus({ preventScroll: true });
  };

  if (!srv) {
    return (
      <div className="fa-body">
        <p className="fa-muted fa-center">Подключение…</p>
      </div>
    );
  }
  const busy = srv.dialog.busy;
  return (
    <div className="fa-history">
      <div
        className="fa-body"
        ref={ref}
        role="region"
        aria-label="История диалога"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          followLatest.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 32;
          setShowJump(!followLatest.current);
        }}
      >
        {!srv.api.ready && <ApiNotice api={srv.api} />}
        {srv.site.excluded && (
          <div className="fa-notice">Сайт {srv.site.host} в исключениях — FloatAI здесь не обрабатывает выделения. Изменить можно в настройках.</div>
        )}
        {srv.dialog.trimmed && <p className="fa-muted fa-center">Ранние сообщения удалены — лимит истории диалога</p>}
        {branches.length === 0 && srv.api.ready && !srv.site.excluded && (
          <p className="fa-hint">Выделите текст на странице и нажмите «Спросить FloatAI» — или задайте вопрос ниже.</p>
        )}
        {branches.map((b, i) => (
          <BranchView key={b.branchId} branch={b} first={i === 0} busy={busy} retryable={retryable} />
        ))}
      </div>
      {showJump && branches.length > 0 && (
        <button type="button" className="fa-btn fa-btn--sm fa-jump-latest" onClick={jumpToLatest}>
          К последнему сообщению ↓
        </button>
      )}
    </div>
  );
});
