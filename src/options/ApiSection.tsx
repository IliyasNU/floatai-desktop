import { useEffect, useRef, useState } from 'react';
import { normalizeBaseUrl } from '../shared/baseUrl';
import { DEFAULT_BASE_URL } from '../shared/constants';
import type { OptionsResponse, OptionsView } from '../shared/types';
import { send } from './api';
import styles from './Options.module.css';

interface Props {
  view: OptionsView;
  onResult(r: OptionsResponse): void;
}

const OPENAI_EXAMPLES = ['gpt-4.1-mini', 'gpt-4.1', 'gpt-5-mini'];

/** Подключение к провайдеру: адрес, модель, ключ, разрешение на хост и проверка соединения. */
export function ApiSection({ view, onResult }: Props) {
  const [baseUrl, setBaseUrl] = useState(view.api.baseUrl);
  const [model, setModel] = useState(view.api.model);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<'save' | 'test' | 'models' | 'delete' | 'revoke' | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [manualModel, setManualModel] = useState(() => view.api.baseUrl !== DEFAULT_BASE_URL || !OPENAI_EXAMPLES.includes(view.api.model));
  const [modelStatus, setModelStatus] = useState('');
  const modelRequest = useRef(0);
  const currentModel = useRef(model);
  const modelEdited = useRef(false);
  currentModel.current = model;
  const keyInput = useRef<HTMLInputElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setBaseUrl(view.api.baseUrl);
    setModel(view.api.model);
  }, [view.api.baseUrl, view.api.model]);

  const norm = normalizeBaseUrl(baseUrl);
  const baseChanged = norm.ok && norm.baseUrl !== view.api.baseUrl;
  const dirty = baseChanged || model.trim() !== view.api.model || apiKey.trim() !== '';
  const canLoadModels = norm.ok && (!!apiKey.trim() || (!baseChanged && view.api.hasKey));
  const showExamples = models.length === 0 && norm.ok && norm.baseUrl === DEFAULT_BASE_URL;
  const modelOptions = showExamples ? OPENAI_EXAMPLES : models;
  const showManualInput = manualModel || !modelOptions.includes(model);

  function clearModels(): void {
    modelRequest.current += 1;
    setModels([]);
    setModelStatus('');
  }

  useEffect(() => {
    const address = normalizeBaseUrl(baseUrl);
    if (!address.ok || address.baseUrl !== view.api.baseUrl || !view.api.hasKey || !view.api.permission || apiKey.trim()) return;

    const request = ++modelRequest.current;
    setModelStatus('Загружаем модели вашего аккаунта…');
    void send({ type: 'OPT_LIST_MODELS', baseUrl: address.baseUrl }).then((result) => {
      if (request !== modelRequest.current) return;
      if (result.ok && result.models?.length) {
        setModels(result.models);
        if (!modelEdited.current && result.models.includes(currentModel.current)) setManualModel(false);
        setModelStatus(`Моделей найдено: ${result.models.length}. Выберите модель и сохраните настройки.`);
      } else {
        setModelStatus(result.ok ? 'Провайдер вернул пустой список. Введите модель вручную.' : result.error);
      }
    });
    return () => { modelRequest.current += 1; };
  }, [baseUrl, apiKey, view.api.baseUrl, view.api.hasKey, view.api.permission]);

  async function loadModels(): Promise<void> {
    if (!norm.ok) {
      setModelStatus(norm.error);
      addressInput.current?.focus();
      return;
    }
    if (!canLoadModels) {
      setModelStatus('Введите ключ API, чтобы загрузить модели вашего аккаунта.');
      keyInput.current?.focus();
      return;
    }
    setBusy('models');
    clearModels();
    const granted = await chrome.permissions.request({ origins: [norm.permissionPattern] }).catch(() => false);
    if (!granted) {
      setModelStatus(`Нет разрешения на доступ к ${norm.host}.`);
      setBusy(null);
      return;
    }
    const result = await send({ type: 'OPT_LIST_MODELS', baseUrl, apiKey: apiKey.trim() || undefined });
    if (result.ok && result.models?.length) {
      setModels(result.models);
      setManualModel(!result.models.includes(model));
      setModelStatus(`Моделей найдено: ${result.models.length}. Выберите модель и сохраните настройки.`);
    } else {
      setModelStatus(result.ok ? 'Провайдер вернул пустой список. Введите модель вручную.' : result.error);
    }
    setBusy(null);
  }

  async function save(): Promise<void> {
    if (!norm.ok) return;
    setBusy('save');
    // Запрос разрешения — первым действием обработчика клика, пока жест пользователя активен.
    let granted = false;
    try {
      granted = await chrome.permissions.request({ origins: [norm.permissionPattern] });
    } catch {
      granted = false;
    }
    const r = await send({ type: 'OPT_SAVE_API', baseUrl, model, apiKey: apiKey.trim() || undefined });
    if (r.ok) {
      setApiKey('');
      if (!granted) {
        onResult({ ...r, message: `${r.message ?? 'Сохранено'}. Разрешение на доступ к ${norm.host} не выдано — запросы работать не будут` });
        setBusy(null);
        return;
      }
    }
    onResult(r);
    setBusy(null);
  }

  async function test(): Promise<void> {
    setBusy('test');
    onResult(await send({ type: 'OPT_TEST' }));
    setBusy(null);
  }

  async function deleteKey(): Promise<void> {
    setBusy('delete');
    const result = await send({ type: 'OPT_DELETE_KEY' });
    if (result.ok) clearModels();
    onResult(result);
    setBusy(null);
  }

  async function revoke(): Promise<void> {
    setBusy('revoke');
    const result = await send({ type: 'OPT_REVOKE' });
    if (result.ok) clearModels();
    onResult(result);
    setBusy(null);
  }

  const v = view.api.verified;
  const status = v ? (v.ok ? styles.ok : styles.bad) : '';
  const statusText = v
    ? v.message
    : !view.api.hasKey
      ? 'Ключ не введён'
      : !view.api.permission
        ? 'Нет разрешения на доступ к провайдеру'
        : 'Соединение не проверено';

  return (
    <section className={styles.card}>
      <h2>Подключение к API</h2>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span>Base URL (OpenAI-совместимый, только https)</span>
          <input ref={addressInput} value={baseUrl} disabled={busy !== null} onChange={(e) => {
            setBaseUrl(e.target.value);
            clearModels();
          }} placeholder="https://api.openai.com/v1" spellCheck={false} />
          {!norm.ok && <span className={styles.error}>{norm.error}</span>}
        </label>
        <div className={styles.field}>
          <label htmlFor="model-select">Модель</label>
          <select id="model-select" value={showManualInput ? '' : model} disabled={busy !== null} onChange={(e) => {
            const id = e.target.value;
            modelEdited.current = true;
            setManualModel(!id);
            if (id) setModel(id);
          }}>
            <option value="">Ввести вручную</option>
            {showExamples ? (
              <optgroup label="Примеры для OpenAI">
                {OPENAI_EXAMPLES.map((id) => <option key={id} value={id}>{id}</option>)}
              </optgroup>
            ) : models.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
          {showManualInput && (
            <input aria-label="Идентификатор модели" value={model} maxLength={200} disabled={busy !== null}
              onChange={(e) => { modelEdited.current = true; setModel(e.target.value); }} placeholder="Идентификатор модели" spellCheck={false} />
          )}
          <button type="button" className={styles.btn} disabled={busy !== null} onClick={() => void loadModels()}>
            {busy === 'models' ? 'Загрузка…' : models.length ? 'Обновить список моделей' : 'Загрузить список моделей'}
          </button>
          <span className={styles.hint} role="status">{modelStatus || (showExamples
            ? 'Примеры доступны сразу. Для списка вашего аккаунта введите ключ API.'
            : 'Введите ID вручную или загрузите список у провайдера.')}</span>
          {models.length > 0 && <span className={styles.hint}>Для работы FloatAI выберите модель с поддержкой Chat Completions. Для картинок нужна поддержка изображений.</span>}
        </div>
      </div>
      {norm.ok && (
        <div className={styles.target}>
          Ключ и запросы будут отправляться только на <b>{norm.host}</b>: <code>{norm.endpoint}</code>
        </div>
      )}
      <label className={styles.field}>
        <span>Ключ API</span>
        <input
          ref={keyInput}
          type={showKey ? 'text' : 'password'}
          value={apiKey}
          disabled={busy !== null}
          onChange={(e) => {
            setApiKey(e.target.value);
            clearModels();
          }}
          autoComplete="off"
          spellCheck={false}
          placeholder={view.api.hasKey ? 'Ключ сохранён — введите новый, чтобы заменить' : 'sk-…'}
        />
        <span className={styles.hint}>
          Сохраняется в этом профиле браузера между перезапусками, без синхронизации. Недоступен веб-страницам. Удаляется кнопкой «Удалить ключ» или при смене адреса API.
        </span>
      </label>
      <div className={styles.row}>
        <button type="button" className={`${styles.btn} ${styles.primary}`} disabled={!norm.ok || !model.trim() || busy !== null} onClick={() => void save()}>
          {busy === 'save' ? 'Сохранение…' : 'Сохранить и разрешить доступ'}
        </button>
        <button
          type="button"
          className={styles.btn}
          disabled={busy !== null || dirty || !view.api.hasKey || !view.api.permission}
          title={dirty ? 'Сначала сохраните изменения' : undefined}
          onClick={() => void test()}
        >
          {busy === 'test' ? 'Проверка…' : 'Проверить соединение'}
        </button>
        <label className={styles.row}>
          <input type="checkbox" checked={showKey} onChange={(e) => setShowKey(e.target.checked)} /> показать ключ
        </label>
        <span style={{ flex: 1 }} />
        <button type="button" className={`${styles.btn} ${styles.danger}`} disabled={busy !== null || !view.api.hasKey} onClick={() => void deleteKey()}>
          Удалить ключ
        </button>
        <button type="button" className={styles.btn} disabled={busy !== null || !view.api.permission} onClick={() => void revoke()}>
          Отозвать разрешение
        </button>
      </div>
      <div className={`${styles.status} ${status}`}>
        <span className={styles.dot} />
        <span>{statusText}</span>
      </div>
      <p className={styles.hint}>
        Разрешение на {view.api.host ?? 'хост провайдера'}: {view.api.permission ? 'выдано' : 'не выдано'}. Изменение модели или адреса сбрасывает статус проверки.
      </p>
    </section>
  );
}
