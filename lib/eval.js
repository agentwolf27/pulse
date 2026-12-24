#!/usr/bin/env node
'use strict';
// Pulse — replay harness. Offline: no network, no model, no real state.
//
// Builds small demo chats in a throwaway PULSE_HOME, runs them through the real hook, the
// analyser (compress → prompt → merge, with a recorded model answer in place of Haiku), the
// statusline, the dashboard's JSON and the menu bar, and checks what each one shows.
//
//   node lib/eval.js --baseline           every demo chat through the analyser; print the cards; check invariants
//   node lib/eval.js --suite health       analyser sign-in / limit errors → "AI paused" everywhere; stale cards
//   node lib/eval.js --suite needs-you    permission prompts, closing questions, AskUserQuestion, blockers
//   node lib/eval.js --suite number       every % names its source; +25 cap; 100% only with evidence; plan numbers unchanged
//   node lib/eval.js --suite modes        talk-only chats show no % in the statusline, dashboard or menu bar
//   node lib/eval.js --suite goal         latest request in the prompt; scope change → new goal + history; 12 words
//   node lib/eval.js --suite phases       empty headings hidden; one long list grouped into 3–5 stages once; % unchanged
//   node lib/eval.js --suite cost         read-only replies skipped, waits instead of drops, own spend shown; replay vs today
//   node lib/eval.js --suite cost --real  …plus this machine's own chats from the last 60 days, totals only: ≥ 10% fewer calls
//   node lib/eval.js --suite map-fixture  the project map's test repo, worktree and chats; the edit log comes back when deleted; nothing left in the real ~/.claude/pulse
//   node lib/eval.js --suite map-log      the hook's edit log: one whole line per edit, in the right place, for 3 ms at most (GitHub only prints the time); the same edits rebuilt from the chats
//   add --keep to leave the temp folders behind for a look
//   add --partial to accept checks that are still pending
//
// Exit 0 when every check passes. A suite that passed nothing, or has a pending check, exits 1.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const STARTED = Date.now();
const REPO = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const KEEP = argv.includes('--keep');
const PARTIAL = argv.includes('--partial');
const REAL = argv.includes('--real');   // --suite cost --real: also replay this machine's own chats (totals only)
const SUITE = argv.includes('--baseline') ? 'baseline' : (argv[argv.indexOf('--suite') + 1] || '');

// Everything Pulse writes goes to temp folders. The work folder is separate from PULSE_HOME:
// the dashboard hides sessions whose folder sits inside PULSE_HOME (its own worker).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-eval-'));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-eval-work-'));
const made = [HOME, WORK];   // removed on the way out, however the run ends
process.on('exit', () => { if (!KEEP) for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
fs.mkdirSync(path.join(HOME, 'state'), { recursive: true });
fs.mkdirSync(path.join(HOME, 'bin'), { recursive: true });
const NOTIFIED = path.join(HOME, 'notified.txt');
fs.writeFileSync(path.join(HOME, 'bin', 'pulse-notify'), `#!/bin/bash\nprintf '%s\\n' "$*" >> "${NOTIFIED}"\n`, { mode: 0o755 });
Object.assign(process.env, { PULSE_HOME: HOME, PULSE_MENUBAR_OFF: '1', PULSE_AUTOPLAN: 'off' });
delete process.env.ANTHROPIC_API_KEY;
delete process.env.PULSE_NESTED;
for (const k of ['PULSE_DEBOUNCE_MS', 'PULSE_STEADY_GAP_MS', 'PULSE_READS_MAX_MS']) delete process.env[k];   // test the repo's defaults, not this machine's   // set by `pulse-plan verify`; the hook ignores every event while it is set
let netCalls = 0;
globalThis.fetch = async () => { netCalls++; throw new Error('eval: no network'); };
require('net').Socket.prototype.connect = () => { netCalls++; throw new Error('eval: no network'); };   // http, https and tls all come through here
try { Object.defineProperty(process.stdout, 'isTTY', { value: false }); } catch {}   // keep the analyser's log off the terminal

const A = require('./analyze.js');
const D = require('./dash.js');
const { projectFor } = require('./plan.js');
const { mapKey, transcriptsRoot, rebuildEdits } = require('./map.js');
const resolve = cwd => (cwd && cwd.startsWith(WORK) && fs.existsSync(cwd) ? { root: cwd, name: path.basename(cwd), git: false } : null);

// ---------------------------------------------------------------- fixtures
let seq = 0;
const T0 = Date.now() - 30 * 60 * 1000;
const at = () => new Date(T0 + (seq++) * 1000).toISOString();
const rec = {
  user: text => ({ type: 'user', timestamp: at(), message: { role: 'user', content: text } }),
  say: text => ({ type: 'assistant', timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text }] } }),
  tool: (id, name, input) => ({ type: 'assistant', timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } }),
  result: (id, text, error) => ({ type: 'user', timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(error && { is_error: true }) }] } }),
};
function chat(name) {
  const cwd = path.join(WORK, name);
  fs.mkdirSync(cwd, { recursive: true });
  return { name, sid: `eval-${name}`, cwd, tp: path.join(cwd, 'transcript.jsonl') };
}
function append(c, ...records) { fs.appendFileSync(c.tp, records.map(r => JSON.stringify(r)).join('\n') + '\n'); }
const stateFile = c => path.join(HOME, 'state', `${c.sid}.json`);
const readState = c => JSON.parse(fs.readFileSync(stateFile(c), 'utf8'));
function editState(c, fn) { const s = readState(c); fn(s); fs.writeFileSync(stateFile(c), JSON.stringify(s)); }

const env = { ...process.env, PULSE_HOME: HOME, PULSE_MENUBAR_OFF: '1' };
function hook(c, event, extra = {}) {
  const input = { hook_event_name: event, session_id: c.sid, transcript_path: c.tp, cwd: c.cwd, ...extra };
  const r = spawnSync('bash', [path.join(REPO, 'bin', 'pulse-hook')], { input: JSON.stringify(input), env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`pulse-hook ${event} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}
const plain = s => String(s).replace(/\x1b\[[0-9;]*m/g, '');
function statusline(c) {
  const r = spawnSync('bash', [path.join(REPO, 'bin', 'pulse-status')], { input: JSON.stringify({ session_id: c.sid }), env, encoding: 'utf8' });
  return plain(r.stdout);
}
function dashboard() { return D.payload(D.readSessions(), resolve); }
function menubar(payload) {
  const f = path.join(HOME, 'api.json');
  fs.writeFileSync(f, JSON.stringify(payload));
  const r = spawnSync('bash', [path.join(REPO, 'menubar', 'pulse.5s.sh')], { env: { ...env, PULSE_API_JSON: f }, encoding: 'utf8' });
  return r.stdout;
}
const answer = j => async () => ({ json: j, cost: 0, backend: 'cli', ms: 1, tokens: { in: 0, out: 0 } });
const failing = msg => async () => { throw new Error(msg); };
const notified = () => { try { return fs.readFileSync(NOTIFIED, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms = 2000) { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(50); } return fn(); }

// ---------------------------------------------------------------- checks
let pass = 0, fail = 0, pend = 0;
function check(name, ok, got) {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}${got !== undefined ? `\n      got: ${typeof got === 'string' ? got : JSON.stringify(got)}` : ''}`); }
}
// A check that can't be made yet. The suite fails until it is, unless --partial is given.
function pending(name) { pend++; console.log(`PEND  ${name}`); }
// The edit log may add 3 ms to an edit. GitHub's own machines are too slow and uneven to judge that, so there, and only
// there, the figures are printed and the limit is not enforced (DECISIONS.md, D2). `CI` is no guide: `pulse-plan verify` sets it.
function speedLimit(on, off) {
  const added = on - off, figures = `${on.toFixed(1)} ms with it, ${off.toFixed(1)} without; medians of 50`;
  if (process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted') console.log(`INFO  3 ms limit not enforced on GitHub: the log added ${added.toFixed(2)} ms (${figures})`);
  else check(`the log adds 3 ms at most (${figures})`, added <= 3, `${added.toFixed(2)} ms`);
}
const has = (hay, needle) => String(hay).includes(needle);

// A demo build chat: a prompt, some edits, a passing test run, a summary.
function buildChat(name, prompt, closing) {
  const c = chat(name);
  append(c,
    rec.user(prompt),
    rec.tool(`${name}-1`, 'Read', { file_path: `${c.cwd}/src/app.js` }), rec.result(`${name}-1`, 'export function app() {}'),
    rec.tool(`${name}-2`, 'Edit', { file_path: `${c.cwd}/src/app.js` }), rec.result(`${name}-2`, 'ok'),
    rec.tool(`${name}-3`, 'Bash', { command: 'npm test' }), rec.result(`${name}-3`, '12 passing, 0 failed'),
    rec.say(closing));
  hook(c, 'UserPromptSubmit', { prompt });
  hook(c, 'Stop');
  return c;
}

// ---------------------------------------------------------------- the project map's fixture
// A real repo with a linked worktree, and one chat in each. projectFor refuses temp folders, so it
// lives in test/tmp-* (ignored). It has its own PLAN.md, or it would resolve to this repo, and no
// .js files, which `node --test` would run if it started meanwhile.
async function mapFixture() {
  // Ctrl-C then waits for the next pause between steps, so the other suites are left as they were.
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(128 + os.constants.signals[s]));
  const dir = fs.mkdtempSync(path.join(REPO, 'test', `tmp-${process.pid}-`));
  made.push(dir);
  const repo = path.join(dir, 'shop'), wt = path.join(dir, 'shop-wt-side'), transcripts = path.join(dir, 'transcripts');
  // Nothing of this machine's git: no config, so no signing or hooks, and no GIT_DIR from a hook this may run in.
  const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    HOME: dir, XDG_CONFIG_HOME: dir, GIT_CONFIG_NOSYSTEM: '1' };
  const git = async (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Pulse Test', '-c', 'user.email=test@example.com', ...args],
      { cwd: repo, env: gitEnv, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} exited ${r.status}: ${r.stderr || r.error}`);
    await sleep(0);
    return r.stdout.trim();
  };
  const write = (f, text) => { const p = path.join(repo, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  fs.mkdirSync(repo);
  await git('init', '-q', '--template=');
  write('PLAN.md', '# Shop\n\n## Done looks like\n\n- [x] A cart\n- [ ] A total\n');
  write('src/cart.py', 'def cart():\n    return []\n');
  await git('add', '.');
  await git('commit', '-q', '-m', 'Add the cart');
  write('src/total.py', 'def total(cart):\n    return sum(cart)\n');
  write('docs/cart.md', '# Cart\n');
  await git('add', '.');
  await git('commit', '-q', '-m', 'Add a total and a page about the cart');
  await git('worktree', 'add', '-q', '-b', 'side', wt);

  env.PULSE_TRANSCRIPTS = process.env.PULSE_TRANSCRIPTS = transcripts;
  const chats = [];
  for (const [cwd, branch, file, prompt] of [[repo, 'main', 'src/total.py', 'add tax to the total'], [wt, 'side', 'docs/cart.md', 'explain the cart in the docs']]) {
    const sid = require('crypto').randomUUID(), c = { name: path.basename(cwd), sid, cwd, tp: path.join(transcripts, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${sid}.jsonl`) };
    let last = null;
    const line = (r, extra) => {
      const uuid = require('crypto').randomUUID(), l = { parentUuid: last, isSidechain: false, ...r, uuid, ...extra, userType: 'external', cwd, sessionId: sid, version: '2.1.0', gitBranch: branch };
      if (r.type === 'assistant') l.message = { id: `msg_${uuid}`, type: 'message', model: 'claude-haiku-4-5', ...r.message, stop_reason: null, usage: { input_tokens: 10, output_tokens: 5 } };
      last = uuid;
      return l;
    };
    const p = path.join(cwd, file), id = `toolu_${sid.slice(0, 8)}`;
    Object.assign(c, { line, edit: { id, file } });
    fs.mkdirSync(path.dirname(c.tp), { recursive: true });
    append(c, line(rec.user(prompt)), line(rec.tool(id, 'Edit', { file_path: p, old_string: 'cart', new_string: 'the cart' })),
      line(rec.result(id, 'The file has been updated.'), { toolUseResult: { filePath: p } }), line(rec.say('Done.')));
    hook(c, 'UserPromptSubmit', { prompt });
    hook(c, 'Stop');
    await sleep(0);
    chats.push(c);
  }
  return { dir, repo, wt, transcripts, chats, git, key: mapKey(repo).key };
}

// Every map suite ends with these. `home` is the real one, whatever HOME says; tests pass a stand-in.
// Only this process's network calls are counted: those of the hook, git or any other child are not.
function mapGuards(fx, home = os.userInfo().homedir) {
  check('no network calls', netCalls === 0, netCalls);
  const marks = [fx.key, path.basename(fx.dir)], found = [];   // the folder's name is unique, and is the same in a path and in a slug
  const look = (p, fn) => { try { return fn(p); } catch (e) { if (e.code !== 'ENOENT') found.push(`cannot read ${p}: ${e.code}`); return null; } };
  // A log can hold nothing but a repo's key and relative paths, so look for the key of every repo the fixture has by now.
  const repos = dir => {
    for (const e of look(dir, p => fs.readdirSync(p, { withFileTypes: true })) || []) {
      if (e.name === '.git') marks.push((mapKey(dir) || fx).key);
      else if (e.isDirectory()) repos(path.join(dir, e.name));
    }
  };
  repos(fx.dir);
  const walk = dir => {
    for (const n of look(dir, fs.readdirSync) || []) {
      const p = path.join(dir, n), st = look(p, fs.lstatSync);
      if (marks.some(m => n.includes(m))) found.push(p);
      if (!st) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && Math.max(st.mtimeMs, st.ctimeMs) >= STARTED - 1000) {
        const text = look(p, fs.readFileSync);
        if (text && marks.some(m => text.includes(m))) found.push(`${p} (inside)`);
      }
    }
  };
  walk(path.join(home, '.claude', 'pulse'));
  check('no trace of the fixture under the real ~/.claude/pulse', found.length === 0, found);
}

// ---------------------------------------------------------------- suites
async function baseline() {
  const cases = [
    { c: buildChat('demo-shop', 'add a cart page with a running total', 'The cart page shows items and a running total. Tests pass.'),
      j: { goal: 'Cart page with running total', mode: 'build', now: 'Cart page renders with totals', done: false, scope_changed: false, blockers: [],
           phases: [{ name: 'Cart model', pct: 100, weight: 2 }, { name: 'Cart page', pct: 70, weight: 3 }, { name: 'Tests', pct: 50, weight: 1 }] } },
    { c: buildChat('demo-notes', 'fix the crash when a note has no title', 'Fixed: an untitled note now falls back to its first line.'),
      j: { goal: 'Fix crash on untitled notes', mode: 'fix', now: 'Fallback title in place', done: true, scope_changed: false, blockers: [],
           phases: [{ name: 'Reproduce', pct: 100, weight: 1 }, { name: 'Fix', pct: 100, weight: 2 }] } },
    { c: buildChat('demo-blog', 'how does the image pipeline work here?', 'Images go through a resize step, then a CDN upload.'),
      j: { goal: 'Understand the image pipeline', mode: 'explore', now: 'Reading the resize step', done: false, scope_changed: false, blockers: [], phases: [] } },
    { c: buildChat('demo-api', 'wire the payments webhook', 'The webhook handler is in, but it cannot be tested yet.'),
      j: { goal: 'Payments webhook handler', mode: 'build', now: 'Handler written, untested', done: false, scope_changed: false,
           blockers: ['no sandbox signing secret', 'webhook URL not registered', 'staging is down', 'a fourth one that must be dropped'],
           phases: Array.from({ length: 8 }, (_, i) => ({ name: `Step ${i + 1}`, pct: i < 3 ? 100 : 0, weight: 1 })) } },
  ];
  const rows = [];
  for (const { c, j } of cases) {
    const text = fs.readFileSync(c.tp, 'utf8');
    const turns = A.compress(text).turns;
    const ok = await A.analyzeOnce(c.sid, c.tp, { model: answer(j), force: true });
    const s = readState(c);
    rows.push({ chat: c.name, turns: turns.length, ok, overall: s.overall, source: s.source, mode: s.mode, health: s.health.state, phases: s.phases.length, blockers: s.blockers.length, now: A.clip(s.now, 34) });
    check(`${c.name}: analysed`, ok === true);
    check(`${c.name}: overall within 0–100`, s.overall >= 0 && s.overall <= 100, s.overall);
    check(`${c.name}: at most 6 phases`, s.phases.length <= 6, s.phases.length);
    check(`${c.name}: at most 3 blockers`, s.blockers.length <= 3, s.blockers.length);
    check(`${c.name}: the prompt carries the compressed turns`, turns.length > 0 && turns.every(t => A.buildPrompt(s, turns).includes(t)));
  }
  console.log('');
  console.table(rows);
  check('no network calls', netCalls === 0, netCalls);
}

async function health() {
  const PAUSE = A.PAUSE_FILE;
  // 1 · error classes, from the analyser's own log
  const k = (m, b = 'cli') => A.classifyError(m, b);
  check('expired OAuth → auth', k('cli: Failed to authenticate: OAuth session expired and could not be refreshed').kind === 'auth');
  check('not logged in → auth', k('cli: Not logged in · Please run /login').kind === 'auth');
  check('auth fix names /login on the CLI path', has(k('cli: Not logged in · Please run /login').fix, '/login'));
  check('api 401 → auth, fix names the API key', k('api 401: {"type":"authentication_error"}', 'api').kind === 'auth' && has(k('api 401: x', 'api').fix, 'ANTHROPIC_API_KEY'));
  const lim = k("cli: You've hit your session limit · resets 5:30am (America/Los_Angeles)");
  check('session limit → limit, with the reset time', lim.kind === 'limit' && lim.reason === 'usage limit hit · resets 5:30am' && lim.fix === 'wait until 5:30am', lim);
  check('api 429 → limit', k('api 429: rate_limit_error', 'api').kind === 'limit');
  check('timeout → transient', k('spawnSync /usr/local/bin/claude ETIMEDOUT').kind === 'transient');
  check('bad JSON → transient', k('Unexpected token } in JSON at position 12').kind === 'transient');

  // 2 · a sign-in failure pauses the analyser and notifies once
  const c = buildChat('demo-health', 'add dark mode to the settings page', 'Dark mode toggle added to settings.');
  let calls = 0;
  const counting = fn => async (...a) => { calls++; return fn(...a); };
  const ok1 = await A.analyzeOnce(c.sid, c.tp, { model: counting(failing('cli: Failed to authenticate: OAuth session expired and could not be refreshed')), force: true });
  const m = JSON.parse(fs.readFileSync(PAUSE, 'utf8'));
  check('auth error: the run fails', ok1 === false);
  check('auth error: pause marker written', m.state === 'paused' && m.kind === 'auth' && m.reason === 'sign-in expired', m);
  const mins = (Date.parse(m.until) - Date.now()) / 60000;
  check('auth error: paused for about 10 minutes', mins > 9 && mins <= 10.1, mins.toFixed(2));
  await A.analyzeOnce(c.sid, c.tp, { model: counting(failing('cli: Not logged in · Please run /login')), force: true });
  await waitFor(() => notified().length > 0);
  await sleep(200);
  check('auth error: one notification, not one per failure', notified().filter(l => has(l, 'AI paused')).length === 1, notified());
  calls = 0;
  const ok3 = await A.analyzeOnce(c.sid, c.tp, { model: counting(answer({ goal: 'x' })) });
  check('while paused: the next reply is skipped without calling the model', ok3 === false && calls === 0, { ok3, calls });
  check('while paused: the log says why', has(fs.readFileSync(path.join(HOME, 'pulse.log'), 'utf8'), 'skip: AI paused (sign-in expired)'));

  // 3 · all three views say so, with the fix
  const sl = statusline(c);
  check('statusline: "AI paused" with the reason and the fix', has(sl, '⚠ AI paused · sign-in expired — run claude in a terminal, then /login'), sl);
  let p = dashboard();
  check('dashboard JSON: ai.state paused, reason and fix', p.ai.state === 'paused' && p.ai.reason === 'sign-in expired' && has(p.ai.fix, '/login'), p.ai);
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard page: renders an AI-paused banner', has(html, 'id="ai"') && has(html, '⚠ AI paused') && has(html, "ai.state === 'paused'"));
  const mb = menubar(p);
  check('menu bar: "AI paused" line and its fix', has(mb, '⚠ AI paused · sign-in expired') && has(mb, 'fix: run claude in a terminal, then /login'), mb);
  check('menu bar: the title carries the warning mark', has(mb.split('\n')[0], '⚠'), mb.split('\n')[0]);

  // 4 · a card older than the latest reply is marked stale
  const ago = n => new Date(Date.now() - n * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  editState(c, s => { s.analyzed_at = ago(20); s.stopped_at = ago(2); });
  const sl2 = statusline(c);
  check('statusline: stale card says how old it is', has(sl2, '◷ card 20m old'), sl2);
  p = dashboard();
  const sess = p.sessions.find(s => s.id === c.sid), proj = p.projects.find(x => x.name === 'demo-health');
  check('dashboard JSON: session and project marked stale', sess.stale === true && sess.stale_min === 20 && proj && proj.stale === true, { sess: [sess.stale, sess.stale_min], proj: proj && proj.stale });
  check('dashboard page: renders the stale tag', has(html, '◷ card ${p.stale_min}m old'));
  editState(c, s => { s.analyzed_at = ago(1); s.stopped_at = ago(2); });
  check('a card newer than the latest reply is not stale', !has(statusline(c), 'card') && dashboard().sessions.find(s => s.id === c.sid).stale === false);

  // 5 · the next success clears the pause
  const ok4 = await A.analyzeOnce(c.sid, c.tp, { model: answer({ goal: 'Dark mode in settings', mode: 'build', now: 'toggle wired', phases: [{ name: 'Toggle', pct: 100, weight: 1 }] }), force: true });
  check('recovery: a successful run removes the marker', ok4 === true && !fs.existsSync(PAUSE));
  check('recovery: statusline and dashboard drop the warning', !has(statusline(c), 'AI paused') && dashboard().ai.state === 'ok');
  check('recovery: the log says "AI resumed"', has(fs.readFileSync(path.join(HOME, 'pulse.log'), 'utf8'), 'AI resumed'));

  // 6 · a usage limit pauses with its reset time; a timeout does not pause
  await A.analyzeOnce(c.sid, c.tp, { model: failing("cli: You've hit your session limit · resets 5:30am (America/Los_Angeles)"), force: true });
  check('limit: paused with the reset time', has(statusline(c), 'usage limit hit · resets 5:30am — wait until 5:30am'), statusline(c));
  fs.unlinkSync(PAUSE);
  await A.analyzeOnce(c.sid, c.tp, { model: failing('spawnSync claude ETIMEDOUT'), force: true });
  check('timeout: no pause', !fs.existsSync(PAUSE));
  check('no network calls', netCalls === 0, netCalls);
}

async function needsYou() {
  const line2 = s => s.split('\n')[1] || '';
  // 1 · a permission prompt
  const c = chat('demo-perm');
  append(c, rec.user('deploy the preview build'), rec.tool('p1', 'Bash', { command: 'npm run deploy:preview' }));
  hook(c, 'UserPromptSubmit', { prompt: 'deploy the preview build' });
  fs.utimesSync(c.tp, new Date(Date.now() - 60000), new Date(Date.now() - 60000));   // the transcript stops while the prompt is open
  hook(c, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  let s = readState(c);
  check('permission prompt → needs you', s.health.state === 'needs_you' && s.waiting_on_you && s.waiting_on_you.kind === 'permission', s.health);
  check('permission prompt: the detail says what it needs', s.health.detail === 'permission to use Bash', s.health.detail);
  let sl = statusline(c);
  check('statusline: badge and the permission text', has(sl, '⏸ needs you') && has(line2(sl), '⏸ permission to use Bash'), sl);
  let p = dashboard();
  check('dashboard JSON: needs you with the detail', p.sessions.find(x => x.id === c.sid).health_detail === 'permission to use Bash' && p.totals.needs_you >= 1);
  let mb = menubar(p);
  check('menu bar: "waiting on you — permission to use Bash"', has(mb, 'waiting on you — permission to use Bash'), mb);
  await waitFor(() => notified().some(l => has(l, 'needs you')));
  check('a notification goes out', notified().some(l => has(l, 'demo-perm') && has(l, 'needs you')), notified());
  // answered: the transcript moves on
  append(c, rec.result('p1', 'deployed'));
  const later = new Date((Date.parse(s.waiting_on_you.at) + 10000));
  fs.utimesSync(c.tp, later, later);
  check('permission answered: the statusline lets go', !has(statusline(c), 'needs you'), statusline(c));
  check('permission answered: the dashboard lets go', dashboard().sessions.find(x => x.id === c.sid).health === 'active');

  // 2 · other notifications are ignored
  const c2 = chat('demo-idle');
  append(c2, rec.user('rename the helper'), rec.say('Renamed it.'));
  hook(c2, 'UserPromptSubmit', { prompt: 'rename the helper' });
  hook(c2, 'Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  check('idle_prompt is ignored', readState(c2).health.state === 'active');

  // 3 · a closing question in the reply
  const ask = (name, text) => { const x = chat(name); append(x, rec.user('add a login form')); hook(x, 'UserPromptSubmit', { prompt: 'add a login form' }); append(x, rec.say(text)); hook(x, 'Stop'); return readState(x); };
  s = ask('demo-q1', "I've added the login form with validation.\n\nShould I also add a password reset link?");
  check('closing question → needs you', s.health.state === 'needs_you' && s.health.detail === 'asked: Should I also add a password reset link?', s.health);
  check('closing question: waiting_on_you holds the text', s.waiting_on_you && s.waiting_on_you.kind === 'reply' && s.waiting_on_you.text === 'Should I also add a password reset link?', s.waiting_on_you);
  sl = statusline({ sid: 'eval-demo-q1' });
  check('statusline: shows the question', has(line2(sl), '⏸ asked: Should I also add a password reset link?'), sl);
  s = ask('demo-q2', 'Tests pass. Want me to commit?');
  check('question after a statement: only the question is kept', s.health.detail === 'asked: Want me to commit?', s.health.detail);
  s = ask('demo-q3', 'Two ways to store sessions. Which do you prefer?\n\n1. Postgres table\n2. Signed cookie');
  check('question followed by a list of options → needs you', s.health.state === 'needs_you' && s.health.detail === 'asked: Which do you prefer?', s.health);
  s = ask('demo-q4', '**Should I keep the old endpoint for a release?**');
  check('bold question → needs you', s.health.detail === 'asked: Should I keep the old endpoint for a release?', s.health.detail);
  s = ask('demo-n1', 'Done. The form validates email and password, and all 12 tests pass.');
  check('a plain summary is not a question', s.health.state === 'active' && !s.waiting_on_you, s.health);
  s = ask('demo-n2', 'Why did it fail? The config was missing a key. Fixed it, and the tests pass now.');
  check('a question answered in the same reply is not a question', s.health.state === 'active', s.health);
  // the user replies: the wait clears
  const q1 = { sid: 'eval-demo-q1', cwd: path.join(WORK, 'demo-q1'), tp: path.join(WORK, 'demo-q1', 'transcript.jsonl') };
  hook(q1, 'UserPromptSubmit', { prompt: 'yes, add it' });
  s = readState(q1);
  check('the next prompt clears the wait', s.health.state === 'active' && s.waiting_on_you === null, s);

  // 4 · AskUserQuestion: the dialog opens, then is answered
  const c4 = chat('demo-ask');
  append(c4, rec.user('add sign-in'));
  hook(c4, 'UserPromptSubmit', { prompt: 'add sign-in' });
  const q = { questions: [{ question: 'Which sign-in provider should I use?', header: 'Auth', options: [{ label: 'Email link' }, { label: 'GitHub' }], multiSelect: false }] };
  append(c4, rec.tool('a1', 'AskUserQuestion', q));
  const out = hook(c4, 'PreToolUse', { tool_name: 'AskUserQuestion', tool_input: q });
  s = readState(c4);
  check('AskUserQuestion opens → needs you with the question', s.health.state === 'needs_you' && s.health.detail === 'asked: Which sign-in provider should I use?', s.health);
  check('PreToolUse prints nothing (never takes a permission decision)', out === '', out);
  hook(c4, 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use AskUserQuestion' });
  check('a permission notice during the dialog keeps the question', readState(c4).health.detail === 'asked: Which sign-in provider should I use?', readState(c4).health);
  check('statusline: shows the question', has(line2(statusline(c4)), '⏸ asked: Which sign-in provider should I use?'), statusline(c4));
  hook(c4, 'PostToolUse', { tool_name: 'AskUserQuestion', tool_input: q, tool_response: {} });
  s = readState(c4);
  check('AskUserQuestion answered → active, reading your reply', s.health.state === 'active' && s.now === 'reading your reply' && s.waiting_on_you === null, s);

  // 5 · blockers the analyser found reach the dashboard
  const c5 = buildChat('demo-blocked', 'wire the payments webhook', 'The handler is in; it cannot be tested until the signing secret exists.');
  await A.analyzeOnce(c5.sid, c5.tp, { force: true, model: answer({ goal: 'Payments webhook', mode: 'build', now: 'handler written', blockers: ['no sandbox signing secret', 'webhook URL not registered'], phases: [{ name: 'Handler', pct: 80, weight: 1 }] }) });
  p = dashboard();
  const proj = p.projects.find(x => x.name === 'demo-blocked');
  check('dashboard JSON: project blockers', proj && proj.blockers.join('|') === 'no sandbox signing secret|webhook URL not registered', proj && proj.blockers);
  check('dashboard JSON: session blockers', proj && proj.sessions[0].blockers.length === 2);
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard page: renders a blockers section', has(html, '<h5>blockers</h5><div class="blockers">'));
  check('no network calls', netCalls === 0, netCalls);
}

// A demo chat with edits only: no test run, no commit. `extra` adds tool steps before the closing line.
function editChat(name, prompt, closing, extra = []) {
  const c = chat(name);
  append(c,
    rec.user(prompt),
    rec.tool(`${name}-1`, 'Edit', { file_path: `${c.cwd}/src/app.js` }), rec.result(`${name}-1`, 'ok'),
    ...extra.flatMap(([id, tool, input, out]) => [rec.tool(`${name}-${id}`, tool, input), rec.result(`${name}-${id}`, out)]),
    rec.say(closing));
  hook(c, 'UserPromptSubmit', { prompt });
  hook(c, 'Stop');
  return c;
}
const line1 = sl => sl.split('\n')[0];
const card = (o = {}) => ({ goal: 'Cart page with running total', mode: 'build', now: 'editing the cart', done: false, scope_changed: false, blockers: [],
  phases: [{ name: 'Cart model', pct: 90, weight: 1 }, { name: 'Cart page', pct: 90, weight: 1 }], ...o });
const META = { cost: 0, backend: 'cli', ms: 1, tokens: { in: 0, out: 0 } };

async function number() {
  // 1 · an AI estimate climbs at most 25 points per update, and stops short of 100 with no evidence
  const c1 = editChat('demo-climb', 'add a cart page with a running total', 'The cart page is in.');
  const start = readState(c1).overall;
  const seen = [start];
  for (let i = 0; i < 5; i++) {
    await A.analyzeOnce(c1.sid, c1.tp, { force: true, model: answer(card({ phases: [{ name: 'Cart model', pct: 100, weight: 1 }, { name: 'Cart page', pct: 100, weight: 1 }] })) });
    seen.push(readState(c1).overall);
  }
  let s = readState(c1);
  check('AI estimate: source is llm', s.source === 'llm', s.source);
  check('AI estimate: the first update rises 25 points, not to 100', seen[1] === start + 25, seen);
  check('AI estimate: no single update rises more than 25 points', seen.every((v, i) => i === 0 || v - seen[i - 1] <= 25), seen);
  check('AI estimate: every phase at 100% but no test run or commit → stays at 95', s.overall === 95, seen);
  const jumps = s.history.map(h => h[1]).filter((v, i, a) => i > 0 && v - a[i - 1] > 25);
  check('AI estimate: history has no jump over 25 points', jumps.length === 0, s.history);

  // 2 · Claude says done, nothing backs it up → not 100, not "done", labelled
  const c2 = editChat('demo-said', 'fix the crash when a note has no title', 'Done! The crash is fixed.');
  await A.analyzeOnce(c2.sid, c2.tp, { force: true, model: answer(card({ goal: 'Fix crash on untitled notes', mode: 'fix', done: true,
    phases: [{ name: 'Fix', pct: 100, weight: 1 }] })) });
  s = readState(c2);
  check('says done, no evidence: below 100', s.overall < 100, s.overall);
  check('says done, no evidence: health is not "done"', s.health.state !== 'done', s.health);
  check('says done, no evidence: claimed_done is set', s.claimed_done === true, s.claimed_done);
  let sl = statusline(c2);
  check('statusline: "says done · not verified"', has(sl, 'says done · not verified'), sl);
  check('statusline: no "✓ done" badge', !has(sl, '✓ done'), sl);
  let p = dashboard();
  let proj = p.projects.find(x => x.name === 'demo-said');
  check('dashboard JSON: project and chat carry claimed_done', proj && proj.claimed_done === true && proj.sessions[0].claimed_done === true, proj && { p: proj.claimed_done, s: proj.sessions[0].claimed_done });
  let mb = menubar(p);
  check('menu bar: "says done, not verified"', has(mb, 'says done, not verified'), mb);
  hook(c2, 'UserPromptSubmit', { prompt: 'it still crashes on an empty note' });
  check('a new message clears "says done"', readState(c2).claimed_done === false);

  // 3 · done backed by a green test run → 100 and done at once
  const c3 = buildChat('demo-tested', 'fix the crash when a note has no title', 'Fixed. 12 tests pass.');
  await A.analyzeOnce(c3.sid, c3.tp, { force: true, model: answer(card({ goal: 'Fix crash on untitled notes', mode: 'fix', done: true, phases: [{ name: 'Fix', pct: 100, weight: 1 }] })) });
  s = readState(c3);
  check('says done + green tests: 100 and done', s.overall === 100 && s.health.state === 'done', { overall: s.overall, health: s.health });
  check('says done + green tests: the reason names the evidence', has(s.health.detail, 'tests pass'), s.health.detail);
  check('says done + green tests: no claimed_done', s.claimed_done === false);

  // 4 · done backed by a commit
  const c4 = editChat('demo-committed', 'rename the settings screen', 'Renamed and committed.',
    [[2, 'Bash', { command: 'git commit -am "rename settings"' }, '[main 1a2b3c] rename settings']]);
  await A.analyzeOnce(c4.sid, c4.tp, { force: true, model: answer(card({ goal: 'Rename the settings screen', done: true, phases: [{ name: 'Rename', pct: 100, weight: 1 }] })) });
  s = readState(c4);
  check('says done + a commit: 100 and done', s.overall === 100 && s.health.state === 'done' && has(s.health.detail, 'committed'), { overall: s.overall, health: s.health });

  // 5 · every todo done → 100 (the hook owns the number)
  const c5 = editChat('demo-todos', 'add dark mode', 'Dark mode is in.');
  const todos = [{ content: 'Add theme tokens', status: 'completed', activeForm: 'Adding theme tokens' }, { content: 'Wire the toggle', status: 'completed', activeForm: 'Wiring the toggle' }];
  hook(c5, 'PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos }, tool_response: {} });
  await A.analyzeOnce(c5.sid, c5.tp, { force: true, model: answer(card({ goal: 'Dark mode', done: true })) });
  s = readState(c5);
  check('every todo done: 100, source todos', s.overall === 100 && s.source === 'todos', { overall: s.overall, source: s.source });
  check('statusline: names the source "todos"', /100% ▰+ todos/.test(line1(statusline(c5))), line1(statusline(c5)));

  // 6 · every % names its source
  sl = line1(statusline(c1));
  check('statusline: an AI estimate says "AI est"', /\d+% [▰▱]+ AI est/.test(sl), sl);
  editState(c1, x => { x.source = 'plan'; });
  check('statusline: a plan number says "plan"', /\d+% [▰▱]+ plan/.test(line1(statusline(c1))), line1(statusline(c1)));
  editState(c1, x => { x.source = 'llm'; });
  p = dashboard();
  check('dashboard JSON: every project and chat has a source', p.projects.every(x => ['plan', 'todos', 'llm', 'heuristic'].includes(x.source) && x.sessions.every(y => y.source)), p.projects.map(x => x.source));
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard page: labels plan / todos / AI estimate', has(html, "plan: 'plan', todos: 'todos', llm: 'AI estimate'") && has(html, 'srcLabel(p.source)') && has(html, 'srcLabel(s.source)'));
  mb = menubar(p);
  check('menu bar: chat lines name the source', /\d+% AI est/.test(mb) && /100% todos/.test(mb), mb);

  // 7 · plan-tracked numbers are unchanged: ticks win, no cap, the old done rule
  const plan = { countable: true, file: 'PLAN.md', name: 'PLAN.md', pct: 80, done: 8, total: 10, open: [], phases: [{ name: 'Build', pct: 80, total: 10, done: 8 }] };
  const fresh = { overall: 0, source: 'heuristic', phases: [], stats: { edits: 1 }, health: { state: 'active', detail: '' }, _plan: plan };
  const m = A.merge(fresh, card({ done: true, phases: [{ name: 'Build', pct: 100, weight: 1 }] }), META, 10);
  check('plan: the % is the plan\'s ticks (0 → 80 in one update)', m.overall === 80 && m.source === 'plan', { overall: m.overall, source: m.source });
  check('plan: done works as before, no "says done" label', m.health.state === 'done' && m.claimed_done === false, { health: m.health, claimed: m.claimed_done });
  check('no network calls', netCalls === 0, netCalls);
}

async function modes() {
  const talk = editChat('demo-chat', 'what is the difference between a mutex and a semaphore?', 'A mutex has one owner; a semaphore counts.');
  await A.analyzeOnce(talk.sid, talk.tp, { force: true, model: answer({ goal: 'Mutex versus semaphore', mode: 'conversation', now: 'explaining the difference', done: false, scope_changed: false, blockers: [], phases: [] }) });
  const look = editChat('demo-read', 'how does the image pipeline work here?', 'Images are resized, then uploaded.');
  await A.analyzeOnce(look.sid, look.tp, { force: true, model: answer({ goal: 'Understand the image pipeline', mode: 'explore', now: 'reading the resize step', done: false, scope_changed: false, blockers: [], phases: [{ name: 'Read code', pct: 40, weight: 1 }] }) });
  const work = editChat('demo-build', 'add a cart page', 'The cart page is half done.');
  await A.analyzeOnce(work.sid, work.tp, { force: true, model: answer(card({ phases: [{ name: 'Cart page', pct: 40, weight: 1 }] })) });

  const pctRe = /\d+%/;
  let sl = statusline(talk);
  check('statusline, conversation: says "chatting", no % anywhere', has(line1(sl), 'chatting') && !pctRe.test(sl), sl);
  sl = statusline(look);
  check('statusline, explore: says "exploring", no % on line 1', has(line1(sl), 'exploring') && !pctRe.test(line1(sl)), sl);
  check('statusline, build: still shows its %', pctRe.test(line1(statusline(work))), statusline(work));

  const p = dashboard();
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard JSON: modes reach the page', ['demo-chat:conversation', 'demo-read:explore', 'demo-build:build'].every(k => { const [n, md] = k.split(':'); const x = p.projects.find(y => y.name === n); return x && x.mode === md && x.sessions[0].mode === md; }));
  check('dashboard page: talk-only rows and chat lines show — and no source', has(html, "talkOnly(s) ? '—' : s.overall + '%'") && has(html, "noPct ? '—' : p.pct + '%'") && has(html, "talkOnly(s) ? '' : srcLabel(s.source)"));

  const mb = menubar(p).split('\n');
  const block = name => { const i = mb.findIndex(l => has(l, name) && !l.startsWith('--')); const out = [mb[i]]; for (let k = i + 1; k < mb.length && mb[k].startsWith('--'); k++) out.push(mb[k]); return i < 0 ? [] : out; };
  const chatBlock = block('demo-chat'), readBlock = block('demo-read'), buildBlock = block('demo-build');
  check('menu bar, conversation: no % on the project line or its chat lines', chatBlock.length > 1 && chatBlock.every(l => !pctRe.test(l.split('|')[0])), chatBlock);
  check('menu bar, explore: no % on the project line or its chat lines', readBlock.length > 1 && readBlock.filter(l => !has(l, 'Read code')).every(l => !pctRe.test(l.split('|')[0])), readBlock);
  check('menu bar, build: the chat line keeps its %', buildBlock.some(l => l.startsWith('--') && /\d+% AI est/.test(l)), buildBlock);
  const counted = p.projects.filter(x => x.health === 'active' && !['explore', 'conversation'].includes(x.mode)).map(x => x.pct);
  const avg = Math.round(counted.reduce((a, b) => a + b, 0) / counted.length), cells = Math.floor((avg + 10) / 20);
  check('menu bar title: the average leaves out talk-only chats', counted.length === 1 && has(mb[0], '▰'.repeat(cells) + '▱'.repeat(5 - cells)), { title: mb[0], counted });
  check('no network calls', netCalls === 0, netCalls);
}

async function goal() {
  const words = s => String(s).trim().split(/\s+/).length;
  // 1 · the prompt carries the latest request on its own line
  const st = { first_prompt: 'add a cart page with a running total', last_prompt: 'now make checkout work offline' };
  const pr = A.buildPrompt(st, ['user: now make checkout work offline']);
  check('prompt: LATEST REQUEST on its own line', pr.split('\n').includes('LATEST REQUEST: "now make checkout work offline"'), pr);
  check('prompt: no LATEST REQUEST when it is the first request', !has(A.buildPrompt({ first_prompt: 'x y', last_prompt: 'x y' }, ['user: x y']), 'LATEST REQUEST'));
  check('system prompt: tells the model to use LATEST REQUEST', has(A.SYSTEM, 'LATEST REQUEST') && has(A.SYSTEM, 'Check the LATEST REQUEST'));

  // 2 · a long goal is cut to 12 words
  const c = editChat('demo-goal', 'add a cart page with a running total', 'The cart page is in.');
  const long = 'Build a cart page that shows every item with its price and a running total that updates live when quantities change';
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card({ goal: long })) });
  let s = readState(c);
  check('goal: at most 12 words', words(s.goal) <= 12, s.goal);
  check('goal: the cut keeps the opening words', s.goal.startsWith('Build a cart page that shows every item'), s.goal);
  const first = s.goal;

  // 3 · a different goal without a change of direction does not move it
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card({ goal: 'Cart page' })) });
  s = readState(c);
  check('no scope change: goal kept, no history', s.goal === first && s.goal_history.length === 0, { goal: s.goal, h: s.goal_history });

  // 4 · the chat changes direction → new goal, old one kept
  append(c, rec.user('forget the cart for now, fix lost edits when syncing offline'), rec.tool('g-2', 'Read', { file_path: `${c.cwd}/src/sync.js` }), rec.result('g-2', 'queue'), rec.say('Looking at the sync queue.'));
  hook(c, 'UserPromptSubmit', { prompt: 'forget the cart for now, fix lost edits when syncing offline' });
  hook(c, 'Stop');
  check('prompt: the new request reaches the model', has(A.buildPrompt(readState(c), ['x']), 'LATEST REQUEST: "forget the cart for now, fix lost edits when syncing offline"'));
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card({ goal: 'Fix lost edits when syncing offline', mode: 'fix', scope_changed: true, phases: [{ name: 'Find cause', pct: 20, weight: 1 }] })) });
  s = readState(c);
  check('scope change: goal replaced', s.goal === 'Fix lost edits when syncing offline', s.goal);
  check('scope change: old goal kept in goal_history', s.goal_history.length === 1 && s.goal_history[0].goal === first && !!s.goal_history[0].until, s.goal_history);
  check('scope change: flagged', s.scope_changed === true);
  let sl = line1(statusline(c));
  check('statusline: ↗ before the new goal', has(sl, '↗ Fix lost edits when syncing offline'), sl);
  const p = dashboard();
  const sess = p.projects.find(x => x.name === 'demo-goal').sessions[0];
  check('dashboard JSON: chat carries scope_changed and the old goal', sess.scope_changed === true && sess.goal_history[0].goal === first, sess);
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard page: ↗ with the old goal on hover', has(html, '${goalMark(s)}') && has(html, "' — was: '"));
  check('menu bar: ↗ before the goal', has(menubar(p), '↗ Fix lost edits when syncing offline'), menubar(p));

  // 5 · history is capped; a hand-set goal never moves
  for (let i = 0; i < 12; i++) await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card({ goal: `Goal number ${i}`, scope_changed: true })) });
  check('goal_history: at most 10 entries', readState(c).goal_history.length === 10, readState(c).goal_history.length);
  editState(c, x => { x.goal = 'Hand-set goal'; x.goal_locked = true; x.scope_changed = false; x.goal_history = []; });   // what `pulse goal <text>` writes
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card({ goal: 'Something else', scope_changed: true })) });
  s = readState(c);
  check('a hand-set goal never moves and leaves no history', s.goal === 'Hand-set goal' && s.goal_history.length === 0, { goal: s.goal, h: s.goal_history });
  check('a hand-set goal shows no ↗', s.scope_changed === false && !has(line1(statusline(c)), '↗'), line1(statusline(c)));
  check('no network calls', netCalls === 0, netCalls);
}

// ---------------------------------------------------------------- 5 · phases
const P = require('./plan.js');
const SHOP = ['Products list loads', 'Add to cart works', 'Cart shows a running total', 'Remove from cart works', 'Cart survives a reload',
  'Save a card at checkout', 'Saved cards list', 'Delete a saved card', 'Expired card warning', 'Pay with a saved card',
  'Order confirmation email', 'Failed payment page', 'Production deploy', 'Uptime check'];
// A house-style plan: prose headings around one "Done looks like" list.
function housePlan(items, ticked) {
  return ['# Demo shop — PLAN', '', '<!-- pulse -->', '', '## Goal', '', 'A small shop with a cart and saved cards.', '',
    '## Done looks like', '', ...items.map((t, i) => `- [${ticked.includes(i) ? 'x' : ' '}] ${t} — \`npm test\``), '',
    '## Approach', '', 'One page at a time, tests first.', '', '## Launch day', '', 'Announce once the uptime check is green.', ''].join('\n');
}
const SHOP_STAGES = { stages: [{ name: 'Cart', items: [0, 1, 2, 3, 4] }, { name: 'Saved cards', items: [5, 6, 7, 8, 9] }, { name: 'Launch', items: [10, 11, 12, 13] }] };
let stageCalls = 0, stageAsk = null;
const stager = j => async (user, o) => { stageCalls++; stageAsk = { user, o }; return { json: j, cost: 0.0004, backend: 'cli', ms: 1, tokens: { in: 0, out: 0 } }; };
const touch = f => { const t = new Date(Date.now() + 2000 + Math.random() * 1000); fs.utimesSync(f, t, t); };

async function phases() {
  // 1 · headings with no checkboxes are not phases; the numbers are unchanged
  const six = [0, 1, 2, 3, 4, 5];
  let pp = P.parsePlan(housePlan(SHOP, six));
  check('house plan: the only phase is "Done looks like"', pp.phases.map(p => p.name).join() === 'Done looks like', pp.phases.map(p => p.name));
  check('house plan: 6 of 14 ticked = 43%', pp.done === 6 && pp.total === 14 && pp.pct === 43, { done: pp.done, total: pp.total, pct: pp.pct });
  pp = P.parsePlan(['## Build', '- [x] a', '- [x] b', '- [ ] c', '## Notes on build', 'prose', '## Ship', '- [ ] d', '- [ ] e', '## Afterwards', 'more prose', ''].join('\n'));
  check('multi-phase plan: empty headings dropped, between and after', pp.phases.map(p => p.name).join() === 'Build,Ship', pp.phases.map(p => p.name));
  check('multi-phase plan: 2 of 5 ticked = 40%', pp.done === 2 && pp.total === 5 && pp.pct === 40, { done: pp.done, total: pp.total, pct: pp.pct });
  pp = P.parsePlan(['## Build', '- [x] a', '- [x] b', '- [ ] c', '## Later', '- [ ] TBD', ''].join('\n'));
  check('a heading with only placeholder boxes still shows (work not scoped yet)', pp.phases.map(p => p.name).join() === 'Build,Later', pp.phases.map(p => p.name));

  // 2 · a single long list asks for stages; nothing else does
  const root = path.join(WORK, 'demo-staged');
  fs.mkdirSync(root, { recursive: true });
  const planFile = path.join(root, 'PLAN.md');
  fs.writeFileSync(planFile, housePlan(SHOP, six));
  let pf = P.planFor(root);
  check('no saved stages: one phase, and a request for stages', pf.phases.length === 1 && pf.stage_request && pf.stage_request.items.length === 14, { phases: pf.phases.map(p => p.name), req: !!pf.stage_request });
  check('no saved stages: still 43%', pf.pct === 43 && pf.source === 'plan', { pct: pf.pct, source: pf.source });
  const two = path.join(WORK, 'demo-twophase'); fs.mkdirSync(two, { recursive: true });
  fs.writeFileSync(path.join(two, 'PLAN.md'), ['<!-- pulse -->', '## Build', ...SHOP.slice(0, 5).map(t => `- [ ] ${t}`), '## Ship', ...SHOP.slice(5, 9).map(t => `- [ ] ${t}`), ''].join('\n'));
  check('a plan with two real phases is never regrouped', !P.planFor(two).stage_request, P.planFor(two).phases.map(p => p.name));
  const short = path.join(WORK, 'demo-short'); fs.mkdirSync(short, { recursive: true });
  fs.writeFileSync(path.join(short, 'PLAN.md'), housePlan(SHOP.slice(0, 5), [0]));
  check('a single list under 6 items is left as it is', !P.planFor(short).stage_request);

  // 3 · the analyser groups it once, in the same run; the % does not move
  const c = buildChat('demo-staged', 'add saved cards to the checkout', 'Saved cards are listed at checkout. Tests pass.');
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card()), resolve, stageModel: stager(SHOP_STAGES) });
  check('one grouping call', stageCalls === 1, stageCalls);
  check('the grouping call uses its own short prompt', stageAsk && stageAsk.o && stageAsk.o.system === A.STAGE_SYSTEM && stageAsk.o.max_tokens <= 400, stageAsk && stageAsk.o);
  check('the grouping prompt lists every item by number', stageAsk && has(stageAsk.user, '0. Products list loads') && has(stageAsk.user, '13. Uptime check'), stageAsk && stageAsk.user);
  check('the grouping prompt asks for outcomes, not activities', has(A.STAGE_SYSTEM, 'names an outcome') && has(A.STAGE_SYSTEM, 'never an activity'));
  pf = P.planFor(root);
  check('stages: Cart ✓ · Saved cards 20% · Launch 0%', pf.phases.map(p => `${p.name}:${p.pct}`).join() === 'Cart:100,Saved cards:20,Launch:0', pf.phases.map(p => `${p.name}:${p.pct}`));
  check('stages: totals add up to the list (14)', pf.phases.reduce((n, p) => n + p.total, 0) === 14 && pf.total === 14);
  check('stages: the % is still ticked ÷ total (43)', pf.pct === 43, pf.pct);
  check('stages: marked as display-only stages', pf.phases.every(p => p.stage) && pf.staged && pf.staged.from === 'Done looks like', pf.staged);
  let s = readState(c);
  check('chat card: phases are the stages, number 43 from the plan', s.phases.map(p => p.name).join() === 'Cart,Saved cards,Launch' && s.overall === 43 && s.source === 'plan', { phases: s.phases.map(p => p.name), overall: s.overall, source: s.source });
  check('chat card: the grouping call is booked to the analyser', s.analysis && s.analysis.cost_usd >= 0.0004, s.analysis);

  // 4 · the views show the stages
  const sl = statusline(c);
  check('statusline: Cart ✓ · Saved cards ◐ 20% · Launch ○', has(sl, 'Cart ✓') && has(sl, 'Saved cards ◐ 20%') && has(sl, 'Launch ○'), sl);
  let p = dashboard();
  let proj = p.projects.find(x => x.name === 'demo-staged');
  check('dashboard JSON: the project shows 3 stages at 43%', proj && proj.phases.length === 3 && proj.phases.every(x => x.stage) && proj.pct === 43, proj && { phases: proj.phases, pct: proj.pct });
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard page: stages are labelled as grouped, with the ticked count', has(html, 'data-staged') && has(html, 'still ${p.plan_counts.done} of ${p.plan_counts.total} ticked'));
  check('menu bar: shows the stage names', has(menubar(p), 'Saved cards'), menubar(p));

  // 5 · ticking a box keeps the stages and makes no call; editing the list asks again
  fs.writeFileSync(planFile, housePlan(SHOP, [...six, 6])); touch(planFile);
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card()), resolve, stageModel: stager(SHOP_STAGES) });
  pf = P.planFor(root);
  check('a tick: no new grouping call', stageCalls === 1, stageCalls);
  check('a tick: Saved cards 40%, overall 50%', pf.phases[1].pct === 40 && pf.pct === 50, { stage: pf.phases[1], pct: pf.pct });
  const edited = SHOP.map((t, i) => (i === 13 ? 'Uptime check every minute' : t));
  fs.writeFileSync(planFile, housePlan(edited, [...six, 6])); touch(planFile);
  check('an edit to the list: stages are asked for again', !!P.planFor(root).stage_request);
  await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card()), resolve, stageModel: stager(SHOP_STAGES) });
  check('an edit to the list: one new grouping call', stageCalls === 2, stageCalls);

  // 6 · bad answers are refused and not retried for 6 h; a failure never pauses the analyser
  const V = P.validStages;
  check('validate: 2 stages refused', V([{ name: 'A', items: [0, 1, 2] }, { name: 'B', items: [3, 4, 5] }], 6) === null);
  check('validate: 6 stages refused', V([0, 1, 2, 3, 4, 5].map(i => ({ name: `S${i}`, items: [i] })), 6) === null);
  check('validate: an item left out refused', V([{ name: 'A', items: [0, 1] }, { name: 'B', items: [2, 3] }, { name: 'C', items: [4] }], 6) === null);
  check('validate: an item twice refused', V([{ name: 'A', items: [0, 1] }, { name: 'B', items: [1, 2, 3] }, { name: 'C', items: [4, 5] }], 6) === null);
  check('validate: a long name refused', V([{ name: 'Implementation of the whole cart flow', items: [0, 1] }, { name: 'B', items: [2, 3] }, { name: 'C', items: [4, 5] }], 6) === null);
  check('validate: a good answer accepted', !!V([{ name: 'A', items: [0, 1] }, { name: 'B', items: [2, 3] }, { name: 'C', items: [4, 5] }], 6));
  const other = SHOP.map(t => `${t} (v2)`);
  fs.writeFileSync(planFile, housePlan(other, six)); touch(planFile);
  const ok1 = await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card()), resolve, stageModel: stager({ stages: [{ name: 'Everything', items: [0] }] }) });
  pf = P.planFor(root);
  check('bad answer: the card is still written', ok1 === true);
  check('bad answer: falls back to the one list, 43%', pf.phases.length === 1 && pf.phases[0].name === 'Done looks like' && pf.pct === 43, pf.phases.map(p => p.name));
  check('bad answer: not asked again for 6 h', !pf.stage_request);
  const thirdList = SHOP.map(t => `${t} (v3)`);
  fs.writeFileSync(planFile, housePlan(thirdList, six)); touch(planFile);
  const ok2 = await A.analyzeOnce(c.sid, c.tp, { force: true, model: answer(card()), resolve, stageModel: failing('Invalid API key · Please run /login') });
  check('grouping error: the card is still written and the AI is not paused', ok2 === true && !fs.existsSync(A.PAUSE_FILE), { ok2, paused: fs.existsSync(A.PAUSE_FILE) });

  // 7 · chat-inferred phases name outcomes
  check('prompt: phases name outcomes, never activities', has(A.SYSTEM, 'Name each phase for an outcome') && has(A.SYSTEM, 'never an activity'));
  check('no network calls', netCalls === 0, netCalls);
}

// ---------------------------------------------------------------- 6 · cost
// The replay set: demo chats shaped like two months of real use on one machine (measured privately,
// totals only): chat lengths of 5/18/59 replies at the 25/50/75th percentiles (a long tail); 17% of
// replies only read, search or talk, and they come in runs (56% of the time the next reply is one
// too) and come sooner than replies that change things (gaps below, seconds, at the 10/25/50/75/90th
// percentiles); 43% start with a real request (over 15 words). Each reply carries transcript lines,
// so the real classifier (delta) decides.
const READ_GAPS = [[0, 1], [0.1, 10], [0.25, 37], [0.5, 132], [0.75, 443], [0.9, 997], [1, 3600]];
const WORK_GAPS = [[0, 2], [0.1, 44], [0.25, 147], [0.5, 461], [0.75, 992], [0.9, 3319], [1, 7200]];
const READ_AFTER_READ = 0.56, READ_AFTER_WORK = 0.174 * (1 - READ_AFTER_READ) / (1 - 0.174);   // keeps 17.4% overall
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const LENGTHS = [[0, 2], [0.25, 5], [0.5, 18], [0.75, 59], [0.95, 220], [1, 400]];
const quantile = (table, u) => { for (let i = 1; i < table.length; i++) if (u <= table[i][0]) { const [q0, v0] = table[i - 1], [q1, v1] = table[i]; return v0 + (v1 - v0) * (u - q0) / (q1 - q0); } return table[table.length - 1][1]; };
const line = (type, content) => JSON.stringify({ type, message: { role: type, content } });
function replaySet(chats = 60, seed = 7) {
  const r = rng(seed), set = [];
  for (let c = 0; c < chats; c++) {
    const n = Math.max(2, Math.round(quantile(LENGTHS, r())));
    let t = 0, prevRead = false; const stops = [];
    for (let i = 0; i < n; i++) {
      const reads = i > 0 && r() < (prevRead ? READ_AFTER_READ : READ_AFTER_WORK), ask = r() < 0.43;
      t += i ? quantile(reads ? READ_GAPS : WORK_GAPS, r()) * 1000 : 0;
      prevRead = reads;
      const prompt = ask ? 'please add saved cards to checkout and make sure the list shows the expiry date for every card we keep' : 'yes go on';
      const tool = reads ? { type: 'tool_use', id: `t${c}-${i}`, name: 'Bash', input: { command: 'git status && grep -rn card src | head' } }
                         : { type: 'tool_use', id: `t${c}-${i}`, name: 'Edit', input: { file_path: 'src/cart.js' } };
      stops.push({ t, text: [line('user', prompt), line('assistant', [tool]), line('assistant', [{ type: 'text', text: 'Done.' }])].join('\n') });
    }
    set.push(stops);
  }
  return set;
}
// One chat through a policy, with one lock like withLock: a Stop while a run (or its wait) holds the
// lock leaves a pending flag, and one rerun happens when it frees. Lag = reply → card that covers it.
const RUN_MS = 8000;
function simulate(ss, policy) {
  let calls = 0, analyzedAt = 0, free = 0, cursor = 0, steady = 0, pending = false;
  const lags = [], ds = ss.map(s => s.d || A.delta(s.text));
  const runAt = T => {
    calls++; let asked = false;
    for (; cursor < ss.length && ss[cursor].t <= T; cursor++) { if (ds[cursor].asks) asked = true; if (cursor === 0 || ds[cursor].work.length) lags.push(T + RUN_MS - ss[cursor].t); }
    analyzedAt = T + RUN_MS; free = analyzedAt; steady = asked ? 0 : steady + 1;
  };
  const attempt = T => {
    if (cursor >= ss.length || ss[cursor].t > T) return;                                          // nothing new
    if (policy === 'old') { if (analyzedAt && T - analyzedAt < 15000) return; return runAt(T); }     // the old 15 s debounce drops
    const d = { work: [], asks: 0 };
    for (let k = cursor; k < ss.length && ss[k].t <= T; k++) { d.work.push(...ds[k].work); d.asks += ds[k].asks; }
    const go = A.decide(analyzedAt ? { analyzed_at: new Date(analyzedAt).toISOString(), analysis: { steady } } : {}, d, T);
    if (go.run) return runAt(T);
    if (go.wait != null) return runAt(T + go.wait);                                               // sleeps in the lock, then runs
  };
  for (const s of ss) {
    while (pending && s.t >= free) { pending = false; attempt(free); }
    if (s.t < free) { pending = true; continue; }
    attempt(s.t);
  }
  while (pending) { pending = false; attempt(free); }
  for (; cursor < ss.length; cursor++) if (ds[cursor].work.length) lags.push(Infinity);              // never analysed
  return { calls, lags };
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
// This machine's own chats from the last 60 days, as the same list of replies: the transcript lines
// between two Stop hooks, classified as it is read (only the result is kept). Only totals are printed.
function realSet(days = 60) {
  const root = path.join(os.homedir(), '.claude', 'projects'), since = Date.now() - days * 864e5, set = [];
  let dirs; try { dirs = fs.readdirSync(root); } catch { return null; }
  for (const d of dirs) {
    let names; try { names = fs.readdirSync(path.join(root, d)); } catch { continue; }
    for (const n of names) {
      const f = path.join(root, d, n);
      if (!n.endsWith('.jsonl')) continue;
      try { if (fs.statSync(f).mtimeMs < since) continue; } catch { continue; }
      const ss = []; let buf = [];
      for (const raw of fs.readFileSync(f, 'utf8').split('\n')) {
        if (!raw) continue;
        let r; try { r = JSON.parse(raw); } catch { continue; }
        if (r.type === 'system' && r.subtype === 'stop_hook_summary') { const t = Date.parse(r.timestamp); if (t) ss.push({ t, d: A.delta(buf.join('\n')) }); buf = []; }
        else if (r.type === 'user' || r.type === 'assistant') buf.push(raw);
      }
      if (ss.length >= 2) set.push(ss.sort((a, b) => a.t - b.t));
    }
  }
  return set.length ? set : null;
}
function replayCheck(label, set, floor) {
  const tot = { old: { calls: 0, lags: [] }, gate: { calls: 0, lags: [] } };
  for (const ss of set) for (const k of ['old', 'gate']) { const r = simulate(ss, k); tot[k].calls += r.calls; tot[k].lags.push(...r.lags); }
  const saved = 1 - tot.gate.calls / tot.old.calls;
  const lagOld = median(tot.old.lags.filter(Number.isFinite)), lagNew = median(tot.gate.lags.filter(Number.isFinite));
  const lost = k => tot[k].lags.filter(x => x === Infinity).length;
  console.log(`      ${label}: ${set.length} chats, ${set.reduce((n, x) => n + x.length, 0)} replies · calls ${tot.old.calls} → ${tot.gate.calls} (${(saved * 100).toFixed(1)}% fewer)`
    + ` · median lag ${(lagOld / 1000).toFixed(0)}s → ${(lagNew / 1000).toFixed(0)}s · work never analysed ${lost('old')} → ${lost('gate')}`);
  check(`${label}: no work reply is left unanalysed`, lost('gate') === 0, lost('gate'));
  check(`${label}: median update lag no worse than today`, lagNew <= lagOld, { lagOld, lagNew });
  check(`${label}: at least ${floor * 100}% fewer analyser calls`, saved >= floor, `${(saved * 100).toFixed(1)}% fewer (${tot.old.calls} → ${tot.gate.calls})`);
}

async function cost() {
  // 1 · what counts as read-only
  const R = A.readOnlyCommand;
  for (const cmd of ['git status', 'ls -la && cat README.md', 'grep -rn cart src | head -20', 'FOO=1 git log --oneline', 'gh pr view 3', 'graphify query "cart"', 'find . -name "*.js"'])
    check(`read-only: ${cmd}`, R(cmd) === true);
  for (const cmd of ['npm test', 'rm -rf build', 'echo hi > notes.txt', 'find . -name "*.tmp" -delete', 'git commit -m wip', 'cat list | xargs rm', 'ls $(touch x)', 'git push'])
    check(`does work: ${cmd}`, R(cmd) === false);
  const readText = [line('user', 'what does this do?'), line('assistant', [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: 'a.js' } }]),
    line('assistant', [{ type: 'tool_use', id: 'r2', name: 'mcp__github__get_pull_request', input: {} }])].join('\n');
  check('delta: Read + an MCP get are reads only', A.delta(readText).work.length === 0, A.delta(readText));
  check('delta: an Edit is work', A.delta(line('assistant', [{ type: 'tool_use', id: 'e', name: 'Edit', input: {} }])).work.join() === 'Edit');
  check('delta: unreadable new text counts as work', A.delta(null).work.length === 1);
  check('delta: a long request counts as an ask; a system notice does not',
    A.delta([line('user', 'please add saved cards to checkout and make sure the list shows the expiry date for every card'), line('user', '<task-notification> a background task finished with a long message of many many words in it ok')].join('\n')).asks === 1);

  // 2 · the gate
  const ago = ms => ({ analyzed_at: new Date(Date.now() - ms).toISOString() });
  const W = { work: ['Edit'], asks: 0 }, RD = { work: [], asks: 0 };
  check('gate: the first update always runs', A.decide({}, RD).run === true);
  check('gate: reads only → skip', A.decide(ago(60e3), RD).why === 'reads only');
  check('gate: reads only, card older than 10 min → refresh', A.decide(ago(11 * 60e3), RD).run === true);
  check('gate: work inside the debounce → wait, not drop', A.decide(ago(5e3), W).wait > 0, A.decide(ago(5e3), W));
  check('gate: work after the debounce → run', A.decide(ago(A.DEBOUNCE_MS + 1000), W).run === true);
  const steady = { ...ago(60e3), analysis: { steady: A.STEADY_RUNS } };
  check('gate: a steady goal waits longer', A.decide(steady, W).why === 'steady goal' && A.decide(steady, W).wait > 60e3, A.decide(steady, W));
  check('gate: a new request ends the steady wait', A.decide(steady, { work: ['Edit'], asks: 1 }).run === true);

  // 3 · the real analyser: skip, checked, then run; a wait runs instead of dropping
  const c = editChat('demo-cost', 'add a cart page with a running total', 'The cart page is in.');
  check('first update runs', await A.analyzeOnce(c.sid, c.tp, { model: answer(card()) }) === true);
  let s = readState(c);
  const cursor = s.analyzed_cursor;
  append(c, rec.user('what does the total include?'), rec.tool('dc-r', 'Read', { file_path: `${c.cwd}/src/app.js` }), rec.result('dc-r', 'ok'), rec.say('Items and tax.'));
  hook(c, 'Stop');
  editState(c, x => { x.analyzed_at = new Date(Date.now() - 4 * 60e3).toISOString(); });
  check('a reads-only reply: no call', await A.analyzeOnce(c.sid, c.tp, { model: failing('should not be called') }) === false);
  s = readState(c);
  check('a reads-only reply: counted as skipped, cursor unchanged', s.analysis.skipped === 1 && s.analysis.calls === 1 && s.analyzed_cursor === cursor, { a: s.analysis, cur: s.analyzed_cursor, was: cursor });
  let proj = dashboard().projects.find(x => x.name === 'demo-cost');
  check('a reads-only reply: the card is not flagged stale', proj && proj.sessions[0].stale === false, proj && proj.sessions[0].stale);
  append(c, rec.user('ok'), rec.tool('dc-e', 'Edit', { file_path: `${c.cwd}/src/app.js` }), rec.result('dc-e', 'ok'), rec.say('Tax is now shown.'));
  hook(c, 'Stop');
  editState(c, x => { x.analyzed_at = new Date(Date.now() - 2000).toISOString(); });
  check('work inside the gap, in a sweep: not run now', await A.analyzeOnce(c.sid, c.tp, { model: answer(card()), noWait: true }) === false);
  check('work inside the gap: nothing lost, cursor unchanged', readState(c).analyzed_cursor === cursor);
  editState(c, x => { x.analyzed_at = new Date(Date.now() - A.DEBOUNCE_MS + 400).toISOString(); });
  const t0 = Date.now();
  check('work inside the gap: waits, then runs', await A.analyzeOnce(c.sid, c.tp, { model: answer(card()) }) === true && Date.now() - t0 >= 300, Date.now() - t0);
  s = readState(c);
  check('after the run: 2 calls, 1 skipped, cursor at the end', s.analysis.calls === 2 && s.analysis.skipped === 1 && s.analyzed_cursor === fs.statSync(c.tp).size, s.analysis);

  // 4 · the analyser's own spend, apart from the chats'
  editState(c, x => { x.analysis.cost_usd = 0.0123; });
  const p = dashboard();
  check('dashboard JSON: totals.ai has calls, skipped and cost', p.totals.ai && p.totals.ai.calls >= 2 && p.totals.ai.skipped >= 1 && p.totals.ai.cost >= 0.0123, p.totals.ai);
  const html = fs.readFileSync(path.join(__dirname, 'dash.html'), 'utf8');
  check('dashboard page: a data-ai-spend line, apart from chat cost', has(html, 'data-ai-spend') && has(html, "Pulse's own AI"));

  // 5 · the replay: calls and lag, today vs the gate (repo defaults). The demo set guards against a
  // regression anywhere; --real holds the target, on this machine's own chats.
  replayCheck('demo replay', replaySet(), 0.05);
  if (REAL) {
    const set = realSet();
    if (!set) check('real replay: this machine has chat transcripts to replay', false, 'none found under ~/.claude/projects in the last 60 days');
    else replayCheck('real replay', set, 0.10);
  }
  check('no network calls', netCalls === 0, netCalls);
}

async function mapFixtureSuite() {
  const fx = await mapFixture(), { repo, wt, chats } = fx;
  check('the repo is its own project, under test/tmp-*', (projectFor(repo) || {}).root === repo && /^tmp-/.test(path.relative(path.join(REPO, 'test'), repo)),
    'run this from a checkout outside temp folders, ~/.claude and .claude/worktrees');
  const log = (await fx.git('log', '--format=%an <%ae>')).split('\n');
  check('two commits, by the test author', log.length === 2 && log.every(a => a === 'Pulse Test <test@example.com>'), log);
  const tracked = (await fx.git('ls-files')).split('\n');
  check('files in two folders or more', new Set(tracked.map(f => path.dirname(f)).filter(d => d !== '.')).size >= 2, tracked);
  check('git reads no config but its own', !/^(global|system)/m.test(await fx.git('config', '--list', '--show-scope')));
  const main = mapKey(repo), side = mapKey(path.join(wt, 'docs', 'cart.md'));
  check('the worktree has the same key, and its name', side && side.key === fx.key && side.root === repo && side.wt === path.basename(wt) && main.wt === '', { main, side });
  const files = fs.readdirSync(transcriptsRoot()).flatMap(d => fs.readdirSync(path.join(transcriptsRoot(), d)));
  check('two chats or more, one file each, under the fixture', transcriptsRoot().startsWith(fx.dir) && files.length >= 2 && files.length === chats.length, files);
  for (const c of chats) {
    const s = fs.existsSync(stateFile(c)) ? readState(c) : {};
    check(`${c.name}: the hook ran and read the chat`, s.cwd === c.cwd && s.turns === 1 && s.replies === 2 && s.stats.edits === 1 && s.cursor === fs.statSync(c.tp).size, s);
  }
  const folder = path.join(HOME, 'map', fx.key), verify = path.join(folder, `verify-${new Date().toISOString().slice(0, 7)}.jsonl`);
  const logs = () => fs.readdirSync(folder).filter(f => f.startsWith('edits-')).sort();
  const text = () => logs().map(f => fs.readFileSync(path.join(folder, f), 'utf8')).join('');
  const total = rebuildEdits(), first = text(), ids = first.split('\n').filter(Boolean).map(l => JSON.parse(l).id);
  check('the backfill total is the number of chats', total.total === chats.length && total.done === chats.length, total);
  check('the backfill logs each chat\'s edit', JSON.stringify(ids.sort()) === JSON.stringify(chats.map(c => c.edit.id).sort()), ids);
  const line = '{"id":"toolu_verify","at":"2026-01-01T00:00:00Z","exit":0}\n';   // nothing writes these yet
  fs.writeFileSync(verify, line);
  for (const f of logs()) fs.rmSync(path.join(folder, f));
  const gone = logs().length === 0;
  rebuildEdits();
  check('deleting the logs and rebuilding brings them back, and leaves the verify lines alone', gone && first && text() === first && fs.readFileSync(verify, 'utf8') === line, text());
  mapGuards(fx);
}

async function mapLog() {
  const fx = await mapFixture(), { repo, wt, dir } = fx, [c, side] = fx.chats, HOOK = path.join(REPO, 'bin', 'pulse-hook');
  const month = () => new Date().toISOString().slice(0, 7), folder = key => path.join(HOME, 'map', key);
  const lines = (key = fx.key) => {
    const d = folder(key);
    return fs.existsSync(d) ? fs.readdirSync(d).sort().flatMap(f => fs.readFileSync(path.join(d, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))) : [];
  };
  const event = (tool, file, id) => ({ tool_name: tool, tool_use_id: id, tool_input: { [tool === 'NotebookEdit' ? 'notebook_path' : 'file_path']: file } });
  // One edit through the hook: the lines it added, and what it printed.
  const edit = (chat, tool, file, id, key) => { const n = lines(key).length, out = hook(chat, 'PostToolUse', event(tool, file, id)); return { out, added: lines(key).slice(n) }; };

  const tools = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
  const wrote = tools.map(t => edit(c, t, path.join(repo, 'src', 'total.py'), `id-${t}`));
  check('each edit tool adds one line: id, time, tool, chat, worktree, file', wrote.every(({ added: [l, ...more] }, i) => l && !more.length && !isNaN(Date.parse(l.at))
    && JSON.stringify({ ...l, at: 0 }) === JSON.stringify({ id: `id-${tools[i]}`, at: 0, tool: tools[i], chat: c.sid, wt: '', file: 'src/total.py' })), wrote);
  check('the log is split by month', [`edits-${month()}.jsonl`].concat(fs.readdirSync(folder(fx.key))).every((f, _, all) => f === all[0]), fs.readdirSync(folder(fx.key)));
  const inWt = edit(side, 'Edit', path.join(wt, 'docs', 'cart.md'), 'id-wt').added;
  check('an edit in the worktree goes to the same log, with its name', inWt.length === 1 && inWt[0].wt === path.basename(wt) && inWt[0].file === 'docs/cart.md', inWt);
  const odd = ['a "quoted" \\ name.py', 'new\nline $(id) %s.py'].map(f => [f, edit(c, 'Write', path.join(repo, 'src', f), 'id-odd').added]);
  check('a path with quotes, a backslash or a newline parses', odd.every(([f, a]) => a.length === 1 && a[0].file === `src/${f}`), odd);
  const long = edit(c, 'Write', path.join(repo, 'x'.repeat(250), 'y'.repeat(250)), 'id-long').added;
  check('a path that is too long is null, not cut', long.length === 1 && long[0].id === 'id-long' && long[0].file === null, long);
  const quoted = path.join(dir, 'a "shop"');
  fs.mkdirSync(path.join(quoted, '.git'), { recursive: true });
  const nul = edit(c, 'Write', path.join(quoted, 'a.py'), 'id-q', mapKey(quoted).key).added;
  check('a repo with a quote in its own name logs null paths', nul.length === 1 && nul[0].file === null, nul);
  const logs = () => fs.readdirSync(path.join(HOME, 'map')).sort(), before = logs();
  hook(c, 'PostToolUse', event('Edit', path.join(WORK, 'a.py'), 'id-none'));
  check('an edit outside git is not logged', JSON.stringify(logs()) === JSON.stringify(before), logs());

  const run = (script, input) => new Promise(done => {
    const t = process.hrtime.bigint(), child = spawn('bash', [script], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('close', code => done({ code, ms: Number(process.hrtime.bigint() - t) / 1e6 }));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PostToolUse', session_id: c.sid, transcript_path: c.tp, cwd: c.cwd, ...input }));
  });
  let n = lines().length;
  const codes = await Promise.all(Array.from({ length: 20 }, (_, i) => run(HOOK, event('Edit', path.join(repo, 'src', `${i}.py`), `id-many-${i}`))));
  const many = lines().slice(n);
  check('20 hooks at once give 20 whole lines', codes.every(r => r.code === 0) && many.length === 20 && new Set(many.map(l => `${l.id} ${l.file}`)).size === 20, many);

  fs.chmodSync(folder(fx.key), 0o555);
  const file = path.join(folder(fx.key), `edits-${month()}.jsonl`);
  fs.chmodSync(file, 0o444);
  try {
    n = lines().length;
    const out = hook(c, 'PostToolUse', event('Edit', path.join(repo, 'a.py'), 'id-shut'));   // throws if the hook fails
    check('a read-only log never fails the hook, or makes it speak', out === '' && lines().length === n, out);
  } finally { fs.chmodSync(folder(fx.key), 0o755); fs.chmodSync(file, 0o644); }

  // The installer's own merging step, in a stand-in home, over the settings of an install from before NotebookEdit.
  const home = path.join(dir, 'home'), settings = path.join(home, '.claude', 'settings.json'), command = '~/.claude/pulse/bin/pulse-hook';
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit|Write|MultiEdit', hooks: [{ type: 'command', command }] }] } }));
  const r = spawnSync('bash', [path.join(REPO, 'install.sh'), '--hooks-only'], { env: { ...env, HOME: home }, encoding: 'utf8' });
  const entries = JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.PostToolUse.filter(g => g.hooks.some(h => h.command === command));
  check('installing over an older install fires the hook once per edit', r.status === 0 && tools.every(t => entries.filter(g => g.matcher.split('|').includes(t)).length === 1), r.stderr || entries);

  // On and off in turn, each going first half the time. "Off" is the same hook without the line that logs.
  const text = fs.readFileSync(HOOK, 'utf8'), call = /^ *log_apart >\/dev\/null 2>&1\n/m, off = path.join(dir, 'pulse-hook-off');
  fs.writeFileSync(off, text.replace(call, ''));
  const ms = { on: [], off: [] }, median = a => { const s = [...a].sort((x, y) => x - y), h = s.length / 2; return (s[h - 1] + s[h]) / 2; };
  n = lines().length;
  for (let i = 0; i < 50; i++) for (const w of i % 2 ? ['on', 'off'] : ['off', 'on']) ms[w].push((await run(w === 'on' ? HOOK : off, event('Edit', path.join(repo, 'src', 'cart.py'), `id-${w}-${i}`))).ms);
  const timed = lines().slice(n);
  check('the timed runs really wrote, and only with the log on', call.test(text) && timed.length === 50 && timed.every(l => l.id.startsWith('id-on-')), timed.length);
  speedLimit(median(ms.on), median(ms.off));

  // The same edits through the hook and from the chats. Claude Code fires no PostToolUse for an edit that failed or was denied.
  const clear = () => { for (const f of fs.readdirSync(folder(fx.key))) fs.rmSync(path.join(folder(fx.key), f)); return lines().length === 0; };
  const set = () => lines().map(l => JSON.stringify([l.id, l.tool, l.file])).sort(), started = clear();
  const [agent, flow] = ['agent-1.jsonl', 'workflows/wf-1/agent-2.jsonl'].map(f => ({ ...c, tp: path.join(c.tp.replace(/\.jsonl$/, ''), 'subagents', f) })), want = [];
  fs.mkdirSync(path.dirname(flow.tp), { recursive: true });
  for (const o of fx.chats) { hook(o, 'PostToolUse', event('Edit', path.join(o.cwd, o.edit.file), o.edit.id)); want.push([o.edit.id, 'Edit', o.edit.file]); }
  for (const [chat, tool, f, id, error] of [
    [c, 'Edit', 'src/cart.py', 'toolu_edit'], [c, 'NotebookEdit', 'src/sums.ipynb', 'toolu_notebook'],
    [c, 'Edit', 'src/cart.py', 'toolu_failed', '<tool_use_error>String to replace not found in file.</tool_use_error>'],
    [c, 'Write', 'src/secret.py', 'toolu_denied', 'The user doesn\'t want to proceed with this tool use. The tool use was rejected.'],
    [side, 'Write', 'docs/side.md', 'toolu_side'], [agent, 'Edit', 'src/total.py', 'toolu_agent'], [flow, 'Edit', 'src/cart.py', 'toolu_flow'],
  ]) {
    const e = event(tool, path.join(chat.cwd, f), id);
    append(chat, chat.line(rec.tool(id, tool, e.tool_input)), chat.line(rec.result(id, error || 'The file has been updated.', !!error), { isSidechain: chat === agent || chat === flow }));
    if (!error) { hook(chat, 'PostToolUse', e); want.push([id, tool, f]); }
  }
  const live = set(), emptied = clear(), total = rebuildEdits(), again = set();
  check('backfill and the live hook give the same (id, tool, file): a failed and a denied edit in neither, a NotebookEdit in both',
    started && emptied && JSON.stringify(live) === JSON.stringify(want.map(w => JSON.stringify(w)).sort()) && JSON.stringify(again) === JSON.stringify(live), { live, again });
  check('the backfill read the fixture\'s two chats, the subagent and the workflow\'s, and nothing else', total.done === 4 && total.total === 4, total);
  mapGuards(fx);
}

// ---------------------------------------------------------------- main
async function finish(name, run) {
  try { await run(); }
  catch (e) { fail++; console.log(`FAIL  ${name} threw: ${e.stack}`); }
  console.log(`\n${name}: ${pass} passed, ${fail} failed${pend ? `, ${pend} pending` : ''}${KEEP ? `  (kept ${made.join(' and ')})` : ''}`);
  process.exit(fail || !pass || (pend && !PARTIAL) ? 1 : 0);
}
if (require.main === module) {
  const run = { baseline, health, 'needs-you': needsYou, number, modes, goal, phases, cost, 'map-fixture': mapFixtureSuite, 'map-log': mapLog }[SUITE];
  if (!run) { console.error('usage: node lib/eval.js --baseline | --suite health|needs-you|number|modes|goal|phases|cost|map-fixture|map-log [--real] [--keep] [--partial]'); process.exit(2); }
  finish(SUITE, run);
} else module.exports = { finish, check, pending, speedLimit, mapFixture, mapGuards };   // the tests make suites of their own
