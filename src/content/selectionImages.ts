import { MAX_SELECTION_IMAGE_CHARS, MAX_SELECTION_IMAGES } from '../shared/constants';
import type { SelectedImage } from './extract';

export function sameSelectedImages(current: SelectedImage[], saved: SelectedImage[]): boolean {
  return current.length === saved.length && current.every(({ element, source }, index) =>
    element === saved[index]?.element && source === saved[index]?.source,
  );
}

/** The colors behind `element` on the page, nearest last. The browser draws the page itself on white. */
function backgroundLayers(element: Element): string[] {
  const layers: string[] = [];
  for (let node: Element | null = element.parentElement; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor;
    if (color && color !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(color)) layers.unshift(color);
    if (/^rgb\(/.test(color)) break;
  }
  return ['#fff', ...layers];
}

function encodeImage(image: HTMLImageElement, budget: number): string | null {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // A transparent picture goes on the background it has on the page. Otherwise a provider may show it on black,
  // and a black icon or drawing disappears.
  const background = backgroundLayers(image);
  const size = Math.max(image.naturalWidth, image.naturalHeight);
  let side = Math.min(size, 1400);
  do {
    const scale = side / size;
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    for (const color of background) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/webp', 0.9);
    if (dataUrl.startsWith('data:image/webp;base64,') && dataUrl.length <= budget) return dataUrl;
    side = Math.floor(side * 0.7);
  } while (side >= 256);
  return null;
}

/**
 * `selection`: images the user selected, so a smaller selection helps.
 * `question`: every image of one question, which FloatAI collects itself, so only a manual answer helps.
 */
export type ImageSource = 'selection' | 'question';

export function encodeSelectedImages(images: SelectedImage[], source: ImageSource = 'selection'): { data: string[] } | { error: string } {
  const question = source === 'question';
  if (images.length > MAX_SELECTION_IMAGES) {
    return { error: question ? `В вопросе больше ${MAX_SELECTION_IMAGES} изображений. Ответьте на него вручную` : `Выделите до ${MAX_SELECTION_IMAGES} изображений за раз` };
  }
  if (!images.length) return { data: [] };
  const data: string[] = [];
  const budget = Math.floor(MAX_SELECTION_IMAGE_CHARS / images.length);
  for (const [index, { element }] of images.entries()) {
    const number = index + 1;
    if (!element.complete || !element.naturalWidth || !element.naturalHeight) {
      return { error: `Изображение ${number} ещё не загрузилось. Попробуйте снова` };
    }
    try {
      const url = encodeImage(element, budget);
      if (!url) {
        return { error: `Изображение ${number} не помещается в запрос. ${question ? 'Ответьте на этот вопрос вручную' : 'Выделите меньше изображений'}` };
      }
      data.push(url);
    } catch {
      // The browser does not let a page read an image from another site unless that site allows it.
      return {
        error: question
          ? `Сайт не даёт прочитать изображение ${number}. Ответьте на этот вопрос вручную`
          : `Сайт ограничивает чтение изображения ${number}. Выберите другое выделение`,
      };
    }
  }
  return { data };
}
