import type { FloatApi } from '../shared/ipc';

declare global {
  interface Window {
    floatai: FloatApi;
  }
}

export const api: FloatApi = window.floatai;

export function newId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
}
