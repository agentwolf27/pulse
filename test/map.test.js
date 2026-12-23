'use strict';
// lib/map.js: which project an edited file belongs to. Bash works out the same key, so bash is the referee.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-map-')));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const { mapKey, transcriptsRoot } = require('../lib/map.js');

const write = (p, text = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const repo = (...at) => { const d = path.join(TMP, ...at); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
function bashKey(dir) {
  const r = spawnSync('/bin/bash', ['-c', 'cd "$1" && printf %s "$(pwd -P)" | /sbin/md5 -q', '_', dir], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
}
// Git with nothing of this machine's in it: no config, and no GIT_DIR from a hook this may run in.
function git(cwd, ...args) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), HOME: TMP, XDG_CONFIG_HOME: TMP, GIT_CONFIG_NOSYSTEM: '1' };
  const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
}
// A main checkout and a linked worktree beside it, made by git itself.
function linked(name) {
  const root = path.join(TMP, name, 'shop'), wt = path.join(TMP, name, 'shop-wt-side');
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '--template=');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(root, 'worktree', 'add', '-q', '-b', 'side', wt);
  return { root, wt };
}

test('the key is the one bash gives, whatever is in the path', () => {
  for (const name of ['plain', 'two words', ' spaces around ', `it's "quoted"`, 'back\\slash', 'ünï-日本-🛒', 'e\u0301', 'new\nline', 'newline last\n', '$HOME `id` *', '-n', '%s%d']) {
    const root = repo('names', name), file = write(path.join(root, 'src', 'a.py'));
    for (const p of [root, path.join(root, 'src'), file]) assert.deepStrictEqual(mapKey(p), { key: bashKey(root), root, wt: '' }, JSON.stringify(p));
  }
});

test('a path typed in another letter case gets what bash gives for it', t => {
  const root = repo('Cased'), other = path.join(TMP, 'cASED');
  if (!fs.existsSync(other)) return t.skip('this disk tells letter case apart');
  assert.strictEqual(mapKey(other).key, bashKey(other));
  assert.strictEqual(mapKey(root).key, bashKey(root));
});

test('a link to the repo, or into it, gives the same key', () => {
  const root = repo('real'), want = mapKey(root);
  write(path.join(root, 'src', 'a.py'));
  fs.symlinkSync(root, path.join(TMP, 'link'));
  fs.symlinkSync(path.join(root, 'src'), path.join(TMP, 'src-link'));
  assert.strictEqual(bashKey(path.join(TMP, 'link')), want.key);
  for (const p of ['link', 'link/src/a.py', 'link/src/gone.py', 'src-link', 'src-link/a.py']) assert.deepStrictEqual(mapKey(path.join(TMP, p)), want, p);
});

test('a file that is a link belongs to the repo it sits in', () => {
  const here = repo('here'), there = repo('there');
  fs.symlinkSync(write(path.join(there, 'a.py')), path.join(here, 'a.py'));
  fs.symlinkSync(path.join(there, 'gone.py'), path.join(here, 'broken.py'));
  assert.strictEqual(mapKey(path.join(here, 'a.py')).root, here);
  assert.strictEqual(mapKey(path.join(here, 'broken.py')).root, here);
});

test('a linked worktree gives the main checkout\'s key, and its own name', () => {
  for (const name of ['wt', `wt o'dd "ü\\`]) {
    const { root, wt } = linked(name), key = bashKey(root);
    write(path.join(wt, 'src', 'a.py'));
    assert.deepStrictEqual(mapKey(root), { key, root, wt: '' });
    for (const p of [wt, path.join(wt, 'src', 'a.py'), path.join(wt, 'gone', 'b.py')]) assert.deepStrictEqual(mapKey(p), { key, root, wt: 'shop-wt-side' }, p);
  }
});

test('a worktree inside the repo folds too, and still counts for the repo once removed', () => {
  const { root } = linked('inside'), wt = path.join(root, '.claude', 'worktrees', 'fix');
  git(root, 'worktree', 'add', '-q', '-b', 'fix', wt);
  assert.deepStrictEqual(mapKey(wt), { ...mapKey(root), wt: 'fix' });
  git(root, 'worktree', 'remove', wt);
  assert.deepStrictEqual(mapKey(path.join(wt, 'a.py')), mapKey(root));
});

test('a worktree reached through a link to its repo gives the physical path', () => {
  const root = repo('phys'), wt = path.join(TMP, 'phys-wt');
  fs.symlinkSync(root, path.join(TMP, 'phys-link'));
  write(path.join(wt, '.git'), `gitdir: ${TMP}/phys-link/.git/worktrees/w\n`);
  assert.deepStrictEqual(mapKey(wt), { key: bashKey(root), root, wt: 'w' });
});

test('two repos with the same folder name have different keys', () => {
  const a = mapKey(repo('one', 'app')), b = mapKey(repo('two', 'app'));
  assert.match(a.key, /^[0-9a-f]{32}$/);
  assert.notStrictEqual(a.key, b.key);
});

test('a repo inside another is its own; a submodule counts for the repo it is part of', () => {
  const outer = repo('outer'), inner = repo('outer', 'vendor', 'inner'), sub = path.join(outer, 'libs', 'sub');
  assert.strictEqual(mapKey(path.join(inner, 'a.py')).root, inner);
  assert.strictEqual(mapKey(path.join(outer, 'vendor', 'a.py')).root, outer);
  write(path.join(sub, '.git'), 'gitdir: ../../.git/modules/libs/sub\n');
  assert.deepStrictEqual(mapKey(path.join(sub, 'a.py')), mapKey(outer));
});

test('a file or folder that is gone counts for the repo it was in', () => {
  const root = repo('gone'), want = mapKey(root), file = write(path.join(root, 'src', 'deep', 'a.py'));
  fs.rmSync(file);
  assert.deepStrictEqual(mapKey(file), want);
  fs.rmSync(path.join(root, 'src'), { recursive: true });
  assert.deepStrictEqual(mapKey(file), want);
});

test('a .git file that is broken or leads nowhere: the folder stands for itself', () => {
  const cases = { empty: '', junk: '\0\x01 not a git file', nowhere: 'gitdir: /no/such/repo/.git/worktrees/x\n', blank: 'gitdir:\n', apart: `gitdir: ${TMP}/.gitstore/apart\n` };
  for (const [name, text] of Object.entries(cases)) {
    const d = path.join(TMP, 'broken', name);
    write(path.join(d, '.git'), text);
    assert.deepStrictEqual(mapKey(path.join(d, 'a.py')), { key: bashKey(d), root: d, wt: '' }, name);
  }
});

test('no git, or not a path: null', () => {
  const d = path.join(TMP, 'plain-folder');
  write(path.join(d, 'a.py'));
  for (const p of [d, path.join(d, 'a.py'), path.join(d, 'gone', 'b.py'), '/', '/no/such/place', '', null, undefined, 7, {}, [d]]) assert.strictEqual(mapKey(p), null, String(p));
});

test('transcriptsRoot: PULSE_TRANSCRIPTS, or ~/.claude/projects', () => {
  const was = { HOME: process.env.HOME, PULSE_TRANSCRIPTS: process.env.PULSE_TRANSCRIPTS };
  try {
    process.env.HOME = '/some/home';
    delete process.env.PULSE_TRANSCRIPTS;
    assert.strictEqual(transcriptsRoot(), '/some/home/.claude/projects');
    process.env.PULSE_TRANSCRIPTS = '';
    assert.strictEqual(transcriptsRoot(), '/some/home/.claude/projects');
    process.env.PULSE_TRANSCRIPTS = '/elsewhere';
    assert.strictEqual(transcriptsRoot(), '/elsewhere');
  } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
