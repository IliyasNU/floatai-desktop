import { useEffect, useState } from 'react';
import { TEMPLATE_IDS } from '../../shared/types';
import { templateLabel } from '../../shared/templates';
import { formatNumber } from '../../shared/hash';
import type { ViewState } from '../controller';
import { keepSelection, useCtl } from './context';

/** Кнопка «Спросить FloatAI» у конца выделения. Клик отправляет показанный снимок, а не текущее выделение. */
export function SelectionButton({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const [menu, setMenu] = useState(false);
  const snapId = s.snapshot?.snapId;
  useEffect(() => setMenu(false), [snapId]);

  const srv = s.server;
  const snap = s.snapshot;
  if (!snap || !s.button || !srv || !srv.api.ready || srv.site.excluded) return null;
  const style = { left: s.button.x, top: s.button.y };

  if (snap.tooLong) {
    return (
      <div className="fa-selbtn fa-selbtn--warn" style={style} onMouseDown={keepSelection} role="status">
        {formatNumber(snap.length)} / {formatNumber(srv.prefs.maxSelectionChars)} символов — уменьшите выделение
      </div>
    );
  }

  const busy = srv.dialog.busy;
  return (
    <div className="fa-selbtn" style={style} onMouseDown={keepSelection}>
      <button
        type="button"
        className="fa-selbtn__main"
        disabled={busy}
        title={busy ? 'Идёт запрос — дождитесь ответа' :
          `${templateLabel(srv.prefs.template, srv.prefs.translateLang)} · ${formatNumber(snap.length)} симв.` +
          (snap.images.length ? ` · ${snap.images.length} изобр.` : '')}
        onClick={(e) => {
          if (e.nativeEvent.isTrusted) ctl.ask();
        }}
      >
        <span className="fa-logo-dot" aria-hidden />
        {busy ? 'Идёт запрос…' : 'Спросить FloatAI'}
      </button>
      <button
        type="button"
        className="fa-selbtn__more"
        disabled={busy}
        aria-label="Выбрать действие"
        aria-expanded={menu}
        onClick={() => setMenu(!menu)}
      >
        ▾
      </button>
      {menu && (
        <div className="fa-menu" role="menu">
          {TEMPLATE_IDS.map((t) => (
            <button
              key={t}
              type="button"
              role="menuitem"
              className={t === srv.prefs.template ? 'is-active' : undefined}
              onClick={(e) => {
                if (!e.nativeEvent.isTrusted) return;
                setMenu(false);
                ctl.ask(t);
              }}
            >
              {templateLabel(t, srv.prefs.translateLang)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
