import {
  AUTO_DELAYS_MS,
  COURSE_CONTEXT_MAX,
  CUSTOM_INSTRUCTION_MAX,
  DEFAULT_ANSWER_TRIGGER,
  DEFAULT_AUTO_DELAY_MS,
  DEFAULT_BASE_URL,
  DEFAULT_OPACITY,
  DEFAULT_SELECTION_LIMIT,
  DEFAULT_TIMEOUT_SEC,
  SELECTION_MAX_LIMIT,
  SELECTION_MIN_LIMIT,
  SYSTEM_PROMPT_MAX,
  TIMEOUT_MAX_SEC,
  TIMEOUT_MIN_SEC,
} from '../shared/constants';
import { ANSWER_TRIGGERS, TEMPLATE_IDS, type AnswerTrigger, type Settings, type TemplateId, type UiPrefs } from '../shared/types';
import { currentSystemPrompt, DEFAULT_SYSTEM_PROMPT, isKnownLanguage, languageFromLocale } from '../shared/templates';
import { clampOpacity, sanitizeGeometry } from '../shared/geometry';
import { localKV, type KV } from './storage';
import { withLock } from './mutex';

/** Settings and window preferences are read, changed and written under one lock, so two saves never lose a change. */
const SETTINGS_LOCK = 'settings';

export function defaultSettings(locale?: string): Settings {
  return {
    baseUrl: DEFAULT_BASE_URL,
    model: '',
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    maxSelectionChars: DEFAULT_SELECTION_LIMIT,
    template: 'explain',
    customInstruction: '',
    translateLang: languageFromLocale(locale),
    autoDelayMs: DEFAULT_AUTO_DELAY_MS,
    exclusions: [],
    answerTrigger: DEFAULT_ANSWER_TRIGGER,
    answerPolicy: 'best_effort',
    courseContext: '',
    autoStart: false,
    diagnostics: false,
  };
}

const clampInt = (v: unknown, min: number, max: number, def: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
  return Math.min(max, Math.max(min, n));
};

/** Хост для списка исключений: нижний регистр, без схемы/пути/порта, IDN → punycode. */
export function normalizeHost(input: string): string | null {
  let s = input.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^\*\./, '').replace(/^\.+/, '');
  try {
    s = new URL(s.includes('://') ? s : `https://${s}`).hostname;
  } catch {
    return null;
  }
  s = s.replace(/\.$/, '');
  if (!/^[a-z0-9.-]+$/.test(s)) return null;
  if (!s.includes('.') && s !== 'localhost') return null;
  return s;
}

export function normalizeExclusions(list: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const v of list) {
    if (typeof v !== 'string') continue;
    const h = normalizeHost(v);
    if (h) out.add(h);
    if (out.size >= 200) break;
  }
  return [...out];
}

export function sanitizeSettings(raw: unknown, base: Settings): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof Settings, unknown>>;
  return {
    baseUrl: typeof r.baseUrl === 'string' ? r.baseUrl.trim().slice(0, 500) : base.baseUrl,
    model: typeof r.model === 'string' ? r.model.trim().slice(0, 200) : base.model,
    // The default of an earlier version reads as today's default. Text the user wrote stays as it is.
    systemPrompt: typeof r.systemPrompt === 'string' ? currentSystemPrompt(r.systemPrompt.slice(0, SYSTEM_PROMPT_MAX)) : base.systemPrompt,
    timeoutSec: clampInt(r.timeoutSec, TIMEOUT_MIN_SEC, TIMEOUT_MAX_SEC, base.timeoutSec),
    maxSelectionChars: clampInt(r.maxSelectionChars, SELECTION_MIN_LIMIT, SELECTION_MAX_LIMIT, base.maxSelectionChars),
    template: TEMPLATE_IDS.includes(r.template as TemplateId) ? (r.template as TemplateId) : base.template,
    customInstruction:
      typeof r.customInstruction === 'string' ? r.customInstruction.slice(0, CUSTOM_INSTRUCTION_MAX) : base.customInstruction,
    translateLang: typeof r.translateLang === 'string' && isKnownLanguage(r.translateLang) ? r.translateLang : base.translateLang,
    autoDelayMs: (AUTO_DELAYS_MS as readonly number[]).includes(r.autoDelayMs as number) ? (r.autoDelayMs as number) : base.autoDelayMs,
    exclusions: Array.isArray(r.exclusions) ? normalizeExclusions(r.exclusions) : base.exclusions,
    // Settings from earlier versions have no mode; `base` gives them the shortcut on a selection.
    answerTrigger: ANSWER_TRIGGERS.includes(r.answerTrigger as AnswerTrigger) ? (r.answerTrigger as AnswerTrigger) : base.answerTrigger,
    answerPolicy: r.answerPolicy === 'strict' || r.answerPolicy === 'best_effort' ? r.answerPolicy : base.answerPolicy ?? 'best_effort',
    courseContext: typeof r.courseContext === 'string' ? r.courseContext.slice(0, COURSE_CONTEXT_MAX) : base.courseContext,
    autoStart: typeof r.autoStart === 'boolean' ? r.autoStart : base.autoStart,
    diagnostics: typeof r.diagnostics === 'boolean' ? r.diagnostics : base.diagnostics ?? false,
  };
}

function uiLocale(): string | undefined {
  try {
    return chrome.i18n.getUILanguage();
  } catch {
    return undefined;
  }
}

export async function getSettings(kv: KV = localKV()): Promise<Settings> {
  const { settings } = await kv.get('settings');
  return sanitizeSettings(settings, defaultSettings(uiLocale()));
}

export function saveSettings(patch: Partial<Settings>, kv: KV = localKV()): Promise<Settings> {
  return withLock(SETTINGS_LOCK, async () => {
    const cur = await getSettings(kv);
    const next = sanitizeSettings({ ...cur, ...patch }, cur);
    await kv.set({ settings: next });
    return next;
  });
}

export async function getUiPrefs(kv: KV = localKV()): Promise<UiPrefs> {
  const { ui } = await kv.get('ui');
  const u = (ui && typeof ui === 'object' ? ui : {}) as Record<string, unknown>;
  return { geometry: sanitizeGeometry(u.geometry), opacity: u.opacity === undefined ? DEFAULT_OPACITY : clampOpacity(u.opacity) };
}

export function saveUiPrefs(patch: Partial<UiPrefs>, kv: KV = localKV()): Promise<UiPrefs> {
  return withLock(SETTINGS_LOCK, async () => {
    const cur = await getUiPrefs(kv);
    const next: UiPrefs = {
      geometry: patch.geometry !== undefined ? sanitizeGeometry(patch.geometry) : cur.geometry,
      opacity: patch.opacity !== undefined ? clampOpacity(patch.opacity) : cur.opacity,
    };
    await kv.set({ ui: next });
    return next;
  });
}

export function resetSettings(kv: KV = localKV()): Promise<void> {
  return withLock(SETTINGS_LOCK, () => kv.remove(['settings', 'ui']));
}
