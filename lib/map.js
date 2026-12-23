'use strict';
// Pulse — the project map: which project an edited file belongs to.
//
//   mapKey(dir)        { key, root, wt, top } for a file or a folder, there or gone; null without git.
//                        root  the main checkout's physical path; worktrees and submodules fold into it
//                        key   md5 of root, the same as bash's  cd "$root" && printf %s "$(pwd -P)" | /sbin/md5 -q
//                        wt    the linked worktree's name, or ''
//                        top   the physical path of the checkout it is in: the worktree's own, or root
//                      A worktree of a bare repo, or of one whose .git is kept elsewhere, has its own key.
//   transcriptsRoot()  where Claude Code keeps its chats

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { gitRoot } = require('./plan.js');

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const list = p => { try { return fs.readdirSync(p); } catch { return []; } };
const found = (root, wt, top) => ({ key: crypto.createHash('md5').update(root.replace(/\n+$/, '')).digest('hex'), root, wt, top });   // $( ) drops trailing newlines

// `gone` is a path no longer there, `d` the nearest folder still there. Was it in a linked worktree? Until
// it prunes, git keeps each worktree's path in its repo, so ask the repo around `d` and those right inside
// it. Null when two repos claim it; undefined when none does. That is also the answer once git has pruned
// it (`git worktree remove` does so at once) or when its repo is somewhere else: nothing is left to tell
// it from a plain deleted folder, so it then counts for the repo around it, if there is one.
function removedWorktree(gone, d) {
  const mains = new Set();
  for (let p = d; ; p = path.dirname(p)) { const up = gitRoot(p); if (up) mains.add(path.resolve(p, up)); if (up || p === '/') break; }
  for (const n of list(d)) { const p = path.join(d, n), up = gitRoot(p); if (up) mains.add(path.resolve(p, up)); }
  let best;
  for (const main of mains) for (const wt of list(path.join(main, '.git', 'worktrees'))) {
    try {
      const rec = path.join(main, '.git', 'worktrees', wt), root = fs.realpathSync(main);
      const top = path.dirname(path.resolve(rec, fs.readFileSync(path.join(rec, 'gitdir'), 'utf8').trim()));   // can be relative
      if (top.length <= d.length || !`${gone}/`.startsWith(`${top}/`)) continue;
      if (!best || top.length > best.top.length) best = { root, wt, top };
      else if (top === best.top && root !== best.root) best = { top };
    } catch {}
  }
  return best && (best.root ? found(best.root, best.wt, best.top) : null);
}

function mapKey(dir) {
  if (!dir || typeof dir !== 'string') return null;
  try {
    const asked = path.resolve(dir);
    let d = asked;
    while (!isDir(d) && d !== '/') d = path.dirname(d);   // a file, or gone: the nearest folder still there
    const rest = path.relative(d, asked);
    d = fs.realpathSync(d);                               // not .native: like pwd -P, it keeps the letter case it was given
    if (!fs.existsSync(asked)) {                          // only to save time: what is there was not removed
      const was = removedWorktree(path.join(d, rest), d);
      if (was !== undefined) return was;
    }
    let up = gitRoot(d);
    while (!up && d !== '/') { d = path.dirname(d); up = gitRoot(d); }
    if (!up) return null;
    const main = path.resolve(d, up);                     // a submodule's .git holds a relative path
    if (main === d || !gitRoot(main)) return found(d, '', d);   // a .git file that leads nowhere: the folder stands for itself
    const root = fs.realpathSync(main), link = fs.readFileSync(path.join(d, '.git'), 'utf8').trim();
    if (/\/modules\//.test(link) && !/\/worktrees\/[^/]+$/.test(link)) {   // a submodule: a folder of the checkout it sits in
      const over = mapKey(path.dirname(d));
      if (over && over.root === root) return over;
    }
    return found(root, (/\/\.git\/worktrees\/([^/\r\n]+)/.exec(link) || ['', ''])[1], d);
  } catch { return null; }
}

const transcriptsRoot = () => process.env.PULSE_TRANSCRIPTS || path.join(os.homedir(), '.claude', 'projects');

module.exports = { mapKey, transcriptsRoot };
