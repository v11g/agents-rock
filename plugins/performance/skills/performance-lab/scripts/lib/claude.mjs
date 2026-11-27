import { spawn } from 'node:child_process';
import { DEADLINES } from './docker.mjs';

// references/claude-cli.md: no project settings, hooks or MCP servers. JSON values are single argv entries (no shell).
export const ISOLATION = ['--setting-sources', 'user', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config',
  '--mcp-config', '{"mcpServers":{}}'];
// No file tool in --allowedTools: an allow rule without a path let the worker write outside cwd.
export const EDIT_ARGS = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', 'Read', 'Edit', 'Write', 'Grep', 'Glob',
  '--permission-mode', 'acceptEdits', ...ISOLATION];

function lines(s, chunk, onLine) {
  s.out += chunk;
  const parts = (s.rest + chunk).split('\n');
  s.rest = parts.pop();
  for (const l of parts) onLine?.(l);
}

// SIGTERM, SIGKILL after the grace; why: timedOut | aborted.
function stop(child, s, why) {
  if (s.timedOut || s.aborted) return;
  s[why] = true;
  child.kill('SIGTERM');
  s.kill = setTimeout(() => child.kill('SIGKILL'), DEADLINES.grace);
}

// Deadline and abort stop the CLI; returns what turns the exit code into the result.
function watch(child, s, opts) {
  const abort = () => stop(child, s, 'aborted');
  const timer = opts.deadline && setTimeout(() => stop(child, s, 'timedOut'), opts.deadline);
  opts.signal?.addEventListener('abort', abort, { once: true });
  return (code) => {
    [timer, s.kill].forEach(clearTimeout);
    opts.signal?.removeEventListener('abort', abort);
    if (s.rest) opts.onLine?.(s.rest);
    return { code, out: s.out, err: s.err, timedOut: s.timedOut, aborted: s.aborted };
  };
}

// PERF_CLAUDE_BIN || claude, no shell. opts: {cwd, input, env? (added to process.env), deadline?, signal?, onLine?(line), onSpawn?(pid)}.
// Resolves {code, out, err, timedOut, aborted} once the CLI has exited.
export function runClaude(args, opts) {
  if (opts.signal?.aborted) return Promise.resolve({ code: null, out: '', err: 'aborted', timedOut: false, aborted: true });
  const env = opts.env && { ...process.env, ...opts.env };
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PERF_CLAUDE_BIN || 'claude', args, { cwd: opts.cwd, env });
    if (child.pid) opts.onSpawn?.(child.pid);
    const s = { out: '', err: '', rest: '', timedOut: false, aborted: false };
    child.stdout.on('data', (d) => lines(s, String(d), opts.onLine));
    child.stderr.on('data', (d) => { s.err += d; });
    const done = watch(child, s, opts);
    child.on('error', reject);
    child.on('close', (code) => resolve(done(code)));
    child.stdin.on('error', () => {}); // a CLI that exits before reading its input
    child.stdin.end(opts.input ?? '');
  });
}
