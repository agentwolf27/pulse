'use strict';
// Stop, where bin/pulse-hook reads the new lines of the saved chat: a line that holds half an emoji counts like any other.
// JSON can hold the first half without the second (\ud83d), as when a long text is cut; jq 1.6 refuses the whole line.
// Node is the referee for the text: it reads the same line, with U+FFFD for each half.
//
// Not covered: how long Stop takes, as that depends on the machine.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'bin', 'pulse-hook');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, 'tmp-')));                 // ignored by git
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const HALF = '\\ud83d', PAIR = '\\ud83d\\ude00';                                            // as they stand in the file
let homes = 0;
// A Pulse home of its own, with no bin: nothing there to notify, or to start the analyser. HOME is a stand-in too.
function chat() {
  const home = path.join(TMP, String(++homes)), tp = path.join(home, 'chat.jsonl');
  fs.mkdirSync(home);
  fs.writeFileSync(tp, '');
  return {
    add: (...lines) => { for (const l of lines) fs.appendFileSync(tp, l); },
    size: () => fs.statSync(tp).size,
    stop(env = {}) {
      const r = spawnSync('/bin/bash', [HOOK], { cwd: TMP, encoding: 'utf8', timeout: 60000,
        input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'chat-1', transcript_path: tp, cwd: TMP }),
        env: { PATH: process.env.PATH, HOME: path.join(TMP, 'home'), PULSE_HOME: home, PULSE_MENUBAR_OFF: '1', PULSE_AUTOPLAN: 'off', ...env } });
      assert.strictEqual(r.status, 0, String(r.error || r.stderr));
      assert.strictEqual(r.stdout + r.stderr, '');
      assert.deepStrictEqual(fs.readdirSync(home).sort(), ['chat.jsonl', 'pulse.log', 'state'], 'nothing left behind');
      return JSON.parse(fs.readFileSync(path.join(home, 'state', 'chat-1.json'), 'utf8'));
    },
  };
}
// Lines as Claude Code writes them. What is passed as `raw` goes in as it stands, between the quotes of a JSON string.
let ids = 0;
const line = (o, raw = '') => JSON.stringify(o).replace('RAW', () => raw) + '\n';
const reply = (content, raw) => line({ type: 'assistant', message: { id: `msg-${++ids}`, model: 'model-1', usage: { input_tokens: 10, output_tokens: 5 }, content: [content] } }, raw);
const says = raw => reply({ type: 'text', text: 'RAW' }, raw);
const uses = (id, name, input, raw) => reply({ type: 'tool_use', id, name, input }, raw);
const result = (id, raw) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'RAW' }] } }, raw);
const whole = raw => JSON.parse(`"${raw}"`).replace(/\p{Surrogate}/gu, '\ufffd');

test('a line with half an emoji counts: edits, tests, replies, tokens, last tool and last text', () => {
  const c = chat();
  c.add(line({ type: 'user', message: { content: 'RAW' } }, `fix it ${HALF}`),
    uses('t1', 'Bash', { command: 'npm test', description: 'RAW' }, `Runs the tests ${HALF}`), result('t1', `4 passed ${HALF}`),
    uses('t2', 'Edit', { file_path: '/shop/first.js', new_string: 'x' }), result('t2', 'ok'),
    says(`Now the cart ${HALF}`),
    uses('t3', 'Edit', { file_path: '/shop/second.js', new_string: 'RAW' }, `cut ${HALF}`), result('t3', `error: odd ${HALF}`));
  const s = c.stop();
  assert.deepStrictEqual(s.stats, { edits: 2, tests: 1, tests_pass: 1, commits: 0, asks: 0, errors: 1 });
  assert.deepStrictEqual([s.replies, s.tokens.in, s.tokens.out], [4, 40, 20]);
  assert.deepStrictEqual([s.last_tool.arg, s.now], ['/shop/second.js', 'editing second.js']);
  assert.deepStrictEqual([s.first_prompt, s.last_text], ['fix it \ufffd', 'Now the cart \ufffd']);
});

test('a chat that waits for you, or goes round in circles, is seen', () => {
  const asks = chat(), dialog = chat(), loops = chat();
  asks.add(says(`Done ${HALF}\\n\\nShall I push it?`));
  assert.deepStrictEqual(asks.stop().health, { state: 'needs_you', detail: 'asked: Shall I push it?' });
  dialog.add(uses('t1', 'AskUserQuestion', { questions: [{ question: 'RAW' }] }, `Which one ${HALF}?`));
  assert.deepStrictEqual(dialog.stop().health, { state: 'needs_you', detail: 'asked: Which one \ufffd?' });
  for (const id of ['t1', 't2', 't3']) loops.add(uses(id, 'Bash', { command: 'RAW' }, `make ${HALF}`), result(id, `Error: ${id} ${HALF}`));
  assert.deepStrictEqual(loops.stop().health, { state: 'looping', detail: 'same Bash call failed ×3' });
});

test('each half becomes U+FFFD, and nothing else changes', () => {
  const texts = {
    'a half in the middle': `a ${HALF} b`,
    'a half at the end': `a ${HALF}`,
    'a half alone': HALF,
    'several halves': `${HALF} a ${HALF}${HALF} b ${HALF}`,
    'a half before a whole pair': `${HALF}${PAIR}`,
    'a half after a whole pair': `${PAIR}${HALF}`,
    'whole pairs next to a half': `${PAIR}${PAIR} ${HALF} ${PAIR}`,
    'a second half alone': 'a \\ude00 b',
    'a second half alone next to a first': `a \\ude00${HALF} b`,
    'upper case': '\\uD83D a \\uD83D\\uDE00 b \\uDBFF',
    'mixed case': '\\uD83d a \\ud83D\\uDe00 b \\udBfF \\uDb00',
    'the ends of each range': '\\ud800 \\udbff \\udc00 \\udfff \\ud800\\udc00 \\udbff\\udfff',
    'just outside the range': `\\ud7ff \\ue000 ${HALF}`,
    'every row of first halves': '\\ud8aa \\ud9aa \\udaaa \\udbaa',
    'a half before another escape': `${HALF}\\u0041 ${HALF}\\n ${HALF}\\" ${HALF}\\\\ ${HALF}\\t`,
    'a half before plain text like a second one': `${HALF}ude00 ${HALF}\\\\ude00`,
    'an escaped backslash before the same letters': '\\\\ud83d',
    'an escaped backslash, then a half': `\\\\${HALF}`,
    'two escaped backslashes before the same letters': `\\\\\\\\ud83d ${HALF}`,
    'two escaped backslashes, then a half': `\\\\\\\\${HALF}`,
    'escaped backslashes before a pair': `\\\\${PAIR} \\\\ud83d\\\\ude00 ${HALF}`,
    'escaped backslashes all around': `C:\\\\new\\\\u ${HALF} \\\\`,
    'raw text that is not ASCII': `ünï 日本 🛒 ${HALF} 🛒`,
    'text that looks like a pattern': `& \\\\1 \\\\n / $x ${HALF} &`,
  };
  for (const [what, raw] of Object.entries(texts)) {
    const c = chat();
    c.add(says('before'), says(raw));
    const s = c.stop();
    assert.deepStrictEqual([s.replies, s.last_text], [2, whole(raw)], what);
  }
});

test('any LANG will do, with raw text and with bytes that are not UTF-8', () => {
  for (const locale of ['C', 'en_US.UTF-8', 'ja_JP.SJIS']) for (const env of [{ LANG: locale }, { LC_ALL: locale }]) {
    const c = chat(), what = JSON.stringify(env);
    c.add(says(`ünï 日本 🛒 ${HALF}`));
    assert.strictEqual(c.stop(env).last_text, 'ünï 日本 🛒 \ufffd', what);
    c.add(Buffer.from(says(`caf\xe9 \xff ${HALF} \xf0\x9f end`), 'latin1'), says(`after ${HALF}`));
    c.add(Buffer.from(uses('t1', 'Edit', { file_path: 'RAW' }, `/shop/\xff${HALF}/a.js`), 'latin1'));
    const s = c.stop(env);
    assert.deepStrictEqual([s.replies, s.last_text, s.stats.edits, s.now], [4, 'after \ufffd', 1, 'editing a.js'], what);
  }
});

test('the place in the chat is counted in its own bytes, and an unfinished line waits', () => {
  const c = chat(), next = uses('t1', 'Edit', { file_path: 'RAW' }, `/shop/${HALF}/next.js`), cut = next.indexOf(HALF) + 3;
  c.add(says(`one ${HALF} \\\\ ${PAIR}`), says(`two ${HALF}`));
  const done = c.size();
  c.add(next.slice(0, cut));                                                               // cut inside the escape
  let s = c.stop();
  assert.deepStrictEqual([s.cursor, s.replies, s.stats.edits, s.last_text], [done, 2, 0, 'two \ufffd']);
  c.add(next.slice(cut), says(`three ${HALF}`));
  s = c.stop();
  assert.deepStrictEqual([s.cursor, s.replies, s.stats.edits, s.last_text], [c.size(), 4, 1, 'three \ufffd']);
  s = c.stop();
  assert.deepStrictEqual([s.cursor, s.replies, s.stats.edits], [c.size(), 4, 1]);
});

test('a line that is not JSON is skipped, and its neighbours count', () => {
  const c = chat();
  for (const bad of [`not json ${HALF}`, `{"type":"assistant","text":"${HALF}`, '', '\\', HALF, '\\ud83', `\0${HALF}\0`, `"${HALF}`]) c.add(says(`good ${HALF}`), bad + '\n');
  c.add(says(`last ${HALF}`));
  const s = c.stop();
  assert.deepStrictEqual([s.replies, s.last_text, s.cursor], [9, 'last \ufffd', c.size()]);
});

test('a chat of 3 MB dense with backslashes is read whole', () => {
  const c = chat(), text = 'a\\"b\\n\\\\c\\t'.repeat(300), n = 900;
  c.add(says('hello'));
  c.stop();                                                                                // the first Stop of a chat reads only its last 2 MB
  c.add(Array.from({ length: n }, (_, i) => says(text + (i % 100 ? '' : HALF))).join(''));
  assert.ok(c.size() > 2.9e6 && c.size() < 4194304, String(c.size()));
  const s = c.stop();
  assert.deepStrictEqual([s.replies, s.cursor], [n + 1, c.size()]);
});
