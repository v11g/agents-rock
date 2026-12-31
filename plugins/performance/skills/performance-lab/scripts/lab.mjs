#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { applyConfig } from './lib/config.mjs';
import { labDir, newRun } from './lib/lab.mjs';
import { up } from './lib/sandbox.mjs';
import { down } from './lib/teardown.mjs';
import { sweep } from './lib/sweep.mjs';
import { checkLocalDaemon } from './lib/host.mjs';
import { profile } from './lib/measure.mjs';
import { seed, seedApi, seedRecord } from './lib/seed-record.mjs';
import { checkRun } from './lib/check.mjs';
import { reportRun } from './lib/report-run.mjs';
import { timing } from './lib/timing.mjs';

const USAGE = 'usage: lab.mjs init <project> [--scope <folder>] [--from <runId>] | config <runDir> '
  + '| up <runDir> [--allow-host-reach] [--allow-build-network] [--keep] | seed <runDir> [--keep] -- <argv…> '
  + '| seed-api <runDir> <seed.json> [--keep] | seed-record <runDir> --scale N (--items K --seconds S | --skip <reason>) '
  + '| profile <runDir> --scale N [--runs K] [--keep] | timing <runDir> --scale N [--windows K] [--keep] | check <runDir> | report <runDir> [--json] | down <runDir> | sweep';

const OPTIONS = { scope: { type: 'string' }, from: { type: 'string' } };
const KEEP = { keep: { type: 'boolean' } };
const RECORD = { scale: { type: 'string' }, items: { type: 'string' }, seconds: { type: 'string' }, skip: { type: 'string' } };
const UP_OPTIONS = { 'allow-host-reach': { type: 'boolean' }, 'allow-build-network': { type: 'boolean' }, keep: { type: 'boolean' } };

function init(args) {
  const { values, positionals: [project] } = parse(args, OPTIONS, 1);
  const lab = labDir(project);
  const { id, dir } = newRun(lab, { project, scope: values.scope, from: values.from });
  return { lab, run: id, runDir: dir };
}

function config([runDir]) {
  applyConfig(runDir);
  return { runDir, configured: true };
}

function upCmd(args) {
  const { values, positionals } = parse(args, UP_OPTIONS, 1);
  const opts = { allowHostReach: values['allow-host-reach'], allowBuildNetwork: values['allow-build-network'], keep: values.keep };
  return up(positionals[0], opts);
}

async function downCmd([runDir]) {
  const r = await down(runDir);
  if (r.leftovers.length) throw new Error(`down could not remove everything:\n${r.leftovers.join('\n')}`);
  return r;
}

// Local daemon only: sweeping a remote one would delete objects this machine cannot vouch for.
async function sweepCmd() {
  await checkLocalDaemon();
  return { removed: await sweep() };
}

function parse(args, options, count) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options });
  if (count !== undefined && positionals.length !== count) throw new Error(USAGE);
  return { values, positionals };
}

function seedCmd(args) {
  const { values, positionals: [runDir, ...argv] } = parse(args, KEEP);
  return seed(runDir, argv, values);
}

function seedApiCmd(args) {
  const { values, positionals } = parse(args, KEEP, 2);
  return seedApi(positionals[0], positionals[1], values);
}

function recordCmd(args) {
  const { values, positionals } = parse(args, RECORD, 1);
  return seedRecord(positionals[0], { scale: Number(values.scale), items: values.items &&= Number(values.items),
    seconds: values.seconds &&= Number(values.seconds), skip: values.skip });
}

// profile and timing: --scale N and one count flag (--runs or --windows).
function scaled(args, work, count) {
  const { values, positionals } = parse(args, { ...KEEP, scale: { type: 'string' }, [count]: { type: 'string' } }, 1);
  return work(positionals[0], Number(values.scale), { ...values, [count]: values[count] &&= Number(values[count]) });
}

const COMMANDS = { init, config, up: upCmd, seed: seedCmd, 'seed-api': seedApiCmd, 'seed-record': recordCmd, profile: (args) => scaled(args, profile, 'runs'), timing: (args) => scaled(args, timing, 'windows'),
  check: ([runDir]) => checkRun(runDir), report: (args) => {
    const { values, positionals } = parse(args, { json: { type: 'boolean' } }, 1);
    return reportRun(positionals[0], values);
  }, down: downCmd, sweep: sweepCmd };

try {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!COMMANDS[cmd]) throw new Error(USAGE);
  const out = await COMMANDS[cmd](rest);
  console.log(typeof out === 'string' ? out : JSON.stringify(out));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
