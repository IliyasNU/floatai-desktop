import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { MoodlePageView, MoodleReply } from '../shared/ipc';

export function Moodle() {
  const kinds = { text: 'ввод текста', one: 'один вариант', many: 'несколько вариантов', list: 'выбор из списка' };
  const [page, setPage] = useState<MoodlePageView | null>(null);
  const [selected, setSelected] = useState('');
  const [reply, setReply] = useState<MoodleReply | null>(null);
  const [busy, setBusy] = useState<'read' | 'solve' | 'apply' | null>(null);
  const [message, setMessage] = useState('В окне Moodle нажмите Ctrl+Alt+Q. Затем прочитайте страницу и выберите вопрос.');
  const [context, setContext] = useState('');
  const answerView = useRef<HTMLDivElement>(null);
  useEffect(() => { if (reply) answerView.current?.scrollIntoView({ block: 'nearest' }); }, [reply]);
  const q = page?.questions.find((q) => q.id === selected);
  const read = async () => {
    setBusy('read'); setPage(null); setReply(null);
    try {
      const r = await api.readMoodle();
      if (r.ok) { setPage(r.data); setSelected(r.data.questions[0]?.id ?? ''); setMessage('Проверьте условие перед отправкой.'); }
      else setMessage(r.error);
    } catch { setMessage('Не удалось прочитать Moodle'); }
    finally { setBusy(null); }
  };
  const solve = async () => {
    if (!page || !q) return;
    setBusy('solve'); setReply(null); setMessage('Запрашиваю ответ…');
    try {
      const r = await api.solveMoodle(page.id, q.id, context);
      if (r.ok) { setReply(r.data); setMessage('Проверьте ответ, затем примените его к выбранному вопросу.'); }
      else setMessage(r.error);
    } catch { setMessage('Не удалось получить ответ'); }
    finally { setBusy(null); }
  };
  const apply = async () => {
    if (!reply) return;
    setBusy('apply');
    try {
      const r = await api.applyMoodle(reply.id);
      setMessage(r.ok ? r.data.complete ? `Готово: изменено полей ${r.data.applied}. Страница не отправлялась.` : `Применение остановлено (${r.data.error ?? 'ошибка'}). Подтверждено полей: ${r.data.applied}. Часть ответов уже могла измениться — проверьте страницу вручную.` : r.error);
    } catch { setMessage('Ошибка применения. Проверьте страницу вручную.'); }
    finally { setReply(null); setPage(null); setBusy(null); }
  };
  return <details className="moodle-panel" data-testid="moodle-panel">
    <summary>Moodle · ответить на вопрос</summary>
    <button className="chip" data-testid="moodle-read" disabled={!!busy} onClick={() => void read()}>{busy === 'read' ? 'Чтение…' : 'Прочитать Moodle'}</button>
    <p role="status" data-testid="moodle-status">{message}</p>
    {page && <>
      <label>Вопрос<select data-testid="moodle-question" value={selected} disabled={!!busy} onChange={(e) => { setSelected(e.target.value); setReply(null); }}>
        {page.questions.map((q) => <option key={q.id} value={q.id}>{q.heading}{q.reason ? ' · недоступен' : ''}</option>)}
      </select></label>
      {q && <>
        <pre className="moodle-preview" data-testid="moodle-preview">{q.text}</pre>
        {q.fields.map((f) => <p key={f.id}>{f.id} · {f.label} ({kinds[f.kind]}){f.options ? `: ${f.options.map((s, i) => `${i + 1}. ${s}`).join(' / ')}` : ''}</p>)}
        {q.reason && <p>{q.reason}</p>}
        <label>Контекст курса (необязательно)<textarea maxLength={10000} value={context} disabled={!!busy} onChange={(e) => setContext(e.target.value)} placeholder="Определения и правила, нужные для ответа" /></label>
        <button className="chip" data-testid="moodle-solve" disabled={!!busy || !!q.reason || !!reply} onClick={() => void solve()}>Получить ответ</button>
      </>}
    </>}
    {busy === 'solve' && <button className="chip" onClick={() => void api.cancelMoodle()}>Остановить</button>}
    {reply && <div ref={answerView} data-testid="moodle-answer"><pre className="moodle-preview">{reply.summary}</pre><p>{reply.reason}</p>
      <button className="chip" data-testid="moodle-apply" disabled={!!busy} onClick={() => void apply()}>Применить к вопросу</button>
    </div>}
  </details>;
}
