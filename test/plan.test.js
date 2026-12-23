'use strict';
// lib/plan.js: which project a folder belongs to, and what its PLAN.md / TASKS.md add up to.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// projectFor ignores temp folders, so fixtures live here (gitignored) and go when the run ends.
const TMP = fs.mkdtempSync(path.join(__dirname, 'tmp-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
process.env.HOME = path.join(TMP, 'home');   // before plan.js loads: it reads the home folder once

const { gitRoot, parsePlan, parseTasks, planFor, projectFor } = require('../lib/plan.js');

function write(file, text) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); }
function repo(name) {
  const root = path.join(TMP, name);
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  write(path.join(root, 'PLAN.md'), '- [ ] one\n');
  const got = projectFor(root);
  assert.strictEqual(got && got.root, root, 'run the tests from a checkout outside temp folders, ~/.claude and .claude/worktrees');
  return root;
}
const phases = p => p.phases.map(({ name, done, half, total, pct }) => ({ name, done, half, total, pct }));

// ---------------------------------------------------------------- parsePlan
test('plan: ticked ÷ total, per phase and overall', () => {
  const p = parsePlan('# App\n\n## Setup\n- [x] a\n- [X] b\n\n## Build\n- [x] c\n- [ ] d\n- [ ] e\n');
  assert.deepStrictEqual(phases(p), [
    { name: 'Setup', done: 2, half: 0, total: 2, pct: 100 },
    { name: 'Build', done: 1, half: 0, total: 3, pct: 33 },
  ]);
  assert.deepStrictEqual([p.done, p.total, p.pct, p.countable, p.why], [3, 5, 60, true, '']);
  assert.deepStrictEqual(p.open, [{ phase: 'Build', text: 'd' }, { phase: 'Build', text: 'e' }]);
});

test('plan: [~] and [/] count half, [-] is not counted', () => {
  const p = parsePlan('## Build\n- [x] a\n- [~] b\n- [/] c\n- [ ] d\n- [-] e\n');
  assert.deepStrictEqual([p.done, p.half, p.total, p.skipped, p.pct], [1, 2, 4, 1, 50]);
});

test('plan: placeholders are not counted', () => {
  const p = parsePlan('## Build\n- [x] a\n- [ ] b\n- [ ] c\n- [ ] TBD\n- [ ] **TBD** — later\n- [ ] _first step_\n- [ ] <outcome>\n');
  assert.deepStrictEqual([p.total, p.placeholders, p.pct], [3, 4, 33]);
});

test('plan: only the outermost checkboxes count when nested', () => {
  const p = parsePlan('## Build\n- [x] a\n  - [ ] a1\n\t- [ ] a2\n- [x] b\n- [ ] c\n');
  assert.deepStrictEqual([p.done, p.total, p.pct], [2, 3, 67]);
});

test('plan: "Done looks like" is counted, "Done", "Non-goals", dated entries and review rounds are not', () => {
  const p = parsePlan('## Done looks like\n- [x] a\n- [ ] b\n- [ ] c\n- [ ] d\n\n## Done\n- [x] old\n\n## Non-goals\n- [ ] never\n\n## 2026-02-28 — me\n- [x] log\n\n### tester · round 2\n- [ ] argued\n');
  assert.deepStrictEqual(phases(p), [{ name: 'Done looks like', done: 1, half: 0, total: 4, pct: 25 }]);
  assert.strictEqual(p.pct, 25);
});

test('plan: checkboxes in code fences are ignored', () => {
  const p = parsePlan('## Build\n- [x] a\n```markdown\n- [ ] example\n## Not a phase\n```\n- [ ] b\n~~~\n- [ ] example\n~~~\n- [x] c\n');
  assert.deepStrictEqual(phases(p), [{ name: 'Build', done: 2, half: 0, total: 3, pct: 67 }]);
});

test('plan: a heading with no checkboxes is not a phase', () => {
  const p = parsePlan('## Approach\nSome prose.\n\n## Build\n- [x] a\n- [x] b\n- [ ] c\n');
  assert.deepStrictEqual(p.phases.map(x => x.name), ['Build']);
});

test('plan: a long document with a few checkboxes is refused, unless it is marked', () => {
  const doc = '## Build\n- [x] a\n- [ ] b\n- [ ] c\n' + 'A line of prose.\n'.repeat(36);
  const p = parsePlan(doc);
  assert.deepStrictEqual([p.countable, p.why], [false, '3 checkboxes in 40 lines — they read as prose, not a plan']);
  for (const mark of ['<!-- pulse -->', 'pulse: track']) assert.strictEqual(parsePlan(doc + mark + '\n').countable, true, mark);
  assert.strictEqual(parsePlan(doc.split('\n').slice(0, 37).join('\n')).countable, true);   // 3 in 37 is just over 8%
});

test('plan: empty, or too few checkboxes, is refused', () => {
  const none = parsePlan(''), two = parsePlan('## Build\n- [x] a\n- [ ] b\n');
  assert.deepStrictEqual([none.countable, none.why, none.pct, none.phases], [false, 'no checkboxes to count', null, []]);
  assert.deepStrictEqual([two.countable, two.why], [false, 'only 2 checkboxes']);
});

test('plan: repeated headings and items each count', () => {
  const p = parsePlan('## Build\n- [x] same\n- [ ] same\n\n## Build\n- [x] same\n');
  assert.deepStrictEqual(phases(p), [{ name: 'Build', done: 1, half: 0, total: 2, pct: 50 }, { name: 'Build', done: 1, half: 0, total: 1, pct: 100 }]);
  assert.deepStrictEqual([p.done, p.total, p.pct], [2, 3, 67]);
});

test('plan: 20,000 items are all counted, and 12 open ones listed', () => {
  const p = parsePlan('## Build\n' + '- [x] a\n- [ ] b\n'.repeat(10000));
  assert.deepStrictEqual([p.done, p.total, p.pct, p.open.length], [10000, 20000, 50, 12]);
});

test('plan: quotes, unicode and links in names', () => {
  const p = parsePlan('## Été “v2” 🚀\n- [ ] **Say** "it\'s" 日本語 — see [docs](http://x/y)\n- [x] b\n- [x] c\n');
  assert.deepStrictEqual([p.phases[0].name, p.open[0].text], ['Été “v2” 🚀', 'Say "it\'s" 日本語 — see docs']);
});

// ---------------------------------------------------------------- parseTasks
const HEAD = '| # | Task | Owner | VERIFY |\n|---|------|-------|--------|\n';

test('tasks: rows in Done ÷ all rows', () => {
  const t = parseTasks(`# Tasks\n\n## In progress\n${HEAD}| 1 | **Cap** the retry | claude | \`npm test\` exits 0 |\n\n## Queued\n${HEAD}| 2 | Docs | user | reviewed by eye |\n| ... | ... | ... | ... |\n\n`
    + '## Done\n| # | Task | Owner | VERIFY | Completed |\n|---|---|---|---|---|\n| 3 | Login | claude | `true` | 2026-09-03 |\n');
  assert.deepStrictEqual([t.done, t.open, t.total, t.pct, t.countable, t.why], [1, 2, 3, 33, true, '']);
  assert.deepStrictEqual(t.sections, { 'In progress': 1, Queued: 1, Done: 1 });
  assert.deepStrictEqual(t.items[0], { ref: '1', title: 'Cap the retry', owner: 'claude', verify: '`npm test` exits 0', section: 'In progress', state: 'progress' });
});

test('tasks: a header row can reorder the columns', () => {
  const t = parseTasks('## Queued\n| # | Owner | VERIFY | Task |\n|---|---|---|---|\n| 1 | user | `true` | Ship it |\n');
  assert.deepStrictEqual([t.items[0].title, t.items[0].owner, t.items[0].verify], ['Ship it', 'user', '`true`']);
});

test('tasks: short rows and unknown headings are reported, not dropped', () => {
  const t = parseTasks(`## Done\n${HEAD}| 1 | a | claude | \`true\` |\n| 2 | b | claude |\n\n## Someday\n${HEAD}| 3 | c | user | \`true\` |\n| 4 | d | user | \`true\` |\n`);
  assert.deepStrictEqual([t.done, t.open, t.unreadable, t.unrecognised], [1, 2, 1, 2]);
  assert.deepStrictEqual([t.countable, t.why], [false, '1 unreadable row']);
});

test('tasks: rows in code fences are ignored', () => {
  const t = parseTasks('```\n## Done\n| 1 | a | claude | `true` |\n```\n');
  assert.deepStrictEqual([t.total, t.pct, t.why], [0, null, 'no task rows']);
});

test('tasks: a Blocked row is open work under a known heading', () => {
  const t = parseTasks(`## Blocked\n${HEAD}| 1 | a | user | \`true\` |\n`);
  assert.deepStrictEqual([t.open, t.unrecognised, t.items[0].state], [1, 0, 'blocked']);
});

// ---------------------------------------------------------------- planFor
test('PLAN.md drives the number, TASKS.md when the plan is too thin, neither when both are', () => {
  const rows = k => '## Done\n' + '| 1 | a | user | `true` |\n'.repeat(k), boxes = k => '- [ ] a\n'.repeat(k);
  const source = (name, plan, tasks) => {
    const root = repo(name);
    write(path.join(root, 'PLAN.md'), plan); write(path.join(root, 'TASKS.md'), tasks);
    const p = planFor(root);
    return [p.source, p.pct, p.why];
  };
  assert.deepStrictEqual(source('both', boxes(3), rows(3)), ['plan', 0, '']);
  assert.deepStrictEqual(source('thin-plan', boxes(2), rows(3)), ['tasks', 100, '']);
  assert.deepStrictEqual(source('both-thin', boxes(2), rows(2)), [null, null, 'only 2 checkboxes']);
});

test('tasks: fewer than three rows are not a number', () => {
  const rows = k => parseTasks('## Done\n' + '| 1 | a | user | `true` |\n'.repeat(k));
  assert.deepStrictEqual([rows(2).countable, rows(2).why, rows(3).countable], [false, 'only 2 task rows', true]);
});

// ---------------------------------------------------------------- projectFor
test('project: a folder inside a repo belongs to the repo', () => {
  const root = repo('main-a');
  fs.mkdirSync(path.join(root, 'src', 'deep'), { recursive: true });
  assert.deepStrictEqual(projectFor(path.join(root, 'src', 'deep')), { root, name: 'main-a', git: true });
});

test('project: a sibling git worktree folds into its main repo', () => {
  const root = repo('main-b'), wt = path.join(TMP, 'main-b-wt-x');
  write(path.join(wt, '.git'), `gitdir: ${root}/.git/worktrees/main-b-wt-x\n`);
  write(path.join(wt, 'PLAN.md'), '- [ ] the worktree has its own copy\n');
  assert.deepStrictEqual(projectFor(wt), { root, name: 'main-b', git: true });
});

for (const at of ['.claude/worktrees', '.claude-worktrees']) test(`project: a ${at} checkout folds into its main repo, even once it is gone`, () => {
  const name = 'main' + at.replace('/', '-'), root = repo(name), wt = path.join(root, at, 'x');
  write(path.join(wt, '.git'), 'gitdir: unknown\n');   // the path alone decides
  write(path.join(wt, 'PLAN.md'), '- [ ] the worktree has its own copy\n');
  for (const dir of [wt, path.join(root, at, 'gone')]) assert.deepStrictEqual(projectFor(dir), { root, name, git: true });
});

test('git root: what a .git file says, for repos, worktrees and submodules', () => {
  const plain = repo('root-plain'), at = path.join(TMP, 'root-file');
  assert.strictEqual(gitRoot(plain), plain);
  assert.strictEqual(gitRoot(TMP), null);
  for (const [link, want] of [
    // these answers are the live product's, and stay as they were
    ['/r/shop/.git/worktrees/x', '/r/shop'], ['/r/my shop/.git/worktrees/x', '/r/my shop'], ['../shop/.git/worktrees/x', '../shop'],
    ['../../.git/modules/libs/sub', '../..'], ['/r/outer/.git/modules/sub', '/r/outer'], ['/r/outer/.git/modules/sub/worktrees/x', '/r/outer'],
    ['/r/outer/.git/worktrees/x/modules/sub', '/r/outer'], ['/r/shop/.git', '/r/shop'], ['/r/.github/shop/.git/worktrees/x', '/r/.github/shop'],
    ['/r/bare.git/worktrees/x', at], ['/r/store/apart', at], ['', at],
    // .git must be the folder's whole name
    ['/r/holder/.gitstore', at], ['/r/.gitstore/apart/worktrees/x', at], ['/r/.github/outer/.git/modules/sub', '/r/.github/outer'],
    ['/r/.github/outer/.git/modules/sub/worktrees/x', '/r/.github/outer'], ['../../.github/x/.git/modules/sub', '../../.github/x'],
    // and a folder's name can hold a newline
    ['/r/new\nline/.git/worktrees/x', '/r/new\nline'], ['/r/last\n/.git/modules/sub', '/r/last\n'],
  ]) for (const end of ['\n', '', '\r\n', '  \n']) {
    write(path.join(at, '.git'), `gitdir: ${link}${end}`);
    assert.strictEqual(gitRoot(at), want, JSON.stringify(link + end));
  }
  for (const text of ['', '\n', 'gitdir:', 'gitdir:\r\n', 'junk']) { write(path.join(at, '.git'), text); assert.strictEqual(gitRoot(at), at, JSON.stringify(text)); }
  // only the first 2,000 bytes count
  const link = 'gitdir: /r/shop/.git';
  for (const [text, want] of [[link.padStart(2000), '/r/shop'], [link.padStart(2001), at], [link.padStart(300000), at], [link.padEnd(300000), '/r/shop']]) {
    write(path.join(at, '.git'), text);
    assert.strictEqual(gitRoot(at), want, `${text.length} bytes`);
  }
});

test('project: spaces, quotes and unicode in the path', () => {
  const root = repo('it\'s "my" été 🚀');
  assert.deepStrictEqual(projectFor(root), { root, name: 'it\'s "my" été 🚀', git: true });
});

test('project: temp folders, home, ~/.claude and non-paths are never a project', () => {
  const home = process.env.HOME;
  fs.mkdirSync(path.join(home, '.claude', 'pulse'), { recursive: true });
  for (const dir of [os.tmpdir(), '/tmp/x', '/', home, path.join(home, '.claude', 'pulse'), '', null, undefined, 42, {}]) assert.strictEqual(projectFor(dir), null, String(dir));
});
