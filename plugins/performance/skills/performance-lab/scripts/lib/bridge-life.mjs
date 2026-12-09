import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startTime } from './pids.mjs';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const START_MS = 10e3;
const STOP_MS = 5 * 60e3;

function readInfo(lab) {
  try {
    return JSON.parse(readFileSync(join(lab, 'bridge.json'), 'utf8'));
  } catch {
    return null;
  }
}

// HTTP to the lab's bridge with its Host, Origin and token (the control token when control). Resolves {status, body}.
export async function callBridge(info, { path, method = 'GET', body, control, timeout }) {
  const origin = `http://127.0.0.1:${info.port}`;
  const url = `${origin}${path}?t=${control ? info.control : info.token}`;
  const res = await fetch(url, { method, body: body && JSON.stringify(body), signal: timeout && AbortSignal.timeout(timeout),
    headers: { origin, 'content-type': 'application/json' } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

// bridge.json's content when that bridge answers /health with its own pid; null otherwise.
export async function liveBridge(lab) {
  const info = readInfo(lab);
  if (!info) return null;
  const r = await callBridge(info, { path: '/health', timeout: 2000 }).catch(() => null);
  return r?.status === 200 && r.body?.pid === info.pid ? info : null;
}

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!v && Date.now() < end) {
    await sleep(100);
    v = await fn();
  }
  return v;
}

// Reuses a live bridge, or starts `bridge.mjs serve <lab>` detached (output in <lab>/bridge.log) and waits for it.
export async function startBridge(lab) {
  const live = await liveBridge(lab);
  if (live) return live;
  const log = openSync(join(lab, 'bridge.log'), 'a');
  spawn(process.execPath, [BRIDGE, 'serve', lab], { detached: true, stdio: ['ignore', log, log], windowsHide: true }).unref();
  closeSync(log);
  const info = await waitFor(() => liveBridge(lab), START_MS);
  if (!info) throw new Error(`the bridge did not start within ${START_MS / 1000} s; see ${join(lab, 'bridge.log')}`);
  return info;
}

// Asks the bridge to clean up and exit, and waits until it has.
export async function stopBridge(lab) {
  const info = await liveBridge(lab);
  if (!info) return { stopped: false };
  await callBridge(info, { path: '/ctl/stop', method: 'POST', control: true });
  const gone = await waitFor(() => startTime(info.pid) === null && !existsSync(join(lab, 'bridge.json')), STOP_MS);
  if (!gone) throw new Error(`the bridge (pid ${info.pid}) did not stop`);
  return { stopped: true };
}
