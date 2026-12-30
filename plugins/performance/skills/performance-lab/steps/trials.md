# Trials

A trial applies one proposal in a git worktree, measures it and compares it with the code before the change. Trials need Claude Code: under Codex the report shows "Copy request" and nothing runs.
The trials are part of the report page; `/r/<id>/trial/<n>` opens that trial in it.
Commands are `node scripts/bridge.mjs <command> …` from this skill's folder. Output is JSON.

| Command | Does |
| --- | --- |
| `bridge.mjs start <runDir>` | starts the local bridge (or reuses it), prints `{url}` |
| `bridge.mjs try <runDir> <proposalId>` | same as the page's "Try this fix": queues v1 |
| `bridge.mjs revise <runDir> <n> --from <vN\|baseline> --brief-text <text>` | queues another revision of trial n |
| `bridge.mjs close <runDir> <n>` | ends trial n: stops its work, removes its worktrees, keeps its branches |
| `bridge.mjs stop <runDir>` | stops the bridge and everything it runs |

## Flow

1. `/performance-lab --open`: `bridge.mjs start <newest runDir>` and give the human the URL, with the cost of a try (step 3).
2. A pasted "Copy request" text names a proposal: `bridge.mjs start <runDir>`, then
   `bridge.mjs try <runDir> <proposalId>`, and point the human at the URL, with the cost (step 3).
3. Before a try starts, tell the human the cost: "≈ 6 min (up to 17 if the result is close)".
   That is for 15 s windows; the report page shows it for the run's own `seconds`, next to "Try this fix".
4. The human reads the trial on the report page, asks for another try in the chat, and picks
   "Mark as kept" or "Drop this trial". Revising from your own chat uses `bridge.mjs revise` only.
5. When the human is done with a trial: `bridge.mjs close <runDir> <n>` ("Drop this trial" does the same).
   When all are done: `bridge.mjs stop <runDir>`.

## How a try is measured

- The old code, the changed code and a second copy of the old code (to see how much the numbers
  wobble by themselves) take turns, 7 rounds each. When the result is close, this is extended once to 21.
  Only speed results are extended.
- Memory and disk tries also check speed: more than 5 % slower and the result is "not clear".
  They work for server apps only; on a script project they are not measured.
- Leak and size proposals cannot be tried: "trials for leak and size proposals come in a later version".
- There are no project tests. Instead the answers to the `workload.json` requests are compared (same or
  different). If the workload has any request other than GET, HEAD or OPTIONS, they are left unchecked:
  "the workload changes data, so answers cannot be compared in one sandbox". A GET that writes is not
  detected. Endpoints the workload never calls are not checked. Tell the human to check behaviour
  before merging.
- Answers are also left unchecked for script projects ("script output is not compared") and when the
  answers change from one run to the next.

## Rules

- Never merge, push or switch branches. "Mark as kept" only records the choice; the page shows
  `git merge perf/<n>-<slug>-v<k>` for the human to run.
- "Drop this trial" stops the work and removes the worktrees. The `perf/…` branches stay until the
  human deletes them.
- A trial writes only git metadata in the project (a branch and a worktree per revision),
  never its working tree.
- Workers only edit files. The bridge itself makes the branch, builds the sandbox, measures and records.
- Child runs inherit `--allow-build-network`, not `--allow-host-reach`. A project that needed host
  reach cannot be trialled yet.
