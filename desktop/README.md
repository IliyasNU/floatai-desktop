# FloatAI for Windows

FloatAI for Windows is a small chat that lives in the system tray. You can send it pasted text, the text you selected
in another program, or a picture of a screen area. It sends them to the AI provider you set up, with your own API key.
You can copy the answer, or type it into the field you chose before you asked.

It works without the FloatAI browser extension. The extension keeps working as before; this app does not change it.

The app is in Russian, like the extension.

## Install

Run `FloatAI-Setup-0.3.4.exe`. It installs for the current user only (no administrator rights), into
`%LOCALAPPDATA%\Programs\FloatAI`, and adds a Start menu and a desktop shortcut.

The installer is not code-signed. Windows SmartScreen may show "Windows protected your PC"; choose "More info" →
"Run anyway" only if you built or trust the file.

To remove the app, use Settings → Apps → Installed apps → FloatAI. Your settings stay in `%APPDATA%\FloatAI`; delete
that folder to remove them too.

## Get started

1. Open FloatAI. On the first start it opens the settings.
2. Choose a provider, check the Base URL, paste your API key, and enter a model. "Загрузить модели" loads the list if the
   provider offers one. Press "Сохранить".
3. Press "Проверить" to send one short test request.
4. Close the window with ✕. FloatAI keeps running in the tray. Use "Выход" in the tray menu to quit.

Any OpenAI-compatible Chat Completions API works: OpenAI, OpenRouter, Google Gemini (compatible mode), DeepSeek, Groq,
Mistral, a local Ollama or LM Studio, or another address. Images need a model that accepts images.

## Ways to ask

| Action | Default shortcut | What happens |
| --- | --- | --- |
| Open or hide the window | Ctrl+Alt+Q | Also remembers the field you are in, for "Вставить в поле". |
| Send selected text | Ctrl+Alt+S | Reads the selection in the active program and shows it above the question box. |
| Screen area | Ctrl+Alt+A | Freezes the screen; drag a rectangle; Esc cancels. |
| Paste | Ctrl+V in the question box | Text, or an image from the clipboard. |

Nothing is sent until you press Enter or the send button. Above the question box you always see the text or image
that will be sent, and you can remove it.

You can change or turn off each shortcut in the settings. If another program already uses a shortcut, the settings say
so and FloatAI does not take it.

## How FloatAI reads selected text

1. First it asks Windows UI Automation (the accessibility interface) for the selection. This does not touch the
   clipboard. It works in Chrome, Edge, Word, Notepad, most Windows text boxes and many other programs.
2. If a program does not give its selection that way, FloatAI can press Ctrl+C for you. This happens only when you press
   the shortcut, and you can turn it off in the settings. FloatAI:
   - saves the clipboard first and puts it back right after reading the copy;
   - does not use the clipboard at all if the copy did not change it, so it never sends old clipboard content;
   - does not put the old content back if something else changed the clipboard in the meantime;
   - refuses to copy if the clipboard holds data it could not put back (rare: some old graphics formats).

   Note: a copy made this way may appear in the Windows clipboard history (Win+V), as any copy would.
3. Password fields are never read.

## How "Вставить в поле" works

1. Click into the field where the answer should go, then press Ctrl+Alt+Q. FloatAI remembers that field. The bottom
   line of the window shows it, for example "Поле: Chrome · «Ответ»".
2. Ask your question and wait for the answer.
3. Press "Вставить в поле". FloatAI goes back to that window and checks again that:
   - the window still exists and belongs to the same program;
   - the same field is active;
   - the field text has not changed since you pressed the shortcut;
   - it is not a password field and not read-only;
   - no text is selected in the field (selected text would be replaced, so FloatAI asks first).

   If any check fails, the answer stays in FloatAI and the window explains why.
4. A one-line answer is typed as text. It never presses Enter, Tab, Submit or Next.
   An answer with line breaks is pasted with Ctrl+V. FloatAI puts your clipboard back afterwards, unless something
   else changed it during the paste. A single-line field may keep only the first line.

If you switched to another window while waiting, that is fine: the answer still goes only to the field you chose,
never to the window that is active now.

Windows does not allow normal programs to type into programs that run as administrator. FloatAI tells you when it
detects such a window.

## Data and privacy

- Requests go only to the Base URL you set, when you send a chat message, test the connection, press "Получить ответ"
  in the Moodle panel, or click a question with automatic answering enabled. Loading models also contacts that provider.
  FloatAI does not run a local server. Click mode listens for mouse events locally; automatic click mode captures images from the clicked question when automatic answering is enabled.
  Manual image requests use the preview workflow below.
- The API key is stored per Base URL in `%APPDATA%\FloatAI\secrets.json`, encrypted with Windows (Electron
  safeStorage / DPAPI). It is never sent to another address and never reaches the chat window. "Удалить ключ" removes
  it from the disk.
- Settings are in `%APPDATA%\FloatAI\settings.json`. The chat history is kept in memory only and is gone when you quit.
- When moving a profile, keep its `Local State` together with `secrets.json`: Electron needs the profile's encryption
  metadata too. Copying only the encrypted secrets file can leave the key unreadable. The same Windows account is
  required. Launching through a packaged desktop app can redirect this folder into that app's `LocalCache\Roaming`;
  a normal upgrade preserves the current profile, but changing launch context may require an explicit profile move.
- The log `%APPDATA%\FloatAI\logs\floatai.log` records events (request started, status, duration). It never records
  questions, answers, selected text, window titles or keys.
- "Запускать вместе с Windows" adds a normal Windows "Run" entry. At startup FloatAI only shows its tray icon.

## Moodle questions (desktop 0.3.0)

The chat has a **Moodle · ответить на вопрос** panel. It uses Windows UI Automation, without a browser extension,
DOM access or a debugging port. Standard fields and drop zones use accessibility identities; free markers use freshly checked image coordinates. To use it:

1. Open an editable Moodle quiz attempt in Chrome and press Ctrl+Alt+Q (or your configured FloatAI shortcut).
2. Open the Moodle panel and press **Прочитать Moodle**. This reads the chosen browser locally; it sends no API request.
   Lists may open and close briefly while FloatAI reads their choices.
3. Select one question. Check the text, field markers and choices. Optionally add course definitions or rules in the
   context box. Only this question and that context go to the provider.
4. Press **Получить ответ**. The model returns structured values, which FloatAI validates before showing a preview.
   **Остановить** cancels the request; a cancelled, incomplete or invalid response cannot be applied.
5. Press **Применить к вопросу**. FloatAI returns to the chosen browser and checks its process, question text,
   control identities, choices and current answers against the snapshot before writing. It verifies each write.
   It never presses Next, Check, Submit, or Finish. Read the page again before asking another question.

FloatAI estimates the most likely answer from the question, choices, optional context and general knowledge. Missing local
category definitions alone do not force a refusal. Estimates can be wrong and are not verified course policy. This does
not add web search. Essential unreadable or missing task data can still prevent an answer.

The first adapter handles radio buttons (single choice and true/false), checkboxes, empty text/number fields,
separate unit radios or lists, flat drop-down lists (matching and missing words), and Cloze combinations of these
controls. Text answers must be one line. Numeric fields exposed as plain text cannot be distinguished reliably;
the model is asked to follow the question's number format, but FloatAI does not prove that a number is correct.

Existing answers, duplicate choice labels, unavailable controls and incomplete accessibility snapshots are refused.
A change to **any question on the page** invalidates the snapshot. This conservative rule protects neighboring
drafts too. Applying is one-shot, even after failure. If a later write fails, earlier writes may remain: the panel
reports how many were verified and asks you to check the page. There is no automatic rollback or retry.

### Click mode

In settings, enable **Выбирать вопрос Moodle по клику на текст условия**. Click the question condition in Chrome:
FloatAI identifies the question without a shortcut and keeps the chat hidden. Open it yourself to inspect the status. It keeps listening after navigation in the
same window. The preference survives a restart. The optional second checkbox sends the clicked question to your
provider and applies the answer automatically, including pictures and formulas in the question and in the options.
They are captured and checked locally, then sent with the clicked question in one request. Leave automatic answering
off to review each answer manually. Browser control labels, answer options and unrelated pages do not trigger requests.
The window never opens by itself. The result, or the reason nothing was written, is in the Moodle panel and in the
tooltip of the tray icon. FloatAI never presses Next, Check, Submit or Finish, and it never repeats a paid request on
its own. A new click inside the quiz attempt (another question, an answer, a field) cancels a pending automatic
answer. Scrolling, dragging the browser's scroll bar and clicks outside the attempt form or in other programs do not;
the question and pictures are still checked before writing, and the browser must be the active window again by then.
If FloatAI cannot identify the clicked spot quickly, it says so in the status and you click again. A failed/restarted
helper stops the mode, and FloatAI saves that disabled state when the settings file is writable. The tray menu can
stop click mode and an in-progress application.

### Images and essays

In the manual panel, for a question with pictures or formulas, press **Подготовить изображения**. FloatAI scrolls each
one into view and captures only its own rectangle, in exact screen pixels. Check the pictures and their labels in the
panel, then request the answer. Before writing, FloatAI captures them again and compares the bytes; any visual change
requires a fresh answer. Because the crop is pixel-exact, scrolling in between does not cause a false change.
Pictures and formulas must fit fully within the browser viewport and one monitor. At most twelve per question.

How pictures are matched to their place:

- Each picture gets a placeholder such as `[Image I2]` at its place in the question text or in an answer option, and
  the picture is sent right after a label that names the same placeholder and its owner, for example
  `F1, option 2 (b.)`. Alt texts are sent only as a hint; repeated or meaningless alts (like file names) are fine.
- A picture belongs to an option only if Moodle's label for that option contains it, or if the option's accessible
  name is exactly the text and alt texts that follow it. Pictures before the first option belong to the question
  text. A picture after the options that cannot be matched this way is refused with a status; FloatAI never guesses
  by order or position.
- Chrome hides pictures with an empty alt. If Moodle's option label is still visible, FloatAI captures the whole
  option (`[Option area A1]`). If not, the question is refused, because the option has no readable content.

Formulas (MathJax or MathML): Windows accessibility gives only a flat list of symbols. Fractions, roots, limits and
matrix rows are lost, and different expressions can read the same. FloatAI never sends that list. It sends each
rendered formula as a picture with a `[Formula M1]` placeholder and its owner, with a small margin above and below
for limits and roots. TeX that a page shows without MathJax is exact and is sent as text. While MathJax is still
rendering, the question is refused until you click again. Formulas inside pictures are ordinary pictures. Plain text
such as `3x + 5 = 20` stays text.

Visible top-level windows above the browser (including native password/save popups) cause a refusal if they overlap
the image. An accessibility hit-test grid also detects many page overlays. Close an obstructing popup and prepare
again. This is conservative: transparent overlays, animated images and pictures that change on hover may be refused. The grid cannot prove that
no small same-window overlay appeared between checks; inspect the page and use manual preview when needed. This is not background screen recording.

Plain and monospaced essays, and an empty TinyMCE editor in its Moodle answer iframe, accept plain text with
paragraphs. TinyMCE uses an explicit clipboard paste after checking the exact editor, editability and empty content.
The previous clipboard is restored only if it has not changed. Existing drafts/templates and embedded images in the
editor are protected. A clipboard with unsupported formats is refused. FloatAI does not submit the essay.

### Drag and drop, markers and ordering

- Text blanks (`ddwtos`) and fixed image drop zones (`ddimageortext`) use Moodle's keyboard path. Each cycle is
  checked against the zone, choice group and already placed items. Reusable choices are supported; duplicate labels
  within one group are refused rather than guessed.
- Vertical and horizontal Ordering uses the widget's move buttons, re-reading and checking the item order after
  every move. The model supplies a complete permutation of the numbered items, not control IDs.
- Free image markers (`ddmarker`) require image preparation (automatic in automatic click mode). The model returns positions relative to the fresh
  background. FloatAI checks the image, viewport, marker identity and destination, then moves the pointer and verifies
  placement. It stops if the pointer moves unexpectedly, focus changes or the operation is cancelled. Do not use
  the mouse during application. Up to five uses of a marker are supported, including reusable and finite repeated
  markers. Ambiguous labels, existing placements and covered destinations are refused.

Press **Остановить** or **Esc** to stop an application between actions. Cancellation is signaled independently of the
helper's command queue. A blocked Windows UI Automation call still has to return before the next cancellation check;
a command timeout stops that helper and invalidates the snapshot. Commands are never automatically replayed. A partial
failure identifies the field and reports how many fields were verified. It does not roll back: partial cycles,
marker positions or sorting moves can remain, and must be checked on the page before continuing. FloatAI never presses
Next, Check, Submit or Finish.

### Validation and running the checks

202 unit tests cover the adapters, stale sessions, independent cancellation, provider/stream faults, local storage,
log masking and helper restarts. 33 of them run on real Chrome accessibility trees of the picture and formula quiz.

Release 0.3.4 was checked on an isolated Moodle 4.5.16+ stand with Windows display scaling 125%: in click mode, all 17
picture and formula questions were answered from one click each with one request each, saved with Moodle's Next
button and read back from the server; the window never appeared. A picture or formula changed while waiting, a
provider error, a model refusal and a new click in the attempt were all reported without writing anything. Scrolling
with the wheel, a click outside the attempt form and the mouse pointer over a picture did not cancel or spoil the
answer. The manual panel was checked on pictures, formula options, empty-alt options and a changed formula.
API tests use a mock provider. A separate run with the user's own provider (17 requests on the same synthetic
questions) answered 16 correctly; one nested fraction was answered wrongly once and correctly when asked again.
That shows the pictures reach the model, not that every answer is right.

The production path was tested in Chrome on an isolated Moodle 4.5.16+ server: choices, text, numbers/units, matching,
gapselect, Cloze, essays/TinyMCE, text/image drop zones, both Ordering layouts and ordinary/repeated markers. The tests
saved with Moodle's own Next button and checked fresh server responses. They verify transfer and persistence, not AI
answer accuracy. Edge is accepted by the helper but was not tested separately. Firefox is not supported by this
adapter. Grouped lists, other rich editors and plugin-specific widgets are not universally supported.

Run `npm run build` first. For local browser fixtures use:

```powershell
npx playwright test moodle.spec.ts click.spec.ts cancel-apply.spec.ts
```

For real Moodle, prepare a fresh isolated stand with `tests/moodle-stand` in the parent repository, set
`FLOATAI_DESKTOP_MOODLE_URL=http://localhost:<port>`, then run `moodle-stand.spec.ts`, `moodle-drag.spec.ts` and
`moodle-media.spec.ts`. These tests use the synthetic stand account and quiz (`cmid=1`), not a real course. Reset
attempts with the matching Docker project before repeating them. For the picture and formula tests, also set
`FLOATAI_STAND_PROJECT` to that Docker project: `moodle-media.spec.ts` then runs `tests/moodle-media.php` in the stand
before each test. It recreates only the synthetic FLOATAI-DESKTOP-MEDIA course (17 questions: pictures in the text and
options, a number answer, checkboxes, a long question, empty alts, plain-text maths, MathJax fractions, roots, a nested
fraction, a matrix, a sum and an integral, a formula picture, options that differ only in brackets or the fraction bar,
mixed text with formula and picture, native MathML) and switches MathJax on in that course only. The fake provider
checks what it receives (placeholders, labels, readable pixels, whole formulas, no flattened symbols) and computes the
picture answers from the received pixels, so a wrong picture binding gives a wrong answer and fails the test. Tests create separate Chrome and
FloatAI profiles, disable password saving in those test profiles, and never use the user's browser profile or API key.

See [the Moodle notes](docs/moodle-accessibility.md) for the original UIA research and implementation details.

## Current limits

- Windows 10 and 11, x64. The helper needs .NET Framework 4.8, which is part of Windows 10 (1903 and later) and 11.
- FloatAI does not see the page code (DOM) of a browser. Everything it knows about a page comes from Windows
  accessibility and from screen pictures.
- Some programs do not report their selection or the active field. Then use copy and paste.
- A screen area must be on one monitor.
- Answers are not checked for correctness. Read them before you use them.
- A picture with an empty alt inside the question text is invisible to Windows accessibility, so FloatAI cannot send
  it. The model is told to refuse if the text mentions a picture it did not get, but that is not guaranteed.
- Pictures and formulas larger than the browser window, animated pictures and content that changes on hover are
  refused. Formula pictures show what MathJax drew; FloatAI does not turn them into text.
- Compatibility depends on the Moodle renderer, browser accessibility support and Windows focus behavior. Unknown or
  ambiguous widgets are refused; use the chat and manual transfer for them.

## Development

Requirements: Node.js 22 or later and Windows with .NET Framework 4.8.

```powershell
cd desktop
npm install
npm run dev        # build and start the development version
npm run check      # types, lint, unit tests and build
npm run test:e2e   # end-to-end tests with a mock provider (uses the real desktop: do not touch mouse or keyboard)
npm run dist       # build release\FloatAI-Setup-<version>.exe
```

To run the end-to-end tests against an installed copy:

```powershell
$env:FLOATAI_APP_EXE = "$env:LOCALAPPDATA\Programs\FloatAI\FloatAI.exe"; npx playwright test
```

### Layout

| Folder | What is in it |
| --- | --- |
| `src/main` | Main process: windows, tray, shortcuts, autostart, settings, key storage, API requests, screen capture. |
| `src/preload` | The small typed bridge between the window and the main process. |
| `src/renderer` | The chat window, the settings and the capture overlay (React). |
| `src/core` | Code without Electron: provider client and streaming, prompts, settings schema, shortcuts, target checks, geometry. |
| `src/platform/windows` | `FloatAIHelper.exe` (C#, built with the C# compiler of .NET Framework) and its client: UI Automation, keyboard input, clipboard. |
| `tests/unit` | Unit tests (Vitest). |
| `tests/e2e` | Electron tests (Playwright) with a mock provider and a small Windows Forms test program. |

Security: the window runs with `contextIsolation`, `sandbox` and without Node. The main process checks the sender and
the arguments of every IPC call. The helper talks only to FloatAI through its standard input and output.
