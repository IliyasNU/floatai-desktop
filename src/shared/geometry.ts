import type { StoredGeometry } from './types';
import { DEFAULT_OPACITY, OPACITY_MAX, OPACITY_MIN } from './constants';

export const WIN = { minW: 300, minH: 220, defW: 400, defH: 520, margin: 8, edge: 16 } as const;

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ResolvedRect extends Rect {
  /** Viewport меньше минимального окна: окно занимает весь экран с отступами. */
  compact: boolean;
}

function compactRect(vw: number, vh: number): ResolvedRect {
  const m = WIN.margin;
  return { left: m, top: m, width: Math.max(0, vw - 2 * m), height: Math.max(0, vh - 2 * m), compact: true };
}

function isTiny(vw: number, vh: number): boolean {
  return vw - 2 * WIN.margin < WIN.minW || vh - 2 * WIN.margin < WIN.minH;
}

/** Окно целиком в viewport: заголовок и кнопки всегда доступны. */
export function clampRect(r: Rect, vw: number, vh: number): ResolvedRect {
  if (isTiny(vw, vh)) return compactRect(vw, vh);
  const m = WIN.margin;
  const width = Math.min(Math.max(r.width, WIN.minW), vw - 2 * m);
  const height = Math.min(Math.max(r.height, WIN.minH), vh - 2 * m);
  const left = Math.min(Math.max(r.left, m), vw - m - width);
  const top = Math.min(Math.max(r.top, m), vh - m - height);
  return { left, top, width, height, compact: false };
}

/** Изменение размера за угол: левый верхний угол стоит на месте. */
export function clampResize(r: Rect, vw: number, vh: number): ResolvedRect {
  if (isTiny(vw, vh)) return compactRect(vw, vh);
  const m = WIN.margin;
  const width = Math.min(Math.max(r.width, WIN.minW), vw - m - r.left);
  const height = Math.min(Math.max(r.height, WIN.minH), vh - m - r.top);
  return clampRect({ left: r.left, top: r.top, width, height }, vw, vh);
}

export function defaultRect(vw: number): Rect {
  return { left: vw - WIN.defW - WIN.edge, top: WIN.edge, width: WIN.defW, height: WIN.defH };
}

export function resolveGeometry(g: StoredGeometry | null, vw: number, vh: number): ResolvedRect {
  if (!g) return clampRect(defaultRect(vw), vw, vh);
  const left = g.ax === 'l' ? g.dx : vw - g.dx - g.width;
  const top = g.ay === 't' ? g.dy : vh - g.dy - g.height;
  return clampRect({ left, top, width: g.width, height: g.height }, vw, vh);
}

/** Сохраняем позицию относительно ближайших краёв: окно у правого края остаётся у правого края. */
export function toStored(r: Rect, vw: number, vh: number): StoredGeometry {
  const ax: 'l' | 'r' = r.left + r.width / 2 <= vw / 2 ? 'l' : 'r';
  const ay: 't' | 'b' = r.top + r.height / 2 <= vh / 2 ? 't' : 'b';
  return {
    ax,
    ay,
    dx: Math.round(ax === 'l' ? r.left : vw - r.left - r.width),
    dy: Math.round(ay === 't' ? r.top : vh - r.top - r.height),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

export function clampOpacity(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : DEFAULT_OPACITY;
  return Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, n));
}

export function sanitizeGeometry(v: unknown): StoredGeometry | null {
  if (!v || typeof v !== 'object') return null;
  const g = v as Record<string, unknown>;
  const nums = ['dx', 'dy', 'width', 'height'].every((k) => typeof g[k] === 'number' && Number.isFinite(g[k] as number));
  if (!nums || (g.ax !== 'l' && g.ax !== 'r') || (g.ay !== 't' && g.ay !== 'b')) return null;
  return {
    ax: g.ax,
    ay: g.ay,
    dx: g.dx as number,
    dy: g.dy as number,
    width: g.width as number,
    height: g.height as number,
  };
}
