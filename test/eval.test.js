'use strict';
// Runs every offline replay suite in lib/eval.js. Never --real: that reads your own chats.
// eval.js exits 0 even when it checked nothing, so exit 0 alone does not count as a pass here.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const EVAL = path.join(__dirname, '..', 'lib', 'eval.js');
const SUITES = ['health', 'needs-you', 'number', 'modes', 'goal', 'phases', 'cost'];

// An empty home, so a suite that wandered into ~/.claude would find nothing there.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-test-home-'));
process.on('exit', () => fs.rmSync(HOME, { recursive: true, force: true }));

// What is wrong with a run, or '' when it is good.
function problem(suite, { status, stdout, stderr }) {
  const out = stdout || '';
  const fails = out.split(/\n(?=PASS |FAIL )/).filter(l => l.startsWith('FAIL ')).join('\n') + '\n' + (stderr || '');
  const m = new RegExp(`^${suite}: (\\d+) passed, (\\d+) failed`, 'm').exec(out);
  if (!m) return `no "${suite}: N passed, M failed" line (exit ${status})\n${fails}`;
  if (status !== 0 || m[2] !== '0') return `exit ${status}, ${m[2]} failed\n${fails}`;
  return m[1] === '0' ? 'nothing was checked' : '';
}

function replay(suite, ...args) {
  const r = spawnSync(process.execPath, [EVAL, ...args], { encoding: 'utf8', timeout: 120000, env: { ...process.env, HOME } });
  assert.strictEqual(problem(suite, r), '');
}

test('eval --baseline', () => replay('baseline', '--baseline'));
for (const s of SUITES) test(`eval --suite ${s}`, () => replay(s, '--suite', s));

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
