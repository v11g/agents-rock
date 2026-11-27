import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEADLINES } from './docker.mjs';

// /proc/<pid>/stat: fields after "(comm)" start at field 3 (state); field 22 is the start time. A zombie has exited.
function linuxStart(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return f[0] === 'Z' ? null : f[19];
}

const QUERY = {
  darwin: (pid) => ['ps', ['-o', 'lstart=', '-p', String(pid)]],
  win32: (pid) => ['powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToFileTimeUtc()`]],
};

// The start time of a process as a string; null when there is no such process. Pids are reused, start times are not.
export function startTime(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    if (process.platform === 'linux') return linuxStart(pid);
    const [cmd, args] = QUERY[process.platform](pid);
    return spawnSync(cmd, args, { encoding: 'utf8' }).stdout?.trim() || null;
  } catch {
    return null;
  }
}

export const pidRecord = (pid) => ({ pid, start: startTime(pid) });

// True while the recorded process still runs: same pid and same start time.
export const alive = ({ pid, start }) => start != null && startTime(pid) === start;

function send(pid, sig) {
  try {
    process.kill(pid, sig);
  } catch {
    // already gone
  }
}

// Stops a recorded process (SIGINT, SIGKILL after the grace) only while its start time matches; waits until it has exited.
// false: the pid is gone or now belongs to another process, which is left alone. Throws when it outlives grace + exit.
export async function stopPid(rec) {
  if (!alive(rec)) return false;
  send(rec.pid, 'SIGINT');
  const kill = setTimeout(() => alive(rec) && send(rec.pid, 'SIGKILL'), DEADLINES.grace);
  const end = Date.now() + DEADLINES.grace + DEADLINES.exit;
  while (alive(rec) && Date.now() < end) await sleep(50);
  clearTimeout(kill);
  if (alive(rec)) throw new Error(`process ${rec.pid} did not exit`);
  return true;
}
