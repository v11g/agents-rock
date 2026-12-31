'use strict';
// One JSON line with this container's cgroup v2 counters; run with PERF_CTL=1 so perf-agent skips it.
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.PERF_CGROUP || '/sys/fs/cgroup';

function text(name) {
  try {
    return fs.readFileSync(path.join(DIR, name), 'utf8');
  } catch {
    return null;
  }
}

function first(name, re) {
  const m = text(name)?.match(re);
  return m ? Number(m[1]) : null;
}

// shortcut: max device, not sum — stacked dm devices repeat bytes; hosts with several independent disks undercount
function largest(io, key) {
  if (io === null) return null;
  return Math.max(0, ...Array.from(io.matchAll(new RegExp(`\\b${key}=(\\d+)`, 'g')), (m) => Number(m[1])));
}

const io = text('io.stat');
process.stdout.write(JSON.stringify({
  memoryCurrent: first('memory.current', /^(\d+)/),
  memoryPeak: first('memory.peak', /^(\d+)/),
  cpuUsec: first('cpu.stat', /^usage_usec (\d+)/m),
  ioRead: largest(io, 'rbytes'),
  ioWrite: largest(io, 'wbytes'),
}) + '\n');
