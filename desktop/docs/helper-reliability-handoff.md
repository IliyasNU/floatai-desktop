# Helper client reliability: handoff

Date: 2026-11-30. Worktree `work/floatai-desktop-reliability`, branch `desktop-reliability`. Not pushed, not merged.

Scope: `src/platform/windows/helperClient.ts` (the Node side that starts FloatAIHelper.exe and talks to it over
stdin/stdout). The C# helper, the main process, Moodle, the UI, the network code and package files were not changed.

The public API is unchanged: `HelperError`, `new HelperClient(exePath, log)`, `available`, `sessionId`, `idle`,
`request(cmd, args, timeoutMs)`, `stop()`. One export was added: `HELPER_MAX_LINE_CHARS`.

Method: `child_process.spawn` is replaced in the tests by a fake process with real Node streams (stdin, stdout,
stderr) and controllable events. The real helper was not started (Codex uses it), and no GUI, browser, Docker,
Playwright or real API was used.

## Commits, in order

1. `5aff566` Track helper process sessions and reject commands on restart (cherry-pick of `0dc0dde`, unchanged)
2. `a3aa045` Keep the helper client from crashing the app and bound what it reads
3. this handoff (the commit that adds this file)

## Defects found (tests failed on 5aff566) and fixed

| # | Scenario | Before | Now |
| --- | --- | --- | --- |
| H1 | The pipe to the helper breaks (helper died; EPIPE). Node reports this through the write callback **and** as an `error` event on stdin. | stdin had no `error` handler, so the event was an **uncaught exception: it would crash the main process**. In the test run it was an "Unhandled error EPIPE". | `error` handlers on stdin and stdout end that helper process: its commands fail with `helper_unavailable` and the next request starts a new one. stderr errors are ignored. |
| H2 | stdout or stderr emits `error`. | Same: uncaught exception. | Handled as in H1. |
| H3 | The helper prints a JSON line that is not an object (`null`, `42`, `"text"`, `[]`). | `null` threw a `TypeError` inside the stdout `line` handler: an uncaught exception. | Only JSON objects are messages; anything else is ignored, like non-JSON lines. |
| H4 | `spawn` throws at once (for example EACCES or EPERM from an antivirus). | The raw `Error` was returned instead of a `HelperError`. | A `HelperError('helper_unavailable')` is returned. Nothing is left in a "starting" state, so the next request tries again (tested). |
| H5 | stdout sends data without a line end (a broken helper). | readline kept the partial line without any limit. | The client splits lines itself and keeps at most `HELPER_MAX_LINE_CHARS` (32 Mi characters, about 64 MB). A longer line ends that helper process. Its waiting commands fail, and the next request starts a new process. A complete 5 MB answer still arrives (tested). |
| H6 | `idle` while a request waits for the helper to start. | `true`, although a command was in progress. | `false` until the command has been answered or has failed. |
| H7 | `stop()` while a command waits. | The command failed with "Helper restarted; repeat the action". After `stop` that invites a repeat that cannot happen. | "Helper stopped". A timeout or a write error still says "restarted; repeat the action". |

## Checked and already correct (tests pass before and after)

- The helper never sends `ready`: the request fails after 5 s with `helper_unavailable`, the process is killed, and
  the next request starts a new process with a new `sessionId`.
- A `spawn` `error` event (ENOENT): the request fails; the next request tries again.
- The process exits before `ready`, and also after `ready` with two commands waiting. Each command fails exactly once,
  and neither is sent to the new process.
- A write fails through its callback: the command fails, the process is killed, and the command is not repeated.
- A hung command: it fails with `timeout`, the process is replaced, the other waiting command fails with
  `helper_unavailable`, and late answers of the old process are ignored. The new process gets only new commands.
- A duplicate answer settles a command only once. An error answer becomes a `HelperError` with the helper's code.
- `stop()` during the start and during a request: the promise fails, the process is killed, a late `ready` does not
  revive the client, and requests after `stop()` fail without starting a process.
- `sessionId` is 0 before the first start and increases with every new process. It stays the same while one process
  lives.
- No timer is left after a stop during the start or after a command timeout (fake clock). No `unhandledRejection` in
  any test.
- A helper file that does not exist: `available` is false, and `request` fails without starting anything.

## Test results

From `desktop/`: `npm run typecheck` passed; `npm run lint` passed with no messages; `npm test` passed:
8 files, **153 tests**. 21 of them are new helper tests (`tests/unit/helperClient.reliability.test.ts`); 7 failed on
`5aff566`.

## Notes for the main process (not changed)

- No command is repeated automatically. After `helper_unavailable` or `timeout`, the caller has to decide. A command
  like `insert` may already have typed into a field before the helper died.
- A helper that crashes again and again is started again on every request. There is no back-off or crash counter. If
  that is wanted, `main` could stop using the helper after several failed starts in a short time.
- `sessionId` and `idle` are not used by `main` on this branch. Their meaning is now: `sessionId` changes with each
  helper process; `idle` is true only when no command is waiting or starting.

## Limits

- Tests use a fake process. They show the client's logic. They do not show how Windows delivers pipe errors or
  process exits for the real helper.
- The line limit is in characters of decoded UTF-8 text. Memory use for one line is about twice the limit in bytes.
