import { ORDER_SPEC_HEADER, parseOrder, type OrderSpec } from '../shared/orderingReply';
import { extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import { HIDDEN, isVisible, QUESTION_CHROME, sameElements, type ReadError } from './listControls';
import { sameSelectedImages } from './selectionImages';

const touched = new WeakSet<Element>();
const applied = new WeakSet<Element>();
const fingerprint = (element: Element): string => new XMLSerializer().serializeToString(element);
/** Observe human widget interaction from injection onward, including move-and-move-back. */
export function watchOrderingEdits(): () => void {
  const listener = (e: Event): void => {
    if (!e.isTrusted || !(e.target instanceof Element)) return;
    const list = e.target.closest('.que.ordering .sortablelist');
    const q = list?.closest('.que.ordering');
    if (q) touched.add(q);
  };
  const events = ['pointerdown', 'keydown', 'click', 'input', 'change'];
  for (const type of events) document.addEventListener(type, listener, true);
  return () => { for (const type of events) document.removeEventListener(type, listener, true); };
}
interface Item { id: string; node: HTMLElement; content: Element; html: string; text: string; buttons: HTMLButtonElement[] }
export interface OrderingQuestion {
  question: Element; list: HTMLElement; response: HTMLInputElement; items: Item[];
  condition: string; conditionNode: Element; responseName: string; responseForm: HTMLFormElement | null;
  conditionImages: SelectedImage[]; text: string; images: SelectedImage[];
  hiddenExcluded: boolean; spec: OrderSpec;
}
const skip = (host: HTMLElement) => (e: Element): boolean => e === host ||
  e.matches(`${HIDDEN},${QUESTION_CHROME},.accesshide,.sr-only,input,select,textarea,button,.icon`);
function content(element: Element, host: HTMLElement, firstImage = 1, omitWidget = false) {
  const range = document.createRange(); range.selectNodeContents(element);
  return extractSelectedContent(range, skip(host), firstImage, omitWidget ? (e) => e.matches('.ablock,.answer.ordering') ? '' : null : undefined);
}

/** Known core 4.5 widget only; its opaque response keys stay local and never imply correct positions. */
export function readOrdering(question: Element, host: HTMLElement): OrderingQuestion | ReadError {
  const error = (text = 'Не удалось прочитать виджет Ordering. Ответьте вручную'): ReadError => ({ error: text });
  if (!question.matches('.que.ordering.notyetanswered') || document.body.id === 'page-mod-quiz-review') return error('Ordering уже сохранён или открыт только для просмотра');
  if (touched.has(question) || applied.has(question)) return error('Порядок уже изменён. Продолжите вручную');
  if (question.querySelector('.que') || question.parentElement?.closest('.que')) return error();
  if (Array.from(question.querySelectorAll('input:not([type="hidden"]),select,textarea,[contenteditable="true"]')).some((c) => !c.closest(QUESTION_CHROME))) return error();
  const conditions = question.querySelectorAll('.qtext');
  const lists = question.querySelectorAll<HTMLElement>('ul.sortablelist.active');
  const responses = Array.from(question.querySelectorAll<HTMLInputElement>('input[type="hidden"]'))
    .filter((c) => /^q[^:]+:\d+_response_\d+$/.test(c.name));
  const list = lists[0], response = responses[0];
  if (conditions.length !== 1 || lists.length !== 1 || responses.length !== 1 || !list || !response || !isVisible(list)) return error();
  const nodes = Array.from(list.children);
  if (nodes.length < 2 || nodes.length > 30 || nodes.some((n) => !(n instanceof HTMLElement) || !n.matches('li.sortableitem') || !isVisible(n) || !/^ordering_item_[a-f0-9]{32}$/.test(n.id)) ||
    new Set(nodes.map((n) => n.id)).size !== nodes.length || response.value !== nodes.map((n) => n.id).join(',')) return error();
  const condition = content(conditions[0]!, host, 1, true);
  const images = [...condition.images];
  const items: Item[] = [];
  for (const node of nodes as HTMLElement[]) {
    const bodies = node.querySelectorAll('[data-itemcontent]');
    const body = bodies[0];
    const buttons = Array.from(node.querySelectorAll<HTMLButtonElement>('button[data-action]'));
    if (bodies.length !== 1 || !body || buttons.some((b) => b.disabled) ||
      !buttons.some((b) => b.dataset.action === 'move-backward') || !buttons.some((b) => b.dataset.action === 'move-forward')) return error();
    const read = content(body, host, images.length + 1);
    const text = normalizeExtracted(read.text);
    if (!text) return error('Элемент Ordering не содержит доступного текста или изображения');
    images.push(...read.images);
    items.push({ id: `I${items.length + 1}`, node, content: body, html: fingerprint(body), text, buttons });
  }
  if (condition.text.includes(ORDER_SPEC_HEADER)) return error();
  const spec = { items: items.map(({ id, text }) => ({ id, text })) };
  return { question, list, response, items, condition: normalizeExtracted(condition.text), conditionNode: conditions[0]!,
    responseName: response.name, responseForm: response.form, conditionImages: condition.images,
    text: `${normalizeExtracted(condition.text)}\n\n${ORDER_SPEC_HEADER}\n${JSON.stringify(spec)}`, spec, images,
    hiddenExcluded: condition.hiddenExcluded };
}

/** Use the widget's own public move buttons; never reorder HTML or write its hidden response directly. */
export function applyOrdering(saved: OrderingQuestion, order: string[], host: HTMLElement): { ok: true } | { ok: false; message: string } {
  const parsed = parseOrder(JSON.stringify({ order }), saved.spec);
  if (!parsed.ok) return { ok: false, message: 'Ответ не задаёт порядок всех элементов' };
  let expected = saved.items.map((i) => i.node);
  const valid = (): boolean => {
    const condition = saved.question.querySelector('.qtext');
    if (!saved.question.isConnected || !saved.question.matches('.que.ordering.notyetanswered') || touched.has(saved.question) ||
      applied.has(saved.question) || !condition || condition !== saved.conditionNode || !saved.question.contains(saved.list) ||
      !saved.list.matches('ul.sortablelist.active') || !isVisible(saved.list) || !saved.question.contains(saved.response) ||
      saved.response.name !== saved.responseName || saved.response.type !== 'hidden' || saved.response.form !== saved.responseForm ||
      !sameElements(Array.from(saved.list.children), expected) || saved.response.value !== expected.map((n) => n.id).join(',')) return false;
    const now = content(condition, host, 1, true);
    return normalizeExtracted(now.text) === saved.condition && sameSelectedImages(now.images, saved.conditionImages) &&
      saved.items.every((i) => i.node.contains(i.content) && fingerprint(i.content) === i.html && i.buttons.every((b) => i.node.contains(b) && !b.matches(':disabled'))) &&
      saved.images.every(({ element, source }) => element.isConnected && isVisible(element) && (element.currentSrc || element.src) === source);
  };
  if (!valid()) return { ok: false, message: 'Порядок или вопрос изменился' };
  let moves = 0;
  const interrupted = (): { ok: false; message: string } => ({ ok: false, message: `Перестановка прервана после ${moves} перемещений. Проверьте порядок` });
  for (let index = 0; index < parsed.value.length; index++) {
    const item = saved.items.find((i) => i.id === parsed.value[index])!;
    while (expected.indexOf(item.node) > index) {
      if (!valid() || moves >= saved.items.length ** 2) return interrupted();
      const button = item.buttons.find((b) => b.dataset.action === 'move-backward' && isVisible(b));
      if (!button) return interrupted();
      const at = expected.indexOf(item.node);
      expected = [...expected];
      expected.splice(at, 1); expected.splice(at - 1, 0, item.node);
      button.click();
      moves++;
      if (!valid()) return interrupted();
    }
  }
  if (!valid()) return interrupted();
  applied.add(saved.question);
  return { ok: true };
}
