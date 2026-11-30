import { z } from 'zod';
import { DEFAULT_SYSTEM_PROMPT, SYSTEM_PROMPT_MAX } from './conversation';
import { isValidAccelerator } from './hotkeys';

export const TIMEOUT_MIN_SEC = 10;
export const TIMEOUT_MAX_SEC = 300;

const accelerator = z.string().max(60).refine((v) => v === '' || isValidAccelerator(v), 'Недопустимое сочетание клавиш');

export const HotkeysSchema = z.object({
  toggle: accelerator,
  selection: accelerator,
  area: accelerator,
});
export type Hotkeys = z.infer<typeof HotkeysSchema>;
export type HotkeyAction = keyof Hotkeys;

export const DEFAULT_HOTKEYS: Hotkeys = {
  toggle: 'Control+Alt+Q',
  selection: 'Control+Alt+S',
  area: 'Control+Alt+A',
};

const Bounds = z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int().min(300).max(4000), height: z.number().int().min(300).max(4000) });

/** Settings saved in settings.json. The API key is never part of them: it lives in secrets.json, encrypted. */
export const SettingsSchema = z.object({
  version: z.literal(1),
  providerId: z.string().max(40),
  baseUrl: z.string().max(500),
  model: z.string().max(200),
  systemPrompt: z.string().max(SYSTEM_PROMPT_MAX),
  timeoutSec: z.number().int().min(TIMEOUT_MIN_SEC).max(TIMEOUT_MAX_SEC),
  hotkeys: HotkeysSchema,
  autostart: z.boolean(),
  clipboardFallback: z.boolean(),
  alwaysOnTop: z.boolean(),
  moodleClick: z.boolean(),
  moodleClickAutoApply: z.boolean(),
  windowBounds: Bounds.nullable(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  providerId: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  model: '',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  timeoutSec: 90,
  hotkeys: DEFAULT_HOTKEYS,
  autostart: false,
  clipboardFallback: true,
  alwaysOnTop: true,
  moodleClick: false,
  moodleClickAutoApply: false,
  windowBounds: null,
};

/** Reads saved settings. Unknown or broken fields fall back to defaults one by one, so one bad value never resets all. */
export function parseSettings(raw: unknown): Settings {
  const full = SettingsSchema.safeParse(raw);
  if (full.success) return full.data;
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  if (raw && typeof raw === 'object') {
    const shape = SettingsSchema.shape as Record<string, z.ZodTypeAny>;
    for (const [key, schema] of Object.entries(shape)) {
      const value = (raw as Record<string, unknown>)[key];
      if (key === 'hotkeys' && value && typeof value === 'object') {
        const hk: Record<string, string> = { ...DEFAULT_HOTKEYS };
        for (const name of Object.keys(DEFAULT_HOTKEYS)) {
          const v = (value as Record<string, unknown>)[name];
          if (accelerator.safeParse(v).success) hk[name] = v as string;
        }
        out.hotkeys = hk;
        continue;
      }
      const r = schema.safeParse(value);
      if (r.success) out[key] = r.data;
    }
  }
  return SettingsSchema.parse(out);
}

/** What the window may change. Everything is validated again in the main process. */
export const SettingsPatchSchema = SettingsSchema.omit({ version: true, windowBounds: true }).partial().strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;
