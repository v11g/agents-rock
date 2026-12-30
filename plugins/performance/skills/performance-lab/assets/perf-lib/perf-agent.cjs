'use strict';
// Preloaded into every app node process and worker thread (NODE_OPTIONS=--require /perf-lib/perf-agent.cjs).
// Servers: profile between /perf/start and /perf/stop. Scripts (PERF_WINDOW=all): from load to exit.
// PERF_WINDOW=time: script time only, no profiler.
const fs = require('node:fs');
const path = require('node:path');
const inspector = require('node:inspector');
const { pathToFileURL } = require('node:url');
const { threadId } = require('node:worker_threads');

const DIR = process.env.PERF_DIR || '/perf';
const KEY = `${process.pid}-${threadId}`;
const out = (ext) => path.join(DIR, `${KEY}.${ext}`);
const state = { session: null, timed: false, t0: process.hrtime.bigint() };

// An in-thread session answers synchronously (checked in Task 4's spike), also inside process.on('exit').
function post(method) {
  let res = null;
  state.session.post(method, (err, r) => { res = err ? { err } : r || {}; });
  if (!res || res.err) throw res ? res.err : new Error(method + ' did not complete');
  return res;
}

function start() {
  state.session = new inspector.Session();
  state.session.connect();
  post('Profiler.enable');
  post('Profiler.start');
  fs.writeFileSync(out('started'), String(process.pid));
}

// The map for one generated script: {mapUrl, map}, mapUrl being where the map lives (the script itself when inline).
function readMap(url) {
  const fileUrl = url.startsWith('/') ? pathToFileURL(url).href : url;
  const text = fs.readFileSync(new URL(fileUrl), 'utf8');
  const ref = [...text.matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)?.[1];
  if (!ref) return null;
  const inline = /^data:application\/json[^,]*;base64,(.*)$/.exec(ref);
  if (inline) return { mapUrl: fileUrl, map: JSON.parse(Buffer.from(inline[1], 'base64').toString('utf8')) };
  const mapUrl = new URL(ref, fileUrl).href;
  return { mapUrl, map: JSON.parse(fs.readFileSync(new URL(mapUrl), 'utf8')) };
}

function mapsFor(profile) {
  const maps = {};
  const urls = new Set(profile.nodes.map((n) => n.callFrame.url));
  for (const url of urls) {
    if (!/^(file:|\/)/.test(url) || /\/(node_modules|perf-lib)\//.test(url)) continue;
    try {
      const entry = readMap(url);
      if (entry) maps[url] = entry;
    } catch { /* unreadable map: the frame stays on the built file */ }
  }
  return maps;
}

function stop() {
  const { profile } = post('Profiler.stop');
  state.session.disconnect();
  state.session = null;
  fs.writeFileSync(out('cpuprofile'), JSON.stringify(profile));
  fs.writeFileSync(out('maps.json'), JSON.stringify(mapsFor(profile)));
  fs.writeFileSync(out('done'), '');
}

function tick() {
  try {
    const has = (name) => fs.existsSync(path.join(DIR, name));
    if (!state.session && has('start') && !has('stop')) start();
    else if (state.session && has('stop')) stop();
  } catch (e) {
    process.stderr.write(`perf-agent: ${e.message}\n`);
  }
}

// A worker ended by terminate() never runs its own exit handler: the thread that created it marks it gone.
// shortcut: needs the 'worker_threads' diagnostics channel (Node 24 has it); without it a terminated worker blocks stop until its 30 s timeout.
function watchWorkers() {
  require('node:diagnostics_channel').subscribe('worker_threads', ({ worker }) => {
    const key = path.join(DIR, `${process.pid}-${worker.threadId}`);
    worker.on('exit', () => fs.existsSync(key + '.started') && fs.writeFile(key + '.gone', '', () => {}));
  });
}

// Scripts: wall time from this preload (just before the entry loads) to exit. Only the first process writes it:
// child processes inherit PERF_TIMED, so one that outlives the script cannot overwrite it.
function onExit() {
  const seconds = Number(process.hrtime.bigint() - state.t0) / 1e9;
  if (state.timed) fs.writeFileSync(path.join(DIR, 'script-time.json'), JSON.stringify({ seconds }));
  if (!state.session) return;
  if (process.env.PERF_WINDOW === 'all') stop();
  else fs.writeFileSync(out('gone'), '');
}

if (process.env.PERF_CTL !== '1') {
  process.on('exit', onExit);
  watchWorkers();
  state.timed = ['all', 'time'].includes(process.env.PERF_WINDOW) && threadId === 0 && !process.env.PERF_TIMED;
  process.env.PERF_TIMED = '1';
  if (process.env.PERF_WINDOW === 'all') start();
  else if (process.env.PERF_WINDOW !== 'time') setInterval(tick, 100).unref();
}
