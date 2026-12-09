import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeInside } from './lab.mjs';
import { readJson } from './paths.mjs';
import { numbered, next, read, open, tdir } from './trial-paths.mjs';
import { trialScale, namedTarget } from './trial-numbers.mjs';

export const STEPS = ['branch', 'edit', 'sandbox', 'measure', 'record'];

const slugOf = (title) => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/, '');

// Trial numbers count across every run of the lab, so branch and worktree names never collide.
function nextN(lab) {
  const runs = existsSync(join(lab, 'runs')) ? readdirSync(join(lab, 'runs')) : [];
  return next(runs.flatMap((r) => numbered(join(lab, 'runs', r, 'applied'), /^(\d+)$/)));
}

export function newTrial(runDir, proposalId) {
  const { dir, lab } = open(runDir);
  const proposal = (read(dir, 'data.json').proposals ?? []).find((p) => p.id === proposalId);
  if (!proposal) throw new Error(`unknown proposal: ${proposalId}`);
  if (listTrials(runDir).some((t) => t.trial.proposal === proposalId)) throw new Error(`proposal ${proposalId} was already tried`);
  const done = numbered(join(dir, 'findings'), /^(\d+)\.json$/);
  if (!done.length) throw new Error('run has no findings');
  const scale = trialScale(proposal, done);
  const trial = { n: nextN(lab), proposal: proposalId, slug: slugOf(proposal.title), scale,
    target: namedTarget(proposal) ?? (read(dir, `findings/${scale}.json`).script ? 'script' : null), createdAt: new Date().toISOString() };
  writeInside(dir, `applied/${trial.n}/trial.json`, trial);
  return trial;
}

// Task 6 stores the target here once the baseline is measured (trialTarget).
export function updateTrial(runDir, n, patch) {
  const trial = { ...readTrial(runDir, n).trial, ...patch };
  writeInside(open(runDir).dir, `applied/${n}/trial.json`, trial);
  return trial;
}

const revs = (runDir, n) => numbered(tdir(runDir, n), /^v(\d+)\.json$/).sort((a, b) => a - b)
  .map((k) => readJson(join(tdir(runDir, n), `v${k}.json`)));

export function readTrial(runDir, n) {
  const dir = tdir(runDir, n);
  if (!existsSync(join(dir, 'trial.json'))) throw new Error(`no trial ${n}`);
  const chat = existsSync(join(dir, 'chat.json')) ? readJson(join(dir, 'chat.json')) : { session: null, messages: [] };
  return { trial: readJson(join(dir, 'trial.json')), revs: revs(runDir, n), chat };
}

export function listTrials(runDir) {
  return numbered(join(open(runDir).dir, 'applied'), /^(\d+)$/).sort((a, b) => a - b).map((n) => readTrial(runDir, n));
}

// A request id that already has a revision returns that revision: a request is consumed once.
export function newRevision(runDir, n, { from, brief, request }) {
  const { trial, revs: all } = readTrial(runDir, n);
  const old = request && all.find((r) => r.request === request);
  if (old) return old;
  const prev = all.find((r) => from === `v${r.rev}`);
  if (from !== 'baseline' && !prev) throw new Error(`unknown base: ${from}`);
  const k = next(all.map((r) => r.rev));
  const rev = { rev: k, from, base: prev ? prev.branch : open(runDir).run.git?.head ?? null, branch: `perf/${n}-${trial.slug}-v${k}`,
    ...(request && { request }), status: 'queued', steps: STEPS.map((name) => ({ name, status: 'pending', ms: 0 })) };
  writeInside(open(runDir).dir, `applied/${n}/v${k}.json`, rev);
  writeInside(open(runDir).dir, `applied/${n}/brief-v${k}.md`, brief ?? '');
  return rev;
}

// at: {n, k}, the trial and revision.
export function updateRev(runDir, { n, k }, patch) {
  const file = join(tdir(runDir, n), `v${k}.json`);
  if (!existsSync(file)) throw new Error(`no revision v${k} in trial ${n}`);
  const rev = { ...readJson(file), ...patch };
  writeInside(open(runDir).dir, `applied/${n}/v${k}.json`, rev);
  return rev;
}
