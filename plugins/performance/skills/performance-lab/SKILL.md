---
name: performance-lab
description: Find what is slow in a project. Use when the user says slow app, find what is slow, profile, p95, bottleneck, why is this endpoint slow, or how does it behave as data grows. Runs the app in an isolated Docker sandbox, times and profiles it at 1x, 10x and 100x data, and writes a report of ranked, evidence-backed fixes.
---

# performance-lab

Profile a project in a throwaway Docker sandbox, then report what is slow and
what to change. Nothing in the project is touched.

## Rules

- Never write into the project, and never touch a database this skill did not create.
- Never merge. Propose only: every proposal stays in the project's current stack
  (`code | query | index | config | cache | schema`), never a rewrite or framework swap.
- Ask one question at a time, and only for what the project does not answer.
- Stopping early (error, human says stop): always run `lab.mjs down` first.
- The request mix in `workload.json` is a guess from the routes. Say so to the human and in the report.
- Load and stress runs: not in this version. Say so if asked.
- Trials ("try this fix") work under Claude Code only; see steps/trials.md. Never merge: "Mark as kept" only names the branch.

## Commands

Every command is `node scripts/lab.mjs <command> …` from this skill's folder. The output is JSON.
A `<runDir>` is the folder `init` prints; all run files live there, outside the project.

| Command | Does |
| --- | --- |
| `init <project> [--scope <folder>] [--from <runId>]` | new run; `--from` compares with an earlier run |
| `config <runDir>` | validates `sandbox.json` and `workload.json` |
| `up <runDir>` | builds and starts the sandbox |
| `seed <runDir> -- <argv>` / `seed-api <runDir> <seed.json>` | fills the sandbox database |
| `seed-record <runDir> --scale N` | records what one scale holds |
| `timing <runDir> --scale N [--windows K]` | times the app with no profiler: K fresh starts, 5 at most (the default) |
| `profile <runDir> --scale N` | profiles at 1, 10 or 100 |
| `check <runDir>` / `report <runDir> [--json]` | validates `data.json`, then builds the report (`--json` prints it) |
| `down <runDir>` / `sweep` | removes a sandbox / removes stale ones |

Trials use `scripts/bridge.mjs` (start, try, revise, close, stop), see steps/trials.md.

Flags: `--keep` leaves the sandbox up after a failure (debugging only);
`--allow-host-reach` and `--allow-build-network` only after the human agrees, and the report says so.

## Flow

1. **Read the project**: language, build and run command, routes, services it needs, seed scripts.
   Infer, state the choice, ask only real gaps.
2. **Scope**: the whole project, or one folder (the whole app still runs; only functions
   under that folder are kept). Pass it as `--scope`.
3. **Mode**: profile. Load and stress are not in this version.
4. **Sandbox**: fill `sandbox.json`, see steps/sandbox.md.
5. **Seed, time, then profile** at 1x, 10x, 100x, see steps/profile.md.
6. **Report**: write `data.json`, check it, build the report, see steps/report.md.
   Use references/common-causes.md to name causes and references/data-schema.md for the format.
7. **Clean up**: `lab.mjs down <runDir>`. Tell the human where `report.html` and `summary.md` are.
8. **Trials** (Claude Code): see steps/trials.md. `/performance-lab --open` starts the bridge for the newest run;
   a "Copy request" text starts it and queues that proposal. `bridge.mjs close` when the human is done with a trial.

Time budget: about 22 minutes. Skip 100x when seeding 10x took over 2 minutes, and say why.

## Reading the result

Times, memory, CPU and disk come from `timing` (no profiler attached). Which function or query is slow comes
from `profile`. An area with nothing measured shows "unavailable" or "not run", never ok; with only one data
size, how latency grows with data is unavailable. Runs made by 0.1 are refused: `made by performance-lab 0.1 — start a new run`.

A function under 2% of measured CPU is hidden. An endpoint failing in half or more of its
requests is listed as not measured, never used as evidence. When no project function
passes 2%, the report says so; do not invent a hot spot.

## Credits

Ideas from fast-anything (MIT OR Apache-2.0) and borghei performance-profiler (MIT + Commons Clause,
ideas only, no code or text copied). Details in references/credits.md.
