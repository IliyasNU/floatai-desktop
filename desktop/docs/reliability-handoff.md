# Reliability handoff: API client, local data and the log

Date: 2026-11-30. Worktree `work/floatai-desktop-reliability`, branch `desktop-reliability`, based on `8c9311e`.
Not pushed, not merged.

Scope: `src/core/chatClient.ts`, `src/core/sse.ts`, `src/main/jsonFile.ts`, `src/main/secrets.ts`, `src/main/log.ts`.
`src/core/errors.ts` and `src/core/conversation.ts` were reviewed and not changed.
No public export, signature or type that other modules use was changed. Additions:
- `SseEventTooLarge`, `SSE_MAX_EVENT_CHARS` and an optional `maxEventChars` constructor argument in `sse.ts`;
- `readJsonDetailed` and `JsonRead` in `jsonFile.ts`.

Only mock fetch functions, in-memory streams and temporary folders were used. No GUI, browser, Playwright, Docker,
installer, real key or user profile was opened.

## Commits, in order

1. `5d9e10c` Make the provider client stop, time out and fail honestly
2. `1dcedb3` Keep settings, keys and the log safe under file system faults
3. this handoff (the commit that adds this file)

## Defects found and fixed

Each defect below has a regression test. Each test failed on `8c9311e` and passes now, unless the entry says otherwise.

### Network and SSE (`tests/unit/network.reliability.test.ts`)

| # | Scenario on 8c9311e | Fix |
| --- | --- | --- |
| N1 | The server closes a streamed answer cleanly before `[DONE]` and before any `finish_reason` (proxy cut, server restart). The half answer was returned as a **successful** answer. | Success now needs `[DONE]`, a finish reason, or the answer size cut. Otherwise the result is a `network` error, and the text received so far is kept in `partial`. |
| N2 | `fetch` ignores the abort signal (never settles). Stop and timeout did not end the request: the promise never settled. | Every wait (fetch, each body read, `res.text()`) is raced against the abort signal. |
| N3 | The body stream ignores cancellation and never delivers more data. Stop and timeout hung. The same happened while reading a plain JSON reply or an error body. | Same as N2. The body is then released without waiting for its cancel. |
| N4 | A fetch abandoned after a stop fails later. That could become an unhandled rejection. | A promise that is given up gets a no-op catch. Test: no `unhandledRejection` event. |
| N5 | The user stops while an error body (HTTP 500) is still arriving. Stop hung (N3); with a cooperative body the result was the HTTP error, not "stopped". | The user's stop is reported as `aborted`. |
| N6 | The provider error text contains the key near character 300. The text was shortened before masking, so the first characters of the key could remain in the message. | The body and in-stream error events are masked before `classifyHttpError` shortens them. |
| N7 | A stream sends one line without line ends (or a giant event). The parser kept it all in memory, up to the 16 MB stream limit. | The parser throws `SseEventTooLarge` above 1 Mi characters per line or event. The client reports `bad_response`, keeps the partial text and releases the body. |
| N8 | A plain reply over 4 MB or an error body over 64 KB: the client stopped reading but did not always release the body, because readAll released it only at the size limit. | readAll releases the body on every way out except a complete read. Tests check that the body's cancel was called. |
| N9 | A provider or proxy sends a correct SSE body with a wrong `content-type` (for example `text/plain`). The result was "not JSON", and the paid answer was lost. | When `stream` was requested and the body starts like SSE, it is parsed as SSE, with the same completeness rule as N1. |
| N10 | A bare `data` line (no colon) is an empty data line in the SSE format. It was ignored. | It is handled now. This one only affects how multi-line events are joined. |
| N11 | At the end of a stream the UTF-8 decoder was not flushed. | `decoder.decode()` runs before the final `flush()`. **No failing test:** a complete UTF-8 stream never needs this. It matters only for a stream that ends inside a character, which then is broken anyway. |
| N12 | `listModels` with a fetch that ignores its timeout signal never settled. | Raced against the timeout signal. A non-OK body is released. |

Also checked, already correct on 8c9311e (tests added, they passed before and after):
- events split at every possible position, LF/CRLF/CR, a CRLF pair split between chunks;
- several events in one chunk, comments, `event:`, `id:` and `retry:` lines;
- multi-byte characters (Cyrillic, CJK, emoji) split between network chunks;
- anything after `[DONE]` is ignored;
- malformed JSON keeps the partial text;
- an empty answer is never a success;
- no timers or abort listeners are left after a request.
- Parsing a long line in many chunks was **not** slow before the change (about 0.6 s for 800 KB). The new parser does
  not scan the same characters twice. This is a small improvement, not a fixed defect.

### Settings, keys and log (`tests/unit/storage.reliability.test.ts`)

Faults are injected by a wrapper around `node:fs`: a read that fails with EBUSY, a rename that fails with EPERM, a write
that fails with ENOSPC.

| # | Scenario on 8c9311e | Fix |
| --- | --- | --- |
| S1 | `settings.json` or `secrets.json` is locked for a moment (antivirus, indexer, sync tool). `readJson` treated it as broken and **renamed it to `.bad`**. | Reads are retried (5 attempts). A file that still cannot be read is left where it is. `readJsonDetailed` reports `unreadable` separately from `corrupt`. |
| S2 | `SecretStore.set` while `secrets.json` is locked. The failed read gave an empty list, and the write **replaced the file with only the new key**: all other saved keys were lost. | The key file is never rewritten after a failed read. `set` returns `{ persisted: false }`; the key still works in this run. |
| S3 | `SecretStore.set` when the write fails (disk full, no access). It threw, although the signature promises `{ persisted }`. | It returns `{ persisted: false }`. The previous file stays intact. |
| S4 | `SecretStore.delete` while the file is locked. The file was renamed to `.bad` (S1), with the encrypted key still in it, and the delete looked successful. | The key stops being used at once (it is marked deleted in memory). `delete` throws when it cannot read or write the file. Nothing is moved aside, and a later delete works. |
| S5 | `writeJson` used a fixed `.tmp` name, did not flush to disk before the rename, and gave up at the first refused rename. A failed rename left the `.tmp` file. | A unique temporary file is written and `fsync`ed before the rename. Transient rename errors are retried (10 attempts). On failure the old file stays and the temporary file is removed. |
| S6 | A second broken file replaced the first `.bad` copy. | Each broken copy gets a unique name: `<name>.<time>-<random>.bad`. |
| L1 | A log message with line breaks could look like several log entries. | One entry is one line. Line breaks become `⏎`, and other control characters become spaces. |
| L2 | `Authorization: Bearer …` or a bearer token that does not look like a known key was written as is. | Masked, whatever the token looks like. |
| L3 | A key saved in an earlier run was unknown to the log: `rememberSecret` was only called when the user typed a key. The log masked only key-shaped strings (`sk-…`, `AIza…`), so for example a Mistral-style key was not masked. | `SecretStore.get` and `set` register the key with the log. |
| L4 | One entry had no length limit. | Entries are cut at 2000 characters, after masking, so a cut cannot leave the start of a key. |
| L5 | `initLog` threw when the folder could not be created, and that would stop the app at start. | It never throws; without a folder the app runs without a log. |

Also checked, already correct (tests pass before and after):
- a key that cannot be decrypted reads as "no key" and keeps the other entries;
- deleting one key keeps the others;
- no key in clear text on disk, also not in temporary files;
- the log keeps at most two files of about 512 KB.

## Test results

From `desktop/`, after the last change:

- `npm run typecheck`: passed.
- `npm run lint`: passed, no messages.
- `npm test`: 5 files, **109 tests passed**. Of these, 46 are new reliability tests: 28 network, 18 storage and log.
  29 of the new tests failed on `8c9311e`: 16 network and 13 storage and log.

Not run here (by agreement: Codex uses the desktop): Playwright end-to-end tests, the installed app, a real provider.
The mock provider of the e2e tests sends `finish_reason` and `[DONE]`, so N1 should not change those tests. This is
**expected, not verified**.

## Changes needed outside this scope (not made)

1. **Settings that cannot be read are later overwritten** (`src/main/index.ts`, start-up). `readJson(settingsFile)`
   returns `undefined` for an unreadable file. The app then starts with defaults and the next `saveSettings` replaces
   the user's real file. Suggestion: use `readJsonDetailed`. On `unreadable`, keep running on defaults but do not save
   settings in this run, and tell the user.
2. **A failed settings write can crash the main process.** `saveSettings` → `writeJson` runs inside the debounced
   `moved`/`resized` timer. An error that is still there after the retries is uncaught there. Suggestion: catch it,
   log it and keep the settings in memory.
3. **Deleting a key can now throw** (S4). The `deleteApiKey` IPC handler should catch it and show "the key could not be
   removed from disk; try again", and still return the state (the key is no longer used).
4. **`persisted: false` is not shown.** After a failed save the window still says the key is encrypted and saved. The
   `setApiKey` handler should return the flag, and the settings view should say "saved for this run only".
5. **Electron's `session.fetch`** was not tested here. If it does not tie the body to the abort signal, N2/N3 now keep
   Stop and the timeout working. We did not check whether its connection is then closed at once.

## Known limits

- No automatic retry of paid requests was added. A dropped or timed-out request may still have been processed and
  billed by the provider. The message says so for timeouts.
- `fsync` reduces, but does not remove, the risk of losing a file at power loss. The rename is not flushed on its own
  (no portable directory fsync on Windows). This was not tested with a real power loss.
- An SSE stream that ends without `[DONE]` but with a finish reason in its last chunk is accepted as complete; one that
  sends neither is now an error. A provider that sends neither for complete answers would now show errors. We know of
  none, but only OpenAI-style streams were simulated.
- Retries for locked files wait synchronously (at most about 0.6 s for a read and 1.8 s for a rename) on the main
  process. That is acceptable for rare saves, not for a hot path.
- The masks cover keys that FloatAI knows, key-shaped strings and Authorization/Bearer values. A secret of another form
  that the app never handled could still reach the log if some code logged it. Today the main process logs no
  provider text.
- Timings in tests (fake clocks, 300 ms timeouts) show the logic. They are not measurements on a slow network.

## Second review (network client and context), on top of f39316e

Scope: `src/core/chatClient.ts` and `src/core/conversation.ts` changed; `sse.ts` and `errors.ts` checked, not changed.
Tests: `tests/unit/review.reliability.test.ts` (client) and `tests/unit/context.reliability.test.ts` (context).
23 new tests. **8 failed on f39316e** (marked "confirmed defect" below); all pass now.

### New commits, in order

1. `1bacd17` Release late responses, limit plain replies and refuse tool calls
2. `d940f2f` Keep images and text attachments within limits when building a request
3. this update of the handoff

### Findings

| # | Question | Result on f39316e | Now |
| --- | --- | --- | --- |
| R1 | A fetch that was given up (stop or timeout) answers later with a Response. Is its body released? | **Confirmed defect** (2 tests): the late Response was dropped without releasing its body, which can keep the connection open. | The late Response's body is cancelled. This works for `streamChat` and `listModels`. |
| R2 | Is a plain JSON answer limited like a streamed one after parsing? | **Confirmed defect**: the 4 MB byte limit applied, but a plain answer of 205 000 characters came back whole. A streamed answer is cut at `ANSWER_MAX_CHARS` (200 000). | Cut at `ANSWER_MAX_CHARS` and marked `truncated`, as for streams. |
| R3 | Stop or timeout while an HTTP error body is read: is the category right? | **Already correct** (3 tests pass). A stop gives `aborted`. A timeout keeps the category of the HTTP status (`auth` for 401, `rate_limit` for 429), because the status is the real cause. The body is released in both cases. | No change. |
| R4 | Is `finish_reason: tool_calls` treated as a successful text answer? | **Confirmed defect** (3 tests). Streamed text followed by `tool_calls`, or the old `function_call`, came back as a success. A plain reply with only `tool_calls` came back as "empty answer" (`bad_response`). | Any tool call or tool finish reason is a `model` error: "the model asked for a tool call; FloatAI does not run tools". The text so far is kept as `partial`. FloatAI sends no tools, so this only happens with providers or proxies that add tools themselves. |
| R5a | Do stopped or failed answers reach the next request? Is the last question ever lost? | **Already correct** (2 tests). An answer marked `failed` (the window marks every answer that did not finish) is left out together with its question. The last question is always sent, also after an unanswered question. | No change. |
| R5b | Are attachments limited in total? | **Confirmed defect at the builder level** (2 tests): `buildMessages` sent every image and every text it got, for example 7 images or 60 000 characters per attachment. Through IPC this was not reachable: `main` refuses more than `MAX_IMAGES_PER_TURN` images in the question and text attachments over `ATTACHMENT_TEXT_MAX`. | The builder sends at most `MAX_IMAGES_PER_TURN` images per question and cuts a text attachment at `ATTACHMENT_TEXT_MAX` with a visible note. Images from the history were already limited to `HISTORY_MAX_IMAGES` in total (test passes). The total text of one question is bounded by the number of attachments `main` allows (6 × 20 000 characters); the builder does not add its own total limit. |
| R6 | Are promises, timers, listeners or readers left behind on any way out? | **Already correct** (8 tests), except R1: success, HTTP error, malformed stream, early close, a fetch that throws, a stop during the stream, an early stop. No timer is left (fake clock). The caller's signal loses its listener again, and nothing adds `unhandledRejection` handlers. | No change beyond R1. |

### Checks

From `desktop/`: `npm run typecheck` passed; `npm run lint` passed with no messages; `npm test` passed:
7 files, **132 tests**.

Not run (as agreed): Playwright, the GUI, browsers, Docker, real providers.

### Limits of this review

- R1 is shown with a test double whose `cancel` is visible. Electron's `session.fetch` was not used, so we did not
  check whether its connection is closed at once.
- R4 treats any tool call as unfinished, also if the text before it looks complete. This is deliberate: FloatAI cannot
  run the tool, so the answer is not the model's final one.
