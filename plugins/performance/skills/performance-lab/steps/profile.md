# Profile

Commands run as `node scripts/lab.mjs …` from the skill folder.

1. `lab.mjs init <project> [--scope <folder>] [--from <runId>]` prints `runDir`.
2. Write `<runDir>/sandbox.json` (steps/sandbox.md) and `<runDir>/workload.json`:
   `{target, seconds, clients, requests: [{name, method, path, weight, body?, headers?, expect?}]}`.
   `target` is `http://app:<port>`. Guess the mix from the routes (reads outweigh writes)
   and tell the human it is a guess. Scripts: a one-request workload is enough.
3. `lab.mjs config <runDir>` until it is clean.
4. `lab.mjs up <runDir>`. An ended run (down, or a failed command) cannot go up again: `lab.mjs init <project> --from <runId>`.
5. Seed the base size (1x): `lab.mjs seed <runDir> -- <argv>` or `lab.mjs seed-api <runDir> seed.json`.
   The base size is inferred; say what it is.
6. `lab.mjs seed-record <runDir> --scale 1 --items <count> --seconds <seed time>`.
7. `lab.mjs profile <runDir> --scale 1`.
8. Seed up to 10x, `seed-record --scale 10`, `profile --scale 10`. Then the same for 100x.
   Skip a scale you must not run with `lab.mjs seed-record <runDir> --scale 100 --skip "<reason>"`
   (10x seeding took over 2 minutes, or the budget of about 15 minutes is spent).
9. `lab.mjs down <runDir>`, then steps/report.md.

Any failure: read the message, `lab.mjs down <runDir>` unless it already cleaned up, tell the human.
A crashed earlier run leaves a sandbox behind; `lab.mjs sweep` removes it.
