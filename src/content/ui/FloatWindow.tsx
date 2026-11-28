import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { AUTO_DELAYS_MS, OPACITY_MAX, OPACITY_MIN } from '../../shared/constants';
import type { ViewState } from '../controller';
import { AutoBar, ConfirmAuto, autoLabel } from './AutoBar';
import { Composer } from './Composer';
import { Messages } from './Messages';
import { fmtDelay, keepSelection, useCtl } from './context';

function WindowMenu({ s, onClose }: { s: ViewState; onClose: () => void }) {
  const ctl = useCtl();
  const srv = s.server;
  return (
    <div className="fa-popover" role="menu" style={{ maxHeight: s.rect.height - 46 }}>
      <button
        type="button"
        role="menuitem"
        disabled={!s.snapshot || s.snapshot.tooLong || !srv?.api.ready || srv.site.excluded || srv.dialog.busy}
        onClick={(e) => {
          if (!e.nativeEvent.isTrusted) return;
          ctl.highlightChoice();
          onClose();
        }}
      >
        Отметить вариант по выделению
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!srv?.api.ready || srv.site.excluded || srv.dialog.busy}
        onClick={(e) => {
          if (!e.nativeEvent.isTrusted) return;
          ctl.startFieldReply();
          onClose();
        }}
      >
        Ответить в поле
      </button>
      {srv && !srv.auto.enabled && (
        <button
          type="button"
          role="menuitem"
          disabled={!srv.api.ready || srv.site.excluded}
          onClick={() => {
            ctl.cancelFieldSetup();
            ctl.requestEnableAuto();
            onClose();
          }}
        >
          Авто на этом сайте
        </button>
      )}
      <label className="fa-field">
        <span>
          Прозрачность фона: <b>{s.opacity}%</b>
        </span>
        <input
          type="range"
          min={OPACITY_MIN}
          max={OPACITY_MAX}
          step={5}
          value={s.opacity}
          aria-valuetext={`${s.opacity}%`}
          onChange={(e) => ctl.setOpacity(Number(e.target.value))}
        />
      </label>
      <label className="fa-field">
        <span>Задержка автоотправки</span>
        <select value={srv?.auto.delayMs ?? 2000} onChange={(e) => ctl.setDelay(Number(e.target.value))}>
          {AUTO_DELAYS_MS.map((ms) => (
            <option key={ms} value={ms}>
              {fmtDelay(ms)}
            </option>
          ))}
        </select>
      </label>
      <button type="button" role="menuitem" onClick={() => (ctl.clear(), onClose())}>
        Очистить диалог
      </button>
      <button type="button" role="menuitem" disabled={!srv || srv.site.excluded} onClick={() => (ctl.excludeSite(), onClose())}>
        Не работать на {srv?.site.host ?? 'этом сайте'}
      </button>
      <button type="button" role="menuitem" onClick={() => (ctl.openOptions(), onClose())}>
        Настройки
      </button>
    </div>
  );
}

function Header({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const [menu, setMenu] = useState(false);
  const drag = useRef<{ sx: number; sy: number; left: number; top: number } | null>(null);
  const onDown = (e: PointerEvent<HTMLElement>): void => {
    if (e.button !== 0 || s.rect.compact || (e.target as HTMLElement).closest('button, input, select, textarea, .fa-popover')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { sx: e.clientX, sy: e.clientY, left: s.rect.left, top: s.rect.top };
  };
  const onMove = (e: PointerEvent<HTMLElement>): void => {
    const d = drag.current;
    if (d) ctl.setRect({ ...s.rect, left: d.left + e.clientX - d.sx, top: d.top + e.clientY - d.sy });
  };
  const onUp = (): void => {
    if (!drag.current) return;
    drag.current = null;
    ctl.commitRect();
  };
  return (
    <header className="fa-header" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <span className="fa-logo-dot" aria-hidden />
      <span className="fa-title">FloatAI</span>
      <span className="fa-spacer" />
      <button type="button" className="fa-icon" aria-label="Меню" aria-expanded={menu} onClick={() => setMenu(!menu)}>
        ⋯
      </button>
      <button type="button" className="fa-icon" aria-label="Свернуть" title="Свернуть" onClick={() => ctl.minimize()}>
        —
      </button>
      <button
        type="button"
        className="fa-icon"
        aria-label="Скрыть"
        title="Скрыть: FloatAI перестанет реагировать на выделения до нажатия значка"
        onClick={() => ctl.hide()}
      >
        ✕
      </button>
      {menu && <WindowMenu s={s} onClose={() => setMenu(false)} />}
    </header>
  );
}

function ResizeHandle({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const st = useRef<{ sx: number; sy: number; w: number; h: number } | null>(null);
  const end = (): void => {
    if (!st.current) return;
    st.current = null;
    ctl.commitRect();
  };
  return (
    <div
      className="fa-resize"
      aria-hidden
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        st.current = { sx: e.clientX, sy: e.clientY, w: s.rect.width, h: s.rect.height };
      }}
      onPointerMove={(e) => {
        const d = st.current;
        if (d) ctl.resizeRect({ ...s.rect, width: d.w + e.clientX - d.sx, height: d.h + e.clientY - d.sy });
      }}
      onPointerUp={end}
      onPointerCancel={end}
    />
  );
}

function FieldReplyPanel({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const reply = s.fieldReply;
  if (!reply) return null;
  return (
    <div className="fa-confirm" role="region" aria-label="Черновик для поля">
      {reply.stage === 'pick' ? (
        <p role="status">Нажмите на пустое текстовое поле на странице.</p>
      ) : (
        <>
          <p>Этот текст будет отправлен на <b>{s.server?.api.host}</b>. FloatAI скроется и вставит черновик в поле.</p>
          {reply.question && <p>Отправится только текущий вопрос Moodle.</p>}
          {reply.imageCount > 0 && <p>Вместе с текстом уйдут изображения из вопроса: {reply.imageCount}.</p>}
          {reply.groupCount > 0 && <p>FloatAI также выберет по одному варианту в каждой найденной группе. Групп: {reply.groupCount}.</p>}
          {reply.truncated && <p>Показана часть текста по действующему лимиту.</p>}
          <textarea className="fa-input fa-field-preview" aria-label="Текст для отправки" readOnly rows={4} value={reply.text} />
        </>
      )}
      <div className="fa-row">
        {reply.stage === 'review' && (
          <button type="button" className="fa-btn fa-btn--primary" disabled={s.server?.dialog.busy} onClick={(e) => {
            if (e.nativeEvent.isTrusted) ctl.submitFieldReply();
          }}>
            Отправить и скрыть
          </button>
        )}
        <button type="button" className="fa-btn" onClick={() => ctl.cancelFieldSetup()}>Отмена</button>
      </div>
    </div>
  );
}

export function FloatWindow({ s, draft, onDraftChange }: { s: ViewState; draft: string; onDraftChange: (value: string) => void }) {
  const r = s.rect;
  const alpha = s.opacity / 100;
  const style = { left: r.left, top: r.top, width: r.width, height: r.height, '--fa-alpha': alpha } as CSSProperties;
  const cls = `fa-window${r.compact ? ' fa-window--compact' : ''}${alpha < 0.9 ? ' fa-window--glass' : ''}`;
  return (
    <section className={cls} style={style} role="dialog" aria-label="FloatAI" onMouseDown={keepSelection}>
      <Header s={s} />
      <AutoBar s={s} />
      {s.fieldReply ? <FieldReplyPanel s={s} /> : (
        <>
          {s.confirmAuto && <ConfirmAuto s={s} />}
          <Messages srv={s.server} retryable={s.retryable} />
          <Composer s={s} draft={draft} onDraftChange={onDraftChange} />
        </>
      )}
      {!r.compact && <ResizeHandle s={s} />}
    </section>
  );
}

export function MiniBar({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const srv = s.server;
  const status = srv?.dialog.busy ? 'Отвечает…' : s.unread ? 'Новый ответ' : srv?.auto.enabled ? autoLabel(s) : 'Свёрнуто';
  const width = Math.min(s.rect.width, srv?.auto.enabled ? 320 : 156);
  const style = { left: s.rect.left + s.rect.width - width, top: s.rect.top, width, '--fa-alpha': s.opacity / 100 } as CSSProperties;
  return (
    <section className="fa-mini" style={style} role="dialog" aria-label="FloatAI, свёрнуто" onMouseDown={keepSelection}>
      <span className={`fa-logo-dot${s.unread ? ' is-unread' : ''}`} aria-hidden />
      <span className="fa-mini__status">{status}</span>
      {srv?.auto.enabled && <AutoBar s={s} compact />}
      <button type="button" className="fa-icon" aria-label="Развернуть" title="Развернуть" onClick={() => ctl.expand()}>
        ▢
      </button>
      <button type="button" className="fa-icon" aria-label="Скрыть" title="Скрыть" onClick={() => ctl.hide()}>
        ✕
      </button>
    </section>
  );
}
