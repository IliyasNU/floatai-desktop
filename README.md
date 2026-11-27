# FloatAI

FloatAI is a Chrome and Edge extension for asking AI about text on a page. Highlight a passage, click **Ask FloatAI**, and get an answer in a floating window. You can ask follow-up questions in the same chat.

Use your own model and API key. FloatAI sends requests directly to your OpenAI-compatible provider and runs without a separate backend.

## Install locally

You need Node.js 20 or newer and Chrome or Edge 127 or newer.

```bash
npm ci
npm run build
```

1. Open `chrome://extensions` or `edge://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `dist/` folder.
4. Pin FloatAI to the toolbar so it is easy to open.

To update a local build, run `npm run build` again and click **Reload** on the extension card. Your saved API key stays in this browser profile. Reopen FloatAI on the page. When upgrading from 0.1.8 or earlier, you may need to enter the key once because those versions only kept it for the browser session. The public key in `extension-key.pub` keeps the unpacked extension ID stable across build paths.

## Get started

The current extension UI is in Russian.

1. Open a regular web page, click the FloatAI icon, and open settings.
2. Enter your provider's Base URL and API key. You can choose an OpenAI example right away. The model list loads automatically when a saved key and provider permission are available. Use **Load model list** to refresh it or enter a model ID manually. The OpenAI Base URL is `https://api.openai.com/v1`.
3. Save and grant access to the API host, then run the connection test.
4. Return to the page, highlight a passage, and click **Спросить FloatAI** (Ask FloatAI).

You can explain, summarize, translate, or analyze a passage, or use your own instructions. The chat supports follow-up questions, basic Markdown, copying, clearing, and stopping a request. You can move, resize, minimize, or hide the window and adjust the background opacity.

The compact window has a translucent background. Open the three-dot menu to adjust opacity or find form replies, auto-send, and settings. Click the FloatAI toolbar icon to bring the window back after hiding it.

## Select an answer on the page

Select one question with all its answer choices and press **Ctrl+Shift+2**. In a Moodle quiz, a few words are enough (see below). FloatAI sends your selection to the provider and checks a standard radio button when its label matches the suggested answer. For choices that are plain text, FloatAI highlights the answer. The chat closes during this action. You review the selection and submit the form yourself.

FloatAI settings show the shortcut assigned in Chrome. If it is missing, assign one under **Отметить вариант по выделенному тексту** in `chrome://extensions/shortcuts`, or use **Отметить вариант по выделению** in the FloatAI window menu. Hover over the FloatAI toolbar icon to check the result.

## Answer a Moodle question

In a Moodle quiz, select a question or just a few words from it and press **Ctrl+Shift+2**. You don't need to select the answer choices. The selection disappears right away, and FloatAI finds the question text and its choices by itself. When the reply arrives, FloatAI checks the suggested radio button or checkboxes, or puts the answer into the empty box. This works for single-answer questions, multiple-answer questions with checkboxes, and questions with one text box, text area, or number box. For a number box, FloatAI inserts the reply only if it is a number. The window stays hidden, and FloatAI never presses Enter, **Next page**, or **Submit**. Select the next question and press the shortcut again to answer it. Earlier answers stay in place.

FloatAI sends the question text, its choices, and their images. A picture choice stays linked to its own radio button. FloatAI leaves out the quiz navigation, the question number and status, buttons, other questions, and answers already given. Nothing is sent if the selection covers two questions, the question has more than one answer box or group of choices, or an answer is already chosen. If you pick an answer or type in the box before the reply arrives, even if you delete it again, FloatAI leaves the question alone. The same happens if Moodle replaces the question. The reply stays in the FloatAI chat, and anything you select while you wait stays selected. Hover over the FloatAI toolbar icon to check the result.

## Answer a Moodle question with a click

In FloatAI settings, under **Режим ответа на вопрос** (answer mode), choose **По клику** (by click) and click **Сохранить**. The default mode is **По выделению** (by selection), which works as described above.

Open the quiz and start FloatAI once in that tab: click its icon or press the shortcut. Pressing the shortcut with nothing selected is enough: the toolbar icon title then says **Режим «По клику»: нажмите на текст вопроса** (click the question text). After **Next page**, FloatAI starts again by itself on every page of the same site that has a Moodle question, with its window hidden. If you leave the site in that tab, start FloatAI again when you come back. Then click the text of a question. FloatAI finds that question and sends its text, choices, and images. It answers just like the shortcut: it checks the suggested radio button or checkboxes, or puts the answer into the only empty box. The window hides, and FloatAI never submits the form. Click the next question to answer it.

Only a plain click on the question text counts. Links, buttons, answer choices, boxes, the FloatAI window, and other clickable parts of the page work as usual and send nothing. A double click or selecting text with the mouse sends nothing either. FloatAI waits half a second after a click to tell it from a double click. One click sends at most one request. While a reply is pending, more clicks only show **Дождитесь текущего ответа** (wait for the current reply) in the toolbar icon title.

If FloatAI can't tell what to fill, the toolbar icon title says why and nothing is sent. This happens when the question has several boxes or groups of choices, is already answered, or has more than one question text. When the reply arrives, the same checks as for the shortcut apply. If you changed the answer, Moodle replaced the question, or the tab is inactive, FloatAI leaves the question alone and keeps the reply in the chat. The shortcut, the chat, and other sites work the same in both modes.

## Use images from the page

Choose a model that accepts images. Select the text and images together, then click **Спросить FloatAI** or press **Ctrl+Shift+2** for multiple choice. FloatAI sends up to eight loaded images from your selection. When the answer is an image inside a radio label, FloatAI checks that option.

Images go to your provider when you run the action. A picture with a transparent background goes on the color it has on the page, so a black icon stays visible to the model. If the browser restricts access to an image, for example one loaded from another site, FloatAI sends nothing and shows which image it could not read. For a Moodle question, answer that question yourself. Images stay in the browser session with the quote so that follow-up questions can use them.

## Draft a reply in a text box

Open the FloatAI menu and choose **Ответить в поле** (Draft a reply in a text box). Click an empty text or number box on the page. FloatAI shows the nearby page text it will send to your provider. In a Moodle quiz, the preview shows only the question that owns the box. Click **Отправить и скрыть** (Send and hide) to hide the window and put the reply into that field. You can review and edit the draft before you send the form yourself. If the field changes or the tab is inactive when the reply arrives, the draft stays in your FloatAI chat.

If the same task has unanswered radio questions, the preview also lists their choices. FloatAI can select one option per group and fill the text box with one request. Check the draft and selected options before submitting. This works with standard radio inputs that have visible labels.

## Auto-send

Auto-send starts off. Turn it on for the current page and pick a delay from 0.5 to 30 seconds. The default is 2 seconds. FloatAI waits for the selection to settle before sending it. While a request is running, only the latest eligible selection can wait in the queue. The extension skips duplicate automatic submissions and caps automatic requests at 20 per minute.

The indicator and pause button stay visible when the window is minimized. Leaving the page resets auto-send.

## Data and permissions

- A new selection sends the selected passage, the chosen template, and your system prompt. A follow-up also sends a limited amount of context from the current thread.
- A field reply sends the text shown in the preview. A Moodle answer from the shortcut or a click sends the text, choices, and images of that one question.
- Requests use the provider you configured and exclude the page URL, title, cookies, and clipboard contents. Other page text goes only as described above.
- Settings, window layout, and the API configuration stay in this browser profile. The API key survives browser restarts and extension reloads. It uses local extension storage, is not synced to your browser account, and is available only to trusted extension code. This is not an encrypted password vault. Use **Delete key** to remove it; changing the API address also clears the old key. Removing the extension or clearing its storage removes the saved configuration. Chat history still lasts only for the browser session.
- FloatAI gets temporary page access when you click its icon or use the answer shortcut. The browser keeps this access while the tab stays on the same site. In click mode, FloatAI uses it to start again on the next pages with a Moodle question in that tab. Other tabs and other sites get nothing. The API host permission is requested separately when you configure the provider.

## Development

```bash
npm run check        # Type check, lint, unit tests, and build
npm run e2e:install  # Install Playwright Chromium in .playwright/
npm run test:e2e     # Build and test the extension with a local mock API
```

The end-to-end tests use a separate build with test hooks and localhost access. To check your real provider, load the regular `dist/` build, run the connection test with your key, and try a selection and a follow-up.

| Path | What it contains |
| --- | --- |
| `src/background/` | Service worker, permissions, chat state, and API adapter |
| `src/content/` | Text selection and the floating React window |
| `src/options/` | Extension settings |
| `src/explain/` | Message shown on unsupported pages |
| `src/shared/` | Shared types and logic |
| `tests/` | Vitest unit tests and Playwright browser tests |

## Current limits

FloatAI works in the main frame of regular web pages. It skips browser settings pages, PDFs, iframes, and editable fields. It expects an OpenAI-compatible Chat Completions API over HTTPS with a Bearer key. Responses arrive in one piece. Stopping or timing out ends the wait in FloatAI, though your provider may already have processed the request. In Moodle, FloatAI answers radio and checkbox questions and fills standard text, text area, and number boxes. Answer rich text editor, drop-down list, and drag-and-drop questions yourself.
