'use strict';
// A chat's state file, state/<session>.json, is never lost: not when it holds half an emoji (\ud83d without its second
// half, which jq 1.6 refuses), not when it is broken, and not when the disk takes no more. bin/pulse-hook,
// bin/pulse-goal and lib/analyze.js write it.
//
// A write is made to fail with a limit on the size of a file (ulimit -f, with its signal ignored, so that jq gets an
// error in the middle of writing, as on a full disk), or with a state folder that takes no new files.
// Several hooks at once on a state that has to be fixed are covered; two ordinary writes at once are not: one may be lost.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, 'tmp-')));                 // ignored by git
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// Nothing of this machine's: the modules read these when they load.
Object.assign(process.env, { HOME: path.join(TMP, 'home'), PULSE_HOME: path.join(TMP, 'node'), PULSE_AUTOPLAN: 'off' });
const A = require('../lib/analyze.js'), D = require('../lib/dash.js');

const HALF = '\ud83d', MENDED = '\ufffd', lone = /\p{Surrogate}/u;
const timeless = text => JSON.parse(text.replace(/"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ"/g, '"T"'));
const LIMIT = blocks => `trap "" XFSZ; ulimit -f ${blocks}; `;

// The saved chat: two lines the old state has counted, two it has not.
const reply = (id, content) => JSON.stringify({ type: 'assistant', message: { id, model: 'model-1', usage: { input_tokens: 10, output_tokens: 5 }, content: [content] } }) + '\n';
const edits = (id, file) => reply(id, { type: 'tool_use', id, name: 'Edit', input: { file_path: file } });
const COUNTED = edits('m1', '/shop/a.js') + reply('m2', { type: 'text', text: 'One done.' });
const CHAT = COUNTED + edits('m3', '/shop/b.js') + reply('m4', { type: 'text', text: 'Both done.' });
const TP = path.join(TMP, 'chat.jsonl');
fs.writeFileSync(TP, CHAT);

const FRESH = {
  session_id: 'chat-1', project: path.basename(TMP), transcript_path: TP, cwd: TMP, mode: 'build', goal: null, title: null,
  overall: 0, source: 'heuristic', phases: [], now: null, checklist: [], health: { state: 'active', detail: '' }, scope_changed: false,
  turns: 0, replies: 0, subagents: 0, cursor: 0, history: [], stats: { edits: 0, tests: 0, tests_pass: 0, commits: 0, asks: 0, errors: 0 },
  first_prompt: null, last_prompt: null, last_tool: null, last_text: null, started_at: 'T', updated_at: 'T', ended: false,
};
// A state in use, with `x` in its texts; over 1 KB, so that a limit of one block cuts it off.
const used = x => ({
  ...FRESH, goal: `Ship the cart ${x}`, goal_locked: true, phases: [{ name: `Cart ${x}`, pct: 40, weight: 2 }], overall: 40, source: 'llm',
  now: `fixing ${x}`, health: { state: 'needs_you', detail: `asked: Now ${x}?` }, waiting_on_you: { kind: 'ask', text: `Now ${x}?`, at: 'T' },
  turns: 7, replies: 2, cursor: COUNTED.length, history: [['T', 40]], stats: { ...FRESH.stats, edits: 1, tests: 1, tests_pass: 1 },
  tokens: { in: 20, out: 10, cr: 0, cw: 0 }, first_prompt: `${x}first 😀 \\ud83d "日本" \\\\${x}`, last_prompt: `${x}${x} 😀${x}`, last_text: 'text '.repeat(200),
});
const HURT = JSON.stringify(used(HALF)), GOOD = JSON.stringify(used(MENDED));
assert.ok(HURT.includes('\\ud83d') && !lone.test(HURT));                               // an escape in the file, as Node writes it
const BROKEN = {
  empty: '', blank: ' \n', 'cut off': GOOD.slice(0, 700), 'cut off with half an emoji': HURT.slice(0, 700), null: 'null', 'a list': '[]', 'a list of one': `[${GOOD}]`,
  'a text': '"text"', 'a number': '5', 'two objects': GOOD + GOOD, 'more after the end': GOOD + ' x', 'not json': 'x', zeros: '\0'.repeat(500),
};

let homes = 0;
// A Pulse home of its own, with no bin: nothing there to notify, or to start the analyser.
function chat(raw) {
  const home = path.join(TMP, 'pulse', String(++homes)), dir = path.join(home, 'state'), file = path.join(dir, 'chat-1.json');
  fs.mkdirSync(dir, { recursive: true });
  if (raw !== undefined) fs.writeFileSync(file, raw);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, PULSE_HOME: home, PULSE_MENUBAR_OFF: '1', PULSE_AUTOPLAN: 'off' };
  const run = (bin, args, before, input = '') => spawnSync('/bin/bash', ['-c', `${before}exec /bin/bash "$@"`, '-', path.join(REPO, 'bin', bin), ...args], { cwd: TMP, env, input, encoding: 'utf8', timeout: 60000 });
  const says = (event, extra) => JSON.stringify({ hook_event_name: event, session_id: 'chat-1', transcript_path: TP, cwd: TMP, ...extra });
  const c = {
    home, dir, file,
    put: text => fs.writeFileSync(file, text),
    raw: () => fs.readFileSync(file, 'utf8'),
    state: () => timeless(c.raw()),
    log: () => fs.readFileSync(path.join(home, 'pulse.log'), 'utf8'),
    copies: () => fs.readdirSync(dir).filter(f => f !== 'chat-1.json').sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')),
    send(event, extra = {}, before = '') {
      const r = run('pulse-hook', [], before, says(event, extra));
      assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, '', ''], `${event}: the hook exits 0 and prints nothing`);
      assert.deepStrictEqual(fs.readdirSync(dir).filter(f => /\.(tmp|new|seen)\./.test(f)).concat(fs.readdirSync(home).filter(f => /chunk/.test(f))), [], `${event}: nothing left behind`);
      return c;
    },
    // the same, without waiting: gives a promise of what came out and the exit code
    start: (event, extra = {}) => new Promise((done, fail) => {
      const p = spawn('/bin/bash', [path.join(REPO, 'bin', 'pulse-hook')], { cwd: TMP, env, timeout: 60000 });
      let out = '';
      for (const s of [p.stdout, p.stderr]) s.on('data', d => { out += d; });
      p.on('error', fail).on('close', code => done(out + code));
      p.stdin.end(says(event, extra));
    }),
    goal: (args, before = '') => run('pulse-goal', ['--session', 'chat-1', ...args], before),
  };
  return c;
}

// Each event, and what it makes of a state.
const active = { state: 'active', detail: '' }, stepped = s => (s.health.state === 'needs_you' ? active : s.health);
const EVENTS = {
  SessionStart: [{}, s => ({ ...s, health: active })],
  UserPromptSubmit: [{ prompt: 'go on' }, s => ({ ...s, first_prompt: s.first_prompt ?? 'go on', last_prompt: 'go on', turns: s.turns + 1, health: stepped(s), waiting_on_you: null, claimed_done: false, user_at: 'T' })],
  PreToolUse: [{ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which one?' }] } },
    s => ({ ...s, health: { state: 'needs_you', detail: 'asked: Which one?' }, waiting_on_you: { kind: 'ask', text: 'Which one?', at: 'T' }, now: 'waiting for your answer' })],
  Notification: [{ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' },
    s => (s.waiting_on_you ? s : { ...s, health: { state: 'needs_you', detail: 'permission to use Bash' }, waiting_on_you: { kind: 'permission', text: 'permission to use Bash', at: 'T' } })],
  'PostToolUse TodoWrite': [{ tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'one', status: 'completed' }, { content: 'two', status: 'in_progress', activeForm: 'doing two' }] } },
    s => ({ ...s, checklist: [{ text: 'one', status: 'completed', done: true, active: null }, { text: 'two', status: 'in_progress', done: false, active: 'doing two' }],
      overall: 75, source: 'todos', now: 'doing two', history: [...s.history, ['T', 75]] })],
  'PostToolUse AskUserQuestion': [{ tool_name: 'AskUserQuestion' }, s => ({ ...s, health: stepped(s), waiting_on_you: null })],
  Stop: [{}, s => ({ ...s, cursor: CHAT.length, replies: 4, stats: { ...s.stats, edits: 2 }, tokens: { in: 40, out: 20, cr: 0, cw: 0 }, first_prompt: s.first_prompt, model: 'model-1',
    last_tool: { name: 'Edit', human: false, arg: '/shop/b.js' }, last_text: 'Both done.', now: 'editing b.js', health: active, waiting_on_you: null, stopped_at: 'T',
    recent_calls: (s.cursor ? ['b'] : ['a', 'b']).map(f => ({ sig: `Edit|{"file_path":"/shop/${f}.js"}`, fail: false })), recent_errors: [], ctx_tokens: 10, ctx_pct_est: 0,
    overall: s.cursor ? 40 : 7, history: [...s.history, ['T', s.cursor ? 40 : 7]] })],
  PreCompact: [{}, s => ({ ...s, compactions: 1, compacted_at: 'T', recent_calls: [], recent_errors: [],
    goal_card_snapshot: { goal: s.goal, mode: s.mode, phases: s.phases, first_prompt: s.first_prompt, at: 'T' } })],
  SessionEnd: [{}, s => ({ ...s, ended: true, ended_at: 'T', health: { state: 'ended', detail: '' } })],
};
const each = fn => { for (const [name, [extra, gives]] of Object.entries(EVENTS)) fn(name.split(' ')[0], extra, gives, name); };
const EDIT = { tool_name: 'Edit', tool_use_id: 'toolu_1', tool_input: { file_path: path.join(TMP, 'a.py') } };

test('a normal state, and a new one: each event changes what it should and nothing else', () => {
  each((event, extra, gives, name) => {
    for (const [raw, before] of [[GOOD, used(MENDED)], [undefined, FRESH]]) {
      const c = chat(raw).send(event, extra);
      assert.deepStrictEqual(c.state(), gives(before), name);
      assert.deepStrictEqual(c.copies(), [], name);
      assert.doesNotMatch(c.log(), / state: |jq/, name);
    }
  });
});

test('half an emoji in the state: it is mended, nothing is lost, and the event counts', () => {
  each((event, extra, gives, name) => {
    const c = chat(HURT).send(event, extra);
    assert.deepStrictEqual(c.state(), gives(used(MENDED)), name);
    assert.deepStrictEqual(c.copies(), [], name);
    assert.match(c.log(), / state: .*mended/, name);
  });
});

test('a state that can\'t be read: a copy stays beside it, a new state begins, and the event counts', () => {
  for (const [what, raw] of Object.entries(BROKEN)) each((event, extra, gives, name) => {
    const c = chat(raw).send(event, extra);
    assert.deepStrictEqual(c.copies(), [raw], `${what}, ${name}`);
    assert.deepStrictEqual(c.state(), gives(FRESH), `${what}, ${name}`);
    assert.match(c.log(), / state: .*chat-1\.json\.bad1/, `${what}, ${name}`);
  });
});

test('Stop counts each line of the chat once, also after a mended or a new state', () => {
  for (const raw of [GOOD, HURT, '', BROKEN['cut off'], '[]']) {
    const c = chat(raw).send('Stop'), once = c.state();
    assert.deepStrictEqual([once.replies, once.stats.edits, once.cursor], [4, 2, CHAT.length], raw.slice(0, 40));
    assert.deepStrictEqual(c.send('Stop').state(), once, raw.slice(0, 40));
  }
});

test('an edit does not look at the state, whatever is in it', () => {
  for (const raw of [GOOD, HURT, ...Object.values(BROKEN)]) {
    const c = chat(raw).send('PostToolUse', EDIT);
    assert.strictEqual(c.raw(), raw);
    assert.deepStrictEqual(c.copies(), []);
  }
});

test('three copies at most, an empty state never takes the place of one, and readers don\'t see them', () => {
  const c = chat('{"first'), next = raw => { c.put(raw); return c.send('UserPromptSubmit', { prompt: 'hi' }).copies(); };
  assert.deepStrictEqual(c.send('SessionStart').copies(), ['{"first']);
  assert.deepStrictEqual(next(''), ['{"first', '']);
  assert.deepStrictEqual(next('{"second'), ['{"first', '{"second']);
  assert.deepStrictEqual(next('{"third'), ['{"first', '{"second', '{"third']);
  assert.deepStrictEqual(next(''), ['{"first', '{"second', '{"third']);
  assert.strictEqual(c.state().turns, 1);
  assert.deepStrictEqual(next('{"fourth'), ['{"first', '{"second', '{"fourth']);
  assert.deepStrictEqual(next(' \n'), ['{"first', '{"second', '{"fourth']);                  // nothing in these either
  assert.deepStrictEqual(next('\0'.repeat(500)), ['{"first', '{"second', '{"fourth']);
  assert.deepStrictEqual(fs.readdirSync(c.dir).filter(f => f.endsWith('.json')), ['chat-1.json']);
  const blank = chat('\0\0');
  blank.send('SessionStart').put('{"first');
  assert.deepStrictEqual(blank.send('SessionStart').copies(), ['{"first']);                 // and a copy of nothing gives way
});

test('several hooks at once on a state that has to be fixed: a whole state, one copy, and nothing left behind', async () => {
  const fields = Object.keys(FRESH), kept = used(MENDED);
  for (let round = 0; round < 14; round++) {
    const chats = [BROKEN['cut off'], '[]', HURT].map(chat);                                // nine hooks at a time, all waited for
    const said = await Promise.all(chats.flatMap(c => [1, 2, 3].map(() => c.start('UserPromptSubmit', { prompt: 'hi' }))));
    assert.deepStrictEqual(said, Array(9).fill('0'));
    chats.forEach((c, i) => {
      const s = c.state(), at = `round ${round}, state ${i}`;
      assert.deepStrictEqual(fields.filter(f => !(f in s)), [], `${at}: a partial state`);
      assert.deepStrictEqual(c.copies(), [[BROKEN['cut off']], ['[]'], []][i], `${at}: the copies`);
      assert.ok(s.turns > (i === 2 ? kept.turns : 0) && s.last_prompt === 'hi', `${at}: ${s.turns} turns`);
      if (i === 2) assert.deepStrictEqual([s.goal, s.phases, s.stats, s.cursor], [kept.goal, kept.phases, kept.stats, kept.cursor], at);
      assert.doesNotMatch(c.log(), /not written|left as it is/, at);
    });
  }
});

test('a state that another hook writes during the fix is kept, and the event counts on it', () => {
  // `ln` is the first step of the fix: here the other hook's write comes just before it, or just after it
  const write = '/bin/mv -f "$1.other" "$1"', link = '/bin/ln "$@"';
  const [prompt, gives] = EVENTS.UserPromptSubmit, other = { ...used(MENDED), turns: 50 };    // not what a mend gives
  for (const [when, steps] of Object.entries({ before: [write, link], after: [link, write] })) for (const raw of [HURT, BROKEN['cut off']]) {
    const c = chat(raw);
    fs.writeFileSync(`${c.file}.other`, JSON.stringify(other));
    c.send('UserPromptSubmit', prompt, `ln() { ${steps.join('; ')}; }; export -f ln; `);
    assert.deepStrictEqual(c.state(), gives(other), when);
    assert.deepStrictEqual(c.copies(), when === 'after' && raw !== HURT ? [raw] : [], when);
    assert.doesNotMatch(c.log(), /not written|left as it is/, when);
  }
});

test('Stop counts from the start of the chat when the state has no number for its place', () => {
  for (const cursor of ['x', '', null, undefined, [], {}, true, -5, 1.5, 1e300]) {
    const s = chat(JSON.stringify({ ...FRESH, cursor }).replace('1e+300', '1e300')).send('Stop').state();
    assert.deepStrictEqual([s.cursor, s.replies, s.stats.edits], [CHAT.length, 4, 2], JSON.stringify(cursor));
  }
});

test('a log that can\'t be written changes nothing else', () => {
  for (const raw of [GOOD, HURT]) each((event, extra, gives, name) => {
    const c = chat(raw);
    fs.mkdirSync(path.join(c.home, 'pulse.log'));
    assert.deepStrictEqual(c.send(event, extra).state(), gives(used(MENDED)), name);
  });
  const c = chat(GOOD), plan = path.join(TMP, 'PLAN.md'), asked = path.join(c.home, 'asked');
  fs.mkdirSync(path.join(c.home, 'pulse.log'));
  fs.mkdirSync(path.join(c.home, 'bin'));
  fs.writeFileSync(path.join(c.home, 'bin', 'pulse-plan'), `#!/bin/bash\necho "$*" > '${asked}'\n`, { mode: 0o755 });
  c.send('PostToolUse', { ...EDIT, tool_input: { file_path: plan } });
  assert.strictEqual(fs.readFileSync(asked, 'utf8'), `tickguard ${plan}\n`);
});

test('a write that fails leaves the state as it was, and the log says so', () => {
  const states = { good: GOOD, 'half an emoji': HURT, 'cut off': BROKEN['cut off'], empty: '', 'a list': '[]' };
  for (const [what, raw] of Object.entries(states)) each((event, extra, gives, name) => {
    const at = `${what}, ${name}`, none = chat(raw).send(event, extra, LIMIT(0));
    assert.deepStrictEqual([none.raw(), none.copies()], [raw, []], `${at}: not a byte fits`);           // and none in the log
    const shut = chat(raw);
    fs.chmodSync(shut.dir, 0o555);
    try { shut.send(event, extra); } finally { fs.chmodSync(shut.dir, 0o755); }
    assert.deepStrictEqual([shut.raw(), shut.copies()], [raw, []], `${at}: no new files`);
    if (event !== 'Stop' || raw === GOOD) assert.match(shut.log(), / state: not written/, at);
  });
  for (const raw of [GOOD, HURT]) each((event, extra, gives, name) => {
    const c = chat(raw).send(event, extra, LIMIT(1));                                       // 1 KB fits: the new state is cut off
    if (event === 'Stop') return;                                                           // its new state is short, as last_text is
    assert.deepStrictEqual([c.raw(), c.copies()], [raw, []], `${name}: cut off`);
    assert.match(c.log(), / state: not written/, name);
  });
});

test('a state the hook may not open is left alone', () => {
  const c = chat(GOOD);
  fs.chmodSync(c.file, 0);
  each((event, extra) => c.send(event, extra));
  assert.match(c.log(), / state: can't be read, left as it is/);
  assert.doesNotMatch(c.log(), / scan /);                                                   // no place to count from
  fs.chmodSync(c.file, 0o644);
  assert.deepStrictEqual([c.raw(), c.copies()], [GOOD, []]);
});

test('a log that takes no more: its lines don\'t come out where Claude reads', () => {
  for (const raw of [GOOD, HURT, '']) each((event, extra) => {
    const c = chat(raw);
    fs.symlinkSync('/dev/fd/9', path.join(c.home, 'pulse.log'));                            // a pipe nobody reads any more
    c.send(event, extra, 'trap "" PIPE; exec 9> >(exit 0); /bin/sleep 0.05; ');
  });
});

test('no second notification after a mend: the health before it is known', () => {
  const todos = { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'one', status: 'completed' }] } };
  const done = { state: 'done', detail: 'all 1 todos done' }, waits = { health: used(HALF).health };
  const c = chat(), told = path.join(c.home, 'told'), hurt = more => c.put(JSON.stringify({ ...used(HALF), ...more }));
  fs.mkdirSync(path.join(c.home, 'bin'));
  fs.writeFileSync(path.join(c.home, 'bin', 'pulse-notify'), `#!/bin/bash\necho "$2" >> '${told}'\n`, { mode: 0o755 });
  hurt(waits); c.send('PreToolUse', EVENTS.PreToolUse[0]);
  hurt(waits); c.send('Notification', EVENTS.Notification[0]);
  hurt({ health: done }); c.send('PostToolUse', todos);
  hurt({ ...waits, cursor: CHAT.length }); c.send('Stop');
  hurt({ health: active }); c.send('PostToolUse', todos);                                   // this one is news
  const until = Date.now() + 10000;
  while (!fs.existsSync(told) && Date.now() < until) spawnSync('/bin/sleep', ['0.05']);     // the hook does not wait for it
  spawnSync('/bin/sleep', ['0.1']);
  assert.strictEqual(fs.readFileSync(told, 'utf8'), 'chat-1:done\n');
});

test('pulse-goal: a normal state', () => {
  const c = chat(GOOD), before = used(MENDED), run = (...args) => { const r = c.goal(args); assert.deepStrictEqual([r.status, r.stderr], [0, ''], args[0]); return r.stdout; };
  assert.match(run('show'), /40% {2}Ship the cart \ufffd {2}🔒\n[^]*session: chat-1\n$/);
  assert.strictEqual(c.raw(), GOOD);
  assert.match(run('goal', 'Sell', 'more'), /^goal set \(locked\): Sell more\n▰/);
  assert.deepStrictEqual(c.state(), { ...before, goal: 'Sell more' });
  assert.match(run('phases', `cart ${MENDED}, Pay`), /^phases set\n▰/);
  const phases = [before.phases[0], { name: 'Pay', pct: 0, weight: 2 }];
  assert.deepStrictEqual(c.state(), { ...before, goal: 'Sell more', phases });
  assert.match(run('reset'), /^card cleared/);
  assert.deepStrictEqual(c.state(), { ...before, goal: null, goal_locked: false, phases: [], source: 'heuristic' });
  assert.deepStrictEqual(c.copies(), []);
});

const ASKED = [['goal', 'Sell more'], ['phases', 'A, B'], ['reset'], ['show'], []];
test('pulse-goal: a state it can\'t read is not touched, and it says so', () => {
  for (const [what, raw] of Object.entries({ ...BROKEN, 'half an emoji': HURT })) for (const args of ASKED) {
    const c = chat(raw), r = c.goal(args), at = `${what}, ${args[0]}`;
    assert.deepStrictEqual([r.status, r.stdout], [1, ''], at);
    assert.match(r.stderr, /^pulse: .*can't be read.*\n$/, at);
    assert.deepStrictEqual([c.raw(), c.copies()], [raw, []], at);
  }
  const c = chat(HURT).send('UserPromptSubmit', { prompt: '/pulse goal Sell more' });       // as the command goes: the hook mends it first
  assert.strictEqual(c.goal(['goal', 'Sell more']).status, 0);
  assert.strictEqual(c.state().goal, 'Sell more');
});

test('pulse-goal: a write that fails leaves the state as it was, and it says so', () => {
  for (const args of ASKED.slice(0, 3)) for (const how of ['nothing fits', 'cut off', 'no new files']) {
    const c = chat(GOOD), at = `${args[0]}, ${how}`;
    if (how === 'no new files') fs.chmodSync(c.dir, 0o555);
    let r;
    try { r = c.goal(args, { 'nothing fits': LIMIT(0), 'cut off': LIMIT(1) }[how]); } finally { fs.chmodSync(c.dir, 0o755); }
    assert.deepStrictEqual([r.status, r.stdout], [1, ''], at);
    assert.match(r.stderr, /pulse: .*not changed/, at);
    assert.deepStrictEqual([c.raw(), c.copies()], [GOOD, []], at);
  }
});

test('clip never cuts an emoji in two, and leaves other text as it was', () => {
  const text = 'ab😀😀 c日本😀d'.repeat(3);
  for (let n = 1; n <= text.length + 1; n++) {
    const got = A.clip(text, n), was = text.length > n ? text.slice(0, n - 1) + '…' : text;
    assert.doesNotMatch(got, lone, String(n));
    assert.strictEqual(got, lone.test(was) ? text.slice(0, n - 2) + '…' : was, String(n));
  }
  assert.strictEqual(A.clip(' plain \n text ', 7), 'plain …');
});

test('the analyser writes no half an emoji: not one it cuts, was given by the model, or finds in the state', async () => {
  const file = path.join(process.env.PULSE_HOME, 'state', 'chat-1.json'), before = { ...used(HALF), goal: null, goal_locked: false, phases: [], health: active, waiting_on_you: null };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...before, [`key ${HALF}`]: 1 }));
  const json = { goal: 'x'.repeat(78) + '😀 more', phases: [{ name: `Pay ${HALF}`, pct: 50, weight: 1 }], now: `cut ${HALF}`, blockers: [`${HALF}\\ud83d`], mode: 'build' };
  const model = async () => ({ json, cost: 0, backend: 'cli', ms: 1, tokens: { in: 0, out: 0 } });
  assert.strictEqual(await A.analyzeOnce('chat-1', TP, { force: true, model, resolve: () => null }), true);
  const text = fs.readFileSync(file, 'utf8'), s = JSON.parse(text);
  assert.doesNotMatch(JSON.stringify(s).replace(/\\\\/g, ''), /\\ud[89a-f]/);
  assert.strictEqual(spawnSync('/usr/bin/jq', ['-r', '.goal'], { input: text, encoding: 'utf8' }).stdout, s.goal + '\n');
  assert.deepStrictEqual([s.goal, s.phases[0].name, s.now, s.blockers], ['x'.repeat(78) + '…', `Pay ${MENDED}`, `cut ${MENDED}`, [`${MENDED}\\ud83d`]]);
  assert.deepStrictEqual([s.first_prompt, s.last_prompt, s[`key ${MENDED}`]], [used(MENDED).first_prompt, used(MENDED).last_prompt, 1]);
});

test('the dashboard cuts no emoji in two, and shows a chat once when there are copies of its state', () => {
  const dir = path.join(process.env.PULSE_HOME, 'state');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const first_prompt = 'x'.repeat(88) + '😀' + 'y'.repeat(308) + '😀 end';
  for (const name of ['chat-1.json', 'chat-1.json.bad1']) fs.writeFileSync(path.join(dir, name), JSON.stringify({ ...FRESH, first_prompt }));
  const shown = D.readSessions();
  assert.strictEqual(shown.length, 1);
  assert.deepStrictEqual([shown[0].title, shown[0].first_prompt], ['x'.repeat(88) + '…', first_prompt.slice(0, 398) + '…']);
});
