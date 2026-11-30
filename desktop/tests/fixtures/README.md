These are responseform accessibility snapshots from the local Moodle research stand, captured by
`research/moodle-uia.mjs`. They contain synthetic quiz content and runtime identifiers, not user browser data or API
credentials. The files retain the original page numbers. See `docs/moodle-accessibility.md` for the Moodle build and
research method. Collapsed-list choices are added explicitly by unit tests: those labels were not in these snapshots.

`moodle-media-uia.json` holds the responseform trees of the synthetic picture and formula quiz created by
`tests/moodle-media.php` (Moodle 4.5.16+ local stand, Google Chrome, Windows at 125%, 2026-11-30). They were read
through Windows UI Automation with the same properties the helper reads (type, name, AutomationId, class, rectangle and
the localized type of Custom elements); runtime ids are replaced by `<page>.<n>`. `static-flattened-options` is a
static copy of Moodle's multiple-choice markup in which Chrome did not expose the answer label wrappers. No user data.
