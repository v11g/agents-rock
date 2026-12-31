// The trials of a run as the report shows them: one entry per trial, one try per revision.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listTrials } from './trial-store.mjs';
import { tdir } from './trial-paths.mjs';
import { best } from './trial-numbers.mjs';
import { stepOf } from './trial-view.mjs';

const DIFF_LINES = 200;
// A human message not yet answered, or not answered at all, says so.
const NOTE = { queued: 'Waiting', sent: 'Answering…', interrupted: 'Interrupted, send it again' };
const note = (m) => (m.status === 'failed' ? `Failed: ${m.error}` : NOTE[m.status]);
const said = (m) => (note(m) ? { who: m.from, text: m.text, note: note(m) } : { who: m.from, text: m.text });

function text(dir, name) {
  const file = join(dir, name);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

// What the human asked for, else the proposal's title; both are lines of the brief.
function label(brief, k) {
  const line = /^## From the human\n(.+)$/m.exec(brief)?.[1] ?? /^# (.+)$/m.exec(brief)?.[1];
  return line?.trim() || `Try ${k}`;
}

function attempt(dir, r) {
  const diff = text(dir, `v${r.rev}.diff`);
  const lines = diff?.replace(/\n$/, '').split('\n') ?? [];
  return { try: r.rev, label: label(text(dir, `brief-v${r.rev}.md`) ?? '', r.rev), status: r.status,
    ...(r.status === 'running' && { step: stepOf(r) }), ...(r.error && { error: r.error }), responses: r.responses ?? null, measure: r.measure ?? null,
    rounds: r.rounds ?? [], diff: diff === null ? null : lines.slice(0, DIFF_LINES).join('\n'), diffTruncated: lines.length > DIFF_LINES };
}

function state(trial, revs) {
  if (revs.some((r) => r.status === 'running')) return 'running';
  if (trial.closed) return 'closed';
  if (revs.some((r) => r.status === 'queued')) return 'queued';
  return trial.kept ? 'kept' : revs.at(-1)?.status ?? 'starting';
}

function decision(trial) {
  if (trial.kept) return { kept: trial.kept };
  return trial.closed ? { closed: true } : null;
}

function view(runDir, { trial, revs, chat }) {
  const recommended = best(revs);
  const shown = revs.find((r) => r.rev === (trial.kept ?? recommended)) ?? revs.at(-1);
  return { n: trial.n, issue: trial.proposal, state: state(trial, revs), branch: shown?.branch ?? null, recommended,
    decision: decision(trial), tries: revs.map((r) => attempt(tdir(runDir, trial.n), r)),
    chat: chat.messages.map(said) };
}

// ctx: {dir} of checked(). Returns Trial[].
export const trials = ({ dir }) => listTrials(dir).map((t) => view(dir, t));
