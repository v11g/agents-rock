# performance-lab measurements v2 — design

Date: 2026-12-29 · Status: draft for approval · Plugin: `performance` (0.1.0 → 0.2.0)
Builds on: `docs/superpowers/specs/2026-11-25-performance-lab-design.md` (v1 design, still valid where not
replaced here). Report and trial mockups: `docs/mockups/performance-lab-v2/`.

## 1. Intent

v1 answers one question well: *which functions burn CPU, and what to change*. fast-anything V4
(MIT OR Apache-2.0, EL4CTEO, commit `3663054`, 2026-12-24) measures much more — memory, leaks, I/O,
build size, history — and, above all, decides "faster" with a statistics engine that has a noise
control. This design brings **every V4 measurement area that fits a Linux Docker sandbox** into
performance-lab for the two runtimes it supports today (Node, Python), before any new language is
added. New languages later only have to fill the same shapes.

The rule from v1 stays: **scripts produce every number; the agent writes words; `check` rejects
words without a measured number behind them.** Each new area follows it.

Ideas are re-implemented in our own JavaScript; where a V4 file is the source of an idea it is named
in `references/credits.md` (V4 is MIT OR Apache-2.0, so copying with the notice is allowed, but our
code is JS and theirs mostly Rust/TS).

## 2. Goals, non-goals, anti-goals

Goals
- Measure seven dimensions on every run: **speed (CPU), latency, memory, leaks, I/O, database,
  delivery size**, plus **history** (git guard) on request.
- Decide every before/after comparison (trials, guard) with one statistics engine: three interleaved
  groups (base, candidate, control), bootstrap 95 % interval, noise floor, minimum gain.
- Measure latency and resources **without the profiler attached** (v1 measured p95 while sampling).
- New evidence kinds and ceilings so proposals can be about memory, I/O or leaks, not only CPU.
- Redesign the report as a dimension scorecard; redesign the trial page around the three-group chart.

Non-goals
- GPU, VRAM and Windows job counters (no GPU or job objects in a Linux container).
- Automatic code edits by fixed AST rules, and autonomous "search and apply a winner": performance-lab
  proposes; a human starts trials; agents edit; nothing is applied.
- Function-level call replay (needs a capture per language; for HTTP apps V4 itself falls back to
  whole-response checks, which trials already do).
- New languages (separate design, after this one).

Anti-goals
- A dimension shown as "ok" when it was not measured. Missing counters are **unavailable**, never 0.
- A "faster" verdict whose interval overlaps the noise.
- Leak "growth" claimed from one run, or from a cache that fills and flattens.
- Any new phase that weakens v1 isolation (no host reach, no build network, never write into the project).

## 3. What a run does (phases)

```
up (v1) → seed (v1)
  1. clean timing      K load windows, no profiler           → latency per route, resources, noise
  2. CPU profile       1 window per scale, sampler on        → functions (v1), pattern detectors
  3. leak check        2 fresh app processes × 11 checkpoints → leak verdict, allocation sites
  4. size              reads build output in the staged copy → delivery size (only if a web build exists)
  5. guard (optional)  base vs head through the stats engine → history verdict
report → trials (on demand)
```

Phases never overlap: the profiler, forced GC and `tracemalloc` distort time, so timing numbers come
only from phase 1. Data ladder (1×/10×/100×) applies to phases 1–2 as in v1; phase 3 runs at 1×.

Time budget for the main run grows from ~15 to ~22 minutes: phase 1 adds K=5 windows of
`workload.seconds` (default 15 s) per scale; phase 3 adds 2 × 11 batches (~2 min). Over budget → the
100× scale is skipped first (v1 rule), then phase 3 runs with 6 checkpoints and says so.

## 4. The statistics engine (shared)

Pure functions in `scripts/lib/stats/`, no OS access, seeded for reproducible output.

- **Groups and order.** `base` (A), `candidate` (B), `control` (C = base again). Rounds cycle the six
  orders `ABC CBA BCA ACB CAB BAC`; a seed picks which build plays which letter, so a cold start is not
  always paid by base. One warm-up round before timing, not counted.
- **Runs.** 7 per group by default, minimum 3 (below 3: show the plain ratio, no verdict). One
  extension to 21 per group, only when the median ratio is past the bar but the interval's low end is
  not, the goal is speed, and the reading does not lean slower. Never for resource goals or guard.
- **Metric per run.** Trials and guard use the workload's **median latency of the target route** per
  window (latency target), or the resource reading (resource goal). Whole-window wall time is used for
  `kind: script`.
- **Interval.** Percentile bootstrap, 2,000 resamples per group of the median, ratio = base ÷ candidate
  (> 1 faster); ends at 2.5 % / 97.5 %, clamped to contain the point estimate.
- **Noise.** From `bootstrap(base, control)`: the larger distance of its ends from 1; floor 0.5 %.
- **Verdict.** `faster` if `low > max(1 + noise, 1 / (1 − minGain))` (minGain 3 % → 1.031);
  `slower` if `high < 1 / (1 + noise)`; else `inconclusive`. Resource goals: same rule on the
  reduction, and speed may not get worse than 5 %.
- **Multi-goal ranking** (trial revisions): a revision is dropped when another matches or beats it on
  every goal and strictly on one; the rest are ranked by the geometric mean of their conservative
  ratios (a gain inside noise counts as 1). Goals: speed, memory, cpu, io.

Cost, stated in the trial page: 3 groups × 7 = 21 windows (~6 min at 15 s); with extension 63
(~17 min). v1 trials used 6.

## 5. The dimensions

Each: what is measured · how, inside the sandbox · output · limits. All readings carry
`unavailable` when a counter is missing.

### 5.1 Speed (CPU) — v1, kept
Per-function CPU share from the Node inspector / Python all-thread sampler, phase 2. Unchanged,
except that endpoint numbers no longer come from this window.

### 5.2 Latency — extended
Phase 1 windows, profiler off: per route `count, ok, failed, p50, p95, p99, rps`, plus app
**startup time** (container start → readiness probe passes). Pooled numbers across routes. The
spread of route medians across the K windows is the run's **noise estimate**, reused by trials.
Response checks get stricter in trials only (see §6): status, content type and body hash per request;
`Date`/`Keep-Alive` ignored.

### 5.3 Memory and CPU time (resources)
Read from the **app container's cgroup v2** during phase 1, so every worker is covered (gunicorn,
Node cluster): `memory.peak` (reset before each window by writing to it; kernel ≥ 6.12, else a fresh
container per window), `memory.current` sampled every 250 ms, `cpu.stat usage_usec`, `io.stat
rbytes/wbytes` (I/O is §5.5). Read with `docker exec app cat /sys/fs/cgroup/…` (no host access).
Output per window and the median across windows; optional **limits** in `scenario.limits`
(`maxMemory`, `maxCpu`, `maxRead`, `maxWrite`) checked against every window: `pass | exceeded |
inconclusive | unavailable`. CPU readings under 50 ms per window are not compared.

### 5.4 Leaks
Phase 3, its own app process (never the timing or profiling one):
- **Node:** `perf-agent.cjs` gains a leak mode: on each checkpoint it yields to the event loop, runs
  GC twice (`--expose-gc` only in this phase), reads `heapUsed + external`, and keeps an inspector
  `HeapProfiler.startSampling` (interval 16 KiB) to name allocation sites.
- **Python:** `perf_run.py` gains a leak mode with `tracemalloc.start(1)`; sites from
  `take_snapshot().statistics('lineno')`.
- **Resident fallback** (any runtime, multi-worker servers): cgroup `memory.current` per checkpoint.
- **Batches:** the loader sends one warm-up batch, one baseline batch, then 10 batches of the
  workload's requests × `iterations`; a checkpoint is taken after each batch through the existing
  `/perf` control files (`checkpoint` → `<key>.cp<n>`).
- **Two fresh processes**, verdicts combined: agree → that verdict; disagree → inconclusive.
- **Decision** (per process, after V4): Theil–Sen slope over the 11 readings, `trend = slope × 10`,
  noise = median absolute deviation from the fit, floor 128 KiB (runtime) / 1 MiB (resident).
  `growth` needs all of: trend ≥ floor; final rise ≥ max(floor, trend/2); trend ≥ 8 × noise; ≥ 8 of 10
  deltas ≥ slope/4; the last 3 deltas ≥ slope/4; early- and late-half slopes within [slope/2, 2×slope];
  late ≥ ⅔ × early (a filling cache fails this). Otherwise `stable` (with its reason) or `inconclusive`.
- **Sites:** only with `growth`, project files only (classifier from v1), only sites seen in both
  processes, top 8.
- **Stable is stated with its detection limit:** "needs ≥ 128 KiB over 10 batches (≈ X per request)".
- Responses must be byte-identical across batches (seeded DB); a difference stops the phase.
- Growth is "a reason to investigate", never "a leak proven" — the report says so.

### 5.5 I/O
cgroup `io.stat` rbytes/wbytes per phase-1 window (page-cache reads count 0 — stated). Per-request
read/write = window bytes ÷ ok requests. Evidence for proposals about logging, temp files, uploads.

### 5.6 Database — extended
v1 `pg_stat_statements` (phase 1 now, profiler off), plus **pattern detectors** shared with speed
(after V4 "architecture insights"), computed from sampled caller→callee pairs and query stats:
`shared-helper` (≥ 2 % self, ≥ 2 callers each ≥ 5 %), `hot-chain` (each edge ≥ 2 %), and
`loop-query` (a query with ≥ 3 calls per request while a project function on the hot chain is ≥ 5 % —
the N+1 shape, from pg stats plus sampling). Builder-check call: the samplers record neither call
counts nor arguments, so V4's `repeated-inputs` and its timed-I/O `loop-io` are **not ported**; the
three detectors above need only sampled caller→callee shares and query stats. Detectors produce
evidence, not proposals.

### 5.7 Delivery size
Phase 4, only when the staged copy has a web build output (`dist/`, `build/`, `.next/static`,
`public/build` after the sandbox build is copied out): logical bytes, file count, 12 largest files,
duplicate groups (SHA-256), and the compressed size a server would send (gzip 9 / Brotli 6, computed,
never written into the project). Optional cost line (`bytes ÷ 1e9 × downloads × price`) when the
user gives downloads and price. No project code runs. Not a web project → the dimension says
"not a web build".

### 5.8 History (guard) — on request
`lab.mjs guard <runDir> --base <rev> --head <rev>`: both revisions staged from git blobs (v1 staging,
credential audit), both built, compared with the engine (§4), fixed 7 runs, no extension;
`--max-slowdown` 5 %, `--max-growth` 5 % for one resource goal. Verdict `pass | regression |
inconclusive | mismatch` (responses differ). `--investigate --since <rev> --steps 12`: first-parent
bisection, one sandbox build per midpoint, assumes one transition, reports the first bad commit and up
to 25 changed paths. Budget shown before it starts.

## 6. Trials — changes

- Re-measure uses the engine: candidate vs base vs control, 7 runs, one extension to 21.
  **How the groups run** (builder-check call): one sandbox per revision, holding both images
  (`…-base` and `…-candidate`) on the same services and seeded database; each window recreates the
  `app` container from the image its letter names, then waits for readiness. Never two apps at once
  (they would share the CPU). The v1 per-scale baseline cache is dropped: base and control are
  measured inside every revision's rounds, so noise is measured on the same machine at the same time.
- **What each dimension re-measures** (builder-check call): the goal comes from the proposal's
  `dimension`. speed, latency, database → timing goal (target route median; database also shows
  calls per request before/after); memory, io → resource goal from the same windows; leak → phase 3
  re-run on base and candidate, compared by verdict and bytes per request (no bootstrap: two
  processes each); size → phase 4 on the candidate build, plain byte difference (deterministic, no
  stats). History has no trials.
- **Project checks** come back: when the project has a test command the agent found (or
  `scenario.checks.test`), it runs in a **test container** built from the same staged copy with dev
  dependencies (same offline rules: dependencies fetched with scripts off, build steps without
  network), joined to the sandbox's services and seeded database, before the timing rounds; base's
  count is taken once per trial (builder-check call). Tests that need anything the sandbox lacks fail
  → the summary shows it and the check is `inconclusive`, never a pass. It the summary is parsed (Node test runner, TAP,
  pytest, Jest) and a revision may not report **fewer passing tests** than base. No parsable summary
  → `inconclusive`, shown. The v1 same-responses check stays.
- Revisions are ranked by the multi-goal rule (§4); the trial page shows the trade-off ("faster, uses
  12 % more memory").
- Cost line before a revision starts: "≈ 6 min (up to 17 if the result is close)".

## 7. Evidence, refs and checks

New `ref` kinds (resolved by `check` against the new findings files):

```
res:<scale>:<memory|cpu>            phase-1 resource median          no ceiling
io:<scale>:<read|write>             phase-1 I/O per request          no ceiling
leak:<site file>:<line>             allocation site from a growth    ceiling: leak (bytes per request)
pattern:<kind>:<file>:<line>        detector hit                     no ceiling
size:<file>                         delivery size of one file        ceiling: size
route:<scale>:<name>                replaces endpoint:, same meaning no ceiling
guard:<metric>                      guard comparison                 no ceiling
```

Ceilings (builder-check call: only where a phase attributes a number to the proposal's place):
`cpu` (v1, Node only; also the ceiling for **latency** proposals — the function's share of process
CPU, the same measure v1 used; no per-route time share is produced), **leak** (at most the measured
bytes per request at that site), **size** (at most that file's bytes). Memory, I/O and database
proposals have `ceiling: null` (whole-container numbers cannot be attributed to one structure); the
report shows "no ceiling: container-level evidence". Layer rules from v1 apply unchanged; `check` refuses a ceiling of a
different dimension than the proposal's `dimension` field (new, required: `speed | latency | memory |
leak | io | database | size`).

### 7.1 Tile states are script rules, not agent words

The scorecard is deterministic (builder-check call). `report.mjs` derives each tile from the findings:

```
Speed      attention: a project function ≥ 10 % CPU at any scale · ok: none · unavailable: Python profile missing
Latency    attention: a route's p95 grows ≥ 2× from 1× to the largest scale measured, or any route excluded
           for failures · ok otherwise
Memory     regression: a limit exceeded · ok: within limits / no limits · unavailable: cgroup unreadable
Leaks      growth | stable | inconclusive (phase 3 verdict) · not run
I/O        regression: a limit exceeded · ok · unavailable
Database   N+1: a query ≥ 3 calls per request · attention: a query ≥ 20 % of request time · ok · not run (no Postgres)
Size       attention: over a size limit, or duplicate files ≥ 10 % of bytes · ok · not run (not a web build)
History    the guard verdict · not run
```

The agent writes only the verdict text and proposals (as v1); `check` still guards those.

**Impact of a proposal** ("Why this matters") is a script rule too, so the reader sees why a finding
hurts and why it got its label. `report.mjs` fills four parts from the proposal's refs:

```
Who feels it   from the ref kind: route: → "anyone who opens <route>"; leak: → "every user, once the
               app has run long enough"; cpu:/pattern: → "every request through <function>"
What happens   one fixed sentence per kind (wait grows with data · restart when memory runs out ·
               fewer requests at once) plus the measured number
The math       arithmetic from measured values only, one line per step, e.g.
               limit − peak = headroom; growth per round ÷ requests per round = growth per request;
               headroom ÷ growth per request = requests until a restart. No traffic guesses.
Label          big:    a route's p95 ≥ 1 s at the largest scale, or it grows faster than the data
               medium: leak verdict growth, an N+1 query, or a limit the math shows is reachable
               small:  otherwise (e.g. CPU ceiling < 20 % and no slow route tied to it)
```

The rule that set the label is printed under the math. Each Health check area also gets one "What this
means for your users" sentence from the same rules; green areas say why nothing is needed.

### 7.2 v1 runs

Runs made by 0.1.x are not migrated (builder-check call): their `report.html` stays as written;
`report`, `--from` and the bridge refuse a 0.1.x run with "made by performance-lab 0.1 — start a new
run". `endpoint:` refs are accepted as an alias of `route:` in new runs' `data.json` only.

## 8. Report redesign

**Reader:** a mid-level engineer. The report answers, in this order and in plain words: what is wrong,
how bad, what to fix first, how sure we are. Technical numbers are one click away, never in front.
**Layout: one sidebar, one item at a time; no long page.** A single fixed list on the left is the only
navigation: Summary · Fix first (3, with impact) · Health check (8 short rows, each with a word-sized
chart and a state word) · All trials. One item at a time shows on the right; only that pane scrolls.
Issues link to their area and areas list their issues; ↑/↓ moves through the list; the URL hash keeps
the place; on a narrow screen the list opens items full-screen with "Back to list". The sections below describe the
parts; the mockup shows the order inside them: answer sentence → "Fix first"
(3 numbered items) → Health check (8 plain-language status lines) → What to fix (one card per
proposal: a "Why this matters" block first (who feels it · what happens · the math · the rule behind
the label, §7.1), then what we saw · where · what to try · how sure, with "Numbers behind this"
folded) → All measurements (tabs, each with its "How we measured this" diagram). Jargon (p95, N+1,
ceiling) is shown in plain words with a click-to-explain definition. The scorecard and tile states of
§7.1 become the Health check lines (same rules, plain wording: "Slows down a lot as data grows").

**Visual language.** Charts carry the report; decoration does not. One grammar everywhere: a solid
line is measured, a dashed line is worked out from measured numbers by the arithmetic printed under it,
a red line is a limit users feel (1-second wait, memory limit). The summary opens on a time-vs-data-size
chart with routes labelled at their line ends ("Large projects wait here"). Each issue's "Why this
matters" pairs an impact chart (latency vs the 1 s line; memory carried to the limit; CPU now vs after
the fix) with who feels it and the math. The left list and the Health check use word-sized sparklines
of each area's evidence instead of colour dots, with a state word for colour-blind readers. Type is
IBM Plex Sans and Plex Mono (OFL), embedded as base64 so the report stays offline (~100 KB). Charts
are generated SVG from `report.json`; the line draw-in on load respects reduced motion.

**The journey: summary → fix → proof → trial, one thread.** Each fix is read top to bottom as four
numbered steps — 1 What is wrong · 2 Why it matters · 3 How we know · 4 Try it — with a sticky step bar
(current step follows the scroll; "Try this fix", or the trial's state, on the right).
- *Summary → fix:* the fix row's mini chart is the same chart that opens the fix (a view transition
  grows it into place, skipped under reduced motion); the hero chart's red route links to fix 1; the
  summary ends with "Start with the biggest one".
- *Fix → measurement:* "How we know" shows the measured figures behind the fix (e.g. 1.9 s · 11× ·
  61 %); each opens its measurement page, which starts with "Back to fix N" and ends with "Used as proof
  in". Measurements are evidence for fixes, not a parallel place.
- *Fix → trial:* step 4 explains what a trial is and holds "Try this fix"; once a trial exists it shows
  its state and the best try's result against step 2's expectation, with "Open trial N".
- *The trial is a view of the same app, not a separate page:* it sits under its fix in the sidebar
  (Fix 3 › Trial 1) and reads as four steps — 1 What the agent changed (tries as tabs, each with its
  code change, test result and saving; one marked recommended) · 2 Did your tests pass (before → after,
  failing test named) · 3 Is it faster (rounds of your code / the change / your code again, the wobble
  explained in words, result against the expectation, route and memory effects) · 4 Your decision
  (keep: the branch and `git merge` to run yourself · ask for another try: the chat · drop: deletes the
  branch). A running trial fills in step by step. The bridge serves this same page with live trials;
  the static `report.html` shows trial results and says "start the bridge" for chat and new tries.
- *Chat on the right, tied to the trial you are looking at:* on a trial, and on a fix that has a
  trial, a right column holds the chat with that trial's agent, so you can ask about the diff or chart in
  front of you. It opens by itself while a trial runs and is one click away ("Chat with the agent") once
  it is done; "Ask for another try" focuses it. The left list stays as it is; the
  middle column narrows. The chat's left edge drags to resize it (arrow keys too, 288 px to 60 % of the
  window); the left list has its own fold button («/») that keeps only the numbers. Both are remembered
  between visits. Elsewhere (summary, measurements) there is no chat column. On a phone the
  chat opens full-screen.
- *Orientation on first use:* the bar shows a breadcrumb on every view (apps/api report › Fix 3 ›
  Trial 1), and the summary opens with "How to use this report" in four steps — we measured your app ·
  read a fix · try it · decide — ticked as the reader goes.
- *Fix → next fix:* every fix ends with "Next: fix N+1"; the last returns to the summary. The sidebar
  shows each fix's trial state (not tried · running · tried: as expected).

**JSON output.** Every report is written twice from one model: `report.json` (schema
`performance-lab/report@2`) and `report.html`. `report.mjs` builds the model from the run files, writes
the JSON, and renders the HTML from that JSON only, so the two never disagree. The JSON holds plain text
and numbers, no HTML: run facts, the answer sentence, issues (rank, area, impact with who/what/math/
rule, confidence, where, try, ceiling, refs), areas (state, headline, what it means, method flow and
probe, table, issue ids) and trials (verdict, interval, noise, test counts). Sample:
`docs/mockups/performance-lab-v2/report.json`. `lab.mjs report --json` prints it to stdout for CI or
other tools; `check` validates it against the schema.


Mockup: `docs/mockups/performance-lab-v2/report.html` (interactive, illustrative numbers).

**The story:** v1 was one long page of findings; v2 is a **scorecard of dimensions** with one shared
state vocabulary, and each dimension opens its own evidence and its own proposals.

- **Header:** project, run, scope, machine note; the lab folder path.
- **Scorecard:** one tile per dimension — Speed, Latency, Memory, Leaks, I/O, Database, Size,
  History — each with a state word from one vocabulary: `ok`, `attention`, `growth`, `regression`,
  `inconclusive`, `unavailable`, `not run`, and its headline number. Click → that dimension's panel.
- **Verdict:** 2–3 sentences and "do first", written by the agent, pointing at dimensions.
- **"How this is measured" diagram** at the top of every dimension panel (open by default, can be
  folded): a left-to-right flow of where the reading is taken (loader timer, sampler inside the app,
  cgroup around the container, pg_stat_statements reset/read, leak batches with GC, build files,
  guard rounds), the probe box highlighted, plus three numbered facts. Generated by `report.mjs` from
  `scenario.json` (real route names, services such as Postgres, worker count, window length, scales),
  so it is deterministic and matches what actually ran.
- **Dimension panel:** evidence first (the right chart for the dimension: per-route latency table and
  window dots with the noise band; resource per-window bars with limit line; leak 11-checkpoint trend
  for both processes with the fitted slope; CPU function bars; query table with calls per request;
  size top files), then **the proposals of that dimension**, each with its ceiling bar, then ruled-out
  items of that dimension.
- **Method** and **Not measured** move to a side drawer ("How this was measured"), so the first screen
  is the answer.
- **Trials** list stays, now with verdict word, interval and noise per best revision.
- Charts are plain DOM/SVG, no library, no network (as v1).

Trial view: inside `report.html` (`#t1`); `trial.html` only redirects there. The old revision scale
becomes the tries tabs; the three-group runs chart, the 95 % interval and noise, the memory trade-off and
tests before → after are steps 1–3 of the trial thread.

## 9. Files and data

```
runs/<id>/
  timing/<scale>.json     phase 1: {windows:[{routes, pooled, resources, io}], noise, startupMs}
  findings/<scale>.json   phase 2 (v1 shape, routes removed) + patterns[]
  leaks.json              phase 3: {verdict, processes:[{checkpoints, slope, trend, noise, verdict, reason}], sites[]}
  size.json               phase 4 or {skipped: reason}
  guard/<n>.json          on request
  data.json               agent: + dimension per proposal and ruled-out item
  report.json             report.mjs: the report model (schema performance-lab/report@2); report.html renders from it
```

New/changed scripts (names indicative; the plan fixes them): `stats/{bootstrap,schedule,verdict,
theilsen}.mjs`, `timing.mjs`, `cgroup.mjs`, `leaks.mjs`, `size.mjs`, `guard.mjs`, `patterns.mjs`,
`perf-agent.cjs` and `perf_run.py` leak modes, `report-*.mjs` rewritten for the scorecard, `check-rules`
for new refs and ceilings. New `lab.mjs` subcommands: `timing`, `leaks`, `size`, `guard`.

## 10. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Port languages first, measurements later | every new measurement then has to be built 12 times | Rejected (user agreed: measurements first) |
| Take only stats + memory + I/O | smallest; leaves history, checks, size, patterns out | Rejected by the user: take all areas that fit |
| **All areas that fit a Linux container; one engine; scorecard report** | biggest change since v1; longer main run; trials cost 21–63 windows | **Chosen** |
| Use host `perf`/eBPF for resources | needs privileged containers; breaks isolation; not on Docker Desktop | Rejected; cgroup v2 instead |

## 11. Phases of delivery

1. **Engine + clean timing + resources + I/O** (stats library, phase 1, cgroup readers, trials on the
   engine, report scorecard skeleton with Speed/Latency/Memory/I/O/Database).
2. **Leaks** (agent/probe leak modes, Theil–Sen decision, leak panel, leak refs/ceiling).
3. **Checks + guard/investigate** (test-count parsing in trials, history dimension).
4. **Patterns + size** (detectors, size phase, remaining panels) and final report polish.

Each phase ships on its own (minor version bump per phase).

## 12. Spikes and open questions (first tasks of the plans)

1. cgroup v2 inside the app container: are `memory.peak`, `cpu.stat`, `io.stat` readable without
   privileges on Docker Engine 29 (Linux) and Docker Desktop (macOS)? Is `memory.peak` writable
   (reset) on kernel 6.17? Fallback: fresh container per window.
2. `io.stat` with overlayfs: does it see the container's writes? If not, I/O is `unavailable`.
3. Node leak mode: `--expose-gc` plus inspector sampling inside the existing preload, without
   changing phase 2 behaviour.
4. Python `tracemalloc` overhead on a real Flask/FastAPI app at 1×: does phase 3 stay under ~2 min?
5. Guard cost: two Docker builds per comparison and one per bisection midpoint — confirm the budget
   message is honest on a real repo.

## 13. Left to the planner

Exact module split, JSON field names beyond §9, CSS of the new report beyond the mockup, detector
thresholds' tuning after the first real runs (start with V4's numbers above).
