import { BrowserWindow, desktopCapturer, ipcMain, nativeImage, screen, type IpcMainEvent, type NativeImage } from 'electron';
import { join } from 'node:path';
import { CHANNELS, type CaptureInit } from '../shared/ipc';
import { fitWithin, MIN_SELECTION_DIP, nativeSize, physicalCrop, selectionToImage, type DisplayInfo, type Rect } from '../core/geometry';
import type { Attachment } from '../core/types';
import { log } from './log';

const OVERLAY_TIMEOUT_MS = 120_000;
const PNG_LIMIT_BYTES = 1_500_000;

export interface CaptureDeps {
  preloadDir: string;
  rendererUrl: (page: 'index' | 'capture') => string;
  /** Hides every FloatAI window before the shot; returns a function that shows them again. */
  hideOwnWindows: () => Promise<() => void>;
}

interface Shot {
  display: DisplayInfo;
  image: NativeImage;
}

const info = (d: Electron.Display): DisplayInfo => ({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor });

/**
 * Takes one picture of every display at its native pixel size. Displays with the same pixel size share one call,
 * because the capturer scales all thumbnails to the size it is asked for.
 */
async function shootAll(): Promise<Shot[]> {
  const displays = screen.getAllDisplays().map(info);
  const groups = new Map<string, DisplayInfo[]>();
  for (const d of displays) {
    const n = nativeSize(d);
    const key = `${n.width}x${n.height}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  const shots: Shot[] = [];
  for (const group of groups.values()) {
    const size = nativeSize(group[0]!);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size, fetchWindowIcons: false });
    for (const d of group) {
      const src = sources.find((s) => s.display_id === String(d.id)) ?? (displays.length === 1 ? sources[0] : undefined);
      if (src && !src.thumbnail.isEmpty()) shots.push({ display: d, image: src.thumbnail });
    }
  }
  return shots;
}

function encode(img: NativeImage): { url: string; width: number; height: number } {
  const size = img.getSize();
  const png = img.toPNG();
  if (png.byteLength <= PNG_LIMIT_BYTES) return { url: `data:image/png;base64,${png.toString('base64')}`, ...size };
  const jpg = img.toJPEG(90);
  return { url: `data:image/jpeg;base64,${jpg.toString('base64')}`, ...size };
}

/** Crops the chosen rectangle from a display's shot and shrinks it for the model if it is very large. */
export function cropShot(image: NativeImage, display: DisplayInfo, sel: Rect): NativeImage | null {
  const px = selectionToImage(sel, display.bounds, image.getSize());
  if (px.width < 2 || px.height < 2) return null;
  let cropped = image.crop(px);
  const target = fitWithin(cropped.getSize());
  if (target.width !== px.width) cropped = cropped.resize({ width: target.width, height: target.height, quality: 'best' });
  return cropped;
}

let active = false;

/**
 * Lets the user drag a rectangle on a frozen picture of the screen. One overlay per display, placed at that display's
 * own bounds, so negative coordinates and mixed scale factors need no special cases. FloatAI's windows are hidden
 * before the picture is taken, so they are never part of it.
 */
export async function captureArea(deps: CaptureDeps): Promise<Attachment | null> {
  if (active) return null;
  active = true;
  const restore = await deps.hideOwnWindows();
  const overlays: BrowserWindow[] = [];
  try {
    const shots = await shootAll();
    if (shots.length === 0) throw new Error('No screen pictures');
    const result = await new Promise<{ shot: Shot; rect: Rect } | null>((resolve) => {
      let settled = false;
      const settle = (v: { shot: Shot; rect: Rect } | null): void => {
        if (settled) return;
        settled = true;
        ipcMain.removeListener(CHANNELS.captureFinish, onFinish);
        clearTimeout(timer);
        resolve(v);
      };
      const onFinish = (e: IpcMainEvent, raw: unknown): void => {
        const index = overlays.findIndex((w) => !w.isDestroyed() && w.webContents === e.sender);
        if (index < 0) return;
        const shot = shots[index]!;
        if (!raw || typeof raw !== 'object') return settle(null);
        const r = raw as Record<string, unknown>;
        const nums = ['x', 'y', 'width', 'height', 'viewWidth', 'viewHeight'].map((k) => r[k]);
        if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return settle(null);
        const [x, y, w, h, vw, vh] = nums as number[];
        if (vw! <= 0 || vh! <= 0) return settle(null);
        // The overlay reports CSS pixels; scale to the display's DIP size in case the page zoom differs.
        const kx = shot.display.bounds.width / vw!;
        const ky = shot.display.bounds.height / vh!;
        const rect = { x: x! * kx, y: y! * ky, width: w! * kx, height: h! * ky };
        if (rect.width < MIN_SELECTION_DIP || rect.height < MIN_SELECTION_DIP) return settle(null);
        settle({ shot, rect });
      };
      const timer = setTimeout(() => settle(null), OVERLAY_TIMEOUT_MS);
      ipcMain.on(CHANNELS.captureFinish, onFinish);

      shots.forEach((shot, index) => {
        const b = shot.display.bounds;
        const win = new BrowserWindow({
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          show: false,
          frame: false,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          enableLargerThanScreen: true,
          hasShadow: false,
          backgroundColor: '#000000',
          webPreferences: {
            preload: join(deps.preloadDir, 'capture.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            spellcheck: false,
            devTools: false,
          },
        });
        overlays.push(win);
        win.setAlwaysOnTop(true, 'screen-saver');
        // Setting the bounds again after creation makes Windows apply this display's scale factor.
        win.setBounds(b);
        win.on('closed', () => settle(null));
        win.webContents.on('will-navigate', (e) => e.preventDefault());
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        void win.loadURL(deps.rendererUrl('capture')).then(() => {
          const preview = shot.image.toJPEG(85);
          const init: CaptureInit = { image: `data:image/jpeg;base64,${preview.toString('base64')}`, width: b.width, height: b.height, index };
          win.webContents.send(CHANNELS.captureInit, init);
          win.setBounds(b);
          win.show();
          if (index === 0 || screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id === shot.display.id) win.focus();
        });
      });
    });
    if (!result) return null;
    const cropped = cropShot(result.shot.image, result.shot.display, result.rect);
    if (!cropped) return null;
    const out = encode(cropped);
    log(`capture done ${out.width}x${out.height} scale=${result.shot.display.scaleFactor}`);
    return { kind: 'image', data: out.url, source: 'Снимок области', width: out.width, height: out.height };
  } catch (e) {
    log(`capture failed ${(e as Error).message}`);
    throw e;
  } finally {
    for (const w of overlays) if (!w.isDestroyed()) w.destroy();
    restore();
    active = false;
  }
}

/** Test support: an image attachment from a PNG file, through the same encoder. */
export function imageFromFile(file: string): Attachment {
  const out = encode(nativeImage.createFromPath(file));
  return { kind: 'image', data: out.url, source: 'Файл', width: out.width, height: out.height };
}

/** Captures only a fully visible UIA image rectangle. Physical pixels are converted per display, including DPI. */
export async function capturePhysicalImage(rect: Rect, source: string): Promise<Attachment> {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 2 || rect.height < 2) throw new Error('Недоступная область изображения');
  const rounded = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
  const display = screen.getDisplayMatching(screen.screenToDipRect(null, rounded));
  const physical = screen.dipToScreenRect(null, display.bounds);
  const shot = (await shootAll()).find((s) => s.display.id === display.id);
  if (!shot) throw new Error('Не удалось получить изображение монитора');
  const px = physicalCrop(rounded, physical, shot.image.getSize());
  if (!px) throw new Error('Изображение должно полностью помещаться на одном мониторе');
  let crop = shot.image.crop(px);
  const target = fitWithin(crop.getSize());
  if (target.width !== px.width) crop = crop.resize({ width: target.width, height: target.height, quality: 'best' });
  const encoded = encode(crop);
  return { kind: 'image', data: encoded.url, source, width: encoded.width, height: encoded.height };
}
