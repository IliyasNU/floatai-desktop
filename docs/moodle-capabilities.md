# FloatAI Moodle capability manifest

This file records what FloatAI does for each Moodle quiz question type, and the evidence behind it. It must match the type table in `src/content/moodleTypes.ts`. A row says "tested" only for the exact Moodle release, theme and modes listed. Other versions and themes are unverified, not known to be broken. The research behind this table is in [moodle-question-research.md](moodle-question-research.md), and the phased plan is in [moodle-support-plan-for-claude.md](moodle-support-plan-for-claude.md).

## Test environment

| Item | Value |
| --- | --- |
| FloatAI | 0.4.2 |
| Moodle | 4.5.16+ (Build: 20261124), branch 405, source commit `b6b90b5d19ece6023872a652a457d110ae032f6c` |
| Theme | Boost (default) |
| Behaviour | Deferred feedback |
| Stand | `tests/moodle-stand/` (Docker, `http://localhost:8765`), self-made questions only |
| Browser | Chromium 159.0.8154.6 (Playwright build 1255), mock model provider |

"Both modes" means the answer shortcut on a selection (**По выделению**) and a click on the question text (**По клику**). "Saved" means the stand test went to another quiz page with Moodle's own buttons, came back, and found the answer rendered by the server.

## How FloatAI decides

1. FloatAI reads the type from the class Moodle prints on `.que` (`que <type> <behaviour> <state>`).
2. Unknown types get no request, even if they show a plain text box or radio buttons. A `.que` without a type is unknown too.
3. Known types that FloatAI does not fill are named in the toolbar icon title, and nothing is sent. A description gets "no answer needed".
4. Read-only questions (every answer control disabled or read-only, or the quiz review page) get no request.
5. A known simple type must show the controls its type implies: a text box for short-answer; a separate essay adapter validates plain/monospaced or the tested Tiny editor; a text box, or a text box with a separate unit list or unit radio buttons, for numerical, calculated and simple calculated; radio buttons or checkboxes for multiple choice, true/false and calculated multichoice. Anything else is refused, instead of falling back to a looser rule. A number with a separate unit control never falls back to the box alone.
6. Behaviour controls (`.im-controls`: Check, Try again, the certainty choice of certainty-based marking) and the question status are never answer controls.
7. In selection mode, a selected Moodle question that FloatAI cannot fill never falls back to highlighting text in the selection.

## Question types

| Type | Route | Status | Evidence | Limits |
| --- | --- | --- | --- | --- |
| `multichoice` (single) | generic radio | Supported | Stand: selection mode, saved. Fixture browser tests in both modes | Needs exactly one unanswered radio group. Picture options are sent as images. |
| `multichoice` (multiple) | generic checkboxes | Supported | Stand: selection mode, saved. Checkboxes with only one right answer: stand in both modes, saved. Fixture browser tests in both modes | Needs every checkbox unchecked. The model decides how many to pick, also when only one is right. |
| `truefalse` | generic radio | Supported | Stand: both modes, saved | The labels Moodle prints ("True", "False") are sent. FloatAI never reads meaning into the radio values. |
| `calculatedmulti` (single) | generic radio | Supported | Stand: both modes, saved. The text and the choices sent hold the values of the attempt, not the formulas | Needs exactly one unanswered radio group. |
| `calculatedmulti` (multiple) | generic checkboxes | Supported | Stand: both modes, saved | Same as `multichoice` (multiple). |
| `shortanswer` | generic text box | Supported | Stand: selection mode, saved. Fixture browser tests in both modes | One empty text box. |
| `numerical` | box alone: generic text box. With a separate unit list or unit radios: number and unit adapter | Supported | Unit typed into the box: stand in both modes (after the number in selection mode, before it in click mode), saved. Box without units: fixture browser tests in both modes. Unit radios: stand, after the number in selection mode and before it in click mode, saved. Unit list: stand, before the number in selection mode and after it in click mode, saved. Also on the stand: a unit ID the question does not have changes nothing and an explicit retry fills; a number typed without a unit is refused; a unit the user chose stays (click mode); a change and change back while waiting wins (click mode); clicks on unit controls send nothing. DOM tests | See the number and unit adapter details below. A unit typed into the box is written as the model wrote it: FloatAI does not check it. |
| `calculated` | same routes as `numerical` | Supported | Stand: box alone in selection mode, unit list after the number in click mode, both saved. The text sent holds the values of the attempt | Unit radios on this type use the same adapter but were not run on the stand. |
| `calculatedsimple` | same routes as `numerical` | Supported | Stand: unit radios after the number in selection mode, box alone in click mode, both saved. The text sent holds the values of the attempt | A unit list on this type uses the same adapter but was not run on the stand. |
| `essay` | dedicated draft adapter | Supported for the listed editors | Stand: plain/monospaced and Tiny 7.3.0, selection and click modes across variants, visible word-limit refusal, frame edit-and-clear, native blur save, server save-and-return, saved draft refusal, template and attachment-only refusal. DOM tests | Empty native plain/monospaced textarea or same-origin Tiny iframe only. Limits parsed from explicit visible English/Russian phrases, not hidden teacher settings. Other editors, existing templates/drafts and file-only responses remain manual. |
| `ddwtos` | dedicated widget adapter | Supported | Stand: selection mode and retry fill and are saved; click mode asks once and leaves the widget's own clicks alone; user change while waiting; invalid reply | Uses the widget's keyboard controls. Groups and reusable items are checked. |
| `match` | dedicated list adapter | Supported | Stand: selection mode and retry fill and are saved; click mode asks once from a row text, leaves list clicks alone, and respects a change and change back while waiting; prefilled row kept; shuffled options; distractor option; invalid reply; neighbouring questions untouched. Fixture browser test: click mode fills; replaced question; non-English placeholder; opaque values | Native `select` lists only. A theme that replaces the lists with its own widget is refused. |
| `randomsamatch` | dedicated list adapter | Supported | Stand: selection of one row text, saved | Same as `match`. Click mode shares the `match` path but was not run separately on this type. |
| `gapselect` | dedicated list adapter | Supported | Stand: selection mode and click mode fill and are saved; three groups shuffled per attempt with a distractor in each and a choice two groups share; a passage with two paragraphs and a table, and one with a list; a blank the student chose is kept; malformed output and an option from another blank change nothing; a change made and undone while waiting wins; a click on a list sends nothing; read-only on the review page after Finish attempt. Fixture browser test: both modes, `input` and `change` events, no submit, a Cloze neighbour left alone. DOM tests: empty entry in another language, hidden and disabled options, a replaced list, a removed option, a changed passage, a list replaced by the page while FloatAI fills | Native lists only. Two options with the same text in one list stop the question. Option texts are plain text in Moodle, so only passage images are sent. |
| `multianswer` (Cloze) | dedicated composite adapter | Supported | Core 4.5 renderer DOM fixtures: 32 states and 10 boundary mutations. Fixture extension tests: both modes and edit-then-clear. Stand: seven mixed text/number/list/radio/checkbox parts in both modes, invalid complete reply changes nothing, save-and-return verified. | Native text, select, radio and checkbox parts only. Filled groups are preserved. Numerical/case grading subtypes are not distinguishable from public text-input HTML. Image-only labels and custom widgets refused. |
| `ordering` | core move-button adapter | Supported | Stand: vertical selection mode and horizontal click mode, invalid permutation changes nothing, serialized response matches the visible order, save-and-return. Fixture browser: human move during request wins and another automatic attempt is refused. DOM: stale labels/nodes/state, uninitialized widget, saved/review/legacy layouts | Core 4.5 native widget, 2–30 visible items. Saved answers preserved. Human moves are tracked from injection onward; prior unsaved interaction is unobservable. Text items certified; image items use shared capture but were not separately run on the stand. |
| `ddimageortext` | visible-slot keyboard adapter | Supported | Stand: both modes, finite labels/distractor, reusable label and separate group, image payload and native save-and-return. DOM: prefilled placement kept, stale/cancelled/unresponsive states | Known core 4.5 widget; visible public slots only, no grading mapping/AMD data. Existing media budgets apply. |
| `ddmarker` | image-point keyboard adapter | Supported | Stand: both modes, two labels and repeated copies of one label, fractional native coordinates saved and restored. DOM/reply validation | Empty known widgets only. Up to 6 labels/8 points; unlimited labels capped at 3 copies. 20-second/12,000-key budget. Prior placements, changed dimensions and unsupported transforms need manual work. |
| `description` | none | "No answer needed" | Stand: both modes, no request. Fixture browser test (click mode). DOM tests | User may copy it to course context; no automatic attachment. |
| Anything else | none | Refused as unknown, with the printed type name | Fixture browser test (click mode). DOM tests | Phase 7 is deferred to 1.0.0; plugins need their own adapter. |

## Matching adapter details

- Rows are `R1`, `R2`, … in page order. Options are `O1`, `O2`, … in the order they first appear. The same option keeps its ID in every list, even when Moodle shows the lists in another order. Moodle's option values only tell options apart.
- A row is linked to its list by its own table row, and the link must agree with `aria-describedby`.
- The "Choose…" entry is the first option with value `0` or empty, in any language. Hidden and disabled options are left out. Two options with the same text in one list, or two options with the same value, stop the question.
- Rows the user already answered are sent as `filled` and stay as they are. If every row is answered, nothing is sent.
- The reply must name one option from the row's own list for every empty row and nothing else. The whole reply and the page are checked before the first change.
- Any `input` or `change` event on a list of the question while FloatAI waits for the reply stops the reply from being applied, even if the user changes the list back.
- Each list gets `input` and `change` events. FloatAI reads every list back afterwards. If the page changes or replaces a list during this, FloatAI stops and reports how many lists it filled.

## Missing words adapter details

- The passage is the question text with `[B1]`, `[B2]`, … in place of the blanks, in passage order. Paragraphs and list items stay on their own lines, and the cells of one table row stay on one line, separated by ` | `.
- Each blank lists the options of its own list. Options get one ID per text (`O1`, `O2`, …) in the order the texts first appear, so a word that two groups offer has one ID, and each blank maps it back to its own option. Moodle's option values only tell options apart.
- The empty first entry is recognised by its place and its value (empty or `0`), in any language. Hidden and disabled options are left out. Two options with the same text or the same value in one list stop the question: Moodle grades the exact option.
- A list outside the passage, a list that is not in Moodle's blank markup, or a passage that already contains `[B1]`-style labels stops the question.
- Blanks the user already chose are sent as `filled` and stay as they are. If every blank is chosen, nothing is sent.
- The reply must be `{"blanks":[{"blankId":"B1","optionId":"O2"}, …]}` with one option from the blank's own list for every empty blank, and nothing else. The same option may fill several blanks when their lists offer it. The whole reply and the page are checked before the first change.
- Any `input` or `change` event on a list of the question while FloatAI waits stops the reply from being applied, even if the user changes the list back. A changed passage, a replaced list, or a removed option stops it too.
- Each list gets `input` and `change` events. FloatAI reads every list back. If the page changes or replaces a list during this, FloatAI stops, reports how many blanks it filled, and does not undo them.

## Calculated questions on the stand

Calculated, simple calculated and calculated multichoice each have two questions on the stand, one for each mode, with their own value sets. Moodle picks one of five value sets per question and attempt, and the tests read the values from the page. So every run checks two generated instances of each type in one attempt. The same question in two different attempts was not run.

## Number and unit adapter details

- Used for `numerical`, `calculated` and `calculatedsimple` when the question has a separate unit control: radio buttons in `.unitchoices` or a list named `…_unit` (question/type/numerical/renderer.php). A unit typed into the same box as the number has no separate control and stays on the plain text box path.
- The number box must be the only text box of the question and be named `…_answer`. The unit control must carry the same name with `_unit`. Anything else in the question, or both kinds of unit control, stops the question.
- Units are `U1`, `U2`, … in page order, with their visible labels. The list's "Choose…" entry is its first option with an empty value. Two units with the same label stop the question. FloatAI never reads the answer, the unit multipliers or the tolerance from anything hidden.
- FloatAI sends the question text, the units, and whether the unit stands before or after the box on the page.
- A unit the user already chose is sent as `filled`. The reply must keep it, and FloatAI writes only the number. A number the user already typed without a unit is refused with an explanation: FloatAI does not guess which unit the user meant. If both are filled, nothing is sent.
- The reply must be `{"number":"12.5","unitId":"U1"}` and nothing else (a `reason` is allowed). The number is a string or a JSON number: digits, a point as the decimal separator, an optional sign and exponent. A comma, spaces, a unit or a currency sign in the number are refused. The whole reply and the page are checked before the first change.
- Any `input` or `change` event on the box or a unit control while FloatAI waits for the reply stops the reply from being applied, even if the user changes it back.
- The box gets `input` and `change` events, a unit radio gets a click, and a unit list gets `input` and `change` events. FloatAI reads both values back. If the page changes or replaces a control during this, FloatAI stops and says what it filled.

## Behaviours and states

| Case | Handling | Evidence |
| --- | --- | --- |
| Deferred feedback | Fills the answer only. Saving happens when the user moves to another page. | Stand |
| Certainty-based marking | The certainty radios are ignored. The student chooses the certainty. | DOM test |
| Immediate feedback, interactive, adaptive | Check and Try again are never pressed. Not run on the stand. | Code path only |
| Review page, locked question | Refused as read-only. | Stand (missing words on the review page after Finish attempt), DOM tests |
| Quiz navigation, the flag, other questions | Never read or sent. | DOM, fixture and stand tests |

## Updating this file

Change this file in the same commit as `src/content/moodleTypes.ts`. Move a row to "Supported" only after a stand test passes in both modes and checks that Moodle saved the answer. Record the Moodle release, source commit and theme that the test used.


## Essay editor and media evidence

The Tiny adapter follows the installed Moodle `lib/editor/tiny/amd/src/editor.js` blur handler, which calls `editor.save()`. It changes only the same-origin editable body with text nodes and verifies the normal submitted textarea afterwards. It does not call editor code across worlds or write hidden fields. An unsupported save contract reports an unconfirmed visible draft. The supported baseline is Tiny 7.3.0 on the Moodle build above, not every editor version. [Moodle essay documentation](https://docs.moodle.org/405/en/Essay_question_type) describes response formats and response templates.

Native visible MathML has a bounded structure reader (2,000 nodes, depth 64), guided by the [MathML Core structure](https://w3c.github.io/mathml-core/). DOM regressions cover fractions, powers, roots, indices, fences, matrix rows and excluded annotations/phantoms. A native fraction is checked through the real stand and saved. This does not certify arbitrary MathJax renderers. Visible SVG/canvas, MathJax, audio/video, object/embed and iframe condition content refuses automatic question requests before the API call, in both trigger modes. Shared loaded-image behavior is unchanged. CSS background media, audio transcription and remote attachments remain outside the supported pipeline.


## Release 0.4.0 validation

On 2026-11-28, `npm run check` passed (types, lint, 373 unit/DOM tests and production build). The final full Playwright run passed **83/83** tests with no skips, including **30/30** on the real local Moodle stand. It uses a mock API provider; this proves extraction, routing, browser interactions and native persistence, not model answer accuracy. The reusable stand has 46 slots on 21 pages. Its native MathML question has a separate bank category so it cannot change the random matching benchmark. Phase 7 remains deferred to 1.0.0.


## Release 0.4.1 instruction update

Ordinary reasoning questions may use general knowledge even when they mention a policy. Missing context is required only when an unknown local rule materially changes the choice. No web search was added. `npm run check` passed with 373 unit/DOM tests; the widget browser baseline above remains 0.4.0. No live-model accuracy claim is made for this prompt update.


## Release 0.4.2 answer policy

Question requests default to `best_effort`, including migration of old settings. Users can save `strict` to retain insufficient-context behavior. The policy is stored with each question quote and shown in chat, so later settings changes do not relabel old requests. Reading actions and supported-widget validation are unchanged. Options preview uses the selected system prompt.

Validation: types, lint, production build and 375 unit/DOM tests passed. Four targeted extension browser tests passed, including real options save/reload, strict null response preserving choices, best-effort policy reaching the next request, valid native choice application, malformed replies, multiple answers and field filling. Provider replies are mocked; this does not prove live-model correctness or guarantee that a model will never abstain. Web search and additional Moodle adapters are outside this change.
