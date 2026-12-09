import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { listen, newToken } from './bridge-http.mjs';
import { router } from './bridge-routes.mjs';
import { makeJobs, stopAll } from './bridge-jobs.mjs';
import { restore } from './bridge-restore.mjs';
import { makeHub } from './sse.mjs';
import { alive, pidRecord } from './pids.mjs';
import { rebuild } from './rebuild.mjs';
import { deliver } from './chat.mjs';

const IDLE = 2 * 3600e3;

const FRESH_MS = 1000;

// An unreadable lock is being written while fresh (null: held); once older than FRESH_MS its writer died (dead record).
function readLock(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return Date.now() - statSync(file).mtimeMs < FRESH_MS ? null : { pid: 0, start: null };
  }
}

// Exclusive create: false when the file exists.
function create(file, text) {
  try {
    writeFileSync(file, text, { flag: 'wx' });
    return true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    return false;
  }
}

// <lab>/bridge.lock, created exclusively; a lock whose process is gone is replaced.
// shortcut: two bridges replacing the same dead lock at the same instant could both win; fine for one person's lab.
function takeLock(lab) {
  const file = join(lab, 'bridge.lock');
  for (let i = 0; i < 2; i++) {
    if (create(file, JSON.stringify(pidRecord(process.pid)))) return true;
    const held = readLock(file);
    if (!held || alive(held)) return false;
    rmSync(file, { force: true });
  }
  return false;
}

function release(lab) {
  rmSync(join(lab, 'bridge.json'), { force: true });
  rmSync(join(lab, 'bridge.lock'), { force: true });
}

// Owner-only, written whole (temp file + rename) so start never reads half of it.
function writeInfo(b) {
  const tmp = join(b.lab, `bridge.json.${process.pid}`);
  const info = { pid: process.pid, port: b.port, token: b.token, control: b.control, startedAt: new Date().toISOString() };
  writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
  renameSync(tmp, join(b.lab, 'bridge.json'));
}

// New work is refused first (503), so nothing starts that exit would orphan. Waiting jobs stay queued on disk, running ones end interrupted (Task 6 cleanup); then the server and the lock go.
async function shutdown(b, onExit) {
  b.stopping = true;
  clearInterval(b.idle);
  await stopAll(b.work);
  b.hub.close();
  b.server.closeAllConnections();
  await new Promise((done) => b.server.close(done));
  release(b.lab);
  onExit?.();
}

// Exits after ms with no open page (event stream), no queued or running job and no chat turn.
function idleTimer(b, ms) {
  let since = Date.now();
  const busy = () => b.hub.count() > 0 || b.work.jobs.size > 0 || b.work.chats.size > 0;
  return setInterval(() => {
    if (busy()) since = Date.now();
    else if (Date.now() - since >= ms) b.shutdown();
  }, Math.min(ms, 60e3));
}

// bridge.mjs serve <lab> (canonical). null when another bridge holds the lock.
// opts: {idleMs?, rebuild?(runDir), deliver?(b, runDir, n), onExit?()}. Resolves the bridge: {port, token, work, hub, shutdown()}.
export async function serveBridge(lab, opts = {}) {
  if (!takeLock(lab)) return null;
  const b = { lab, token: newToken(), control: newToken(), hub: makeHub(), deliver: opts.deliver ?? deliver };
  b.work = makeJobs({ rebuild: opts.rebuild ?? rebuild, notify: (runDir) => b.hub.send(basename(runDir), 'update'),
    log: (runDir, n) => b.hub.send(basename(runDir), 'log', n) });
  try {
    b.server = await listen(b, router(b));
  } catch (e) {
    release(lab);
    throw e;
  }
  writeInfo(b);
  let stopping;
  b.shutdown = () => (stopping ??= shutdown(b, opts.onExit));
  b.idle = idleTimer(b, opts.idleMs ?? IDLE);
  // Messages a stopped bridge left queued are answered now, oldest first per trial.
  (await restore(lab, b.work)).forEach(({ runDir, n }) => Promise.resolve(b.deliver(b, runDir, n))
    .catch((e) => console.error(`chat: ${e.message}`)));
  return b;
}
