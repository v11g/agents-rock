# Trials

A trial applies one proposal in a git worktree, measures it again and compares it with the
baseline. Trials need Claude Code: under Codex the report shows "Copy request" and nothing runs.
Commands are `node scripts/bridge.mjs <command> …` from this skill's folder. Output is JSON.

| Command | Does |
| --- | --- |
| `bridge.mjs start <runDir>` | starts the local bridge (or reuses it), prints `{url}` |
| `bridge.mjs try <runDir> <proposalId>` | same as the page's Try button: queues v1 |
| `bridge.mjs revise <runDir> <n> --from <vN\|baseline> --brief-text <text>` | queues another revision of trial n |
| `bridge.mjs close <runDir> <n>` | ends trial n: stops its work, removes its worktrees, keeps its branches |
| `bridge.mjs stop <runDir>` | stops the bridge and everything it runs |

## Flow

1. `/performance-lab --open`: `bridge.mjs start <newest runDir>` and give the human the URL.
2. A pasted "Copy request" text names a proposal: `bridge.mjs start <runDir>`, then
   `bridge.mjs try <runDir> <proposalId>`, and point the human at the URL.
3. The human reads the trial page, chats for more revisions, and picks "Keep".
   Revising from chat uses `bridge.mjs revise` only.
4. When the human is done with a trial: `bridge.mjs close <runDir> <n>`.
   When all are done: `bridge.mjs stop <runDir>`.

## Rules

- Never merge, push or switch branches. "Keep" only records the choice and shows
  `git merge perf/<n>-<slug>-v<k>` for the human to run.
- A trial writes only git metadata in the project (a branch and a worktree per revision),
  never its working tree.

## What differs from a full agent run

- Workers only edit files. The bridge itself makes the branch, builds the sandbox, measures and records.
- There are no project tests. Instead each sandbox answers every `workload.json` request once and the
  answers are compared with the baseline. Endpoints the workload never calls are not checked.
  The trial page says project tests were not run: tell the human to check behaviour before merging.
- Child runs do not inherit `--allow-build-network` or `--allow-host-reach`. A project that needed
  either cannot be trialled yet.
