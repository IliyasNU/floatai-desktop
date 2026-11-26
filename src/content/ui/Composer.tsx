import { useEffect, useState } from 'react';
import { CUSTOM_INSTRUCTION_MAX, QUESTION_MAX_CHARS } from '../../shared/constants';
import { TEMPLATE_IDS, type TemplateId } from '../../shared/types';
import { LANGUAGES, TEMPLATE_LABELS } from '../../shared/templates';
import type { ViewState } from '../controller';
import { useCtl } from './context';

function CustomInstruction({ value }: { value: string }) {
  const ctl = useCtl();
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className="fa-input fa-input--inline"
      value={v}
      maxLength={CUSTOM_INSTRUCTION_MAX}
      placeholder="Что сделать с фрагментом?"
      aria-label="Своя инструкция"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v !== value) ctl.setCustomInstruction(v);
      }}
    />
  );
}

/** Действие для следующей цитаты (кнопка у выделения и автоотправка). */
function TemplateBar({ s }: { s: ViewState }) {
  const ctl = useCtl();
  const p = s.server?.prefs;
  if (!p) return null;
  return (
    <div className="fa-templates">
      <select className="fa-select-sm" aria-label="Действие для цитаты" value={p.template} onChange={(e) => ctl.setTemplate(e.target.value as TemplateId)}>
        {TEMPLATE_IDS.map((template) => (
          <option key={template} value={template}>{TEMPLATE_LABELS[template]}</option>
        ))}
      </select>
      {p.template === 'translate' && (
        <select className="fa-select-sm" aria-label="Язык перевода" value={p.translateLang} onChange={(e) => ctl.setTranslateLang(e.target.value)}>
          {LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      )}
      {p.template === 'custom' && <CustomInstruction value={p.customInstruction} />}
    </div>
  );
}

export function Composer({ s, draft, onDraftChange }: { s: ViewState; draft: string; onDraftChange: (value: string) => void }) {
  const ctl = useCtl();
  const srv = s.server;
  const busy = srv?.dialog.busy ?? false;
  const ready = !!srv?.api.ready && !srv.site.excluded;
  const send = (): void => {
    const text = draft.trim();
    if (!text || busy || !ready) return;
    if (ctl.sendFollowup(text)) onDraftChange('');
  };
  return (
    <footer className="fa-composer">
      {ready && <TemplateBar s={s} />}
      <div className="fa-composer__row">
        <textarea
          className="fa-input"
          rows={2}
          value={draft}
          maxLength={QUESTION_MAX_CHARS}
          disabled={!ready}
          aria-label="Вопрос"
          placeholder={ready ? 'Задайте вопрос…' : 'Сначала настройте API'}
          title="Enter — отправить, Shift+Enter — перенос строки"
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (e.nativeEvent.isTrusted) send();
            }
          }}
        />
        {busy ? (
          <button type="button" className="fa-btn" onClick={() => ctl.stop()} title="Прекращает ожидание ответа">
            Стоп
          </button>
        ) : (
          <button
            type="button"
            className="fa-btn fa-btn--primary"
            disabled={!draft.trim() || !ready}
            onClick={(e) => {
              if (e.nativeEvent.isTrusted) send();
            }}
          >
            Отправить
          </button>
        )}
      </div>
    </footer>
  );
}
