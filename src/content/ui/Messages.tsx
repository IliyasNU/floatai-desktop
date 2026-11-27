import { useLayoutEffect, useRef, useState } from 'react';
import type { ApiView, Branch, Turn } from '../../shared/types';
import { templateLabel } from '../../shared/templates';
import { formatNumber } from '../../shared/hash';
import { describeQuestionChoice, parseChoiceAnswer, parseMultipleChoice } from '../../shared/choiceHint';
import type { ViewState } from '../controller';
import { parseMixedReply } from '../fieldReply';
import { useCtl, useTick } from './context';
import { Markdown } from './Markdown';

const API_TEXT: Record<NonNullable<ApiView['reason']>, string> = {
  no_config: 'API не настроен. Укажите адрес провайдера, модель и ключ.',
  no_model: 'Не указана модель.',
  no_key: 'Введите ключ API — он хранится только до закрытия браузера.',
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
        <span className="fa-chip">{q.choiceHint ? 'Подсказка' : q.fieldAnswer ? 'Ответ для поля' : q.fieldReply ? 'Черновик для поля' : templateLabel(q.template, q.translateLang)}</span>
        <span className={`fa-badge fa-badge--${turn.kind}`}>{turn.kind === 'auto' ? 'авто' : 'вручную'}</span>
        <span className="fa-muted">{formatNumber(q.length)} симв.</span>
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

function AnswerView({ turn, busy }: { turn: Turn; busy: boolean }) {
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
  if (turn.status === 'done') {
    const mixed = turn.quote?.fieldReply === 'mixed' ? parseMixedReply(turn.answer ?? '') : null;
    const multiple = turn.quote?.choiceHint === 'multiple' ? parseMultipleChoice(turn.answer ?? '') : null;
    const answer = turn.quote?.choiceHint === 'multiple'
      ? multiple?.map((number) => describeQuestionChoice(turn.quote!.text, JSON.stringify({ answer: number }))).filter(Boolean).join('\n\n') || 'Модель не указала варианты.'
      : turn.quote?.choiceHint === 'question'
      ? describeQuestionChoice(turn.quote.text, turn.answer ?? '') ?? 'Модель не указала вариант.'
      : turn.quote?.choiceHint
      ? parseChoiceAnswer(turn.answer ?? '') ?? 'Модель не указала вариант.'
      : mixed?.text ?? turn.answer ?? '';
    return (
      <div className="fa-answer">
        <div className="fa-md fa-selectable">
          <Markdown text={answer} />
        </div>
        {mixed && mixed.choices.length > 0 && <p className="fa-muted">Варианты по группам: {mixed.choices.join(', ')}</p>}
        <div className="fa-answer__foot">
          {turn.truncated && <span className="fa-muted">Ответ обрезан провайдером (лимит длины)</span>}
          {turn.refusal && <span className="fa-muted">Отказ модели</span>}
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
        {err?.retryable !== false && <RetryButton turn={turn} busy={busy} />}
        {err?.openOptions && (
          <button type="button" className="fa-btn fa-btn--sm" onClick={() => ctl.openOptions()}>
            Открыть настройки
          </button>
        )}
      </div>
    </div>
  );
}

function BranchView({ branch, first, busy }: { branch: Branch; first: boolean; busy: boolean }) {
  return (
    <section className="fa-branch">
      {!first && (
        <div className="fa-divider">
          <span>{branch.source === 'chat' ? 'Новый вопрос' : 'Новая цитата'}</span>
        </div>
      )}
      {branch.turns.map((t) => (
        <article key={t.turnId} className="fa-turn">
          {t.quote ? <QuoteCard turn={t} /> : <div className="fa-question fa-selectable">{t.question}</div>}
          <AnswerView turn={t} busy={busy} />
        </article>
      ))}
    </section>
  );
}

export function Messages({ s }: { s: ViewState }) {
  const ref = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const srv = s.server;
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
          <BranchView key={b.branchId} branch={b} first={i === 0} busy={busy} />
        ))}
      </div>
      {showJump && branches.length > 0 && (
        <button type="button" className="fa-btn fa-btn--sm fa-jump-latest" onClick={jumpToLatest}>
          К последнему сообщению ↓
        </button>
      )}
    </div>
  );
}
