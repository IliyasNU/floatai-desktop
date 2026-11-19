import { PORT_NAME } from '../shared/constants';
import type { ClientCommand } from '../shared/messages';
import type { ServerEvent } from '../shared/types';

export interface PortHandlers {
  onEvent(e: ServerEvent): void;
  /** orphaned = расширение отключено, обновлено или перезагружено: этот скрипт больше не нужен. */
  onDisconnect(orphaned: boolean): void;
  hello(): ClientCommand;
}

const extensionAlive = (): boolean => {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
};

/**
 * Порт к worker. Открывается лениво: простаивающий worker засыпает, порт рвётся,
 * а следующее действие поднимает его заново (без постоянных пробуждений).
 */
export class PortClient {
  private port: chrome.runtime.Port | null = null;

  constructor(private readonly h: PortHandlers) {}

  get connected(): boolean {
    return this.port !== null;
  }

  ensure(): boolean {
    if (this.port) return true;
    if (!extensionAlive()) {
      this.h.onDisconnect(true);
      return false;
    }
    try {
      const p = chrome.runtime.connect({ name: PORT_NAME });
      p.onMessage.addListener((m: unknown) => this.h.onEvent(m as ServerEvent));
      p.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (this.port === p) this.port = null;
        this.h.onDisconnect(!extensionAlive());
      });
      this.port = p;
      p.postMessage(this.h.hello());
      return true;
    } catch {
      this.port = null;
      this.h.onDisconnect(!extensionAlive());
      return false;
    }
  }

  send(cmd: ClientCommand): boolean {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.ensure() || !this.port) return false;
      try {
        this.port.postMessage(cmd);
        return true;
      } catch {
        this.port = null; // порт закрылся между проверкой и отправкой — пробуем один раз заново
      }
    }
    return false;
  }

  disconnect(): void {
    const p = this.port;
    this.port = null;
    try {
      p?.disconnect();
    } catch {
      // уже закрыт
    }
  }
}
