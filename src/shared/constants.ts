export const PORT_NAME = 'floatai-ui';
export const CHOICE_HINT_COMMAND = 'highlight-answer';
export const DEFAULT_CHOICE_HINT_SHORTCUT = 'Ctrl+Shift+2';
export const DEFAULT_ANSWER_TRIGGER = 'selection';

export const AUTO_DELAYS_MS = [500, 1000, 2000, 3000, 5000, 10000, 15000, 30000] as const;
export const DEFAULT_AUTO_DELAY_MS = 2000;

export const TIMEOUT_MIN_SEC = 10;
export const TIMEOUT_MAX_SEC = 180;
export const DEFAULT_TIMEOUT_SEC = 60;

export const SELECTION_MIN_LIMIT = 500;
export const SELECTION_MAX_LIMIT = 20000;
export const DEFAULT_SELECTION_LIMIT = 10000;
export const MAX_SELECTION_IMAGES = 8;
export const MAX_SELECTION_IMAGE_CHARS = 160 * 1024;

export const QUESTION_MAX_CHARS = 4000;
export const CUSTOM_INSTRUCTION_MAX = 1000;
export const SYSTEM_PROMPT_MAX = 4000;
/** Course definitions and rules: about two pages of text. */
export const COURSE_CONTEXT_MAX = 8000;

/** Бюджет контекста уточняющего вопроса (символы, без системной инструкции). */
export const CONTEXT_BUDGET_CHARS = 32000;
/** Сколько последних пар ветки может войти в контекст помимо закреплённой первой. */
export const CONTEXT_RECENT_PAIRS = 5;

/**
 * Budgets of the history in chrome.storage.session (10 MB for the whole extension). Sizes are UTF-8 bytes of the stored
 * JSON. A dialog record holds text only; its images are stored in their own keys and counted separately.
 * - one dialog record: DIALOG_MAX_BYTES, at most DIALOG_MAX_TURNS turns;
 * - all dialog records: DIALOGS_MAX_BYTES, at most MAX_DIALOGS dialogs;
 * - the images of one dialog: DIALOG_ATTACHMENTS_MAX_BYTES (one turn has at most
 *   MAX_SELECTION_IMAGES × MAX_SELECTION_IMAGE_CHARS, about 1.3 MB, so it always fits);
 * - the images of all dialogs: ATTACHMENTS_MAX_BYTES.
 * Together at most 7 MB, which leaves room for the other session data and for the storage's own overhead.
 */
export const DIALOG_MAX_TURNS = 30;
export const DIALOG_MAX_BYTES = 300 * 1024;
export const DIALOGS_MAX_BYTES = 3 * 1024 * 1024;
export const DIALOG_ATTACHMENTS_MAX_BYTES = 2 * 1024 * 1024;
export const ATTACHMENTS_MAX_BYTES = 4 * 1024 * 1024;
export const MAX_DIALOGS = 20;
export const PROCESSED_MAX = 50;

export const AUTO_MAX_PER_MINUTE = 20;
export const ANY_MAX_PER_MINUTE = 30;

export const RESPONSE_MAX_BYTES = 2 * 1024 * 1024;
export const ANSWER_MAX_CHARS = 100000;
export const KEEPALIVE_MS = 20000;

export const TRUSTED_INPUT_WINDOW_MS = 1000;
export const KEYBOARD_SETTLE_MS = 300;

export const OPACITY_MIN = 20;
export const OPACITY_MAX = 100;
export const DEFAULT_OPACITY = 65;

export const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
