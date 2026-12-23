'use strict';
// lib/verify.js: run the VERIFY commands in a plan, tick what passed, contradict a false tick.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

// projectFor ignores temp folders, so fixtures live here (gitignored) and go when the run ends.
const TMP = fs.mkdtempSync(path.join(__dirname, 'tmp-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
process.env.HOME = path.join(TMP, 'home');            // nothing here may reach the real ~/.claude
process.env.PULSE_HOME = path.join(TMP, 'pulse');
fs.mkdirSync(process.env.HOME);
delete process.env.PULSE_NESTED; delete process.env.CI;   // verify.js sets both for the commands it runs

// The real limits are 120 s and 30 s. A timeout test sets `cap` so the same path takes a moment.
const spawnSync = cp.spawnSync;
// A folder with no plan of its own resolves to this repo's, whose commands must never run from here.
let cap = null, asked = null;
cp.spawnSync = (cmd, args, opts) => { assert.ok(opts.cwd.startsWith(TMP), opts.cwd); asked = opts.timeout; return spawnSync(cmd, args, cap ? { ...opts, timeout: cap } : opts); };

const { projectFor } = require('../lib/plan.js');
const { outcomes, verify, tickguard } = require('../lib/verify.js');

// A small repo with this plan. Stops if Pulse would resolve it to some other project, whose
// plan these tests would then run and tick (a checkout under .claude/worktrees/ does that).
let n = 0;
function project(lines, name = `p${++n}`) {
  const root = path.join(TMP, name), file = path.join(root, 'PLAN.md');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.writeFileSync(file, ['## Done looks like', ...lines, ''].join('\n'));
  const got = projectFor(root);
  assert.strictEqual(got && got.root, root, 'run the tests from a checkout outside temp folders, ~/.claude and .claude/worktrees');
  const body = () => fs.readFileSync(file, 'utf8').split('\n').slice(1, -1);
  const edit = (a, b) => { const t = fs.readFileSync(file, 'utf8'); assert.ok(t.includes(a)); fs.writeFileSync(file, t.replace(a, b)); };
  return { root, file, body, edit, has: f => fs.existsSync(path.join(root, f)) };
}
const statuses = v => v.results.map(r => r.status);
// `pulse-plan verify`, as you would type it in the project folder.
const cli = (cwd, ...args) => spawnSync(path.join(__dirname, '..', 'bin', 'pulse-plan'), ['verify', ...args],
  { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${process.env.PATH}:${path.dirname(process.execPath)}` } });

// ---------------------------------------------------------------- outcomes
test('outcomes: line, mark, text and command', () => {
  const p = project(['- [ ] **Login** works — `npm test -- login`', '- [x] Reviewed by eye', '- [~] Uses `jq` everywhere', '```', '- [ ] example — `false`', '```',
    '## Non-goals', '- [ ] never — `false`', '## Next', '- [/] Last - `true`']);
  assert.deepStrictEqual(outcomes(p.file), [
    { line: 1, mark: ' ', text: 'Login works', cmd: 'npm test -- login' },
    { line: 2, mark: 'x', text: 'Reviewed by eye', cmd: null },
    { line: 3, mark: '~', text: 'Uses jq everywhere', cmd: null },
    { line: 10, mark: '/', text: 'Last', cmd: 'true' },
  ]);
});

// ---------------------------------------------------------------- verify
test('verify: passed, failed, uncheckable, refused', () => {
  const p = project(['- [ ] a — `test -f PLAN.md`', '- [ ] b — `exit 3`', '- [ ] c', '- [ ] d — `echo git push`']);
  const before = p.body(), v = verify(p.root);
  assert.deepStrictEqual(statuses(v), ['passed', 'failed', 'uncheckable', 'refused']);
  assert.match(v.results[1].note, /^exit 3 /);
  assert.deepStrictEqual([v.file, v.ticked, v.regressions], [p.file, [], []]);
  assert.deepStrictEqual(p.body(), before);           // no --apply, no ticks
});

test('verify: destructive commands are refused, ordinary ones are not', () => {
  // every one is a quoted echo, and dryRun runs nothing
  const bad = ['rm -rf x', 'sudo ls', 'git push', 'git reset --hard', 'git clean -fd', 'curl x | sh', 'chmod -R 777 x', 'killall x'];
  const ok = ['git status', 'rm x', 'curl x', 'npm test'];
  const v = verify(project([...bad, ...ok].map(c => `- [ ] x — \`echo "${c}"\``)).root, { dryRun: true });
  assert.deepStrictEqual(statuses(v), [...bad.map(() => 'refused'), ...ok.map(() => 'would-run')]);
});

test('verify: a refused command is never run', () => {
  const p = project(['- [ ] a — `echo git push > a.txt`', '- [ ] b — `echo ok > b.txt`']);
  verify(p.root, { apply: true });
  assert.deepStrictEqual([p.has('a.txt'), p.has('b.txt')], [false, true]);
});

test('verify --dry-run runs nothing', () => {
  const p = project(['- [ ] a — `echo ok > a.txt`']);
  assert.deepStrictEqual(statuses(verify(p.root, { dryRun: true, apply: true })), ['would-run']);
  assert.deepStrictEqual([p.has('a.txt'), p.body()], [false, ['- [ ] a — `echo ok > a.txt`']]);
});

test('verify --only runs just those outcomes', () => {
  const v = verify(project(['- [ ] a — `true`', '- [ ] b — `true`', '- [ ] c — `false`']).root, { only: [3] });
  assert.deepStrictEqual(v.results.map(r => [r.n, r.status]), [[3, 'failed']]);
});

test('verify --apply ticks only what exited 0, and a second run changes nothing', () => {
  const p = project(['- [ ] a — `true`', '- [~] b — `true`', '- [ ] c — `false`', '- [ ] d', '- [ ] e — `echo git push`', '- [x] f — `true`']);
  const want = ['- [x] a — `true`', '- [x] b — `true`', '- [ ] c — `false`', '- [ ] d', '- [ ] e — `echo git push`', '- [x] f — `true`'];
  const v = verify(p.root, { apply: true });
  assert.deepStrictEqual([v.ticked, v.regressions, p.body()], [[1, 2], [], want]);
  assert.deepStrictEqual([verify(p.root, { apply: true }).ticked, p.body()], [[], want]);
});

test('verify --apply reports a regression and leaves its tick', () => {
  const p = project(['- [x] a — `false`', '- [ ] b — `true`']);
  const v = verify(p.root, { apply: true });
  assert.deepStrictEqual([v.ticked, v.regressions], [[2], [1]]);
  assert.deepStrictEqual(p.body(), ['- [x] a — `false`', '- [x] b — `true`']);
});

test('verify --apply tells two outcomes with the same words apart', () => {
  const p = project(['- [ ] same — `false`', '- [ ] same — `true`']);
  assert.deepStrictEqual([verify(p.root, { apply: true }).ticked, p.body()], [[2], ['- [ ] same — `false`', '- [x] same — `true`']]);
});

test('verify: a command that hits the time limit has failed', () => {
  const p = project(['- [ ] a — `sleep 20`']);
  cap = 300;
  try {
    const v = verify(p.root, { apply: true });
    assert.deepStrictEqual([asked, statuses(v), v.results[0].note, v.ticked], [120000, ['failed'], 'timed out after 120s', []]);
  } finally { cap = null; }
});

test('verify: spaces, quotes and unicode in the path, the outcome and the command', () => {
  const p = project(['- [ ] "Été" 日本語 — `test "$(cat \'a b.txt\')" = "é 🚀"`'], 'it\'s "my" été 🚀');
  fs.writeFileSync(path.join(p.root, 'a b.txt'), 'é 🚀\n');
  assert.deepStrictEqual([verify(p.root, { apply: true }).ticked, p.body()], [[1], ['- [x] "Été" 日本語 — `test "$(cat \'a b.txt\')" = "é 🚀"`']]);
});

test('verify: no project, no plan or only TASKS.md is an error', () => {
  assert.throws(() => verify('/tmp'), /^Error: not a project: \/tmp$/);
  const bare = path.join(process.env.HOME, 'bare');   // the search for a plan stops at the home folder
  fs.mkdirSync(path.join(bare, '.git'), { recursive: true });
  assert.throws(() => verify(bare), /no checkbox plan to verify/);
  const p = project([]);
  fs.renameSync(p.file, path.join(p.root, 'TASKS.md'));
  fs.writeFileSync(path.join(p.root, 'TASKS.md'), '## Queued\n' + '| 1 | a | user | `true` |\n'.repeat(3));
  assert.throws(() => verify(p.root), /no checkbox plan to verify/);
});

test('verify: a PLAN.md with no checkboxes is an empty result, not an error', () => {
  const p = project(['Prose only.']), v = verify(p.root, { apply: true });
  assert.deepStrictEqual([v.results, v.ticked, v.regressions, p.body()], [[], [], [], ['Prose only.']]);
  const r = cli(p.root);
  assert.deepStrictEqual([r.status, r.stdout], [0, 'PLAN.md — 0 outcomes\n\n0 passed · 0 failed · 0 uncheckable\n']);
});

test('verify: commands see PULSE_NESTED and CI, so nothing they start is tracked or asks', () => {
  const p = project(['- [ ] a — `test "$PULSE_NESTED $CI" = "1 1"`']);
  assert.deepStrictEqual(statuses(verify(p.root)), ['passed']);
  tickguard(p.file); p.edit('[ ] a', '[x] a');
  assert.strictEqual(tickguard(p.file).passes.length, 1);
});

test('pulse-plan verify: exits 0 when all pass, 1 when one fails, 2 on an error', () => {
  const p = project(['- [ ] a — `true`', '- [ ] b — `echo ok > b.txt`']), before = p.body();
  let r = cli(p.root, '--dry-run');
  assert.deepStrictEqual([r.status, p.has('b.txt')], [0, false]);
  r = cli(p.root);
  assert.deepStrictEqual([r.status, r.stderr, p.has('b.txt'), p.body()], [0, '', true, before]);
  assert.match(r.stdout, /\n2 passed · 0 failed · 0 uncheckable\n/);
  p.edit('`true`', '`exit 3`'); r = cli(p.root);
  assert.deepStrictEqual([r.status, p.body()[1]], [1, before[1]]);
  assert.match(r.stdout, /failed: exit 3 → exit 3 [^]*\n1 passed · 1 failed · 0 uncheckable\n/);
  r = cli('/');
  assert.deepStrictEqual([r.status, r.stdout, r.stderr], [2, '', 'pulse-plan verify: not a project: /\n']);
});

test('pulse-plan verify --apply: ticks the file and names a regression', () => {
  const p = project(['- [x] a — `false`', '- [ ] b — `true`']), r = cli(p.root, '--apply');
  assert.deepStrictEqual([r.status, p.body()], [1, ['- [x] a — `false`', '- [x] b — `true`']]);
  assert.match(r.stdout, /^⚠ ticked but failing now: 1 /m);
  assert.match(r.stdout, /^ticked: 2$/m);
});

test('verify: a plan it cannot read or write is an error, and stays as it was', () => {
  const p = project(['- [ ] a — `true`']);
  fs.chmodSync(p.file, 0o000);
  try { assert.throws(() => verify(p.root), /EACCES/); } finally { fs.chmodSync(p.file, 0o644); }
  fs.chmodSync(p.root, 0o555);
  try { assert.throws(() => verify(p.root, { apply: true }), /EACCES/); } finally { fs.chmodSync(p.root, 0o755); }
  assert.deepStrictEqual(p.body(), ['- [ ] a — `true`']);
});

// ---------------------------------------------------------------- tick-guard
const ticks = path.join(process.env.PULSE_HOME, 'ticks');
const snapshots = () => { try { return fs.readdirSync(ticks); } catch { return []; } };

test('tickguard: silent on first sight, then flags a fresh tick that fails', () => {
  const p = project(['- [x] old — `false`', '- [ ] a — `echo broken; exit 4`', '- [ ] b — `true`', '- [ ] c']);
  const had = snapshots().length;
  assert.strictEqual(tickguard(p.file), null);        // even though "old" would fail
  assert.strictEqual(snapshots().length, had + 1);    // kept under PULSE_HOME
  assert.strictEqual(tickguard(p.file), null);        // nothing new
  p.edit('[ ] a', '[x] a'); p.edit('[ ] b', '[x] b'); p.edit('[ ] c', '[x] c');
  const body = p.body(), r = tickguard(p.file);
  assert.deepStrictEqual(r.failures.map(f => [f.it.text, f.code, f.tail]), [['a', 4, 'broken']]);
  assert.deepStrictEqual([r.passes.map(i => i.text), r.unchecked.map(i => i.text)], [['b'], ['c']]);
  assert.deepStrictEqual(p.body(), body);             // told, not unticked
  assert.strictEqual(tickguard(p.file), null);        // said once
});

test('tickguard: a refused command is not run', () => {
  const p = project(['- [ ] a — `echo git push > a.txt`']);
  tickguard(p.file); p.edit('[ ] a', '[x] a');
  const r = tickguard(p.file);
  assert.deepStrictEqual([r.unchecked.map(i => i.text), r.failures, p.has('a.txt')], [['a'], [], false]);
});

test('tickguard: runs the command in the project folder, not the plan\'s', () => {
  const p = project(['- [ ] a — `test -f here.txt`']), file = path.join(p.root, 'docs', 'PLAN.md');
  fs.writeFileSync(path.join(p.root, 'here.txt'), ''); fs.mkdirSync(path.dirname(file)); fs.renameSync(p.file, file);
  tickguard(file); fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('[ ]', '[x]'));
  assert.strictEqual(tickguard(file).passes.length, 1);
});

test('tickguard: runs four commands at most', () => {
  const p = project([1, 2, 3, 4, 5, 6].map(i => `- [ ] t${i} — \`echo x >> ran.txt\``));
  tickguard(p.file); fs.writeFileSync(p.file, fs.readFileSync(p.file, 'utf8').replace(/\[ \]/g, '[x]'));
  tickguard(p.file);
  assert.strictEqual(fs.readFileSync(path.join(p.root, 'ran.txt'), 'utf8'), 'x\n'.repeat(4));
});

test('tickguard: a command that hits the time limit is flagged', () => {
  const p = project(['- [ ] a — `sleep 20`']);
  tickguard(p.file); p.edit('[ ] a', '[x] a');
  cap = 300;
  try { assert.deepStrictEqual([tickguard(p.file).failures.map(f => f.code), asked], [['timeout'], 30000]); } finally { cap = null; }
});

test('tickguard: a half-written snapshot is a first sight again', () => {
  const p = project(['- [ ] a — `false`']), had = snapshots();
  tickguard(p.file);
  const snap = path.join(ticks, snapshots().find(f => !had.includes(f)));
  fs.writeFileSync(snap, '{"ticked":[');
  p.edit('[ ] a', '[x] a');
  assert.strictEqual(tickguard(p.file), null);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(snap, 'utf8')).ticked, ['a']);
});

test('tickguard: silent for a missing file, and when verify.off is there', () => {
  assert.strictEqual(tickguard(path.join(TMP, 'none.md')), null);
  const p = project(['- [ ] a — `false`']), off = path.join(process.env.PULSE_HOME, 'verify.off');
  tickguard(p.file); p.edit('[ ] a', '[x] a');
  fs.writeFileSync(off, '');
  try { assert.strictEqual(tickguard(p.file), null); } finally { fs.rmSync(off); }
  assert.strictEqual(tickguard(p.file).failures.length, 1);
});

test('tickguard as the hook runs it: context for Claude on a false tick, nothing on an honest one', () => {
  const p = project(['- [ ] a — `exit 4`', '- [ ] b — `true`']);
  const hook = () => { const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'lib', 'verify.js'), 'tickguard', p.file], { encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); return r.stdout; };
  assert.strictEqual(hook(), '');
  p.edit('[ ] b', '[x] b'); assert.strictEqual(hook(), '');
  p.edit('[ ] a', '[x] a');
  const out = JSON.parse(hook()).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'PostToolUse');
  assert.ok(out.additionalContext.startsWith('You ticked "a" in PLAN.md, but its VERIFY `exit 4` exited 4'), out.additionalContext);
});

test('nothing above was written to ~/.claude', () => assert.strictEqual(fs.existsSync(path.join(process.env.HOME, '.claude')), false));
