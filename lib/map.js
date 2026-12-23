'use strict';
// Pulse — the project map: which project an edited file belongs to.
//
//   mapKey(dir)        { key, root, wt } for a file or a folder, there or gone; null without git.
//                        root  the main checkout's physical path; worktrees and submodules fold into it
//                        key   md5 of root, the same as bash's  cd "$root" && printf %s "$(pwd -P)" | /sbin/md5 -q
//                        wt    the linked worktree's name, or ''
//   transcriptsRoot()  where Claude Code keeps its chats

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { gitRoot } = require('./plan.js');

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

function mapKey(dir) {
  if (!dir || typeof dir !== 'string') return null;
  try {
    let d = path.resolve(dir);
    while (!isDir(d) && d !== '/') d = path.dirname(d);   // a file, or gone: the nearest folder still there
    d = fs.realpathSync(d);                               // not .native: like pwd -P, it keeps the letter case it was given
    let up = gitRoot(d);
    while (!up && d !== '/') { d = path.dirname(d); up = gitRoot(d); }
    if (!up) return null;
    let root = d, wt = '';
    const main = path.resolve(d, up);                     // a submodule's .git holds a relative path
    if (main !== d && gitRoot(main)) {                    // a .git file that leads nowhere: the folder stands for itself
      root = fs.realpathSync(main);
      wt = (/\/\.git\/worktrees\/([^/\n]+)/.exec(fs.readFileSync(path.join(d, '.git'), 'utf8')) || ['', ''])[1];
    }
    const key = crypto.createHash('md5').update(root.replace(/\n+$/, '')).digest('hex');   // $( ) drops trailing newlines
    return { key, root, wt };
  } catch { return null; }
}

const transcriptsRoot = () => process.env.PULSE_TRANSCRIPTS || path.join(os.homedir(), '.claude', 'projects');

module.exports = { mapKey, transcriptsRoot };
