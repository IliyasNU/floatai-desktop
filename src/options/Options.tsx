import { useCallback, useEffect, useState } from 'react';
import type { OptionsResponse, OptionsView } from '../shared/types';
import { send } from './api';
import { ApiSection } from './ApiSection';
import { AutoStartSection, BehaviorSection, CompositionSection, CourseContextSection, DataSection, ExclusionsSection, DiagnosticsSection } from './Sections';
import styles from './Options.module.css';

/**
 * After new files replace an unpacked build, Chrome can keep running the previous background worker until the
 * extension is reloaded. Its settings lack the fields of this version.
 */
function fromCurrentWorker(view: OptionsView): boolean {
  return typeof view.settings.courseContext === 'string' && typeof view.settings.autoStart === 'boolean';
}

export function Options() {
  const [view, setView] = useState<OptionsView | null>(null);
  const [stale, setStale] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const onResult = useCallback((r: OptionsResponse) => {
    if (r.view) {
      const current = fromCurrentWorker(r.view);
      setStale(!current);
      setView(current ? r.view : { ...r.view, settings: { ...r.view.settings, courseContext: '' } });
    }
    if (r.ok) setMessage(r.message ? { ok: true, text: r.message } : null);
    else setMessage({ ok: false, text: r.error });
  }, []);

  useEffect(() => {
    void send({ type: 'OPT_GET' }).then(onResult);
  }, [onResult]);

  return (
    <main className={styles.page}>
      <h1 className={styles.title}>
        <img src="/icons/icon-32.png" alt="" />
        FloatAI — настройки
      </h1>
      <p className={styles.lead}>Модель и ключ принадлежат вам. Собственного сервера у FloatAI нет: запросы идут напрямую к выбранному провайдеру.</p>
      {stale && (
        <p className={`${styles.message} ${styles.bad}`} role="alert">
          FloatAI обновлён не полностью: браузер ещё выполняет прежнюю версию. Откройте chrome://extensions и нажмите
          «Обновить» на карточке FloatAI, затем откройте настройки снова.
        </p>
      )}
      {message && <p className={`${styles.message} ${message.ok ? styles.ok : styles.bad}`}>{message.text}</p>}
      {view ? (
        <>
          <ApiSection view={view} onResult={onResult} />
          {!stale && <AutoStartSection settings={view.settings} onResult={onResult} />}
          <BehaviorSection settings={view.settings} onResult={onResult} />
          <CourseContextSection settings={view.settings} onResult={onResult} />
          <ExclusionsSection settings={view.settings} onResult={onResult} />
          <CompositionSection settings={view.settings} />
          <DiagnosticsSection settings={view.settings} onResult={onResult} />
          <DataSection onResult={onResult} />
        </>
      ) : (
        <p className={styles.hint}>Загрузка…</p>
      )}
    </main>
  );
}
