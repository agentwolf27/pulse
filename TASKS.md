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
| 13 | Project map item 0: the shared test harness, open as PR 7. Two of its checks wait for later items | builder | `node lib/eval.js --suite map-fixture` exits 0 |
| 8 | Project map item 1: the edit log, live and rebuilt from transcripts. The live half is open as PR 8; the rebuild is not started | builder | `node lib/eval.js --suite map-log` exits 0 |

## Queued

| # | Task | Owner | VERIFY |
|---|------|-------|--------|
| 3 | Merge PR 5 into `dev` (needs the owner's sign-off) | user | `git grep -q "exclude=.DS_Store" origin/dev -- PLAN.md` exits 0 |
| 14 | Merge PR 7, the map's test harness, into `dev` | user | `git cat-file -e origin/dev:lib/map.js` exits 0 |
| 15 | Merge PR 8, the live edit log, into `dev`; after PR 7 and task 17 | user | `git cat-file -e origin/dev:test/map-log.test.js` exits 0 |
| 4 | Confirm or drop the lead's overnight freeze of Project map items 0, 1, 3 and 5 | user | the owner says so in chat; no command can check it |
| 7 | Decide which boxes a bare test run like `npm test` covers; map items 2, 4, 6, 7 and 11 wait on it | user | the owner decides; recorded in DECISIONS.md |
| 9 | Project map item 5: every edit lands in the right project | builder | `node lib/eval.js --suite map-place` exits 0 |
| 10 | Project map item 3: folders become boxes | builder | `node lib/eval.js --suite map-boxes` exits 0 |
| 17 | Decide where the edit log's 3 ms limit must hold. PR 8's Node 22 check failed on GitHub at 3.52 ms, and again at 3.74 ms after the log was made faster; in that second job the same check also passed once, so it depends on the moment. On this Mac it adds 0.6 to 0.8 ms. Lead's advice: enforce 3 ms on this Mac, and on GitHub print the figure without failing | user | the owner decides; recorded in DECISIONS.md |
| 18 | Merge PR 9, the map's plan and these files, into `dev`; after PR 5. Merging it confirms the plan's freeze line | user | `git cat-file -e origin/dev:TASKS.md` exits 0 |
| 16 | Edit log: under an old East Asian text encoding (`LANG=ja_JP.SJIS`), an edit in `café Å` logs a wrong file path. In `log_edit`, `name` is set before `LC_ALL=C` takes effect; move it to the next line. Same change: tests for the exact length limit of a `map/keys` line, and for a path holding both `/.git/` and `/.git/worktrees/` | builder | `node --test test/map-log.test.js` exits 0, with those three cases in it |
| 5 | Sign Claude back in, so Pulse's own AI stops being paused: run `claude` in a terminal, then `/login` | user | checked by eye: the dashboard no longer says AI paused |
| 6 | Signed proof-of-progress receipts: the next piece after the Project map. Noted only, not planned or started | user | nothing to check until it has a plan |

## Done

| # | Task | Owner | VERIFY | Completed |
|---|------|-------|--------|-----------|
| 1 | Unit tests for the plan reader and the verifier, plus one test that runs all eight offline replay suites and fails a suite that checked nothing (PR 6) | builder | `node --test` on `add-tests-ci` → 61 passed, 0 failed, Node 22.16.0 and 18.17.0 | 2026-12-23 |
| 2 | GitHub Actions runs the tests on macOS, Node 18 and 22, on every PR into `dev` or `main` (PR 6) | builder | `gh pr checks add-tests-ci` → both jobs pass, exit 0 | 2026-12-23 |
| 12 | Merge PR 6, the unit tests and CI, into `dev` | user | `git ls-tree --name-only origin/dev .github/workflows/test.yml` → prints the file, exit 0 | 2026-12-23 |
