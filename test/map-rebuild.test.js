'use strict';
// rebuildEdits in lib/map.js: the project map's edit log, made again from Claude Code's transcripts.
// bin/pulse-hook is the referee for the line: the same edits go through both.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'bin', 'pulse-hook'), MAP = path.join(__dirname, '..', 'lib', 'map.js');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-map-rebuild-')));   // no git above it
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const { mapKey } = require(MAP);

const write = (p, text = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
const repo = (...at) => { const d = path.join(TMP, ...at); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const environ = extra => ({ PATH: process.env.PATH, HOME: path.join(TMP, 'home'), PULSE_MENUBAR_OFF: '1', PULSE_AUTOPLAN: 'off', ...extra });
let made = 0;
const fresh = () => { const dir = path.join(TMP, 'runs', String(++made)); return { home: path.join(dir, 'pulse'), chats: path.join(dir, 'chats') }; };

// In a node of its own, so that a pipe that holds it up fails the test and not the whole run.
function rebuild({ home, chats }, since) {
  const r = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(MAP)}).rebuildEdits(${since === undefined ? '' : since})))`],
    { env: environ({ PULSE_HOME: home, PULSE_TRANSCRIPTS: chats }), cwd: TMP, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, String(r.error || r.stderr));
  return JSON.parse(r.stdout);
}
// Every edit log of a Pulse home: { 'key/name': text }.
function logs(home) {
  const map = path.join(home, 'map'), out = {};
  if (fs.existsSync(map)) for (const key of fs.readdirSync(map)) if (key !== 'keys') for (const f of fs.readdirSync(path.join(map, key))) {
    if (f.startsWith('edits-')) out[`${key}/${f}`] = fs.readFileSync(path.join(map, key, f), 'utf8');
  }
  return out;
}
const lines = home => Object.values(logs(home)).flatMap(t => { assert.ok(t.endsWith('\n'), 'whole lines only'); return t.slice(0, -1).split('\n').map(l => JSON.parse(l)); });
const ids = home => lines(home).map(l => l.id).sort();

const AT = '2026-03-04T05:06:07.890Z';
const call = (id, file, { tool = 'Edit', ...extra } = {}) => ({ type: 'assistant', timestamp: AT, cwd: TMP, sessionId: 'chat-1',
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name: tool, input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: file } }] }, ...extra });
const result = (id, { block, ...extra } = {}) => ({ type: 'user', timestamp: AT, cwd: TMP, sessionId: 'chat-1',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...block }] }, ...extra });
const both = (id, file, extra) => [call(id, file, extra), result(id)];
const jsonl = records => records.map(r => (typeof r === 'string' ? r : JSON.stringify(r)) + '\n').join('');
const chat = (chats, name, records) => write(path.join(chats, name), jsonl(records));

// Each edit is what the hook gets: { tool_name, tool_input, tool_use_id, session_id, cwd }.
function same(edits) {
  const live = fresh(), old = fresh(), given = edits.map((e, i) => ({ session_id: 'chat-1', cwd: TMP, tool_name: 'Edit', tool_use_id: `toolu_${i}`, ...e }));
  for (const e of given) {
    const r = spawnSync('/bin/bash', [HOOK], { input: JSON.stringify({ hook_event_name: 'PostToolUse', transcript_path: '', ...e }), env: environ({ PULSE_HOME: live.home }), cwd: TMP, encoding: 'utf8', timeout: 30000 });
    assert.strictEqual(r.status, 0, r.stderr);
  }
  chat(old.chats, 'slug/one.jsonl', given.flatMap(e => {
    const at = { timestamp: AT, cwd: e.cwd, sessionId: e.session_id };
    return [{ ...at, type: 'assistant', message: { content: [{ type: 'tool_use', id: e.tool_use_id, name: e.tool_name, input: e.tool_input }] } }, { ...at, ...result(e.tool_use_id), cwd: e.cwd, sessionId: e.session_id }];
  }));
  assert.deepStrictEqual(rebuild(old), { done: 1, total: 1 });
  // As text, by project; only the time, and the month in the name, may differ.
  const bare = home => { const out = {}; for (const [f, t] of Object.entries(logs(home))) { const k = f.split('/')[0]; out[k] = (out[k] || []).concat(t.replace(/"at":"[^"]*"/g, '"at":""').split('\n').filter(Boolean)); } return out; };
  const want = bare(live.home), got = bare(old.home);
  assert.deepStrictEqual(got, want);
  return Object.values(got).flat();
}
const at = (file, extra) => ({ tool_input: { file_path: file }, ...extra });

test('the line is the hook\'s, whatever is in a name', () => {
  const ODD = ['two words', ' spaces around ', `it's "quoted"`, 'back\\slash', 'new\nline', 'newline last\n', '$(touch pwned) `id` *', '%s%d%n', '-n', 'ünï-日本', '🛒', 'tab\tbell\x07\b\f', 'del\x7f', '\\u0041 \\n', 'a|b\x1fc'];
  const root = repo('odd'), edits = ODD.flatMap(n => [at(write(path.join(root, 'src', n))), at(path.join(root, n, 'gone.py')), at(write(path.join(repo('odd repos', n), 'a.py')))]);
  assert.strictEqual(same(edits).length, edits.length);
});

test('the line is the hook\'s for odd ids, chats, tools and paths', () => {
  const root = repo('plain'), file = write(path.join(root, 'src', 'a.py'));
  const ID = ['x'.repeat(64), 'a"b\\c\nd', '%s $(id) é', 'é'.repeat(32), 'nul\0', 'del\x7f'];
  const kept = [...ID.map(id => at(file, { tool_use_id: id })), ...[...ID, 'x'.repeat(65), 'é'.repeat(33), 7].map(s => at(file, { session_id: s })),
    ...['Write', 'MultiEdit', 'NotebookEdit'].map(t => at(file, { tool_name: t })), { tool_input: { notebook_path: file } }, { tool_input: { file_path: null, notebook_path: file } }, { tool_input: { file_path: false, notebook_path: file } },
    at('src/a.py', { cwd: root }), at('../src/./a.py', { cwd: path.join(root, 'src') }), at(`${root}/gone/../b.py`), at(`${root}//src/.//b.py`), at(`${root}/a\0b.py`), at('a.py', { cwd: `${root.slice(1)}/src` })];
  assert.strictEqual(same(kept).length, kept.length);
  const none = [undefined, null, '', 7, true, ['a'], { a: 1 }, `${root}/src/`, `${root}/src/.`, `${root}/src/x/..`, '.', '..'].map(p => at(p, { cwd: root }));
  none.push(...[undefined, null, 'text', 7, [], { file_path: '', notebook_path: file }, { file_path: 7, notebook_path: file }].map(t => ({ tool_input: t })),
    ...['Read', 'Bash', 'edit', 'Editor', null, 7, ['Edit']].map(t => at(file, { tool_name: t })), at(path.join(TMP, 'no git', 'a.py')), at('a.py', { cwd: 'src' }));
  assert.strictEqual(same([at(file), ...none, at(file)]).length, 2);
});

test('the line is the hook\'s at the limits: 511 bytes a line, 2,000 a path', () => {
  const root = repo('long'), dir = path.join(root, 'd'.repeat(200)), short = same([at(path.join(dir, 'f'))])[0], room = 510 - Buffer.byteLength(short) - '2026-03-04T05:06:07Z'.length;
  const names = [room, room + 1, room + 2].map(n => 'f'.repeat(n + 1)).concat('é'.repeat(120), '\x01'.repeat(50));
  const got = names.map(n => JSON.parse(same([at(path.join(dir, n))])[0]).file);
  assert.deepStrictEqual(got, [`${'d'.repeat(200)}/${names[0]}`, null, null, null, null]);
  const wide = [2000, 2001].map(n => at(`${root}/${'x'.repeat(n - Buffer.byteLength(root) - 1)}`)), rel = [2000, 2001].map(n => at('é'.repeat(500) + 'x'.repeat(n - 1001 - Buffer.byteLength(root)), { cwd: root }));
  assert.strictEqual(same([...wide, ...rel]).length, 2);
  const wt = path.join(TMP, 'long side');   // a worktree name too long for the line
  write(path.join(wt, '.git'), `gitdir: ${root}/.git/worktrees/${'\x01'.repeat(90)}\n`);
  assert.deepStrictEqual(same([at(path.join(wt, 'a.py'))]).map(l => [JSON.parse(l).wt, JSON.parse(l).file]), [[null, null]]);
});

test('the line is the hook\'s for worktrees, submodules, links and what is gone', () => {
  const root = repo('shop'), wt = path.join(TMP, 'shop-side'), sub = path.join(root, 'vendor', 'lib');
  write(path.join(wt, '.git'), `gitdir: ${root}/.git/worktrees/side\n`);
  write(path.join(sub, '.git'), 'gitdir: ../../.git/modules/lib\n');
  write(path.join(root, 'src', 'a.py')); write(path.join(root, 'plain'));
  fs.symlinkSync(root, path.join(TMP, 'link'));
  fs.symlinkSync(path.join(root, 'src'), path.join(wt, 'src-link'));
  fs.symlinkSync('/no/such/place', path.join(root, 'dead'));
  const files = [`${wt}/a.py`, `${wt}/gone/deep/a.py`, `${sub}/a.py`, `${TMP}/link/src/a.py`, `${TMP}/link/gone/a.py`, `${wt}/src-link/a.py`, `${wt}/src-link/../b.py`, `${root}/dead/a.py`, `${root}/plain/under-a-file.py`, `${root}/gone/two words/new\nline.py`];
  const got = same(files.map(f => at(f))).map(l => JSON.parse(l));
  assert.deepStrictEqual([got.length, got.filter(l => l.wt === 'side').length], [files.length, 3]);
});

test('the time, the month, the folder and the chat are those of the result; the call\'s when it has none', () => {
  const root = repo('times'), f = fresh(), other = repo('times other');
  chat(f.chats, 'slug/one.jsonl', [
    call('a', 'a.py', { cwd: other, timestamp: '2026-12-31T23:59:58.000Z' }), result('a', { cwd: root, timestamp: '2027-01-01T00:00:00.999Z' }),
    call('b', 'b.py', { cwd: root, timestamp: '2026-12-31T23:59:59.999Z' }), result('b', { cwd: undefined, timestamp: undefined, sessionId: undefined }),
    call('zone', 'c.py', { cwd: root }), result('zone', { cwd: root, timestamp: '2027-01-01T01:00:00+09:00', sessionId: 'chat-2' }),
    call('no folder', `${root.slice(1)}/d.py`, { cwd: undefined }), result('no folder', { cwd: undefined }),
    ...[null, 7, 'soon', undefined].flatMap(timestamp => [call(`time ${timestamp}`, `${root}/e.py`, { timestamp }), result(`time ${timestamp}`, { timestamp })])]);
  rebuild(f);
  const { key } = mapKey(root), line = (id, time, file, chat = 'chat-1') => `{"id":"${id}","at":"${time}","tool":"Edit","chat":"${chat}","wt":"","file":"${file}"}\n`;
  assert.deepStrictEqual(logs(f.home), { [`${key}/edits-2026-12.jsonl`]: line('b', '2026-12-31T23:59:59Z', 'b.py') + line('zone', '2026-12-31T16:00:00Z', 'c.py', 'chat-2'), [`${key}/edits-2027-01.jsonl`]: line('a', '2027-01-01T00:00:00Z', 'a.py') });
});

test('an edit that failed, was denied or has no result is not logged; nor is anything but a chat\'s own records', () => {
  const file = path.join(repo('failed'), 'a.py'), f = fresh(), blob = r => ({ ...r, type: 'api-request-blob', timestamp: undefined, cwd: undefined });
  chat(f.chats, 'slug/one.jsonl', [call('failed', file), result('failed', { block: { is_error: true, content: '<tool_use_error>String to replace not found in file.</tool_use_error>' } }),
    call('denied', file), result('denied', { block: { is_error: true, content: 'The user doesn\'t want to proceed with this tool use.' } }),
    call('running', file), result('never called'), blob(call('blob', file)), blob(result('blob')), blob(call('blob call', file)), result('blob call'), call('blob result', file), blob(result('blob result')),
    { ...call('wrong way', file), type: 'user' }, { ...result('wrong way'), type: 'assistant' },
    { ...call('two', file), message: { content: [{ type: 'text', text: 'both at once' }, ...call('two', file).message.content, ...call('three', file).message.content] } }, result('three'), result('two', { block: { is_error: false } })]);
  rebuild(f);
  assert.deepStrictEqual(ids(f.home), ['three', 'two']);
});

test('chats and their subagents are read, and nothing else; the total counts them', () => {
  const file = path.join(repo('where'), 'a.py'), f = fresh();
  const here = ['s1/one.jsonl', 's1/one/subagents/agent-1.jsonl', 's2/gone/subagents/agent-2.jsonl', 's1/one/subagents/workflows/wf-1/agent-3.jsonl', 's1/one/subagents/a/b/c/agent-4.jsonl', 's2/empty.jsonl'];
  const not = ['top.jsonl', 's1/one.json', 's1/one/subagents/notes.jsonl', 's1/one/agent-5.jsonl', 's1/one/subagents/agent-6.meta.json', 's1/one/subagents/workflows/wf-1/journal.jsonl', 's1/one/workflows/agent-7.jsonl', '../away/agent-8.jsonl'];
  for (const p of [...here, ...not]) chat(f.chats, p, p.includes('empty') ? [] : both(p, file));
  // Linked folders: one that leads out, one that leads back up, and a whole subagents folder.
  const link = (to, at) => { const p = path.join(f.chats, at); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.symlinkSync(to, p); };
  link(path.join(f.chats, '..', 'away'), 's1/one/subagents/out');
  link('..', 's1/one/subagents/workflows/up');
  link(path.join(f.chats, '..', 'away'), 's2/three/subagents');
  assert.deepStrictEqual(rebuild(f), { done: 6, total: 6 });
  assert.deepStrictEqual(ids(f.home), here.slice(0, 5).sort());
  assert.deepStrictEqual(rebuild({ ...f, chats: path.join(TMP, 'no such folder') }), { done: 0, total: 0 });
});

test('an id in several chats, or several times in one, is logged once, for the oldest chat', () => {
  const file = path.join(repo('twice'), 'a.py'), f = fresh(), as = (sessionId, records) => records.map(r => ({ ...r, sessionId }));
  const first = chat(f.chats, 'z/first.jsonl', as('first', [...both('a', file), ...both('a', file)]));
  chat(f.chats, 'a/resumed.jsonl', as('resumed', [...both('a', file), ...both('b', file)]));
  fs.utimesSync(first, 1e9, 1e9);   // macOS moves the birth time back with it,
  fs.utimesSync(first, 4e9, 4e9);   // but not forward: this chat was begun first, and gone on with last
  rebuild(f);
  assert.deepStrictEqual(lines(f.home).map(l => [l.id, l.chat]), [['a', 'first'], ['b', 'resumed']]);
});

test('a second run adds nothing, and a run over a live log only what is missing', () => {
  const root = repo('again'), other = repo('again other'), file = path.join(root, 'a.py'), f = fresh();
  chat(f.chats, 'slug/one.jsonl', [...both('a', file), ...both('b"\n', file), ...both('c', file), ...both('elsewhere', file), ...both('x'.repeat(65), file), ...both('', file), ...both(7, file)]);
  const live = write(path.join(f.home, 'map', mapKey(root).key, 'edits-2026-02.jsonl'), 'junk\n\n{"id":"a","file":null}\n7\nnull\n{"id":"b\\"\\u000a"}\n');
  write(path.join(f.home, 'map', mapKey(other).key, 'edits-2025-01.jsonl'), '{"id":"elsewhere"}\n');
  const before = fs.readFileSync(live, 'utf8');
  rebuild(f);
  const after = logs(f.home);
  assert.deepStrictEqual([fs.readFileSync(live, 'utf8'), Object.keys(after).length], [before, 3]);
  assert.strictEqual(after[`${mapKey(root).key}/edits-2026-03.jsonl`], '{"id":"c","at":"2026-03-04T05:06:07Z","tool":"Edit","chat":"chat-1","wt":"","file":"a.py"}\n');
  rebuild(f);
  assert.deepStrictEqual(logs(f.home), after);
});

test('deleted logs come back the same, and nothing else in the Pulse folder changes', () => {
  const root = repo('restore'), f = fresh(), dir = path.join(f.home, 'map', mapKey(root).key);
  chat(f.chats, 'slug/one.jsonl', [...both('a', path.join(root, 'a.py')), call('b', path.join(root, 'b.py')), result('b', { timestamp: '2026-04-01T00:00:00Z' }), ...both('only verified', path.join(root, 'c.py'))]);
  const others = { [path.join(dir, 'verify-2026-03.jsonl')]: '{"id":"only verified"}\nnot whole', [path.join(f.home, 'map', 'keys')]: 'k\n', [path.join(f.home, 'state', 'chat-1.json')]: '{}' };
  for (const [p, text] of Object.entries(others)) { write(p, text); fs.utimesSync(p, 1e9, 1e9); }
  rebuild(f);
  const first = logs(f.home);
  assert.deepStrictEqual([Object.keys(first).length, ids(f.home)], [2, ['a', 'b', 'only verified']]);   // an id in a verify log is not a logged edit
  for (const p of Object.keys(first)) fs.rmSync(path.join(f.home, 'map', p));
  rebuild(f);
  assert.deepStrictEqual(logs(f.home), first);
  for (const [p, text] of Object.entries(others)) assert.deepStrictEqual([fs.readFileSync(p, 'utf8'), fs.statSync(p).mtimeMs], [text, 1e12], p);
  assert.deepStrictEqual([fs.readdirSync(f.home).sort(), fs.readdirSync(path.join(f.home, 'state'))], [['map', 'state'], ['chat-1.json']]);
  assert.deepStrictEqual([fs.readdirSync(path.join(f.home, 'map')).sort(), fs.readdirSync(dir).sort()], [[mapKey(root).key, 'keys'], ['edits-2026-03.jsonl', 'edits-2026-04.jsonl', 'verify-2026-03.jsonl']]);
});

const pipe = p => { fs.mkdirSync(path.dirname(p), { recursive: true }); assert.strictEqual(spawnSync('/usr/bin/mkfifo', [p], { timeout: 30000 }).status, 0); };

test('broken lines, files and folders stop nothing else', t => {
  const file = path.join(repo('broken'), 'a.py'), f = fresh(), odd = [null, 7, 'text', [], {}, true];
  const swap = (r, k, v) => ({ ...r, [k]: v }), block = (r, v) => swap(r, 'message', { content: [v, null, ...r.message.content] });
  chat(f.chats, 'b/lines.jsonl', ['', '{"tool_use" "Edit"', '"tool_use" "Edit"', '["tool_use","Edit"]', 'null', '\0\xff "tool_use" "Edit"', call('open', file),
    ...odd.flatMap((v, i) => [swap(call(`t${i}`, file), 'type', v), swap(call(`m${i}`, file), 'message', v), swap(call(`c${i}`, file), 'message', { content: v }), block(call(`k${i}`, file), v), result(`k${i}`),
      swap(result('open'), 'message', v), swap(result('open'), 'message', { content: v }), call(v, file), result(v)]), '{"type":"user","tool_result"',
    ...both('after', file), JSON.stringify(call('cut', file)), JSON.stringify(result('cut')).slice(0, -9)]);
  chat(f.chats, 'c/whole.jsonl', both('whole', file));
  fs.appendFileSync(chat(f.chats, 'c/no-newline.jsonl', [call('no newline', file)]), JSON.stringify(result('no newline')));
  pipe(path.join(f.chats, 'a', 'pipe.jsonl'));
  fs.mkdirSync(path.join(f.chats, 'a', 'folder.jsonl'));
  fs.symlinkSync('/no/such/file', path.join(f.chats, 'a', 'dead.jsonl'));
  fs.symlinkSync(f.chats, path.join(f.chats, 'a', 'loop'));
  fs.symlinkSync('/no/such/folder', path.join(f.chats, 'dead'));
  const away = path.join(path.dirname(f.chats), 'away');
  chat(away, 'linked.jsonl', both('linked', file));
  fs.symlinkSync(away, path.join(f.chats, 'link'));
  const shut = [chat(f.chats, 'a/shut.jsonl', both('shut', file)), path.join(f.chats, 'shut')];
  chat(f.chats, 'shut/one.jsonl', both('in shut', file));
  if (process.getuid() === 0) return t.skip('root can read everything');
  for (const p of shut) fs.chmodSync(p, 0);
  try { assert.deepStrictEqual(rebuild(f), { done: 5, total: 5 }); } finally { for (const p of shut) fs.chmodSync(p, 0o755); }
  assert.deepStrictEqual(ids(f.home), ['after', 'k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'linked', 'no newline', 'text', 'whole']   /* 'text' is an id like any other */);
});

test('a log that can\'t be written, or read back, stops nothing else and is left as it is', t => {
  if (process.getuid() === 0) return t.skip('root can write everywhere');
  const bad = repo('bad log'), good = repo('good log'), { key } = mapKey(bad), log = path.join('map', key, 'edits-2026-03.jsonl');
  const kinds = { pipe, folder: p => fs.mkdirSync(p, { recursive: true }), 'dead link': p => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.symlinkSync('/no/such/file', p); }, 'read-only': p => fs.chmodSync(write(p, 'x\n'), 0o444),
    unreadable: p => fs.chmodSync(write(p, 'x\n'), 0o222), 'folder is a file': p => write(path.dirname(p)), 'folder is a pipe': p => pipe(path.dirname(p)), 'folder is read-only': p => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.chmodSync(path.dirname(p), 0o555); } };
  for (const [name, make] of Object.entries(kinds)) {
    const f = fresh(), p = path.join(f.home, log);
    chat(f.chats, 'slug/one.jsonl', [...both('bad', path.join(bad, 'a.py')), ...both('good', path.join(good, 'a.py'))]);
    make(p);
    const was = st => [st.mode, st.size, st.ino], at = fs.existsSync(p) ? p : path.dirname(p), before = was(fs.lstatSync(at));
    for (let i = 0; i < 2; i++) assert.deepStrictEqual(rebuild(f), { done: 1, total: 1 }, name);
    assert.deepStrictEqual(was(fs.lstatSync(at)), before, name);
    assert.deepStrictEqual(fs.readFileSync(path.join(f.home, 'map', mapKey(good).key, 'edits-2026-03.jsonl'), 'utf8').match(/"id":"\w+"/g), ['"id":"good"'], name);
    if (name === 'folder is read-only') fs.chmodSync(path.dirname(p), 0o755);
  }
  const f = fresh();
  chat(f.chats, 'slug/one.jsonl', both('bad', path.join(bad, 'a.py')));
  write(path.join(f.home, 'map'), 'a file');
  assert.deepStrictEqual(rebuild(f), { done: 1, total: 1 });
});

test('a log whose last line has no newline keeps it, and the next edit gets a line of its own', () => {
  const root = repo('cut log'), { key } = mapKey(root), whole = '{"id":"a","at":"2026-03-01T00:00:00Z","tool":"Edit","chat":"chat-1","wt":"","file":"a.py"}';
  for (const [text, added] of [[whole, ['b', 'c']], [whole.slice(0, 40), ['a', 'b', 'c']], [`${whole}\n`, ['b', 'c']], ['', ['a', 'b', 'c']]]) {
    const f = fresh(), log = write(path.join(f.home, 'map', key, 'edits-2026-03.jsonl'), text);
    chat(f.chats, 'slug/one.jsonl', ['a', 'b', 'c'].flatMap(id => both(id, path.join(root, `${id}.py`))));
    rebuild(f);
    const got = fs.readFileSync(log, 'utf8'), start = text && !text.endsWith('\n') ? `${text}\n` : text;
    assert.ok(got.startsWith(start) && got.endsWith('\n'), got);
    assert.deepStrictEqual(got.slice(start.length, -1).split('\n').map(l => JSON.parse(l).id), added, text);
    rebuild(f);
    assert.strictEqual(fs.readFileSync(log, 'utf8'), got);
  }
});

test('every file it opens is closed again', () => {
  const root = repo('handles'), f = fresh();
  for (let i = 0; i < 40; i++) chat(f.chats, `slug/${i}.jsonl`, both(`id-${i}`, path.join(root, 'a.py')));
  const r = spawnSync(process.execPath, ['-e', `const open = () => require('fs').readdirSync('/dev/fd').length, { rebuildEdits } = require(${JSON.stringify(MAP)}), before = open();
    console.log(JSON.stringify([rebuildEdits().done, open() - before]))`], { env: environ({ PULSE_HOME: f.home, PULSE_TRANSCRIPTS: f.chats }), cwd: TMP, encoding: 'utf8', timeout: 30000 });
  assert.deepStrictEqual([r.stdout, ids(f.home).length], ['[40,0]\n', 40], r.stderr);
});

test('nothing is written into a pipe that somebody is reading', () => {
  const root = repo('read pipe'), f = fresh(), p = path.join(f.home, 'map', mapKey(root).key, 'edits-2026-03.jsonl');
  chat(f.chats, 'slug/one.jsonl', both('a', path.join(root, 'a.py')));
  pipe(p);
  const fd = fs.openSync(p, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  try { rebuild(f); assert.throws(() => fs.readSync(fd, Buffer.alloc(1)), { code: 'EAGAIN' }); } finally { fs.closeSync(fd); }
});

test('a start time leaves out the chats last changed before it', () => {
  const file = path.join(repo('since'), 'a.py'), f = fresh();
  for (const [name, time] of [['before', 1999], ['then', 2000], ['later', 2001]]) fs.utimesSync(chat(f.chats, `slug/${name}.jsonl`, both(name, file)), time, time);
  assert.deepStrictEqual(rebuild(f, 2000 * 1000), { done: 2, total: 2 });
  assert.deepStrictEqual(ids(f.home), ['later', 'then']);
  assert.deepStrictEqual(rebuild(f), { done: 3, total: 3 });
  assert.strictEqual(ids(f.home).length, 3);
});

test('a line is read whole wherever the pieces of 1 MB fall, and one over 64 MB is passed over', () => {
  const MB = 1 << 20, file = path.join(repo('pieces'), 'é.py'), f = fresh(), want = [];
  // The line's end just before, on and just after the edge of a piece; then a line over several pieces.
  for (const size of [MB - 2, MB - 1, MB, MB + 1, 2 * MB - 1, 3 * MB + 7]) {
    const id = `n${size}`, wide = { ...call(id, file), pad: '' };
    wide.pad = 'x'.repeat(size - JSON.stringify(wide).length - 1);   // é is one longer in bytes
    assert.strictEqual(Buffer.byteLength(JSON.stringify(wide)), size);
    chat(f.chats, `slug/${id}.jsonl`, [wide, result(id), ...both(`after-${id}`, file)]);
    want.push(id, `after-${id}`);
  }
  const wide = n => JSON.stringify(call(`w${n}`, file)).replace(/}$/, `,"pad":"${'x'.repeat(n * MB)}"}`);
  chat(f.chats, 'slug/huge.jsonl', [wide(63), result('w63'), wide(64), result('w64'), ...both('after', file)]);
  rebuild(f);
  assert.deepStrictEqual(ids(f.home), [...want, 'w63', 'after'].sort());
  assert.deepStrictEqual([...new Set(lines(f.home).map(l => l.file))], ['é.py']);
});
