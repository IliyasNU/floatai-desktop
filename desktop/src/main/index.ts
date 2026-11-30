import {
  app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, nativeImage, safeStorage, screen, session, shell, Tray,
  type IpcMainInvokeEvent,
} from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { CHANNELS, type AppState, type ChatResultView, type HotkeyState, type InsertConfirm, type InsertReply, type MainEvent } from '../shared/ipc';
import { DEFAULT_SETTINGS, parseSettings, SettingsPatchSchema, type HotkeyAction, type Settings } from '../core/settings';
import { normalizeBaseUrl } from '../core/baseUrl';
import { presetById } from '../core/providers';
import { streamChat, listModels, type FetchLike } from '../core/chatClient';
import { buildMessages, QUESTION_MAX_CHARS, ATTACHMENT_TEXT_MAX, MAX_IMAGES_PER_TURN, type Turn } from '../core/conversation';
import { duplicateHotkeys } from '../core/hotkeys';
import { appName, assessTarget, insertMessage, insertMode, selectionMessage, type InsertOutcome, type SelectionStatus, type Snapshot } from '../core/target';
import { placeNear } from '../core/geometry';
import { HelperClient, HelperError } from '../platform/windows/helperClient';
import { readJsonDetailed, writeJson } from './jsonFile';
import { SecretStore } from './secrets';
import { captureArea, capturePhysicalImage } from './capture';
import { forgetSecret, initLog, log, rememberSecret } from './log';
import { MoodleService } from './moodle';
import { ClickMode } from './clickMode';
import type { WindowFacts } from '../core/target';

// ---------- paths and single instance ----------
const testUserData = process.env.FLOATAI_USER_DATA;
if (testUserData) app.setPath('userData', testUserData);
app.setAppUserModelId(app.isPackaged ? 'FloatAI.Desktop' : 'FloatAI.Desktop.Dev');

const root = app.getAppPath();
const outDir = join(root, 'out');
const preloadDir = join(outDir, 'preload');
const rendererFile = (page: 'index' | 'capture'): string => pathToFileURL(join(outDir, 'renderer', `${page}.html`)).toString();
const rendererBase = pathToFileURL(join(outDir, 'renderer')).toString();
const helperExe = app.isPackaged ? join(process.resourcesPath, 'helper', 'FloatAIHelper.exe') : join(outDir, 'helper', 'FloatAIHelper.exe');
const iconFile = join(root, 'assets', 'icon-256.png');
const startHidden = process.argv.includes('--hidden');
const fakeLoginItems = process.env.FLOATAI_FAKE_LOGIN_ITEMS === '1';

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ---------- state ----------
let settings: Settings = DEFAULT_SETTINGS;
let settingsFile = '';
let settingsWritable = true;
const volatileKeys = new Set<string>();
let secrets: SecretStore;
let chatWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let firstRun = false;
let target: { snapshot: Snapshot; at: number } | null = null;
let hotkeyState: Record<HotkeyAction, HotkeyState> = {
  toggle: { accelerator: '', registered: false },
  selection: { accelerator: '', registered: false },
  area: { accelerator: '', registered: false },
};
let busy = false;
const requests = new Map<string, AbortController>();
const helper = new HelperClient(helperExe, (m) => log(m));

function saveSettings(next: Settings): void {
  if (!settingsWritable) {
    const current = readJsonDetailed(settingsFile);
    if (current.state === 'unreadable' || current.state === 'corrupt' && !current.movedTo) throw new Error('Файл настроек недоступен. Сохранение заблокировано, чтобы не потерять прежние настройки');
    if (current.state === 'ok') {
      settings = parseSettings(current.value); settingsWritable = true; registerHotkeys(); pushState();
      throw new Error('Прежние настройки восстановлены. Повторите изменение');
    }
    settingsWritable = true;
  }
  writeJson(settingsFile, next);
  settings = next;
}

function emit(event: MainEvent): void {
  if (chatWin && !chatWin.isDestroyed()) chatWin.webContents.send(CHANNELS.event, event);
}

// ---------- API configuration ----------
function apiConfig(): { ok: true; endpoint: string; baseUrl: string; host: string; key: string; model: string } | { ok: false; reason: string } {
  const norm = normalizeBaseUrl(settings.baseUrl);
  if (!norm.ok) return { ok: false, reason: `Base URL: ${norm.error}` };
  if (!settings.model.trim()) return { ok: false, reason: 'Выберите модель в настройках' };
  const key = secrets.get(norm.baseUrl);
  if (!key && !norm.local) return { ok: false, reason: 'Введите ключ API в настройках' };
  return { ok: true, endpoint: norm.endpoint, baseUrl: norm.baseUrl, host: norm.host, key, model: settings.model.trim() };
}

let apiSession: Electron.Session | null = null;
/** Requests to the provider go through a separate in-memory session: no cookies, no cache, the system proxy. */
const apiFetch: FetchLike = (url, init) => {
  apiSession ??= session.fromPartition('floatai-api', { cache: false });
  return apiSession.fetch(url, init as RequestInit);
};

const moodle = new MoodleService(helper, async (w: WindowFacts) => {
  const fg = await helper.request<{ window: WindowFacts }>('foreground');
  if (fg.window.pid !== process.pid && (fg.window.hwnd !== w.hwnd || fg.window.pid !== w.pid)) throw new Error('Активно другое окно. Вернитесь к выбранному браузеру через Ctrl+Alt+Q');
  const alive = await helper.request<{ alive: boolean }>('windowAlive', { hwnd: w.hwnd, pid: w.pid });
  if (!alive.alive) throw new Error('Окно браузера закрыто');
  chatWin?.hide();
  await new Promise((resolve) => setTimeout(resolve, 350));
  const activated = await helper.request<{ active: boolean }>('activate', { hwnd: w.hwnd });
  if (!activated.active) throw new Error('Не удалось активировать выбранный браузер');
}, async (messages, signal) => {
  const cfg = apiConfig();
  if (!cfg.ok) throw new Error(cfg.reason);
  log('moodle request start');
  const result = await streamChat({ endpoint: cfg.endpoint, apiKey: cfg.key, model: cfg.model, timeoutMs: settings.timeoutSec * 1000, host: cfg.host }, messages, { signal, fetchImpl: apiFetch, stream: false });
  log(`moodle request end ok=${result.ok}`);
  return result;
}, capturePhysicalImage);
function persistClickStop(): void {
  const next = { ...settings, moodleClick: false };
  try { saveSettings(next); } catch { settings = next; emit({ type: 'notice', message: 'Режим остановлен, но сохранить выключение не удалось. Проверьте настройки после перезапуска', tone: 'error' }); }
  pushState();
}
/** Click-mode results stay readable without opening the window: the last status is also the tray icon's tooltip. */
function emitClick(event: MainEvent): void {
  if (event.type === 'moodle-status') tray?.setToolTip(`FloatAI — ${event.message}`.slice(0, 127));
  emit(event);
}
const clickMode = new ClickMode(helper, moodle, emitClick, () => chatWin?.hide(), () => busy || requests.size > 0, persistClickStop);

// ---------- autostart ----------
const loginName = app.isPackaged ? 'FloatAI' : 'FloatAI (dev)';
const loginArgs = (): string[] => (app.isPackaged ? ['--hidden'] : [root, '--hidden']);
let fakeLogin = false;

function autostartActive(): boolean {
  if (fakeLoginItems) return fakeLogin;
  try {
    const s = app.getLoginItemSettings({ path: process.execPath, args: loginArgs() });
    if (s.openAtLogin) return true;
    // Electron does not read the arguments back for some paths (seen with a non-Latin user folder), so openAtLogin
    // stays false. Our own entry, for this executable, enabled in Task Manager, is what counts.
    const exe = process.execPath.toLowerCase();
    return (s.launchItems ?? []).some((i) => i.name === loginName && i.path.toLowerCase() === exe && i.enabled);
  } catch {
    return false;
  }
}

function applyAutostart(on: boolean): void {
  if (fakeLoginItems) {
    fakeLogin = on;
    return;
  }
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: loginArgs(), name: loginName });
}

// ---------- state for the window ----------
function state(): AppState {
  const norm = normalizeBaseUrl(settings.baseUrl);
  const cfg = apiConfig();
  return {
    version: app.getVersion(),
    settings,
    hasKey: norm.ok ? secrets.has(norm.baseUrl) : false,
    keyStorage: secrets.persistent && !(norm.ok && volatileKeys.has(norm.baseUrl)) ? 'encrypted' : 'unavailable',
    autostartActive: autostartActive(),
    autostartAvailable: process.platform === 'win32',
    hotkeys: hotkeyState,
    target: target ? assessTarget(target.snapshot, process.pid) : null,
    helperReady: helper.available,
    ...(!settingsWritable ? { storageWarning: 'Файл настроек недоступен: показаны временные настройки. Прежний файл защищён от перезаписи' } : {}),
    ready: cfg.ok ? { ok: true } : { ok: false, reason: cfg.reason },
  };
}

function pushState(): void {
  emit({ type: 'state', state: state() });
}

// ---------- chat window ----------
function defaultBounds(): Electron.Rectangle {
  const size = { width: 420, height: 620 };
  const cursor = screen.getCursorScreenPoint();
  const work = screen.getDisplayNearestPoint(cursor).workArea;
  const pos = placeNear({ x: work.x + work.width, y: work.y + work.height }, size, work);
  return { ...pos, ...size };
}

function visibleBounds(b: Settings['windowBounds']): Electron.Rectangle | null {
  if (!b) return null;
  const d = screen.getDisplayMatching(b);
  const w = d.workArea;
  const overlapX = Math.min(b.x + b.width, w.x + w.width) - Math.max(b.x, w.x);
  const overlapY = Math.min(b.y + b.height, w.y + w.height) - Math.max(b.y, w.y);
  return overlapX > 80 && overlapY > 40 ? b : null;
}

function createChatWindow(): BrowserWindow {
  const bounds = visibleBounds(settings.windowBounds) ?? defaultBounds();
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 340,
    minHeight: 420,
    show: false,
    frame: false,
    title: 'FloatAI',
    icon: iconFile,
    alwaysOnTop: settings.alwaysOnTop,
    backgroundColor: '#14161b',
    webPreferences: {
      preload: join(preloadDir, 'chat.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const remember = (): void => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win.isDestroyed() || win.isMinimized()) return;
      const b = win.getBounds();
      try { saveSettings({ ...settings, windowBounds: { x: b.x, y: b.y, width: Math.max(300, b.width), height: Math.max(300, b.height) } }); }
      catch { log('window bounds could not be saved'); }
    }, 500);
  };
  win.on('moved', remember);
  win.on('resized', remember);
  void win.loadURL(rendererFile('index'));
  return win;
}

function showChat(view?: 'chat' | 'settings'): void {
  if (!chatWin || chatWin.isDestroyed()) chatWin = createChatWindow();
  const win = chatWin;
  const reveal = (): void => {
    if (win.isMinimized()) win.restore();
    win.show();
    win.moveTop();
    win.focus();
    pushState();
    if (view) emit({ type: 'navigate', view });
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', reveal);
  else reveal();
}

async function hideOwnWindows(): Promise<() => void> {
  const win = chatWin;
  if (!win || win.isDestroyed() || !win.isVisible()) return () => undefined;
  win.hide();
  // Windows animates hiding; wait until the window is gone from the screen before the picture is taken.
  await new Promise((r) => setTimeout(r, 350));
  return () => undefined;
}

// ---------- target field ----------
async function takeSnapshot(selection: boolean): Promise<Snapshot | null> {
  if (!helper.available) return null;
  try {
    return await helper.request<Snapshot>('snapshot', { selection, maxChars: ATTACHMENT_TEXT_MAX }, selection ? 4000 : 2500);
  } catch (e) {
    log(`snapshot failed ${(e as HelperError).code ?? 'error'}`);
    return null;
  }
}

function setTarget(s: Snapshot | null): void {
  // FloatAI's own window is never a target; keep the previous one.
  if (s && s.window.pid === process.pid) return;
  target = s ? { snapshot: s, at: Date.now() } : null;
}

// ---------- hotkey actions ----------
async function onToggle(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const chat = chatWin;
    if (chat && chat.isVisible() && chat.isFocused()) {
      // Electron's focus event may trail a native window switch. Do not hide the chat instead of taking a target.
      let ours = true;
      try {
        const fg = await helper.request<{ window: WindowFacts }>('foreground', {}, 2500);
        ours = fg.window.hwnd === chat.getNativeWindowHandle().readBigUInt64LE().toString();
      } catch { log('toggle foreground check unavailable'); }
      if (ours && !chat.isDestroyed()) { chat.hide(); return; }
    }
    setTarget(await takeSnapshot(false));
    showChat('chat');
  } finally {
    busy = false;
  }
}

async function onSelection(): Promise<void> {
  if (busy) return;
  busy = true;
  let message: { text: string; tone: 'info' | 'error' } | null = null;
  try {
    if (!helper.available) {
      message = { text: selectionMessage('helper_unavailable', ''), tone: 'error' };
      return;
    }
    const snap = await takeSnapshot(true);
    if (!snap) {
      message = { text: 'Не удалось прочитать активное окно', tone: 'error' };
      return;
    }
    if (snap.window.pid === process.pid) {
      message = { text: selectionMessage('own_window', ''), tone: 'info' };
      return;
    }
    setTarget(snap);
    const app = appName(snap.window);
    if (snap.window.elevated === true) {
      message = { text: selectionMessage('elevated', app), tone: 'error' };
      return;
    }
    if (snap.selectionStatus === 'ok' && snap.selection) {
      emitLater({ type: 'attach', attachment: { kind: 'text', data: snap.selection, source: app }, notice: snap.selectionTruncated ? 'Текст обрезан до 20 000 символов' : undefined });
      log('selection read via ui automation');
      return;
    }
    if (snap.selectionStatus === 'password') {
      message = { text: selectionMessage('password', app), tone: 'error' };
      return;
    }
    if (!settings.clipboardFallback) {
      message = { text: selectionMessage(snap.selectionStatus === 'empty' ? 'empty' : 'disabled', app), tone: 'info' };
      return;
    }
    const r = await helper.request<{ status: SelectionStatus; text?: string; truncated?: boolean; restored?: string }>(
      'copySelection', { hwnd: snap.window.hwnd, timeoutMs: 900, maxChars: ATTACHMENT_TEXT_MAX }, 8000,
    );
    log(`selection copy fallback ${r.status} clipboard=${r.restored ?? ''}`);
    if (r.status === 'ok' && r.text) {
      const parts = [r.truncated ? 'Текст обрезан до 20 000 символов' : '', r.restored === 'partial' ? 'Буфер обмена восстановлен частично: часть форматов нельзя вернуть' : ''].filter(Boolean);
      emitLater({ type: 'attach', attachment: { kind: 'text', data: r.text, source: `${app} · копирование` }, notice: parts.join('. ') || undefined });
      return;
    }
    const status: SelectionStatus = r.status === 'copy_failed' && snap.selectionStatus === 'empty' ? 'empty' : r.status;
    message = { text: selectionMessage(status, app), tone: 'error' };
  } catch (e) {
    const code = e instanceof HelperError ? e.code : 'error';
    log(`selection failed ${code}`);
    message = { text: code === 'modifiers_held' ? selectionMessage('modifiers_held', '') : code === 'window_changed' ? selectionMessage('window_changed', '') : 'Не удалось получить выделенный текст', tone: 'error' };
  } finally {
    busy = false;
    showChat('chat');
    if (message) emitLater({ type: 'notice', message: message.text, tone: message.tone });
    flushLater();
  }
}

/** Events created before the window is shown are sent once it has loaded. */
let later: MainEvent[] = [];
function emitLater(e: MainEvent): void {
  later.push(e);
}
function flushLater(): void {
  const events = later;
  later = [];
  const win = chatWin;
  if (!win) return;
  const send = (): void => events.forEach(emit);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => setTimeout(send, 50));
  else send();
}

async function onArea(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const wasVisibleAndFocused = !!chatWin?.isVisible() && !!chatWin?.isFocused();
    if (!wasVisibleAndFocused) setTarget(await takeSnapshot(false));
    let attachment = null;
    try {
      attachment = await captureArea({ preloadDir, rendererUrl: rendererFile, hideOwnWindows });
    } catch {
      emitLater({ type: 'notice', message: 'Не удалось сделать снимок экрана', tone: 'error' });
    }
    if (attachment) emitLater({ type: 'attach', attachment });
  } finally {
    busy = false;
    showChat('chat');
    flushLater();
  }
}

const actions: Record<HotkeyAction, () => Promise<void>> = { toggle: onToggle, selection: onSelection, area: onArea };

function registerHotkeys(): void {
  globalShortcut.unregisterAll();
  const dup = duplicateHotkeys(settings.hotkeys);
  const next = {} as Record<HotkeyAction, HotkeyState>;
  for (const action of Object.keys(actions) as HotkeyAction[]) {
    const acc = settings.hotkeys[action];
    if (!acc) {
      next[action] = { accelerator: '', registered: false, problem: 'Выключено' };
      continue;
    }
    if (dup.includes(action)) {
      next[action] = { accelerator: acc, registered: false, problem: 'Совпадает с другим сочетанием FloatAI' };
      continue;
    }
    let ok = false;
    try {
      ok = globalShortcut.register(acc, () => void actions[action]());
    } catch {
      ok = false;
    }
    next[action] = ok ? { accelerator: acc, registered: true } : { accelerator: acc, registered: false, problem: 'Сочетание занято другой программой или Windows' };
    if (!ok) log(`hotkey ${action} not registered`);
  }
  hotkeyState = next;
}

// ---------- tray ----------
function createTray(): void {
  const img = nativeImage.createFromPath(iconFile).resize({ width: 16, height: 16, quality: 'best' });
  tray = new Tray(img);
  tray.setToolTip('FloatAI');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Открыть FloatAI', click: () => showChat('chat') },
      { label: 'Снимок области', click: () => void onArea() },
      { label: 'Настройки', click: () => showChat('settings') },
      { label: 'Остановить режим клика / применение', click: () => { clickMode.stop(); persistClickStop(); void helper.request('mouseWatch', { enabled: false }).catch(() => undefined); } },
      { type: 'separator' },
      { label: 'Выход', click: () => quit() },
    ]),
  );
  tray.on('click', () => {
    if (chatWin?.isVisible() && chatWin.isFocused()) chatWin.hide();
    else showChat('chat');
  });
}

function quit(): void {
  quitting = true;
  clickMode.stop();
  moodle.cancel();
  for (const c of requests.values()) c.abort();
  app.quit();
}

// ---------- IPC ----------
function fromChat(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return !!chatWin && !chatWin.isDestroyed() && e.sender === chatWin.webContents && url.startsWith(rendererBase);
}

function handle<A extends unknown[], R>(channel: string, schema: z.ZodType<A>, fn: (...args: A) => R | Promise<R>): void {
  ipcMain.handle(channel, async (e, ...raw) => {
    if (!fromChat(e)) throw new Error('Refused: unknown sender');
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new Error('Refused: invalid arguments');
    return fn(...parsed.data);
  });
}

const ImageData = z.string().max(16 * 1024 * 1024).regex(/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/);
const AttachmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), data: z.string().max(ATTACHMENT_TEXT_MAX), source: z.string().max(200), width: z.number().optional(), height: z.number().optional() }),
  z.object({ kind: z.literal('image'), data: ImageData, source: z.string().max(200), width: z.number().optional(), height: z.number().optional() }),
]);
const TurnSchema = z.object({
  id: z.string().max(64),
  role: z.enum(['user', 'assistant']),
  text: z.string().max(250_000),
  attachments: z.array(AttachmentSchema).max(MAX_IMAGES_PER_TURN + 2).optional(),
  failed: z.boolean().optional(),
});
const RequestId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

function registerIpc(): void {
  const moodleResult = async <T,>(fn: () => Promise<T>) => {
    try { return { ok: true as const, data: await fn() }; }
    catch (e) { return { ok: false as const, error: e instanceof HelperError ? `Страница недоступна или изменилась (${e.code}: ${e.message}). Прочитайте её заново` : e instanceof Error ? e.message : 'Ошибка Moodle' }; }
    finally { showChat('chat'); }
  };
  handle(CHANNELS.readMoodle, z.tuple([]), () => moodleResult(async () => {
    if (!target) throw new Error('В браузере Moodle нажмите Ctrl+Alt+Q, затем «Прочитать Moodle»');
    return moodle.read(target.snapshot.window);
  }));
  handle(CHANNELS.solveMoodle, z.tuple([z.string().uuid(), z.string().regex(/^Q\d+$/), z.string().max(10000)]), (pageId, qid, context) => moodleResult(() => moodle.solve(pageId, qid, context)));
  handle(CHANNELS.prepareMoodle, z.tuple([z.string().uuid(), z.string().regex(/^Q\d+$/)]), (pageId, qid) => moodleResult(() => moodle.prepare(pageId, qid)));
  handle(CHANNELS.applyMoodle, z.tuple([z.string().uuid()]), (id) => moodleResult(() => moodle.apply(id)));
  handle(CHANNELS.cancelMoodle, z.tuple([]), () => moodle.cancel());
  handle(CHANNELS.getState, z.tuple([]), () => state());

  handle(CHANNELS.saveSettings, z.tuple([SettingsPatchSchema]), (patch) => {
    if (patch.baseUrl !== undefined && patch.baseUrl.trim()) {
      const norm = normalizeBaseUrl(patch.baseUrl);
      if (!norm.ok) return { ok: false as const, error: norm.error };
      patch.baseUrl = norm.baseUrl;
    }
    if (patch.systemPrompt !== undefined && !patch.systemPrompt.trim()) patch.systemPrompt = DEFAULT_SETTINGS.systemPrompt;
    const next = parseSettings({ ...settings, ...patch });
    const hotkeysChanged = JSON.stringify(next.hotkeys) !== JSON.stringify(settings.hotkeys);
    if (patch.autostart !== undefined && patch.autostart !== autostartActive()) {
      try {
        applyAutostart(patch.autostart);
      } catch {
        return { ok: false as const, error: 'Windows не дал изменить автозапуск' };
      }
    }
    try { saveSettings(next); }
    catch (error) { return { ok: false as const, error: error instanceof Error ? error.message : 'Не удалось сохранить настройки' }; }
    if (patch.moodleClick !== undefined || patch.moodleClickAutoApply !== undefined) void clickMode.configure(next.moodleClick, next.moodleClickAutoApply).catch(() => { persistClickStop(); emit({ type: 'notice', message: 'Не удалось включить режим клика', tone: 'error' }); });
    if (hotkeysChanged) registerHotkeys();
    if (chatWin && patch.alwaysOnTop !== undefined) chatWin.setAlwaysOnTop(next.alwaysOnTop);
    log('settings saved');
    return { ok: true as const, state: state() };
  });

  handle(CHANNELS.setApiKey, z.tuple([z.string().max(2000)]), (raw) => {
    const key = raw.trim();
    const norm = normalizeBaseUrl(settings.baseUrl);
    if (!norm.ok) return { ok: false as const, error: 'Сначала сохраните корректный Base URL' };
    if (!key) return { ok: false as const, error: 'Ключ пустой' };
    if (/\s/.test(key)) return { ok: false as const, error: 'В ключе не должно быть пробелов и переносов строк' };
    rememberSecret(key);
    const r = secrets.set(norm.baseUrl, key);
    if (r.persisted) volatileKeys.delete(norm.baseUrl); else volatileKeys.add(norm.baseUrl);
    log(`api key saved persisted=${r.persisted}`);
    return { ok: true as const, state: state(), persisted: r.persisted };
  });

  handle(CHANNELS.deleteApiKey, z.tuple([]), () => {
    const norm = normalizeBaseUrl(settings.baseUrl);
    if (norm.ok) {
      const old = secrets.get(norm.baseUrl);
      try { secrets.delete(norm.baseUrl); volatileKeys.delete(norm.baseUrl); forgetSecret(old); }
      catch { emit({ type: 'notice', message: 'Ключ отключён в этой сессии, но файл недоступен: сохранённая копия могла остаться на диске. Повторите удаление', tone: 'error' }); return { ...state(), storageWarning: 'Не удалось удалить сохранённый ключ с диска' }; }
    }
    log('api key deleted');
    return state();
  });

  handle(CHANNELS.listModels, z.tuple([]), async () => {
    const norm = normalizeBaseUrl(settings.baseUrl);
    if (!norm.ok) return { ok: false as const, error: norm.error };
    const r = await listModels(norm.baseUrl, secrets.get(norm.baseUrl), apiFetch);
    log(`list models ok=${r.ok}${r.ok ? ` count=${r.models.length}` : ''}`);
    return r;
  });

  handle(CHANNELS.testConnection, z.tuple([]), async () => {
    const cfg = apiConfig();
    if (!cfg.ok) return { ok: false, message: cfg.reason };
    const ctl = new AbortController();
    const r = await streamChat(
      { endpoint: cfg.endpoint, apiKey: cfg.key, model: cfg.model, timeoutMs: 30_000, host: cfg.host },
      [{ role: 'user', content: 'Reply with one word: ok' }],
      { signal: ctl.signal, fetchImpl: apiFetch, stream: false },
    );
    log(`connection test ok=${r.ok}${r.ok ? '' : ` category=${r.error.category}`}`);
    return r.ok ? { ok: true, message: `Подключение работает: ${cfg.model} ответила за ${(r.durationMs / 1000).toFixed(1)} с` } : { ok: false, message: r.error.message };
  });

  handle(CHANNELS.send, z.tuple([RequestId, z.array(TurnSchema).min(1).max(80)]), (requestId, turns) => {
    const cfg = apiConfig();
    if (!cfg.ok) return { ok: false as const, error: cfg.reason };
    if (requests.size >= 3) return { ok: false as const, error: 'Дождитесь окончания текущих запросов' };
    const last = turns[turns.length - 1]!;
    if (last.role !== 'user' || last.text.length > QUESTION_MAX_CHARS) return { ok: false as const, error: 'Вопрос слишком длинный' };
    if ((last.attachments ?? []).filter((a) => a.kind === 'image').length > MAX_IMAGES_PER_TURN) return { ok: false as const, error: 'Слишком много изображений' };
    const messages = buildMessages(settings.systemPrompt, turns as Turn[]);
    const ctl = new AbortController();
    requests.set(requestId, ctl);
    const images = (last.attachments ?? []).filter((a) => a.kind === 'image').length;
    log(`request start host=${cfg.host} model=${cfg.model} turns=${turns.length} images=${images}`);
    let lastSent = 0;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let latest = '';
    const flush = (): void => {
      pending = undefined;
      lastSent = Date.now();
      emit({ type: 'delta', requestId, text: latest });
    };
    void streamChat(
      { endpoint: cfg.endpoint, apiKey: cfg.key, model: cfg.model, timeoutMs: settings.timeoutSec * 1000, host: cfg.host },
      messages,
      {
        signal: ctl.signal,
        fetchImpl: apiFetch,
        onText: (text) => {
          latest = text;
          if (pending) return;
          const wait = Math.max(0, 40 - (Date.now() - lastSent));
          pending = setTimeout(flush, wait);
        },
      },
    ).then((r) => {
      if (pending) clearTimeout(pending);
      requests.delete(requestId);
      const result: ChatResultView = r.ok
        ? { ok: true, content: r.content, truncated: r.truncated, refusal: r.refusal, durationMs: r.durationMs }
        : { ok: false, error: r.error, partial: r.partial };
      log(`request end ok=${r.ok}${r.ok ? '' : ` category=${r.error.category} status=${r.error.status ?? ''}`} ms=${r.durationMs}`);
      emit({ type: 'done', requestId, result });
    });
    return { ok: true as const };
  });

  handle(CHANNELS.cancel, z.tuple([RequestId]), (requestId) => {
    requests.get(requestId)?.abort();
  });

  handle(CHANNELS.captureArea, z.tuple([]), () => void onArea());

  handle(CHANNELS.copyText, z.tuple([z.string().max(300_000)]), (text) => {
    clipboard.writeText(text);
  });

  handle(CHANNELS.insertAnswer, z.tuple([z.string().min(1).max(300_000), z.object({ replaceSelection: z.boolean().optional(), unknownSelection: z.boolean().optional(), partialClipboard: z.boolean().optional() }).strict()]), (text, confirm) =>
    insertAnswer(text, confirm),
  );

  handle(CHANNELS.clearTarget, z.tuple([]), () => {
    target = null;
    return state();
  });

  handle(CHANNELS.hideWindow, z.tuple([]), () => {
    chatWin?.hide();
  });
}

const CONFIRMABLE: Partial<Record<InsertOutcome, keyof InsertConfirm>> = {
  has_selection: 'replaceSelection',
  selection_unknown: 'unknownSelection',
  clipboard_unrestorable: 'partialClipboard',
};

async function insertAnswer(text: string, confirm: InsertConfirm): Promise<InsertReply> {
  const reply = (outcome: InsertOutcome, extra: Partial<InsertReply> = {}): InsertReply => ({ outcome, message: insertMessage(outcome), confirm: CONFIRMABLE[outcome], ...extra });
  if (!helper.available) return reply('helper_unavailable');
  if (!target) return reply('no_target');
  const view = assessTarget(target.snapshot, process.pid);
  if (view.status !== 'editable') return { outcome: view.status, message: view.reason ?? 'Поле недоступно' };
  const s = target.snapshot;
  const e = s.element!;
  const mode = insertMode(text);
  try {
    const r = await helper.request<{ outcome: InsertOutcome; verified?: boolean; clipboard?: string; element?: Snapshot['element'] }>(
      'insert',
      {
        hwnd: s.window.hwnd, pid: s.window.pid, runtimeId: e.runtimeId, valueHash: e.valueHash ?? '', text, mode,
        allowReplaceSelection: !!confirm.replaceSelection, allowUnknownSelection: !!confirm.unknownSelection, allowPartialClipboard: !!confirm.partialClipboard,
      },
      20_000,
    );
    log(`insert ${r.outcome} mode=${mode} verified=${r.verified ?? ''} clipboard=${r.clipboard ?? ''}`);
    if (r.outcome === 'inserted' && r.element && target) {
      // The field now holds the answer: a second insert is checked against this new content.
      target = { snapshot: { ...s, element: { ...e, ...r.element, inForeground: true } }, at: Date.now() };
      pushState();
      const note = r.verified ? '' : '. Приложение не подтвердило изменение поля — проверьте результат';
      const clip = r.clipboard === 'changed_by_other' ? '. Буфер обмена изменился во время вставки и не восстановлен' : r.clipboard === 'partial' ? '. Буфер обмена восстановлен частично' : '';
      return { outcome: 'inserted', message: `${insertMessage('inserted')}${note}${clip}`, verified: r.verified };
    }
    return reply(r.outcome);
  } catch (err) {
    const code = err instanceof HelperError ? err.code : 'error';
    log(`insert failed ${code}`);
    if (code === 'input_blocked') return reply('input_blocked');
    if (code === 'clipboard_busy') return reply('clipboard_busy');
    return { outcome: 'error', message: 'Не удалось вставить ответ. Он остался здесь — скопируйте его' };
  }
}

// ---------- lifecycle ----------
app.on('second-instance', () => showChat('chat'));
app.on('window-all-closed', () => {
  // stay in the tray
});
app.on('before-quit', () => {
  quitting = true;
});
app.on('will-quit', () => {
  clickMode.stop();
  moodle.cancel();
  globalShortcut.unregisterAll();
  helper.stop();
  log('quit');
});

app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
  contents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
});

void app.whenReady().then(() => {
  const userData = app.getPath('userData');
  initLog(join(userData, 'logs'));
  settingsFile = join(userData, 'settings.json');
  const loaded = readJsonDetailed(settingsFile);
  settingsWritable = loaded.state !== 'unreadable' && !(loaded.state === 'corrupt' && !loaded.movedTo);
  firstRun = loaded.state === 'missing';
  settings = parseSettings(loaded.state === 'ok' ? loaded.value : DEFAULT_SETTINGS);
  secrets = new SecretStore(join(userData, 'secrets.json'), safeStorage);
  if (fakeLoginItems) fakeLogin = settings.autostart;
  log(`start version=${app.getVersion()} packaged=${app.isPackaged} hidden=${startHidden} preset=${presetById(settings.providerId).id}`);
  Menu.setApplicationMenu(null);
  registerIpc();
  registerHotkeys();
  createTray();
  chatWin = createChatWindow();
  if (!startHidden) showChat(firstRun ? 'settings' : 'chat');
  // Start the helper early so the first hotkey is fast; failures are reported when it is used.
  if (helper.available) void helper.request('ping').catch(() => undefined);
  if (settings.moodleClick) void clickMode.configure(true, settings.moodleClickAutoApply).catch(() => {
    clickMode.stop(); persistClickStop(); log('click mode startup failed');
    emit({ type: 'notice', message: 'Режим клика не запустился. Проверьте системный помощник и включите режим заново', tone: 'error' });
  });
});

/** Hooks for the automatic tests, reachable only from the main process and only when FLOATAI_TEST=1 is set. */
if (process.env.FLOATAI_TEST === '1') {
  (globalThis as Record<string, unknown>).__floatai = {
    onToggle, onSelection, onArea, quit, helper, getTarget: () => target, setTarget, state, showChat, chatWindow: () => chatWin,
    capturePhysicalImage,
  };
}
