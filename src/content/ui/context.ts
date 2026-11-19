import { createContext, useContext, useEffect, useState, type MouseEvent } from 'react';
import type { Controller } from '../controller';

export const CtlContext = createContext<Controller | null>(null);

export function useCtl(): Controller {
  const c = useContext(CtlContext);
  if (!c) throw new Error('Controller is not provided');
  return c;
}

/** Перерисовка раз в `ms` (0 — выключено): секундомеры и обратный отсчёт. */
export function useTick(ms: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ms) return undefined;
    const id = setInterval(() => setTick((t) => t + 1), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

/** Клики по кнопкам окна не снимают выделение на странице и не забирают фокус. */
export function keepSelection(e: MouseEvent): void {
  const t = e.target as HTMLElement | null;
  if (t?.closest('input, textarea, select, .fa-selectable')) return;
  e.preventDefault();
}

export function fmtSeconds(sec: number): string {
  if (sec <= 0) return '0 с';
  if (sec < 10) return `${sec.toFixed(1).replace('.', ',')} с`;
  return `${Math.round(sec)} с`;
}

export function fmtDelay(ms: number): string {
  const s = ms / 1000;
  return `${Number.isInteger(s) ? s : String(s).replace('.', ',')} с`;
}
