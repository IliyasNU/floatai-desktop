# FloatAI: Moodle support implementation plan for Claude

Planning date: 2026-11-28. Read [the research and coverage matrix](moodle-question-research.md) first. This file is a handoff prompt and phased backlog, not an instruction to build every adapter in one session.

## Start here

Work in `C:\Users\илияс\Documents\Codex\2026-11-18\new-chat\work\floatai-field-reply`.

Read applicable AGENTS.md, `git status`, current code and tests before editing. At the research snapshot, HEAD was `9224e84` / 0.2.1 and someone was already implementing matching dropdowns in uncommitted files. Do not revert, stage, split, overwrite, or commit those changes without coordinating with their owner. Re-check the tree; these facts may have changed.

The desired product is broad, explicitly tested Moodle support while retaining the existing chat, API configuration, permissions, automatic launch, selection and click modes. Treat AI answer quality, correct DOM application, and server persistence as three separate outcomes. A successful click does not prove a correct answer or a saved response.

The research identifies 17 core types, but no finite implementation covers every private question plugin. Always keep an explicit unsupported path. No hardcoded answers or site-specific workarounds based on one university quiz's feedback.

## Release rules

1. Implement one bounded phase per session and one adapter family at a time. End each session with a clear handoff. Avoid a repository-wide rewrite before the current matching work is stable.
2. Use self-made questions on a local Moodle or Moodle Sandbox. Do not use a real university attempt as a development fixture. Build isolated fixtures without real users, credentials, private content or API keys.
3. Keep API key persistence, endpoint binding, trusted storage, API permissions, exclusions and startup settings. Model data must not include keys, tokens, cookies, URLs or irrelevant page content.
4. No automatic Check, Try again, Next, Submit, Finish attempt, file upload, code execution, grading request, certainty selection, or attempt creation. A page load alone must not send a model request.
5. Preserve a user's existing answer and any intervening manual edit, including edit-then-clear. Treat read-only review and locked questions as non-writable.
6. Validate the complete response and target before the first write. Do not apply a valid-looking subset of an invalid response.
7. Browser updates are not permission bypasses. Do not add all-frame injection, broad new permissions, remote executable code, eval, or a page-world bridge without a demonstrated requirement and separate review.
8. No hidden repair/retry loop or unrequested extra paid request. Show an explicit retry when needed. Keep refusal, truncation, empty, insufficient-context, malformed and invalid-ID outcomes distinct.
9. Keep existing behaviour for supported types behind their existing paths until adapter parity is demonstrated. Feature flags for new adapter families should default off until their gates pass.
10. README and commit messages use simple English. Prefer focused commits; no PR unless requested. Report push status separately. Do not publish unrelated work.

## Common adapter contract (design, not code to copy blindly)

Use the current discriminated unions and request lifecycle. Introduce small shared helpers only when an actual second adapter needs them. A future adapter has these responsibilities:

| Step | Responsibility |
| --- | --- |
| Detect | Check activity context, known type signature and supported control layout. Return `supported`, `unsupported`, `ambiguous`, `readOnly`, or `alreadyAnswered`, not a loose truthy match. |
| Read | Build a bounded question representation from visible condition, labelled subquestions, constraints and media. Separate user-filled values from unanswered targets. |
| Snapshot | Keep document, URL, element identities, qtype, rendered instance, option identities/order, current values, edit epochs and required media. Keep browser-only identities out of the model message. |
| Ask | Serialize IDs and answer requirements using the existing question prompt and explicit course context. Model output is data, not executable instructions. |
| Validate | Parse a strict type-specific reply; check ID membership, per-part cardinality, completeness, allowed repeats, units, and all constraints. Resolve a model ID only through the saved snapshot. |
| Plan | Produce typed local operations for the whole answer. Re-read the question and reject changes before starting. |
| Apply | Use the existing trusted interaction path, preserving widget events and backing values. A model must never supply a selector, arbitrary DOM command or URL to execute. |
| Verify | Check controls and serialized widget values after each operation and at completion. In tests, navigate and confirm persistence on the server. |
| Present | Show a readable answer or a precise reason it was not applied. Preserve the existing raw-reply and retry UI. |

Priority: explicit composite qtypes first, explicit leaf qtypes next, existing generic webpage helpers last. An unknown Moodle plugin must not be filled merely because it contains one textarea or several radio buttons. A malformed recognized type must not fall through to a less strict generic route.

Do not claim atomic writes across arbitrary page widgets. Validation can be atomic before application; events during application can still rebuild a widget. Stop at the first unexpected mutation, identify verified versus unapplied parts, and report partial application honestly. Only roll back when the same saved nodes are still present, no manual interaction occurred, and reversing a widget is proven safe. Never erase a user's concurrent change to simulate a transaction.

Use outcomes such as `appliedLocally`, `partialApplication`, `staleTarget`, `userEdited`, `unsupported`, and `providerProblem`. Reserve server-persistence statements for evidence from a persistence test or the site's actual saved state. No fabricated grade/confidence guarantees.

## Phase 0 — stabilise matching and establish a compatibility baseline

Review the ongoing `selectMatch.ts` implementation after its author is finished. Confirm `match` and `randomsamatch` rendering, opaque option values, repeated categories, shuffled orders, distractors, prefilled rows, localized placeholders and row-text clicks. Keep `gapselect` and `multianswer` separate.

Add or maintain a versioned capability manifest in documentation/test data: adapter ID, exact qtype, supported Moodle/theme/plugin revisions, supported variants, tested modes, persistence evidence, limitations. This is not a claim of support for every version in a numeric range.

Audit review/readonly detection and secondary behaviour controls before extending generic filling. Add negative fixtures for unknown qtypes, description-only content, certainty radios, unit selectors, navigation controls and locked questions. Distinguish HTML availability from editability and attempt state.

Exit: matching is separately tested and committed; existing 0.2.1 features pass; unknown/composite widgets are rejected deliberately. No runtime-wide refactor is required to finish this phase.

## Phase 1 — certify the simple core types and numeric units

Certify explicit adapters or supported variants for multichoice (single and multiple), truefalse, shortanswer, numerical, calculated, calculatedsimple and calculatedmulti. Reuse interaction helpers, not unproven assumptions.

Numerical must model number plus unit when required. Represent a unit as an allowed item ID or a constrained literal only where the actual control accepts text. Preserve separate user-entered parts; if a value is present but a unit is missing and that state is ambiguous, return an explanation instead of silently assuming a unit. Read current-instance values, visible precision instructions, and math reliably.

Fixtures: one/many correct checkbox answers, zero placeholders, two languages, shuffled/rebuilt options, decimals and exponent notation, signed values, unit text/radio/select, value/unit before or after one another, two generated calculated instances. Exact text constraints must remain visible in the request. No answer key or tolerance inference from hidden data.

Exit: all supported numeric variants survive a Moodle save-and-return; existing choice/field/selection tests pass. Unsupported math/media or unit variants fail clearly without partial filling.

## Phase 2 — missing-word dropdowns

Add `qtype_gapselect` using in-passage blank markers and actual per-blank options. The surrounding sentence, table, or paragraph must remain understandable. Reuse selection validation primitives from matching only where semantically equal; keep type detection and context extraction separate.

Fixtures: several blanks in one paragraph, blanks in a table, shuffled groups, allowed repeated selections, prefilled blanks, placeholder variations, option removal during request, changed passage, a select outside the question. A generic table-row reader must not handle this type.

Exit: one request fills only unanswered known blanks; both trigger modes work; next/previous confirms saved choices.

## Phase 3 — Cloze and composite questions

Build `qtype_multianswer` as a parent question containing typed parts: short text, numerical, select, single-choice group and supported multiple-response group. Identify each part's prefix, visible placement, nearest context and restrictions. Do not enumerate every input under `.que` and guess its role.

Reply example (proposed schema, adapt to existing code):

```json
{"parts":[{"partId":"P1","kind":"text","value":"Paris"},{"partId":"P2","kind":"choice","optionId":"O3"},{"partId":"P3","kind":"number","value":"5"}]}
```

Validate all parts before applying. Unknown essential subtypes block automatic application of the whole question. Respect filled parts. Never let the old single-field or single-radio handler claim a partially supported Cloze question. Display meaningful part labels, not just IDs.

Exit: mixed inputs, reordered DOM, repeated labels and late manual edits pass; no part is applied on incomplete/invalid JSON. Real Moodle save-and-return proves the whole supported composite response persists.

## Phase 4 — ordering

Add `qtype_ordering` with a stable item-ID permutation. Inspect the exact core/plugin revision and JS state. Rendered starting order is an unanswered attempt state, but a user may already have reordered items without an obvious “answered” value: track the supported widget's state and use conservative handling on resumed attempts.

Fixtures: vertical and horizontal orientation, duplicate text with distinct IDs, images, subset-of-items questions, user reorder while waiting, a reset/replaced widget, keyboard interaction, and saved order after navigation. No HTML-only reordering with stale hidden fields.

Exit: a known widget interaction path and serialized order both verify. Leave unsupported media or legacy plugin revisions as draft-only.

## Phase 5 — visual drag-and-drop

Implement `ddimageortext` before `ddmarker`; both remain separate from `ddwtos`.

- `ddimageortext`: capture the question image and allowed items, visible target slots, groups and reuse rules. Use IDs rather than model-provided selectors or raw screen coordinates where slots are available.
- `ddmarker`: represent marker instances and points relative to an explicitly defined image space. Re-evaluate transforms on resize/scroll; use the actual widget anchor. Do not inspect private grading-region coordinates to obtain an answer.
- Reuse widget keyboard controls only if the actual version supports the needed operation; otherwise research the widget event contract on a self-made stand. Synthetic drag events are not guaranteed to behave like native dragging.

Fixtures: image zoom/resize, transparent background, scroll between request and reply, duplicate labels, groups, limited and reusable items, multiple instances, CORS/load failure, invalid coordinates, hidden-state mismatch and mid-application widget replacement.

Exit: request needs a model with vision, geometry and widget state are verified, and response survives server persistence. Otherwise return a readable manual proposal; do not announce successful placement.

## Phase 6 — essay editors and media capabilities

Provide explicit plain-text drafting for supported `qtype_essay` layouts. Add TinyMCE/other editor support only with a versioned adapter that updates both editor and submitted response. Never write to a hidden textarea without confirming the editor's real document and dirty-state contract. Keep existing text/templates/attachments.

Math extraction and alternate image renderers are shared improvements across adapters; audit them separately and add extraction regressions. Audio/video and attachment-only tasks need explicit user-provided content or a later modality-specific workflow. No automatic recording or file upload. Description is recognized as no-answer content, optionally attachable as context by the user.

Exit: existing drafts are preserved; word limits, editable frames, unload/reload and save-and-return are covered. Remaining formats are clearly marked read-only.

## Phase 7 — third-party adapters and non-Quiz activities

Deferred by the user to version 1.0.0. Do not implement this phase in the current release session.

Only implement a plugin after pinning a supported plugin revision and collecting a self-made fixture. Suggested order: matrix/OU checkbox variants, Gapfill, Formulas, STACK, Combined, then code-editor workflows. Inspect each plugin's own documentation and source; the names in the research are a discovery backlog, not certification.

Lesson, H5P, SCORM and LTI belong to separate milestones, with their own activity/frame detection and persistence mechanisms. They must not reuse Quiz dispatch solely because their labels look alike.

Exit for every plugin: explicit capability declaration, deny-by-default unknown variants, positive and negative fixtures, browser interaction and real persistence evidence. No promise of universal plugin coverage.

## Reusable benchmark and regression gates

Extend the saved benchmark rather than inventing a new quiz for every run. Keep the existing `outputs\FloatAI-quiz.xml` intact until a verified replacement is ready. Add a source-controlled self-made fixture pack and a manifest, with reproducible course/quiz setup or XML import. Adding questions to the bank is a separate step from adding them to a quiz. Ordering/drag/editor fixtures may require JS initialization and cannot be validated by static HTML alone.

Use at least these benchmark IDs:

| Group | Minimum fixtures |
| --- | --- |
| `MC-S`, `MC-M`, `TF`, `SA` | Radio single, checkbox one/subset/all, localized true/false, case-sensitive/Unicode short text |
| `NUM`, `CALC`, `CALCSIMPLE`, `CALCMULTI` | Plain number, unit variants, exponent/locale, two generated instances, choice variants |
| `MATCH`, `RANDOMMATCH`, `GAPSELECT` | Reused categories, extra choices, shuffled rows/options, inline blanks and groups |
| `CLOZE` | Every supported child type, mixed children, partial prior answer and unsupported child |
| `DDTEXT`, `DDIMAGE`, `DDMARKER`, `ORDER` | Reuse/groups/duplicates, visual transforms, interrupted interaction, serialized-state check |
| `ESSAY`, `DESCRIPTION` | Plain/rich/template/attachment-only variants and no-answer description |
| `UNKNOWN`, `READONLY`, `BEHAVIOUR` | Unknown plugin, review/locked attempt, certainty controls and manual Try again |

For each implemented family, verify both selection and click mode, one request per action, no request on page load, focus/visibility changes, no overwriting manual edits, disconnection, preserved API key, exclusions, withheld permission, malformed provider response, refusal, truncation, duplicate/out-of-range IDs and question replacement.

Run unit/DOM tests for extraction and validation; Playwright with a mock provider for reproducible integration; a real Moodle stand to prove widget serialization and persistence. Re-run the existing supported-type regression suite after routing changes. Use a second Moodle release/theme before claiming cross-version compatibility. Unknown themes/versions remain unverified, not automatically broken.

Do not run simultaneous Playwright processes that share output directories: they can delete each other's artifacts. Available Chromium, if still present: `C:\MyWebProjects\floatai\.playwright\chromium-1255\chrome-win64\chrome.exe`, via `FLOATAI_CHROMIUM`.

## Required handoff after each phase

Report exact supported variants and what remains unsupported; commands and actual pass/fail/skip counts; which Moodle/theme/plugin revisions were tested; whether server persistence was checked; relevant commits and push status. Update capability documentation before claiming the type is supported. Increment a release version only for a release, preserve the extension public key/ID, and verify production has no test hooks or localhost test permissions. Refresh the production folder and ZIP only after checks pass; existing API credentials must survive Reload.

Start the next Claude session with: “Read these two documents and the current git status. Finish or coordinate the ongoing matching work, then implement only the next uncompleted phase with its acceptance gates. Preserve the current working features and unrelated edits. Stop for a handoff when that phase is verified; do not implement the whole backlog in one pass.”


## Implementation record for the next session

Phases 0–2 were released before this work. Phases 3–6 now have separate adapters and stand coverage:

- Phase 3: native Cloze text, dropdown, radio and checkbox parts; filled parts preserved; private numerical/case grading is not inferred.
- Phase 4: core Ordering through move buttons and verified serialized state; prior saved/user-edited states are protected.
- Phase 5: image slots and markers through native keyboards, with public geometry only, verified native response and save-and-return.
- Phase 6: plain/monospaced essays and the tested Tiny 7.3 editor; visible word limits, protected drafts/templates, native save confirmation; native MathML extraction and explicit unsupported-media refusal.

The capability manifest records exact supported variants and limits. These phases are complete within those declared limits, not a promise to handle every renderer or theme. Phase 7 remains deferred by the user to **1.0.0**. Do not start it automatically when maintaining this release.
