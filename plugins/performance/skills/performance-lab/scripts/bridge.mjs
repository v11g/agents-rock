#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { assertV2, openRun } from './lib/lab.mjs';
import { canon, labRoot } from './lib/paths.mjs';
import { callBridge, liveBridge, startBridge, stopBridge } from './lib/bridge-life.mjs';
import { serveBridge } from './lib/bridge-serve.mjs';
import { closeTrial, makeJobs } from './lib/bridge-jobs.mjs';
import { addRequest } from './lib/trial-inbox.mjs';
import { rebuild } from './lib/rebuild.mjs';

const USAGE = 'usage: bridge.mjs start <runDir> | stop <runDir> | try <runDir> <proposalId> '
  + '| revise <runDir> <n> --from <vN|baseline> --brief-text <text> | close <runDir> <n> | serve <lab>';

async function start([runDir]) {
  const { run, lab } = openRun(runDir);
  const info = await startBridge(lab);
  return { url: `http://127.0.0.1:${info.port}/r/${run.id}/?t=${info.token}` };
}

function checked(r) {
  if (r.status !== 200) throw new Error(r.body?.error ?? `the bridge answered ${r.status}`);
  return r.body;
}

// Same as the page's Try button: through the bridge, which queues v1.
async function tryCmd([runDir, proposal]) {
  const { run, lab } = openRun(runDir);
  return checked(await callBridge(await startBridge(lab), { path: `/r/${run.id}/api/try`, method: 'POST', body: { proposal } }));
}

function revise(args) {
  const options = { from: { type: 'string' }, 'brief-text': { type: 'string' } };
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options });
  if (positionals.length !== 2 || !values.from) throw new Error(USAGE);
  assertV2(openRun(positionals[0]).run);
  const req = addRequest(positionals[0], Number(positionals[1]), { from: values.from, brief: values['brief-text'],
    message: process.env.PERF_MESSAGE_ID });
  return { request: req.id };
}

// Through a running bridge (it owns the jobs); with none running, on the files directly.
async function close([runDir, n]) {
  const { run, lab } = openRun(runDir);
  const info = await liveBridge(lab);
  if (info) return checked(await callBridge(info, { path: `/ctl/r/${run.id}/trial/${Number(n)}/close`, method: 'POST', control: true }));
  await closeTrial(makeJobs({ rebuild }), join(lab, 'runs', run.id), Number(n));
  return { closed: Number(n) };
}

async function serve([lab]) {
  const dir = canon(lab);
  if (!existsSync(dir) || dirname(dir) !== canon(labRoot())) throw new Error(`not a lab folder: ${lab}`);
  const b = await serveBridge(dir, { idleMs: Number(process.env.PERF_BRIDGE_IDLE_MS) || undefined, onExit: () => process.exit(0) });
  if (!b) return { serving: false, reason: 'another bridge holds the lock' };
  ['SIGTERM', 'SIGINT'].forEach((s) => process.on(s, () => b.shutdown()));
  return { serving: true, pid: process.pid, port: b.port };
}

const COMMANDS = { start, stop: ([runDir]) => stopBridge(openRun(runDir).lab), try: tryCmd, revise, close, serve };

try {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!COMMANDS[cmd]) throw new Error(USAGE);
  console.log(JSON.stringify(await COMMANDS[cmd](rest)));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
