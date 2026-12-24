'use strict';
// Pulse — the project map: which project an edited file belongs to, and its edit log rebuilt from old chats.
//
//   mapKey(dir)        { key, root, wt, top } for a file or a folder; null without git.
//                        root  the main checkout's physical path; worktrees and submodules fold into it
//                        key   md5 of root, the same as bash's  cd "$root" && printf %s "$(pwd -P)" | /sbin/md5 -q
//                        wt    the linked worktree's name, or ''
//                        top   the physical path of the checkout it is in: the worktree's own, or root
//                      A worktree of a bare repo, of a submodule, or of a repo whose .git is kept elsewhere, has
//                      its own key; so has a submodule moved out of its repo.
//                      A path that is gone counts for the nearest repo still around it: a removed worktree's
//                      own repo is not looked for, as git's leftover records can name the wrong one.
//                      A path over 2,000 bytes gives null: macOS allows 1,024.
//   transcriptsRoot()  where Claude Code keeps its chats
//   rebuildEdits(since)  { done, total } chat files. Adds to the edit logs each edit found in the chats and not logged
//                      yet, as log_edit in bin/pulse-hook would have: change one, change both. `since`, in ms, leaves
//                      out the files last changed before it. It deletes nothing, and touches only edits-*.jsonl.
//                      A file is placed by what is on disk now: an edit in a worktree removed since can't be placed
//                      as the hook placed it, and goes to the repo around that folder, or nowhere.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { gitRoot, gitFile } = require('./plan.js');

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const found = (root, wt, top) => ({ key: crypto.createHash('md5').update(root.replace(/\n+$/, '')).digest('hex'), root, wt, top });   // $( ) drops trailing newlines
// What a .git file says after gitdir:, without the blanks around it (only bash's: a name can end in another), or ''. A NUL is in no path.
function linkOf(d) {
  const text = gitFile(path.join(d, '.git'));
  return text.includes('\0') ? '' : (/gitdir:[\t-\r ]*([^]*[^\t-\r ])/.exec(text) || ['', ''])[1];
}
// The repo whose .git holds a checkout's records; the folder itself when its .git file leads nowhere.
// Found as find_checkout in bin/pulse-hook does, which differs from gitRoot in what is malformed: change one, change both.
function mainOf(d) {
  const link = linkOf(d), wt = link.indexOf('/.git/worktrees/'), end = wt < 0 ? `${link}/`.indexOf('/.git/') : wt;
  if (end <= 0 || (wt < 0 && link.endsWith('/.git/worktrees'))) return d;   // no name: no worktree
  const main = path.resolve(d, link.slice(0, end));       // a submodule's .git holds a relative path
  return gitRoot(main) ? fs.realpathSync(main) : d;
}

function mapKey(dir) {
  if (!dir || typeof dir !== 'string' || Buffer.byteLength(dir) > 2000) return null;
  try {
    let d = path.resolve(dir);
    while (!isDir(d) && d !== '/') d = path.dirname(d);   // a file, or gone: the nearest folder still there
    d = fs.realpathSync(d);                               // not .native: like pwd -P, it keeps the letter case it was given
    while (!gitRoot(d) && d !== '/') d = path.dirname(d);
    if (!gitRoot(d)) return null;
    const root = mainOf(d);
    if (root === d) return found(d, '', d);
    const link = linkOf(d);
    // a submodule: a folder of the checkout it sits in. A worktree of one stands for itself; git puts a `commondir` file in its records
    if (/\/\.git\/([^]*\/)?modules\//.test(link)) {
      const over = fs.existsSync(path.resolve(d, link, 'commondir')) ? null : mapKey(path.dirname(d));
      return over && mainOf(over.top) === root ? over : found(d, '', d);
    }
    return found(root, (/\/\.git\/worktrees\/([^/\r\n]*)/.exec(link) || ['', ''])[1], d);
  } catch { return null; }
}

const transcriptsRoot = () => process.env.PULSE_TRANSCRIPTS || path.join(os.homedir(), '.claude', 'projects');

const TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const LONGEST = 64 << 20;   // a longer line is passed over: nothing that size is an edit
const list = dir => { try { return fs.readdirSync(dir); } catch { return []; } };
const plain = p => { try { const st = fs.statSync(p); return st.isFile() ? st : null; } catch { return null; } };   // reading a pipe would wait for ever
const real = p => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
const parse = line => { try { return JSON.parse(line.toString()); } catch { return null; } };

// Every line of a file, as bytes, holding no more than one of them. A file that can't be read just ends there.
function eachLine(file, fn) {
  const buf = Buffer.allocUnsafe(1 << 20);
  let fd, held = [], size = 0;   // the start of a line that goes on in the next piece
  const hold = part => { size += part.length; if (size > LONGEST) held = []; else held.push(Buffer.from(part)); };
  const flush = () => { fn(Buffer.concat(held)); held = []; size = 0; };   // empty if it was too long
  try {
    fd = fs.openSync(file, 'r');
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) {
      const piece = buf.subarray(0, n);
      let from = 0;
      for (let to; (to = piece.indexOf(10, from)) >= 0; from = to + 1) {
        if (size) { hold(piece.subarray(from, to)); flush(); } else fn(piece.subarray(from, to));
      }
      if (from < n) hold(piece.subarray(from));
    }
    if (size) flush();
  } catch {} finally { if (fd !== undefined) fs.closeSync(fd); }
}

// Every chat and every subagent's chat, a workflow's included, oldest first: a resumed chat repeats the edits of the one it came from.
function transcripts(since) {
  const root = transcriptsRoot(), found = [];
  const add = (dir, name) => {
    const p = path.join(dir, name), st = name.endsWith('.jsonl') && plain(p);
    if (st && !(st.mtimeMs < since)) found.push({ p, born: st.birthtimeMs });
  };
  // A workflow's agents are some folders further down. A linked folder could lead back here, so none is gone into.
  const agents = dir => { if (real(dir)) for (const f of list(dir)) { if (f.startsWith('agent-')) add(dir, f); agents(path.join(dir, f)); } };
  for (const slug of list(root).map(d => path.join(root, d))) for (const name of list(slug)) {
    add(slug, name);
    agents(path.join(slug, name, 'subagents'));
  }
  return found.sort((a, b) => a.born - b.born || (a.p < b.p ? -1 : 1)).map(f => f.p);
}

const text = v => (typeof v === 'string' ? v.replace(/\0/g, '') : '');
// As the hook's jq does: JSON, or 'null' when missing, not text or too long.
const short = v => { const j = typeof v === 'string' && v ? JSON.stringify(v).replace(/\x7f/g, '\\u007f') : 'null'; return Buffer.byteLength(j) <= 66 ? j : 'null'; };
// As the hook's to_json does: \u000a for a newline, not \n.
const quote = s => `"${s.replace(/["\\]/g, '\\$&').replace(/[\x01-\x1f]/g, c => `\\u00${c.charCodeAt(0).toString(16).padStart(2, '0')}`)}"`;

const pathIn = input => (!input ? '' : text(input.file_path == null || input.file_path === false ? input.notebook_path : input.file_path));

// The project's key and the line for one edit, or null when the hook would log none.
function editLine({ id, tool, file, cwd, chat, at }) {
  if (['', '.', '..'].includes(file.slice(file.lastIndexOf('/') + 1))) return null;
  if (file[0] !== '/') { if (!cwd) return null; file = `${cwd}/${file}`; }
  if (Buffer.byteLength(file) > 2000) return null;
  file = path.resolve('/', file);
  let dir = path.dirname(file);
  while (!isDir(dir) && dir !== '/') dir = path.dirname(dir);
  const place = mapKey(dir);
  if (!place) return null;
  const odd = /["\\\x00-\x1f\x7f]/.test(path.basename(place.root));
  const name = odd ? 'null' : quote(path.relative(place.top, path.join(fs.realpathSync(dir), path.relative(dir, file))));
  const line = (wt, f) => `{"id":${id},"at":"${at}","tool":"${tool}","chat":${chat},"wt":${wt},"file":${f}}`;
  const wt = quote(place.wt), fits = [line(wt, name), line(wt, 'null'), line('null', 'null')].find(l => Buffer.byteLength(l) < 511);
  return { key: place.key, line: `${fits}\n` };
}

function rebuildEdits(since = 0) {
  const map = path.join(process.env.PULSE_HOME || path.join(os.homedir(), '.claude', 'pulse'), 'map'), logged = new Set();
  for (const dir of list(map).map(key => path.join(map, key))) for (const f of list(dir)) {
    if (/^edits-.*\.jsonl$/.test(f) && plain(path.join(dir, f))) eachLine(path.join(dir, f), l => logged.add(short((parse(l) || {}).id)));
  }
  const log = edit => {
    const made = editLine(edit);
    if (!made) return;
    const dir = path.join(map, made.key), file = path.join(dir, `edits-${edit.at.slice(0, 7)}.jsonl`);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file) && !plain(file)) return;
    const fd = fs.openSync(file, 'a+');   // + so that a log it can't read, and would add to every time, fails
    try {
      const { size } = fs.fstatSync(fd), last = Buffer.alloc(1);
      const open = size && fs.readSync(fd, last, 0, 1, size - 1) && last[0] !== 10;   // a last line without its newline would swallow this one
      fs.appendFileSync(fd, (open ? '\n' : '') + made.line);
    } finally { fs.closeSync(fd); }
    logged.add(edit.id);
  };
  const files = transcripts(since);
  let done = 0;
  for (const file of files) {
    const calls = new Map();   // edits still without a result
    eachLine(file, l => {
      // Most lines are neither, and parsing them all would take most of the time.
      if (!(calls.size && l.includes('"tool_result"')) && !(l.includes('"tool_use"') && TOOLS.some(t => l.includes(`"${t}"`)))) return;
      const r = parse(l), blocks = r && r.message && r.message.content;
      if (!Array.isArray(blocks)) return;
      for (const b of blocks) {
        if (!b) continue;
        if (r.type === 'assistant' && b.type === 'tool_use' && TOOLS.includes(b.name)) {
          const id = short(b.id);   // an id that can't be stored can't be recognised the next time: such an edit is left out
          if (id !== 'null' && !logged.has(id)) calls.set(b.id, { id, tool: b.name, file: pathIn(b.input), cwd: r.cwd, sessionId: r.sessionId, timestamp: r.timestamp });
        } else if (r.type === 'user' && b.type === 'tool_result' && calls.has(b.tool_use_id)) {
          const call = calls.get(b.tool_use_id), of = k => (typeof r[k] === 'string' && r[k]) || call[k];   // the hook runs when the result comes in
          calls.delete(b.tool_use_id);
          if (b.is_error) continue;   // failed or denied: the hook never ran
          try { log({ ...call, cwd: text(of('cwd')), chat: short(of('sessionId')), at: `${new Date(text(of('timestamp'))).toISOString().slice(0, 19)}Z` }); } catch {}   // no valid time, or a log that can't be written
        }
      }
    });
    done++;   // one that can't be read is done with too
  }
  return { done, total: files.length };
}

module.exports = { mapKey, transcriptsRoot, rebuildEdits };
