#!/usr/bin/env node
// Stand-in for the claude CLI in trial tests (PERF_CLAUDE_BIN). Behaviour: see references/claude-cli.md.
import { readFileSync, appendFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const input = readFileSync(0, 'utf8');

if (input.includes('FAIL')) {
  process.stderr.write('boom\n');
  process.exit(1);
}
const revise = flag('--output-format') !== 'stream-json' && /REVISE\s+(.+)/.exec(input);
if (revise) execSync(revise[1], { stdio: 'ignore' });
if (input.includes('HANG')) {
  setInterval(() => {}, 1000); // waits to be killed
} else if (flag('--output-format') === 'stream-json') {
  process.stdout.write(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'edit-stream.jsonl'), 'utf8'));
  const target = /EDIT:\s*(\S+)/.exec(input);
  if (target) appendFileSync(target[1], '// perf trial\n');
} else {
  const id = flag('--session-id') ?? flag('--resume') ?? 'fake-session';
  process.stdout.write(JSON.stringify({ type: 'result', result: input.trim(), session_id: id }) + '\n');
}
