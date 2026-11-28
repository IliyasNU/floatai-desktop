# Moodle question coverage research

Research date: 2026-11-28. This is a compatibility inventory and design input, not a claim that FloatAI supports every row.

## Scope and evidence

The target is Moodle LMS Quiz questions as a browser user sees them, plus the attempt lifecycle that affects reading and filling them. Course administration, enrolment, messaging, grading administration, and every other Moodle feature are outside this extension's scope. Lesson, H5P, SCORM, and LTI need separate integrations.

The official [4.5 question list](https://docs.moodle.org/405/en/Questions) and [5.3 question list](https://docs.moodle.org/503/en/Questions) list the same 17 standard question types. This research cross-checked their documentation and selected 4.5 renderers. It did not run 17 types on every Moodle version or inspect the university's server configuration. Moodle's current documentation is a moving target: record the exact Moodle version, theme, plugin version, and source revision when creating each implementation fixture.

Moodle separates the question type, question behaviour, renderer, and stored response. A familiar control does not prove a compatible question. The [Questions API](https://moodledev.io/docs/4.5/apis/subsystems/question) and [question type plugin API](https://moodledev.io/docs/4.5/apis/plugintypes/qtype) explain these boundaries. Browser code cannot promise to reproduce the server's private grading rules.

## Current FloatAI baseline

At inspection, the latest local commit was `9224e84`, version 0.2.1, with automatic startup as an optional permission-based feature. The worktree also contained uncommitted matching/dropdown work, including `selectMatch.ts`. This work belongs to an ongoing implementation and must be reviewed and integrated before building on it. Its presence is not proof of a released or tested feature.

Observed modules:

- `src/content/fieldReply.ts`: generic single field, radio group, and checkbox group handling; selection/click question routing.
- `src/content/dragDrop.ts`: a dedicated `ddwtos` reader and widget-based application; known unsupported drag types.
- `src/content/selectMatch.ts`: work in progress for `match` and `randomsamatch`; explicitly distinguishes `gapselect` and `multianswer`.
- `src/shared/answerReply.ts`: shared parsing, validation, readable results, and problems.
- `src/content/controller.ts`: target snapshots, stale-result checks, user edits, and request/application lifecycle.
- `src/content/extract.ts`: skips iframe/object/embed/SVG/canvas content. Math and media therefore need a separate coverage audit.
- `src/content/selectionImages.ts`: image encoding and limits; loaded image support is not general video, SVG, or cross-origin canvas support.
- `tests/moodle-stand/`: a real local Moodle 4.5 stand. Existing test reports are useful history, not new test results from this research.

Support levels used below: **baseline** = existing dedicated or generic route; **partial** = some layouts may work but the full type has not been certified; **WIP** = uncommitted implementation; **planned** = requires an adapter; **read-only** = explain or draft without writing controls. None means guaranteed correctness of an AI answer.

## All 17 standard types

The identifiers below are plugin names (`qtype_…`), not universal CSS selectors. Check the renderer and live `.que` structure on each supported version.

| Type / component | What the learner answers | FloatAI status at inspection | Required compatibility work |
| --- | --- | --- | --- |
| [Multiple Choice](https://docs.moodle.org/405/en/Multiple_Choice_question_type), `qtype_multichoice` | One radio choice, or one or more checkboxes; labels may contain media | Baseline | Preserve opaque IDs and shuffled order. A checkbox question can have just one correct answer. Grading may include negative fractions; never choose all solely because checkboxes exist. |
| [True/False](https://docs.moodle.org/405/en/True/False_question_type), `qtype_truefalse` | One of two radio choices | Partial via radio handling | Certify the actual true/false renderer, localized labels, and missing printed letters. Do not infer truth from the stored value. |
| [Short Answer](https://docs.moodle.org/405/en/Short-Answer_question_type), `qtype_shortanswer` | A short string, possibly inserted inline | Baseline single-field path | Preserve spelling/case requested by the question, Unicode, and length constraints. Teacher answer patterns and acceptable alternatives are not generally visible. |
| [Numerical](https://docs.moodle.org/405/en/Numerical_question_type), `qtype_numerical` | A number, sometimes with a separate unit control | Partial | Treat value and unit together. Units can be entered with the value or chosen separately. Capture visible formatting instructions; test decimal separators, exponent notation, signs, and precision. Never infer hidden tolerances. |
| [Calculated](https://docs.moodle.org/405/en/Calculated_question_type), `qtype_calculated` | A numerical result from the values shown in this attempt | Partial single-field path | Use the rendered instance, not an authoring formula or previous attempt. Reuse a certified numeric/unit adapter; invalidate changed instance values. |
| [Simple Calculated](https://docs.moodle.org/405/en/Simple_calculated_question_type), `qtype_calculatedsimple` | A calculated numerical result | Partial single-field path | Similar learner interaction to Calculated; it remains a distinct component and needs its own fixture. Authoring simplicity does not remove unit/format concerns. |
| [Calculated Multichoice](https://docs.moodle.org/405/en/Calculated_multichoice_question_type), `qtype_calculatedmulti` | Choice(s) whose text can contain evaluated formulas | Partial via choice handling | Certify single/multiple variants and rendered math. Never reuse an answer when the displayed dataset or options change. |
| [Matching](https://docs.moodle.org/405/en/Matching_question_type), `qtype_match` | One dropdown per row | WIP | Bind every row to its own select. Extra distractors and reused categories are valid; do not require a bijection. Check all pairs before applying. |
| [Random Short-Answer Matching](https://docs.moodle.org/405/en/Random_Short-Answer_Matching_question_type), `qtype_randomsamatch` | Matching with rows sampled by the server | WIP shared adapter | Read only the rendered rows. Do not fetch the question bank. Check the shared renderer, shuffled labels, repeated answers, and new attempts. |
| [Select Missing Words](https://docs.moodle.org/405/en/Select_missing_words_question_type), `qtype_gapselect` | Dropdowns embedded in a passage | Planned | Represent each blank at its position in the passage. Read actual per-blank choices/groups. A table-row matching reader cannot locate the right context for these blanks. |
| [Embedded Answers / Cloze](https://docs.moodle.org/405/en/Embedded_Answers_(Cloze)_question_type), `qtype_multianswer` | A passage with multiple short text, numerical, choice, or multiple-response subquestions | Planned | A composite adapter must preserve each subquestion's boundary, context, and constraints. Support subtypes explicitly; if any essential subtype is unknown, provide a draft and apply nothing. Do not use the generic one-field shortcut. |
| [Drag and Drop into Text](https://docs.moodle.org/405/en/Drag_and_drop_into_text_question_type), `qtype_ddwtos` | Text items placed in inline gaps | Baseline dedicated adapter | Keep groups, reusable items, duplicate labels, and prefilled places. Exercise the widget's own supported controls and verify saved values. |
| [Drag and Drop onto Image](https://docs.moodle.org/405/en/Drag_and_drop_onto_image_question_type), `qtype_ddimageortext` | Text or image items placed into visible gaps on a background image | Planned | A vision-backed slot/item adapter must capture the background and item identities, groups, and reuse rules. Test image scaling, scroll, responsive layout, and widget state; do not apply `ddwtos` logic blindly. |
| [Drag and Drop Markers](https://docs.moodle.org/405/en/Drag_and_drop_markers_question_type), `qtype_ddmarker` | Marker positions on an image with no visible target gaps | Planned, draft first | Use a defined image coordinate system and marker anchor; a marker may have a limited or unlimited number of instances. Never derive the answer from private grading-region data. Verify widget serialization and coordinate transforms before enabling placement. |
| [Ordering](https://docs.moodle.org/405/en/Ordering_question_type), `qtype_ordering` | A shuffled sequence, vertical or horizontal, potentially containing media | Planned | Added to standard Moodle in 4.4; older installations may have a plugin version. Use unique item IDs, not label text or presumed original positions. Preserve the current order while waiting, detect manual reordering, and verify the serialized permutation. |
| [Essay](https://docs.moodle.org/405/en/Essay_question_type), `qtype_essay` | Plain/rich text, file attachments, or attachment-only answers | Partial plain textarea; draft first | Rich editors need an editor adapter and backing-value verification. Preserve templates and existing drafts. Respect word/length requirements. Attachment and recording workflows are separate, explicit user actions; a text adapter does not support them. Grading is manual. |
| [Description](https://docs.moodle.org/405/en/Description_question_type), `qtype_description` | No answer | Read-only | Recognize it and send no answer request. It may supply context for later questions; let the user explicitly attach that context instead of silently collecting neighbouring content. |

An internal/random question-bank selection is not another independent learner response widget: adapt the type actually rendered for that attempt. Do not equate authoring/import types with DOM controls.

## Renderer checks and why they matter

These are inspected source facts for the 4.5 branch, not promises about all versions:

- [Numerical renderer](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/numerical/renderer.php) has separate unit radio and select paths. Filling only the number can leave an incomplete response.
- [Cloze renderer](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/multianswer/renderer.php) delegates to different subquestion renderers. A single outer `.que` can contain several independent controls and choice groups.
- [Matching renderer](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/match/renderer.php) creates row-bound controls; [random matching](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/randomsamatch/renderer.php) extends that renderer. Reuse the interaction adapter only after checking the rendered shape.
- [Gapselect renderer](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/gapselect/renderer.php) handles blanks in a passage; it is not a table of matching rows.
- [Essay renderer](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/essay/renderer.php) has response-format-specific paths. A visible editor and the form field Moodle saves need not be the same element.
- [Ordering renderer](https://github.com/moodle/moodle/blob/MOODLE_405_STABLE/question/type/ordering/renderer.php) uses its question output/widget path. Inspect that implementation and its JS before defining any interaction or saved-value format.

## Plugin families: an extensible inventory, not a finite promise

Moodle allows third-party and private question plugins. No document can enumerate every site's future custom type. Use the official [question-type plugin API](https://moodledev.io/docs/4.5/apis/plugintypes/qtype), an explicit capability registry, and a named unsupported result.

| Representative plugin | Extra interaction to research | Initial policy |
| --- | --- | --- |
| [STACK](https://marketplace.moodle.com/plugins/qtype_stack), `qtype_stack` | Symbolic expressions, matrices, multiple inputs, validation and CAS-specific syntax | Dedicated grammar/field adapter; draft until syntax and save checks exist. It is not just a numeric input. |
| [Formulas](https://marketplace.moodle.com/plugins/qtype_formulas), `qtype_formulas` | Randomized multipart answers, units, coordinates, polynomials or matrices | Composite numeric adapter; retain the rendered instance and each part's identity. |
| [CodeRunner](https://marketplace.moodle.com/plugins/qtype_coderunner), `qtype_coderunner` | Code editor, templates and execution-based assessment | Draft-only initially. Inspect editor/backing value; never run generated code or press Check automatically. |
| [Combined](https://marketplace.moodle.com/plugins/qtype_combined), `qtype_combined` | Parts supplied by other installed question types | Parent adapter plus an allowlist of child adapters; unsupported children block automatic application. |
| [Gapfill](https://marketplace.moodle.com/plugins/qtype_gapfill), `qtype_gapfill` | Text gaps, dropdowns, or drag interaction | Inspect the active variant and plugin revision; do not alias it to core Cloze or gapselect. |
| [OU multiple response](https://marketplace.moodle.com/plugins/qtype_oumultiresponse), `qtype_oumultiresponse` | Multiple-response control with its own grading semantics | Certify DOM separately; preserve exact selected IDs, never infer the correct count from checkbox count. |
| [All-or-Nothing Multiple Choice](https://marketplace.moodle.com/plugins/qtype_multichoiceset), `qtype_multichoiceset` | Multiple choices with exact-set grading | Named adapter plus compatibility check. A partial set can receive no credit; do not promise a grade. |
| [Matrix](https://marketplace.moodle.com/plugins/qtype_matrix), `qtype_matrix` | Single or multiple selections per matrix row | Row and column IDs, per-row cardinality, and separate state tracking. |

Other private/editor/graph/drawing/audio question plugins remain unknown until a public source or self-made fixture is available. A familiar textbox inside an unknown plugin must not automatically unlock generic application. Marketplace support badges do not certify FloatAI compatibility.

## Behaviours and lifecycle are a second compatibility axis

The same type can be presented under different [question behaviours](https://docs.moodle.org/405/en/Question_behaviours). A type-only checklist will miss these cases:

| Behaviour/state | Required FloatAI handling |
| --- | --- |
| Deferred feedback | Fill a draft only. Local field verification cannot certify server grading or persistence. |
| Immediate feedback | Do not press Check. A graded/locked response must not be rewritten. |
| Adaptive, with/without penalties | Each attempt step is a fresh snapshot; never click Check/Submit or loop through guesses. |
| Interactive with multiple tries | Ignore feedback, hints, and Try again controls as answer targets. A manually opened new try invalidates old responses. |
| Certainty-based marking | Certainty controls are separate behaviour UI, not answer options. Leave certainty to the user; model confidence is not the learner's reported certainty. |
| Manual grading / essay | Offer a draft; do not label it correct based on successful insertion. |
| Read-only review, finished/expired attempts | Do not apply answers. Review explanations can use feedback only through an explicit user action, separately from answering a live question. |
| Question prerequisites | Do not unlock or navigate; detect the available question after the user proceeds. |

[Quiz settings](https://docs.moodle.org/405/en/Quiz_settings) also affect pagination, sequential navigation, time limits, attempts, review, and autosave. Cover restored tabs, background tabs, page replacement, expiry during an API request, lost network, resumed attempts, and manual edits restored by the server. Never alter navigation restrictions, timers, attempt tokens, or hidden question sequence fields.

The earlier screenshot with full marks and conflicting option icons does not establish an extension bug or a bad authoring key by itself. Model selection, applied selection, and server grading must be compared independently on a self-made fixture. Do not add answer-specific exceptions to match one site's feedback.

## Media, equations and contexts

These are content capabilities across types, not new qtypes:

- Math: preserve a reliable textual representation of TeX/MathML or accessible math; avoid sending the formula twice because a renderer adds an accessibility copy. Do not strip formulas just because they render as SVG. This needs new extraction fixtures: current code skips SVG/canvas.
- Images: include only images of the chosen question and required choices; handle lazy loading, transparent backgrounds, resizing, per-question budgets, and failed encoding. A model must advertise/support the required modality. Alt text is not a substitute for missing visual evidence.
- Image tasks: distinguish semantic regions, visible slots and free coordinates. Coordinate transforms must account for scaling, scroll, image dimensions and the widget's actual marker anchor.
- Audio/video/PDF/embedded material: current text/image handling is insufficient. Offer a clear unsupported-media outcome or explicitly supplied transcript; do not silently treat an unheard recording as understood.
- Frames and editors: top-frame support does not imply cross-origin iframe access. Keep permission checks; do not bypass browser origin rules or managed-browser restrictions.
- Tables, multilingual labels, RTL, Unicode, repeated option labels, localization and mobile layouts need fixtures. Never locate a field by the English word “Answer” alone.
- Course-dependent definitions and shared Description passages must come from explicit course context/selection. No automatic scraping of the course, answer bank, or external sites is implied. API calls do not acquire web search by changing the prompt.

## Non-Quiz boundaries

[Lesson](https://docs.moodle.org/405/en/Lesson_activity) has branching pages and its own response flow; matching names do not make Quiz adapters compatible. [H5P](https://docs.moodle.org/405/en/H5P_activity) can be an activity or embedded content and has its own libraries and lifecycle. SCORM packages, external LTI tools, Assignment uploads, Workshop submissions, Feedback/Survey and Choice activities are separate products of Moodle's activity system. Recognize the boundary and give a readable unsupported result; research each integration independently if requested.

## What this research did and did not verify

Verified by reading: the standard list, the distinctions above, selected renderers, representative official plugin listings, and the current FloatAI dispatch/extraction code. No production code, permission, API key, or quiz attempt was changed for this research. No new browser test was executed. Compatibility claims must advance only when the implementation plan's real-Moodle persistence gates pass.
