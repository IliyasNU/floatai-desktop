import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import type { AppState, Attachment, ErrorInfo, InsertConfirm, MainEvent, Turn } from '../shared/ipc';
import { api, newId } from './api';
import { Markdown } from './Markdown';
import { IconCamera, IconClose, IconSend, IconStop } from './icons';

const MAX_PENDING_IMAGES = 4;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

interface ViewTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: Attachment[];
  status: 'streaming' | 'done' | 'error' | 'stopped';
  requestId?: string;
  error?: ErrorInfo;
  truncated?: boolean;
  refusal?: boolean;
}

export interface ChatHandle {
  attach(a: Attachment): void;
  onStream(e: Extract<MainEvent, { type: 'delta' | 'done' }>): void;
  reset(): void;
}

interface Props {
  state: AppState;
  onState(s: AppState): void;
  onNotice(message: string, tone?: 'info' | 'error'): void;
  onOpenSettings(): void;
}

function toApiTurns(turns: ViewTurn[]): Turn[] {
  return turns.map((t) => ({ id: t.id, role: t.role, text: t.text, attachments: t.attachments, failed: t.role === 'assistant' && t.status !== 'done' }));
}

function AttachmentView({ a, onRemove }: { a: Attachment; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`attachment ${a.kind}`} data-testid={`attachment-${a.kind}`}>
      <div className="attachment-head">
        <span className="attachment-source">{a.kind === 'image' ? `${a.source}${a.width ? ` · ${a.width}×${a.height}` : ''}` : `Текст · ${a.source} · ${a.data.length} симв.`}</span>
        {a.kind === 'text' && (
          <button className="link" onClick={() => setOpen(!open)}>
            {open ? 'Свернуть' : 'Показать'}
          </button>
        )}
        {onRemove && (
          <button className="icon small" title="Убрать" onClick={onRemove} data-testid="remove-attachment">
            <IconClose />
          </button>
        )}
      </div>
      {a.kind === 'image' ? (
        <img src={a.data} alt="Снимок, который будет отправлен" className="attachment-image" />
      ) : (
        <pre className={`attachment-text ${open ? 'open' : ''}`}>{a.data}</pre>
      )}
    </div>
  );
}

function AnswerActions({ turn, state, onNotice, onState }: { turn: ViewTurn; state: AppState; onNotice: Props['onNotice']; onState: Props['onState'] }) {
  const [confirm, setConfirm] = useState<{ message: string; flags: InsertConfirm } | null>(null);
  const [busy, setBusy] = useState(false);
  const target = state.target;
  const canInsert = target?.status === 'editable';

  const insert = async (flags: InsertConfirm): Promise<void> => {
    setBusy(true);
    try {
      const r = await api.insertAnswer(turn.text, flags);
      if (r.outcome === 'inserted') {
        setConfirm(null);
        onNotice(r.message);
      } else if (r.confirm) {
        setConfirm({ message: r.message, flags: { ...flags, [r.confirm]: true } });
      } else {
        setConfirm(null);
        onNotice(r.message, 'error');
      }
      onState(await api.getState());
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="answer-actions">
      <button
        className="chip"
        data-testid="copy-answer"
        onClick={() => {
          void api.copyText(turn.text).then(() => onNotice('Ответ скопирован'));
        }}
      >
        Копировать
      </button>
      <button
        className="chip"
        data-testid="insert-answer"
        disabled={!canInsert || busy}
        title={canInsert ? `Вставить в ${target?.label}` : target?.reason ?? 'Поле не выбрано: встаньте в поле и нажмите горячую клавишу FloatAI'}
        onClick={() => void insert({})}
      >
        {busy ? 'Вставка…' : 'Вставить в поле'}
      </button>
      {confirm && (
        <div className="confirm" data-testid="insert-confirm">
          <span>{confirm.message}</span>
          <button className="chip warn" onClick={() => void insert(confirm.flags)} disabled={busy}>
            Вставить всё равно
          </button>
          <button className="chip" onClick={() => setConfirm(null)}>
            Отмена
          </button>
        </div>
      )}
    </div>
  );
}

export const Chat = forwardRef<ChatHandle, Props>(function Chat({ state, onState, onNotice, onOpenSettings }, ref) {
  const [turns, setTurns] = useState<ViewTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState<Attachment[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  const streaming = turns.some((t) => t.status === 'streaming');

  const attach = useCallback(
    (a: Attachment) => {
      setPending((p) => {
        const images = p.filter((x) => x.kind === 'image').length;
        if (a.kind === 'image' && images >= MAX_PENDING_IMAGES) {
          onNotice(`Не больше ${MAX_PENDING_IMAGES} изображений в одном вопросе`, 'error');
          return p;
        }
        return [...p, a];
      });
      setTimeout(() => input.current?.focus(), 0);
    },
    [onNotice],
  );

  const onStream = useCallback((e: Extract<MainEvent, { type: 'delta' | 'done' }>) => {
    setTurns((ts) =>
      ts.map((t) => {
        if (t.requestId !== e.requestId || t.status !== 'streaming') return t;
        if (e.type === 'delta') return { ...t, text: e.text };
        const r = e.result;
        if (r.ok) return { ...t, text: r.content, status: 'done', truncated: r.truncated, refusal: r.refusal };
        return { ...t, text: r.partial, status: r.error.category === 'aborted' ? 'stopped' : 'error', error: r.error };
      }),
    );
  }, []);

  const reset = useCallback(() => {
    for (const t of turnsRef.current) if (t.status === 'streaming' && t.requestId) void api.cancel(t.requestId);
    setTurns([]);
    setPending([]);
    setDraft('');
    input.current?.focus();
  }, []);

  useImperativeHandle(ref, () => ({ attach, onStream, reset }), [attach, onStream, reset]);

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const request = async (history: ViewTurn[], user: ViewTurn): Promise<void> => {
    const requestId = newId();
    const answer: ViewTurn = { id: newId(), role: 'assistant', text: '', status: 'streaming', requestId };
    setTurns([...history, user, answer]);
    const r = await api.send(requestId, toApiTurns([...history, user]));
    if (!r.ok) {
      setTurns((ts) => ts.map((t) => (t.id === answer.id ? { ...t, status: 'error', error: { category: 'not_configured', message: r.error, retryable: false, openSettings: true } } : t)));
    }
  };

  const send = (): void => {
    if (streaming) return;
    const text = draft.trim();
    if (!text && pending.length === 0) return;
    const user: ViewTurn = { id: newId(), role: 'user', text, attachments: pending.length ? pending : undefined, status: 'done' };
    setDraft('');
    setPending([]);
    void request(turns, user);
  };

  const retry = (answerId: string): void => {
    const i = turns.findIndex((t) => t.id === answerId);
    const user = turns[i - 1];
    if (i < 1 || !user || user.role !== 'user') return;
    void request(turns.slice(0, i - 1), user);
  };

  const stop = (): void => {
    for (const t of turns) if (t.status === 'streaming' && t.requestId) void api.cancel(t.requestId);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
    if (e.key === 'Escape' && streaming) stop();
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    e.preventDefault();
    for (const f of files) {
      if (f.size > IMAGE_MAX_BYTES) {
        onNotice('Изображение больше 10 МБ', 'error');
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        const img = new Image();
        img.onload = () => attach({ kind: 'image', data: url, source: 'Буфер обмена', width: img.naturalWidth, height: img.naturalHeight });
        img.src = url;
      };
      reader.readAsDataURL(f);
    }
  };

  const target = state.target;

  return (
    <div className="chat">
      {!state.ready.ok && (
        <div className="banner" data-testid="not-ready">
          <span>{state.ready.reason}</span>
          <button className="chip" onClick={onOpenSettings}>
            Настройки
          </button>
        </div>
      )}
      <div className="messages" ref={list} data-testid="messages">
        {turns.length === 0 && (
          <div className="empty">
            <p>Спросите что-нибудь или пришлите фрагмент:</p>
            <ul>
              <li>
                <kbd>{state.hotkeys.selection.accelerator || '—'}</kbd> — выделенный текст из любого окна
              </li>
              <li>
                <kbd>{state.hotkeys.area.accelerator || '—'}</kbd> — снимок области экрана
              </li>
              <li>
                <kbd>{state.hotkeys.toggle.accelerator || '—'}</kbd> — открыть FloatAI, запомнив поле для вставки ответа
              </li>
            </ul>
          </div>
        )}
        {turns.map((t) => (
          <div key={t.id} className={`turn ${t.role} ${t.status}`} data-testid={`turn-${t.role}`}>
            {t.attachments?.map((a, i) => <AttachmentView key={i} a={a} />)}
            {t.role === 'user' ? (
              t.text && <div className="bubble">{t.text}</div>
            ) : (
              <div className="bubble answer" data-testid="answer">
                {t.text ? <Markdown text={t.text} /> : t.status === 'streaming' ? <span className="typing">Думаю…</span> : null}
                {t.status === 'streaming' && t.text && <span className="cursor" />}
              </div>
            )}
            {t.role === 'assistant' && t.status === 'done' && (
              <>
                {t.truncated && <div className="meta warn">Ответ обрезан по лимиту длины</div>}
                {t.refusal && <div className="meta warn">Модель отказалась отвечать или ответ остановлен фильтром</div>}
                <AnswerActions turn={t} state={state} onNotice={onNotice} onState={onState} />
              </>
            )}
            {t.role === 'assistant' && t.status === 'stopped' && (
              <div className="meta" data-testid="stopped">
                Остановлено.{' '}
                <button className="link" onClick={() => retry(t.id)}>
                  Повторить
                </button>
              </div>
            )}
            {t.role === 'assistant' && t.status === 'error' && t.error && (
              <div className="error" data-testid="error">
                <span>{t.error.message}</span>
                <span className="error-actions">
                  {t.error.retryable && (
                    <button className="chip" onClick={() => retry(t.id)} data-testid="retry">
                      Повторить
                    </button>
                  )}
                  {t.error.openSettings && (
                    <button className="chip" onClick={onOpenSettings}>
                      Настройки
                    </button>
                  )}
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="composer">
        <div className="target" data-testid="target" title={target?.reason ?? ''}>
          <span className={`dot ${target?.status === 'editable' ? 'ok' : ''}`} />
          <span className="target-label">
            {target ? (target.status === 'editable' ? `Поле: ${target.label}` : `${target.label} — ${target.reason ?? ''}`) : 'Поле для вставки не выбрано'}
          </span>
          {target && (
            <button className="icon small" title="Забыть поле" onClick={() => void api.clearTarget().then(onState)}>
              <IconClose />
            </button>
          )}
        </div>
        {pending.length > 0 && (
          <div className="pending" data-testid="pending">
            <div className="pending-note">Будет отправлено вместе с вопросом:</div>
            {pending.map((a, i) => (
              <AttachmentView key={i} a={a} onRemove={() => setPending((p) => p.filter((_, j) => j !== i))} />
            ))}
          </div>
        )}
        <div className="input-row">
          <button className="icon" title="Снимок области экрана" onClick={() => void api.captureArea()} data-testid="capture">
            <IconCamera />
          </button>
          <textarea
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            onPaste={onPaste}
            placeholder={pending.length ? 'Вопрос к фрагменту (можно оставить пустым)' : 'Вопрос… Enter — отправить, Shift+Enter — новая строка'}
            rows={2}
            maxLength={8000}
            data-testid="input"
            autoFocus
          />
          {streaming ? (
            <button className="send stop" title="Остановить (Esc)" onClick={stop} data-testid="stop">
              <IconStop />
            </button>
          ) : (
            <button className="send" title="Отправить (Enter)" onClick={send} disabled={!draft.trim() && pending.length === 0} data-testid="send">
              <IconSend />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});
