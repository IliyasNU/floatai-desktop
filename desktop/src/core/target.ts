/**
 * The field FloatAI may later type into. It is recorded before a request, from what Windows UI Automation reports for
 * the focused element, and checked again by the helper right before any input.
 */

export interface WindowFacts {
  hwnd: string;
  pid: number;
  process: string;
  title: string;
  className: string;
  elevated: boolean | null;
}

export interface ElementFacts {
  runtimeId: string;
  controlType: string;
  localizedControlType: string;
  name: string;
  automationId: string;
  className: string;
  frameworkId: string;
  pid: number;
  isPassword: boolean;
  isEnabled: boolean;
  isKeyboardFocusable: boolean;
  hasKeyboardFocus: boolean;
  hasValue: boolean;
  isReadOnly?: boolean;
  valueLength?: number;
  valueHash?: string;
  hasText: boolean;
  selectionLength?: number | null;
  inForeground?: boolean;
}

export interface Snapshot {
  window: WindowFacts;
  element: ElementFacts | null;
  selectionStatus?: 'ok' | 'empty' | 'unsupported' | 'error' | 'password' | 'skipped';
  selection?: string;
  selectionTruncated?: boolean;
}

export type TargetStatus = 'editable' | 'password' | 'read_only' | 'not_editable' | 'unknown' | 'elevated' | 'own_window';

export interface TargetView {
  status: TargetStatus;
  /** Short description for the window, for example "Chrome · поле «Ответ»". */
  label: string;
  reason?: string;
  /** Whether the field holds text that inserting at the cursor would join. */
  hasContent: boolean;
  hasSelection: boolean | null;
}

const EDIT_TYPES = new Set(['Edit', 'Document', 'ComboBox']);

export function appName(w: WindowFacts): string {
  const known: Record<string, string> = {
    chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox', winword: 'Word', notepad: 'Блокнот', excel: 'Excel',
    powerpnt: 'PowerPoint', onenote: 'OneNote', telegram: 'Telegram', code: 'VS Code', explorer: 'Проводник',
  };
  const p = w.process.toLowerCase();
  return known[p] ?? (w.process || 'приложение');
}

export function assessTarget(s: Snapshot | null, ownPid: number): TargetView {
  if (!s) return { status: 'unknown', label: 'Поле не выбрано', reason: 'Нажмите горячую клавишу, находясь в нужном поле', hasContent: false, hasSelection: null };
  const app = appName(s.window);
  if (s.window.pid === ownPid) return { status: 'own_window', label: 'FloatAI', reason: 'Это окно самого FloatAI', hasContent: false, hasSelection: null };
  const e = s.element;
  if (s.window.elevated === true) {
    return { status: 'elevated', label: app, reason: 'Окно запущено от имени администратора: Windows не разрешает вводить в него текст', hasContent: false, hasSelection: null };
  }
  if (!e || e.inForeground === false) {
    return { status: 'unknown', label: app, reason: 'Приложение не сообщает, какое поле активно', hasContent: false, hasSelection: null };
  }
  const name = e.name ? ` · «${e.name.slice(0, 40)}»` : '';
  const label = `${app}${name}`;
  const hasContent = (e.valueLength ?? 0) > 0;
  const hasSelection = e.selectionLength === undefined || e.selectionLength === null ? null : e.selectionLength > 0;
  if (e.isPassword) return { status: 'password', label, reason: 'Это поле пароля: FloatAI в него не вставляет', hasContent, hasSelection };
  if (!e.isEnabled) return { status: 'read_only', label, reason: 'Поле недоступно для ввода', hasContent, hasSelection };
  if (e.hasValue && e.isReadOnly === true) return { status: 'read_only', label, reason: 'Поле только для чтения', hasContent, hasSelection };
  const editable = (e.hasValue && e.isReadOnly === false) || (EDIT_TYPES.has(e.controlType) && e.hasText && e.isKeyboardFocusable);
  if (!editable) return { status: 'not_editable', label, reason: 'В момент вызова был активен не редактируемый элемент', hasContent, hasSelection };
  return { status: 'editable', label: `${app} · ${e.name ? `«${e.name.slice(0, 40)}»` : e.localizedControlType || 'поле'}`, hasContent, hasSelection };
}

/** Typing never sends Enter. Text with line breaks or long text goes through the clipboard and Ctrl+V. */
export function insertMode(text: string): 'type' | 'paste' {
  return /[\r\n]/.test(text) || text.length > 1500 ? 'paste' : 'type';
}

export type InsertOutcome =
  | 'inserted'
  | 'window_gone'
  | 'focus_failed'
  | 'field_changed'
  | 'field_unknown'
  | 'content_changed'
  | 'password'
  | 'read_only'
  | 'has_selection'
  | 'selection_unknown'
  | 'modifiers_held'
  | 'clipboard_unrestorable'
  | 'input_blocked'
  | 'clipboard_busy'
  | 'no_target'
  | 'not_editable'
  | 'helper_unavailable';

export function insertMessage(outcome: InsertOutcome): string {
  switch (outcome) {
    case 'inserted':
      return 'Ответ вставлен';
    case 'window_gone':
      return 'Окно, в котором было поле, закрыто или заменено. Ответ остался здесь';
    case 'focus_failed':
      return 'Не удалось вернуться в окно с полем. Ответ остался здесь — скопируйте его';
    case 'field_changed':
      return 'В том окне сейчас активно другое поле. Ответ остался здесь: выберите поле заново';
    case 'field_unknown':
      return 'Приложение не сообщило, какое поле активно. Ответ остался здесь';
    case 'content_changed':
      return 'Текст в поле изменился после запроса. Ответ не вставлен, чтобы не испортить ваш ввод';
    case 'password':
      return 'Это поле пароля: FloatAI в него не вставляет';
    case 'read_only':
      return 'Поле только для чтения';
    case 'has_selection':
      return 'В поле выделен текст. Вставка заменила бы его — подтвердите замену';
    case 'selection_unknown':
      return 'Приложение не сообщает, выделен ли текст в поле. Подтвердите вставку';
    case 'modifiers_held':
      return 'Отпустите клавиши Ctrl, Alt, Shift и Win и повторите';
    case 'clipboard_unrestorable':
      return 'В буфере обмена данные, которые FloatAI не сможет вернуть. Подтвердите вставку или скопируйте ответ вручную';
    case 'input_blocked':
      return 'Windows не дал ввести текст: окно, вероятно, запущено от имени администратора';
    case 'clipboard_busy':
      return 'Буфер обмена занят другой программой. Повторите';
    case 'no_target':
      return 'Поле не выбрано. Встаньте в поле и нажмите горячую клавишу FloatAI';
    case 'not_editable':
      return 'Выбранный элемент не редактируемый';
    case 'helper_unavailable':
      return 'Системный помощник FloatAI не запущен';
  }
}

export type SelectionStatus = 'ok' | 'copy_failed' | 'no_text' | 'clipboard_changed' | 'clipboard_unrestorable' | 'modifiers_held' | 'window_changed' | 'password' | 'unsupported' | 'empty' | 'own_window' | 'disabled' | 'helper_unavailable' | 'elevated';

export function selectionMessage(status: SelectionStatus, app: string): string {
  switch (status) {
    case 'ok':
      return 'Текст получен';
    case 'empty':
      return `В ${app} ничего не выделено`;
    case 'copy_failed':
      return `${app} не скопировал выделение. Скопируйте текст сами (Ctrl+C) и вставьте его сюда`;
    case 'no_text':
      return `${app} скопировал не текст (например, картинку). Используйте снимок области`;
    case 'clipboard_changed':
      return 'Буфер обмена изменился во время копирования. Повторите';
    case 'clipboard_unrestorable':
      return 'В буфере обмена данные, которые FloatAI не сможет вернуть после копирования. Скопируйте выделение сами (Ctrl+C) и вставьте сюда';
    case 'modifiers_held':
      return 'Отпустите клавиши горячего сочетания и повторите';
    case 'window_changed':
      return 'Активное окно сменилось. Повторите';
    case 'password':
      return 'Выделение в поле пароля не читается';
    case 'unsupported':
      return `${app} не отдаёт выделенный текст через специальные возможности Windows. Скопируйте его (Ctrl+C) и вставьте сюда`;
    case 'own_window':
      return 'Выделите текст в другом окне';
    case 'disabled':
      return `${app} не отдаёт выделение через специальные возможности, а копирование через Ctrl+C выключено в настройках`;
    case 'helper_unavailable':
      return 'Системный помощник FloatAI не запущен';
    case 'elevated':
      return 'Окно запущено от имени администратора: FloatAI не может читать из него';
  }
}
