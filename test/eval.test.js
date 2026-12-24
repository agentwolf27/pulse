'use strict';
// Runs every offline replay suite in lib/eval.js, and tests the harness itself: pending checks, the
// project map's fixture and its guards. Never --real: that reads your own chats.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const EVAL = path.join(__dirname, '..', 'lib', 'eval.js');
const SUITES = ['health', 'needs-you', 'number', 'modes', 'goal', 'phases', 'cost', 'map-fixture', 'map-log'];

// An empty home, so a suite that wandered into ~/.claude would find nothing there.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-test-home-'));
process.on('exit', () => fs.rmSync(HOME, { recursive: true, force: true }));

// Every map suite must end with these.
const GUARDS = ['no network calls', 'no trace of the fixture under the real ~/.claude/pulse'];

// What is wrong with a run, or '' when it is good.
function problem(suite, { status, stdout, stderr }) {
  const out = stdout || '';
  const fails = out.split(/\n(?=PASS |FAIL |PEND |INFO )/).filter(l => l.startsWith('FAIL ')).join('\n') + '\n' + (stderr || '');
  const m = new RegExp(`^${suite}: (\\d+) passed, (\\d+) failed`, 'm').exec(out);
  if (!m) return `no "${suite}: N passed, M failed" line (exit ${status})\n${fails}`;
  if (status !== 0 || m[2] !== '0') return `exit ${status}, ${m[2]} failed\n${fails}`;
  return m[1] === '0' ? 'nothing was checked' : '';
}

function replay(t, suite, ...args) {
  const r = spawnSync(process.execPath, [EVAL, ...args], { encoding: 'utf8', timeout: 120000, env: { ...process.env, HOME } });
  for (const l of (r.stdout || '').match(/^INFO .+$/gm) || []) t.diagnostic(l);   // node --test hides a run's output; this reaches GitHub's log, whatever fails below
  assert.strictEqual(problem(suite, r), '');
  if (suite.startsWith('map-')) for (const g of GUARDS) assert.ok(r.stdout.includes(`\nPASS  ${g}\n`), `${suite} never ran the guard "${g}"`);
}

test('eval --baseline', t => replay(t, 'baseline', '--baseline'));
for (const s of SUITES) test(`eval --suite ${s}`, t => replay(t, s, '--suite', s, ...(s.startsWith('map-') ? ['--partial'] : [])));

test('every suite eval.js can run is run here, and is in its usage line', () => {
  const src = fs.readFileSync(EVAL, 'utf8');
  const map = /const run = \{([^}]*)\}\[SUITE\]/.exec(src), usage = /usage: node lib\/eval\.js --baseline \| --suite ([\w|-]+)/.exec(src);
  assert.ok(map && usage, 'the map of suites or the usage line was not found in lib/eval.js');
  const keys = map[1].split(',').map(k => k.split(':')[0].replace(/['"\s]/g, '')).filter(Boolean);
  assert.deepStrictEqual(keys.sort(), ['baseline', ...SUITES].sort());
  assert.deepStrictEqual(usage[1].split('|').sort(), [...SUITES].sort());
});

test('a run that failed, checked nothing or never finished is not a pass', () => {
  const run = (status, stdout) => problem('goal', { status, stdout });
  assert.strictEqual(run(0, 'PASS  a\n\ngoal: 1 passed, 0 failed\n'), '');
  assert.match(run(0, '\ngoal: 0 passed, 0 failed\n'), /nothing was checked/);
  assert.match(run(0, 'PASS  a\n'), /no "goal: N passed/);
  assert.match(run(0, '\ncost: 3 passed, 0 failed\n'), /no "goal: N passed/);
  assert.match(run(null, null), /no "goal: N passed/);                              // did not start
  assert.match(run(null, '\ngoal: 1 passed, 0 failed\n'), /exit null/);             // timed out
  assert.match(run(0, 'PASS  a\nFAIL  b\n      got: 7\nPASS  c\n\ngoal: 2 passed, 1 failed\n'), /1 failed\nFAIL {2}b\n {6}got: 7\n/);
});

// ---------------------------------------------------------------- the harness itself
// A made-up suite in a node of its own, with its temp folders in TMP, so what it leaves behind shows.
const TMP = path.join(HOME, 'tmp');
fs.mkdirSync(TMP);
const wrap = body => `const E = require(${JSON.stringify(EVAL)}), fs = require('fs'), path = require('path');\nE.finish('demo', async () => { ${body} });`;
const environ = extra => ({ ...process.env, HOME, TMPDIR: TMP, ...extra });
const suite = (body, args = [], extra = {}) => spawnSync(process.execPath, ['-e', wrap(body), 'x', ...args], { encoding: 'utf8', timeout: 60000, env: environ(extra) });
const FX = 'const fx = await E.mapFixture(); console.log(`DIR ${fx.dir}`);';
const dirOf = out => { const m = /^DIR (.+)$/m.exec(out); assert.ok(m, `the fixture was not made\n${out}`); return m[1]; };
const leftovers = () => fs.readdirSync(TMP).filter(f => f.startsWith('pulse-eval-'));

test('a suite passes only when something passed, nothing failed and nothing is pending', () => {
  const P = "E.check('a', true);", F = "E.check('b', false);", W = "E.pending('later');";
  for (const [body, args, status, last] of [
    [P, [], 0, 'demo: 1 passed, 0 failed'],
    [P, ['--partial'], 0, 'demo: 1 passed, 0 failed'],
    ['', [], 1, 'demo: 0 passed, 0 failed'],
    ['', ['--partial'], 1, 'demo: 0 passed, 0 failed'],
    [P + W, [], 1, 'demo: 1 passed, 0 failed, 1 pending'],
    [P + W, ['--partial'], 0, 'demo: 1 passed, 0 failed, 1 pending'],
    [W, ['--partial'], 1, 'demo: 0 passed, 0 failed, 1 pending'],
    [P + F, ['--partial'], 1, 'demo: 1 passed, 1 failed'],
    [P + "throw new Error('no');", ['--partial'], 1, 'demo: 1 passed, 1 failed'],
  ]) {
    const r = suite(body, args);
    assert.deepStrictEqual([r.status, r.stdout.trimEnd().split('\n').pop()], [status, last], `${body} ${args}\n${r.stderr}`);
    assert.strictEqual(/^PEND {2}later$/m.test(r.stdout), body.includes(W));
  }
  assert.deepStrictEqual(leftovers(), []);
});

// What GitHub sets on its own machines, and the same variables unset.
const GITHUB = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }, LOCAL = { GITHUB_ACTIONS: undefined, RUNNER_ENVIRONMENT: undefined };

test('the edit log\'s 3 ms limit fails a run everywhere but on GitHub, which prints the figures', () => {
  const P = "E.check('a', true);", F = "E.check('b', false);", OVER = 'E.speedLimit(36.62, 32.02);';   // made-up medians, 4.60 ms apart
  const fails = 'FAIL  the log adds 3 ms at most (36.6 ms with it, 32.0 without; medians of 50)\n      got: 4.60 ms';
  const info = 'INFO  3 ms limit not enforced on GitHub: the log added 4.60 ms (36.6 ms with it, 32.0 without; medians of 50)';
  for (const [env, body, status, out] of [
    [LOCAL, OVER, 1, `${fails}\n\ndemo: 0 passed, 1 failed`],
    [LOCAL, 'E.speedLimit(13, 10);', 0, 'PASS  the log adds 3 ms at most (13.0 ms with it, 10.0 without; medians of 50)\n\ndemo: 1 passed, 0 failed'],
    [LOCAL, 'E.speedLimit(13.01, 10);', 1, 'FAIL  the log adds 3 ms at most (13.0 ms with it, 10.0 without; medians of 50)\n      got: 3.01 ms\n\ndemo: 0 passed, 1 failed'],
    [GITHUB, P + OVER, 0, `PASS  a\n${info}\n\ndemo: 1 passed, 0 failed`],
    [GITHUB, P + OVER + F, 1, `PASS  a\n${info}\nFAIL  b\n\ndemo: 1 passed, 1 failed`],
    [GITHUB, OVER, 1, `${info}\n\ndemo: 0 passed, 0 failed`],   // printing the figures is not a check
    // Close to GitHub's settings, but not GitHub's own machine: still enforced.
    ...[{ CI: '1' }, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }, { RUNNER_ENVIRONMENT: 'github-hosted' }, { ...GITHUB, GITHUB_ACTIONS: '' }, { ...GITHUB, GITHUB_ACTIONS: 'false' },
      { ...GITHUB, GITHUB_ACTIONS: '1' }, { ...GITHUB, RUNNER_ENVIRONMENT: 'self-hosted' }].map(e => [{ ...LOCAL, ...e }, OVER, 1, `${fails}\n\ndemo: 0 passed, 1 failed`]),
  ]) {
    const r = suite(body, [], env);
    assert.deepStrictEqual([r.status, r.stdout.trimEnd()], [status, out], `${JSON.stringify(env)} ${body}\n${r.stderr}`);
  }
});

// Run as GitHub runs it, whatever this machine is. The replay above runs map-log with this machine's own settings.
for (const [s, n] of [['map-fixture', 2], ['map-log', 1]]) test(`eval --suite ${s} fails while its checks are pending`, () => {
  const r = spawnSync(process.execPath, [EVAL, '--suite', s], { encoding: 'utf8', env: environ(GITHUB) });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^${s}: [1-9]\\d* passed, 0 failed, ${n} pending$`, 'm'));
  if (s === 'map-log') assert.match(r.stdout, /^INFO {2}3 ms limit not enforced on GitHub: the log added -?\d+\.\d\d ms \(\d+\.\d ms with it, \d+\.\d without; medians of 50\)$/m);
});

test('the fixture goes when a suite ends or throws, and stays with --keep', () => {
  for (const end of ["E.check('a', true);", "throw new Error('no');"]) {
    const r = suite(FX + 'console.log(`THERE ${fs.existsSync(fx.repo)}`);' + end);
    assert.match(r.stdout, /^THERE true$/m);
    assert.strictEqual(fs.existsSync(dirOf(r.stdout)), false, end);
    assert.deepStrictEqual(leftovers(), []);
  }
  const kept = suite(FX, ['--keep']), dir = dirOf(kept.stdout);
  try {
    assert.ok(fs.existsSync(path.join(dir, 'shop', '.git')));
    assert.ok(kept.stdout.includes(` and ${dir})`), kept.stdout);
  } finally { for (const d of [dir, ...leftovers().map(f => path.join(TMP, f))]) fs.rmSync(d, { recursive: true, force: true }); }
});

for (const [sig, status] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) test(`the fixture goes on ${sig === 'SIGINT' ? 'Ctrl-C' : sig}`, async () => {
  // Only this child is signalled, by its own id.
  const child = spawn(process.execPath, ['-e', wrap(FX + 'await new Promise(r => setTimeout(r, 30000));'), 'x'], { env: environ() });
  let out = '';
  child.stdout.on('data', d => { out += d; if (/^DIR .+\n/m.test(out)) child.kill(sig); });
  const [code, signal] = await new Promise(r => child.on('exit', (...a) => r(a)));
  assert.deepStrictEqual([code, signal], [status, null], out);
  assert.strictEqual(fs.existsSync(dirOf(out)), false);
  assert.deepStrictEqual(leftovers(), []);
});

test('two runs at once keep out of each other\'s way', async () => {
  const one = () => new Promise(done => {
    const child = spawn(process.execPath, ['-e', wrap(FX + "E.check('chats', fs.readdirSync(fx.transcripts).length === fx.chats.length); E.mapGuards(fx, fx.dir);"), 'x'], { env: environ() });
    let out = ''; child.stdout.on('data', d => { out += d; }); child.on('close', status => done({ status, out }));
  });
  const [a, b] = await Promise.all([one(), one()]);
  assert.deepStrictEqual([a.status, b.status], [0, 0], a.out + b.out);
  assert.notStrictEqual(dirOf(a.out), dirOf(b.out));
  for (const r of [a, b]) assert.strictEqual(fs.existsSync(dirOf(r.out)), false);
});

test('the fixture uses none of this machine\'s git settings', () => {
  const home = path.join(HOME, 'git-home'), hooks = path.join(home, 'hooks'), ran = path.join(home, 'ran'), stray = path.join(home, 'stray');
  fs.mkdirSync(hooks, { recursive: true });
  for (const h of ['pre-commit', 'post-checkout']) fs.writeFileSync(path.join(hooks, h), `#!/bin/bash\ntouch "${ran}"\n`, { mode: 0o755 });
  const conf = path.join(home, '.gitconfig');
  fs.writeFileSync(conf, `[user]\n\tname = Somebody\n\temail = somebody@example.com\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /usr/bin/false\n[core]\n\thooksPath = ${hooks}\n`);
  const r = spawnSync(process.execPath, [EVAL, '--suite', 'map-fixture', '--partial'], { encoding: 'utf8',
    env: environ({ HOME: home, GIT_CONFIG_GLOBAL: conf, GIT_CONFIG_SYSTEM: conf, GIT_DIR: stray, GIT_AUTHOR_NAME: 'Somebody' }) });
  assert.strictEqual(problem('map-fixture', r), '');
  assert.deepStrictEqual([ran, stray].filter(f => fs.existsSync(f)), []);
});

test('the guards find a trace of the fixture, and say when they could not look', t => {
  if (process.getuid() === 0) return t.skip('root can read everything');
  const homes = path.join(HOME, 'homes');
  // Each case plants something in a stand-in home and expects this in the check's output; null passes.
  const r = suite(FX + `
    const at = (name, plant) => { const home = path.join(${JSON.stringify(homes)}, name), p = path.join(home, '.claude', 'pulse', 'map'); if (plant) { fs.mkdirSync(p, { recursive: true }); plant(p); } console.log('== ' + name); E.mapGuards(fx, home); };
    const slug = fx.repo.replace(/[^a-zA-Z0-9]/g, '-');
    at('missing');
    at('clean', p => fs.writeFileSync(path.join(p, 'other.jsonl'), 'something else'));
    at('key-name', p => fs.writeFileSync(path.join(p, fx.key + '.jsonl'), ''));
    at('key-folder', p => fs.mkdirSync(path.join(p, fx.key)));
    at('slug-name', p => fs.writeFileSync(path.join(p, slug), ''));
    at('key-inside', p => fs.writeFileSync(path.join(p, 'log'), 'x ' + fx.key + ' y'));
    at('path-inside', p => fs.writeFileSync(path.join(p, 'log'), JSON.stringify({ cwd: fx.wt })));
    at('old-date', p => { const f = path.join(p, 'log'); fs.writeFileSync(f, fx.key); fs.utimesSync(f, 1, 1); });
    const api = ['one', 'two'].map(d => path.join(fx.dir, d, 'api')), file = JSON.stringify({ file: 'src/a.py' });
    for (const d of api) fs.mkdirSync(path.join(d, '.git'), { recursive: true });   // repos a suite adds, with no word to the fixture
    const [one, two] = api.map(d => require('crypto').createHash('md5').update(d).digest('hex'));
    at('added-one', p => fs.writeFileSync(path.join(p, one + '.jsonl'), file));
    at('added-two', p => fs.writeFileSync(path.join(p, two + '.jsonl'), file));
    at('added-inside', p => fs.writeFileSync(path.join(p, 'log'), two));
    const deep = path.join(fx.repo, 'vendor', 'api');   // a repo inside a repo
    fs.mkdirSync(path.join(deep, '.git'), { recursive: true });
    at('added-nested', p => fs.writeFileSync(path.join(p, require('crypto').createHash('md5').update(deep).digest('hex') + '.jsonl'), file));
    at('shut-file', p => fs.writeFileSync(path.join(p, 'log'), 'x', { mode: 0 }));
    at('shut-folder', p => fs.chmodSync(p, 0));
    const os = require('os'), real = os.userInfo;
    os.userInfo = () => ({ homedir: path.join(${JSON.stringify(homes)}, 'key-name') });
    console.log('== by-default'); E.mapGuards(fx); os.userInfo = real;`);
  const shut = path.join(homes, 'shut-folder', '.claude', 'pulse', 'map');
  if (fs.existsSync(shut)) fs.chmodSync(shut, 0o755);
  const got = Object.fromEntries(r.stdout.split(/^== /m).slice(1).map(b => [b.split('\n')[0], b]));
  const want = { missing: null, clean: null, 'key-name': '.jsonl"', 'key-folder': '/map/', 'slug-name': '/map/-', 'key-inside': '(inside)', 'path-inside': '(inside)', 'old-date': '(inside)',
    'added-one': '.jsonl"', 'added-two': '.jsonl"', 'added-inside': '(inside)', 'added-nested': '.jsonl"',
    'shut-file': 'cannot read', 'shut-folder': 'cannot read', 'by-default': '/key-name/' };
  assert.deepStrictEqual(Object.keys(got), Object.keys(want), r.stdout + r.stderr);
  for (const [name, text] of Object.entries(want)) {
    assert.match(got[name], text ? /^FAIL {2}no trace/m : /^PASS {2}no trace/m, name);
    if (text) assert.ok(got[name].includes(text), got[name]);
  }
});

test('the guards notice a network call, however it is made', () => {
  for (const call of ["await fetch('http://127.0.0.1:9/').catch(() => {});", "require('http').get('http://127.0.0.1:9/').on('error', () => {});",
    "require('https').get('https://127.0.0.1:9/').on('error', () => {});", "require('net').connect(9, '127.0.0.1').on('error', () => {});"]) {
    const r = suite(`try { ${call} } catch {} E.mapGuards({ key: 'k'.repeat(32), dir: '/none/tmp-0' }, '/none');`);
    assert.match(r.stdout, /^FAIL {2}no network calls\n {6}got: 1$/m, call);
    assert.strictEqual(r.status, 1);
  }
});
