# Decisions — Pulse

Append-only. Each decision carries a reason, the alternative it beat, and a Status:
`settled` (argued and stands) · `taken` (decided by one person, contestable) · `contested`
(a challenge is open) · `open` (nobody has decided). Never edit an entry; supersede it with a
new one. Contest by appending `### Challenge — D<n> — <who>` and flipping the status.

## D1 — Tests use Node's built-in runner and CI runs on macOS · taken · claude (lead) · 2026-12-23

Tests live in `test/` and run with plain `node --test`. GitHub Actions runs them on a macOS
runner. No `package.json` and no test library.

*Reason:* Pulse has no dependencies, and a test library would be the first. A Linux runner starts
faster, but the hooks and scripts call macOS-only commands (`stat -f`, `date -j`, `osascript`), so
a Linux run would fail on those or skip the parts most likely to break. macOS runners are free
for public repositories.

*Revisit if:* the repository goes private, or Pulse gains Linux support.

## D2 — The edit log's 3 ms limit is enforced on this Mac, not on GitHub · taken · user · 2026-12-23

`lib/eval.js --suite map-log` fails when the edit log adds more than 3 ms to an edit, everywhere
except on a machine GitHub hosts (`GITHUB_ACTIONS` is `true` and `RUNNER_ENVIRONMENT` is
`github-hosted`). There it prints the two medians and the added time, marked as not enforced.
Every other check in the suite still fails the run there.

*Rejected:* enforcing 3 ms on GitHub too. The whole hook takes about 11 ms here and about 30 there.
The log adds 0.5 to 0.8 ms here; on GitHub at least one job failed for every version pushed, at 3.5 to
6.6 ms, so the check would keep a sound change out of `dev`.

*Cost:* GitHub no longer catches a slowdown. Run `node lib/eval.js --suite map-log --partial` on this
Mac before each merge.

*Revisit if:* the hook gets much faster on GitHub, or the tests move to a machine of our own, where
the limit is enforced already.
