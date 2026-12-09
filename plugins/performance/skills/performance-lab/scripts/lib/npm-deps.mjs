import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const WHY = 'the generic Node build fetches dependencies with network, and npm runs a git dependency\'s prepare script '
  + 'even under --ignore-scripts; use a registry version, or a Dockerfile that builds offline';
// A registry range, dist-tag or npm: alias; any other ':' or '/' means git, a URL or a path.
const registry = (v) => typeof v === 'string' && (!/[:/]/.test(v) || /^npm:(@[\w.-]+\/)?[\w.-]+(@[^:/]*)?$/.test(v));
const read = (dir, f) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), 'utf8')) : {});

// Generic Node build policy: registry dependencies only. Lock entries that link (workspaces) run no scripts and pass.
// shortcut: lockfileVersion 1 (no "packages" map) is not scanned; npm 7+ writes v2/v3.
export function checkPackages(dir) {
  const pkg = read(dir, 'package.json');
  for (const [name, spec] of FIELDS.flatMap((f) => Object.entries(pkg[f] ?? {}))) {
    if (!registry(spec)) throw new Error(`package.json: "${name}": "${spec}" is not a registry version; ${WHY}`);
  }
  // npm ci prefers npm-shrinkwrap.json over package-lock.json, so scan both.
  for (const lock of ['package-lock.json', 'npm-shrinkwrap.json']) {
    for (const [path, p] of Object.entries(read(dir, lock).packages ?? {})) {
      if (/^(git|file:)/.test(p.resolved ?? '')) throw new Error(`${lock}: "${path}" resolves to "${p.resolved}"; ${WHY}`);
    }
  }
}
