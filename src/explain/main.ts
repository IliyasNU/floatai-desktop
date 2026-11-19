const REASONS: Record<string, string> = {
  internal: 'Это служебная страница браузера — расширения на ней не работают.',
  store: 'Магазин расширений защищён браузером — расширения на нём не работают.',
  file: 'Локальные файлы в этой версии FloatAI не поддерживаются.',
  excluded: 'Этот сайт в списке исключений FloatAI. Удалить его из списка можно в настройках.',
  doctype: 'Это не обычная HTML-страница (например, PDF или изображение) — FloatAI здесь не работает.',
  blocked: 'Браузер или политика администратора не разрешают расширениям работать на этой странице.',
};

const reason = location.hash.slice(1);
const el = document.getElementById('reason');
if (el) el.textContent = REASONS[reason] ?? REASONS.blocked ?? '';

document.getElementById('open')?.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
  window.close();
});
