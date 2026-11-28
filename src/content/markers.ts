import { MARKER_SPEC_HEADER, parseMarkers, type MarkerPlacement, type MarkerSpec } from '../shared/markerReply';
import { imageMarker } from '../shared/selectionImage';
import { extractSelectedContent, normalizeExtracted, type SelectedImage } from './extract';
import { HIDDEN, isVisible, QUESTION_CHROME, sameElements, type ReadError } from './listControls';
import { sameSelectedImages } from './selectionImages';

interface Marker {
  id: string; choice: number; input: HTMLInputElement; name: string;
  label: Element; text: string; maxCount: number; limitClass: string;
  form: HTMLFormElement | null;
}
export interface MarkerQuestion {
  question: Element; background: HTMLImageElement; source: string; natural: string;
  markers: Marker[]; spec: MarkerSpec; text: string; images: SelectedImage[]; hiddenExcluded: boolean; url: string;
  condition: Element; conditionSnapshot: string;
}
const suffix = (e: Element, prefix: string): number | null => {
  const match = [...e.classList].map((c) => new RegExp(`^${prefix}(\\d+)$`).exec(c)).find(Boolean);
  return match ? Number(match[1]) : null;
};
const labelText = (e: Element): string => normalizeExtracted(e.textContent ?? '').replace(/\s+/g, ' ');

/** Only current response fields are read. Grading-region shapes/coordinates and AMD config are never inspected. */
export function readMarkers(question: Element, host: HTMLElement, allowFilled = false): MarkerQuestion | ReadError {
  const bad = (error = 'Не удалось прочитать виджет маркеров. Ответьте вручную'): ReadError => ({ error });
  if (!question.matches('.que.ddmarker') || question.querySelector('.que') || question.parentElement?.closest('.que') ||
    document.body.id === 'page-mod-quiz-review' || question.matches('.qtype_ddmarker-readonly') || question.querySelector('.droparea.readonly')) return bad('Вопрос открыт только для просмотра');
  const backgrounds = question.querySelectorAll<HTMLImageElement>('.droparea img.dropbackground');
  const background = backgrounds[0], conditions = question.querySelectorAll('.qtext');
  if (conditions.length !== 1 || backgrounds.length !== 1 || !background || !background.complete || !background.naturalWidth ||
    !background.naturalHeight || !isVisible(background) || !background.clientWidth || !background.clientHeight) return bad('Изображение ещё не загрузилось');
  const fields = Array.from(question.querySelectorAll<HTMLInputElement>('.ddform input.choices'));
  if (!fields.length || fields.length > 6 || fields.some((c) => c.type !== 'hidden' || !/^q[^:]+:\d+_c\d+$/.test(c.name))) return bad();
  if (!allowFilled && fields.some((c) => c.value !== '')) return bad('В вопросе уже стоят маркеры. Продолжите вручную');
  const markers: Marker[] = [];
  for (const input of fields) {
    const choice = suffix(input, 'choice'), limit = suffix(input, 'noofdrags');
    if (!choice || choice > 99 || limit === null || markers.some((m) => m.choice === choice) || !input.name.endsWith(`_c${choice}`) ||
      input.matches(':disabled') || input.form !== question.closest('form')) return bad();
    const candidates = Array.from(question.querySelectorAll<HTMLElement>(`.draghomes span.marker.choice${choice}:not(.dragplaceholder),.droparea span.marker.choice${choice}`))
      .filter((e) => isVisible(e) && e.hasAttribute('tabindex'));
    const label = candidates[0]?.querySelector('.markertext');
    if (!label || !question.querySelector(`.draghomes .marker.choice${choice}.dragplaceholder`)) return bad('Виджет маркеров ещё не загрузился');
    const text = labelText(label);
    if (!text || candidates.some((c) => labelText(c.querySelector('.markertext') ?? c) !== text) || markers.some((m) => m.text.toLocaleLowerCase() === text.toLocaleLowerCase())) return bad();
    const maxCount = input.classList.contains('infinite') ? 3 : Math.min(limit, 8);
    if (maxCount < 1) return bad();
    markers.push({ id: `M${markers.length + 1}`, choice, input, name: input.name, label, text, maxCount, limitClass: `noofdrags${limit}`, form: input.form });
  }
  const range = document.createRange(); range.selectNodeContents(conditions[0]!);
  const content = extractSelectedContent(range, (e) => e === host || e.matches(`${HIDDEN},${QUESTION_CHROME},input,select,textarea,button,.accesshide,.sr-only`));
  if (content.text.includes(MARKER_SPEC_HEADER)) return bad();
  const images = [...content.images, { element: background, source: background.currentSrc || background.src }];
  const spec = { markers: markers.map(({ id, text, maxCount }) => ({ id, text, maxCount })) };
  return { question, background, source: background.currentSrc || background.src, natural: `${background.naturalWidth}:${background.naturalHeight}`,
    markers, spec, images, hiddenExcluded: content.hiddenExcluded, url: location.href,
    condition: conditions[0]!, conditionSnapshot: new XMLSerializer().serializeToString(conditions[0]!),
    text: `${normalizeExtracted(content.text)}\nФоновое изображение: ${imageMarker(images.length)}.\n${MARKER_SPEC_HEADER}\n${JSON.stringify(spec)}` };
}

function pointsOf(raw: string): { x: number; y: number }[] | null {
  if (!raw) return [];
  if (raw.split(';').length > 8) return null;
  const result: { x: number; y: number }[] = [];
  for (const pair of raw.split(';')) {
    const values = pair.split(',');
    if (values.length !== 2 || values.some((v) => !/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(v))) return null;
    const x = Number(values[0]), y = Number(values[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    result.push({ x, y });
  }
  return result;
}

/** Move the widget's visible marker with its arrow-key contract; never write CSS positions or response values. */
export async function applyMarkers(saved: MarkerQuestion, placements: MarkerPlacement[], host: HTMLElement, signal: AbortSignal): Promise<{ ok: true } | { ok: false; message: string }> {
  const parsed = parseMarkers(JSON.stringify({ placements }), saved.spec);
  const now = saved.question.isConnected ? readMarkers(saved.question, host) : null;
  if (!parsed.ok || !now || 'error' in now || now.text !== saved.text || now.background !== saved.background ||
    !sameSelectedImages(now.images, saved.images) || !sameElements(now.markers.map((m) => m.input), saved.markers.map((m) => m.input))) {
    return { ok: false, message: 'Вопрос, маркеры или ответ изменились' };
  }
  const expected = new Map(saved.markers.map((m) => [m.input, m.input.value]));
  const width = saved.background.clientWidth, height = saved.background.clientHeight;
  const ratio = width / saved.background.naturalWidth;
  if (Math.abs(ratio - height / saved.background.naturalHeight) > 0.02) return { ok: false, message: 'Неподдерживаемый масштаб изображения' };
  let done = 0, keys = 0;
  const deadline = performance.now() + 20_000;
  const fail = (): { ok: false; message: string } => ({ ok: false, message: `Размещение прервано после ${done} точек. Проверьте маркеры` });
  const valid = (): boolean => performance.now() < deadline && !signal.aborted && location.href === saved.url && document.visibilityState === 'visible' &&
    saved.question.isConnected && !saved.question.querySelector('.droparea.readonly') && saved.background.isConnected &&
    saved.question.querySelector('.qtext') === saved.condition && new XMLSerializer().serializeToString(saved.condition) === saved.conditionSnapshot &&
    (saved.background.currentSrc || saved.background.src) === saved.source && `${saved.background.naturalWidth}:${saved.background.naturalHeight}` === saved.natural &&
    saved.background.clientWidth === width && saved.background.clientHeight === height && saved.markers.every((m) => m.input.isConnected &&
      m.input.name === m.name && m.input.form === m.form && !m.input.matches(':disabled') && m.input.value === expected.get(m.input) && m.input.classList.contains(m.limitClass) &&
      m.label.isConnected && labelText(m.label) === m.text);
  for (const placement of parsed.value) {
    const marker = saved.markers.find((m) => m.id === placement.markerId)!;
    const kept: { x: number; y: number }[] = [];
    for (const point of placement.points) {
      const drag = Array.from(saved.question.querySelectorAll<HTMLElement>(`.draghomes span.marker.choice${marker.choice}.unneeded:not(.dragplaceholder)`)).find(isVisible);
      if (!drag || !valid()) return fail();
      let moves = 0;
      while (true) {
        if (!valid() || !drag.isConnected || keys >= 12000 || moves >= 2000) return fail();
        const bg = saved.background.getBoundingClientRect(), r = drag.getBoundingClientRect();
        const dx = bg.left + 1 + point.x * saved.background.naturalWidth * ratio - r.left;
        const dy = bg.top + 1 + point.y * saved.background.naturalHeight * ratio - r.top;
        if (Math.abs(dx) <= 0.6 && Math.abs(dy) <= 0.6) break;
        const horizontal = Math.abs(dx) > Math.abs(dy);
        const key = horizontal ? dx > 0 ? 'ArrowRight' : 'ArrowLeft' : dy > 0 ? 'ArrowDown' : 'ArrowUp';
        const keyCode = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[key];
        drag.focus();
        drag.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true }));
        const after = drag.getBoundingClientRect();
        if (Math.abs(after.left - r.left) + Math.abs(after.top - r.top) < 0.1) return fail();
        const coords = pointsOf(marker.input.value);
        if (!coords || coords.length < kept.length || coords.length > kept.length + 1 ||
          kept.some((p, i) => Math.abs(p.x - coords[i]!.x) > 0.5 || Math.abs(p.y - coords[i]!.y) > 0.5)) return fail();
        expected.set(marker.input, marker.input.value);
        keys++; moves++;
        if (keys % 20 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const coords = pointsOf(marker.input.value);
      const actual = coords?.at(-1), tolerance = Math.max(2, 2 / ratio);
      if (!coords || coords.length !== kept.length + 1 || !actual ||
        Math.abs(actual.x - point.x * saved.background.naturalWidth) > tolerance ||
        Math.abs(actual.y - point.y * saved.background.naturalHeight) > tolerance) return fail();
      kept.push(actual); done++;
    }
  }
  return valid() ? { ok: true } : fail();
}
