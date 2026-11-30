# Interaction review: Moodle, click mode, capture, TinyMCE and drag-and-drop

Date: 2026-11-30. Read-only review of Codex's working copy `work/floatai-desktop/desktop` (HEAD `55b2db6` plus
uncommitted changes). Nothing in that working copy was edited. No GUI, browser, Docker, Playwright or helper was run.
All findings below come from reading the code. The ones marked "confirmed by code" follow directly from the code path
shown. The questions at the end need a test on the real desktop before anyone calls them defects.

## Files read (SHA-256)

Three files changed while this review was in progress. Both versions are listed. The findings were checked again
against the second version; line numbers refer to the second version where it exists.

| File | First version read | Version re-checked at the end |
| --- | --- | --- |
| `src/main/moodle.ts` | `4926f7f0d3fb9a94bf628a4d5c0dc6451ad45df9805904c662b7f980351d7ce2` | same |
| `src/main/clickMode.ts` | `8b56aabe250908a27cd7f3b946161ebd83eae287d42ecbb7e80b0938e7ea5d8a` | same |
| `src/main/capture.ts` | `550b219018c96f58415e69a10367840cf3b747a25a503dd86e0080cd8a4e7cfb` | same |
| `src/core/moodle.ts` | `500769e6b6a043f7c0a5f5376e0fcc64d02041a751b5fa206a54191d11b7f8e7` | `024652bc8e9eae6a5348b6396940b5ebabc160c3ce606e6329875138012eb9ab` (adds Ordering; only the ordering parts and the drop parts were read again) |
| `src/platform/windows/helper/FloatAIHelper.cs` | `82f09dccb18e50444d3ef386bb3398127130b81ec5d3ae715b097791bfdb9f81` | `dfdc53797e462b087dbec9cf6df7705f85e6cc8da86754d72d20a97cd2faeb31` (finding lines checked again) |
| `src/platform/windows/helper/MoodleInteraction.cs` | `8fceba2a0bde4b0ec6a62bf494eea01cfd4c4aef9976337d7cf99e3362fb96c9` | `5a8c12eadf3f7a214755913f6d7e68780b0321f649cabfb4d43ca2b798648fce` (lines 72–297 read again) |
| `src/main/index.ts` (context only) | `9c7a3a9586024157d02d49f61300f235e5c5606ac573bb20729cceb5dda242de` | same |

## Findings (confirmed by code)

### F1. The occlusion check of a question image tests only 3 points (scenario 4) — medium

`FloatAIHelper.cs:985–986` (`MoodleImage`) checks `WindowFromPoint` at the top-left corner, the bottom-right corner
and the centre of the image.

Scenario: a small always-on-top window (a notification toast, a sticky note, a screen-recorder control bar) covers the
**top-right** or **bottom-left** corner of the image, but none of the three tested points. `MoodleImage` reports the
image as visible. `capturePhysicalImage` (`capture.ts:179–192`) crops the screen picture, and the image sent to the
model contains pixels of the other window. The before/after rectangle comparison in `moodle.ts:50–54` does not catch
it, because the rectangle does not change.

Minimal fix (in `MoodleImage`): test a grid instead of 3 points, for example every 16 physical pixels along all four
edges plus a 4×4 interior grid. More exact: enumerate the visible top-level windows above the browser in z-order
(`GetWindow(GW_HWNDPREV)` from the browser, skip cloaked or invisible ones) and refuse when any of their rectangles
intersects the image rectangle.

### F2. A running apply cannot be stopped from the keyboard, the tray or "Cancel" (scenario 2) — medium

The helper reads stdin one command at a time. `moodleApply` can run for up to 45 s (`moodle.ts:110`).
`MoodleService.cancel()` (`moodle.ts:21`) only aborts the model request and clears `pending`.
`ClickMode.stop()` (`clickMode.ts:26`) and the tray item "Остановить режим клика" (`index.ts:424`) queue
`mouseWatch(false)` behind the running apply. The helper sees it only after the apply has finished.

Scenarios:
- Panel mode (no `clickSequence`): the user presses "Cancel" while answers are being typed or drop items placed. Nothing
  stops; the remaining actions are applied.
- Click mode, stopped from the tray or with a shortcut: the same. A **mouse** click or scroll does cancel, because the
  global hook increments `mouseSequence` and `GuardClick` (`MoodleInteraction.cs:265–271`) runs before each action
  and each drop step.

What limits the damage today: each action re-reads the question and compares it with the expected state
(`FloatAIHelper.cs`, `MoodleApply`), so a changed question stops the apply.

Minimal fix: a cancel signal that does not go through the command queue. For example, the helper reads stdin on a
separate thread and handles a `{"cmd":"cancel"}` line at once by setting a volatile flag. `GuardClick` (or a new
`GuardCancel`) checks that flag before every action, drop step and ordering move. `MoodleService.cancel()` and
`ClickMode.stop()` then send that line.

### F3. One slow hit test turns click mode off (click mode) — low to medium

`MoodleInteraction.cs:252–258`: when a click's UI Automation hit test is not ready after 2.5 s, `MousePoll` throws
`watch_timeout`. `clickMode.ts:42–44` treats any error of `mousePoll` as "helper unavailable": it calls `stop()` and
shows "Режим клика остановлен: системный помощник недоступен".

Scenario: the first click on a page where Chrome has not yet built its accessibility tree, or a busy page. The hit test
takes more than 2.5 s, and click mode is turned off with a misleading message.

Minimal fix: in `MousePoll`, drop a click whose hit test is too slow (reply without `click`, or with `click.hits = []`)
instead of throwing. Or, in `ClickMode.poll`, ignore `HelperError` with code `watch_timeout` and keep polling.

### F4. Click mode that was stopped is still "on" in the settings (click mode) — low

The tray item `index.ts:424` and the error path `clickMode.ts:43` call `clickMode.stop()` but leave
`settings.moodleClick` true.

Scenario: the user stops click mode from the tray. The settings still show it as on. After the next start of FloatAI
(`index.ts:710`) it is on again, without the user turning it on.

Minimal fix: a single "turn click mode off" function that also saves `moodleClick: false` and pushes the new state to
the window. Use it from the tray and from the poll error path.

### F5. A failed drop placement leaves an item the model did not choose (scenario 6) — low

`MoodleInteraction.cs:86–112` (`ApplyDrop`) presses the Right key to cycle the choices of a drop zone until the wanted
choice is in place. If that does not happen within `limit` steps, it throws `unverified`. A failure in the middle has
the same effect: "Another placement changed" (line 106) or "Drop zone lost focus" (line 90).

Scenario: the wanted choice cannot be reached (a group mismatch the checks missed, a Moodle variant that skips items).
After the failure the zone holds the **last choice cycled in**: an answer nobody chose. The result correctly says
`complete: false`, and the status asks the user to check the question. But the page is left with a wrong answer in
that zone, and the message does not say which zone.

Minimal fix: on any failure after the first key press, keep cycling until the zone is empty again (no element with
`inplace<place>` in the group), then throw. If emptying fails too, include the zone (`place`) in the error message.
The same applies to `ApplyOrder` (`MoodleInteraction.cs:134–156`): a failure leaves a partly reordered list. That is
honest (`complete: false`), but the message should say so.

## Checked, no defect found

1. **Apply after a change of question, tab, window or a new click.**
   - Before the first write, `MoodleApply` reads the form again and compares the SHA-256 token of text, control
     identities and answer states with the token from the read. Each action re-checks the state, the foreground window
     and the form identity.
   - Another tab has other runtime ids, so its token differs.
   - Panel mode: `enterBrowser` (`index.ts:101–108`) refuses another foreground window.
   - Click mode: `GuardClick` refuses after any later click or scroll.
2. **Cancel or turning a mode off leaves a pending answer.**
   - `cancel()` clears `pending`. `read()` clears `pending` and `prepared`. `apply()` takes `pending` once, also on
     partial failure, and drops the page afterwards (`moodle.ts:100, 111`).
   - `ClickMode.stop()` calls `cancel()`. A new click cancels a running `solve` through `activeSequence`
     (`clickMode.ts:37`).
   - Only F2 remains: an apply that has already started is not stopped.
3. **Overlapping UIA commands, helper restart, old snapshot.**
   - `MoodleService.running` serialises read, prepare, solve and apply.
   - `page.session` is compared with `helper.sessionId` in `solve`, `apply` and the image capture. Click mode stops when
     the session changes.
   - The hit-test thread uses UI Automation in parallel with the command thread. Both are MTA threads, and the hit test
     does not write anything.
4. **Capture.**
   - The image must lie fully inside the document viewport, and the foreground window must be the browser.
   - The rectangle must not move between the two `moodleImage` calls.
   - Physical pixels are converted with `screen.screenToDipRect`, and a rectangle that spans two monitors is refused
     (`capture.ts:182–185`).
   - The helper is per-monitor DPI aware (`FloatAIHelper.cs:128`), so UIA rectangles, `WindowFromPoint` and hook
     coordinates use the same physical pixels.
   - Only F1 remains, plus question Q3.
5. **TinyMCE.**
   - The editor is found by runtime id and must be the TinyMCE body of the expected `q…_answer_id_ifr` frame.
   - It must be empty at read time, before the first write and right before the paste.
   - Focus and foreground are checked before Ctrl+V.
   - The clipboard is saved first. A clipboard with formats that cannot be restored is refused. The clipboard is
     restored only if nobody changed it meanwhile, and FloatAI's own text is kept out of the clipboard history.
   - See questions Q1 and Q2.
6. **Drag-and-drop.**
   - The choice must be in the same group and in the same question segment as the zone (`ValidateDrop`), and the zone
     must be empty.
   - A one-time item cannot be used twice in one answer (`core/moodle.ts:134–156`), and the read refuses questions with
     items already placed.
   - Success is the observed state "item `choice<n>` is in place `<p>`". Other placements and the rest of the question
     are compared at every step.
   - Only F5 remains.
7. **IPC and model input.**
   - The renderer can pass only a page UUID, a `Q<n>` id, course context (≤ 10 000 characters) and a reply UUID
     (`index.ts:478–485`).
   - All actions are built from the stored snapshot fields; the model supplies only option numbers and text values
     (`core/moodle.ts`, `parseMoodleAnswer`; Ordering at line 148 maps numbers to snapshot rids).
   - The helper checks answer control ids against `^(menu)?q\d+(:|_)\d+_` inside the active `responseform` only.
   - The research commands `act` and `dumpTree` are not called by `main`. `testClick` needs `FLOATAI_TEST=1` in the
     helper's environment.
8. **API or disk errors.**
   - `solve` refuses a failed, refused or truncated reply.
   - `apply` returns `complete: false` with the number of confirmed actions.
   - A failed settings save is returned as an error (`index.ts:504–505`).
   - `configure`, `poll` and `process` catch their errors.
   - A model reply wrapped in a Markdown code fence fails `JSON.parse` and shows the parser's message. That is a
     failure, not a false success, but the message is not helpful (optional: strip one ```json fence before parsing).

## Questions for testing (not confirmed)

- **Q1. TinyMCE paste timing.** `PasteEditor` waits 350 ms after Ctrl+V and then restores the user's clipboard
  (`FloatAIHelper.cs:933–939`). If Chrome reads the clipboard later than that (a busy or slow machine), could the
  editor receive the user's **old** clipboard instead of the answer? The text check then reports `unverified`, but the
  wrong text would already be in the editor. Test: a long answer while the CPU is loaded. Possible fix: wait until the
  editor text changes (with a timeout) before restoring.
- **Q2. TinyMCE text check.** Plain text with blank lines is pasted as paragraphs. Does TextPattern return the same
  line breaks? If not, a successful paste is reported as `unverified`. This is a false failure, not a false success.
- **Q3. Images under Moodle's fixed navigation bar.** `ScrollItemPattern.ScrollIntoView` (`FloatAIHelper.cs:978`) may
  align the image with the top of the viewport. Boost's fixed navbar would then cover its upper part. That covering
  element belongs to the browser window, so `WindowFromPoint` cannot see it, and the viewport check uses the Document
  rectangle that includes the area under the bar. Test with an image near the top of a long question.
- **Q4. Image hash after `prepare`.** `apply` captures the images again and needs byte-identical PNG/JPEG data
  (`moodle.ts:105–108`). Animated images, a blinking caret, hover effects or sub-pixel scrolling would make every apply
  fail. Safe, but possibly frequent; measure it.
- **Q5. First click in click mode.** Together with F3: how long does Chrome take to answer the first `FromPoint` on a
  page that UI Automation has not touched yet?
- **Q6. Window after `prepare`.** `enterBrowser` hides the chat window before the image capture (`index.ts:106`).
  Check that the panel shows again with the prepared images, so the user can review them before sending.
- **Q7. Re-baselining after drop and ordering.** After a drop or ordering action, the expected tree is read again from
  the live page (`FloatAIHelper.cs:1288`). A change the user makes elsewhere in the question between the last step
  check and this read would be accepted as expected. The window is short; check whether comparing only the non-drag
  state with the previous baseline would be enough.

## Suggested order

F2 and F1 first (they can change a real attempt or send wrong pixels), then F3 and F4 (click mode turning itself off
or on), then F5.
