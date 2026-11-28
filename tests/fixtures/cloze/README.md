# Core Moodle Cloze fixtures

Self-written benchmark questions rendered with installed Moodle 4.5.16+ (Build 20261124). `index.json` records source hashes and captured states. The fragments came from in-memory core question definitions/usages, without a saved course or attempt. The outer HTML shell is an offline wrapper, without Boost CSS or quiz JavaScript.

`expected-answers.json` is a test oracle, never provider input. The XML authoring source and capture tools are in the independent preparation pack under `outputs/FloatAI-phase3-prep`. Test names identify each question, but generated Moodle usage IDs and option values carry no answer meaning.

`boundary/` contains synthetic mutations of the captured fragments. Its index records intended runtime requirements separately from the original fixture-shape checks. Runtime DOM assertions live in `tests/unit/cloze.dom.test.ts`; extension and real-Moodle save-and-return tests live in the e2e suite.

Captures include both ordinary and read-only controls, a wrong manual text/checkbox choice, prefilled radios and complete answers. Accessibility counters can accumulate across captures made in the same PHP request; they are not part IDs.

Reference: Moodle's `question/type/multianswer/renderer.php`, `question.php` and `questiontype.php` on the 4.5 branch. No compatibility claim for arbitrary themes or plugins.
