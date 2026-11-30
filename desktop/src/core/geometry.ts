/** Screen capture geometry. Display bounds are in DIP (Electron's units, may be negative); images are in pixels. */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: number;
  /** DIP, relative to the primary display's top-left corner; may be negative on a left or upper monitor. */
  bounds: Rect;
  scaleFactor: number;
}

export const MIN_SELECTION_DIP = 4;
export const MAX_IMAGE_SIDE = 2048;

/** Normalizes a drag from (x1,y1) to (x2,y2) inside a display of the given DIP size. */
export function dragRect(x1: number, y1: number, x2: number, y2: number, size: Size): Rect {
  const clampX = (v: number): number => Math.min(Math.max(v, 0), size.width);
  const clampY = (v: number): number => Math.min(Math.max(v, 0), size.height);
  const ax = clampX(Math.min(x1, x2));
  const ay = clampY(Math.min(y1, y2));
  const bx = clampX(Math.max(x1, x2));
  const by = clampY(Math.max(y1, y2));
  return { x: ax, y: ay, width: bx - ax, height: by - ay };
}

/**
 * Maps a selection in display-local DIP to pixels of that display's captured image. The image may have any size
 * (the capturer scales it), so the factor is taken from the real image size, not from the scale factor alone.
 */
export function selectionToImage(sel: Rect, display: Size, image: Size): Rect {
  const fx = image.width / display.width;
  const fy = image.height / display.height;
  const x = Math.max(0, Math.floor(sel.x * fx));
  const y = Math.max(0, Math.floor(sel.y * fy));
  const right = Math.min(image.width, Math.ceil((sel.x + sel.width) * fx));
  const bottom = Math.min(image.height, Math.ceil((sel.y + sel.height) * fy));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/**
 * Maps a rectangle in physical screen pixels (UI Automation's units) to pixels of a display picture taken at that
 * display's native size. No DIP round trip: rounding through DIP at 125% moved or grew the crop by a pixel depending
 * on the scroll position, so an unchanged picture produced different bytes. Returns null when the picture is not at
 * native size or the rectangle is not fully on this display.
 */
export function physicalCrop(rect: Rect, displayPhysical: Rect, image: Size): Rect | null {
  const r = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  if (Math.abs(image.width - displayPhysical.width) > 1 || Math.abs(image.height - displayPhysical.height) > 1) return null;
  const x = r.x - Math.round(displayPhysical.x), y = r.y - Math.round(displayPhysical.y);
  if (r.width < 2 || r.height < 2 || x < 0 || y < 0 || x + r.width > image.width || y + r.height > image.height) return null;
  return { x, y, width: r.width, height: r.height };
}

/** The pixel size of a display: what the capture should deliver to keep full detail. */
export function nativeSize(d: DisplayInfo): Size {
  return { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) };
}

/** One thumbnail size request for all displays: the largest native width and height. */
export function captureBox(displays: DisplayInfo[]): Size {
  return displays.reduce(
    (box, d) => {
      const n = nativeSize(d);
      return { width: Math.max(box.width, n.width), height: Math.max(box.height, n.height) };
    },
    { width: 1, height: 1 },
  );
}

/** Size after shrinking to fit MAX_IMAGE_SIDE, keeping the aspect ratio. Never enlarges. */
export function fitWithin(size: Size, max = MAX_IMAGE_SIDE): Size {
  const k = Math.min(1, max / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * k)), height: Math.max(1, Math.round(size.height * k)) };
}

/** The display that contains a point in global DIP, or the nearest one. */
export function displayAt(displays: DisplayInfo[], x: number, y: number): DisplayInfo | undefined {
  const inside = displays.find((d) => x >= d.bounds.x && y >= d.bounds.y && x < d.bounds.x + d.bounds.width && y < d.bounds.y + d.bounds.height);
  if (inside) return inside;
  let best: DisplayInfo | undefined;
  let bestDist = Infinity;
  for (const d of displays) {
    const cx = Math.min(Math.max(x, d.bounds.x), d.bounds.x + d.bounds.width);
    const cy = Math.min(Math.max(y, d.bounds.y), d.bounds.y + d.bounds.height);
    const dist = (cx - x) ** 2 + (cy - y) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/** Places a window of `size` near a point, fully inside the work area. */
export function placeNear(point: { x: number; y: number }, size: Size, work: Rect, margin = 16): { x: number; y: number } {
  let x = point.x + margin;
  let y = point.y + margin;
  if (x + size.width > work.x + work.width) x = point.x - size.width - margin;
  if (y + size.height > work.y + work.height) y = work.y + work.height - size.height - margin;
  x = Math.min(Math.max(x, work.x), work.x + work.width - size.width);
  y = Math.min(Math.max(y, work.y), work.y + work.height - size.height);
  return { x: Math.round(x), y: Math.round(y) };
}
