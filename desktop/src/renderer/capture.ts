import './capture.css';
import type { CaptureApi } from '../shared/ipc';

declare global {
  interface Window {
    capture: CaptureApi;
  }
}

const shot = document.getElementById('shot') as HTMLImageElement;
const box = document.getElementById('box') as HTMLDivElement;
const size = document.getElementById('size') as HTMLDivElement;
const hint = document.getElementById('hint') as HTMLDivElement;
let start: { x: number; y: number } | null = null;
let done = false;
let scale = { x: 1, y: 1 };

function finish(rect: { x: number; y: number; width: number; height: number } | null): void {
  if (done) return;
  done = true;
  window.capture.finish(rect ? { ...rect, viewWidth: window.innerWidth, viewHeight: window.innerHeight } : null);
}

function rectFrom(e: MouseEvent): { x: number; y: number; width: number; height: number } {
  const s = start ?? { x: e.clientX, y: e.clientY };
  const x1 = Math.max(0, Math.min(s.x, e.clientX));
  const y1 = Math.max(0, Math.min(s.y, e.clientY));
  const x2 = Math.min(window.innerWidth, Math.max(s.x, e.clientX));
  const y2 = Math.min(window.innerHeight, Math.max(s.y, e.clientY));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

window.capture.onInit((init) => {
  shot.src = init.image;
  scale = { x: init.width / window.innerWidth, y: init.height / window.innerHeight };
  if (init.index !== 0) hint.hidden = true;
});

window.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  start = { x: e.clientX, y: e.clientY };
  hint.hidden = true;
  box.hidden = false;
  size.hidden = false;
});

window.addEventListener('mousemove', (e) => {
  if (!start) return;
  const r = rectFrom(e);
  Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  size.textContent = `${Math.round(r.width * scale.x)} × ${Math.round(r.height * scale.y)}`;
  Object.assign(size.style, { left: `${r.x}px`, top: `${Math.max(0, r.y - 24)}px` });
});

window.addEventListener('mouseup', (e) => {
  if (!start || e.button !== 0) return;
  const r = rectFrom(e);
  start = null;
  if (r.width < 4 || r.height < 4) {
    box.hidden = true;
    size.hidden = true;
    return;
  }
  finish(r);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') finish(null);
});
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  finish(null);
});
