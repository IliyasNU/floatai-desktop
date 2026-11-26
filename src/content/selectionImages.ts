import { MAX_SELECTION_IMAGE_CHARS, MAX_SELECTION_IMAGES } from '../shared/constants';
import type { SelectedImage } from './extract';

export function sameSelectedImages(current: SelectedImage[], saved: SelectedImage[]): boolean {
  return current.length === saved.length && current.every(({ element, source }, index) =>
    element === saved[index]?.element && source === saved[index]?.source,
  );
}

function encodeImage(image: HTMLImageElement, budget: number): string | null {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const size = Math.max(image.naturalWidth, image.naturalHeight);
  let side = Math.min(size, 1400);
  do {
    const scale = side / size;
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/webp', 0.9);
    if (dataUrl.startsWith('data:image/webp;base64,') && dataUrl.length <= budget) return dataUrl;
    side = Math.floor(side * 0.7);
  } while (side >= 256);
  return null;
}

export function encodeSelectedImages(images: SelectedImage[]): { data: string[] } | { error: string } {
  if (images.length > MAX_SELECTION_IMAGES) return { error: `Выделите до ${MAX_SELECTION_IMAGES} изображений за раз` };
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
      if (!url) return { error: `Изображение ${number} не помещается в запрос. Выделите меньше изображений` };
      data.push(url);
    } catch {
      return { error: `Сайт ограничивает чтение изображения ${number}. Выберите другое выделение` };
    }
  }
  return { data };
}
