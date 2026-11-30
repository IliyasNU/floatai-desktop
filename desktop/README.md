# FloatAI for Windows

FloatAI for Windows is a small chat that lives in the system tray. You can send it pasted text, the text you selected
in another program, or a picture of a screen area. It sends them to the AI provider you set up, with your own API key.
You can copy the answer, or type it into the field you chose before you asked.

It works without the FloatAI browser extension. The extension keeps working as before; this app does not change it.

The app is in Russian, like the extension.

## Install

Run `FloatAI-Setup-0.1.0.exe`. It installs for the current user only (no administrator rights), into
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

- Requests go only to the Base URL you set, and only when you send them. FloatAI does not watch the screen and does
  not run a local server.
- The API key is stored per Base URL in `%APPDATA%\FloatAI\secrets.json`, encrypted with Windows (Electron
  safeStorage / DPAPI). It is never sent to another address and never reaches the chat window. "Удалить ключ" removes
  it from the disk.
- Settings are in `%APPDATA%\FloatAI\settings.json`. The chat history is kept in memory only and is gone when you quit.
- The log `%APPDATA%\FloatAI\logs\floatai.log` records events (request started, status, duration). It never records
  questions, answers, selected text, window titles or keys.
- "Запускать вместе с Windows" adds a normal Windows "Run" entry. At startup FloatAI only shows its tray icon.

## Current limits

- Windows 10 and 11, x64. The helper needs .NET Framework 4.8, which is part of Windows 10 (1903 and later) and 11.
- FloatAI does not see the page code (DOM) of a browser. Everything it knows about a page comes from Windows
  accessibility and from screen pictures.
- Some programs do not report their selection or the active field. Then use copy and paste.
- A screen area must be on one monitor.
- Answers are not checked for correctness. Read them before you use them.
- The browser extension still has more Moodle features (filling choices, matching, drag and drop). See
  [the Moodle notes](docs/moodle-accessibility.md) for what the desktop app can and cannot do in Moodle today.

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
