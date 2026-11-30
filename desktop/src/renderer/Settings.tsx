import { useEffect, useState, type KeyboardEvent } from 'react';
import type { AppState, HotkeyAction, SettingsPatch } from '../shared/ipc';
import { PROVIDERS, presetById } from '../core/providers';
import { acceleratorFromKey } from '../core/hotkeys';
import { DEFAULT_SYSTEM_PROMPT } from '../core/conversation';
import { DEFAULT_HOTKEYS, TIMEOUT_MAX_SEC, TIMEOUT_MIN_SEC } from '../core/settings';
import { api } from './api';

interface Props {
  state: AppState;
  onState(s: AppState): void;
  onNotice(message: string, tone?: 'info' | 'error'): void;
}

const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  toggle: 'Открыть или скрыть окно (и запомнить активное поле)',
  selection: 'Отправить выделенный текст',
  area: 'Снимок области экрана',
};

function HotkeyRow({ action, state, save }: { action: HotkeyAction; state: AppState; save: (p: SettingsPatch) => Promise<boolean> }) {
  const [recording, setRecording] = useState(false);
  const h = state.hotkeys[action];
  const onKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (!recording) return;
    e.preventDefault();
    if (e.key === 'Escape') {
      setRecording(false);
      return;
    }
    const acc = acceleratorFromKey(e.nativeEvent);
    if (!acc) return;
    setRecording(false);
    void save({ hotkeys: { ...state.settings.hotkeys, [action]: acc } });
  };
  return (
    <div className="hotkey" data-testid={`hotkey-${action}`}>
      <div className="hotkey-label">{HOTKEY_LABELS[action]}</div>
      <div className="hotkey-controls">
        <button className={`hotkey-key ${recording ? 'recording' : ''}`} onClick={() => setRecording(true)} onKeyDown={onKey} onBlur={() => setRecording(false)}>
          {recording ? 'Нажмите сочетание…' : h.accelerator || 'Выключено'}
        </button>
        <button className="link" onClick={() => void save({ hotkeys: { ...state.settings.hotkeys, [action]: '' } })}>
          Выключить
        </button>
        <button className="link" onClick={() => void save({ hotkeys: { ...state.settings.hotkeys, [action]: DEFAULT_HOTKEYS[action] } })}>
          По умолчанию
        </button>
      </div>
      <div className={`hotkey-status ${h.registered ? 'ok' : 'bad'}`} data-testid={`hotkey-status-${action}`}>
        {h.registered ? 'Работает' : h.problem}
      </div>
    </div>
  );
}

export function Settings({ state, onState, onNotice }: Props) {
  const s = state.settings;
  const [providerId, setProviderId] = useState(s.providerId);
  const [baseUrl, setBaseUrl] = useState(s.baseUrl);
  const [model, setModel] = useState(s.model);
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [prompt, setPrompt] = useState(s.systemPrompt);
  const [timeout, setTimeoutSec] = useState(String(s.timeoutSec));

  useEffect(() => {
    setPrompt(s.systemPrompt);
  }, [s.systemPrompt]);

  const preset = presetById(providerId);
  const apiDirty = providerId !== s.providerId || baseUrl.trim() !== s.baseUrl || model.trim() !== s.model;

  const save = async (patch: SettingsPatch): Promise<boolean> => {
    const r = await api.saveSettings(patch);
    if (r.ok) {
      onState(r.state);
      return true;
    }
    onNotice(r.error, 'error');
    return false;
  };

  const saveApi = async (): Promise<void> => {
    setBusy('save');
    try {
      if (await save({ providerId, baseUrl: baseUrl.trim(), model: model.trim() })) {
        setTest(null);
        if (key.trim()) {
          const r = await api.setApiKey(key);
          if (r.ok) {
            setKey('');
            onState(r.state);
            if (!r.persisted) { onNotice('Ключ работает только до выхода: сохранить его на диск не удалось. Повторите сохранение позже', 'error'); return; }
          } else onNotice(r.error, 'error');
        }
        onNotice('Настройки API сохранены');
      }
    } finally {
      setBusy(null);
    }
  };

  const loadModels = async (): Promise<void> => {
    setBusy('models');
    try {
      const r = await api.listModels();
      if (r.ok) {
        setModels(r.models);
        onNotice(r.models.length ? `Моделей: ${r.models.length}` : 'Провайдер вернул пустой список. Введите модель вручную');
      } else onNotice(r.error, 'error');
    } finally {
      setBusy(null);
    }
  };

  const runTest = async (): Promise<void> => {
    setBusy('test');
    setTest(null);
    try {
      setTest(await api.testConnection());
    } finally {
      setBusy(null);
    }
  };

  const deleteKey = async (): Promise<void> => {
    const result = await api.deleteApiKey();
    onState(result);
    setTest(null);
    if (result.storageWarning) { onNotice(result.storageWarning, 'error'); return; }
    onNotice('Ключ удалён');
  };

  return (
    <div className="settings" data-testid="settings">
      {state.storageWarning && <div role="alert">{state.storageWarning}</div>}
      <section>
        <h2>API</h2>
        <label>
          Провайдер
          <select
            value={providerId}
            data-testid="provider"
            onChange={(e) => {
              const p = presetById(e.target.value);
              setProviderId(p.id);
              if (p.baseUrl) setBaseUrl(p.baseUrl);
              setModels([]);
            }}
          >
            {PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {preset.note && <div className="hint">{preset.note}</div>}
        <label>
          Base URL
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} spellCheck={false} placeholder="https://…/v1" data-testid="base-url" />
        </label>
        <label>
          Ключ API
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder={state.hasKey ? 'Сохранён. Введите новый, чтобы заменить' : preset.needsKey ? 'Вставьте ключ' : 'Не нужен для локального сервера'}
            data-testid="api-key"
          />
        </label>
        <div className="hint" data-testid="key-status">
          {state.hasKey
            ? state.keyStorage === 'encrypted'
              ? 'Ключ сохранён для этого адреса и зашифрован средствами Windows.'
              : 'Ключ хранится только до выхода: шифрование Windows недоступно.'
            : 'Ключ для этого адреса не сохранён.'}{' '}
          Ключ отправляется только на указанный Base URL.
          {state.hasKey && (
            <>
              {' '}
              <button className="link danger" onClick={() => void deleteKey()} data-testid="delete-key">
                Удалить ключ
              </button>
            </>
          )}
        </div>
        <label>
          Модель
          <input value={model} onChange={(e) => setModel(e.target.value)} list="models" spellCheck={false} placeholder="например, gpt-4o-mini" data-testid="model" />
          <datalist id="models">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        {models.length > 0 && (
          <select className="model-list" value={models.includes(model) ? model : ''} onChange={(e) => setModel(e.target.value)} data-testid="model-list">
            <option value="">— выберите из списка ({models.length}) —</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}
        <div className="row">
          <button className="primary" onClick={() => void saveApi()} disabled={busy !== null || (!apiDirty && !key.trim())} data-testid="save-api">
            Сохранить
          </button>
          <button onClick={() => void loadModels()} disabled={busy !== null || apiDirty} title={apiDirty ? 'Сначала сохраните адрес' : ''} data-testid="load-models">
            {busy === 'models' ? 'Загрузка…' : 'Загрузить модели'}
          </button>
          <button onClick={() => void runTest()} disabled={busy !== null || apiDirty} title={apiDirty ? 'Сначала сохраните настройки' : ''} data-testid="test-connection">
            {busy === 'test' ? 'Проверка…' : 'Проверить'}
          </button>
        </div>
        {test && (
          <div className={`test ${test.ok ? 'ok' : 'bad'}`} data-testid="test-result">
            {test.message}
          </div>
        )}
        <label>
          Тайм-аут ответа, с
          <input
            type="number"
            min={TIMEOUT_MIN_SEC}
            max={TIMEOUT_MAX_SEC}
            value={timeout}
            onChange={(e) => setTimeoutSec(e.target.value)}
            onBlur={() => {
              const n = Math.round(Number(timeout));
              if (Number.isFinite(n) && n >= TIMEOUT_MIN_SEC && n <= TIMEOUT_MAX_SEC) void save({ timeoutSec: n });
              else setTimeoutSec(String(s.timeoutSec));
            }}
          />
        </label>
      </section>

      <section>
        <h2>Горячие клавиши</h2>
        {(Object.keys(HOTKEY_LABELS) as HotkeyAction[]).map((a) => (
          <HotkeyRow key={a} action={a} state={state} save={save} />
        ))}
        <div className="hint">Сочетание работает во всех программах. Если оно занято, выберите другое.</div>
      </section>

      <section>
        <h2>Поведение</h2>
        <label className="check"><input type="checkbox" checked={s.moodleClick} onChange={(e) => void save({ moodleClick: e.target.checked })} data-testid="moodle-click-mode" />Выбирать вопрос Moodle по клику на текст условия</label>
        <label className="check"><input type="checkbox" checked={s.moodleClickAutoApply} onChange={(e) => void save({ moodleClickAutoApply: e.target.checked })} data-testid="moodle-click-auto" />После клика отправлять вопрос в API и применять ответ автоматически</label>
        <div className="hint">Новый клик отменяет ожидающий ответ; прокрутка не отменяет запрос. В автоматическом режиме клик отправляет также изображения выбранного вопроса; окно не открывается. Остановить режим можно из трея.</div>
        <label className="check">
          <input type="checkbox" checked={state.autostartActive} disabled={!state.autostartAvailable} onChange={(e) => void save({ autostart: e.target.checked })} data-testid="autostart" />
          Запускать вместе с Windows (только значок в трее, без снимков и запросов)
        </label>
        <label className="check">
          <input type="checkbox" checked={s.alwaysOnTop} onChange={(e) => void save({ alwaysOnTop: e.target.checked })} />
          Окно поверх других окон
        </label>
        <label className="check">
          <input type="checkbox" checked={s.clipboardFallback} onChange={(e) => void save({ clipboardFallback: e.target.checked })} data-testid="clipboard-fallback" />
          Если программа не отдаёт выделение, копировать его через Ctrl+C
        </label>
        <div className="hint">
          Только по вашей горячей клавише. FloatAI сохраняет буфер обмена и возвращает его после копирования, если за это время никто другой его не изменил.
          Скопированный текст может попасть в журнал буфера обмена Windows (Win+V).
        </div>
      </section>

      <section>
        <h2>Инструкция для модели</h2>
        <textarea className="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={6} maxLength={4000} />
        <div className="row">
          <button onClick={() => void save({ systemPrompt: prompt }).then((ok) => ok && onNotice('Инструкция сохранена'))} disabled={prompt === s.systemPrompt}>
            Сохранить
          </button>
          <button
            onClick={() => {
              setPrompt(DEFAULT_SYSTEM_PROMPT);
              void save({ systemPrompt: DEFAULT_SYSTEM_PROMPT });
            }}
          >
            По умолчанию
          </button>
        </div>
      </section>

      <section className="about">
        <div>FloatAI для Windows {state.version}</div>
        <div className="hint">
          Вопросы, выделенный текст и снимки уходят только вашему провайдеру и только по вашему действию. История диалога не сохраняется на диске.
          {!state.helperReady && ' Системный помощник не найден: выделение, вставка в поле недоступны.'}
        </div>
      </section>
    </div>
  );
}
