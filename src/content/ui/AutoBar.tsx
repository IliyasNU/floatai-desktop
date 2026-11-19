import { AUTO_DELAYS_MS } from '../../shared/constants';
import type { ViewState } from '../controller';
import { fmtDelay, fmtSeconds, useCtl, useTick } from './context';

export function autoLabel(s: ViewState): string {
  const a = s.server?.auto;
  if (!a?.enabled) return 'Авто выкл.';
  if (a.paused || !s.visible) return `Пауза${a.pauseReason ? `: ${a.pauseReason}` : ''}`;
  if (s.auto.queued) return 'В очереди — после текущего ответа';
  if (s.auto.readyAt !== null) return `Отправка через ${fmtSeconds((s.auto.readyAt - performance.now()) / 1000)}`;
  if (s.auto.notice) return `Авто: ${s.auto.notice}`;
  return `Авто · ждёт выделения (${fmtDelay(a.delayMs)})`;
}

/** Индикатор, пауза и задержка — всегда на виду, пока автоотправка включена. */
export function AutoBar({ s, compact = false }: { s: ViewState; compact?: boolean }) {
  const ctl = useCtl();
  const a = s.server?.auto;
  const counting = s.auto.readyAt !== null && !s.auto.queued;
  useTick(counting ? 100 : 0);
  if (!a?.enabled) return null;
  const paused = a.paused || !s.visible;
  return (
    <div className={`fa-autobar ${paused ? 'is-paused' : 'is-on'}${compact ? ' fa-autobar--compact' : ''}`}>
      <span className={`fa-dot${counting ? ' is-counting' : ''}`} aria-hidden />
      <span className="fa-autobar__label">{autoLabel(s)}</span>
      {!compact && (
        <select
          className="fa-select-sm"
          aria-label="Задержка автоотправки"
          value={a.delayMs}
          onChange={(e) => ctl.setDelay(Number(e.target.value))}
        >
          {AUTO_DELAYS_MS.map((ms) => (
            <option key={ms} value={ms}>
              {fmtDelay(ms)}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        className="fa-icon"
        title={paused ? 'Продолжить автоотправку' : 'Пауза'}
        aria-label={paused ? 'Продолжить автоотправку' : 'Пауза'}
        onClick={() => (paused ? ctl.resumeAuto() : ctl.pauseAuto())}
      >
        {paused ? '▶' : '❚❚'}
      </button>
      {!compact && (
        <button type="button" className="fa-btn fa-btn--sm" onClick={() => ctl.disableAuto()} title="Выключить автоотправку на этой странице">
          Выкл.
        </button>
      )}
    </div>
  );
}

export function ConfirmAuto({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const srv = s.server;
  if (!srv) return null;
  return (
    <div className="fa-confirm" role="alertdialog" aria-label="Включить автоотправку">
      <p>
        Каждое новое выделение на <b>{srv.site.host}</b> через {fmtDelay(srv.auto.delayMs)} после окончания жеста будет
        отправлено на <b>{srv.api.host}</b> — без нажатия кнопки. Действует до ухода с этой страницы; пауза и выключение
        всегда доступны в окне.
      </p>
      <div className="fa-row">
        <button type="button" className="fa-btn fa-btn--primary" onClick={() => ctl.confirmEnableAuto()}>
          Включить
        </button>
        <button type="button" className="fa-btn" onClick={() => ctl.cancelEnableAuto()}>
          Отмена
        </button>
      </div>
    </div>
  );
}
