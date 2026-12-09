import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ISOLATION, runClaude } from './claude.mjs';
import { pidRecord } from './pids.mjs';
import { baseWorktree } from './revision-base.mjs';
import { proposalOf } from './bridge-jobs.mjs';
import { readTrial } from './trial-store.mjs';
import { open } from './trial-paths.mjs';
import { saveChat } from './trial-inbox.mjs';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
const TURN_MIN = 5;
// A path as the agent types it: quoted only when the shell needs it, so the allow rule's prefix stays what was confirmed.
const sh = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : JSON.stringify(s));
const REVISE = `node ${sh(BRIDGE)} revise`;

function system(dir, trial, proposal) {
  return [
    `You answer questions about performance trial ${trial.n}: proposal ${proposal.id}, "${proposal.title}".`,
    `Your working directory is the project at the profiled commit. The trial's files are in ${join(dir, 'applied', String(trial.n))}:`
      + ' trial.json, v<k>.json (each revision: status, steps, numbers), v<k>.diff, v<k>.log, brief-v<k>.md and chat.json.',
    'Every reply names the revision it is about (v1, v2, … or the baseline).',
    'When a change request does not make clear which revision it builds on, ask one question first and request nothing yet.',
    'A change is requested only with this command, never by editing files; each request becomes a new revision the lab edits'
      + ` and measures: ${REVISE} ${sh(dir)} ${trial.n} --from <vN|baseline> --brief-text "<what to change>"`,
  ].join('\n');
}

// references/claude-cli.md, chat line. JSON-valued flags are single argv entries.
const chatArgs = (dir, sys, session) => ['-p', '--output-format', 'json', '--tools', 'Read', 'Grep', 'Glob', 'Bash',
  '--allowedTools', `Bash(${REVISE}:*)`, '--add-dir', dir, ...ISOLATION, '--append-system-prompt', sys, ...session];

function parsed(out) {
  try {
    return JSON.parse(out.trim().split('\n').at(-1));
  } catch {
    return null;
  }
}

function outcome(r) {
  if (r.aborted) return { status: 'interrupted' };
  if (r.timedOut) return { status: 'failed', error: `the chat turn passed its ${TURN_MIN} min deadline and was stopped` };
  const res = parsed(r.out);
  if (r.code === 0 && res && !res.is_error) return { status: 'answered', text: String(res.result ?? '') };
  return { status: 'failed', error: (res?.result || r.err.trim().split('\n').at(-1) || `claude exited with code ${r.code}`) };
}

// One claude -p turn for msg in the run's baseline worktree (shared with the baseline measure through ctx.once).
// Resolves {status: answered|failed|interrupted, text?, error?, session}; the session is kept only once a turn answered.
export async function runTurn(b, runDir, { n, msg, signal }) {
  const { run, dir } = open(runDir);
  const wt = await b.work.ctx.once(`${run.id}:wt`, () => baseWorktree(runDir));
  const { trial, chat } = readTrial(runDir, n);
  const session = chat.session ? ['--resume', chat.session] : ['--session-id', randomUUID()];
  const r = await runClaude(chatArgs(dir, system(dir, trial, proposalOf(runDir, trial.proposal)), session), {
    cwd: join(wt, run.git.rel), input: msg.text, env: { PERF_MESSAGE_ID: msg.id }, deadline: TURN_MIN * 60e3, signal,
    onSpawn: (pid) => saveChat(runDir, n, (c) => ({ ...c, pid: pidRecord(pid) })) });
  return { ...outcome(r), session: session[1] };
}
