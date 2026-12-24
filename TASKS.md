# Tasks — Pulse

Live task list. Every task has an owner and a VERIFY condition. A task is done when the
VERIFY passes, not when someone says it is.

**VERIFY is a command, not a verdict.** `/verify` runs the first backticked command and reports
what happened. A task that cannot be checked by a command says so in plain words, no backticks.

Outcomes live in `PLAN.md`; this list holds the work around them and does not repeat them.

## In progress

| # | Task | Owner | VERIFY |
|---|------|-------|--------|
| 11 | Fix what the new tests turned up in the plan reader and verifier. First: `rm -fr`, `git -C . push`, `dd` and writes to a raw disk are not refused today. On hold: built on `fix-verifier-gaps`, failed review twice, not pushed; open faults are in PROGRESS, 2026-12-23 | builder | `node --test test/verify.test.js test/plan.test.js` exits 0 on the fix branch |

## Queued

| # | Task | Owner | VERIFY |
|---|------|-------|--------|
| 4 | Confirm or drop the lead's overnight freeze of Project map items 0, 1, 3 and 5 | user | the owner says so in chat; no command can check it |
| 7 | Decide which boxes a bare test run like `npm test` covers; map items 2, 4, 6, 7 and 11 wait on it | user | the owner decides; recorded in DECISIONS.md |
| 9 | Project map item 5: every edit lands in the right project | builder | `node lib/eval.js --suite map-place` exits 0 |
| 10 | Project map item 3: folders become boxes | builder | `node lib/eval.js --suite map-boxes` exits 0 |
| 24 | Hook, when a chat stops: when the only new line of the saved chat is not finished yet, `scan_transcript` skips past it, so that line is never counted. After task 22 | builder | `node --test test/hook-stop.test.js` exits 0, with that case in it |
| 25 | Hook, when a chat stops: a line of the saved chat that is valid JSON of an unexpected shape, such as a bare text, makes every later stop of that chat count nothing. Not expected from Claude Code. After task 24 | builder | `node --test test/hook-stop.test.js` exits 0, with that case in it |
| 26 | `pulse-notify` and `pulse-status` have task 22's fault: under Shift JIS a notification can hold a stray character and a phase named `Å b` is split in two; under EUC-JP a notification can come out empty; under GBK, Big5, EUC-JP and EUC-KR the menu bar shows a piece of the script's own code, even for plain English | builder | `node --test test/locale.test.js` exits 0, with those cases in it (the file does not exist yet) |
| 27 | A hook that is killed in the middle of a save leaves a small `.tmp`, `.seen` or `.new` file beside the chat's state, and nothing removes it. Low priority | builder | `node --test test/state-file.test.js` exits 0, with that case in it |
| 5 | Sign Claude back in, so Pulse's own AI stops being paused: run `claude` in a terminal, then `/login` | user | checked by eye: the dashboard no longer says AI paused |
| 6 | Signed proof-of-progress receipts: the next piece after the Project map. Noted only, not planned or started | user | nothing to check until it has a plan |

## Done

| # | Task | Owner | VERIFY | Completed |
|---|------|-------|--------|-----------|
| 1 | Unit tests for the plan reader and the verifier, plus one test that runs all eight offline replay suites and fails a suite that checked nothing (PR 6) | builder | `node --test` on `add-tests-ci` → 61 passed, 0 failed, Node 22.16.0 and 18.17.0 | 2026-12-23 |
| 2 | GitHub Actions runs the tests on macOS, Node 18 and 22, on every PR into `dev` or `main` (PR 6) | builder | `gh pr checks add-tests-ci` → both jobs pass, exit 0 | 2026-12-23 |
| 12 | Merge PR 6, the unit tests and CI, into `dev` | user | `git ls-tree --name-only origin/dev .github/workflows/test.yml` → prints the file, exit 0 | 2026-12-23 |
| 17 | Decide where the edit log's 3 ms limit must hold: on this Mac; GitHub prints the figure without failing | user | `grep -q "^## D2 " DECISIONS.md` exits 0 | 2026-12-23 |
| 3 | Merge PR 5 into `dev` | user | `git grep -q "exclude=.DS_Store" origin/dev -- PLAN.md` exits 0 | 2026-12-23 |
| 14 | Merge PR 7, the map's test harness, into `dev` | user | `git cat-file -e origin/dev:lib/map.js` exits 0 | 2026-12-23 |
| 15 | Merge PR 8, the live edit log, into `dev`, after the 3 ms check passed on this Mac (D2) | user | `git cat-file -e origin/dev:test/map-log.test.js` exits 0 | 2026-12-23 |
| 18 | Merge PR 9, the map's plan and these files, into `dev`. Merging it confirms the plan's freeze line | user | `git cat-file -e origin/dev:TASKS.md` exits 0 | 2026-12-23 |
| 13 | Project map item 0: the shared test harness (PR 7), with the two checks that waited for the rebuild | builder | `node lib/eval.js --suite map-fixture` exits 0 | 2026-12-24 |
| 8 | Project map item 1: the edit log, live (PR 8) and rebuilt from old chats (branch `map-rebuild`) | builder | `node lib/eval.js --suite map-log` exits 0 | 2026-12-24 |
| 19 | Merge the PR from `map-rebuild`, the edit log rebuilt from old chats, into `dev`. Run the 3 ms check on this Mac first (D2) | user | `git grep -q rebuildEdits origin/dev -- lib/map.js` exits 0 | 2026-12-24 |
| 16 | Edit log: under an old East Asian text encoding (`LANG=ja_JP.SJIS`), an edit in `café Å` logs a wrong file path. In `log_edit`, `name` is set before `LC_ALL=C` takes effect; move it to the next line. Same change: tests for the exact length limit of a `map/keys` line, and for a path holding both `/.git/` and `/.git/worktrees/` | builder | `node --test test/map-log.test.js` exits 0, with those three cases in it | 2026-12-24 |
| 20 | Hook: when an edit holds half of an emoji (a lone surrogate, such as `\ud800`), jq 1.6 on this Mac refuses the input and the hook does nothing for that edit, map or not. The rebuilt log has it | builder | `node --test test/map-log.test.js` exits 0, with that case in it | 2026-12-24 |
| 21 | Hook, when a chat stops: `scan_transcript` skips every line of the saved chat that holds the first half of an emoji without its second, so the chat's edit count is too low and it can name the wrong file as the current one | builder | `node --test test/hook-stop.test.js` exits 0, with that case in it | 2026-12-24 |
| 23 | A chat's state file that jq can't read is lost: jq 1.6 prints an error but exits 0 on a state holding half an emoji, so `merge` in `bin/pulse-hook` and `bin/pulse-goal` puts an empty file over it, and the chat's counts and goal are gone. An unreadable state must never be silently replaced. Before task 22 | builder | `node --test test/state-file.test.js` exits 0, with that case in it | 2026-12-24 |
| 22 | Hook: under `LANG=ja_JP.SJIS`, a raw delete character (0x7f) right after `Å` still makes the hook do nothing for that event, as bash changes it while reading the input. Very rare | builder | `node --test test/map-log.test.js` exits 0, with that case in it | 2026-12-24 |
