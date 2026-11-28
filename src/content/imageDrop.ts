import { MATCH_SPEC_HEADER, parseMatch, type Match, type MatchSpec } from '../shared/answerReply';
import { imageMarker } from '../shared/selectionImage';
import { extractSelectedContent, normalizeExtracted } from './extract';
import type { DdwtosItem, DdwtosQuestion, DdwtosSlot } from './dragDrop';
import { HIDDEN, isVisible, QUESTION_CHROME, sameElements, type ReadError } from './listControls';
import { sameSelectedImages } from './selectionImages';

export interface ImageDropQuestion extends DdwtosQuestion {
  background: HTMLImageElement;
  source: string;
  natural: string;
  positions: string;
  url: string;
  itemSignatures: string;
  conditionNode: Element;
  initialNodes: HTMLElement[];
}
const suffix = (e: Element, prefix: string): number | null => {
  const found = [...e.classList].map((s) => new RegExp(`^${prefix}(\\d+)$`).exec(s)).find(Boolean);
  return found ? Number(found[1]) : null;
};
const skip = (host: HTMLElement) => (e: Element): boolean => e === host || e.matches(`${HIDDEN},${QUESTION_CHROME},.accesshide,.sr-only,input,select,textarea,button`);

/** Read visible slots/rectangles only. Never inspect Moodle's AMD place configuration or grading mapping. */
export function readImageDrop(question: Element, host: HTMLElement, allowComplete = false): ImageDropQuestion | ReadError {
  const bad = (error = 'Не удалось прочитать перетаскивание на изображение. Ответьте вручную'): ReadError => ({ error });
  if (!question.matches('.que.ddimageortext') || question.querySelector('.que') || question.parentElement?.closest('.que') ||
    document.body.id === 'page-mod-quiz-review' || question.querySelector('.droparea.readonly,.draghomes.readonly')) return bad('Вопрос открыт только для просмотра');
  const backgrounds = question.querySelectorAll<HTMLImageElement>('.droparea img.dropbackground');
  const background = backgrounds[0];
  const conditions = question.querySelectorAll('.qtext');
  if (backgrounds.length !== 1 || !background || conditions.length !== 1 || !background.complete || !background.naturalWidth ||
    !background.naturalHeight || !isVisible(background)) return bad('Изображение или виджет ещё не загрузились');
  const rect = background.getBoundingClientRect();
  if (!rect.width || !rect.height) return bad();
  const range = document.createRange(); range.selectNodeContents(conditions[0]!);
  const condition = extractSelectedContent(range, skip(host));
  const images = [...condition.images, { element: background, source: background.currentSrc || background.src }];
  const backgroundNumber = images.length;
  const candidates = Array.from(question.querySelectorAll<HTMLElement>('.draghome:not(.dragplaceholder):not(.beingdragged)'))
    .filter((e) => e.matches('.unplaced,.placed') && isVisible(e));
  if (!candidates.length || !question.querySelector('.dragplaceholder')) return bad('Виджет ещё не загрузился');
  const byKey = new Map<string, DdwtosItem>();
  const signatures = new Map<string, string>();
  for (const node of candidates) {
    const group = suffix(node, 'group'), choice = suffix(node, 'choice');
    if (!group || !choice || choice > 99 || group > 99) return bad();
    const key = `${group}:${choice}`;
    const sources = node instanceof HTMLImageElement ? [node.currentSrc || node.src] : Array.from(node.querySelectorAll('img'), (i) => i.currentSrc || i.src);
    const signature = JSON.stringify([group, choice, node instanceof HTMLImageElement ? node.alt : node.textContent, sources, node.classList.contains('infinite')]);
    if (signatures.has(key) && signatures.get(key) !== signature) return bad();
    signatures.set(key, signature);
    if (byKey.has(key)) continue;
    let text: string;
    if (node instanceof HTMLImageElement) {
      if (!node.complete || !node.naturalWidth) return bad('Картинка варианта ещё не загрузилась');
      images.push({ element: node, source: node.currentSrc || node.src });
      text = `${node.alt} ${imageMarker(images.length)}`.trim();
    } else {
      range.selectNodeContents(node);
      const item = extractSelectedContent(range, skip(host), images.length + 1);
      images.push(...item.images);
      text = normalizeExtracted(item.text);
    }
    if (!text) return bad('У элемента нет доступного текста или изображения');
    byKey.set(key, { id: '', group, choice, text, reusable: node.classList.contains('infinite') });
  }
  const items = [...byKey.values()].sort((a, b) => a.group - b.group || a.choice - b.choice).map((i, n) => ({ ...i, id: `I${n + 1}` }));
  if (items.length > 60) return bad();
  const drops = Array.from(question.querySelectorAll<HTMLElement>('.dropzones > .dropzone'));
  if (!drops.length || drops.length > 60 || drops.some((d) => !d.hasAttribute('tabindex'))) return bad();
  const slots: DdwtosSlot[] = [];
  const geometry: { id: string; x: number; y: number; width: number; height: number }[] = [];
  const round = (n: number): number => Math.round(n * 10000) / 10000;
  for (const drop of drops) {
    const place = suffix(drop, 'place'), group = suffix(drop, 'group');
    if (!place || place > 60 || !group || slots.some((s) => s.place === place)) return bad();
    const fields = Array.from(question.querySelectorAll<HTMLInputElement>(`input.placeinput.place${place}.group${group}`));
    const input = fields[0];
    if (fields.length !== 1 || !input || input.type !== 'hidden' || !/^q[^:]+:\d+_p\d+$/.test(input.name) ||
      !input.name.endsWith(`_p${place}`) || input.matches(':disabled') || input.form !== question.closest('form')) return bad();
    const filled = input.value && input.value !== '0' ? items.find((i) => i.group === group && String(i.choice) === input.value)?.id : undefined;
    if ((input.value && input.value !== '0' && !filled) || !items.some((i) => i.group === group)) return bad();
    const placed = Array.from(question.querySelectorAll<HTMLElement>(`.draghome.inplace${place}.group${group}:not(.dragplaceholder)`));
    if (filled ? placed.length !== 1 || suffix(placed[0]!, 'choice') !== Number(input.value) : placed.length !== 0) return bad();
    // The core widget hides a filled zone and displays the placed item at that same public location.
    const visible = isVisible(drop) ? drop : placed[0];
    if (!visible || !isVisible(visible)) return bad();
    const r = visible.getBoundingClientRect();
    const x = (r.left - rect.left) / rect.width, y = (r.top - rect.top) / rect.height;
    if (x < -0.02 || y < -0.02 || x > 1 || y > 1 || !r.width || !r.height) return bad();
    const id = `S${place}`;
    geometry.push({ id, x: round(x), y: round(y), width: round(r.width / rect.width), height: round(r.height / rect.height) });
    slots.push({ id, place, group, drop, input, ...(filled ? { filled } : {}) });
  }
  if (!allowComplete && slots.every((s) => s.filled)) return bad('Все места уже заполнены');
  const spec: MatchSpec = { slots: slots.map(({ id, group, filled }) => ({ id, group, ...(filled ? { filled } : {}) })),
    items: items.map(({ id, group, text, reusable }) => ({ id, group, text, reusable })) };
  const positions = JSON.stringify(geometry);
  if (condition.text.includes(MATCH_SPEC_HEADER) || /\[S\d+\]/.test(condition.text)) return bad();
  return { question, slots, items, images, hiddenExcluded: condition.hiddenExcluded, background, source: background.currentSrc || background.src,
    natural: `${background.naturalWidth}:${background.naturalHeight}`, positions, url: location.href,
    itemSignatures: JSON.stringify([...signatures].sort(([a], [b]) => a.localeCompare(b))), conditionNode: conditions[0]!, initialNodes: candidates,
    text: `${normalizeExtracted(condition.text)}\nФон: ${imageMarker(backgroundNumber)}. Места: ${positions}. ` +
      'Координаты x,y — левый верхний угол места на фоне, доли ширины и высоты от 0 до 1.\n' +
      `${MATCH_SPEC_HEADER}\n${JSON.stringify(spec)}` };
}

/** Native image-widget keyboard cycling updates the placed item and the response field together. */
export async function applyImageDrop(saved: ImageDropQuestion, matches: Match[], host: HTMLElement, signal: AbortSignal): Promise<{ ok: true } | { ok: false; message: string }> {
  const current = saved.question.isConnected ? readImageDrop(saved.question, host) : null;
  if (!current || 'error' in current || current.text !== saved.text || current.positions !== saved.positions ||
    current.source !== saved.source || current.natural !== saved.natural || current.background !== saved.background ||
    current.conditionNode !== saved.conditionNode || !sameElements(current.initialNodes, saved.initialNodes) ||
    !sameSelectedImages(current.images, saved.images) || !sameElements(current.slots.map((s) => s.drop), saved.slots.map((s) => s.drop)) ||
    !sameElements(current.slots.map((s) => s.input), saved.slots.map((s) => s.input))) return { ok: false, message: 'Вопрос или расстановка изменились' };
  const spec: MatchSpec = { slots: saved.slots, items: saved.items };
  const checked = parseMatch(JSON.stringify({ matches: Object.fromEntries(matches.map((m) => [m.slot, m.item])) }), spec);
  if (!checked.ok || new Set(matches.map((m) => m.slot)).size !== matches.length) return { ok: false, message: 'Ответ не подходит к местам' };
  const expected = new Map(saved.slots.map((s) => [s.input, s.input.value]));
  let done = 0;
  const fail = (): { ok: false; message: string } => ({ ok: false, message: `Расстановка прервана после ${done} мест. Проверьте ответ` });
  const valid = (): boolean => !signal.aborted && location.href === saved.url && document.visibilityState === 'visible' &&
    saved.question.isConnected && saved.background.isConnected && (saved.background.currentSrc || saved.background.src) === saved.source &&
    saved.slots.every((s) => s.drop.isConnected && s.input.isConnected && expected.get(s.input) === s.input.value);
  const same = (): boolean => {
    const now = valid() ? readImageDrop(saved.question, host, true) : null;
    if (!now || 'error' in now) return false;
    const before = JSON.parse(saved.positions) as { id: string; x: number; y: number }[];
    const after = JSON.parse(now.positions) as { id: string; x: number; y: number }[];
    const rect = saved.background.getBoundingClientRect();
    const sameLocations = before.length === after.length && before.every((p, i) => p.id === after[i]?.id &&
      Math.abs(p.x - after[i]!.x) <= 2 / rect.width && Math.abs(p.y - after[i]!.y) <= 2 / rect.height);
    return now.conditionNode === saved.conditionNode && now.itemSignatures === saved.itemSignatures && sameLocations &&
      now.natural === saved.natural && now.text.split('\nФон:')[0] === saved.text.split('\nФон:')[0] &&
      sameElements(now.slots.map((s) => s.drop), saved.slots.map((s) => s.drop)) &&
      sameElements(now.slots.map((s) => s.input), saved.slots.map((s) => s.input));
  };
  for (const match of checked.value) {
    if (!same()) return fail();
    const slot = saved.slots.find((s) => s.id === match.slot)!;
    const item = saved.items.find((i) => i.id === match.item)!;
    const free = [...new Set(Array.from(saved.question.querySelectorAll(`.draghome.group${item.group}.unplaced:not(.dragplaceholder)`))
      .map((e) => suffix(e, 'choice')).filter((n): n is number => n !== null))].sort((a, b) => a - b);
    const index = free.indexOf(item.choice);
    if (index < 0) return fail();
    const forward = index + 1 <= free.length - index;
    const presses = forward ? index + 1 : free.length - index;
    for (let i = 0; i < presses; i++) {
      if (!same()) return fail();
      const before = slot.input.value;
      const key = forward ? 'ArrowRight' : 'ArrowLeft', keyCode = forward ? 39 : 37;
      const target = isVisible(slot.drop) ? slot.drop : saved.question.querySelector<HTMLElement>(`.draghome.inplace${slot.place}.group${slot.group}`);
      if (!target || !isVisible(target)) return fail();
      target.focus();
      target.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true }));
      if (slot.input.value === before) return fail();
      expected.set(slot.input, slot.input.value);
      const start = performance.now();
      while (saved.question.querySelector('.draghome.beingdragged')) {
        if (performance.now() - start > 5000 || !valid()) return fail();
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      if (!same()) return fail();
    }
    if (slot.input.value !== String(item.choice) || !saved.question.querySelector(`.draghome.inplace${slot.place}.choice${item.choice}.group${item.group}`)) return fail();
    done++;
  }
  return same() ? { ok: true } : fail();
}
