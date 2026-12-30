'use strict';
// The project map's edit log: what bin/pulse-hook writes for each edit, and install.sh --hooks-only, which turns it on.
// lib/map.js is the referee for the place: the hook works out the same key, worktree and path in bash.
//
// Not covered: a write cut short by a full disk. An edit that failed or was denied never reaches PostToolUse.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const HOOK = path.join(REPO, 'bin', 'pulse-hook');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, 'tmp-')));                 // ignored by git
const BARE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-map-log-')));    // no git above it
process.on('exit', () => { for (const d of [TMP, BARE]) fs.rmSync(d, { recursive: true, force: true }); });

const { mapKey } = require('../lib/map.js');

const write = (p, text = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const repo = (...at) => { const d = path.join(TMP, ...at); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
// Nothing of this machine's: a stand-in home, and no GIT_DIR from a hook this may run in.
const environ = extra => ({ PATH: process.env.PATH, HOME: path.join(TMP, 'home'), PULSE_MENUBAR_OFF: '1', PULSE_AUTOPLAN: 'off', ...extra });
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'protocol.file.allow=always', ...args],
    { cwd, env: environ({ GIT_CONFIG_NOSYSTEM: '1' }), encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, r.stderr);
}
function linked(name) {
  const root = path.join(TMP, name, 'shop'), wt = path.join(TMP, name, 'shop-wt-side');
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '--template=');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(root, 'worktree', 'add', '-q', '-b', 'side', wt);
  return { root, wt };
}

let homes = 0;
const newHome = () => path.join(TMP, 'pulse', String(++homes));
const input = (tool, file, extra = {}) => ({ hook_event_name: 'PostToolUse', session_id: 'chat-1', transcript_path: '', cwd: TMP, tool_name: tool, tool_use_id: 'toolu_1',
  tool_input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: file }, ...extra });
function run(home, text, { hook = HOOK, env = {}, cwd = TMP, timeout = 30000 } = {}) {
  const r = spawnSync('/bin/bash', [hook], { input: typeof text === 'string' ? text : JSON.stringify(text), env: environ({ PULSE_HOME: home, ...env }), cwd, encoding: 'utf8', timeout });
  assert.strictEqual(r.status, 0, String(r.error || r.stderr));
  return r;
}
// Every line in every log of a Pulse home, each with the key and the file name it was found under.
function logged(home) {
  const map = path.join(home, 'map');
  if (!fs.existsSync(map)) return [];
  return fs.readdirSync(map).filter(k => k !== 'keys').flatMap(key => fs.readdirSync(path.join(map, key)).flatMap(name => {
    const text = fs.readFileSync(path.join(map, key, name), 'utf8');
    assert.ok(text.endsWith('\n'), 'whole lines only');
    return text.slice(0, -1).split('\n').map(l => ({ key, name, bytes: Buffer.byteLength(l) + 1, ...JSON.parse(l) }));
  }));
}
const edit = (file, extra, opts) => { const home = newHome(), r = run(home, input('Edit', file, extra), opts); return { home, r, lines: logged(home) }; };
// One edit gives one line, in the place mapKey gives. `file` is where the file really is, when `asked` goes through a link.
function placed(asked, file = asked, extra, opts) {
  const want = mapKey(file), { r, lines } = edit(asked, extra, opts), what = JSON.stringify(asked);
  assert.strictEqual(r.stdout + r.stderr, '', what);
  assert.strictEqual(lines.length, 1, what);
  const { key, wt, file: rel } = lines[0];
  assert.deepStrictEqual({ key, wt, file: rel }, { key: want.key, wt: want.wt, file: path.relative(want.top, file) }, what);
  assert.strictEqual(mapKey(asked).key, want.key, what);
  return lines[0];
}

const ODD = ['two words', ' spaces around ', `it's "quoted"`, 'back\\slash', 'new\nline', 'newline last\n', '$(touch pwned) `id` $HOME *', '%s%d%n', '-n', 'ünï-日本', '🛒', 'tab\tbell\x07', 'del\x7f', '\\u0041 \\n', 'a|b\x1fc'];

test('one edit is one line: id, time, tool, chat, worktree, file', () => {
  const root = repo('plain'), file = write(path.join(root, 'src', 'a.py')), before = Date.now();
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
    const home = newHome();
    run(home, input(tool, file));
    const dir = path.join(home, 'map', mapKey(root).key), [name, ...more] = fs.readdirSync(dir);
    assert.deepStrictEqual(more, []);
    const text = fs.readFileSync(path.join(dir, name), 'utf8'), l = JSON.parse(text);
    assert.strictEqual(text, `{"id":"toolu_1","at":"${l.at}","tool":"${tool}","chat":"chat-1","wt":"","file":"src/a.py"}\n`);
    assert.match(l.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.ok(Math.abs(Date.parse(l.at) - before) < 60000, l.at);
    assert.strictEqual(name, `edits-${l.at.slice(0, 7)}.jsonl`);
  }
});

test('other tools and other events log nothing', () => {
  const file = write(path.join(repo('others'), 'a.py'));
  for (const tool of ['Read', 'Bash', 'edit', 'Editor', 'Edit\n', '', null, 7, ['Edit'], { a: 1 }]) {
    const home = newHome();
    run(home, input('Edit', file, { tool_name: tool }));
    assert.deepStrictEqual(logged(home), [], JSON.stringify(tool));
  }
  const home = newHome();
  run(home, input('Edit', file, { hook_event_name: 'PreToolUse' }));
  assert.deepStrictEqual(logged(home), []);
});

test('any file or folder name comes through whole', () => {
  const root = repo('odd files');
  for (const name of ODD) {
    placed(write(path.join(root, 'src', name)));
    placed(write(path.join(root, name, 'a.py')));
  }
  assert.strictEqual(fs.existsSync(path.join(TMP, 'pwned')), false);
  for (const p of ['*/?/a.py', '*//?/a.py']) placed(`${root}/${p}`, write(path.join(root, '*', '?', 'a.py')));   // would match every name in the hook's own folder
});

test('any repo folder name gives the same key; the path is null when the name holds a quote, a backslash or a control character', () => {
  for (const name of ODD) {
    const root = repo('odd repos', name), { lines } = edit(write(path.join(root, 'src', 'a.py')));
    assert.deepStrictEqual(lines.map(l => [l.key, l.file]), [[mapKey(root).key, /["\\\x00-\x1f\x7f]/.test(name) ? null : 'src/a.py']], JSON.stringify(name));
  }
  // Only the repo's own folder counts, not the ones above it.
  placed(write(path.join(repo('odd "above"\\', 'fine'), 'a.py')));
});

test('a path is whole up to the limit and null over it, never cut', () => {
  const root = repo('long'), dir = path.join(root, 'd'.repeat(200));
  const at = n => write(path.join(dir, 'f'.repeat(n)));
  const base = edit(at(1)).lines[0].bytes;
  const fits = edit(at(1 + 511 - base)).lines[0], over = edit(at(1 + 512 - base)).lines[0];
  assert.deepStrictEqual([fits.bytes, fits.file.length], [511, 201 + 512 - base]);
  assert.deepStrictEqual([over.file, over.id, over.key], [null, 'toolu_1', fits.key]);
  // The limit is in bytes, and counts what escaping adds.
  assert.strictEqual(edit(write(path.join(dir, 'é'.repeat(120))), {}, { env: { LANG: 'en_US.UTF-8' } }).lines[0].file, null);
  assert.strictEqual(edit(write(path.join(dir, '\x01'.repeat(50)))).lines[0].file, null);
});

test('a path too long for the line keeps its worktree', () => {
  const { wt } = linked('long in wt'), [l] = edit(path.join(wt, 'd'.repeat(250), 'f'.repeat(250))).lines;
  assert.deepStrictEqual([l.key, l.wt, l.file], [mapKey(wt).key, 'shop-wt-side', null]);
});

test('a long name is escaped only as far as a line could hold it', () => {
  const make = /^to_json\(\) \{[^]*?^\}/m.exec(fs.readFileSync(HOOK, 'utf8'))[0];
  const json = text => spawnSync('/bin/bash', ['-c', `LC_ALL=C; ${make}; to_json "$1"; printf %s "$json"`, '-', text], { encoding: 'utf8', timeout: 5000 }).stdout;
  assert.strictEqual(json('a"b\\c'), '"a\\"b\\\\c"');
  assert.strictEqual(json('a'.repeat(511)), JSON.stringify('a'.repeat(511)));
  for (const c of ['"', '\\', '\x01']) assert.strictEqual(json(c.repeat(1800)), JSON.stringify(c.repeat(511)));
});

test('a path over 2,000 bytes is skipped, however few characters it has', () => {
  const root = repo('too long'), env = { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
  const fill = (n, c) => 'x'.repeat(n % Buffer.byteLength(c)) + c.repeat(Math.floor(n / Buffer.byteLength(c)));
  for (const c of ['a', 'é', '🛒']) for (const n of [1023, 1024, 1025, 2000, 2001]) {
    const name = fill(n - Buffer.byteLength(root) - 1, c), want = n > 2000 ? [] : [mapKey(root).key];
    assert.deepStrictEqual(edit(`${root}/${name}`, {}, { env }).lines.map(l => l.key), want, `${n} bytes of ${c}`);
    assert.deepStrictEqual(edit(name, { cwd: root }, { env }).lines.map(l => l.key), want, `${n} bytes of ${c}, with the chat's folder`);
  }
});

test('a NUL in a path is left out', () => {
  const root = repo('nul'), { lines } = edit(`${root}/src/a\0b.py`);
  assert.deepStrictEqual(lines.map(l => [l.key, l.file, l.id, l.chat]), [[mapKey(root).key, 'src/ab.py', 'toolu_1', 'chat-1']]);
});

test('a long worktree name still leaves the line under the limit', () => {
  const root = repo('long wt', 'shop'), wt = path.join(TMP, 'long wt', 'side'), name = '\x01'.repeat(90);
  write(path.join(wt, '.git'), `gitdir: ${root}/.git/worktrees/${name}\n`);
  const [l] = edit(write(path.join(wt, 'a.py'))).lines;
  assert.deepStrictEqual([l.key, l.file, l.wt], [mapKey(root).key, null, null]);
  assert.ok(l.bytes < 512);
});

test('a missing, empty or odd path logs nothing', () => {
  const root = repo('no path');
  for (const p of [undefined, null, '', 7, true, ['a'], { a: 1 }, `${root}/`, `${root}/.`, `${root}/..`]) assert.deepStrictEqual(edit(p, { cwd: root }).lines, [], JSON.stringify(p));
  for (const t of [undefined, null, 'text', 7, []]) assert.deepStrictEqual(edit('', { cwd: root, tool_input: t }).lines, [], JSON.stringify(t));
});

test('an odd tool_input or tool name still leaves the chat its state', () => {
  for (const extra of [{ tool_input: 'text' }, { tool_input: [1] }, { tool_name: { a: 1 } }, { tool_use_id: { a: 1 } }]) {
    const { home } = edit('a.py', extra);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, 'state', 'chat-1.json'), 'utf8')).cwd, TMP, JSON.stringify(extra));
  }
});

test('a relative path is taken from the chat\'s folder', () => {
  const root = repo('relative'), file = write(path.join(root, 'src', 'a.py'));
  for (const [p, cwd] of [['src/a.py', root], ['a.py', path.join(root, 'src')], ['../src/./a.py', path.join(root, 'src')]]) {
    assert.deepStrictEqual(edit(p, { cwd }).lines.map(l => [l.key, l.file]), [[mapKey(file).key, 'src/a.py']], p);
  }
  assert.strictEqual(edit('src/a.py', { cwd: '' }, { cwd: root }).lines[0].file, 'src/a.py');
  placed(`${root}/src/../src//a.py`, file);
});

test('a missing or odd id is null, and the edit still counts', () => {
  const file = write(path.join(repo('ids'), 'a.py'));
  for (const id of [undefined, null, '', 7, ['a'], { a: 1 }, 'x'.repeat(65), 'é'.repeat(33)]) {
    const l = placed(file, file, { tool_use_id: id });
    assert.strictEqual(l.id, null, JSON.stringify(id));
  }
  for (const id of ['x'.repeat(64), 'a"b\\c\nd', '%s $(id) é']) assert.strictEqual(placed(file, file, { tool_use_id: id }).id, id);
});

test('a linked worktree logs to the main checkout, with its own name', () => {
  for (const name of ['wt', `wt o'dd "ü\\`, 'wt new\nline']) {
    const { root, wt } = linked(name);
    assert.strictEqual(placed(write(path.join(root, 'src', 'a.py'))).wt, '');
    assert.strictEqual(placed(write(path.join(wt, 'src', 'a.py'))).wt, 'shop-wt-side');
  }
});

test('submodules, and repos inside repos', () => {
  const { root, wt } = linked('subs'), lib = path.join(TMP, 'subs', 'lib');
  fs.mkdirSync(lib);
  git(lib, 'init', '-q', '--template=');
  git(lib, 'commit', '-q', '--allow-empty', '-m', 'one');
  for (const top of [root, wt]) {
    git(top, 'submodule', '--quiet', 'add', lib, 'vendor/lib');
    assert.strictEqual(placed(write(path.join(top, 'vendor', 'lib', 'a.py'))).file, 'vendor/lib/a.py');
  }
  const nested = repo('subs', 'shop', 'nested');
  assert.strictEqual(placed(write(path.join(nested, 'a.py'))).file, 'a.py');
  // A linked worktree of the submodule stands for itself: beside the repo or in it, and of a submodule in a worktree too.
  const own = (at, file = 'a.py', asked = at) => {
    const l = placed(path.join(asked, file), write(path.join(at, file)));
    assert.deepStrictEqual([mapKey(at).root, l.wt, l.file], [at, '', file]);
    assert.notStrictEqual(l.key, mapKey(root).key);
  };
  const side = path.join(TMP, 'subs', 'lib-side'), within = path.join(root, 'lib-in'), third = path.join(TMP, 'subs', 'lib-third');
  git(path.join(root, 'vendor', 'lib'), 'worktree', 'add', '-q', '-b', 'side', side);
  git(path.join(root, 'vendor', 'lib'), 'worktree', 'add', '-q', '-b', 'in', within);
  git(path.join(wt, 'vendor', 'lib'), 'worktree', 'add', '-q', '-b', 'third', third);
  for (const at of [side, within, third]) own(at);
  fs.symlinkSync(side, path.join(TMP, 'subs', 'link'));
  own(side, 'a.py', path.join(TMP, 'subs', 'link'));
  git(side, 'submodule', '--quiet', 'add', lib, 'deep');                   // a submodule in it is a folder of it
  own(side, 'deep/a.py');
  const link = fs.readFileSync(path.join(within, '.git'), 'utf8');         // newer versions of git can write this one relative
  fs.writeFileSync(path.join(within, '.git'), link.replace(`${root}/`, '../'));
  assert.match(fs.readFileSync(path.join(within, '.git'), 'utf8'), /^gitdir: \.\.\/\.git\/modules\//);
  own(within);
  fs.rmSync(within, { recursive: true });                                  // deleted: the repo around it, as for any folder
  assert.strictEqual(placed(path.join(within, 'a.py')).file, 'lib-in/a.py');
});

test('a .git file that is hand-made, moved or leads nowhere', () => {
  const root = repo('links', 'shop'), away = path.join(TMP, 'links');
  write(path.join(root, '.git', 'modules', 'm', 'worktrees', 'x', 'commondir'), '../..\n');
  const links = { gone: `gitdir: ${away}/nope/.git/worktrees/x\n`, 'gone module': 'gitdir: ../nope/.git/modules/x\n', empty: '', text: 'hello\n', bare: 'gitdir: /x/y.git\n',
    self: `gitdir: ${away}/self/.git/worktrees/x\n`, relative: 'gitdir: ../shop/.git/worktrees/x\n', crlf: `gitdir: ${root}/.git/worktrees/x\r\n`, tight: `gitdir:${root}/.git/worktrees/x`,
    deep: `gitdir: ${root}/.git/worktrees/x/y\n`, separate: `gitdir: ${root}/.git\n`, module: `gitdir: ${root}/.git/modules/m\n`, 'module wt': `gitdir: ${root}/.git/modules/m/worktrees/x\n`,
    'wt module': `gitdir: ${root}/.git/worktrees/x/modules/m\n` };
  for (const [name, text] of Object.entries(links)) {
    write(path.join(away, name, '.git'), text);
    placed(write(path.join(away, name, 'src', 'a.py')));
  }
  for (const at of ['worktrees/x', 'libs/worktrees/x', 'modules/x']) {   // submodules with names that look like git's own
    write(path.join(root, at, '.git'), `gitdir: ${root}/.git/modules/${at}\n`);
    assert.strictEqual(placed(write(path.join(root, at, 'a.py'))).file, `${at}/a.py`);
  }
  write(path.join(root, 'side', '.git'), links['module wt']);              // a submodule's own worktree, kept in the repo
  assert.strictEqual(placed(write(path.join(root, 'side', 'a.py'))).file, 'a.py');
  assert.strictEqual(mapKey(path.join(root, 'side')).root, path.join(root, 'side'));
  const inside = path.join(repo('modules', 'shop'), 'side');               // a repo in a folder named modules
  write(path.join(inside, '.git'), `gitdir: ${path.dirname(inside)}/.git/worktrees/w\n`);
  assert.strictEqual(placed(write(path.join(inside, 'a.py'))).wt, 'w');
  // A .git that is a link to nothing is no git at all: the repo above it counts.
  const inner = path.join(root, 'inner');
  write(path.join(inner, 'a.py'));
  fs.symlinkSync(path.join(TMP, 'nowhere'), path.join(inner, '.git'));
  assert.strictEqual(placed(path.join(inner, 'a.py')).file, 'inner/a.py');
});

test('a malformed .git file, or an odd worktree name, means the same to the hook and to mapKey', () => {
  const root = repo('malformed', 'shop'), away = path.join(TMP, 'malformed'), wts = `gitdir: ${root}/.git/worktrees`;
  const at = (dir, text) => { write(path.join(dir, '.git'), text); const l = placed(write(path.join(dir, 'a.py'))); return [mapKey(dir).root === dir ? 'itself' : mapKey(dir).root, l.wt, l.file]; };
  let n = 0;
  for (const [text, ...want] of [[wts, 'itself', ''], [`${wts}\n`, 'itself', ''], [`${wts}/x\ny\n`, root, 'x'], [`${wts}/x\ry\n`, root, 'x'], [`${wts}/x\u3000\n`, root, 'x\u3000'],
    [`${wts}//x/.git/worktrees/y\n`, root, ''], [`${wts}/x\0\n`, 'itself', ''], [`\0${wts}/x\n`, 'itself', ''], [`gitdir:\u00a0${root}/.git/worktrees/x\n`, 'itself', '']]) {
    assert.deepStrictEqual(at(path.join(away, String(++n)), text), [...want, 'a.py'], JSON.stringify(text));
  }
  assert.deepStrictEqual(at(path.join(root, 'sub'), `gitdir: ${root}/.git//modules/sub\n`), [root, '', 'sub/a.py']);
});

test('a submodule in a submodule that was moved into another repo is a folder of the moved one', () => {
  const root = repo('moved', 'shop'), moved = path.join(repo('moved', 'other'), 'lib');
  write(path.join(moved, '.git'), `gitdir: ${root}/.git/modules/lib\n`);
  write(path.join(moved, 'deep', '.git'), `gitdir: ${root}/.git/modules/lib/modules/deep\n`);
  assert.strictEqual(placed(write(path.join(moved, 'deep', 'a.py'))).file, 'deep/a.py');
  assert.strictEqual(mapKey(path.join(moved, 'deep')).root, moved);
});

test('only the first 2,000 bytes of a .git file count, and blanks cost next to nothing', () => {
  const root = repo('limit', 'shop'), at = path.join(TMP, 'limit', 'side'), file = write(path.join(at, 'a.py')), link = `${root}/.git/worktrees/side`;
  const wt = text => { write(path.join(at, '.git'), text); const l = placed(file, file, {}, { timeout: 5000 }); return mapKey(at).root === at ? 'itself' : l.wt; };
  const ways = { trailing: (n, l, c) => `gitdir: ${l}`.padEnd(n, c), leading: (n, l, c) => `gitdir: ${l}`.padStart(n, c), between: (n, l, c) => 'gitdir:' + l.padStart(n - 7, c) };
  // 2,001 comes before 300 KB: a hook that reads it all fails there, and not after minutes.
  for (const [way, text] of Object.entries(ways)) for (const [n, want] of [[1999, 'side'], [2000, 'side'], [2001, way === 'trailing' ? 'side' : 'sid'], [300000, way === 'trailing' ? 'side' : 'itself']]) {
    for (const c of [' ', '\n']) assert.strictEqual(wt(text(n, link, c)), want, `${way} ${n} ${JSON.stringify(c)}`);
  }
  assert.strictEqual(wt(ways.leading(1999, `${link}é`, ' ') + '\n'), 'sideé');   // é is two bytes: 2,000 in all, and the newline after it is cut
  assert.strictEqual(wt(ways.leading(2000, `${link}é`, ' ')), 'side\ufffd');      // and here é is cut in half
  for (const [text, want] of [['', 'itself'], [' \n\t\r\n', 'itself'], ['gitdir: \n', 'itself'], [`gitdir: ${link}`, 'side'], [`gitdir: ${link}\r\n`, 'side']]) assert.strictEqual(wt(text), want, JSON.stringify(text));
  let far = root;
  while (Buffer.byteLength(far) < 900) far = path.join(far, 'd'.repeat(90));
  fs.mkdirSync(path.join(far, '.git'), { recursive: true });
  assert.strictEqual(wt(`gitdir: ${far}/.git/worktrees/side\n`), 'side');
  assert.strictEqual(mapKey(at).root, far);
  // The best of 5, so that a busy machine does not count. ${link##*[![:space:]]} took 170 ms here.
  const best = text => { write(path.join(at, '.git'), text); return Math.min(...Array.from({ length: 5 }, () => { const t = Date.now(); edit(file, {}, { timeout: 5000 }); return Date.now() - t; })); };
  const plain = best(`gitdir: ${link}\n`), blanks = best(ways.trailing(2000, link, ' '));
  assert.ok(blanks - plain < 80, `${blanks} ms, and ${plain} without the blanks`);
});

test('a linked folder logs where the file really is; a file that is a link, where it sits', () => {
  const root = repo('real'), file = write(path.join(root, 'src', 'a.py')), there = repo('there');
  fs.symlinkSync(root, path.join(TMP, 'link'));
  fs.symlinkSync(path.join(root, 'src'), path.join(there, 'src-link'));
  placed(path.join(TMP, 'link', 'src', 'a.py'), file);
  placed(path.join(there, 'src-link', 'a.py'), file);
  placed(path.join(there, 'src-link', '..', 'b.py'), path.join(there, 'b.py'));   // .. goes by the name, as in node
  fs.symlinkSync(file, path.join(there, 'a.py'));
  placed(path.join(there, 'a.py'));
  write(path.join(TMP, 'real-wt', '.git'), `gitdir: ${TMP}/link/.git/worktrees/w\n`);   // a worktree whose repo is reached through the link
  const l = placed(write(path.join(TMP, 'real-wt', 'a.py')));
  assert.deepStrictEqual([l.key, l.wt], [mapKey(root).key, 'w']);
});

test('a file already deleted, its folder or its worktree too, counts for the nearest repo still there', () => {
  const root = repo('deleted');
  for (const p of ['gone.py', 'gone/a.py', 'gone/two words/$(id)/new\nline.py']) assert.strictEqual(placed(path.join(root, p)).file, p);
  placed(`${root}/gone/../b.py`, path.join(root, 'b.py'));
  for (const p of ['gone/deep/.././/b.py', 'gone//b.py', 'gone/./b.py']) placed(`${root}/${p}`, path.join(root, 'gone', 'b.py'));
  const { root: main, wt } = linked('deleted wt'), inside = path.join(main, '.claude', 'side');
  git(main, 'worktree', 'add', '-q', '-b', 'in', inside);
  for (const d of [wt, inside]) git(main, 'worktree', 'remove', d);
  assert.strictEqual(placed(path.join(inside, 'src', 'a.py')).file, '.claude/side/src/a.py');
  repo('deleted wt');
  assert.strictEqual(placed(path.join(wt, 'a.py')).file, 'shop-wt-side/a.py');
  assert.deepStrictEqual(edit(path.join(BARE, 'gone', 'a.py')).lines, []);
});

test('keys are remembered, one line per project, and never mixed up', () => {
  const home = newHome(), keys = path.join(home, 'map', 'keys'), roots = [repo('mem', 'a'), repo('mem', 'a b'), repo('mem'), repo('mem', 'a', 'b')];
  const all = () => { roots.forEach((r, i) => run(home, input('Edit', path.join(r, 'x.py'), { tool_use_id: `r${i}` }))); };
  const right = n => { const l = logged(home); assert.strictEqual(l.length, n); for (const { id, key } of l) assert.strictEqual(key, mapKey(path.join(roots[id.slice(1)], 'x.py')).key, id); };
  all(); all();
  right(8);
  assert.deepStrictEqual(fs.readFileSync(keys, 'utf8').split('\n').filter(Boolean), roots.map(r => `${mapKey(path.join(r, 'x.py')).key} ${r}`));
  fs.rmSync(keys); all(); right(12);                                 // deleted, or full of something else
  write(keys, `junk\n\n${roots[0]}\nhalf a li${mapKey(path.join(roots[1], 'x.py')).key} ${roots[1]}\n`); all(); right(16);
  // A name with a newline would take two lines: it is never remembered.
  const before = fs.readFileSync(keys, 'utf8');
  run(home, input('Edit', path.join(repo('mem', 'two\nlines'), 'x.py')));
  assert.strictEqual(fs.readFileSync(keys, 'utf8'), before);
  // The second edit of a project starts neither md5 nor mkdir, and a folder deleted since is made again.
  const hook = write(path.join(TMP, 'cheap', 'pulse-hook'), fs.readFileSync(HOOK, 'utf8').replace('/sbin/md5', '/usr/bin/false').replace('mkdir -p "$log"', 'exit'));
  const again = opts => { run(home, input('Edit', path.join(roots[0], 'x.py'), { tool_use_id: 'r0' }), opts); return logged(home).filter(l => l.id === 'r0').length; };
  assert.strictEqual(again({ hook }), 5);
  fs.rmSync(path.join(home, 'map', mapKey(path.join(roots[0], 'x.py')).key), { recursive: true });
  assert.strictEqual(again(), 1);
});

test('a line in keys too long to be ours is read once: the file starts again', () => {
  const root = repo('long line'), e = input('Edit', path.join(root, 'a.py')), mine = `${mapKey(root).key} ${root}\n`, other = `${'0'.repeat(32)} /`;
  for (const [text, after] of [['k'.repeat(1e6), mine], [`${'k'.repeat(1e6)}\n${mine}`, mine], [`${other}\n${other}${'k'.repeat(1967)}\n`, mine],
    [`${other}${'k'.repeat(1966)}\n`, `${other}${'k'.repeat(1966)}\n${mine}`]]) {
    const home = newHome(), keys = write(path.join(home, 'map', 'keys'), text);
    run(home, e, { timeout: 5000 });
    assert.strictEqual(fs.readFileSync(keys, 'utf8'), after, `${text.length} bytes`);
    assert.deepStrictEqual(logged(home).map(l => l.key), [mapKey(root).key]);
  }
});

// The hook with md5 giving nothing: it can log only what map/keys already knows.
const noMd5 = () => write(path.join(TMP, 'no-md5', 'pulse-hook'), fs.readFileSync(HOOK, 'utf8').replace('/sbin/md5', '/usr/bin/true'));

test('no key from md5, no log', () => {
  const { home, lines } = edit(write(path.join(repo('no md5'), 'a.py')), {}, { hook: noMd5() });
  assert.deepStrictEqual(lines, []);
  assert.strictEqual(fs.existsSync(path.join(home, 'map')), false);
});

test('only the first 100 keys are read, and no more are added', () => {
  const root = repo('many'), e = input('Edit', path.join(root, 'a.py')), mine = `${mapKey(root).key} ${root}\n`;
  const others = n => Array.from({ length: n }, (_, i) => `${'0'.repeat(32)} /other/${i}\n`).join('');
  for (const [text, known, after] of [['', false, mine], [others(98), false, others(98) + mine], [others(99), false, others(99) + mine], [others(100), false, others(100)], [others(101), false, others(101)],
    [others(99) + mine, true, others(99) + mine], [others(100) + mine, false, others(100) + mine]]) {
    const home = newHome(), keys = write(path.join(home, 'map', 'keys'), text), what = `${text.split('\n').length - 1} lines`;
    run(home, e, { hook: noMd5() });
    assert.strictEqual(logged(home).length, known ? 1 : 0, what);
    run(home, e);
    assert.deepStrictEqual(logged(home).map(l => l.key), Array(known ? 2 : 1).fill(mapKey(root).key), what);
    assert.strictEqual(fs.readFileSync(keys, 'utf8'), after, what);
  }
});

test('keys or a log that is a pipe, a folder, a broken link or unreadable never holds the hook up', () => {
  const root = repo('not plain'), { key } = mapKey(root), log = path.join(key, `edits-${new Date().toISOString().slice(0, 7)}.jsonl`);
  const pipe = p => { fs.mkdirSync(path.dirname(p), { recursive: true }); assert.strictEqual(spawnSync('/usr/bin/mkfifo', [p], { timeout: 30000 }).status, 0); };
  const kinds = { pipe, 'link to a pipe': p => { pipe(p + '.pipe'); fs.symlinkSync(p + '.pipe', p); }, folder: p => fs.mkdirSync(p, { recursive: true }),
    'broken link': p => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.symlinkSync('/no/such/file', p); }, unreadable: p => { write(p); fs.chmodSync(p, 0o222); } };
  for (const [name, make] of Object.entries(kinds)) for (const at of ['keys', log]) {
    const home = newHome(), p = path.join(home, 'map', at);
    make(p);
    try {
      for (let i = 0; i < 2; i++) assert.strictEqual(run(home, input('Edit', path.join(root, 'a.py')), { timeout: 5000 }).stdout, '', `${name} ${at}`);
      if (at === 'keys') assert.strictEqual(fs.readFileSync(path.join(home, 'map', log), 'utf8').split('\n').length, 3, name);
      if (at === 'keys' && name === 'unreadable') assert.strictEqual(fs.statSync(p).size, 0, 'no line it could not read back');
    } finally { if (name.includes('pipe')) fs.openSync(p, fs.constants.O_RDWR | fs.constants.O_NONBLOCK); }   // a hook stuck on it goes on
  }
});

test('no git, no log', () => {
  const { home, lines } = edit(write(path.join(BARE, 'src', 'a.py')));
  assert.deepStrictEqual(lines, []);
  assert.strictEqual(fs.existsSync(path.join(home, 'map')), false);
});

test('two repos both named api keep separate logs, and a parent folder\'s PLAN.md changes nothing', () => {
  write(path.join(TMP, 'parent', 'PLAN.md'), '# Plan\n');
  const [a, b] = ['one', 'two'].map(d => placed(write(path.join(repo('parent', d, 'api'), 'a.py'))));
  assert.notStrictEqual(a.key, b.key);
});

test('a log that cannot be written changes nothing else', t => {
  if (process.getuid() === 0) return t.skip('root can write everywhere');
  const root = repo('no log'), file = write(path.join(root, 'a.py')), { key } = mapKey(root), locked = [];
  const cases = {
    'map is a file': home => write(path.join(home, 'map')),
    'keys is a folder': home => { fs.mkdirSync(path.join(home, 'map', 'keys'), { recursive: true }); write(path.join(home, 'map', key)); },
    'the folder is a file': home => write(path.join(home, 'map', key)),
    'map is read-only': home => { const d = path.join(home, 'map'); fs.mkdirSync(d, { recursive: true }); locked.push(d); },
    'the folder is read-only': home => { const d = path.join(home, 'map', key); fs.mkdirSync(d, { recursive: true }); locked.push(d); },
    'the log is a folder': home => fs.mkdirSync(path.join(home, 'map', key, `edits-${new Date().toISOString().slice(0, 7)}.jsonl`), { recursive: true }),
  };
  try {
    for (const [name, spoil] of Object.entries(cases)) {
      const home = newHome();
      spoil(home);
      for (const d of locked) fs.chmodSync(d, 0o555);
      const r = run(home, input('Edit', file));
      assert.strictEqual(r.stdout + r.stderr, '', name);
      assert.ok(fs.existsSync(path.join(home, 'state', 'chat-1.json')), name);
    }
  } finally { for (const d of locked) fs.chmodSync(d, 0o755); }
});

// A copy of the hook with one thing changed.
const changed = (name, from, to) => {
  const text = fs.readFileSync(HOOK, 'utf8');
  assert.strictEqual(text.split(from).length, 2, from);
  return write(path.join(TMP, 'changed', name), text.replace(from, () => to));
};
// A Pulse home whose tick-guard says which file it was given, and in which folder.
const guarded = home => { fs.chmodSync(write(path.join(home, 'bin', 'pulse-plan'), '#!/bin/bash\nprintf "%s|" "$@"; /bin/pwd -P\n'), 0o755); return home; };

test('logging leaves the hook\'s shell as it was: every variable and option, the folder, and how it counts and splits', t => {
  if (process.getuid() === 0) return t.skip('root can enter every folder');
  const call = '      log_apart >/dev/null 2>&1\n', out = path.join(TMP, 'shell');
  // These change by themselves, or are bash's own notes on the last command.
  // Bash's own errors go to a file of their own: they would race with those of the pwd it has just started.
  const tell = f => `      { set; export -p; shopt; echo "$- \${#two} $(printf '<%s>' $split) $(echo /et[c])"; /bin/pwd 2>&1; /usr/bin/stat -f %i . 2>&1; } 2> '${out}.${f}.err' | grep -Ev '^(_|BASH_REMATCH|PIPESTATUS|RANDOM|SECONDS|LINENO|BASH_LINENO)=' > '${out}.${f}'\n`;
  const hook = changed('tell', call, `      two=é split='a/b c'\n${tell('before')}${call}${tell('after')}`);
  const { root, wt } = linked('shell'), sub = path.join(root, 'sub');
  write(path.join(sub, '.git'), `gitdir: ${root}/.git/modules/sub\n`);
  fs.symlinkSync(root, path.join(TMP, 'shell', 'link'));
  // To the end: a repo, a worktree, a submodule, odd names. Then what ends early: no name, too long, no git.
  const files = [['a.py', 1], [`${wt}/a.py`, 1], [`${sub}/a.py`, 1], [`${root}//src/../*/./a "b"\\\n.py`, 1], [`${root}/*/[a]/gone.py`, 1], ['..', 0], ['x'.repeat(1999), 0], [`${BARE}/a.py`, 0]];
  const starts = { plain: d => `cd '${d}'`, link: () => `cd '${TMP}/shell/link'`, deleted: d => `cd '${d}'; rmdir '${d}'`, replaced: d => `cd '${d}'; rmdir '${d}'; mkdir '${d}'`,
    shut: d => `cd '${d}'; chmod 0 '${d}'`,
    'shut above': d => `mkdir '${d}/in'; cd '${d}/in'; chmod 0 '${d}'`, 'no PWD': d => `cd '${d}'; rmdir '${d}'; unset PWD`, 'odd PWD': d => `cd '${d}'; PWD='${d}/.'` };
  const envs = [{}, { LANG: 'en_US.UTF-8' }, { LC_ALL: 'en_US.UTF-8', OLDPWD: '/usr' }, { SHELLOPTS: 'noglob' }];
  let n = 0;
  for (const [start, go] of Object.entries(starts)) for (const env of envs) for (const [file, count] of start === 'plain' || env.LC_ALL ? files : files.slice(0, 1)) {
    const what = `${start} ${JSON.stringify(env)} ${JSON.stringify(file.slice(0, 200))}`, home = newHome(), d = path.join(TMP, 'starts', String(++n));
    fs.mkdirSync(d, { recursive: true });
    const r = spawnSync('/bin/bash', ['-c', `${go(d)}; exec /bin/bash '${hook}'`], { input: JSON.stringify(input('Edit', file, { cwd: root })), env: environ({ PULSE_HOME: home, ...env }), encoding: 'utf8', timeout: 30000 });
    if (start.startsWith('shut')) fs.chmodSync(d, 0o755);
    assert.deepStrictEqual([r.status, r.stdout], [0, ''], what);
    const [before, after] = ['before', 'after'].map(f => fs.readFileSync(`${out}.${f}`, 'utf8') + fs.readFileSync(`${out}.${f}.err`, 'utf8'));
    assert.match(before, /^fp=/m, what);
    assert.strictEqual(after, before, what);
    assert.strictEqual(logged(home).length, count, what);
  }
});

test('after logging, the tick-guard gets the path as it was given, in the folder the hook began in', () => {
  const root = repo('guard'), at = path.join(root, 'src');
  fs.mkdirSync(at);
  guarded(path.join(at, 'pulse home'));                                    // PULSE_HOME can be relative too
  for (const p of ['PLAN.md', '../PLAN.md', './/x/../PLAN.md', `${at}/PLAN.md`, `${root}/gone/PLAN.md`, `${BARE}/PLAN.md`]) {
    assert.strictEqual(run('pulse home', input('Edit', p, { cwd: at }), { cwd: at }).stdout, `tickguard|${p}|${at}`, p);
  }
  assert.deepStrictEqual(logged(path.join(at, 'pulse home')).map(l => l.file), ['src/PLAN.md', 'PLAN.md', 'src/PLAN.md', 'src/PLAN.md', 'gone/PLAN.md']);
});

test('a chat\'s folder that is not absolute counts from /, and never holds the hook up', () => {
  const root = repo('not absolute'), opts = { cwd: root, timeout: 5000 };
  for (const cwd of ['foo', 'src/x', '~/p']) {
    for (const there of [false, true]) {                                   // and when the folder the hook began in has one of that name
      if (there) fs.mkdirSync(path.join(root, cwd), { recursive: true });
      const { r, lines } = edit('a.py', { cwd }, opts);
      assert.deepStrictEqual([r.stdout, r.stderr, lines], ['', '', []], cwd);
    }
    const [l, ...more] = edit('a.py', { cwd: `${root.slice(1)}/${cwd}` }, opts).lines;
    assert.deepStrictEqual([l.key, l.file, more], [mapKey(root).key, `${cwd}/a.py`, []]);
  }
});

test('a PWD that is relative, or goes up from a link, leaves the tick-guard in the folder the hook began in', () => {
  const at = path.join(repo('odd PWD'), 'src'), file = path.join(repo('odd PWD edited'), 'PLAN.md'), link = path.join(TMP, 'odd PWD link');
  fs.mkdirSync(path.join(at, 'in'), { recursive: true });
  fs.symlinkSync(path.join(at, 'in'), link);
  for (const PWD of ['.', './', 'in/..', `${link}/..`]) {
    const home = guarded(newHome());
    assert.strictEqual(run(home, input('Edit', file), { cwd: at, env: { PWD } }).stdout, `tickguard|${file}|${at}`, PWD);
    assert.deepStrictEqual(logged(home).map(l => l.file), ['PLAN.md'], PWD);
  }
});

test('a fault in the logging, or a full disk, neither ends the hook nor reaches Claude', () => {
  const file = write(path.join(repo('faults'), 'PLAN.md')), last = `printf '%s\\n' "$line" >> "$log"`;
  const faults = { 'an unset variable': ['  local LC_ALL=C', '  : "$no_such_variable"; local LC_ALL=C'], 'words on both outputs': [last, `${last}; echo out; echo err >&2`],
    'a failed write': [last, `printf '%s\\n' "$line" 5< /dev/null >&5`] };       // 5 is open for reading only: like a full disk, the write itself fails
  for (const [name, [from, to]] of Object.entries(faults)) {
    const r = run(guarded(newHome()), input('Edit', file), { hook: changed('fault', from, to) });
    assert.deepStrictEqual([r.stdout, r.stderr], [`tickguard|${file}|${TMP}`, ''], name);
  }
});

test('20 hooks at once give 20 whole lines, the first of them making the folder', async () => {
  const root = repo('busy'), home = newHome(), long = 'x'.repeat(200);
  const codes = await Promise.all(Array.from({ length: 20 }, (_, i) => new Promise(done => {
    const child = spawn('/bin/bash', [HOOK], { env: environ({ PULSE_HOME: home }), stdio: ['pipe', 'ignore', 'ignore'], timeout: 30000 });
    child.on('close', done);
    child.stdin.end(JSON.stringify(input('Edit', write(path.join(root, long, `${i}.py`)), { tool_use_id: `toolu_${i}` })));
  })));
  assert.deepStrictEqual(codes, Array(20).fill(0));
  assert.deepStrictEqual(logged(home).map(l => `${l.id} ${l.file}`).sort(), Array.from({ length: 20 }, (_, i) => `toolu_${i} ${long}/${i}.py`).sort());
});

test('an event delivered twice is two lines with one id, for the reader to drop', () => {
  const home = newHome(), e = input('Edit', write(path.join(repo('twice'), 'a.py')));
  run(home, e); run(home, e);
  assert.deepStrictEqual(logged(home).map(l => [l.id, l.file]), [['toolu_1', 'a.py'], ['toolu_1', 'a.py']]);
});

test('the month is UTC\'s, on either side of midnight', () => {
  const file = write(path.join(repo('months'), 'a.py')), home = newHome(), text = fs.readFileSync(HOOK, 'utf8'), clock = /^ts=\$\(date -u .*\)$/m;
  assert.match(text, clock);
  for (const at of ['2026-12-31T23:59:59Z', '2027-01-01T00:00:00Z']) run(home, input('Edit', file), { hook: write(path.join(TMP, 'clock', 'pulse-hook'), text.replace(clock, `ts=${at}`)), env: { TZ: 'Asia/Tokyo' } });
  assert.deepStrictEqual(logged(home).map(l => [l.name, l.at]), [['edits-2026-12.jsonl', '2026-12-31T23:59:59Z'], ['edits-2027-01.jsonl', '2027-01-01T00:00:00Z']]);
});

test('input that is not JSON, or is empty, does nothing', () => {
  for (const text of ['', '\n', 'not json', '{"session_id":', '[]', '"text"', 'null']) {
    const home = newHome(), r = run(home, text);
    assert.strictEqual(r.stdout, '', text);
    assert.deepStrictEqual([logged(home), fs.readdirSync(path.join(home, 'state'))], [[], []], text);
  }
});

// ---------------------------------------------------------------- odd text: other encodings, exact limits, half an emoji
test('a name is cut at its last slash in every language setting', () => {
  // In Shift JIS the last byte of Å takes the byte after it along, and that is the slash.
  const root = repo('sjis'), at = path.join(root, 'café Å'), file = write(path.join(at, 'Å café Å.py'));
  for (const env of [{ LANG: 'ja_JP.SJIS' }, { LC_ALL: 'ja_JP.SJIS' }]) {
    assert.strictEqual(placed(file, file, {}, { env }).file, 'café Å/Å café Å.py');
    placed(`${at}/gone Å//./b.py`, path.join(at, 'gone Å', 'b.py'), {}, { env });
    assert.deepStrictEqual(edit('Å/b.py', { cwd: at }, { env }).lines.map(l => [l.key, l.file]), [[mapKey(root).key, 'café Å/Å/b.py']]);
    placed(write(path.join(repo('sjis repos', 'Å'), 'Å', 'a.py')), undefined, {}, { env });
    const home = guarded(newHome()), plan = path.join(at, 'PLAN.md');
    assert.strictEqual(run(home, input('Edit', plan), { cwd: at, env }).stdout, `tickguard|${plan}|${at}`);
  }
});

test('a line in keys counts up to 2,000 bytes exactly; one more and the file starts again', () => {
  const root = repo('exact line'), e = input('Edit', path.join(root, 'a.py')), mine = `${mapKey(root).key} ${root}\n`;
  const line = (n, c) => `${'0'.repeat(32)} /${'k'.repeat((n - 34) % Buffer.byteLength(c))}${c.repeat(Math.floor((n - 34) / Buffer.byteLength(c)))}`;
  for (const c of ['k', 'é']) for (const n of [1999, 2000, 2001]) {
    const long = line(n, c), ok = n <= 2000, what = `${n} bytes of ${c}`;
    assert.strictEqual(Buffer.byteLength(long), n);
    // With md5 giving nothing, only a key found in the file gives a line.
    for (const [text, found, after] of [[`${long}\n${mine}`, ok, ok ? `${long}\n${mine}` : null], [`${mine}${long}\n`, true, `${mine}${long}\n`], [long, false, ok ? long : null]]) {
      const home = newHome(), keys = write(path.join(home, 'map', 'keys'), text);
      run(home, e, { hook: noMd5(), env: { LANG: 'en_US.UTF-8' } });
      assert.deepStrictEqual(logged(home).map(l => l.key), found ? [mapKey(root).key] : [], what);
      assert.strictEqual(fs.existsSync(keys) ? fs.readFileSync(keys, 'utf8') : null, after, what);
    }
    const home = newHome(), keys = write(path.join(home, 'map', 'keys'), `${long}\n`);
    run(home, e);
    assert.strictEqual(fs.readFileSync(keys, 'utf8'), ok ? `${long}\n${mine}` : mine, what);
  }
});

test('a repo below somebody\'s .git folder: its worktree is its own, not the outer repo\'s', () => {
  const outer = repo('below'), { root, wt } = linked(path.join('below', '.git', 'things'));
  assert.match(fs.readFileSync(path.join(wt, '.git'), 'utf8'), /\/\.git\/things\/.*\/\.git\/worktrees\//);
  assert.strictEqual(placed(write(path.join(root, 'src', 'a.py'))).wt, '');
  assert.strictEqual(placed(write(path.join(wt, 'src', 'a.py'))).wt, 'shop-wt-side');
  assert.strictEqual(mapKey(wt).root, root);
  // By hand: from outside, further down, and where the outer part looks like git's own records.
  const inner = at => { const d = path.join(outer, '.git', at, 'shop'); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
  let n = 0;
  for (const [at, tail] of [['a', 'worktrees/w'], ['a/.git/b', 'worktrees/w'], ['worktrees/x', 'worktrees/w'], ['modules/x', 'worktrees/w'], ['a', 'modules/m'], ['a', '']]) {
    const dir = path.join(TMP, 'below side', String(++n));
    write(path.join(dir, '.git'), `gitdir: ${inner(at)}/.git/${tail}\n`);
    placed(write(path.join(dir, 'a.py')));
  }
});

// `raw` goes in as it is where the event says @@: JSON.stringify would write some of these another way.
const send = (home, e, raw, opts) => run(home, JSON.stringify(e).split('@@').join(raw), opts);
const state = (home, chat = 'chat-1') => JSON.parse(fs.readFileSync(path.join(home, 'state', `${chat}.json`), 'utf8'));
// What a JSON text means once it is written as UTF-8: half an emoji becomes U+FFFD, as in a file node writes.
const meant = raw => Buffer.from(JSON.parse(`"${raw}"`)).toString();
const HALF = '\\ud83d';

test('half an emoji becomes U+FFFD, and everything around it comes through untouched', () => {
  const root = repo('halves');
  const cases = { '\\ud83d': '\ufffd', '\\uD83D': '\ufffd', '\\uDbFf': '\ufffd', '\\udc00': '\ufffd', '\\ud83dx': '\ufffdx', '\\ud83d\\u0041': '\ufffdA', '\\ud83d\\\\udc00': '\ufffd\\udc00', '\\ud83d \\ude00': '\ufffd \ufffd',
    '\\ud83d\\ude00': '😀', '\\uD83D\\uDE00': '😀', '\\udbff\\uDFFF': '\u{10ffff}', '😀': '😀', '\\\\ud800': '\\ud800', '\\\\\\ud800': '\\\ufffd', '\\\\\\\\ud800': '\\\\ud800', '\\\\\\\\\\ud800': '\\\\\ufffd',
    '\\\\ud83d\\\\ude00': '\\ud83d\\ude00', '\\\\\\ud83d\\ude00': '\\😀', '\\ud800\\ud800\\udc00': '\ufffd\u{10000}', '\\ud800\\udc00\\ud800': '\u{10000}\ufffd', '\\ud800\\ud801\\udbff': '\ufffd\ufffd\ufffd',
    '\\uDA00': '\ufffd', '\\uDB00': '\ufffd', '\\uDA00\\uDC00': '\u{90000}', '\\uDB00\\uDFFF': '\u{d03ff}', '\\ud900 \\uda00': '\ufffd \ufffd', '\\ud900\\udd00 \\uda00\\udf00': '\u{50100} \u{90300}',
    '\\ude00\\ud83d': '\ufffd\ufffd', '\\ud7ff\\ue000': '\ud7ff\ue000', '\\ud83d\\n\\t\\"': '\ufffd\n\t"', 'é \\u00e9 \\ufffd': 'é é \ufffd', 'uud83d ud83d': 'uud83d ud83d' };
  for (const [raw, want] of Object.entries(cases)) {
    assert.strictEqual(meant(raw), want, raw);
    // By itself, and beside a half, so that the text is cleaned in any case.
    for (const new_string of ['fine', HALF]) {
      const home = newHome(), e = input('Edit', `${root}/@@/a@@.py`), file = `${root}/${want}/a${want}.py`;
      e.tool_input.new_string = '%%';
      const r = run(home, JSON.stringify(e).split('@@').join(raw).replace('%%', new_string)), what = `${raw} beside ${new_string}`;
      assert.deepStrictEqual(logged(home).map(({ key, id, chat, tool, wt, file }) => ({ key, id, chat, tool, wt, file })),
        [{ key: mapKey(file).key, id: 'toolu_1', chat: 'chat-1', tool: 'Edit', wt: '', file: path.relative(root, file) }], what);
      assert.strictEqual(state(home).cwd, TMP, what);
      assert.strictEqual(r.stdout + r.stderr, '', what);
    }
  }
  for (const env of [{ LANG: 'ja_JP.SJIS' }, { LC_ALL: 'ja_JP.SJIS' }]) {   // in Shift JIS, Å would take the backslash after it along
    const home = newHome();
    send(home, input('Edit', `${root}/Å@@.py`), `${HALF} Å\\ud83d\\ude00 Å\\\\ud800`, { env });
    assert.deepStrictEqual(logged(home).map(l => l.file), ['Å\ufffd Å😀 Å\\ud800.py'], JSON.stringify(env));
  }
  const home = newHome();                                                  // the bytes themselves: the same as a rebuild from the saved chats writes
  send(home, input('Edit', `${root}/a@@.py`), HALF);
  const dir = path.join(home, 'map', mapKey(root).key);
  assert.ok(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])).includes(Buffer.from([0x61, 0xef, 0xbf, 0xbd, 0x2e, 0x70, 0x79])));
});

test('half an emoji in the text of an edit, or in an id, leaves the line and the state as for any other', () => {
  const file = write(path.join(repo('half text'), 'PLAN.md'));
  for (const extra of [{ tool_input: { file_path: file, old_string: '@@', new_string: 'a@@b@@' } }, { tool_input: { file_path: file, content: '@@' }, tool_name: 'Write' }, { tool_response: { '@@': ['@@'] } }]) {
    const home = guarded(newHome());
    assert.strictEqual(send(home, input('Edit', file, extra), HALF).stdout, `tickguard|${file}|${TMP}`);
    assert.deepStrictEqual(logged(home).map(l => [l.key, l.id, l.chat, l.file]), [[mapKey(file).key, 'toolu_1', 'chat-1', 'PLAN.md']]);
    assert.deepStrictEqual([state(home).session_id, state(home).cwd], ['chat-1', TMP]);
  }
  const home = newHome();
  send(home, input('Edit', file, { tool_use_id: 't@@', session_id: 'c@@' }), HALF);
  assert.deepStrictEqual(logged(home).map(l => [l.id, l.chat, l.file]), [['t\ufffd', 'c\ufffd', 'PLAN.md']]);
  assert.strictEqual(state(home, 'c\ufffd').session_id, 'c\ufffd');
});

test('an input written over several lines is mended on each of them', () => {
  const file = write(path.join(repo('half lines'), 'a.py')), home = newHome();
  const e = input('Edit', file, { tool_use_id: 't@@', cwd: `${TMP}/@@`, tool_input: { old_string: '@@', file_path: file, new_string: 'plain' } });
  run(home, JSON.stringify(e, null, 2).split('@@').join(`${HALF} \\ud83d\\ude00 \\\\ud800`));
  assert.deepStrictEqual(logged(home).map(l => [l.id, l.file]), [['t\ufffd 😀 \\ud800', 'a.py']]);
  assert.strictEqual(state(home).cwd, `${TMP}/\ufffd 😀 \\ud800`);
});

test('half an emoji in any other event: the chat\'s state gets the text', () => {
  const event = (hook_event_name, extra) => ({ hook_event_name, session_id: 'chat-1', transcript_path: '', cwd: TMP, ...extra });
  const raw = `${HALF} \\ud83d\\ude00 \\\\ud800`, text = '\ufffd 😀 \\ud800';
  const after = (e, before) => { const home = newHome(); if (before) write(path.join(home, 'state', 'chat-1.json'), JSON.stringify(before)); const r = send(home, e, raw), s = state(home); assert.strictEqual(r.stderr, ''); return { r, s }; };
  const prompt = after(event('UserPromptSubmit', { prompt: 'hi @@' })).s;
  assert.deepStrictEqual([prompt.first_prompt, prompt.last_prompt, prompt.turns], [`hi ${text}`, `hi ${text}`, 1]);
  const todos = [{ content: 'one @@', status: 'completed', activeForm: 'x' }, { content: 'two', status: 'in_progress', activeForm: 'doing @@' }];
  const list = after(event('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos } })).s;
  assert.deepStrictEqual([list.checklist.map(t => t.text), list.now, list.overall], [[`one ${text}`, 'two'], `doing ${text}`, 75]);
  const ask = after(event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'which @@?' }] } })).s;
  assert.deepStrictEqual([ask.waiting_on_you.kind, ask.waiting_on_you.text, ask.health.state], ['ask', `which ${text}?`, 'needs_you']);
  const note = after(event('Notification', { notification_type: 'permission_prompt', message: 'run @@' })).s;
  assert.deepStrictEqual([note.waiting_on_you.kind, note.waiting_on_you.text], ['permission', `run ${text}`]);
  // Stop asks the input whether it is already going on because of a nudge.
  for (const active of [false, true]) {
    const { r, s } = after(event('Stop', { stop_hook_active: active, last_assistant_message: '@@' }), { plan_behind: true, stats: { edits: 1 }, health: { state: 'active' } });
    assert.deepStrictEqual([/looks behind/.test(r.stdout), 'nudged_at' in s], [!active, !active]);
  }
  for (const [name, ok] of [['SessionStart', s => s.ended === false], ['PreCompact', s => s.compactions === 1], ['SessionEnd', s => s.ended === true]]) assert.ok(ok(after(event(name, { extra: '@@' })).s), name);
});

// The delete character is legal as it is in JSON. bash 3.2 puts a mark of its own, 0x01, before it, and before a space on
// the way through "$@". In Shift JIS the last byte of each of these letters, but é, takes that mark along, so it stays in the
// text; é does that in Big5 and EUC, the dash in GBK. The result in C is right: bash looks at single bytes there.
const SJIS = [{ LANG: 'ja_JP.SJIS' }, { LC_ALL: 'ja_JP.SJIS' }], TAKERS = ['Å', 'ß', 'Ё', '—', '🛒', 'é'];
const EASTERN = [...SJIS, { LANG: 'zh_CN.GBK' }, { LANG: 'zh_TW.Big5' }, { LC_ALL: 'ko_KR.eucKR' }];
// Without these settings bash works as in C, and the tests below would pass whatever the scripts do.
const installed = envs => { for (const env of envs) assert.notStrictEqual(spawnSync('/usr/bin/locale', ['charmap'], { env, encoding: 'utf8' }).stdout, 'US-ASCII\n', `this machine has no locale ${env.LC_ALL || env.LANG}, so this test can prove nothing (macOS has it)`); };
const DELS = TAKERS.map(c => `${c}\x7f`).join(' '), ESCAPED = TAKERS.map(c => `${c}\\u007f${c}\\u0001`).join(' ');
const SPACED = TAKERS.map(c => `${c} ${c}`).join(' ');

test('in Shift JIS, a delete character or a space in a path, an id or an edit\'s text leaves the line as in C', () => {
  installed(SJIS);
  const root = repo('sjis delete');
  for (const env of SJIS) for (const raw of [...TAKERS.map(c => `${c}\x7f`), DELS, ESCAPED, SPACED, 'Å']) {
    const what = JSON.stringify([env, raw]), want = meant(raw), at = path.join(root, want);
    // The path, the ids and the folder; then the edit's text alone.
    let home = newHome();
    send(home, input('Edit', `${root}/@@/a@@`, { cwd: `${root}/@@`, session_id: 'c@@', tool_use_id: 't@@' }), raw, { env });
    assert.deepStrictEqual(logged(home).map(l => l.file), [`${want}/a${want}`], what);
    if (raw.length < 9) assert.deepStrictEqual(logged(home).map(l => [l.id, l.chat]), [[`t${want}`, `c${want}`]], what);
    assert.deepStrictEqual([state(home, `c${want}`).session_id, state(home, `c${want}`).cwd], [`c${want}`, at], what);
    home = guarded(newHome());
    const file = path.join(root, 'PLAN.md');
    assert.strictEqual(send(home, input('Edit', file, { tool_input: { file_path: file, old_string: '@@', new_string: 'a@@b' } }), raw, { env }).stdout, `tickguard|${file}|${TMP}`, what);
    assert.deepStrictEqual([logged(home).map(l => l.file), state(home).cwd], [['PLAN.md'], TMP], what);
  }
});

test('in Shift JIS, a delete character or a space in any event leaves the chat\'s state as in C', () => {
  installed(EASTERN);
  const event = (hook_event_name, extra) => ({ hook_event_name, session_id: 'chat-1', transcript_path: '', cwd: `${TMP}/@@`, ...extra });
  const todos = [{ content: 'one @@', status: 'completed' }, { content: 'two', status: 'in_progress', activeForm: 'doing @@' }];
  const chat = raw => write(path.join(TMP, 'sjis chat.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'said @@' }] } }).split('@@').join(raw) + '\n');
  // Each event, and what it is for.
  const events = [
    [event('SessionStart', { source: '@@' }), s => s.ended, () => false],
    [event('UserPromptSubmit', { prompt: 'hi @@' }), s => [s.first_prompt, s.last_prompt, s.turns], t => [`hi ${t}`, `hi ${t}`, 1]],
    [event('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'which @@' }] } }), s => [s.waiting_on_you.text, s.health.state], t => [`which ${t}`, 'needs_you']],
    [event('PostToolUse', { tool_name: 'AskUserQuestion', tool_response: '@@' }), s => [s.health.state, s.waiting_on_you], () => ['active', null], { health: { state: 'needs_you' }, waiting_on_you: { kind: 'ask' } }],
    [event('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos } }), s => [s.checklist.map(t => t.text), s.now, s.overall], t => [[`one ${t}`, 'two'], `doing ${t}`, 75]],
    [event('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/@@' } }), s => s.cwd, t => `${TMP}/${t}`],
    [event('Notification', { notification_type: 'permission_prompt', message: 'run @@' }), s => [s.waiting_on_you.kind, s.waiting_on_you.text], t => ['permission', `run ${t}`]],
    [event('Stop', { last_assistant_message: '@@', transcript_path: path.join(TMP, 'sjis chat.jsonl') }), s => [s.replies, s.last_text], t => [1, `said ${t}`]],
    [event('PreCompact', { custom_instructions: '@@' }), s => s.compactions, () => 1],
    [event('SessionEnd', { reason: '@@' }), s => s.ended, () => true],
  ];
  const after = (e, raw, before, env) => {
    const home = newHome();
    if (before) write(path.join(home, 'state', 'chat-1.json'), JSON.stringify(before));
    const r = send(home, e, raw, { env });
    return { s: state(home), rest: [r.stdout + r.stderr, JSON.stringify(state(home)).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g, 'T')] };
  };
  for (const raw of [DELS, ESCAPED, SPACED]) {
    chat(raw);
    for (const [e, get, want, before] of events) {
      const right = after(e, raw, before, { LC_ALL: 'C' }), what = `${e.hook_event_name} ${e.tool_name || ''} ${JSON.stringify(raw)}`;
      assert.deepStrictEqual(get(right.s), want(meant(raw)), what);
      for (const env of raw === SPACED ? EASTERN : SJIS) assert.deepStrictEqual(after(e, raw, before, env).rest, right.rest, `${what} ${JSON.stringify(env)}`);
    }
  }
  // JSON forbids the raw character below, so the whole event is refused, as in C.
  for (const env of [{ LC_ALL: 'C' }, ...SJIS]) for (const c of TAKERS) {
    const home = newHome();
    assert.strictEqual(send(home, input('Edit', `${TMP}/a@@`), `${c}\x01`, { env }).stdout, '');
    assert.deepStrictEqual([logged(home), fs.readdirSync(path.join(home, 'state'))], [[], []], JSON.stringify([env, c]));
  }
});

test('in Shift JIS, a goal and phases with a delete character or a space are saved as they are', () => {
  installed(EASTERN);
  const goal = (home, env, ...args) => spawnSync('/bin/bash', [path.join(REPO, 'bin', 'pulse-goal'), '--session', 'chat-1', ...args], { env: environ({ PULSE_HOME: home, ...env }), cwd: TMP, encoding: 'utf8', timeout: 30000 });
  for (const env of EASTERN) {
    const home = newHome(), text = meant(ESCAPED);
    write(path.join(home, 'state', 'chat-1.json'), '{"session_id":"chat-1"}');
    for (const [cmd, get] of [['goal', s => s.goal], ['phases', s => s.phases[0].name]]) for (const t of [DELS, text, 'Å b', '— é " 日本']) {
      const r = goal(home, env, cmd, 'x', t);
      assert.deepStrictEqual([r.status, r.stderr, get(state(home))], [0, '', `x ${t}`], JSON.stringify([env, cmd, t]));
    }
  }
});

test('pulse-goal finds the chat of a folder with any letters in its name, whatever the language setting', () => {
  // The names Claude Code gives them: a dash for each UTF-16 unit, so two for an emoji.
  const names = { '日本': '--', 'проект': '------', 'a—b': 'a-b', 'x🛒y': 'x--y', '5m²': '5m-', 'é_Zz.09 b': '--Zz-09-b' };
  const envs = [{ LC_ALL: 'en_US.UTF-8' }, { LANG: 'en_US.UTF-8' }, {}, { LC_ALL: 'C' }, { LC_ALL: 'ja_JP.SJIS' }], wrong = [];
  installed(envs.filter(env => /\./.test(Object.values(env))));
  for (const [name, dashed] of Object.entries(names)) {
    assert.strictEqual(name.replace(/[^a-zA-Z0-9]/g, '-'), dashed);
    const home = newHome(), HOME = path.join(home, 'home'), cwd = path.join(TMP, 'goal in', name);
    fs.mkdirSync(cwd, { recursive: true });
    write(path.join(HOME, '.claude', 'projects', `${TMP.replace(/[^a-zA-Z0-9]/g, '-')}-goal-in-${dashed}`, 'chat-1.jsonl'));
    write(path.join(home, 'state', 'chat-1.json'), '{"session_id":"chat-1"}');
    for (const env of envs) {
      const r = spawnSync('/bin/bash', [path.join(REPO, 'bin', 'pulse-goal')], { env: environ({ PULSE_HOME: home, HOME, ...env }), cwd, encoding: 'utf8', timeout: 30000 });
      if (r.status !== 0 || r.stderr || !r.stdout.includes('session: chat-1')) wrong.push(`${name} ${JSON.stringify(env)}: exit ${r.status}`);
    }
  }
  assert.deepStrictEqual(wrong, []);
});

test('what the hook and pulse-goal start gets the language setting they were started with', () => {
  // A copy that takes a stand-in for the menu bar app: nothing real is started.
  const text = fs.readFileSync(HOOK, 'utf8'), bar = ['! pgrep -x SwiftBar >/dev/null 2>&1', 'open -g "$app"', 'for app in /Applications/SwiftBar.app'];
  for (const b of bar) assert.strictEqual(text.split(b).length, 2, b);
  const hook = write(path.join(TMP, 'lang', 'pulse-hook'), text.replace(bar[0], 'true').replace(bar[1], '"$PULSE_HOME/bin/open" -g "$app"').replace(bar[2], 'for app in'));
  const wait = f => { for (let i = 0; i < 200 && !(fs.existsSync(f) && fs.readFileSync(f, 'utf8').endsWith('\n')); i++) spawnSync('/bin/sleep', ['0.05']); return fs.readFileSync(f, 'utf8'); };
  for (const [env, want] of [[{ LANG: 'ja_JP.SJIS', lc: 'mine' }, 'none ja_JP.SJIS mine'], [{ LC_ALL: 'en_US.UTF-8' }, 'en_US.UTF-8 none none'], [{ LC_ALL: '' }, ' none none']]) {
    const home = newHome(), HOME = path.join(home, 'home'), tp = write(path.join(home, 'chat.jsonl'), '\n'), seen = n => path.join(home, `seen-${n}`);
    fs.mkdirSync(path.join(HOME, 'Applications', 'SwiftBar.app'), { recursive: true });
    for (const n of ['pulse-dash', 'open', 'pulse-plan', 'pulse-notify', 'pulse-analyze']) fs.chmodSync(write(path.join(home, 'bin', n), `#!/bin/bash\necho "\${LC_ALL-none} \${LANG-none} \${lc-none}|\${PULSE_NESTED-none}|$*|$#" > '${seen(n)}'\n`), 0o755);
    const go = e => run(home, { session_id: 'chat-1', transcript_path: tp, cwd: TMP, ...e }, { hook, env: { HOME, PULSE_MENUBAR_OFF: '', ...env } });
    // What each is given too, and that only the analyser is told it is Pulse's own.
    const check = (n, args, nested = 'none') => { assert.strictEqual(wait(seen(n)), `${want}|${nested}|${args.join(' ')}|${args.length}\n`, n); fs.rmSync(seen(n)); };
    go({ hook_event_name: 'SessionStart' });
    check('pulse-dash', ['start']); check('open', ['-g', path.join(HOME, 'Applications', 'SwiftBar.app')]); check('pulse-plan', ['context', TMP]);
    go({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: `${TMP}/PLAN.md` } });
    go({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'x' });
    go({ hook_event_name: 'Stop' });
    check('pulse-plan', ['tickguard', `${TMP}/PLAN.md`]); check('pulse-analyze', ['chat-1', tp], '1');
    assert.ok(wait(seen('pulse-notify')).startsWith(`${want}|none|--key chat-1:`));
    // pulse-goal runs the pulse-plan beside it.
    fs.copyFileSync(path.join(REPO, 'bin', 'pulse-goal'), path.join(home, 'bin', 'pulse-goal'));
    const cwd = path.join(home, 'two  words');
    fs.mkdirSync(cwd);
    spawnSync('/bin/bash', [path.join(home, 'bin', 'pulse-goal'), '--session', 'chat-1', 'plan'], { env: environ({ PULSE_HOME: home, ...env }), cwd, timeout: 30000 });
    check('pulse-plan', ['show', cwd]);
  }
});

test('megabytes with half an emoji take no seconds, and broken input still does nothing', () => {
  const file = write(path.join(repo('half big'), 'a.py'));
  for (const text of ['a line, é and 日本\\n'.repeat(1e5) + HALF, HALF.repeat(3e5), '\\\\'.repeat(1e6) + HALF]) {
    const home = newHome();
    send(home, input('Write', file, { tool_input: { file_path: file, content: '@@' } }), text, { timeout: 5000 });
    assert.deepStrictEqual(logged(home).map(l => l.file), ['a.py']);
    assert.strictEqual(state(home).cwd, TMP);
  }
  const good = JSON.stringify(input('Edit', file, { x: '@@' }));
  for (const text of [HALF, `not json ${HALF}`, good.replace('@@', HALF).slice(0, -1), good.replace('@@', '\\ud8zz'), good.replace('@@', '\\ud83'), good.replace('@@', '\\\\\\'), `["${HALF}"]`, `"${HALF}"`, `{"x":"${HALF}"}`]) {
    const home = newHome(), r = run(home, text);
    assert.strictEqual(r.stdout, '', text);
    assert.deepStrictEqual([logged(home), fs.readdirSync(path.join(home, 'state'))], [[], []], text);
  }
});

test('with no ~/.claude yet, the log goes under it', () => {
  const HOME = path.join(TMP, 'new-home'), file = write(path.join(repo('first'), 'a.py'));
  fs.mkdirSync(HOME);
  const env = environ({ HOME });
  assert.strictEqual(spawnSync('/bin/bash', [HOOK], { input: JSON.stringify(input('Edit', file)), env, cwd: TMP, timeout: 30000 }).status, 0);
  assert.strictEqual(logged(path.join(HOME, '.claude', 'pulse'))[0].file, 'a.py');
});

test('a relative PULSE_HOME means the same folder for the log as for the state', () => {
  const file = write(path.join(repo('rel home'), 'a.py'));
  run('rel-pulse', input('Edit', file));
  assert.ok(fs.existsSync(path.join(TMP, 'rel-pulse', 'state', 'chat-1.json')));
  assert.strictEqual(logged(path.join(TMP, 'rel-pulse')).length, 1);
});

test('the tick-guard still gets the path, and its words are all the hook prints', () => {
  const home = newHome(), root = repo('guard "it"'), stub = path.join(home, 'bin', 'pulse-plan');
  write(stub, '#!/bin/bash\nprintf "%s in %s" "$*" "$PWD"\n');
  fs.chmodSync(stub, 0o755);
  for (const p of [path.join(root, 'PLAN.md'), path.join(root, 'new\nline', 'TODO.md'), 'PLAN.md']) assert.strictEqual(run(home, input('Edit', p)).stdout, `tickguard ${p} in ${TMP}`);
  assert.strictEqual(run(home, input('Edit', path.join(root, 'a.md'))).stdout, '');
  assert.strictEqual(run(home, input('Read', path.join(root, 'PLAN.md'))).stdout, '');
  write(path.join(home, 'verify.off'));
  assert.strictEqual(run(home, input('Edit', path.join(root, 'PLAN.md'))).stdout, '');
});

// ---------------------------------------------------------------- install.sh --hooks-only
const OURS = '~/.claude/pulse/bin/pulse-hook', ours = matcher => ({ hooks: [{ type: 'command', command: OURS }], ...(matcher ? { matcher } : {}) });
// Never the real home: each run has a new one. Any other argument would start a dashboard, so only refusals are tried.
function install(settings, ...args) {
  const home = fs.mkdtempSync(path.join(TMP, 'install-')), dir = path.join(home, '.claude'), file = path.join(dir, 'settings.json');
  if (settings !== undefined) write(file, typeof settings === 'string' ? settings : JSON.stringify(settings));
  const again = (...a) => spawnSync('/bin/bash', [path.join(REPO, 'install.sh'), ...(a.length ? a : ['--hooks-only'])], { env: environ({ HOME: home }), cwd: home, encoding: 'utf8', timeout: 30000 });
  return { r: again(...args), again, dir, text: () => fs.readFileSync(file, 'utf8'), json: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    backups: () => fs.readdirSync(dir).filter(f => f.startsWith('settings.json.pulse-backup.')).map(f => fs.readFileSync(path.join(dir, f), 'utf8')) };
}
const editors = s => ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].map(t => s.hooks.PostToolUse.filter(g => g.hooks.some(h => h.command === OURS) && g.matcher.split('|').includes(t)).length);

test('over an older install, each edit tool ends up with one entry, however often it runs', () => {
  const old = { model: 'x', statusLine: { type: 'command', command: 'mine' }, hooks: { PostToolUse: [ours('TodoWrite'), ours('Edit|Write|MultiEdit')], Stop: [ours()] } };
  const i = install(old);
  assert.strictEqual(i.r.status, 0, i.r.stderr);
  const s = i.json();
  assert.deepStrictEqual(editors(s), [1, 1, 1, 1]);
  assert.deepStrictEqual(s.hooks.PostToolUse.slice(0, 2), old.hooks.PostToolUse);
  assert.deepStrictEqual([s.model, s.statusLine, s.hooks.Stop, s.hooks.PreToolUse], ['x', old.statusLine, old.hooks.Stop, [ours('AskUserQuestion')]]);
  assert.deepStrictEqual(i.backups().map(b => JSON.parse(b)), [old]);
  assert.strictEqual(i.again().status, 0);
  assert.deepStrictEqual(i.json(), s);
});

test('other people\'s hooks stay as they are', () => {
  const theirs = [{ matcher: 'NotebookEdit', hooks: [{ type: 'command', command: 'lint' }] }, { matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command: 'format', timeout: 5 }] }];
  const s = install({ hooks: { PostToolUse: theirs, SubagentStop: theirs } }).json();
  assert.deepStrictEqual([s.hooks.PostToolUse.slice(0, 2), s.hooks.SubagentStop], [theirs, theirs]);
  assert.deepStrictEqual(editors(s), [1, 1, 1, 1]);
});

test('settings that are missing or empty are filled in; ones that are not valid are left alone', () => {
  for (const s of [undefined, '', ' \n', '{}']) {
    const i = install(s);
    assert.strictEqual(i.r.status, 0, i.r.stderr);
    assert.deepStrictEqual(editors(i.json()), [1, 1, 1, 1], JSON.stringify(s));
  }
  for (const s of ['{"hooks":', '{"hooks":{}', 'not json', '[]', '{}{}', '{"hooks":[]}', '{ "a": 1, }']) {
    const i = install(s);
    assert.notStrictEqual(i.r.status, 0, s);
    assert.strictEqual(i.text(), s);
  }
});

test('--hooks-only links, copies and starts nothing; any other argument is refused', () => {
  const i = install({});
  assert.deepStrictEqual(fs.readdirSync(i.dir).filter(f => !f.startsWith('settings.json')), []);
  assert.strictEqual('statusLine' in i.json(), false);
  for (const args of [['--hook-only'], ['--hooks-only', 'x'], ['--help']]) {
    const bad = install('{}', ...args);
    assert.strictEqual(bad.r.status, 2, args.join(' '));
    assert.deepStrictEqual([fs.readdirSync(bad.dir), bad.text()], [['settings.json'], '{}']);
  }
});
