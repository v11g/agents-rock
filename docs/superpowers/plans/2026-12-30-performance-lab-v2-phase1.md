# performance-lab v2 phase 1: engine, clean timing, resources, I/O, report skeleton — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> FIRST: invoke the Skill tool with skill `ponytail:ponytail` and work in that mode.

**Goal:** Deliver phase 1 of the v2 design: a shared statistics engine, a clean-timing phase with cgroup
resources and I/O, trials decided by the engine, and the new report written as `report.json` and
rendered into the approved one-app `report.html`.

**Architecture:** New pure modules (`scripts/lib/stats/`, `timing-summary.mjs`, `model-*.mjs`) hold
every rule and number; thin Docker modules (`timing.mjs`, `cgroup.mjs`, `rounds.mjs`, `ref-image.mjs`)
gather readings through the existing `compose()`/`must()` helpers. The report model is built once,
written as JSON, embedded into the HTML template, and rendered client-side by the template's own JS
(ported from the approved mockup), so JSON and HTML cannot disagree.

**Tech Stack:** Node ≥ 18.3 built-ins only (`node:test`, `node:crypto`),
Docker Engine ≥ 28 / Compose v2, cgroup v2, plain HTML/CSS/SVG with IBM Plex (OFL) embedded.

**Spec:** `docs/superpowers/specs/2026-12-29-performance-lab-measurements-design.md` (§4, §5.2, §5.3,
§5.5, §5.6 first half, §6 first two bullets and ranking, §7 refs `route/res/io`, §7.1, §7.2, §8, §9,
§11 item 1). Mockup: `docs/mockups/performance-lab-v2/report.html` and `report.json` (approved
2026-12-30).

All paths below are relative to `plugins/performance/skills/performance-lab/` unless they start with
`docs/`. Tests run with `node --test scripts/test/<name>.test.mjs` from that folder; the full suite is
`npm test` from the repo root.

## Global Constraints

- Quality gates are enforced by `scripts/test/quality-gates.test.mjs` on every `.mjs/.cjs/.py` file,
  tests included: ≤ 200 lines per file, ≤ 10 functions per file, ≤ 40 lines per function, ≤ 3
  parameters, nesting ≤ 2. Split by responsibility when a file would pass them.
- No new npm dependency. No network from any script. Never write into the profiled project.
- A missing counter is `null` plus an entry in `unavailable`, never `0` (spec §2 anti-goal).
- Statistics defaults (spec §4): 7 runs per group, minimum 3, one extension to 21 per group,
  2,000 bootstrap resamples, interval ends 2.5 % / 97.5 %, noise floor 0.005, minGain 0.03
  (bar `1 / (1 − 0.03)` = 1.0309…), resource goals may not slow speed by more than 5 %.
- Orders: `ABC CBA BCA ACB CAB BAC`, one warm-up round (not counted).
- Clean timing: K = 5 windows per scale by default; CPU readings under 50 ms per window are not
  compared.
- Report schema id: `performance-lab/report@2`. JSON holds plain text and numbers, no HTML.
- New runs are marked `labVersion: 2` in `run.json`; `check`, `report`, `--from` and the bridge
  refuse a run without it with exactly: `made by performance-lab 0.1 — start a new run`.
- Copy is plain English for a mid-level engineer (spec §8), sentence case, no jargon in front.
- Never call `String.prototype.replace` with a replacement string that can contain `$`; pass a
  function (existing gotcha in this codebase).
- No version bump in this plan: `plugin.json` 0.2.0 happens at release (plugin-release skill).

## Decisions taken here (spec §13 "left to the planner", plus three calls to confirm in review)

1. **memory.peak is not reset.** On kernel ≥ 6.12 a reset is local to the file descriptor that
   wrote it, so a separate `docker exec` cannot reset it for a later reader. Every phase-1 window
   already recreates the app container, so `memory.peak` is that window's peak including startup;
   the report says "includes start-up".
2. **No 250 ms `memory.current` sampler.** Every `docker exec` into the app joins its cgroup and
   would bill its own CPU to the app. Each window reads the cgroup three times (two reads before the
   workload, one after); the difference of the two before-reads is the reader's own cost and is
   subtracted from the CPU and I/O deltas.
3. **Findings files keep their v1 shape** (endpoints and queries stay); `route:`/`endpoint:` refs
   resolve against `timing/<scale>.json` instead, so evidence latency is always unprofiled.
4. **Limits units** (`workload.json` → `scenario.limits`, all optional): `maxMemory` bytes (peak per
   window), `maxCpu` cores (average over the window), `maxRead` / `maxWrite` bytes per request.
5. **Confirm in review — "Drop this trial"** calls the existing close (stops work, removes
   worktrees, keeps the `perf/…` branches); the copy says the branch stays until you delete it. The
   spec says "deletes the branch"; deleting branches in the user's repo is left out of phase 1.
6. **Confirm in review — trials for `leak` and `size` proposals** are refused in phase 1 with
   "trials for leak and size proposals come in a later version"; their refs do not exist yet.
7. **Confirm in review — "Did your tests pass"** shows the v1 same-answers check in phase 1
   ("Every workload request answered the same as your code"); project test counts are phase 3.

## Review Focus

1. **cgroup v1 host, or cgroup files unreadable** → every resource reading `null`, listed in
   `unavailable`, Memory and I/O areas `unavailable`, never "ok". Test owned by Task 3.
2. **A route that fails in some windows but not all** (failRate ≥ 0.5 in at least one window) →
   excluded from the route summary and the noise estimate, Latency area `attention` with "excluded
   for failures". Test owned by Task 5.
3. **The app dies during trial rounds so a group has < 3 usable runs** → plain ratio shown,
   verdict `inconclusive`, reason "fewer than 3 usable runs", never a crash or `faster`. Test owned
   by Task 8.
4. **Route names, file paths or agent text containing `</script>` or `<!--`** → the embedded JSON
   cannot break out of its `<script>` tag; the page shows the text literally. Test owned by Task 12.
5. **base and candidate answer differently** → the revision is measured and shown, its tests step
   says the answers differ, and it is never the recommended try. Test owned by Task 9.

---

### Task 1: Spike — cgroup v2 inside the app container (spec §12 items 1–2)

**Files:**
- Create: `references/cgroup.md`

- [ ] **Step 1: Read the files from a non-root container** on this machine:
  `docker run --rm --user 1000 node:22-alpine sh -c 'cat /sys/fs/cgroup/memory.peak /sys/fs/cgroup/memory.current /sys/fs/cgroup/cpu.stat /sys/fs/cgroup/io.stat; uname -r'`
  and the same with `python:3.12-slim`. Expected: numbers for all four files (io.stat may be empty).
- [ ] **Step 2: Check io.stat sees container writes:** run
  `dd if=/dev/zero of=/tmp/x bs=1M count=64 oflag=direct` then read `io.stat` in the same container.
  Expected: a `wbytes=` total ≥ 64 MiB, or record that overlayfs hides it.
- [ ] **Step 3: Write `references/cgroup.md`**: kernel and Engine version, which files were readable,
  whether io.stat counted the write, and the two consequences (decisions 1–2 above). If io.stat did
  not count the write, Task 3's `ioRead/ioWrite` stay but the I/O area must say "page-cache and
  overlay writes are not counted" — note it there.
- [ ] **Step 4: Commit** — `docs(performance): record cgroup v2 spike findings`

### Task 2: Statistics engine (spec §4)

**Files:**
- Create: `scripts/lib/stats/bootstrap.mjs`, `scripts/lib/stats/verdict.mjs`,
  `scripts/lib/stats/schedule.mjs`, `scripts/lib/stats/rank.mjs`
- Test: `scripts/test/stats.test.mjs`

**Interfaces:**
- Produces:
  - `rng(seed: number) → () => number` (mulberry32, values in [0, 1))
  - `median(xs: number[]) → number` (re-export the one in `trial-side.mjs` by moving it here; make
    `trial-side.mjs` import it)
  - `bootstrapRatio(base: number[], cand: number[], opts?: {resamples=2000, seed=1}) → {point, low, high}`
    — ratio = median(base) ÷ median(cand); percentile ends at 2.5 / 97.5 %, then clamped so
    `low ≤ point ≤ high`.
  - `noiseOf(base: number[], control: number[], seed?: number) → number` — larger distance of the
    `bootstrapRatio(base, control)` ends from 1, floor 0.005.
  - `bar(noise: number, minGain=0.03) → number` = `max(1 + noise, 1 / (1 − minGain))`
  - `verdictOf(ci, noise, minGain=0.03) → 'faster'|'slower'|'inconclusive'` — faster if
    `ci.low > bar`, slower if `ci.high < 1 / (1 + noise)`.
  - `resourceVerdict(ci, noise, speedCi) → {verdict: 'lower'|'higher'|'inconclusive', reason?}` —
    same rule on the reduction ratio; `inconclusive` with reason `slower by more than 5 %` when
    `speedCi.high < 1 / 1.05`.
  - `shouldExtend({ci, noise, goal, runs}) → boolean` — only `goal === 'speed'`, `runs < 21`,
    `ci.point > bar(noise)`, `ci.low <= bar(noise)`, `ci.point >= 1`.
  - `ORDERS = ['ABC','CBA','BCA','ACB','CAB','BAC']`
  - `schedule(rounds: number, seed: number) → {roles: {A, B, C}, windows: [{round, letter}]}` — roles
    is a seeded permutation of `base/candidate/control` onto A/B/C; round 0 is the warm-up
    (`ORDERS[0]`), rounds 1…n use `ORDERS[(round − 1) % 6]`.
  - `conservative(g: {low, point, high, noise}) → number` — `low` if `low > 1 + noise`, `high` if
    `high < 1 / (1 + noise)`, else 1.
  - `rankRevisions(revs: [{rev, goals: {speed?, memory?, cpu?, io?}}]) → [{rev, dropped, score}]` —
    dropped when another rev is ≥ on every shared goal's conservative ratio and > on one; score =
    geometric mean of conservative ratios; sorted by score, dropped last.

- [ ] **Step 1: Write the failing tests** in `scripts/test/stats.test.mjs`:

```js
test('bootstrap of constant groups is exact', () => {
  const r = bootstrapRatio([100, 100, 100], [90, 90, 90]);
  assert.equal(r.point.toFixed(4), '1.1111');
  assert.deepEqual([r.low, r.high].map((x) => x.toFixed(4)), ['1.1111', '1.1111']);
});
test('same seed, same interval; interval contains the point', () => {
  const a = [41, 40.8, 41.6, 41.1, 40.9, 41.4, 41.2], b = [38.7, 38.4, 39, 38.5, 38.4, 38.8, 38.6];
  assert.deepEqual(bootstrapRatio(a, b, { seed: 7 }), bootstrapRatio(a, b, { seed: 7 }));
  const r = bootstrapRatio(a, b); assert.ok(r.low <= r.point && r.point <= r.high);
});
test('noise has a 0.5 % floor', () => assert.equal(noiseOf([50, 50, 50], [50, 50, 50]), 0.005));
test('verdict bar is the larger of noise and minimum gain', () => {
  assert.equal(verdictOf({ low: 1.031, point: 1.05, high: 1.07 }, 0.005), 'faster');
  assert.equal(verdictOf({ low: 1.03, point: 1.05, high: 1.07 }, 0.005), 'inconclusive');
  assert.equal(verdictOf({ low: 1.04, point: 1.06, high: 1.08 }, 0.05), 'inconclusive');
  assert.equal(verdictOf({ low: 0.9, point: 0.92, high: 0.94 }, 0.01), 'slower');
});
test('a resource gain that slows speed by more than 5 % is inconclusive', () => {
  const v = resourceVerdict({ low: 1.2, point: 1.3, high: 1.4 }, 0.01, { low: 0.9, point: 0.92, high: 0.94 });
  assert.deepEqual(v, { verdict: 'inconclusive', reason: 'slower by more than 5 %' });
});
test('extend only a speed goal that is past the bar on the median but not the low end', () => {
  const ci = { low: 1.02, point: 1.06, high: 1.1 };
  assert.equal(shouldExtend({ ci, noise: 0.005, goal: 'speed', runs: 7 }), true);
  assert.equal(shouldExtend({ ci, noise: 0.005, goal: 'memory', runs: 7 }), false);
  assert.equal(shouldExtend({ ci, noise: 0.005, goal: 'speed', runs: 21 }), false);
});
test('schedule: warm-up first, six orders cycle, roles are a seeded permutation', () => {
  const s = schedule(7, 3);
  assert.equal(s.windows.length, 24);
  assert.deepEqual(s.windows.slice(0, 3).map((w) => w.round), [0, 0, 0]);
  assert.equal(s.windows.slice(3, 6).map((w) => w.letter).join(''), 'ABC');
  assert.equal(s.windows.slice(21, 24).map((w) => w.letter).join(''), 'ABC');
  assert.deepEqual(Object.values(s.roles).sort(), ['base', 'candidate', 'control']);
  assert.deepEqual(schedule(7, 3).roles, s.roles);
});
test('rank drops a dominated revision and counts gains inside noise as 1', () => {
  const g = (low, point, high) => ({ low, point, high, noise: 0.01 });
  const out = rankRevisions([{ rev: 1, goals: { speed: g(1.05, 1.07, 1.09) } },
    { rev: 2, goals: { speed: g(1.0, 1.02, 1.04) } }]);
  assert.deepEqual(out.map((r) => [r.rev, r.dropped]), [[1, false], [2, true]]);
  assert.equal(out[1].score, 1);
});
```

- [ ] **Step 2: Run** `node --test scripts/test/stats.test.mjs` — Expected: FAIL, modules not found.
- [ ] **Step 3: Implement the four modules** with the signatures above (one responsibility each).
- [ ] **Step 4: Run** the stats test and `node --test scripts/test/trial-numbers.test.mjs scripts/test/quality-gates.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** — `feat(performance): add statistics engine`

### Task 3: cgroup readers (spec §5.3, §5.5)

**Files:**
- Create: `assets/perf-lib/cgroup-read.cjs`, `assets/perf-lib/cgroup_read.py`, `scripts/lib/cgroup.mjs`
- Modify: `scripts/lib/config.mjs` (optional `limits` in the workload spec)
- Test: `scripts/test/cgroup.test.mjs`, `scripts/test/config.test.mjs`

**Interfaces:**
- Consumes: `compose`, `must` (existing), `runtimeBin(sandbox)` from `measure.mjs`.
- Produces:
  - Both readers print one JSON line `{memoryCurrent, memoryPeak, cpuUsec, ioRead, ioWrite}`, each a
    number or `null`; root dir from `PERF_CGROUP` env (default `/sys/fs/cgroup`) so tests can point
    at a fixture folder. `io.stat` sums every `rbytes=`/`wbytes=` across devices; an empty io.stat is 0
    only when the file exists.
  - `readCgroup(dir: string, sandbox) → Promise<snapshot>` — `compose exec -T -e PERF_CTL=1 -e
    NODE_OPTIONS= app <runtimeBin> /perf-lib/cgroup-read.cjs` (Python: `cgroup_read.py`, no
    `NODE_OPTIONS`); a failed exec yields an all-`null` snapshot, not a throw.
  - `resources(snaps: {first, second, after}, okRequests: number, seconds: number) → {memoryPeak,
    memoryCurrent, cpuMs, cores, cpuMsPerRequest, readBytes, writeBytes, readPerRequest,
    writePerRequest, unavailable: string[]}` — deltas `after − second − (second − first)`, floored
    at 0; per-request values `null` when `okRequests` is 0.
  - `checkLimits(windows: resources[], limits?) → {memory, cpu, read, write}` each
    `{state: 'pass'|'exceeded'|'inconclusive'|'unavailable'|'none', worst}`; `none` when no limit is
    set; `cpu` is `inconclusive` when any window's `cpuMs < 50`.

- [ ] **Step 1: Write the failing tests:** reader scripts run with `node`/`python3` against a fixture
  dir written by the test (`memory.peak` 734003200, `cpu.stat` with `usage_usec 1200000`, `io.stat`
  with two devices `rbytes=10 wbytes=20` and `rbytes=5 wbytes=1`) → `{memoryPeak: 734003200, cpuUsec:
  1200000, ioRead: 15, ioWrite: 21}`; a fixture dir without files → all `null`. `resources` with
  first `cpuUsec 1000`, second `1060`, after `61060`, ok 300, 15 s → `cpuMs` 59.94,
  `cpuMsPerRequest` 0.1998, `cores` 0.003996. All-null snapshots → every reading `null` and
  `unavailable` lists `memory, cpu, io` (Review Focus 1). `checkLimits` with `maxMemory` 700 MiB and a
  peak of 734003200 → `memory.state === 'exceeded'`; a window with `cpuMs` 40 and `maxCpu` 1 → `cpu`
  `inconclusive`. Config: `limits: { maxMemory: -1 }` is rejected; `limits` absent is accepted.
- [ ] **Step 2: Run** `node --test scripts/test/cgroup.test.mjs scripts/test/config.test.mjs` — FAIL.
- [ ] **Step 3: Implement** the two readers (≤ 40 lines each, no dependencies), `cgroup.mjs`, and the
  `limits` entry in `config.mjs`'s `WORKLOAD` spec (each key a positive number, all optional).
  `perf.Dockerfile` already copies all of `perf-lib/`.
- [ ] **Step 4: Run** the two tests plus `scripts/test/perf-agent.test.mjs` — PASS.
- [ ] **Step 5: Commit** — `feat(performance): read container cgroup resources`

### Task 4: Unprofiled windows — pooled latency and script timing without the sampler

**Files:**
- Modify: `scripts/workload.mjs` (`runWorkload` adds `pooled`), `assets/perf-lib/perf-agent.cjs`,
  `assets/perf-lib/perf_run.py` (`PERF_WINDOW=time`)
- Test: `scripts/test/workload.test.mjs`, `scripts/test/perf-agent.test.mjs`, `scripts/test/perf-run-py.test.mjs`

**Interfaces:**
- Produces: `runWorkload(cfg) → {seconds, endpoints, pooled}` where `pooled` is `summarize` over all
  routes' ok latencies with summed `failed/cancelled`. `PERF_WINDOW=time`: the agent writes
  `/perf/script-time.json` exactly as with `all`, but never starts a profiler.

- [ ] **Step 1: Failing tests:** two routes with latencies `[1,2,3]` and `[10]` → `pooled.ok` 4,
  `pooled.p50` 2, `pooled.p95` 10. Agent under `PERF_WINDOW=time` on the existing script fixture
  writes `script-time.json` and no `.cpuprofile` / `.samples.json`.
- [ ] **Step 2: Run** the three tests — FAIL.
- [ ] **Step 3: Implement** both changes.
- [ ] **Step 4: Run** them — PASS.
- [ ] **Step 5: Commit** — `feat(performance): pooled latency and timer-only script windows`

### Task 5: Clean timing phase (spec §3 phase 1, §5.2)

**Files:**
- Create: `scripts/lib/timing.mjs` (Docker side), `scripts/lib/timing-summary.mjs` (pure)
- Modify: `scripts/lib/measure.mjs` (export `pg`), `scripts/lib/sandbox.mjs` (`startApp(dir,
  sandbox, opts = {flags, override})`, update its two callers), `scripts/lib/docker.mjs`
  (`compose(runDir, args, opts)` accepts `opts.override` → adds `-f <override>` after `-f
  compose.json`), `scripts/lab.mjs` (`timing <runDir> --scale N [--windows K] [--keep]`)
- Test: `scripts/test/timing.test.mjs`, `scripts/test/timing-summary.test.mjs` (fake docker as in
  `measure-helpers.mjs`)

**Interfaces:**
- Consumes: `readCgroup`, `resources`, `checkLimits` (Task 3); `pooled` (Task 4); `PG_RESET`,
  `PG_QUERY`, `parsePg`, `queryShares` (existing); `guard`, `openRun`, `checkScale`.
- Produces:
  - `timedWindow(dir, scenario, opts?: {override}) → {startupMs, routes, pooled, queries, resources}`
    — order: `startApp(--force-recreate, override)` timed with `Date.now()` → pg reset → cgroup read
    ×2 → workload → pg read → cgroup read. Script runs: `compose run` with `PERF_WINDOW=time`
    (like `scriptWindow`), returns `{startupMs: null, script: {exitCode, seconds}, resources: null}`.
  - `timing(runDir, scale, opts?: {windows=5, keep}) → {scale, timing: 'timing/<scale>.json', noise}`
  - `timing/<scale>.json` = `{scale, windows: [timedWindow…], noise, startupMs, summary: {routes,
    pooled}, limits: checkLimits(...)}`
  - `summarize(windows) → {routes: {<name>: {count, ok, failed, failRate, p50, p95, p99, rps}}, pooled, excluded: string[]}`
    — counts summed, rates and percentiles the median across windows; a route with failRate ≥ 0.5 in
    any window goes to `excluded`, not `routes`.
  - `noiseFrom(windows) → number|null` — per kept route `(max p50 − min p50) ÷ median p50` across
    windows; the median of those; `null` with < 2 windows.

- [ ] **Step 1: Failing tests:** `summarize` over three windows where route `list` has p50 10/12/11
  → `routes.list.p50` 11 and `noiseFrom` 0.1818…; a route failing in window 2 only → in `excluded`,
  not in `routes`, not in the noise (Review Focus 2). `timing(dir, 1, {windows: 2})` against the fake
  docker writes `timing/1.json` with 2 windows, each with `resources.memoryPeak` from the faked
  reader output, and the command order: `up -d --no-deps --force-recreate app` → probe → pg reset →
  `cgroup-read.cjs` → `cgroup-read.cjs` → workload → pg read → `cgroup-read.cjs`, with no
  `perf-ctl` call at all. `compose(..., {override: 'compose-ref.json'})` puts `-f compose-ref.json`
  right after `-f compose.json`.
- [ ] **Step 2: Run** both tests — FAIL.
- [ ] **Step 3: Implement** the modules and the `lab.mjs timing` subcommand (add it to `USAGE`).
- [ ] **Step 4: Run** `timing*`, `measure*`, `sandbox`, `lab` tests — PASS.
- [ ] **Step 5: Commit** — `feat(performance): add the clean timing phase`

### Task 6: Run version marker and v1 refusal (spec §7.2)

**Files:**
- Modify: `scripts/lib/lab.mjs` (`newRun` writes `labVersion: 2`; new `assertV2(run)`),
  `scripts/lib/check.mjs` (`checked` calls it), `scripts/lib/bridge-routes.mjs` (`place` returns 404
  JSON with the message for v1 runs)
- Test: `scripts/test/lab.test.mjs`, `scripts/test/check.test.mjs`

**Interfaces:**
- Produces: `assertV2(run) → void`, throws `made by performance-lab 0.1 — start a new run`.
  `newRun(lab, {from})` calls it on the `--from` run.

- [ ] **Step 1: Failing tests:** a run.json without `labVersion` → `checked()` and `newRun(…, {from})`
  throw the exact message; a new run has `labVersion: 2`.
- [ ] **Step 2–4:** run (FAIL), implement, run (PASS) — `lab`, `check`, `bridge-http` tests.
- [ ] **Step 5: Commit** — `feat(performance): refuse runs made by 0.1`

### Task 7: Refs, dimension and ceiling rules (spec §7, phase-1 refs)

**Files:**
- Modify: `scripts/lib/refs.mjs`, `scripts/lib/check.mjs`, `scripts/lib/check-rules.mjs`,
  `scripts/lib/report-order.mjs`, `scripts/lib/trial-view.mjs` (callers)
- Test: `scripts/test/check.test.mjs`

**Interfaces:**
- Consumes: `timing/<scale>.json` (Task 5).
- Produces:
  - `resolveRef(ref, ev: {findings, timing}) → {kind, ref, item, scale, name} | {error}` — new kinds
    `route:<scale>:<name>` (and `endpoint:` as its alias) → `timing[scale].summary.routes[name]`;
    `ladder:<name>` → that route across timing scales; `res:<scale>:<memory|cpu>` → the window
    median of `memoryPeak` / `cpuMsPerRequest`; `io:<scale>:<read|write>` → median per-request
    bytes. A route in `excluded` resolves to `{error: '<ref>: route failed in the sandbox'}`; a
    `null` resource resolves to `{error: '<ref>: not measured (unavailable)'}`.
  - `checked(runDir)` also returns `timing` (`{<scale>: timing json}`).
  - `DIMENSIONS = ['speed','latency','memory','leak','io','database','size']`; `dimension(p, say)`
    requires one of them on every proposal and ruled-out item; a `fn` ceiling is allowed only for
    `speed` and `latency`, any other dimension must have `ceiling: null`.

- [ ] **Step 1: Failing tests** (extend `check.test.mjs` fixtures with a `timing/1.json`):
  `route:1:list` resolves to p95 from timing, not findings; `endpoint:1:list` resolves the same;
  `res:1:memory` resolves; proposal without `dimension` → `p1: dimension must be one of speed,
  latency, memory, leak, io, database, size`; a `memory` proposal with an `fn` ceiling →
  `p1: a memory proposal has no ceiling: set ceiling null`.
- [ ] **Step 2–4:** run (FAIL), implement, run all tests — PASS.
- [ ] **Step 5: Commit** — `feat(performance): timing refs and proposal dimensions`

### Task 8: Trial rounds in one sandbox (spec §6 bullets 1–2)

**Files:**
- Create: `scripts/lib/ref-image.mjs`, `scripts/lib/rounds.mjs`, `scripts/lib/trial-engine.mjs`
- Modify: `scripts/lib/build.mjs` (`buildBase(runDir, sandbox, opts)` takes `opts.src` default
  `'src'` and `opts.prefix` default `''`, tag kind `${prefix}base`; `buildPerf(runDir, base, opts)`
  takes `opts.prefix`, tag kind `${prefix}app`)
- Test: `scripts/test/trial-engine.test.mjs`, `scripts/test/rounds.test.mjs`, `scripts/test/build.test.mjs`

**Interfaces:**
- Consumes: `schedule`, `bootstrapRatio`, `noiseOf`, `verdictOf`, `resourceVerdict`,
  `shouldExtend` (Task 2); `timedWindow` (Task 5); `stageProject`; `baseWorktree` (existing in
  `revision-base.mjs`).
- Produces:
  - `buildRefImage(child, refDir) → Promise<tag>` — stages `refDir` into `<child.dir>/src-ref`,
    builds with prefix `ref-`, writes `compose-ref.json` = `{services: {app: {image: tag}}}`.
  - `runRounds(child, {rounds, seed, from = 0}) → [{round, letter, role, w}]` — warm-up only when
    `from === 0`; the candidate role uses no override, base and control use `compose-ref.json`.
  - `goalOf(proposal) → 'speed'|'memory'|'io'` — speed, latency, database → `speed`; memory, io →
    themselves; leak, size → throws `trials for leak and size proposals come in a later version`.
  - `metricOf(goal, target) → (w) => number|null` — speed: `w.routes[target].p50` (null when the
    route is missing, failed or `ok === 0`; `target === 'script'`: `w.script.seconds` when exit 0);
    memory: `w.resources.memoryPeak`; io: `readPerRequest + writePerRequest`; cpu:
    `w.resources.cpuMsPerRequest`.
  - `decide(windows, {goal, target, seed, cpu}) → measure` = `{goal, target, runs, groups: {base,
    candidate, control}, ratio, noise, verdict, reason?, extend, speed?, cpu?}` — groups from counted
    rounds only; fewer than 3 usable values in any group → `verdict: 'inconclusive'`, `reason: 'fewer
    than 3 usable runs'`, `ratio: {point}` only (Review Focus 3); resource goals add `speed` (the
    speed verdict on the same windows); `cpu: true` (proposal has a CPU ceiling) adds `cpu` = the
    cpu-per-request reduction `{ratio, verdict, pct: [low, point, high]}` with `pct = (1 − 1/ratio) × 100`.

- [ ] **Step 1: Failing tests:** `decide` over synthetic windows (base p50 ≈ 41, candidate ≈ 38.6,
  control ≈ 41, 7 rounds) → `verdict: 'faster'`, `groups.base.length === 7`, warm-up windows
  excluded; three candidate windows with route `ok: 0` → `inconclusive` with the reason; a memory
  goal whose speed got 10 % worse → `verdict: 'inconclusive'`, `reason: 'slower by more than 5 %'`.
  `runRounds` on the fake docker: 3 + 21 windows, the A/C windows run `up` with `-f
  compose-ref.json`, the candidate ones without. `buildBase(dir, sb, {src: 'src-ref', prefix:
  'ref-'})` tags `perf-<hash>-<run>-ref-base` and builds context `src-ref`.
- [ ] **Step 2–4:** run (FAIL), implement, run — PASS (plus `build`, `quality-gates`).
- [ ] **Step 5: Commit** — `feat(performance): measure trials in interleaved rounds`

### Task 9: Revisions on the engine; drop the baseline cache

**Files:**
- Modify: `scripts/lib/revision-steps.mjs` (sandbox, measure, record), `scripts/lib/revision-base.mjs`
  (keep only `baseWorktree`), `scripts/lib/remeasure.mjs` (export `checkResponses(child, override?)`,
  drop `measureChild`), `scripts/lib/trial-numbers.mjs` (`best` via `rankRevisions`;
  `trialTarget(p, timingSummary)`), `scripts/lib/chat-turn.mjs` (its `revision-base` import),
  `scripts/lib/bridge-api.mjs` (`apiTry` refuses leak/size with 409 and the Task 8 message)
- Delete: `scripts/lib/trial-cpu.mjs`, `scripts/lib/trial-side.mjs` after moving `median`;
  tests `trial-compare.test.mjs`, `revision-baseline.test.mjs`
- Test: `scripts/test/revision.test.mjs`, `scripts/test/trial-numbers.test.mjs`

**Interfaces:**
- Consumes: Task 8 exports; `responseMask`, `compareResponses` (existing).
- Produces (revision record fields written by `record`): `measure` (Task 8 `decide`), `responses`
  (`same | different | unchecked`), `rounds` = `[{round, role, p50, memoryPeak, cpuMsPerRequest}]`
  (compact, for the chart). Sandbox step order: `openSource(child at revision worktree)` (candidate
  check included) → `buildRefImage(child, baseWorktree)` → ref check → recreate → ref check → mask
  from the two ref answers → `compareResponses(ref1, mask, candidate)`. Measure step: `runRounds(7)`,
  `decide`; if `extend`, `runRounds(14, from: 8)` and `decide` once more, never again.
  `best(revs) → rev|null`: highest-ranked non-dropped `done` revision whose responses are `same` or
  `unchecked` and whose verdict is `faster` (speed) or `lower` (resource).

- [ ] **Step 1: Failing tests:** a revision run on the fake docker writes `measure.verdict`,
  `measure.groups` lengths 7/7/7 and `rounds` with 21 counted entries; no
  `applied/baseline-*.json` is written; a revision whose candidate answers differ gets
  `responses.status === 'different'` and `best()` skips it even when faster (Review Focus 5);
  `apiTry` on a `leak` proposal → 409.
- [ ] **Step 2–4:** run (FAIL), implement, run the whole suite — PASS.
- [ ] **Step 5: Commit** — `feat(performance): decide revisions with the engine`

### Task 10: Report model — areas (spec §7.1 phase-1 subset, §8 Health check)

**Files:**
- Create: `scripts/lib/model-areas.mjs`
- Test: `scripts/test/model-areas.test.mjs`

**Interfaces:**
- Consumes: `checked()` result `{findings, timing, scenario, data}` (Task 7).
- Produces: `areas(ctx) → Area[]` in the order speed, latency, memory, leaks, io, database, size,
  history; `Area = {id, name, state, headline, means, spark: number[], figures: [{label, value,
  unit}], method: {steps: string[], probe: string}, issues: string[]}`. States:
  - speed: `attention` when a project function ≥ 10 % CPU at any scale; `unavailable` when every
    scale has `profileMissing`; else `ok`.
  - latency: `attention` when a route's p95 at the largest scale ÷ p95 at 1× ≥ 2, or any route is
    `excluded`; else `ok`. Spark: pooled p95 per scale.
  - memory / io: `regression` when `limits.memory` / `read`/`write` is `exceeded`; `unavailable`
    when every window's reading is `null`; else `ok`.
  - database: `n+1` when a query has ≥ 3 calls per request; `attention` when one is ≥ 20 % of
    request time; `not run` without `scenario.sandbox.postgres`; else `ok`.
  - leaks, size, history: `not run`, means "Not measured by this version yet."
  `means` is one fixed sentence per state (copy from the mockup's `means` strings); green areas say
  why nothing is needed.

- [ ] **Step 1: Failing tests:** fixture with list p95 120 ms at 1× and 1900 ms at 100× → latency
  `attention`, headline contains `16×`; all-null resources → memory `unavailable` (never `ok`);
  postgres absent → database `not run`; a query at 4 calls per request → `n+1`.
- [ ] **Step 2–4:** run (FAIL), implement, run — PASS.
- [ ] **Step 5: Commit** — `feat(performance): report areas from script rules`

### Task 11: Report model — issues and "Why this matters" (spec §7.1 impact)

**Files:**
- Create: `scripts/lib/model-impact.mjs`, `scripts/lib/model-issues.mjs`
- Test: `scripts/test/model-issues.test.mjs`

**Interfaces:**
- Consumes: `resolveRef` (Task 7), `ordered` (existing), `labels` from `checked()`.
- Produces:
  - `impact(p, ctx) → {who, what, math: string[], label: 'big'|'medium'|'small', rule}` —
    who by first ref kind: `route:`/`ladder:` → `anyone who opens <route>`; `fn:` → `every request
    through <function>`; `query:` → `every request that runs this query`; `res:`/`io:` → `every
    request (the whole app)`. Label: `big` when a referenced route's p95 at the largest scale ≥
    1000 ms or its p95 ratio exceeds the data ratio; `medium` when a referenced query has ≥ 3 calls
    per request or a memory/io limit is exceeded; else `small`. `math` lines are arithmetic from
    measured numbers only (e.g. `1,900 ms ÷ 120 ms = 16× slower for 100× the data`); `rule` is the
    sentence of the rule that fired.
  - `issues(ctx) → Issue[]` = `{id, rank, title, dimension, area, impact, confidence: {label,
    words}, where, try: {kind, check, effort}, ceiling: {pct}|null, expectedPct, refs: [{ref, note,
    figure}], proof: [{label, value, area}]}` sorted big → medium → small, then by `ordered()`.

- [ ] **Step 1: Failing tests:** the fixture above with a `ladder:list` proposal → label `big`,
  rule mentions `1 second`, math line exact; a CPU-only proposal with 12 % ceiling → `small`; ranks
  1…n follow labels.
- [ ] **Step 2–4:** run (FAIL), implement, run — PASS.
- [ ] **Step 5: Commit** — `feat(performance): rank issues by measured impact`

### Task 12: report.json — trials, facts, validation, writer (spec §8 "JSON output")

**Files:**
- Create: `scripts/lib/model-trials.mjs`, `scripts/lib/model-check.mjs`, `scripts/lib/report-model.mjs`,
  `scripts/lib/report-page.mjs`
- Copy: IBM Plex `ibm-plex-{sans-400,sans-500,sans-600,mono-400,mono-600}.woff2` and `OFL.txt` from
  `plugins/presales/skills/analyze-requirements/assets/fonts/` into `assets/fonts/`
- Modify: `scripts/lib/report-run.mjs` (`reportRun(runDir, {json})`), `scripts/lib/rebuild.mjs`
  (writes report.json + report.html only), `scripts/lib/summary-md.mjs` (`renderSummary(model)`),
  `scripts/lab.mjs` (`report <runDir> [--json]` prints the model)
- Test: `scripts/test/report-model.test.mjs`, `scripts/test/report.test.mjs` (rewrite)

**Interfaces:**
- Consumes: Tasks 9–11; `listTrials`, `readTrial`, chat store (existing).
- Produces:
  - `trials(ctx) → Trial[]` = `{n, issue, state, branch, recommended, decision: {kept}|{closed}|null,
    tries: [{try, label, status, step?, responses, measure, rounds, diff, diffTruncated}], chat:
    [{who, text}]}`; `diff` is the first 200 lines of `applied/<n>/v<k>.diff`.
  - `validateModel(m) → string[]` — schema id, required top-level keys (`schema, run, answer, issues,
    areas, trials`), area states from `ok, attention, n+1, growth, regression, inconclusive,
    unavailable, not run` (§8 vocabulary plus §7.1's N+1), numbers finite or `null`.
  - `buildModel(runDir) → model` = `{schema: 'performance-lab/report@2', run: {id, project, scope,
    measuredAt, scales, runtime, kind, lab}, answer: data.verdict.text, doFirst, issues, areas,
    trials, compare?}`; throws the validation problems.
  - `renderPage(model) → string` — `assets/report.html` with `{{title}}`, `{{fonts}}` (base64
    `@font-face` rules) and `{{model}}` = `JSON.stringify(model)` with every `<` written `\u003c`.
  - `reportRun(runDir, {json}) → {report, json, summary}` writes `report.json`, `report.html`,
    `summary.md` (via temp + rename, as `rebuild.mjs` does).

- [ ] **Step 1: Failing tests:** the model of the report fixture validates; a route named
  `</script><b>x` and a note with `<!--` → `renderPage` output contains no `</script><b>` and the
  embedded JSON parses back to the same strings (Review Focus 4); `lab.mjs report --json` prints a
  parsable model; `report.json` and the JSON inside `report.html` are deep-equal.
- [ ] **Step 2–4:** run (FAIL), implement, run — PASS.
- [ ] **Step 5: Commit** — `feat(performance): write report.json as the report model`

### Task 13: The report page (spec §8 layout and journey)

**Files:**
- Replace: `assets/report.html` with the approved mockup ported to read `MODEL`
- Delete: `assets/trial.html`, `scripts/lib/report-html.mjs`, `report-findings.mjs`,
  `report-proposals.mjs`, `report-method.mjs`, `report-trials.mjs`, `trial-html.mjs`,
  `trial-detail.mjs`, `trial-scale.mjs`, and their tests (`trial-page.test.mjs`); keep
  `report-order.mjs` (`ordered`, `esc`) and `report-fmt.mjs` while anything imports them
- Test: `scripts/test/report-page.test.mjs` (headless Chrome via `findChrome` from
  `plugins/presales/skills/analyze-requirements/scripts/lib/`, skipped when no Chrome, as the presales
  tests do)

**Interfaces:**
- Consumes: the model (Task 12). The page reads `const MODEL = JSON.parse(document.getElementById('model').textContent)`.
- Produces: the mockup's views driven by `MODEL`: `#summary`, `#<issue id>`, `#<area id>`, `#t<n>`;
  one sidebar (Summary · Fix first · trials as children · All measurements), breadcrumb, "How to use
  this report", fix thread with sticky steps bar, proof figures linking to areas, trial view with
  tries, rounds chart from `tries[k].rounds`, decision choices, right chat column (resizable, fold
  button, both in `localStorage`). Static mode (no `?t=` token in the URL): "Try this fix" shows the
  copy-request text and "Start the bridge to try fixes and chat"; chat column says the same.

- [ ] **Step 1: Port** `docs/mockups/performance-lab-v2/report.html` into `assets/report.html`:
  replace the hard-coded `ISSUES`, `AREAS`, `TRIALS`, `ROUTES`, `SPARK` with functions of `MODEL`;
  font URLs become `{{fonts}}`; remove the "Mockup with illustrative numbers" badge.
- [ ] **Step 2: Failing test** `report-page.test.mjs`: render the fixture model, open it in headless
  Chrome, assert zero page errors, `#summary` shows the answer sentence, `#t1` shows `Try 1`, the
  issue route `</script><b>x` appears as text.
- [ ] **Step 3: Run** — FAIL until the port reads every field it needs; fix, then PASS.
- [ ] **Step 4: Run** the full suite — PASS (deleted modules have no importers left:
  `grep -rn "report-html\|trial-html\|trial-detail\|trial-scale" scripts` prints nothing).
- [ ] **Step 5: Commit** — `feat(performance): one-app report page from report.json`

### Task 14: Bridge serves the same page with live trials

**Files:**
- Modify: `scripts/lib/bridge-routes.mjs`, `scripts/lib/bridge-api.mjs`, `scripts/lib/fragments.mjs`
  (delete if unused), `scripts/lib/log-html.mjs` / `ansi.mjs` (delete if unused)
- Test: `scripts/test/bridge-http.test.mjs`

**Interfaces:**
- Consumes: `rebuild` (Task 12), `closeTrial` (existing).
- Produces: `GET /r/<id>/trial/<n>` → 302 to `/r/<id>/?t=<token>#t<n>`; chat and log fragment routes
  removed; `POST /r/<id>/api/trial/<n>/close` (page token) → `closeTrial`; on SSE `update` the page
  fetches `raw/report.json` and re-renders in place (keeps view, scroll and chat draft).

- [ ] **Step 1: Failing tests:** the trial route redirects with the hash; `POST …/close` closes the
  trial and a second close answers 409 `the trial is closed`; the chat fragment route is 404.
- [ ] **Step 2–4:** run (FAIL), implement (page side: `EventSource` in `assets/report.html`), run — PASS.
- [ ] **Step 5: Commit** — `feat(performance): bridge serves the report app`

### Task 15: Skill docs and real-Docker check

**Files:**
- Modify: `SKILL.md` (flow: timing then profile per scale; budget ~22 min), `steps/profile.md`,
  `steps/report.md`, `steps/trials.md` (rounds, cost line "≈ 6 min (up to 17 if the result is
  close)", leak/size refusal, Drop keeps branches), `references/data-schema.md` (`dimension`,
  `route:`/`res:`/`io:` refs, ceiling rule, `limits`), `references/credits.md` (fast-anything V4
  statistics engine idea, IBM Plex OFL), `CHANGELOG.md` entry under `## Unreleased`
- Modify: `scripts/test/e2e-node.test.mjs`, `scripts/test/e2e-trial.test.mjs` (opt-in `PERF_E2E=1`)
- Test: `scripts/test/skill-docs.test.mjs`

- [ ] **Step 1: e2e additions:** e2e-node runs `timing --scale 1 --windows 2` before `profile` and
  asserts each window has `resources.memoryPeak > 0` or `memory` in `unavailable` with a reason;
  `report --json` validates. e2e-trial asserts the revision `measure` has three groups of 7 and a
  verdict.
- [ ] **Step 2: Run** `PERF_E2E=1 node --test scripts/test/e2e-node.test.mjs scripts/test/e2e-trial.test.mjs`
  — PASS on this machine (record wall time in the commit body).
- [ ] **Step 3: Update the docs** listed above; `skill-docs.test.mjs` passes (every subcommand in
  `USAGE` is documented).
- [ ] **Step 4: Run** `npm test` from the repo root — PASS.
- [ ] **Step 5: Commit** — `docs(performance): document v2 phase 1`
