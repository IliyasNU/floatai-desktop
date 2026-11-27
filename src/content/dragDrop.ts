import { MATCH_SPEC_HEADER, type Match, type MatchItem, type MatchSlot, type MatchSpec } from '../shared/answerReply';
import { extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import { sameSelectedImages } from './selectionImages';

/**
 * Moodle drag-and-drop questions. Moodle marks the question type on `.que`. Only "Drag and drop into text" (ddwtos)
 * is filled: its places sit in the question text, so the model can read what each place is for.
 *
 * ddwtos markup after its widget starts (question/type/ddwtos, checked on Moodle 4.5):
 * - a place: `span.drop.place{N}.group{G}` inside `.qtext`, focusable unless the question is read-only;
 * - its saved answer: `input[type=hidden].placeinput.place{N}`, the choice number or "0" for empty. Moodle saves this value;
 * - an item: `span.draghome.choice{K}.group{G}`, `.infinite` if it can go into several places. The widget adds an invisible
 *   `.dragplaceholder` copy of each item at home and marks the movable ones `.unplaced` or `.placed.inplace{N}`.
 * The widget's own keyboard support fills a focused place: Space and the arrow keys put the next or previous free item of
 * its group there, moving the hidden value and the item together. FloatAI uses only that, so Moodle sees a normal answer.
 */
const UNSUPPORTED: Record<string, string> = {
  ddimageortext: 'Перетаскивание на изображение',
  ddmarker: 'Перетаскивание маркеров',
  ordering: 'Упорядочивание',
};

/** The drag-and-drop type of a Moodle question: `ddwtos`, another known type, or null for other questions. */
export function dragDropType(question: Element): string | null {
  if (question.classList.contains('ddwtos')) return 'ddwtos';
  const known = Object.keys(UNSUPPORTED).find((type) => question.classList.contains(type));
  if (known) return known;
  // A plugin of another type that still drags things: say so instead of looking for fields.
  return question.querySelector('[draggable="true"], .draghome, .dragitem, .dropzone') ? 'other' : null;
}

export function unsupportedDragDrop(type: string): string {
  const name = UNSUPPORTED[type];
  return name
    ? `FloatAI не заполняет вопросы типа «${name}». Ответьте вручную`
    : 'FloatAI не знает этот тип перетаскивания. Ответьте вручную';
}

export interface DdwtosSlot extends MatchSlot {
  place: number;
  drop: HTMLElement;
  input: HTMLInputElement;
}

export interface DdwtosItem extends MatchItem {
  choice: number;
}

export interface DdwtosQuestion {
  question: Element;
  slots: DdwtosSlot[];
  items: DdwtosItem[];
  /** The question text with [S1]-style labels, then the JSON description, as sent to the provider. */
  text: string;
  images: SelectedImage[];
  hiddenExcluded: boolean;
}

const suffix = (el: Element, prefix: string): number | null => {
  for (const name of el.classList) {
    const match = new RegExp(`^${prefix}(\\d+)$`).exec(name);
    if (match) return Number(match[1]);
  }
  return null;
};

const itemText = (el: Element): string =>
  normalizeExtracted((el.textContent ?? '').replace(/‑/g, '-')).replace(/\s+/g, ' ');

const slotLabel = (place: number): string => `[S${place}]`;

/** The places, items and saved answers of one ddwtos question, or why FloatAI cannot fill it. */
export function readDdwtos(question: Element, host: HTMLElement): DdwtosQuestion | { error: string } {
  if (question.classList.contains('qtype_ddwtos-readonly')) return { error: 'Вопрос открыт только для просмотра' };
  const qtext = question.querySelector('.qtext');
  if (!qtext) return { error: 'Не найден текст вопроса' };
  const drops = Array.from(qtext.querySelectorAll<HTMLElement>('span.drop'));
  if (!drops.length) return { error: 'В вопросе нет мест для перетаскивания' };
  if (drops.some((drop) => drop.classList.contains('readonly') || !drop.hasAttribute('tabindex'))) {
    return { error: 'Вопрос открыт только для просмотра' };
  }

  // The widget has started once every movable item is marked placed or unplaced next to its placeholder.
  const all = Array.from(question.querySelectorAll<HTMLElement>('span.draghome'));
  const homes = all.filter((el) => el.classList.contains('dragplaceholder'));
  const movable = all.filter((el) => !el.classList.contains('dragplaceholder'));
  if (!homes.length || !movable.length || movable.some((el) => !el.matches('.placed, .unplaced'))) {
    return { error: 'Виджет перетаскивания Moodle ещё не загрузился. Подождите и попробуйте снова' };
  }

  const byKey = new Map<string, { group: number; choice: number; text: string; reusable: boolean }>();
  for (const el of movable) {
    const group = suffix(el, 'group');
    const choice = suffix(el, 'choice');
    if (group === null || choice === null) return { error: 'Не удалось прочитать элементы вопроса' };
    const key = `${group}:${choice}`;
    const text = itemText(el);
    const seen = byKey.get(key);
    if (seen && seen.text !== text) return { error: 'Не удалось прочитать элементы вопроса' };
    byKey.set(key, { group, choice, text, reusable: !!seen?.reusable || el.classList.contains('infinite') });
  }
  const sorted = [...byKey.values()].sort((a, b) => a.group - b.group || a.choice - b.choice);
  if (sorted.some(({ text }) => !text)) return { error: 'У элемента нет текста. Ответьте вручную' };
  const items: DdwtosItem[] = sorted.map((item, index) => ({ id: `I${index + 1}`, ...item }));
  const itemOf = (group: number, choice: number): DdwtosItem | undefined =>
    items.find((item) => item.group === group && item.choice === choice);

  const slots: DdwtosSlot[] = [];
  for (const drop of drops) {
    const place = suffix(drop, 'place');
    const group = suffix(drop, 'group');
    if (place === null || group === null || slots.some((slot) => slot.place === place)) {
      return { error: 'Не удалось прочитать места вопроса' };
    }
    const inputs = Array.from(question.querySelectorAll<HTMLInputElement>(`input.placeinput.place${place}`));
    const input = inputs[0];
    if (inputs.length !== 1 || !input || input.type !== 'hidden' || !input.name) return { error: 'Не найдено поле ответа места' };
    const value = input.value || '0';
    let filled: string | undefined;
    if (value !== '0') {
      filled = /^\d+$/.test(value) ? itemOf(group, Number(value))?.id : undefined;
      if (!filled) return { error: 'В месте стоит неизвестный элемент. Ответьте вручную' };
    }
    if (!items.some((item) => item.group === group)) return { error: 'Для места нет подходящих элементов' };
    slots.push({ id: `S${place}`, place, group, filled, drop, input });
  }
  if (slots.every((slot) => slot.filled)) return { error: 'Все места уже заполнены. Измените ответ вручную' };

  const range = document.createRange();
  range.selectNodeContents(qtext);
  const skip = (el: Element): boolean => el === host || el.matches('input, textarea, select, button, [hidden], [inert], [aria-hidden="true"]');
  const plain = extractSelectedContent(range, skip, 1, (el) => (el.matches('span.drop, span.draghome') ? '' : null));
  if (/\[S\d+\]/.test(plain.text)) return { error: 'В тексте вопроса уже есть метки вида [S1]. Ответьте вручную' };
  const content = extractSelectedContent(range, skip, 1, (el) => {
    if (el.matches('span.drop')) {
      const place = suffix(el, 'place');
      return place === null ? '' : slotLabel(place);
    }
    return el.matches('span.draghome') ? '' : null;
  });
  const condition = normalizeExtracted(content.text);
  const spec: MatchSpec = {
    slots: slots.map(({ id, group, filled }) => (filled ? { id, group, filled } : { id, group })),
    items: items.map(({ id, group, text, reusable }) => ({ id, group, text, reusable })),
  };
  return {
    question,
    slots,
    items,
    text: `${condition}\n\n${MATCH_SPEC_HEADER}\n${JSON.stringify(spec)}`,
    images: content.images,
    hiddenExcluded: content.hiddenExcluded,
  };
}

/** The question, its items and every saved answer are as they were when FloatAI read it. */
export function sameDdwtos(saved: DdwtosQuestion, current: DdwtosQuestion): boolean {
  return saved.question === current.question && saved.text === current.text && sameSelectedImages(saved.images, current.images) &&
    saved.slots.length === current.slots.length &&
    saved.slots.every((slot, index) => {
      const now = current.slots[index];
      return !!now && now.drop === slot.drop && now.input === slot.input && now.input.value === slot.input.value && now.filled === slot.filled;
    });
}

const KEYS = {
  next: { key: ' ', code: 'Space', keyCode: 32 },
  previous: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
} as const;

/** The widget reads `keyCode`. The extension's event reaches the page's listeners, which run in the page itself. */
function press(drop: HTMLElement, key: keyof typeof KEYS): void {
  const { key: name, code, keyCode } = KEYS[key];
  drop.dispatchEvent(new KeyboardEvent('keydown', { key: name, code, keyCode, which: keyCode, bubbles: true, cancelable: true }));
}

/** An item moves in about 200 ms. A background tab runs timers once a second, so allow several seconds. */
const SETTLE_MS = 5000;

/** Waits until the widget has finished moving items: its keyboard handler ignores keys while an item is in flight. */
async function settled(question: Element, signal: AbortSignal): Promise<boolean> {
  const started = performance.now();
  while (performance.now() - started < SETTLE_MS) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    if (signal.aborted || !question.isConnected) return false;
    if (!question.querySelector('span.draghome.beingdragged')) return true;
  }
  return false;
}

/** Choice numbers of the group that have a free item, in order. */
function freeChoices(question: Element, group: number): number[] {
  const choices = Array.from(question.querySelectorAll(`span.draghome.group${group}.unplaced:not(.dragplaceholder)`))
    .map((el) => suffix(el, 'choice'))
    .filter((choice): choice is number => choice !== null);
  return [...new Set(choices)].sort((a, b) => a - b);
}

export type ApplyResult = { ok: true } | { ok: false; message: string };

/**
 * Puts each item into its place with the widget's keyboard support, one place at a time, then checks what Moodle will
 * save. Stops at the first surprise. `signal` aborts when the user touches the question meanwhile.
 */
export async function applyDdwtos(saved: DdwtosQuestion, matches: Match[], host: HTMLElement, signal: AbortSignal): Promise<ApplyResult> {
  const current = saved.question.isConnected ? readDdwtos(saved.question, host) : null;
  if (!current || 'error' in current || !sameDdwtos(saved, current)) return { ok: false, message: 'Вопрос или ответ на странице изменился' };
  const plan = matches.map(({ slot, item }) => ({
    slot: current.slots.find(({ id }) => id === slot),
    item: current.items.find(({ id }) => id === item),
  }));
  for (const { slot, item } of plan) {
    if (!slot || !item || slot.filled || slot.group !== item.group) return { ok: false, message: 'Соответствие не подходит к вопросу' };
  }
  const untouched = current.slots.filter((slot) => !plan.some((step) => step.slot === slot)).map((slot) => [slot.input, slot.input.value] as const);

  for (const step of plan) {
    const slot = step.slot!;
    const item = step.item!;
    const free = freeChoices(saved.question, item.group);
    const index = free.indexOf(item.choice);
    if (index < 0) return { ok: false, message: 'Элемент уже использован в другом месте' };
    // From an empty place, Space walks the free items upwards and ArrowUp walks them downwards. Take the shorter way.
    const forward = index + 1 <= free.length - index;
    const presses = forward ? index + 1 : free.length - index;
    for (let i = 0; i < presses; i++) {
      if (signal.aborted) return { ok: false, message: 'Ответ изменён вручную' };
      const before = slot.input.value;
      press(slot.drop, forward ? 'next' : 'previous');
      if (slot.input.value === before) return { ok: false, message: 'Виджет Moodle не принял ввод' };
      if (!(await settled(saved.question, signal))) {
        return { ok: false, message: signal.aborted ? 'Ответ изменён вручную' : 'Виджет Moodle не закончил перемещение' };
      }
    }
    if (slot.input.value !== String(item.choice)) return { ok: false, message: 'Виджет Moodle поставил другой элемент' };
  }

  const placed = plan.every(({ slot, item }) => slot!.input.value === String(item!.choice) &&
    !!saved.question.querySelector(`span.draghome.inplace${slot!.place}.choice${item!.choice}.group${item!.group}`));
  if (!placed) return { ok: false, message: 'Moodle не сохранил расстановку' };
  if (untouched.some(([input, value]) => input.value !== value)) return { ok: false, message: 'Ответ изменён вручную' };
  return { ok: true };
}
