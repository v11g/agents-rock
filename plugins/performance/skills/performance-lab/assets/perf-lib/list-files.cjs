'use strict';
// list-files.cjs <root>: JSON list of files under root (relative, '/'-separated), as the image holds them.
const fs = require('node:fs');
const path = require('node:path');

const SKIP = new Set(['node_modules', '.venv', 'site-packages']);
const SYSTEM = new Set(['/perf-lib', '/proc', '/sys', '/dev']);
const MAX = 20000;

function entries(root, rel) {
  let list = [];
  try {
    list = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch { /* unreadable folder: skipped */ }
  const join = (e) => (rel ? rel + '/' + e.name : e.name);
  const keepDir = (e) => !SKIP.has(e.name) && !e.name.startsWith('.') && !SYSTEM.has(path.join(root, join(e)));
  return { dirs: list.filter((e) => e.isDirectory() && keepDir(e)).map(join), files: list.filter((e) => e.isFile()).map(join) };
}

function walk(root) {
  const out = [];
  const stack = [''];
  while (stack.length && out.length < MAX) {
    const { dirs, files } = entries(root, stack.pop());
    stack.push(...dirs);
    out.push(...files);
  }
  return out.slice(0, MAX).sort();
}

process.stdout.write(JSON.stringify(walk(path.resolve(process.argv[2] || '/'))) + '\n');
