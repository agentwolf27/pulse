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
    for (const p of [root, path.join(root, 'src'), file]) assert.deepStrictEqual(mapKey(p), { key: bashKey(root), root, wt: '', top: root }, JSON.stringify(p));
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
  for (const name of ['wt', `wt o'dd "ü\\`, 'wt new\nline', 'wt last\n']) {
    const { root, wt } = linked(name), key = bashKey(root);
    write(path.join(wt, 'src', 'a.py'));
    assert.deepStrictEqual(mapKey(root), { key, root, wt: '', top: root });
    for (const p of [wt, path.join(wt, 'src', 'a.py'), path.join(wt, 'gone', 'b.py')]) assert.deepStrictEqual(mapKey(p), { key, root, wt: 'shop-wt-side', top: wt }, p);
  }
});

test('a worktree inside the repo folds too, and still counts for the repo once removed', () => {
  const { root } = linked('inside'), wt = path.join(root, '.claude', 'worktrees', 'fix');
  git(root, 'worktree', 'add', '-q', '-b', 'fix', wt);
  assert.deepStrictEqual(mapKey(wt), { ...mapKey(root), wt: 'fix', top: wt });
  git(root, 'worktree', 'remove', wt);
  assert.deepStrictEqual(mapKey(path.join(wt, 'a.py')), mapKey(root));
});

test('a worktree reached through a link to its repo gives the physical path', () => {
  const root = repo('phys'), wt = path.join(TMP, 'phys-wt');
  fs.symlinkSync(root, path.join(TMP, 'phys-link'));
  write(path.join(wt, '.git'), `gitdir: ${TMP}/phys-link/.git/worktrees/w\n`);
  assert.deepStrictEqual(mapKey(wt), { key: bashKey(root), root, wt: 'w', top: wt });
});

test('a .git file with CRLF, trailing spaces or a relative path still leads to the repo', () => {
  const root = repo('ends', 'shop'), wt = path.join(TMP, 'ends', 'wt');
  for (const at of [root, '../shop']) for (const end of ['', '\n', '\r\n', '  \n', ' \r\n']) {
    write(path.join(wt, '.git'), `gitdir: ${at}/.git/worktrees/w${end}`);
    assert.deepStrictEqual(mapKey(path.join(wt, 'a.py')), { key: bashKey(root), root, wt: 'w', top: wt }, JSON.stringify(at + end));
  }
});

test('a removed worktree beside its repo: known until git prunes it, then null', () => {
  for (const name of ['rm', `rm o'dd "ü\\`, 'rm new\nline']) {
    const { root, wt } = linked(name), file = path.join(wt, 'src', 'a.py'), want = { ...mapKey(root), wt: 'shop-wt-side', top: wt };
    fs.rmSync(wt, { recursive: true });
    for (const p of [wt, file]) assert.deepStrictEqual(mapKey(p), want, p);
    assert.strictEqual(mapKey(wt + '2'), null);                      // a name that only starts the same
    fs.symlinkSync(path.dirname(wt), path.join(TMP, `to ${name}`));
    assert.deepStrictEqual(mapKey(path.join(TMP, `to ${name}`, 'shop-wt-side', 'a.py')), want);
    git(root, 'worktree', 'prune');
    assert.strictEqual(mapKey(file), null);
  }
});

test('a removed worktree beside its repo, both inside another repo', () => {
  const { root, wt } = linked('around'), around = path.join(TMP, 'around'), file = path.join(wt, 'a.py');
  git(around, 'init', '-q', '--template=');
  fs.rmSync(wt, { recursive: true });
  assert.deepStrictEqual(mapKey(file), { ...mapKey(root), wt: 'shop-wt-side', top: wt });
  assert.deepStrictEqual(mapKey(path.join(around, 'gone', 'a.py')), mapKey(around));
  git(root, 'worktree', 'prune');
  assert.deepStrictEqual(mapKey(file), mapKey(around));              // nothing tells it from a folder of the outer repo's own
});

test('a removed worktree inside its repo keeps its name until git prunes it', () => {
  const { root } = linked('inside-rm'), wt = path.join(root, '.claude', 'worktrees', 'fix');
  git(root, 'worktree', 'add', '-q', '-b', 'fix', wt);
  write(path.join(wt, 'left.py'));
  fs.rmSync(path.join(wt, '.git'));                                  // the folder is still there: a plain folder of the repo
  for (const f of ['left.py', 'gone.py']) assert.deepStrictEqual(mapKey(path.join(wt, f)), mapKey(root), f);
  fs.rmSync(path.join(root, '.claude'), { recursive: true });
  assert.deepStrictEqual(mapKey(path.join(wt, 'a.py')), { ...mapKey(root), wt: 'fix', top: wt });
});

test('a removed worktree is found through another worktree of the same repo, and past broken neighbours', () => {
  const root = repo('far', 'shop'), by = path.join(TMP, 'far-wts'), gone = path.join(by, 'b');
  write(path.join(by, 'a', '.git'), `gitdir: ${root}/.git/worktrees/a\n`);
  write(path.join(by, 'broken', '.git'), 'gitdir: /no/such/repo/.git/worktrees/x\n');
  write(path.join(root, '.git', 'worktrees', 'a', 'gitdir'), `${by}/a/.git\n`);
  write(path.join(root, '.git', 'worktrees', 'b', 'gitdir'), '../../../../../far-wts/b/.git\n');   // as with worktree.useRelativePaths
  fs.mkdirSync(path.join(root, '.git', 'worktrees', 'empty'));
  assert.deepStrictEqual(mapKey(path.join(gone, 'a.py')), { ...mapKey(root), wt: 'b', top: gone });
});

test('a removed worktree that two repos claim is nobody\'s; one inside another goes to the inner one\'s repo', () => {
  const one = repo('claims', 'one'), two = repo('claims', 'two'), gone = path.join(TMP, 'claims', 'gone');
  repo('claims');
  const claim = (root, top) => write(path.join(root, '.git', 'worktrees', 'w', 'gitdir'), `${top}/.git\n`);
  claim(one, gone); claim(two, gone);
  assert.strictEqual(mapKey(path.join(gone, 'a.py')), null);
  claim(two, path.join(gone, 'in'));
  assert.strictEqual(mapKey(path.join(gone, 'a.py')).root, one);
  assert.strictEqual(mapKey(path.join(gone, 'in', 'a.py')).root, two);
  claim(two, gone); claim(one, path.join(gone, 'in'));
  assert.strictEqual(mapKey(path.join(gone, 'in', 'a.py')).root, one);
});

test('a worktree of a bare repo, or of one whose .git is kept elsewhere, has its own key', () => {
  const { root } = linked('kept'), bare = path.join(TMP, 'kept', 'bare.git'), apart = path.join(TMP, 'kept', 'apart');
  git(TMP, 'clone', '-q', '--bare', '--template=', root, bare);
  git(TMP, 'clone', '-q', '--template=', '--separate-git-dir', path.join(TMP, 'kept', 'store'), root, apart);
  for (const from of [bare, apart]) {
    const wt = from + '-wt';
    git(from, 'worktree', 'add', '-q', '-b', 'more', wt);
    assert.deepStrictEqual(mapKey(wt), { key: bashKey(wt), root: wt, wt: '', top: wt });
  }
  assert.strictEqual(mapKey(apart).root, apart);
});

test('a repo inside .github, with its worktrees and submodules, is its own', () => {
  const outer = repo('dots', '.github', 'outer'), dots = repo('dots'), wt = path.join(TMP, 'dots-wt');
  const want = { key: bashKey(outer), root: outer, wt: '', top: outer };
  assert.deepStrictEqual(mapKey(path.join(outer, 'a.py')), want);
  assert.strictEqual(mapKey(path.join(dots, '.github', 'ci.yml')).root, dots);
  write(path.join(outer, 'sub', '.git'), `gitdir: ${outer}/.git/modules/sub\n`);
  assert.deepStrictEqual(mapKey(path.join(outer, 'sub', 'a.py')), want);
  for (const at of [wt, path.join(outer, 'sub-wt')]) {               // a worktree of the submodule is a checkout of its own
    write(path.join(at, '.git'), `gitdir: ${outer}/.git/modules/sub/worktrees/w\n`);
    assert.deepStrictEqual(mapKey(path.join(at, 'a.py')), { ...want, top: at });
  }
  const moved = path.join(repo('dots-other'), 'sub');                // a submodule moved into another repo
  write(path.join(moved, '.git'), `gitdir: ${outer}/.git/modules/sub\n`);
  assert.deepStrictEqual(mapKey(path.join(moved, 'a.py')), { ...want, top: moved });
});

test('two repos with the same folder name have different keys', () => {
  const a = mapKey(repo('one', 'api')), b = mapKey(repo('two', 'api'));
  assert.match(a.key, /^[0-9a-f]{32}$/);
  assert.notStrictEqual(a.key, b.key);
});

test('a repo inside another is its own; a submodule counts for the repo it is part of', () => {
  const outer = repo('outer'), inner = repo('outer', 'vendor', 'inner'), sub = path.join(outer, 'libs', 'sub');
  assert.strictEqual(mapKey(path.join(inner, 'a.py')).root, inner);
  assert.strictEqual(mapKey(path.join(outer, 'vendor', 'a.py')).root, outer);
  write(path.join(sub, '.git'), 'gitdir: ../../.git/modules/libs/sub\n');
  assert.deepStrictEqual(mapKey(path.join(sub, 'a.py')), mapKey(outer));
  const wt = path.join(TMP, 'outer-wt');   // in a worktree of the outer repo, that worktree is the checkout
  write(path.join(wt, '.git'), `gitdir: ${outer}/.git/worktrees/outer-wt\n`);
  write(path.join(wt, 'libs', 'sub', '.git'), `gitdir: ${outer}/.git/worktrees/outer-wt/modules/libs/sub\n`);
  assert.deepStrictEqual(mapKey(path.join(wt, 'libs', 'sub', 'a.py')), { ...mapKey(outer), wt: 'outer-wt', top: wt });
});

test('a file or folder that is gone counts for the repo it was in', () => {
  const root = repo('gone'), want = mapKey(root), file = write(path.join(root, 'src', 'deep', 'a.py'));
  fs.rmSync(file);
  assert.deepStrictEqual(mapKey(file), want);
  fs.rmSync(path.join(root, 'src'), { recursive: true });
  assert.deepStrictEqual(mapKey(file), want);
});

test('a .git file that is broken or leads nowhere: the folder stands for itself', () => {
  const cases = { empty: '', junk: '\0\x01 not a git file', nowhere: 'gitdir: /no/such/repo/.git/worktrees/x\n', blank: 'gitdir:\n', crlf: 'gitdir:\r\n', near: `gitdir: ${TMP}/broken/.gitstore\n`, gone: 'gitdir: ../gone/.git/worktrees/x\n', apart: `gitdir: ${TMP}/.gitstore/apart\n` };
  for (const [name, text] of Object.entries(cases)) {
    const d = path.join(TMP, 'broken', name);
    write(path.join(d, '.git'), text);
    assert.deepStrictEqual(mapKey(path.join(d, 'a.py')), { key: bashKey(d), root: d, wt: '', top: d }, name);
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
