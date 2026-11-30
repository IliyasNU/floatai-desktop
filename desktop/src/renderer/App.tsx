import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppState, Attachment, MainEvent } from '../shared/ipc';
import { api } from './api';
import { Chat, type ChatHandle } from './Chat';
import { Settings } from './Settings';
import { Moodle } from './Moodle';
import { IconBack, IconClose, IconGear, IconPin, IconPlus } from './icons';

export interface Notice {
  id: number;
  message: string;
  tone: 'info' | 'error';
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [view, setView] = useState<'chat' | 'settings'>('chat');
  const [notice, setNotice] = useState<Notice | null>(null);
  const chat = useRef<ChatHandle>(null);
  const pendingAttach = useRef<Attachment[]>([]);

  const showNotice = useCallback((message: string, tone: 'info' | 'error' = 'info') => {
    setNotice({ id: Date.now(), message, tone });
  }, []);

  useEffect(() => {
    let alive = true;
    void api.getState().then((s) => alive && setState(s));
    const off = api.onEvent((e: MainEvent) => {
      switch (e.type) {
        case 'state':
          setState(e.state);
          break;
        case 'navigate':
          setView(e.view);
          break;
        case 'notice':
          showNotice(e.message, e.tone);
          break;
        case 'attach':
          setView('chat');
          if (chat.current) chat.current.attach(e.attachment);
          else pendingAttach.current.push(e.attachment);
          if (e.notice) showNotice(e.notice);
          break;
        case 'delta':
        case 'done':
          chat.current?.onStream(e);
          break;
      }
    });
    return () => {
      alive = false;
      off();
    };
  }, [showNotice]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice((n) => (n?.id === notice.id ? null : n)), notice.tone === 'error' ? 9000 : 5000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    if (view === 'chat' && chat.current && pendingAttach.current.length) {
      for (const a of pendingAttach.current.splice(0)) chat.current.attach(a);
    }
  });

  if (!state) return <div className="loading">FloatAI…</div>;

  const togglePin = async (): Promise<void> => {
    const r = await api.saveSettings({ alwaysOnTop: !state.settings.alwaysOnTop });
    if (r.ok) setState(r.state);
  };

  return (
    <div className="app">
      <header className="titlebar">
        {view === 'settings' ? (
          <button className="icon" title="Назад к чату" onClick={() => setView('chat')} data-testid="back">
            <IconBack />
          </button>
        ) : (
          <span className="logo" aria-hidden>
            F
          </span>
        )}
        <span className="title">{view === 'settings' ? 'Настройки' : 'FloatAI'}</span>
        <span className="spacer" />
        {view === 'chat' && (
          <button className="icon" title="Новый диалог" onClick={() => chat.current?.reset()} data-testid="new-chat">
            <IconPlus />
          </button>
        )}
        <button className={`icon ${state.settings.alwaysOnTop ? 'on' : ''}`} title={state.settings.alwaysOnTop ? 'Поверх других окон: включено' : 'Поверх других окон: выключено'} onClick={() => void togglePin()}>
          <IconPin on={state.settings.alwaysOnTop} />
        </button>
        {view === 'chat' && (
          <button className="icon" title="Настройки" onClick={() => setView('settings')} data-testid="open-settings">
            <IconGear />
          </button>
        )}
        <button className="icon" title="Скрыть в трей" onClick={() => void api.hideWindow()} data-testid="hide">
          <IconClose />
        </button>
      </header>
      <main className="body">
        <div hidden={view !== 'chat'} className="view">
          <Moodle />
          <Chat ref={chat} state={state} onState={setState} onNotice={showNotice} onOpenSettings={() => setView('settings')} />
        </div>
        {view === 'settings' && <Settings state={state} onState={setState} onNotice={showNotice} />}
      </main>
      {notice && (
        <div className={`toast ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'} data-testid="toast" onClick={() => setNotice(null)}>
          {notice.message}
        </div>
      )}
    </div>
  );
}
