# Desktop 0.3.0 handoff

Date: 2026-11-30. Branch: `desktop`. The browser extension and its installed copy were not updated.

## Changes

- Added opt-in Moodle click mode, including automatic answering for supported text-only questions. The mode survives
  navigation and app restarts. Another click or scroll cancels a pending answer. Failed or stopped modes save the
  disabled preference. Old configuration/poll responses cannot stop a newer configuration.
- Added explicit image preparation, labeled multimodal requests, recapture/hash checks before application, z-order
  occlusion checks and destination hit testing. Image workflows always require a preview.
- Added empty essay/TinyMCE plain-text paragraphs, keyboard placement in text/image drop zones, both Ordering layouts,
  and free image markers with bounded repetition and verified coordinates.
- Added cancellation outside the helper queue through a private signal file and a native Escape hook. Helper sessions
  invalidate stale snapshots; mutation commands are never automatically replayed.
- Integrated the provider, storage and helper reliability changes from the independent reviews. Disk failures are
  reported in the app, including memory-only key storage and unsuccessful deletion. Unreadable settings are protected.
- Fixed a native/Electron focus race: toggle checks the actual foreground window before hiding a chat whose Electron
  focus flag is stale. A regression test failed before this fix and passes afterwards.

## Verification

- Final typecheck and lint passed. All 166 unit tests passed in 9 files.
- The packaged `release/win-unpacked/FloatAI.exe` passed 26 selected Playwright tests in one serial run (5.9 minutes),
  without retries or skips within that selection. These cover chat/restart/key storage, clipboard handling, protected
  targets, real Windows input, capture, native question clicks, cancellation and the Moodle workflows below.
- Real Chrome and an isolated Moodle 4.5.16+ Docker stand were used. The stand had its own port, project, synthetic
  account and quizzes. Tests used UIA/the shipped helper for reading and writing; DOM assertions and Moodle's own Next
  button verified persistence in fresh server responses. The mock provider tests transfer and storage, not AI accuracy.
- Moodle coverage: radios, checkboxes, short text, numbers/unit radios and lists, matching, missing-word lists, Cloze,
  TinyMCE paragraphs, text and image drop zones, reusable choices, vertical/horizontal Ordering, ordinary/repeated
  markers, pictures in the condition/options, changed images and a foreign window over an image corner.
- The selected command excluded `hotkeys:` because the user's older installed app held the default shortcuts.
  Real-provider tests were not selected; this release pass did not use the user's API key.
- A preliminary combined run refused an image workflow after a foreground change and timed out waiting for the chat
  in a multiline test. The separate focus regression above exposed a real toggle race. The affected workflows passed
  on rerun and in the final packaged run. A wall-clock parser benchmark also failed once under concurrent GUI load;
  it passed in the final serial unit run without loosening its threshold.
- The installer was built with `npm run dist`. The packaged manifest is 0.3.0, its helper matched the built helper,
  and its app archive contains no test fixtures, research files, saved settings or secrets.

Production GUI command (after preparing fresh synthetic attempts and creating the media quiz):

```powershell
$env:FLOATAI_APP_EXE = (Resolve-Path 'release\win-unpacked\FloatAI.exe').Path
$env:FLOATAI_DESKTOP_MOODLE_URL = 'http://localhost:8767'
$env:FLOATAI_MEDIA_CMID = '<cmid printed by tests/moodle-media.php>'
npx playwright test app.spec.ts system.spec.ts click.spec.ts cancel-apply.spec.ts moodle.spec.ts moodle-stand.spec.ts moodle-drag.spec.ts moodle-media.spec.ts --grep-invert 'hotkeys:'
```

## Installed update

The user then requested replacement of the installed app. The NSIS installer completed and replaced desktop 0.1.0
with 0.3.0. Computer Use verified version 0.3.0, model `gpt-6.1-sol`, the saved encrypted key status and all three
registered default shortcuts. The app was left running. No request was sent with the user's real API key.

The earlier launch from Claude used a virtualized profile under its package's `LocalCache\Roaming\FloatAI`, rather
than the ordinary `%APPDATA%\FloatAI`. Moving only `settings.json` and `secrets.json` restored the model but did not
open the key: Electron also needed the original `Local State` encryption metadata. After copying that file and
restarting, the installed app recognized the key. The original profile was retained; the new profile's prior Local
State was backed up in that profile. No plaintext key was displayed, entered, logged or added to the repository.

For future moves, stop FloatAI first and preserve both the encrypted store and its Local State on the same Windows
account. Avoid silently importing arbitrary profiles; confirm the intended source by its settings and keep backups.

## Limits and follow-up

- This session used one monitor at 125% scale. Multi-monitor/negative-coordinate paths are checked in code but still
  need a separate desktop pass, as do virtual desktops and Edge. Firefox is not supported by the Moodle adapter.
- Full images must fit on one monitor and in the viewport. Animated images, transparent overlays and small same-window
  overlays can cause refusals or escape sampled checks. No check eliminates every time-of-check race.
- Existing drafts, ambiguous labels, unsupported editors and incomplete accessibility trees are refused. The adapter
  is not universal plugin support. It compares current state, not the complete edit history of a field.
- Cancellation runs between actions. A blocked OS/UIA call must return or time out first. Partial writes/moves can
  remain; the error identifies the field and verified count. There is no automatic rollback, retry, Next or Submit.
- Marker placement uses fresh physical coordinates and requires the user not to move the mouse during application.
- The installer is unsigned. No GitHub push or PR is part of this release handoff.
