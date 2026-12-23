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
