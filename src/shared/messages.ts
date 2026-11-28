import { z } from 'zod';
import { DIAG_KINDS } from './diagnostics';
import { ANSWER_TRIGGERS, TEMPLATE_IDS } from './types';
import {
  COURSE_CONTEXT_MAX,
  CUSTOM_INSTRUCTION_MAX,
  MAX_SELECTION_IMAGE_CHARS,
  MAX_SELECTION_IMAGES,
  QUESTION_MAX_CHARS,
  SELECTION_MAX_LIMIT,
  SYSTEM_PROMPT_MAX,
} from './constants';

// Схемы проверяются в worker. Content script и страница настроек импортируют только типы (import type),
// поэтому zod не попадает в их бандлы.

const id = z.string().min(6).max(64);
const images = z.array(z.string().max(MAX_SELECTION_IMAGE_CHARS).regex(/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/))
  .min(1).max(MAX_SELECTION_IMAGES)
  .refine((items) => items.reduce((size, item) => size + item.length, 0) <= MAX_SELECTION_IMAGE_CHARS);

export const GeometrySchema = z.object({
  ax: z.enum(['l', 'r']),
  ay: z.enum(['t', 'b']),
  dx: z.number().finite(),
  dy: z.number().finite(),
  width: z.number().finite(),
  height: z.number().finite(),
});

export const ClientCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('HELLO'), visible: z.boolean(), minimized: z.boolean() }),
  z.object({
    type: z.literal('SUBMIT_QUOTE'),
    clientId: id,
    kind: z.enum(['manual', 'auto']),
    text: z.string().min(1).max(SELECTION_MAX_LIMIT * 2),
    images: images.optional(),
    hiddenExcluded: z.boolean(),
    template: z.enum(TEMPLATE_IDS),
    fieldReply: z.union([z.literal(true), z.literal('mixed')]).optional(),
    fieldAnswer: z.enum(['text', 'number']).optional(),
    choiceHint: z.union([z.literal(true), z.literal('question'), z.literal('multiple'), z.literal('match'), z.literal('select'), z.literal('unit'),
      z.literal('gapselect'), z.literal('cloze'), z.literal('ordering'), z.literal('markers'), z.literal('essay')]).optional(),
    trigger: z.literal('click').optional(),
  }),
  z.object({ type: z.literal('SUBMIT_FOLLOWUP'), clientId: id, text: z.string().min(1).max(QUESTION_MAX_CHARS * 2) }),
  z.object({ type: z.literal('RETRY'), clientId: id, turnId: id }),
  z.object({ type: z.literal('STOP') }),
  z.object({ type: z.literal('CLEAR_DIALOG') }),
  z.object({ type: z.literal('AUTO_ENABLE') }),
  z.object({ type: z.literal('AUTO_DISABLE') }),
  z.object({ type: z.literal('AUTO_PAUSE'), reason: z.string().max(200).optional() }),
  z.object({ type: z.literal('AUTO_RESUME') }),
  z.object({ type: z.literal('SET_DELAY'), delayMs: z.number().int() }),
  z.object({ type: z.literal('WINDOW_STATE'), visible: z.boolean(), minimized: z.boolean() }),
  z.object({ type: z.literal('CHOICE_STATUS'), message: z.string().max(160) }),
  z.object({
    type: z.literal('SAVE_UI'),
    geometry: GeometrySchema.optional(),
    opacity: z.number().finite().optional(),
    template: z.enum(TEMPLATE_IDS).optional(),
    translateLang: z.string().max(40).optional(),
    customInstruction: z.string().max(CUSTOM_INSTRUCTION_MAX).optional(),
  }),
  z.object({ type: z.literal('EXCLUDE_THIS_SITE') }),
  z.object({ type: z.literal('OPEN_OPTIONS') }),
  z.object({ type: z.literal('LEAVING') }),
  /** content.js needs the window: the worker loads ui.js into the same document. */
  z.object({ type: z.literal('LOAD_UI') }),
  /** A timing measured on the page, while diagnostics are on. Numbers and fixed names only. */
  z.object({
    type: z.literal('DIAG'),
    phase: z.enum(['extract', 'encode', 'validate', 'apply']),
    ms: z.number().finite().min(0).max(600_000),
    kind: z.enum(DIAG_KINDS).optional(),
    ok: z.boolean().optional(),
    count: z.number().int().min(0).max(1000).optional(),
    bytes: z.number().int().min(0).max(1e9).optional(),
  }).strict(),
]);

export type ClientCommand = z.infer<typeof ClientCommandSchema>;

export const SettingsPatchSchema = z
  .object({
    systemPrompt: z.string().max(SYSTEM_PROMPT_MAX),
    timeoutSec: z.number().finite(),
    maxSelectionChars: z.number().finite(),
    template: z.enum(TEMPLATE_IDS),
    customInstruction: z.string().max(CUSTOM_INSTRUCTION_MAX),
    translateLang: z.string().max(40),
    autoDelayMs: z.number().finite(),
    exclusions: z.array(z.string().max(255)).max(200),
    answerTrigger: z.enum(ANSWER_TRIGGERS),
    answerPolicy: z.enum(['best_effort', 'strict']),
    courseContext: z.string().max(COURSE_CONTEXT_MAX),
      autoStart: z.boolean(),
    diagnostics: z.boolean(),
  })
  .partial()
  .strict();

export const OptionsCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('OPT_GET') }),
  z.object({ type: z.literal('OPT_SAVE_SETTINGS'), settings: SettingsPatchSchema }),
  z.object({
    type: z.literal('OPT_SAVE_API'),
    baseUrl: z.string().max(500),
    model: z.string().max(200),
    apiKey: z.string().max(1000).optional(),
  }),
  z.object({ type: z.literal('OPT_DELETE_KEY') }),
  z.object({ type: z.literal('OPT_LIST_MODELS'), baseUrl: z.string().max(500), apiKey: z.string().max(1000).optional() }),
  z.object({ type: z.literal('OPT_TEST') }),
  z.object({ type: z.literal('OPT_REVOKE') }),
  z.object({ type: z.literal('OPT_CLEAR_DIALOGS') }),
  z.object({ type: z.literal('OPT_RESET') }),
  z.object({ type: z.literal('OPT_DIAG_GET') }),
  z.object({ type: z.literal('OPT_DIAG_CLEAR') }),
]);

export type OptionsCommand = z.infer<typeof OptionsCommandSchema>;
