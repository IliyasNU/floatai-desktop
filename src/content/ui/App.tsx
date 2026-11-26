import { useState, useSyncExternalStore } from 'react';
import type { Controller } from '../controller';
import { CtlContext } from './context';
import { FloatWindow, MiniBar } from './FloatWindow';
import { SelectionButton } from './SelectionButton';

export function App({ ctl }: { ctl: Controller }) {
  const s = useSyncExternalStore(ctl.store.subscribe, ctl.store.get);
  const [draft, setDraft] = useState('');
  return (
    <CtlContext.Provider value={ctl}>
      {s.visible && !s.minimized && !s.fieldReply && <SelectionButton s={s} />}
      {s.visible && (s.minimized ? <MiniBar s={s} /> : <FloatWindow s={s} draft={draft} onDraftChange={setDraft} />)}
      {s.toast && (s.visible || s.toastInHiddenWindow) && (
        <div className="fa-toast" role="status">
          {s.toast}
        </div>
      )}
    </CtlContext.Provider>
  );
}
