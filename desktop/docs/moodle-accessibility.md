# Moodle through Windows accessibility: research notes

Date: 2026-11-30. Status: research only. **FloatAI for Windows 0.1.0 has no Moodle adapter yet.** It does not read
Moodle questions as structured data and does not choose answers on Moodle pages. Today you can:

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

## What a first Moodle adapter should do (next stage)

1. When the user asks, read the active Chrome or Edge tab through UI Automation and split it into questions by the
   headings. Send the question text and the choice labels to the model, as the extension does.
2. Ask for a strict JSON reply with choice numbers or values. Never let the model name controls.
3. Before applying, read the controls again by AutomationId. If a question changed, the answer was already given, or
   the user is on another page, stop and explain.
4. Apply with the patterns above. Never press Check, Next, Submit or Finish.
5. Start with single choice, multiple choice, short answer and number, then lists and Cloze. Ordering comes next.
   Drag and drop comes last.
6. Test in Firefox before claiming support there.
