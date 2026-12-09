import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { canon, insideDir, within, writeInside } from './paths.mjs';

const CREDENTIAL_FILES = ['.env', '.env.*', '.npmrc', '.yarnrc.yml', '.pypirc', '.netrc', '.git-credentials', '*.pem',
  '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*', '*credentials*.json', '*service-account*.json', '*.tfstate',
  '.aws/**', '.ssh/**'];
const DETECTORS = [/AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /sk_live_[0-9a-zA-Z]{16,}/,
  /xox[abprs]-[0-9A-Za-z-]{10,}/, /gh[pousr]_[A-Za-z0-9]{36}/, /\/\/\S*:_authToken=/, /AIza[0-9A-Za-z_-]{35}/,
  /"type"\s*:\s*"service_account"/];
const SKIP_DIRS = new Set(['node_modules', '.git', '.venv']);
const TEXT_LIMIT = 2 * 1024 * 1024;

// Glob over a relative path, case-insensitive; a pattern matches at any folder depth.
function globRe(pattern) {
  const body = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]').replace(/\0/g, '.*');
  return new RegExp(`(^|/)${body}$`, 'i');
}

function walk(root, rel) {
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((d) => {
    const path = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) return SKIP_DIRS.has(d.name) ? [] : walk(root, path);
    return [path];
  });
}

function listFiles(project) {
  const r = spawnSync('git', ['-C', project, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : walk(project, '');
}

// {abs, target} for a copyable file; {skip: true} for a link leaving the project; {} for anything else.
function source(root, rel) {
  const abs = join(root, rel);
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isSymbolicLink()) return st?.isFile() ? { abs } : {};
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    return {};
  }
  if (!within(root, real)) return { skip: true };
  return statSync(real).isFile() ? { abs: real, target: relative(root, real).split(sep).join('/') } : {};
}

function audit(buf, rel) {
  if (buf.length >= TEXT_LIMIT || buf.includes(0)) return [];
  return buf.toString('utf8').split('\n').flatMap((line, i) => DETECTORS.map((d) => d.exec(line)).filter(Boolean)
    .map((m) => `${rel}:${i + 1}: ${m[0].slice(0, 4)}…`));
}

function stageFile(ctx, rel) {
  const src = source(ctx.root, rel);
  const named = [rel, src.target].some((p) => p && ctx.patterns.some((re) => re.test(p)));
  if (src.skip || (src.abs && named)) return ctx.excluded.push(rel);
  if (!src.abs) return;
  const buf = readFileSync(src.abs);
  const hits = audit(buf, rel);
  if (hits.length) return ctx.hits.push(...hits);
  writeInside(ctx.dest, rel, buf);
  chmodSync(insideDir(ctx.dest, rel), statSync(src.abs).mode & 0o777);
  ctx.staged.push(rel);
}

// Copies the project's files (git-listed, or walked) to dest, minus credential files and sandbox.exclude.
// The audit reads the exact bytes it copies; any detector hit stops the run before any build.
export async function stageProject(project, dest, exclude = []) {
  const ctx = { root: canon(project), dest, patterns: [...CREDENTIAL_FILES, ...exclude].map(globRe),
    excluded: [], hits: [], staged: [] };
  for (const rel of listFiles(ctx.root)) stageFile(ctx, rel);
  if (ctx.hits.length) {
    throw new Error(`possible credentials found; nothing was built:\n${ctx.hits.join('\n')}\n`
      + 'fix the file, or add it to sandbox.exclude');
  }
  return { files: ctx.staged.length, excluded: ctx.excluded, staged: ctx.staged };
}
