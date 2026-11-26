// Test app: busy warmup before "ready", then a hot loop; WORKER=1 adds a worker thread, WORKER=exit one that exits
// once acknowledged, WORKER=terminate one the main thread terminates once acknowledged.
const { existsSync } = require('node:fs');
const { Worker, isMainThread, threadId } = require('node:worker_threads');

function spin(ms) { const t = Date.now(); while (Date.now() - t < ms); }
function warmup() { spin(400); }
function hot() { spin(15); }

setInterval(hot, 25);
if (isMainThread) {
  warmup();
  const w = process.env.WORKER && new Worker(__filename);
  const ack = () => process.env.PERF_DIR + '/' + process.pid + '-' + w.threadId + '.started';
  if (process.env.WORKER === 'terminate') setInterval(() => existsSync(ack()) && w.terminate(), 20);
  console.log('ready');
} else if (process.env.WORKER === 'exit') {
  const ack = process.env.PERF_DIR + '/' + process.pid + '-' + threadId + '.started';
  setInterval(() => existsSync(ack) && process.exit(0), 20);
}
