function pump(q) {
  let i;
  while (q.active.size < q.limit && (i = q.waiting.findIndex((j) => !j.ready || j.ready())) >= 0) {
    const [job] = q.waiting.splice(i, 1);
    q.active.add(job);
    Promise.resolve().then(job.run).then(...job.settle).finally(() => {
      q.active.delete(job);
      pump(q);
    });
  }
}

// Revision jobs: at most limit at once, FIFO among the jobs that are ready.
// job: {run() → promise, ready?() → bool}; a job that is not ready waits without a slot until another job ends.
// push(job) resolves with run's result (also kept as job.done).
export function makeQueue({ limit = 3 } = {}) {
  const q = { limit, waiting: [], active: new Set() };
  const push = (job) => {
    job.done = new Promise((resolve, reject) => { job.settle = [resolve, reject]; });
    q.waiting.push(job);
    pump(q);
    return job.done;
  };
  // A waiting job leaves without running and its done resolves with undefined; false once it has started.
  const drop = (job) => {
    const i = q.waiting.indexOf(job);
    if (i < 0) return false;
    q.waiting.splice(i, 1);
    job.settle[0]();
    return true;
  };
  return { push, drop, running: () => [...q.active], waiting: () => [...q.waiting] };
}

// One measuring slot: fn runs once every earlier fn has settled.
export function makeSlot() {
  let tail = Promise.resolve();
  const hold = (fn) => {
    const out = tail.then(fn);
    tail = out.catch(() => {});
    return out;
  };
  return { hold };
}

// Single flight: one fn per key, its result kept in memory; a failure is forgotten so the next call retries.
export function makeOnce() {
  const cache = new Map();
  return (key, fn) => {
    if (!cache.has(key)) cache.set(key, Promise.resolve().then(fn).catch((e) => { cache.delete(key); throw e; }));
    return cache.get(key);
  };
}
