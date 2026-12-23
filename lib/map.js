'use strict';
// Pulse — the project map: which project an edited file belongs to.
//
//   mapKey(dir)        { key, root, wt, top } for a file or a folder; null without git.
//                        root  the main checkout's physical path; worktrees and submodules fold into it
//                        key   md5 of root, the same as bash's  cd "$root" && printf %s "$(pwd -P)" | /sbin/md5 -q
//                        wt    the linked worktree's name, or ''
//                        top   the physical path of the checkout it is in: the worktree's own, or root
//                      A worktree of a bare repo, or of one whose .git is kept elsewhere, has its own key.
//                      A path that is gone counts for the nearest repo still around it: a removed worktree's
//                      own repo is not looked for, as git's leftover records can name the wrong one.
//   transcriptsRoot()  where Claude Code keeps its chats

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { gitRoot } = require('./plan.js');

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const found = (root, wt, top) => ({ key: crypto.createHash('md5').update(root.replace(/\n+$/, '')).digest('hex'), root, wt, top });   // $( ) drops trailing newlines

function mapKey(dir) {
  if (!dir || typeof dir !== 'string') return null;
  try {
    let d = path.resolve(dir);
    while (!isDir(d) && d !== '/') d = path.dirname(d);   // a file, or gone: the nearest folder still there
    d = fs.realpathSync(d);                               // not .native: like pwd -P, it keeps the letter case it was given
    let up = gitRoot(d);
    while (!up && d !== '/') { d = path.dirname(d); up = gitRoot(d); }
    if (!up) return null;
    const main = path.resolve(d, up);                     // a submodule's .git holds a relative path
    if (main === d || !gitRoot(main)) return found(d, '', d);   // a .git file that leads nowhere: the folder stands for itself
    const root = fs.realpathSync(main), link = /gitdir:\s*([^]+)/.exec(fs.readFileSync(path.join(d, '.git'), 'utf8'))[1].trim();
    // a submodule: a folder of the checkout it sits in. A worktree of one is not; git puts a `commondir` file in its records
    if (/\/\.git\/([^]+\/)?modules\//.test(link) && !fs.existsSync(path.resolve(d, link, 'commondir'))) {
      const over = mapKey(path.dirname(d));
      if (over && over.root === root) return over;
    }
    return found(root, (/\/\.git\/worktrees\/([^/\r\n]+)/.exec(link) || ['', ''])[1], d);
  } catch { return null; }
}

const transcriptsRoot = () => process.env.PULSE_TRANSCRIPTS || path.join(os.homedir(), '.claude', 'projects');

module.exports = { mapKey, transcriptsRoot };
