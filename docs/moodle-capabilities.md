# FloatAI Moodle capability manifest

This file records what FloatAI does for each Moodle quiz question type, and the evidence behind it. It must match the type table in `src/content/moodleTypes.ts`. A row says "tested" only for the exact Moodle release, theme and modes listed. Other versions and themes are unverified, not known to be broken. The research behind this table is in [moodle-question-research.md](moodle-question-research.md), and the phased plan is in [moodle-support-plan-for-claude.md](moodle-support-plan-for-claude.md).

## Test environment

| Item | Value |
| --- | --- |
| FloatAI | 0.3.0 |
| Moodle | 4.5.16+ (Build: 20261124), branch 405, source commit `b6b90b5d19ece6023872a652a457d110ae032f6c` |
| Theme | Boost (default) |
| Behaviour | Deferred feedback |
| Stand | `tests/moodle-stand/` (Docker, `http://localhost:8765`), self-made questions only |
| Browser | Chromium 1255 from Playwright, mock model provider |

"Both modes" means the answer shortcut on a selection (**По выделению**) and a click on the question text (**По клику**). "Saved" means the stand test went to another quiz page with Moodle's own buttons, came back, and found the answer rendered by the server.

## How FloatAI decides

1. FloatAI reads the type from the class Moodle prints on `.que` (`que <type> <behaviour> <state>`).
2. Unknown types get no request, even if they show a plain text box or radio buttons. A `.que` without a type is unknown too.
3. Known types that FloatAI does not fill are named in the toolbar icon title, and nothing is sent. A description gets "no answer needed".
4. Read-only questions (every answer control disabled or read-only, or the quiz review page) get no request.
5. A known simple type must show the controls its type implies: a text box for short-answer, numerical, calculated and essay; radio buttons or checkboxes for multiple choice, true/false and calculated multichoice. Anything else is refused, instead of falling back to a looser rule.
6. Behaviour controls (`.im-controls`: Check, Try again, the certainty choice of certainty-based marking) and the question status are never answer controls.
7. In selection mode, a selected Moodle question that FloatAI cannot fill never falls back to highlighting text in the selection.

## Question types

| Type | Route | Status | Evidence | Limits |
| --- | --- | --- | --- | --- |
| `multichoice` (single) | generic radio | Supported | Stand: selection mode, saved. Fixture browser tests in both modes | Needs exactly one unanswered radio group. Picture options are sent as images. |
| `multichoice` (multiple) | generic checkboxes | Supported | Stand: selection mode, saved. Fixture browser tests in both modes | Needs every checkbox unchecked. The model decides how many to pick. |
| `truefalse` | generic radio | Routed, not certified | DOM test only | Not yet run on the stand (plan phase 1). |
| `calculatedmulti` | generic radio or checkboxes | Routed, not certified | DOM test only | Not yet run on the stand (plan phase 1). |
| `shortanswer` | generic text box | Supported | Stand: selection mode, saved. Fixture browser tests in both modes | One empty text box. |
| `numerical` | generic text box | Supported without a unit control | Fixture browser tests in both modes | A separate unit list or unit radios: refused (plan phase 1). The reply must be a number. |
| `calculated`, `calculatedsimple` | generic text box | Routed, not certified | DOM test only | Same unit rule as numerical. Not yet run on the stand (plan phase 1). |
| `essay` | generic text area | Plain text area: routed, not certified | DOM test only | Rich text editor, attachments and templates: not filled (plan phase 6). |
| `ddwtos` | dedicated widget adapter | Supported | Stand: selection mode and retry fill and are saved; click mode asks once and leaves the widget's own clicks alone; user change while waiting; invalid reply | Uses the widget's keyboard controls. Groups and reusable items are checked. |
| `match` | dedicated list adapter | Supported | Stand: selection mode and retry fill and are saved; click mode asks once from a row text, leaves list clicks alone, and respects a change and change back while waiting; prefilled row kept; shuffled options; distractor option; invalid reply; neighbouring questions untouched. Fixture browser test: click mode fills; replaced question; non-English placeholder; opaque values | Native `select` lists only. A theme that replaces the lists with its own widget is refused. |
| `randomsamatch` | dedicated list adapter | Supported | Stand: selection of one row text, saved | Same as `match`. Click mode shares the `match` path but was not run separately on this type. |
| `gapselect` | none | Refused with its name | Stand: click mode. DOM tests | Plan phase 2. |
| `multianswer` (Cloze) | none | Refused with its name | Fixture browser test (click mode). DOM tests | Plan phase 3. Refused even with a single text box. |
| `ordering` | none | Refused with its name | DOM tests | Plan phase 4. |
| `ddimageortext`, `ddmarker` | none | Refused with their names | DOM tests | Plan phase 5. |
| `description` | none | "No answer needed" | Fixture browser test (click mode). DOM tests | Plan phase 6 may let the user attach it as context. |
| Anything else | none | Refused as unknown, with the printed type name | Fixture browser test (click mode). DOM tests | Plugins need their own adapter (plan phase 7). |

## Matching adapter details

- Rows are `R1`, `R2`, … in page order. Options are `O1`, `O2`, … in the order they first appear. The same option keeps its ID in every list, even when Moodle shows the lists in another order. Moodle's option values only tell options apart.
- A row is linked to its list by its own table row, and the link must agree with `aria-describedby`.
- The "Choose…" entry is the first option with value `0` or empty, in any language. Hidden and disabled options are left out. Two options with the same text in one list, or two options with the same value, stop the question.
- Rows the user already answered are sent as `filled` and stay as they are. If every row is answered, nothing is sent.
- The reply must name one option from the row's own list for every empty row and nothing else. The whole reply and the page are checked before the first change.
- Any `input` or `change` event on a list of the question while FloatAI waits for the reply stops the reply from being applied, even if the user changes the list back.
- Each list gets `input` and `change` events. FloatAI reads every list back afterwards. If the page changes or replaces a list during this, FloatAI stops and reports how many lists it filled.

## Behaviours and states

| Case | Handling | Evidence |
| --- | --- | --- |
| Deferred feedback | Fills the answer only. Saving happens when the user moves to another page. | Stand |
| Certainty-based marking | The certainty radios are ignored. The student chooses the certainty. | DOM test |
| Immediate feedback, interactive, adaptive | Check and Try again are never pressed. Not run on the stand. | Code path only |
| Review page, locked question | Refused as read-only. | DOM tests |
| Quiz navigation, the flag, other questions | Never read or sent. | DOM, fixture and stand tests |

## Updating this file

Change this file in the same commit as `src/content/moodleTypes.ts`. Move a row to "Supported" only after a stand test passes in both modes and checks that Moodle saved the answer. Record the Moodle release, source commit and theme that the test used.
