# Moodle through Windows accessibility: research notes

Date: 2026-11-30. The original research below describes desktop 0.1.0. **Desktop 0.3.0 has a Moodle
adapter**, with question selection, local preview, structured model responses and guarded application through UIA.
Its supported controls and test limits are described in [the desktop README](../README.md#moodle-questions-desktop-030).
The original stand results below belong to the research script, not an end-to-end test of the new adapter.

The original 0.1.0 workflow still works:

- send a question as selected text (Ctrl+Alt+S) or as a screen area (Ctrl+Alt+A);
- copy the answer, or type it into a short-answer, number or plain essay box that you chose
  (see "Вставить в поле" in the README).

This file records what a future adapter could do without the browser extension, and what we checked.

## What was tested

- Moodle 4.5.16+ (local Docker stand from `tests/moodle-stand`, Boost theme, deferred feedback), the separate test stand
  on port 8766. Self-made questions only; no real university attempt.
- Google Chrome 158 (Playwright started it with a fresh profile, not your profile). FloatAIHelper.exe read the page and
  acted on it with UI Automation only. Playwright read the DOM only to check the results.
- 46 questions on 21 pages, 17 question types. Script: `research/moodle-uia.mjs`. Raw output goes to `research/out`
  (not in git).
- **Not tested: Firefox** (not installed on the test machine). Edge was not tested separately.

Each "apply" check:

1. Run the UI Automation action.
2. Check the DOM value and the events Moodle receives (`click`, `input`, `change`).
3. Save the page with Moodle's own "Next page" button, open it again and compare. Result: **49 of 49 applied values
   were saved on the server.**

## General findings

- Chrome turns on its accessibility tree when UI Automation asks. The first request may return a partial tree; asking
  again a moment later is enough.
- Question containers (`div.que`) are not in the UI Automation control view. Each question starts at its heading
  "Question N" (or "Information"). Splitting the page at these headings matched the DOM question count on all 21 pages.
- Chrome gives each form control its HTML id as AutomationId, for example `q5:3_answer0`. That id holds the attempt
  and the slot. So an adapter can map controls to questions exactly, without screen coordinates.
- Question text, choices and labels are exposed as text. The question text was fully readable for most questions
  (word coverage 0.77–1.0; the lower values had text in embedded formatting).
- UI Automation actions run Chrome's normal input path. Moodle receives `click`, `input` and `change` like after a
  mouse or keyboard action.
- Images (drag-and-drop backgrounds, pictures in questions) appear only as an Image with alt text. Their content needs
  a screen picture.

## Per question type

| Type | Read condition and controls | Apply reliably | Mechanism | Manual work |
| --- | --- | --- | --- | --- |
| Multiple choice, one answer (`multichoice`, `truefalse`, `calculatedmulti`) | Yes: text, and RadioButton with the choice text ("a. Mars") | Yes (tested, saved) | SelectionItem.Select on the RadioButton found by AutomationId | None. The hidden "clear my choice" radio is not exposed and must be skipped |
| Multiple choice, several answers | Yes: CheckBox with the choice text | Yes (tested, saved) | Toggle; read ToggleState first so a checked box is not unchecked | None |
| Short answer | Yes: Edit with label | Yes (tested, saved) | ValuePattern.SetValue (or the existing "Вставить в поле" keyboard input) | Existing text must be kept unless the user agrees |
| Number (`numerical`, `calculated`, `calculatedsimple`), with unit list or unit radios | Yes | Yes (tested, saved) | SetValue for the number; Select for unit radios; Expand + Select for the unit list | None |
| Drop-down lists: matching (`match`, `randomsamatch`), select missing words (`gapselect`) | Yes: ComboBox per row; options appear as ListItem after Expand | Yes (tested, saved) | ExpandCollapse.Expand → SelectionItem.Select on the option → Collapse | None |
| Embedded answers (Cloze, `multianswer`) with text, number, list, radio and checkbox parts | Yes: every part has its own AutomationId | Yes (tested, saved, all part kinds) | As for the single types | None |
| Ordering (vertical and horizontal) | Yes: List with ListItem per item and "Move up/down" or "Move left/right" buttons | Yes for one move (tested in both layouts, saved) | Invoke on the move buttons, step by step, reading the order again after each step | A full reorder is a sequence of moves; not yet tested end to end |
| Essay, plain text box | Yes: Edit with Value | Yes (tested, saved) | SetValue, or "Вставить в поле" | Drafts that already have text must stay protected |
| Essay, TinyMCE editor | Condition yes. The editor is a Group with Text pattern, without Value | Not with UI Automation patterns | Keyboard input into the focused editor is possible, but FloatAI 0.1.0 does not treat this element as an editable field | Copy the answer and paste it yourself |
| Drag and drop into text (`ddwtos`) | Text and choices yes (coverage 0.7–0.84). Drop places and drag items are unnamed Groups | No | Moodle has keyboard support for drop places; not tested yet | Place the items yourself |
| Drag and drop onto image (`ddimageortext`), markers (`ddmarker`) | Only the alt text of the image and unnamed Groups; the picture needs a screen capture | No | Would need screen coordinates (not reliable after scrolling or zoom), or Moodle's keyboard path (not tested) | Place the items yourself |
| Description | Text only; nothing to answer | — | — | — |

"Apply reliably" here means: the control is found by its AutomationId on the current page, not by the coordinates of
an old screenshot. The value is set through a UI Automation pattern. It is still present after Moodle saved the page.
It does not mean that the model's answer is correct.

## Original plan for the first Moodle adapter

1. When the user asks, read the active Chrome or Edge tab through UI Automation and split it into questions by the
   headings. Send the question text and the choice labels to the model, as the extension does.
2. Ask for a strict JSON reply with choice numbers or values. Never let the model name controls.
3. Before applying, read the controls again by AutomationId. If a question changed, the answer was already given, or
   the user is on another page, stop and explain.
4. Apply with the patterns above. Never press Check, Next, Submit or Finish.
5. Start with single choice, multiple choice, short answer and number, then lists and Cloze. Ordering comes next.
   Drag and drop comes last.
6. Test in Firefox before claiming support there.

## Implementation in 0.2.0

- `src/core/moodle.ts`: split Chrome UIA question segments, build field groups, validate structured responses.
- `src/main/moodle.ts`: bind the selected question and a one-shot answer to a main-process snapshot.
- `FloatAIHelper.cs`: `moodleRead` reads only the active browser's `responseform`; `moodleApply` checks a SHA-256
  snapshot token, process, foreground window, control identities and answer state before applying UIA patterns.
- `src/renderer/Moodle.tsx`: explicit read, question preview, request, cancel and apply controls.
- No generic helper commands or model-generated control identifiers cross the renderer IPC boundary.
- Current snapshot checks compare present state; they do not track the history of a field that was edited and
  then restored to exactly its earlier value while the request was pending.
- New tests use a real Chrome window and real UIA, with DOM reads only as test assertions and a mock AI provider.
- `tests/e2e/moodle-stand.spec.ts` checks the production desktop path on a separate Moodle 4.5.16+ stand (port 8767
  in this session). It verified persistence after Moodle saved and reloaded single/multiple choice, text, matching,
  gapselect, number/unit radios and lists, and mixed Cloze answers. This is a mechanism test, not a model benchmark.
- The live test found two sources of false changes: Moodle's status/marks/flag info box can change during autosave,
  and Chrome assigns IDs to generic label wrappers when a choice gains focus. The helper excludes the info box at
  Moodle's hidden question-text marker and compares ordered text plus real control identities/state. Generic layout
  wrappers and transient native list-popup identities are not part of that signature. Every actual answer control
  and the form identity remain checked before application and between writes.

The implementation uses the Windows patterns described in Microsoft's
[UI Automation control pattern overview](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-control-patterns-overview).
These patterns identify available actions; they do not guarantee how every browser or Moodle plugin exposes its UI.

## Desktop 0.3.0

The current README documents click mode, TinyMCE, image previews, keyboard drop-zone placement, Ordering and free
markers. `MoodleInteraction.cs` contains the fast native mouse hook plus asynchronous hit testing; the low-level hook
never calls UIA. `ClickMode` serializes question workflows and checks helper sessions. New mouse input invalidates
pending automatic work. Marker/image workflows always require explicit previews.

`MoodleMarkers.cs` uses the background's fresh physical rectangle and normalized model coordinates. Destination
hit testing and post-drag placement verification are separate from the provider's answer. `ImageOcclusion.cs` checks
all top-level windows above the browser, rather than three sample points. A separate hit-test grid checks same-window
page content. These checks reduce risk; they cannot eliminate every time-of-check race or small same-window overlay.

Cancellation uses a private temporary signal file plus a native Escape hook, independent of the helper's command
queue. Checks run between writes/moves. A blocked OS/UIA call is bounded by the helper client timeout, not forcibly
interrupted in-place. There is no automatic replay after a helper restart. Partial work is reported, not rolled back.

Live tests: `moodle-drag.spec.ts` saves both Ordering layouts, fixed image/text zones and ordinary/repeated markers;
`moodle-media.spec.ts` saves TinyMCE paragraphs, labels pictures by option, rejects a changed picture and a small
foreign overlay over its corner. `cancel-apply.spec.ts` stops an active ordering operation by IPC and a real native
Escape. `click.spec.ts` uses native mouse input to test navigation, pending-request cancellation and disabling the mode.

The review findings in `interaction-review.md` were addressed as follows: z-order plus sampled hit testing for F1;
out-of-queue cancellation for F2; skip slow hits for F3; persist disabled mode for F4; identify the affected field and
explicitly report partial work for F5. F5's suggested automatic rollback was intentionally not adopted: cancellation
and uncertain state must not trigger extra actions that could overwrite the user's work.

## Desktop 0.3.4: pictures and formulas

Checked on 2026-11-30 on the isolated Moodle 4.5.16+ stand (port 8767), Google Chrome, Windows display scaling 125%,
with the synthetic quiz from `tests/moodle-media.php`. The accessibility trees are kept in
`tests/fixtures/moodle-media-uia.json`.

What Chrome exposes:

- A choice is a RadioButton or CheckBox whose name comes from Moodle's `aria-labelledby` label, for example
  `a. 2sedscee`. On the stand the label wrapper `q…_answerN_label` was exposed as a Group. In a static copy of the same
  markup it was not; then the numbering text and the picture follow the control as siblings.
- `<img alt="">` is not exposed at all. A picture with alt `image` gets an extra sentence from Chrome ("To get missing
  image descriptions, open the context menu").
- MathJax 2.7.9 (Moodle's default, with `Accessible.js`) gives a Group `MathJax-Element-N-Frame`, class `MathJax`,
  whose rectangle is the visible formula. Inside is Chrome's MathML copy, a Custom element of type `math` with a flat
  list of symbols. Native MathML is the same Custom element. The flat list loses structure: the matrix
  `(2 1; 3 4)` lost all entries, `√(x₁² + 16)` lost the root and gave `x 1 2 + 16`, sum limits came out as
  `∑ k = 1 4 k`, and the options `(x+1)/(x−1)`, `x + 1/x − 1` and `(x+1)/x − 1` all read `x + 1 x − 1`.
- The 0.3.3 capture converted physical pixels to DIP and back. One unchanged picture gave 4 different hashes over 8
  scroll positions. With an exact physical crop it gave one hash at every position, for pictures and formulas, at
  125% and with Chrome's scale factor 1.1.

| Formula representation | How FloatAI reads it | What was checked | Limits |
| --- | --- | --- | --- |
| Plain text (`3x + 5 = 20`) | Text | Real Moodle, click mode: provider got the text and no picture; 5 saved | Text that only looks like maths (`x^2`, `1/x+1`) is passed as written |
| MathJax 2 (Moodle filter) | Picture of the MathJax frame, 4 px margin above and below; placeholder `[Formula Mn]` with owner | Real Moodle, click mode and manual panel: fraction, power/index/root, nested fraction, matrix, sum and integral, similar options, mixed text+formula+picture; whole formula on the picture; answers saved | Needs the formula fully in the viewport; animated or hover-dependent rendering is refused as a change |
| Native MathML | Picture of the `math` element | Real Moodle: fraction, answer saved | Element type must be reported as `math` |
| TeX not rendered by MathJax | Text, as exact TeX | Unit test with a real tree | If any formula on the page is already rendered, the question is refused until MathJax finishes |
| Formula in a picture | Ordinary picture | Real Moodle: `x^2 = 49, x > 0` picture, answer saved | Picture readability depends on the model |
| Formula in an answer option | Picture bound to `F1, option N` | Real Moodle: four options that differ only in brackets, power or fraction bar | Same as MathJax |

The fake provider proves transfer, binding and completeness of the pictures, not that a model understands them.

Other findings of this round:

- Moodle's Bootstrap theme sets smooth scrolling. `ScrollIntoView` animates, so a fixed 150 ms pause sometimes read a
  rectangle in the middle of the animation: pictures were refused as "moved during capture" and a marker destination
  was refused as covered. The helper now waits until the element stops moving (picture capture and marker placement).
- Until 0.3.3 any mouse button press anywhere (another program, the taskbar, the browser's scroll bar) cancelled a
  pending automatic answer. Now only a click whose hit test lands inside the attempt form counts. The snapshot token
  still protects answers changed by hand before anything is written.
- A click whose hit test took longer than 2.5 s was dropped silently. It now produces a status asking to click again.
- In one run of the packaged build (with the fake provider), Chrome's accessibility tree showed a formula's symbols without its MathJax
  frame for a moment. Mathematical letters outside a recognized formula now refuse the question with a status, instead
  of sending the flattened symbols.

## Hit tests that read Chrome's cache (fixed after 0.3.4)

`moodle-drag.spec.ts` refused the second free marker on page 13 with `image_occluded` when it ran after
`cancel-apply.spec.ts` and `click.spec.ts`. Alone, it passed. The same happened on 0.3.3.

- Chrome answers UIA `FromPoint` at once from a cache. If the point lies inside the bounds of the element its previous
  hit test found, it returns that element, and only then asks the page what is really under the point. At the second
  destination it returned the question's empty container twice in a row. The page's own `elementsFromPoint` had the
  background picture on top, and every `FromPoint` call from 50 ms later returned the picture too.
- The stale entry came from an earlier spec's helper. On Windows Playwright starts Electron through `cmd.exe /c`, and
  the fixture's `closeAll()` killed only that shell. So every earlier app and its helper kept running until the
  Playwright worker ended. The helper `click.spec.ts` left in click mode treated our marker drag's mouse-up as a user
  click (each helper skips only its own synthetic input) and hit-tested the drop point. The spec alone plus one extra
  click-mode helper failed the same way.
- Any other UI Automation client, such as a screen reader, can leave such an entry. So the helper now starts a fresh
  hit test at the destination, waits 300 ms and decides on three equal answers in a row. Real page content over the
  point is what the page's own hit test returns, so it is still refused. `closeAll()` now ends the whole process tree.

The picture check had the same weakness. On the stand (idle page, 125%), Chrome's own answer came back 17-19 ms after
each request, while the 5 x 5 grid asked a new point about every 7 ms. So most of its 25 answers were Chrome's cache,
or its bounding-box search when the cache did not cover the point. That search prefers the later of two overlapping
siblings: an inline formula whose first grid point fell inside the bounds of a two-line text run beside it was refused
(twice in one manual-panel run, hidden by the app's 250 ms retry). And a 14 x 14 px page element over a picture's
corner was not noticed. Now the four corners (2 px inside) and the centre each get a settled hit test (30 ms wait,
then two equal answers 10 ms apart), and `moodle-media.spec.ts` covers the page element. A first version with 3 x 3
points was too slow: every picture is checked twice, and click mode sent its request after `click.spec.ts`'s 5 s limit.
One check of the stand's drop background now takes 0.57-0.65 s instead of 0.33-0.40 s, so about 0.5 s more per picture.
