import { useEffect, useState } from 'react';
import { normalizeBaseUrl } from '../shared/baseUrl';
import type { OptionsResponse, OptionsView } from '../shared/types';
import { send } from './api';
import styles from './Options.module.css';

interface Props {
  view: OptionsView;
  onResult(r: OptionsResponse): void;
}

/** Подключение к провайдеру: адрес, модель, ключ, разрешение на хост и проверка соединения. */
export function ApiSection({ view, onResult }: Props) {
  const [baseUrl, setBaseUrl] = useState(view.api.baseUrl);
  const [model, setModel] = useState(view.api.model);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);

  useEffect(() => {
    setBaseUrl(view.api.baseUrl);
    setModel(view.api.model);
  }, [view.api.baseUrl, view.api.model]);

  const norm = normalizeBaseUrl(baseUrl);
  const baseChanged = norm.ok && norm.baseUrl !== view.api.baseUrl;
  const dirty = baseChanged || model.trim() !== view.api.model || apiKey.trim() !== '';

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
    onResult(await send({ type: 'OPT_DELETE_KEY' }));
  }

  async function revoke(): Promise<void> {
    onResult(await send({ type: 'OPT_REVOKE' }));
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
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" spellCheck={false} />
          {!norm.ok && <span className={styles.error}>{norm.error}</span>}
        </label>
        <label className={styles.field}>
          <span>Модель</span>
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="например, gpt-4o-mini" spellCheck={false} />
          <span className={styles.hint}>Название модели у вашего провайдера.</span>
        </label>
      </div>
      {norm.ok && (
        <div className={styles.target}>
          Ключ и запросы будут отправляться только на <b>{norm.host}</b>: <code>{norm.endpoint}</code>
        </div>
      )}
      <label className={styles.field}>
        <span>Ключ API</span>
        <input
          type={showKey ? 'text' : 'password'}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={view.api.hasKey ? 'Ключ сохранён на эту сессию — введите новый, чтобы заменить' : 'sk-…'}
        />
        <span className={styles.hint}>
          Хранится только до закрытия браузера (storage.session, недоступен веб-страницам). При смене адреса ключ удаляется.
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
        <button type="button" className={`${styles.btn} ${styles.danger}`} disabled={!view.api.hasKey} onClick={() => void deleteKey()}>
          Удалить ключ
        </button>
        <button type="button" className={styles.btn} disabled={!view.api.permission} onClick={() => void revoke()}>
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
