import type { OptionsCommand } from '../shared/messages';
import type { OptionsResponse } from '../shared/types';

export async function send(cmd: OptionsCommand): Promise<OptionsResponse> {
  try {
    const r = (await chrome.runtime.sendMessage(cmd)) as OptionsResponse | undefined;
    return r ?? { ok: false, error: 'Фоновый процесс расширения не ответил' };
  } catch {
    return { ok: false, error: 'Фоновый процесс расширения недоступен' };
  }
}
