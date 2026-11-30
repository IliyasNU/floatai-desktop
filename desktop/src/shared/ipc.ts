/** Types shared by the main process, the preload scripts and the window. Type-only: no runtime code. */
import type { Settings, SettingsPatch, HotkeyAction } from '../core/settings';
import type { TargetView } from '../core/target';
import type { Attachment, ErrorInfo } from '../core/types';
import type { Turn } from '../core/conversation';

export type { Settings, SettingsPatch, HotkeyAction, TargetView, Attachment, ErrorInfo, Turn };

export interface HotkeyState {
  accelerator: string;
  registered: boolean;
  /** Why it is not active: taken by another program, invalid, or used twice in FloatAI. */
  problem?: string;
}

export interface AppState {
  version: string;
  settings: Settings;
  /** Whether a key is saved for the current Base URL. The key itself never reaches the window. */
  hasKey: boolean;
  keyStorage: 'encrypted' | 'unavailable';
  autostartActive: boolean;
  autostartAvailable: boolean;
  hotkeys: Record<HotkeyAction, HotkeyState>;
  target: TargetView | null;
  helperReady: boolean;
  /** Whether a request can be sent now, and if not, why. */
  ready: { ok: true } | { ok: false; reason: string };
}

export type ChatResultView =
  | { ok: true; content: string; truncated: boolean; refusal: boolean; durationMs: number }
  | { ok: false; error: ErrorInfo; partial: string };

export interface InsertConfirm {
  replaceSelection?: boolean;
  unknownSelection?: boolean;
  partialClipboard?: boolean;
}

export interface InsertReply {
  outcome: string;
  message: string;
  /** Set when the user may repeat the action with this confirmation. */
  confirm?: keyof InsertConfirm;
  verified?: boolean;
}

export type MainEvent =
  | { type: 'state'; state: AppState }
  | { type: 'delta'; requestId: string; text: string }
  | { type: 'done'; requestId: string; result: ChatResultView }
  | { type: 'attach'; attachment: Attachment; notice?: string }
  | { type: 'notice'; message: string; tone: 'info' | 'error' }
  | { type: 'navigate'; view: 'chat' | 'settings' };

export interface FloatApi {
  getState(): Promise<AppState>;
  saveSettings(patch: SettingsPatch): Promise<{ ok: true; state: AppState } | { ok: false; error: string }>;
  setApiKey(key: string): Promise<{ ok: true; state: AppState } | { ok: false; error: string }>;
  deleteApiKey(): Promise<AppState>;
  listModels(): Promise<{ ok: true; models: string[] } | { ok: false; error: string }>;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  send(requestId: string, turns: Turn[]): Promise<{ ok: true } | { ok: false; error: string }>;
  cancel(requestId: string): Promise<void>;
  captureArea(): Promise<void>;
  copyText(text: string): Promise<void>;
  insertAnswer(text: string, confirm: InsertConfirm): Promise<InsertReply>;
  clearTarget(): Promise<AppState>;
  hideWindow(): Promise<void>;
  onEvent(listener: (event: MainEvent) => void): () => void;
}

export interface CaptureInit {
  image: string;
  width: number;
  height: number;
  index: number;
}

export interface CaptureApi {
  onInit(listener: (init: CaptureInit) => void): void;
  finish(rect: { x: number; y: number; width: number; height: number; viewWidth: number; viewHeight: number } | null): void;
}

export const CHANNELS = {
  getState: 'floatai:get-state',
  saveSettings: 'floatai:save-settings',
  setApiKey: 'floatai:set-api-key',
  deleteApiKey: 'floatai:delete-api-key',
  listModels: 'floatai:list-models',
  testConnection: 'floatai:test-connection',
  send: 'floatai:send',
  cancel: 'floatai:cancel',
  captureArea: 'floatai:capture-area',
  copyText: 'floatai:copy-text',
  insertAnswer: 'floatai:insert-answer',
  clearTarget: 'floatai:clear-target',
  hideWindow: 'floatai:hide-window',
  event: 'floatai:event',
  captureInit: 'floatai:capture-init',
  captureFinish: 'floatai:capture-finish',
} as const;
