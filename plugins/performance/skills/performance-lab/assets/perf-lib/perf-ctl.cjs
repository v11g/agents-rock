'use strict';
// perf-ctl start|stop|list, run inside the app container with PERF_CTL=1 so perf-agent skips this process.
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.PERF_DIR || '/perf';
const at = (name) => path.join(DIR, name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(ok, ms, what) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await sleep(100);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Keys still profiling: acknowledged, not done or gone, and their process alive.
function pending() {
  const names = new Set(fs.readdirSync(DIR));
  return [...names].filter((f) => f.endsWith('.started')).map((f) => f.slice(0, -'.started'.length))
    .filter((k) => !names.has(k + '.done') && !names.has(k + '.gone'))
    .filter((k) => alive(Number(fs.readFileSync(at(k + '.started'), 'utf8'))));
}

const commands = {
  // The previous window's files were copied out already; a fresh window starts empty.
  async start() {
    for (const f of fs.readdirSync(DIR)) fs.rmSync(at(f), { recursive: true, force: true });
    fs.writeFileSync(at('start'), '');
    await waitFor(() => fs.readdirSync(DIR).some((f) => f.endsWith('.started')), 10000, 'a profiler acknowledgement');
  },
  async stop() {
    fs.rmSync(at('start'), { force: true });
    fs.writeFileSync(at('stop'), '');
    await waitFor(() => pending().length === 0, 30000, 'every profile');
  },
  async list() {
    process.stdout.write(fs.readdirSync(DIR).sort().join('\n') + '\n');
  },
};

const cmd = process.argv[2];
if (!Object.hasOwn(commands, cmd)) {
  process.stderr.write('usage: perf-ctl.cjs start|stop|list\n');
  process.exit(2);
}
commands[cmd]().catch((e) => {
  process.stderr.write(`perf-ctl ${cmd}: ${e.message}\n`);
  process.exit(1);
});
