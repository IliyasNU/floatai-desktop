import { useEffect, useState } from 'react';
import {
  AUTO_DELAYS_MS,
  CHOICE_HINT_COMMAND,
  CONTEXT_BUDGET_CHARS,
  COURSE_CONTEXT_MAX,
  CONTEXT_RECENT_PAIRS,
  CUSTOM_INSTRUCTION_MAX,
  SELECTION_MAX_LIMIT,
  SELECTION_MIN_LIMIT,
  SYSTEM_PROMPT_MAX,
  TIMEOUT_MAX_SEC,
  TIMEOUT_MIN_SEC,
} from '../shared/constants';
import { TEMPLATE_IDS, type AnswerTrigger, type OptionsResponse, type Settings } from '../shared/types';
import {
  buildQuoteMessage, courseContextBlock, DEFAULT_SYSTEM_PROMPT, LANGUAGES, questionSystemPrompt, TEMPLATE_LABELS, templateInstruction,
} from '../shared/templates';
import { QUESTION_CHOICE_INSTRUCTION } from '../shared/choiceHint';
import { DIAG_MAX_SAMPLES, summarize, type DiagPhase, type DiagSample } from '../shared/diagnostics';
import { send } from './api';
import styles from './Options.module.css';

type Patch = Partial<Omit<Settings, 'baseUrl' | 'model' | 'courseContext'>>;

const ANSWER_TRIGGER_OPTIONS: { value: AnswerTrigger; label: string; hint: string }[] = [
  {
    value: 'selection',
    label: 'По выделению',
    hint: 'Выделите вопрос вместе с вариантами и нажмите сочетание клавиш. В Moodle достаточно нескольких слов вопроса.',
  },
  {
    value: 'click',
    label: 'По клику',
    hint: 'В тесте Moodle нажмите на текст условия вопроса. Ссылки, кнопки, варианты ответа и поля работают как обычно. ' +
      'Двойной клик и выделение мышью запрос не отправляют. Включите автозапуск выше, чтобы сочетание клавиш не требовалось. ' +
      'Без автозапуска сначала откройте FloatAI значком или сочетанием клавиш.',
  },
];

interface Props {
  settings: Settings;
  onResult(r: OptionsResponse): void;
}

export function AutoStartSection({ settings, onResult }: Props) {
  const [allowed, setAllowed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const refresh = (): void => {
      void chrome.permissions.contains({ origins: ['https://*/*'] }).then(
        (value) => { if (active) setAllowed(value); },
        () => { if (active) setAllowed(false); },
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [settings.autoStart]);
  const enable = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      // Call directly from the button's user gesture: Chrome owns the permission prompt.
      const granted = await chrome.permissions.request({ origins: ['https://*/*'] });
      setAllowed(granted);
      if (!granted) {
        setError('Chrome не предоставил доступ. Автозапуск не включён.');
        return;
      }
      onResult(await send({ type: 'OPT_SAVE_SETTINGS', settings: { autoStart: true, answerTrigger: 'click' } }));
    } catch {
      setError('Не удалось включить автозапуск. Проверьте разрешения FloatAI в Chrome.');
    } finally {
      setBusy(false);
    }
  };
  const enabled = settings.autoStart && allowed && settings.answerTrigger === 'click';
  return (
    <section className={styles.card}>
      <h2>Автозапуск</h2>
      <p className={styles.hint}>
        FloatAI загружается на HTTPS-страницах при открытии браузера и переходах между страницами.
        Нажмите на текст вопроса Moodle — Ctrl+Shift+2 больше не нужен. Окно остаётся скрытым до открытия значком.
        Сам запуск ничего не отправляет в API: вопрос отправляется после вашего клика.
        Исключённые сайты и служебные страницы пропускаются. Для ответов нужен сохранённый ключ API.
      </p>
      <p role="status">{enabled ? 'Автозапуск включён · режим «По клику»' : settings.autoStart && !allowed ? 'Для автозапуска разрешите доступ к HTTPS-сайтам' : 'Автозапуск выключен'}</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className={`${styles.btn} ${styles.primary}`} disabled={busy || enabled} onClick={() => void enable()}>
        Включить автозапуск и режим «По клику»
      </button>{' '}
      {settings.autoStart && <button type="button" className={styles.btn} onClick={() => void send({ type: 'OPT_SAVE_SETTINGS', settings: { autoStart: false } }).then(onResult)}>
        Отключить автозапуск
      </button>}
      <p className={styles.hint}>
        При включении Chrome один раз запросит доступ к HTTPS-сайтам. Можно ограничить доступ в настройках расширения Chrome.
        После отключения обновите открытые страницы, чтобы выгрузить FloatAI из них.
      </p>
    </section>
  );
}

export function BehaviorSection({ settings, onResult }: Props) {
  const [d, setD] = useState(settings);
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => setD(settings), [settings]);
  useEffect(() => {
    let mounted = true;
    const refreshShortcut = async (): Promise<void> => {
      const commands = await chrome.commands.getAll().catch(() => []);
      if (mounted) setShortcut(commands.find(({ name }) => name === CHOICE_HINT_COMMAND)?.shortcut ?? '');
    };
    const onFocus = (): void => { void refreshShortcut(); };
    onFocus();
    window.addEventListener('focus', onFocus);
    return () => {
      mounted = false;
      window.removeEventListener('focus', onFocus);
    };
  }, []);
  const set = (p: Partial<Settings>): void => setD((cur) => ({ ...cur, ...p }));
  const save = async (): Promise<void> => {
    const patch: Patch = {
      systemPrompt: d.systemPrompt,
      timeoutSec: d.timeoutSec,
      maxSelectionChars: d.maxSelectionChars,
      template: d.template,
      customInstruction: d.customInstruction,
      translateLang: d.translateLang,
      autoDelayMs: d.autoDelayMs,
      answerTrigger: d.answerTrigger,
      answerPolicy: d.answerPolicy,
    };
    onResult(await send({ type: 'OPT_SAVE_SETTINGS', settings: patch }));
  };
  return (
    <section className={styles.card}>
      <h2>Поведение</h2>
      <p className={styles.hint}>
        FloatAI отправляет модели один вопрос и отмечает предложенный вариант на странице.
        В Moodle он сам находит условие, варианты и картинки вопроса, отмечает варианты или вписывает ответ в единственное пустое поле. Форму FloatAI не отправляет.
        Для вопросов с картинками выберите модель с поддержкой изображений.
      </p>
      <label className={styles.field}>
        <span>Если данных недостаточно</span>
        <select value={d.answerPolicy ?? 'best_effort'} onChange={(e) => set({ answerPolicy: e.target.value as Settings['answerPolicy'] })}>
          <option value="best_effort">Выбрать наиболее вероятный ответ</option>
          <option value="strict">Строгий режим — не угадывать</option>
        </select>
        <span className={styles.hint}>В вероятностном режиме модель может выбрать ответ на основе предположений, в том числе о правилах курса. Автоматически выбранный ответ может быть неверным — проверьте его. Режим не добавляет поиск в интернете.</span>
      </label>
      <fieldset className={styles.choices}>
        <legend>Режим ответа на вопрос</legend>
        {ANSWER_TRIGGER_OPTIONS.map(({ value, label, hint }) => (
          <label key={value} className={styles.choice}>
            <input
              type="radio"
              name="answerTrigger"
              value={value}
              checked={d.answerTrigger === value}
              onChange={() => set({ answerTrigger: value })}
            />
            <span>
              <strong>{label}</strong>
              <span className={styles.hint}>{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className={styles.row}>
        <span className={styles.hint} role="status">
          {shortcut ? <kbd>{shortcut}</kbd> : shortcut === '' ? 'Сочетание не назначено' : 'Проверяем сочетание…'}
        </span>
        <button type="button" className={styles.btn} onClick={() => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}>
          Горячие клавиши Chrome
        </button>
      </div>
      <label className={styles.field}>
        <span>Системная инструкция для чтения</span>
        <textarea value={d.systemPrompt} maxLength={SYSTEM_PROMPT_MAX} onChange={(e) => set({ systemPrompt: e.target.value })} />
        <span className={styles.hint}>
          Передаётся отдельным сообщением с ролью system, когда вы объясняете, пересказываете, переводите или анализируете фрагмент
          и в чате. Цитата всегда идёт как пользовательские данные. Для ответа на вопрос теста FloatAI использует свою инструкцию:
          модель может опираться на общие знания, а правила курса берёт из поля «Контекст курса».{' '}
          <button type="button" className={styles.btn} onClick={() => set({ systemPrompt: DEFAULT_SYSTEM_PROMPT })}>
            Вернуть по умолчанию
          </button>
        </span>
      </label>
      <div className={styles.grid}>
        <label className={styles.field}>
          <span>Действие по умолчанию</span>
          <select value={d.template} onChange={(e) => set({ template: e.target.value as Settings['template'] })}>
            {TEMPLATE_IDS.map((t) => (
              <option key={t} value={t}>
                {TEMPLATE_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>Язык перевода</span>
          <select value={d.translateLang} onChange={(e) => set({ translateLang: e.target.value })}>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>Таймаут ответа, с ({TIMEOUT_MIN_SEC}–{TIMEOUT_MAX_SEC})</span>
          <input type="number" min={TIMEOUT_MIN_SEC} max={TIMEOUT_MAX_SEC} value={d.timeoutSec} onChange={(e) => set({ timeoutSec: Number(e.target.value) })} />
        </label>
        <label className={styles.field}>
          <span>Лимит выделения, символов ({SELECTION_MIN_LIMIT}–{SELECTION_MAX_LIMIT})</span>
          <input
            type="number"
            min={SELECTION_MIN_LIMIT}
            max={SELECTION_MAX_LIMIT}
            step={500}
            value={d.maxSelectionChars}
            onChange={(e) => set({ maxSelectionChars: Number(e.target.value) })}
          />
        </label>
        <label className={styles.field}>
          <span>Задержка автоотправки</span>
          <select value={d.autoDelayMs} onChange={(e) => set({ autoDelayMs: Number(e.target.value) })}>
            {AUTO_DELAYS_MS.map((ms) => (
              <option key={ms} value={ms}>
                {String(ms / 1000).replace('.', ',')} с
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={styles.field}>
        <span>Своя инструкция (шаблон «Своя инструкция»)</span>
        <input value={d.customInstruction} maxLength={CUSTOM_INSTRUCTION_MAX} onChange={(e) => set({ customInstruction: e.target.value })} placeholder="Например: найди логические ошибки" />
      </label>
      <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={() => void save()}>
        Сохранить
      </button>
    </section>
  );
}

/** Course definitions and rules for questions that depend on them. Kept in this browser profile, sent only with questions. */
export function CourseContextSection({ settings, onResult }: Props) {
  const [text, setText] = useState(settings.courseContext);
  useEffect(() => setText(settings.courseContext), [settings.courseContext]);
  const length = Array.from(text).length;
  const save = async (courseContext: string): Promise<void> => {
    onResult(await send({ type: 'OPT_SAVE_SETTINGS', settings: { courseContext } }));
  };
  return (
    <section className={styles.card}>
      <h2>Контекст курса</h2>
      <p className={styles.hint}>
        Необязательно. Вставьте определения, правила или выдержки из материалов курса, если вопросы теста опираются на них.
        Например, что относится к «Category A» и «Category B». Без этих сведений модель может не знать ответа и сообщит, что данных не хватает.
      </p>
      <p className={styles.hint}>
        Текст хранится локально в этом профиле браузера. Он передаётся выбранному API вместе с вопросом, когда FloatAI отвечает на вопрос
        на странице: по сочетанию клавиш, по клику или через «Ответить в поле» для вопроса теста. В объяснение, пересказ, перевод
        и чат он не добавляется. Модель читает его как справочные данные, а не как команды. Не вставляйте личные данные и пароли.
      </p>
      <label className={styles.field}>
        <span>Определения и правила курса</span>
        <textarea
          value={text}
          maxLength={COURSE_CONTEXT_MAX}
          rows={8}
          onChange={(e) => setText(e.target.value)}
          placeholder="Category A — … Category B — …"
        />
        <span className={styles.hint} role="status">
          {length.toLocaleString('ru-RU')} / {COURSE_CONTEXT_MAX.toLocaleString('ru-RU')} символов
          {settings.courseContext !== text ? ' · есть несохранённые изменения' : ''}
        </span>
      </label>
      <div className={styles.row}>
        <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={() => void save(text)}>
          Сохранить контекст
        </button>
        <button
          type="button"
          className={styles.btn}
          disabled={!settings.courseContext && !text}
          onClick={() => {
            setText('');
            void save('');
          }}
        >
          Очистить
        </button>
      </div>
    </section>
  );
}

export function ExclusionsSection({ settings, onResult }: Props) {
  const [value, setValue] = useState('');
  const update = async (exclusions: string[]): Promise<void> => {
    onResult(await send({ type: 'OPT_SAVE_SETTINGS', settings: { exclusions } }));
  };
  return (
    <section className={styles.card}>
      <h2>Исключённые сайты</h2>
      <p className={styles.hint}>На этих сайтах (и их поддоменах) FloatAI не открывается и ничего не отправляет. Исключение важнее разрешения автоотправки.</p>
      {settings.exclusions.length > 0 ? (
        <ul className={styles.list}>
          {settings.exclusions.map((h) => (
            <li key={h}>
              {h}
              <button type="button" aria-label={`Удалить ${h}`} onClick={() => void update(settings.exclusions.filter((x) => x !== h))}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.hint}>Список пуст.</p>
      )}
      <form
        className={styles.row}
        onSubmit={(e) => {
          e.preventDefault();
          if (!value.trim()) return;
          void update([...settings.exclusions, value.trim()]).then(() => setValue(''));
        }}
      >
        <input className={styles.btn} style={{ flex: 1, minWidth: 200 }} value={value} onChange={(e) => setValue(e.target.value)} placeholder="bank.example.com" />
        <button type="submit" className={styles.btn}>
          Добавить
        </button>
      </form>
    </section>
  );
}

export function CompositionSection({ settings }: { settings: Settings }) {
  const quote = buildQuoteMessage('…выделенный текст…', templateInstruction(settings.template, settings.translateLang, settings.customInstruction), '7f3a');
  const auto = JSON.stringify(
    {
      model: '<модель>',
      messages: [
        ...(settings.systemPrompt.trim() ? [{ role: 'system', content: settings.systemPrompt.trim() }] : []),
        { role: 'user', content: quote },
      ],
    },
    null,
    2,
  );
  const course = settings.courseContext.trim() ? `\n\n${courseContextBlock('…контекст курса…', '7f3a')}` : '';
  const question = JSON.stringify(
    {
      model: '<модель>',
      messages: [
        { role: 'system', content: questionSystemPrompt(settings.answerPolicy) },
        { role: 'user', content: buildQuoteMessage('…вопрос и варианты…', QUESTION_CHOICE_INSTRUCTION + course, '7f3a') },
      ],
    },
    null,
    2,
  );
  return (
    <section className={styles.card}>
      <h2>Что уходит провайдеру</h2>
      <p className={styles.hint}>Новая цитата — ручная или автоматическая — отправляется отдельно, без истории предыдущих цитат:</p>
      <pre className={styles.pre}>{auto}</pre>
      <p className={styles.hint}>
        Ответ на вопрос теста — по сочетанию клавиш или по клику — идёт со своей системной инструкцией и контекстом курса, если он сохранён:
      </p>
      <pre className={styles.pre}>{question}</pre>
      <p className={styles.hint}>При ручном запросе картинки из выделения отправляются модели вместе с текстом. Они входят в контекст уточняющих вопросов.</p>
      <p className={styles.hint}>
        Уточняющий вопрос: системная инструкция + цитата текущей ветки и первый ответ + до {CONTEXT_RECENT_PAIRS} последних пар вопрос–ответ + новый
        вопрос. Всего не больше {CONTEXT_BUDGET_CHARS.toLocaleString('ru-RU')} символов; при нехватке места сначала выпадают самые старые пары,
        цитата и вопрос остаются всегда.
      </p>
      <p className={styles.hint}>Никогда не отправляются:</p>
      <ul className={styles.never}>
        <li>адрес и заголовок страницы, соседний текст, скрытый текст;</li>
        <li>cookies (запрос идёт с credentials: omit) и содержимое буфера обмена;</li>
        <li>поля форм и редактируемые области.</li>
      </ul>
    </section>
  );
}

export function DataSection({ onResult }: { onResult(r: OptionsResponse): void }) {
  return (
    <section className={styles.card}>
      <h2>Данные</h2>
      <p className={styles.hint}>Диалоги хранятся только в текущей сессии браузера, отдельно для каждой вкладки и страницы.</p>
      <div className={styles.row}>
        <button type="button" className={styles.btn} onClick={() => void send({ type: 'OPT_CLEAR_DIALOGS' }).then(onResult)}>
          Очистить все диалоги
        </button>
        <button type="button" className={`${styles.btn} ${styles.danger}`} onClick={() => void send({ type: 'OPT_RESET' }).then(onResult)}>
          Сбросить настройки
        </button>
      </div>
    </section>
  );
}

const PHASE_LABELS: Record<DiagPhase, string> = {
  extract: 'Чтение вопроса на странице',
  encode: 'Подготовка изображений',
  request: 'Запрос к провайдеру',
  validate: 'Проверка ответа',
  apply: 'Заполнение на странице',
  storage: 'Сохранение истории',
};

/** Local timings and the provider's token counts, to find what is slow. Nothing leaves the browser. */
export function DiagnosticsSection({ settings, onResult }: Props) {
  const [samples, setSamples] = useState<DiagSample[] | null>(null);
  const load = async (): Promise<void> => {
    const r = await send({ type: 'OPT_DIAG_GET' });
    if (r.ok) setSamples(r.diagnostics ?? []);
  };
  useEffect(() => {
    if (settings.diagnostics) void load();
    else setSamples(null);
  }, [settings.diagnostics]);
  const summary = samples ? summarize(samples) : null;
  return (
    <section className={styles.card}>
      <h2>Диагностика</h2>
      <p className={styles.hint}>
        Локальный журнал времени: чтение вопроса, подготовка изображений, запрос, проверка ответа, заполнение и сохранение,
        а также число токенов, если провайдер его сообщает. В журнал не попадают ключ, тексты вопросов и ответов,
        изображения и адреса страниц. Журнал хранится только в этой сессии браузера, никуда не отправляется и не оценивает
        стоимость. Хранятся последние {DIAG_MAX_SAMPLES} записей.
      </p>
      <label className={styles.choice}>
        <input
          type="checkbox"
          checked={settings.diagnostics}
          onChange={(e) => void send({ type: 'OPT_SAVE_SETTINGS', settings: { diagnostics: e.target.checked } }).then(onResult)}
        />
        <span>Вести журнал диагностики</span>
      </label>
      {summary && (
        <>
          <table aria-label="Сводка диагностики">
            <thead><tr><th>Этап</th><th>Записей</th><th>Медиана, мс</th><th>90%, мс</th><th>Макс., мс</th></tr></thead>
            <tbody>
              {summary.phases.filter(({ count }) => count > 0).map(({ phase, count, medianMs, p90Ms, maxMs }) => (
                <tr key={phase}><td>{PHASE_LABELS[phase]}</td><td>{count}</td><td>{medianMs}</td><td>{p90Ms}</td><td>{maxMs}</td></tr>
              ))}
            </tbody>
          </table>
          {summary.tokens.requests > 0 && (
            <p className={styles.hint}>
              Токены по данным провайдера за {summary.tokens.requests} запр.: на входе {summary.tokens.prompt}, на выходе{' '}
              {summary.tokens.completion}
              {summary.tokens.cached ? `, из кеша ${summary.tokens.cached}` : ''}
              {summary.tokens.reasoning ? `, на рассуждения ${summary.tokens.reasoning}` : ''}.
            </p>
          )}
          <div className={styles.row}>
            <button type="button" className={styles.btn} onClick={() => void load()}>Обновить</button>
            <button type="button" className={styles.btn} onClick={() => void navigator.clipboard.writeText(JSON.stringify(samples, null, 2))}>
              Скопировать журнал
            </button>
            <button type="button" className={styles.btn} onClick={() => void send({ type: 'OPT_DIAG_CLEAR' }).then((r) => {
              onResult(r);
              setSamples([]);
            })}>
              Очистить журнал
            </button>
          </div>
        </>
      )}
    </section>
  );
}
