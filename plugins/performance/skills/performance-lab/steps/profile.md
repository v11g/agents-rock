# Profile

Commands run as `node scripts/lab.mjs …` from the skill folder.

1. `lab.mjs init <project> [--scope <folder>] [--from <runId>]` prints `runDir`.
2. Write `<runDir>/sandbox.json` (steps/sandbox.md) and `<runDir>/workload.json`:
   `{target, seconds, clients, requests: [{name, method, path, weight, body?, headers?, expect?}], limits?}`
   (`limits`: references/data-schema.md; set it only when the human names a limit).
   `target` is `http://app:<port>`. Guess the mix from the routes (reads outweigh writes)
   and tell the human it is a guess. Scripts: a one-request workload is enough.
3. `lab.mjs config <runDir>` until it is clean.
4. `lab.mjs up <runDir>`. An ended run (down, or a failed command) cannot go up again: `lab.mjs init <project> --from <runId>`.
5. Seed the base size (1x): `lab.mjs seed <runDir> -- <argv>` or `lab.mjs seed-api <runDir> seed.json`.
   The base size is inferred; say what it is.
6. `lab.mjs seed-record <runDir> --scale 1 --items <count> --seconds <seed time>`.
7. `lab.mjs timing <runDir> --scale 1`: the clean times, with no profiler. 5 windows by default
   (`--windows K`, 5 at most), each on a freshly started app. Writes `timing/1.json`.
8. `lab.mjs profile <runDir> --scale 1`: finds the slow functions and queries.
9. Seed up to 10x, `seed-record --scale 10`, `timing --scale 10`, `profile --scale 10`. Then the same for 100x.
   Skip a scale you must not run with `lab.mjs seed-record <runDir> --scale 100 --skip "<reason>"`
   (10x seeding took over 2 minutes, or the budget of about 22 minutes is spent).
10. `lab.mjs down <runDir>`, then steps/report.md.

## What the numbers can miss

Tell the human the ones that matter for their project.

- The memory peak includes start-up.
- Disk writes are counted when Linux saves them to disk, so a short window can miss writes still in memory.
- Disk figures come from the largest single device: stacked encrypted or LVM disks would count twice,
  and several independent disks are undercounted.
- Timing restarts only the app between windows, so data the workload writes keeps growing.

Any failure: read the message, `lab.mjs down <runDir>` unless it already cleaned up, tell the human.
A crashed earlier run leaves a sandbox behind; `lab.mjs sweep` removes it.
