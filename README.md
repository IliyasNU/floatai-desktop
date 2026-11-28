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

To update a local build, run `npm run build` again and click **Reload** on the extension card. If you use a ready-made build folder, replace its files with the new ones, keep the same folder, and click **Reload**. Your saved API key stays in this browser profile. Reopen FloatAI on the page, or reload the page. When upgrading from 0.1.8 or earlier, you may need to enter the key once because those versions only kept it for the browser session. The public key in `extension-key.pub` keeps the unpacked extension ID stable across build paths.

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

In a Moodle quiz, select a question or just a few words from it and press **Ctrl+Shift+2**. You don't need to select the answer choices. The selection disappears right away, and FloatAI finds the question text and its choices by itself. When the reply arrives, FloatAI checks the suggested radio button or checkboxes, puts the answer into the empty box, writes a number and chooses its unit, places the drag-and-drop items, or picks an option in each drop-down list of a matching or missing words question (see below). This works for single-answer questions, multiple-answer questions with checkboxes, True/False questions, questions with one text box, text area, or number box, numbers with a separate unit list or unit buttons, "Drag and drop into text" questions, "Matching" questions, and "Select missing words" questions. For a number box, FloatAI inserts the reply only if it is a number. The window stays hidden, and FloatAI never presses Enter, **Next page**, **Submit**, or **Finish attempt**. Select the next question and press the shortcut again to answer it. Earlier answers stay in place.

FloatAI sends the question text, its choices, and their images. A picture choice stays linked to its own radio button. FloatAI leaves out the quiz navigation, the question number and status, buttons, other questions, and unrelated answers. Composite adapters include the filled parts they need to preserve. Nothing is sent if the selection covers two questions or the layout is not supported. Simple questions need one empty answer target; composite adapters validate their own parts and preserve existing answers. See [Which Moodle questions FloatAI fills](#which-moodle-questions-floatai-fills) for the question types. If you pick an answer or type in the box before the reply arrives, even if you delete it again, FloatAI leaves the question alone. The same happens if Moodle replaces the question. The reply stays in the FloatAI chat, and anything you select while you wait stays selected. Hover over the FloatAI toolbar icon to check the result.

## Answer a Moodle question with a click

Click mode and automatic launch are enabled by default for new settings. Chrome needs permission before automatic launch can work. Open FloatAI settings and click **Включить автозапуск и режим «По клику»** under **Автозапуск**. Chrome asks once for access to HTTPS sites. After you allow it, FloatAI loads quietly in open and new HTTPS tabs, after navigation, and after browser restarts. No icon click or shortcut is needed: click the Moodle question text to request an answer. Loading a page alone sends no API request. You still need a saved API key. Excluded sites and protected browser pages are skipped. Chrome site-access controls can restrict where this works. You can turn automatic launch off in settings; reload open pages to unload their existing FloatAI instance. HTTP pages do not get automatic launch.

In FloatAI settings, under **Режим ответа на вопрос** (answer mode), choose **По клику** (by click) and click **Сохранить**. To use the shortcut on a selection instead, choose **По выделению** (by selection). Existing saved choices are preserved.

Open the quiz and start FloatAI once in that tab: click its icon or press the shortcut. Pressing the shortcut with nothing selected is enough: the toolbar icon title then says **Режим «По клику»: нажмите на текст вопроса** (click the question text). After **Next page**, FloatAI starts again by itself on every page of the same site that has a Moodle question, with its window hidden. If you leave the site in that tab, start FloatAI again when you come back. Then click the text of a question. In a matching question, the text of any row works too. FloatAI finds that question and sends its text, choices, and images. It answers just like the shortcut: it checks the suggested radio button or checkboxes, puts the answer into the only empty box, writes a number and chooses its unit, or picks the options in the drop-down lists. The window hides, and FloatAI never submits the form. Click the next question to answer it.

Only a plain click on the question text counts. Links, buttons, answer choices, boxes, drop-down lists, the FloatAI window, and other clickable parts of the page work as usual and send nothing. A double click or selecting text with the mouse sends nothing either. FloatAI waits half a second after a click to tell it from a double click. One click sends at most one request. While a reply is pending, more clicks only show **Дождитесь текущего ответа** (wait for the current reply) in the toolbar icon title.

If FloatAI can't tell what to fill, the toolbar icon title says why and nothing is sent. This happens when the question has several boxes or groups of choices, is already answered, has more than one question text, or is of a type FloatAI does not fill. When the reply arrives, the same checks as for the shortcut apply. If you changed the answer, Moodle replaced the question, or the tab is inactive, FloatAI leaves the question alone and keeps the reply in the chat. The shortcut, the chat, and other sites work the same in both modes.

## Answer a Moodle drag-and-drop question

FloatAI fills Moodle questions of the type **Drag and drop into text** (`ddwtos`): the blanks are inside the question text, and the items are short pieces of text below it. Select a few words of the question and press the shortcut, or click the question text in click mode. FloatAI sends the question text with every blank marked as `[S1]`, `[S2]`, and so on, plus a list of the items. Each item gets its own ID, so two items with the same text stay apart. The list also says which blanks and items belong together (Moodle colors them as groups) and which items can be used more than once. Blanks you already filled are marked as filled and stay as they are. If every blank is filled, nothing is sent.

The model must reply with JSON that names one item for each empty blank, for example `{"matches":{"S1":"I3","S2":"I1"}}`. FloatAI checks every pair before it touches the page: the blank and the item must exist, belong to the same group, and an item that Moodle allows only once must not be used twice. Then FloatAI places the items with the widget's own keyboard controls, the same way a student can with the Space and arrow keys. This updates the hidden answer that Moodle saves when you go to the next page. FloatAI reports success only after it has checked those saved values. If you drag an item or use the keyboard in the question while FloatAI waits for the reply, or Moodle replaces the question, FloatAI leaves it alone. The proposed matches stay in the chat, so you can place the items yourself.

Core **Drag and drop onto image** and **Drag and drop markers** have separate image adapters below. Unknown drag-and-drop plugins remain unsupported.

## Answer a Moodle matching question

FloatAI fills Moodle **Matching** questions (`qtype_match`): a shared question text, then several rows, each with its own drop-down list, for example scenarios to sort into "Safety" or "Security". **Random short-answer matching** (`randomsamatch`) uses the same Moodle layout and is handled the same way. The local Moodle stand tests it from a few selected words of one row and checks that Moodle keeps the choices. Click mode uses the same code as for Matching but was not run separately on this type. Select a few words of the question text or of one row and press the shortcut, or click the question text or a row text in click mode. One request covers the whole question, however many rows it has.

FloatAI sends the question text, then each row with its text and the options of its list, plus images from the question and the rows. Rows get IDs such as `R1`, `R2`, and options get IDs such as `O1`, `O2`. The same option in several lists keeps the same ID, even when Moodle shows the options in another order. FloatAI never reads meaning into Moodle's own option values. The "Choose..." entry is recognized by its place and value, in any language, and is never offered as an answer. Hidden and disabled options are left out. Rows you already answered are marked as filled and stay as they are. If every row is answered, nothing is sent. Navigation, buttons, the question number and status, hidden feedback, and other questions are left out.

The model must reply with JSON that names one option for each empty row, for example `{"selections":[{"rowId":"R1","optionId":"O2"},{"rowId":"R2","optionId":"O1"}]}`. The same option may be used for several rows. If the model lacks information, it replies `{"selections":null,"reason":"..."}`. FloatAI checks the whole reply before it touches the page: every empty row must appear exactly once, each option must be in that row's own list, and filled, unknown, or repeated rows are not allowed. If anything is wrong, FloatAI changes nothing.

FloatAI then picks the options in the empty lists one by one, and each list gets the same `input` and `change` events as when you pick an option yourself. Moodle saves the choices when you go to the next page. FloatAI reads every list back afterwards and reports success only if all of them hold the proposed options. If you change any list of the question while FloatAI waits for the reply, even if you change it back, or if Moodle replaces the question or its lists, FloatAI leaves the question alone. If the page changes a list while FloatAI fills it, FloatAI stops and says how many lists it filled. The chat shows the result as "row text → chosen option".

**Select missing words** questions are described in the next section, and a number with a separate list of units after that. Embedded answers (Cloze) have a separate composite adapter, described below. Unknown question plugins remain unsupported.

## Answer a Moodle missing words question

FloatAI fills Moodle **Select missing words** questions (`qtype_gapselect`): a passage with a drop-down list in place of each blank. The passage can have several paragraphs, lists, and tables, and the blanks can belong to different groups of words. Select a few words of the passage and press the shortcut, or click the passage in click mode. One request covers every blank.

FloatAI sends the passage with each blank marked as `[B1]`, `[B2]`, and so on, in reading order. Paragraphs and list items stay on their own lines, and each table row stays on one line with ` | ` between its cells. For each blank it sends the words that blank's own list offers. Each word gets an ID such as `O1`, so a word that two groups offer keeps one ID. FloatAI never reads meaning into Moodle's own option values. The empty first entry is never offered as an answer, in any language. Hidden and disabled words are left out. Blanks you already chose are marked as filled and stay as they are. If every blank is chosen, nothing is sent.

The model must reply with JSON that names one word for each empty blank, for example `{"blanks":[{"blankId":"B1","optionId":"O2"},{"blankId":"B2","optionId":"O5"}]}`. The same word may fill several blanks if their lists offer it. If the model lacks information, it replies `{"blanks":null,"reason":"..."}`. FloatAI checks the whole reply before it touches the page: every empty blank must appear exactly once, each word must be in that blank's own list, and filled, unknown, or repeated blanks are not allowed. If anything is wrong, FloatAI changes nothing.

FloatAI then picks the words in the empty blanks one by one, and each list gets the same `input` and `change` events as when you pick a word yourself. Moodle saves the choices when you go to the next page. FloatAI reads every list back afterwards. If you change any list of the question while FloatAI waits, even if you change it back, or if the passage, a list, or its words change, FloatAI leaves the question alone. If the page changes a list while FloatAI fills it, FloatAI stops, says how many blanks it filled, and does not undo them, so it never overwrites a choice you made later. The chat shows the result as "[B1] → word".

FloatAI stops and fills nothing if one list shows the same word twice, because Moodle grades the exact entry and FloatAI cannot tell which one the model means. It also stops if a list sits outside the passage or the passage already contains labels like `[B1]`.

## Answer a Moodle Cloze question

Select a few words of a Cloze passage and use the answer shortcut, or click its passage in click mode. FloatAI reads the parent question, marks each part as `[P1]`, `[P2]`, and sends one request for the empty parts. It handles native text boxes, dropdown lists, horizontal or vertical radio groups, and horizontal or vertical checkbox groups. A Cloze question with only one part still uses this adapter.

Already filled parts stay unchanged. Any checked checkbox makes its entire group filled, including a wrong or partial manual choice. If you edit any part while waiting, even if you undo the edit, the reply stays in chat. Every requested part and allowed option is checked before the first write. An unknown part, ambiguous choice, missing answer or stale control stops automatic filling. If page events interrupt the writes, FloatAI reports the interruption and keeps later manual edits.

Cloze number and short-answer boxes have the same public HTML type. FloatAI does not guess their private grading rules from field width or hidden answers: it sends visible instructions and asks for an exact string. This does not validate the teacher's numeric tolerance or case rules. Image-only choice labels and custom widgets remain unsupported. No Check, Next or Submit action is performed.

## Answer a Moodle Ordering question

Use the shortcut on a few words of the condition, or click the condition in click mode. The core Moodle 4.5 widget can be vertical or horizontal. FloatAI sends the condition and the visible items with local IDs. The reply must be a permutation of all shown items, with no duplicates, extra or missing IDs.

FloatAI presses the widget's own move buttons. It never rearranges the HTML or writes the hidden order itself. After every move it checks the visible list and Moodle's serialized response. A widget that is not initialized, an old layout without move buttons, a changed item or a mismatch stops the operation with a message. Up to 30 visible items are supported; only the shown subset is considered.

A saved/resumed answer is preserved. Human widget interaction after FloatAI activates, including move-and-move-back, stops automatic filling. Unsaved changes made before FloatAI activates cannot be observed. A reply arriving after a manual move stays in chat. The extension does not press Next, Check or Submit; Moodle saves the order when you navigate yourself.

## Answer a visual drag question

For **Drag and drop onto image**, FloatAI sends the background and visible slots with positions relative to that image. It reads item labels/images, groups and reuse rules. The model matches local IDs. FloatAI uses the widget's keyboard controls, verifies visible placement and native responses, and keeps filled slots. It never reads the private grading mapping or initialization blob.

For **Drag and drop markers**, the model proposes normalized background points. FloatAI moves the visible target anchors through the widget's arrow-key controls and verifies saved coordinates. It never reads hidden grading regions. Limits: six labels, eight total points, three copies for unlimited labels, 20 seconds and 12,000 keys. Precision follows the displayed widget scale. Existing placements are preserved by refusing automatic filling of that question.

Both require image-capable models and use existing image budgets. Changed state, missing images or human interaction stop placement. Verified earlier placements stay on interruption, with a message to check them. No hidden response is written directly; Check, Next and Submit remain manual. Both modes and save-and-return are tested on the local stand.

## Draft a Moodle essay

Select a few words of the question and use the shortcut, or click its text in click mode. FloatAI can draft into an empty native plain or monospaced text area, or the same-origin TinyMCE editor tested with Moodle 4.5.16+ and Tiny 7.3.0. The model returns plain text as `{"text":"Draft"}`. Paragraphs stay separate. You review the draft and submit it yourself.

Only explicit word limits in the visible English or Russian condition are checked. Private teacher settings and grading notes are never read. Other languages or unstated limits need your own check. Existing drafts and response templates are preserved. Typing and then deleting while a request is pending cancels automatic insertion, including inside Tiny's frame. Unsupported editors and attachment-only responses are left for manual work; FloatAI never uploads a file.

For Tiny, FloatAI writes text nodes in the visible editable document and lets Moodle save the editor on blur. It verifies the backing response instead of writing the hidden textarea itself. If this confirmation fails, it says to check the visible draft manually. Plain, monospaced and Tiny drafts survive leaving and returning to the page on the local stand. This is draft insertion, not automatic grading.

## Formulas and media limits

Visible native MathML preserves fractions, powers, indices, roots, fences and table rows in the text sent to the model. A fraction such as `(3x + 5) / 2` no longer becomes a flat sequence of operands. Hidden annotations and phantom content are excluded. A partial text selection is not expanded to a whole formula. The stand tests a native fraction and a saved answer; extraction tests cover the additional structures.

Loaded `<img>` pictures still use the existing image path. For automatic Moodle question answers, visible SVG/canvas, MathJax widgets, audio/video, embedded objects and frames in the condition stop the request with a message, because this pipeline cannot reliably read them. Supply a transcript or a readable image/text yourself. These formats, CSS background images and remote documents are not certified by this release. No audio recording, automatic file upload, new permissions or page-world bridge is added. A Description remains no-answer content; you can manually copy useful context into **Контекст курса**.

## Answer a Moodle number with a unit

In **Numerical**, **Calculated**, and **Simple calculated** questions, the teacher can ask for a unit. Sometimes you type the unit into the same box as the number, for example `150 mm`. Then FloatAI handles the question like any other text box and writes the reply as the model gave it. Sometimes the unit is a separate list or a row of buttons, before or after the box. Then FloatAI fills the number and the unit together, with one request.

FloatAI sends the question text, the units you can choose with IDs such as `U1` and `U2`, and whether the unit stands before or after the number. For calculated questions, the text holds the values Moodle shows in your attempt. FloatAI never looks for the answer, the tolerance, or how units convert in hidden page data.

The model must reply with JSON such as `{"number":"12.5","unitId":"U1"}`. The number uses a point as the decimal separator. It can have a minus sign or an exponent such as `1.5e-3`, but no spaces, commas, units, or currency signs. If the model lacks information, it replies `{"number":null,"reason":"..."}`. FloatAI checks the whole reply before it touches the page: the number must be a plain number, and the unit must be one of the question's own units. If anything is wrong, FloatAI changes nothing.

If you already chose a unit, FloatAI keeps it. The model must give the number in that unit, and FloatAI writes only the number. If you already typed a number but chose no unit, FloatAI sends nothing and says so: it does not guess which unit you meant. Choose the unit yourself, or clear the box and ask again. If you type in the box or change the unit while FloatAI waits for the reply, even if you change it back, FloatAI leaves the question alone. Otherwise FloatAI writes the number, chooses the unit the same way a click or a list choice does, and reads both back. Moodle saves them when you go to the next page. The chat shows the result as the page does, for example `2.5 km` or `€ 36`.

**Ответить в поле** fills only the box you click. For a number with a separate unit, use the shortcut or a click on the question text instead.

## Which Moodle questions FloatAI fills

FloatAI first reads the question type that Moodle prints on the question. It fills:

- **Multiple choice** with one answer or several, **True/False**, and **Calculated multichoice**: radio buttons or checkboxes. A question with checkboxes can have only one right answer: the model decides how many to pick.
- **Short answer**, **Numerical**, **Calculated**, and **Simple calculated**: one text box.
- **Essay**: plain or monospaced text areas and the tested Moodle TinyMCE editor, as described below.
- **Numerical**, **Calculated**, and **Simple calculated** with a separate unit list or unit buttons: the number and its unit, as described above.
- **Drag and drop into text**, **Matching** (also **Random short-answer matching**), **Select missing words**, supported **Embedded answers (Cloze)**, core **Ordering**, **Drag and drop onto image**, and **Drag and drop markers**, as described above.

It sends nothing, and says why in the toolbar icon title, for:

- question types it does not know, including question types from plugins, even if they show a plain text box or radio buttons;
- visual widgets whose controls, images or supported limits cannot be verified;
- unsupported media in the condition, unsupported essay editors, existing drafts/templates, and attachment-only responses;
- a **Description**, which has nothing to answer;
- a number you already typed without choosing its unit, so FloatAI never guesses the unit;
- a question whose controls do not look like its type, for example a short-answer question with radio buttons;
- a question shown for review or locked, where every answer control is read-only.

The **Check** and **Try again** buttons and the certainty choice of certainty-based marking stay yours: FloatAI never treats them as answers and never presses them. When you select text in a Moodle question that FloatAI cannot fill, it does not fall back to highlighting text in your selection.

[docs/moodle-capabilities.md](docs/moodle-capabilities.md) lists each question type with the Moodle version, theme, and tests behind it.

## When FloatAI does not use a reply

FloatAI never picks an option at random. If a reply cannot answer the question, the chat says why:

- The model refused, or the provider cut the reply at its length limit or stopped it with a content filter.
- The reply was empty.
- The model said that it did not have enough information, for example `{"answer":null}`. If it gave a reason, the chat shows it.
- The reply was not the JSON that FloatAI asked for, for example prose around the JSON.
- The reply named an option, row, blank, or item that the question does not have, skipped or repeated a row, or broke the question's rules.

For the text box of a question, FloatAI asks for `{"answer":"…"}` with the exact text for the box, or `{"answer":null,"reason":"…"}` when the model cannot answer. The answer is a JSON string, so a task that asks for JSON or code as its answer still works. A reply that says it has no answer is never written into the box. A plain draft from **Ответить в поле** for a box outside a quiz stays plain text. The chat and the page use the same checks.

If a page script changes, disables or hides a later control while FloatAI fills the question, FloatAI stops before that control and says how much it already filled. It never undoes what it wrote.

Open **Исходный ответ модели** (the model's raw reply) under the explanation to see the reply exactly as the provider sent it, and copy it if you like. It never contains your API key or request headers. **Повторить запрос** (ask again) sends one new request for the same question. It is a paid request, so FloatAI sends it only when you click the button. FloatAI reads the question again first, and it fills the question only if it is still unanswered.

## Course context

The default **Выбрать наиболее вероятный ответ** (most likely answer) mode asks the model to estimate an answer from the condition, choices and general knowledge even when a local rule or category definition is missing. The chat labels these requests **Наиболее вероятный ответ**. Estimates can be wrong and are not verified course policy. This mode is also the default when upgrading older settings.

For conservative answers, open **Поведение → Если данных недостаточно**, select **Строгий режим — не угадывать**, and save. In strict mode, missing course definitions can produce an insufficient-context response. For example, the meaning of “Category A” is specific to the institution. Providing course context helps both modes. Neither mode adds web search or changes which Moodle controls the extension supports. Invalid model output and unknown widgets still stop automatic filling.

In FloatAI settings, paste definitions, rules, or excerpts into **Контекст курса** (course context) and click **Сохранить контекст**. The limit is 8,000 characters. Click **Очистить** to remove it. The text stays in this browser profile. FloatAI sends it to your API provider only with requests that answer a question on the page: the shortcut, click mode, and **Ответить в поле** for a quiz question. Explanations, summaries, translations, and the chat never include it. The model treats the course context and the page text as reference data, not as instructions. The chat shows when a question was sent with the course context.

A follow-up question in the chat keeps the course context and the answer mode that its question was sent with, even if you change them in settings later. Follow-up answers are plain text and never change the page. **Повторить** on a failed question sends it again with your current settings; on a failed follow-up it uses the context of its question.

For answering questions, FloatAI uses its own system instruction: the model can use its general knowledge and the course context, with estimation or strict handling of missing information according to your setting. Your **Системная инструкция для чтения** (system instruction for reading) applies to explanations, summaries, translations, analysis, custom instructions, and the chat. If you never changed it, FloatAI replaces the default from 0.1.9 and earlier with the new default. An instruction you wrote yourself stays as it is. FloatAI does not search the web.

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
- A field reply sends the text shown in the preview. A Moodle answer from the shortcut or a click sends the text, choices, and images of that one question. For a drag-and-drop question it sends the question text with its blanks, the item texts, and which blanks are already filled. For a matching question it sends the question text, the row texts, the options of each list, and which rows are already answered. For a missing words question it sends the passage with its blanks, the words each list offers, and which blanks are already chosen. For a number with a separate unit it sends the question text, the unit labels, and the unit you already chose, if any.
- A request that answers a question on the page also sends your course context, if you saved one. No other request sends it.
- Requests use the provider you configured and exclude the page URL, title, cookies, and clipboard contents. Other page text goes only as described above.
- Settings, the course context, window layout, and the API configuration stay in this browser profile. The API key survives browser restarts and extension reloads. It uses local extension storage, is not synced to your browser account, and is available only to trusted extension code. This is not an encrypted password vault. Use **Delete key** to remove it; changing the API address also clears the old key. Removing the extension or clearing its storage removes the saved configuration. Chat history still lasts only for the browser session.
- Chat history has fixed limits: 30 turns and 300 KB of text per page, 3 MB of text for all pages, 2 MB of images per page and 4 MB of images in total. Older images, turns and pages go first. If a long answer has to be shortened, the chat says so, and a shortened answer is never applied to the page. A question whose images were removed cannot be sent again with **Повторить**.
- Automatic launch and the next quiz pages of a tab load only a 3 KB listener for clicks on question text. The rest of FloatAI loads on the first such click, and the chat window loads only when it is shown. All code comes from the extension package.
- **Диагностика** in settings, off by default, keeps a local log of timings and of the token counts your provider reports. It never holds your key, question or answer text, images, or page addresses, and it never leaves the browser.
- Without automatic launch, FloatAI gets temporary page access when you click its icon or use the answer shortcut. The browser keeps this access while the tab stays on the same site. In click mode, FloatAI uses it to start again on the next pages with a Moodle question in that tab. With automatic launch enabled, FloatAI uses the persistent HTTPS site access you granted in Chrome to load in new or restored tabs, without a shortcut. It checks site exclusions before loading and sends a question only after your action. The API key stays in trusted extension storage; permission to run on sites does not expose it to page scripts. The API host permission is requested separately when you configure the provider.

## Development

```bash
npm run check          # Type check, lint, unit tests, and build
npm run e2e:install    # Install Playwright Chromium in .playwright/
npm run test:e2e       # Build and test the extension with a local mock API
npm run check:e2e      # Everything above plus all browser tests; a missing Moodle stand skips its tests
npm run check:release  # The same, but a missing Moodle stand or production build fails the check
```

`check:e2e` and `check:release` print passed, failed and skipped tests separately. The release mode also runs `tests/e2e/production.spec.ts` against the production `dist/` build, without test hooks or preset site access. The toolbar button and the shortcut cannot be pressed in a headless browser, so check them by hand before a release. `FLOATAI_PERF=1 npx playwright test tests/e2e/startupPerf.spec.ts` measures what automatic launch costs on a page.

The end-to-end tests use a separate build with test hooks and localhost access. They answer from a local mock provider and never call a paid API. If Playwright's Chromium does not start, point `FLOATAI_CHROMIUM` to a Chromium or Edge executable. To check your real provider, load the regular `dist/` build, run the connection test with your key, and try a selection and a follow-up.

### Local Moodle stand

`tests/e2e/moodle-stand.spec.ts` runs FloatAI against a real Moodle 4.5 with its own question JavaScript. It uses self-made questions only: a six-blank reference and a sentence with two groups, a repeated label, and a reusable item; single-choice, multiple-choice, and short-answer questions; two matching questions with shuffled options (five incidents to sort into two categories, and countries with their capitals); a random short-answer matching question; three "Select missing words" questions (one blank; two paragraphs and a table with three shuffled groups, a distractor in each group, and a word two groups share; a paragraph and a list); a Cloze question with a drop-down list that FloatAI must not fill; True/False, calculated multichoice with one and with several answers, calculated, and simple calculated questions; numbers with the unit typed in the box, unit buttons, and a unit list, with the unit before or after the number; checkboxes with only one right answer; and a description. Pages 5 and 6 hold the simple types twice, once for selection mode and once for click mode. The tests check that Moodle saves the placed items, the chosen options, the numbers, and the units after you go to another page and come back. The last test finishes the attempt and checks that FloatAI changes nothing on the review page. Without the stand, these tests skip.

You need Docker. The Moodle source is not part of this repository:

```bash
git clone --depth 1 --branch MOODLE_405_STABLE https://github.com/moodle/moodle.git ../moodle-stand/moodle
node tests/moodle-stand/stand.mjs up --moodle ../moodle-stand/moodle   # First run installs Moodle: a few minutes
npm run test:e2e
node tests/moodle-stand/stand.mjs down                                 # Stop it; the data stays in Docker volumes
```

The stand listens on `http://localhost:8765` only. Its test logins are in `tests/moodle-stand/stand.json`. Each test run resets the stand's quiz attempt. To keep a stand that you use for other work untouched, run a separate one with its own Docker volumes and port, and point the tests at it:

```bash
FLOATAI_STAND_PROJECT=floatai-moodle-stand-2 FLOATAI_STAND_PORT=8766 node tests/moodle-stand/stand.mjs up --moodle ../moodle-stand/moodle
FLOATAI_STAND_PROJECT=floatai-moodle-stand-2 FLOATAI_STAND_PORT=8766 FLOATAI_STAND_URL=http://localhost:8766 npm run check:release
```

| Path | What it contains |
| --- | --- |
| `src/background/` | Service worker, permissions, chat state, and API adapter |
| `src/content/` | The click-mode bootstrap, the question engine, and the floating React window (three content scripts) |
| `src/options/` | Extension settings |
| `src/explain/` | Message shown on unsupported pages |
| `src/shared/` | Shared types and logic |
| `tests/` | Vitest unit tests and Playwright browser tests |

## Current limits

FloatAI works in the main frame of regular web pages. It skips browser settings pages, PDFs, general embedded frames, and editable selections. The dedicated essay adapter can access the same-origin Tiny answer frame described above. It expects an OpenAI-compatible Chat Completions API over HTTPS with a Bearer key. Responses arrive in one piece. Stopping or timing out ends the wait in FloatAI, though your provider may already have processed the request. In Moodle, FloatAI fills only the question types listed in [Which Moodle questions FloatAI fills](#which-moodle-questions-floatai-fills). Answer unsupported rich text editor layouts and unknown plugin questions yourself. Cloze uses a separate passage reader because core Moodle does not wrap it in the usual question text block. The Moodle support was tested on Moodle 4.5.16+ (Build: 20261124) with the standard Boost theme and deferred feedback; [docs/moodle-capabilities.md](docs/moodle-capabilities.md) lists the variants each test covers. Plain, monospaced and the listed Tiny essay editor were tested on the local stand, including native save-and-return. Other Moodle versions or themes that change these question types, for example by replacing the drop-down lists with their own widgets, may need manual answers. FloatAI does not search the web, and a model answers only from its own knowledge, the question, and your course context.
