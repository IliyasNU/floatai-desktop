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
