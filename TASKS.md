# Tasks — Pulse

Live task list. Every task has an owner and a VERIFY condition. A task is done when the
VERIFY passes, not when someone says it is.

**VERIFY is a command, not a verdict.** `/verify` runs the first backticked command and reports
what happened. A task that cannot be checked by a command says so in plain words, no backticks.

Outcomes live in `PLAN.md`; this list holds the work around them and does not repeat them.

## In progress

| # | Task | Owner | VERIFY |
|---|------|-------|--------|
| 1 | Unit tests for the plan reader and the verifier, plus one test that runs all eight offline replay suites and fails a suite that checked nothing | builder | `node --test` exits 0 |
| 2 | GitHub Actions runs the tests on macOS, Node 18 and 22, on every PR into `dev` or `main` | builder | `gh pr checks add-tests-ci` exits 0 |

## Queued

| # | Task | Owner | VERIFY |
|---|------|-------|--------|
| 3 | Merge PR 5 into `dev` (needs the owner's sign-off) | user | `git grep -q "exclude=.DS_Store" origin/dev -- PLAN.md` exits 0 |
| 4 | Confirm or drop the lead's overnight freeze of Project map items 0, 1, 3 and 5 | user | the owner says so in chat; no command can check it |
| 7 | Decide which boxes a bare test run like `npm test` covers; map items 2, 4, 6, 7 and 11 wait on it | user | the owner decides; recorded in DECISIONS.md |
| 11 | Fix what the new tests turned up in the plan reader and verifier. First: `rm -fr`, `git -C . push`, `dd` and writes to a raw disk are not refused today | builder | `node --test test/verify.test.js test/plan.test.js` exits 0 on the fix branch |
| 8 | Project map item 1: the edit log, live and rebuilt from transcripts | builder | `node lib/eval.js --suite map-log` exits 0 |
| 9 | Project map item 5: every edit lands in the right project | builder | `node lib/eval.js --suite map-place` exits 0 |
| 10 | Project map item 3: folders become boxes | builder | `node lib/eval.js --suite map-boxes` exits 0 |
| 5 | Sign Claude back in, so Pulse's own AI stops being paused: run `claude` in a terminal, then `/login` | user | checked by eye: the dashboard no longer says AI paused |
| 6 | Signed proof-of-progress receipts: the next piece after the Project map. Noted only, not planned or started | user | nothing to check until it has a plan |

## Done

| # | Task | Owner | VERIFY | Completed |
|---|------|-------|--------|-----------|
