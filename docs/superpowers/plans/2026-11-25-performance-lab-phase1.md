# performance-lab Phase 1 (profile + report) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new `performance` plugin whose `performance-lab` skill profiles a Node or Python project inside a no-internet Docker sandbox and writes an evidence-checked HTML report with proposals.

**Architecture:** The agent reads the project and writes two small JSON files (`sandbox.json`: how to build and run it; `workload.json`: which requests to send). One CLI, `scripts/lab.mjs`, does the mechanics with Node's standard library only: lab folder, compose file, sandbox up/down, workload, profile collection, aggregation, proposal checks, report. Load runs from a `loader` container on the sandbox's internal network, because an `internal: true` network publishes no ports to the host.

**Tech Stack:** Node ≥ 18.3 (stdlib only, `node --test`), Docker Compose v2 CLI, `node --cpu-prof`, Python `cProfile`/`pstats`, Postgres `pg_stat_statements`.

**Spec:** `docs/superpowers/specs/2026-11-25-performance-lab-design.md` (phase 1 = §5–§8, §10; trials §9 and load/stress §7.2 are later plans).

## Global Constraints

- Scripts: JavaScript, Node ≥ 18.3, **no npm dependencies**; tests under `plugins/performance/skills/performance-lab/scripts/test/*.test.mjs` (already matched by the root `npm test` glob).
- Quality gates: ≤ 200 lines per file, ≤ 20 lines per function, ≤ 3 parameters, nesting ≤ 2.
- Docker: Compose v2 only (`docker compose`); never bind mounts; files leave containers via `docker compose cp`; Docker called with `spawn('docker', args)` (no shell); generated files LF + relative paths.
- Sandbox network: `internal: true`; every container labelled `performance-lab=<runId>`.
- Lab folder: `~/.performance-lab/<project-name>-<8-char sha1 of absolute path>/`; `PERFORMANCE_LAB_HOME` overrides `~/.performance-lab` (tests use it). Never write into the project.
- Hide functions under **2%** of the run. Profile run budget ~15 min; skip 100× when seeding 10× took > 2 min.
- Proposal labels: `measured` (layers 1–3), `measured-one-source` (1–2), `guess` (layer 1 fails → Suspected). Never propose another language or framework.
- Reports in English; sentence-case labels; light/dark; no trials UI in phase 1.
- No text or code copied from fast-anything or borghei; credits in `references/credits.md`.
- Test fixtures must not live in a folder named `dist` (root `.gitignore` ignores `dist/`).

## Review Focus

1. **App never becomes healthy** (crash, wrong port): `up` must fail within its timeout with the app's last 30 log lines, and tear the sandbox down — Task 7 test `profile fails with app logs when the app never listens`.
2. **Project path with spaces or a Windows drive letter**: lab dir name stays stable and compose `context` is passed as one argument — Task 1 test `labDir is stable for paths with spaces`, Task 2 test `compose context keeps spaces`.
3. **No project function above 2%** (idle app, time in node_modules): report says so instead of an empty table — Task 9 test `report states when no project function passes 2%`.
4. **Requests that fail because outbound calls are blocked**: counted as errors per endpoint, listed under *Not measured*, not mixed into p95 — Task 3 test `errors are counted apart from latency`, Task 9 test `blocked endpoints appear under Not measured`.
5. **Orphaned sandbox from a crashed run**: next start removes containers whose run has no `run.json` `endedAt` older than 10 min — Task 2 test `sweep picks only stale performance-lab containers`.

---

### Task 1: Plugin scaffold and lab folder

**Files:**
- Create: `plugins/performance/.claude-plugin/plugin.json` (name `performance`, version `0.1.0`, author as other plugins)
- Modify: `.claude-plugin/marketplace.json` (add entry, category `development`, keywords `performance, profiling, load-testing, docker`)
- Modify: `README.md` (plugin table row; *Model-invoked* skills list entry)
- Create: `plugins/performance/skills/performance-lab/scripts/lib/lab.mjs`, `plugins/performance/skills/performance-lab/scripts/lab.mjs` (CLI dispatcher)
- Test: `plugins/performance/skills/performance-lab/scripts/test/lab.test.mjs`

**Interfaces:**
- Produces: `labDir(projectPath: string): string`; `newRun(lab: string, mode: 'profile'): {id: string, dir: string}` — id `YYYY-MM-DD-HHmmss-profile`, writes `run.json` `{id, project, mode, startedAt}`; `endRun(runDir: string): void` sets `endedAt`. CLI: `node lab.mjs init <project>` prints `{"lab":…,"run":…,"runDir":…}`. `lab.mjs` maps subcommands to modules; unknown → usage, exit 1.

- [ ] **Step 1: Write failing tests**: `labDir is under PERFORMANCE_LAB_HOME and named <basename>-<8 hex>`; `labDir is stable for paths with spaces` (same input → same dir; `/a b/app` ≠ `/a/app`); `newRun creates runs/<id>/run.json`; `two runs in the same second get distinct ids` (suffix `-2`); `init prints JSON with lab, run, runDir`; `unknown subcommand exits 1 with usage`.
- [ ] **Step 2: Run** `node --test plugins/performance/skills/performance-lab/scripts/test/lab.test.mjs` → FAIL (module not found).
- [ ] **Step 3: Implement** `lib/lab.mjs` (sha1 via `node:crypto`, `os.homedir()`) and the dispatcher.
- [ ] **Step 4: Run** the test → PASS; `npm test` → all PASS (registry tests pick up the new plugin).
- [ ] **Step 5: Commit** `feat(performance): scaffold plugin and lab folder`

### Task 2: Sandbox compose file, safe env, generic Dockerfiles, sweep

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/compose.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/sweep.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/docker.mjs`
- Create: `plugins/performance/skills/performance-lab/assets/docker/node.Dockerfile`, `node.Dockerfile.dockerignore`, `python.Dockerfile`, `python.Dockerfile.dockerignore`, `perf.Dockerfile`
- Test: `plugins/performance/skills/performance-lab/scripts/test/compose.test.mjs`, `sweep.test.mjs`

**Interfaces:**
- Consumes: `newRun` (Task 1).
- `sandbox.json` (written by the agent; schema in `references/sandbox-schema.md`, Task 10): `{runtime: 'node'|'python', context: string, dockerfile?: string, command: string[], port: number, health: string, env: object, services: [{name, image, env?, command?}]}`.
- Produces: `buildCompose(sandbox, run): object` — services `app` (image `perf-<run>-app`), each `services[]` entry, and `loader` (`node:22-alpine`, `command: ['sleep','infinity']`); all on network `lab` (`internal: true`); every service `labels: {'performance-lab': run.id}`; the app gets `NODE_ENV=production` (node runtime) on top of `sandbox.env`; Postgres services get `command: ['postgres','-c','shared_preload_libraries=pg_stat_statements']` and the extension is created after up (Task 6). Written as `compose.json` (JSON is valid YAML). `safeEnv(env): object` — values that are URLs to a host outside the sandbox's service names become `http://blocked.invalid`; keys matching `/(KEY|TOKEN|SECRET)$/` become `perf-lab-dummy`. `docker(args: string[], opts?): Promise<{code, out}>` via `spawn`. `staleContainers(psRows, runsDir, now): string[]`.
- `perf.Dockerfile`: `FROM perf-<run>-base`; `COPY stop.cjs /perf-lib/stop.cjs`; `RUN mkdir -p /perf && chmod 777 /perf`. Base image built first with `docker build -t perf-<run>-base -f <dockerfile> <context>`; with no project Dockerfile the generic one is used, its ignore file sitting next to it (BuildKit `<Dockerfile>.dockerignore`), so nothing is written into the project.

- [ ] **Step 1: Write failing tests**: `compose puts every service on an internal network`; `every service carries the run label`; `postgres gets pg_stat_statements`; `compose context keeps spaces` (context string unchanged, no quoting); `safeEnv blocks outside URLs but keeps service URLs` (`postgres://db:5432` kept, `https://api.stripe.com` → blocked); `safeEnv replaces secrets`; `sweep picks only stale performance-lab containers` (labelled + run ended > 10 min or no run.json; unlabelled ignored).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the three modules and the Dockerfile assets (`node:22-slim`, `npm ci && npm run build --if-present`; `python:3.12-slim`, `pip install -r requirements.txt` or `pip install .`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(performance): sandbox compose and sweep`

### Task 3: Workload runner (runs inside the loader container)

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/workload.mjs` (self-contained: copied into `loader`, imports nothing from the skill), `plugins/performance/skills/performance-lab/scripts/lib/stats.mjs`
- Test: `plugins/performance/skills/performance-lab/scripts/test/workload.test.mjs`

**Interfaces:**
- `workload.json`: `{target: 'http://app:<port>', seconds: number, clients: number, requests: [{name, method, path, weight, body?}]}`.
- Produces: `node workload.mjs <workload.json>` prints `{seconds, total, endpoints: {[name]: {count, errors, rps, p50, p95, p99}}}`; latencies (ms) from successful (status < 500, no network error) responses only; `percentile(sorted: number[], p: number): number` (nearest-rank) in `lib/stats.mjs` (duplicated inside `workload.mjs` on purpose: it runs alone).

- [ ] **Step 1: Write failing tests** against a local `http.createServer` fixture: `weights split requests roughly by weight` (±15% over 400 requests); `errors are counted apart from latency` (a route returning 503 and one refusing connection: `errors` > 0, its `p95` from successes only or `null` when none); `stops after the given seconds` (`seconds: 1` finishes < 2 s); `percentile nearest-rank` (`[1..100]`, p95 → 95).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (global `fetch`, `performance.now()`, N concurrent loops). **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(performance): workload runner`

### Task 4: Node CPU profile aggregation

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/cpuprofile.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/sourcemap.mjs`, `plugins/performance/skills/performance-lab/assets/stop.cjs`
- Test: `plugins/performance/skills/performance-lab/scripts/test/cpuprofile.test.mjs`, fixture `test/fixtures/node/two.cpuprofile` (hand-made, 6 nodes)

**Interfaces:**
- Produces: `aggregate(profiles: object[], opts: {root: string, scope?: string}): {wall: number, rows: [{file, line, name, self, total}]}` — times in seconds; `self` from `samples`/`timeDeltas`; `total` counts a frame once per sample even when recursive; frames kept only when `url` is a `file:` URL under `root` (container path `/app`) and not under `node_modules`, and under `scope` when given; `file` relative to `root`; `line` 1-based; several profiles (npm + child) are summed, `wall` = the longest.
- `mapFrame(row, readMap: (file) => object|null): row` in `sourcemap.mjs`: when the built file has a source map (copied out of the container with the profile: `cp app:/app/<dir>` of `*.map` next to frames' files), `file`/`line` point at the original source (Base64 VLQ `mappings` decode, nearest segment at or before the line); no map → row unchanged.
- `stop.cjs` (loaded with `NODE_OPTIONS=--cpu-prof --cpu-prof-dir=/perf --require /perf-lib/stop.cjs`): every 500 ms checks for `/perf/stop`; when present calls `process.exit(0)` (main thread only), so each node process writes its profile.

- [ ] **Step 1: Write failing tests**: `mapFrame points at the original TypeScript line` (fixture `server.js` + `server.js.map` from `tsc`); `mapFrame leaves rows without a map`; `self and total per function`; `recursion counted once in total`; `node_modules and internal frames dropped`; `scope keeps only that folder`; `two profiles are summed`.
- [ ] **Step 2–4:** Run FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(performance): aggregate node cpu profiles`

### Task 5: Python profile conversion

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/pstats_to_json.py`, `plugins/performance/skills/performance-lab/scripts/lib/pyprofile.mjs`
- Test: `plugins/performance/skills/performance-lab/scripts/test/pyprofile.test.mjs` (normalization only), fixture `test/fixtures/python/stats.json`

**Interfaces:**
- `pstats_to_json.py`: reads a `.prof` from **stdin**, prints `[{file, line, name, ncalls, tottime, cumtime}]`. Run with the app's own image so the Python version matches: `docker compose run --rm --no-deps -T --entrypoint python app -c <script text> < out.prof` (stdin, no mounts).
- Produces: `normalizePy(rows, opts: {root, scope?}): {rows: [{file, line, name, self, total, calls}]}` (same row shape as Task 4 plus `calls`; built-ins `<…>` and site-packages dropped). Wall time comes from the workload duration.
- Python apps are stopped with `docker compose kill -s SIGINT app`; `sandbox.json` `command` must start the app as `python -m cProfile -o /perf/out.prof …` in a single process (multi-worker servers: `steps/profile.md` tells the agent to run one worker).

- [ ] **Step 1: Write failing tests**: `normalizePy maps tottime/cumtime to self/total`; `drops site-packages and built-ins`; `scope filter`. Add `pstats_to_json.py runs on a real profile` with `{skip: !hasPython3}`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(performance): python profile conversion`

### Task 6: Ranking, query stats, data ladder record

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/rank.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/pgstats.mjs`
- Test: `plugins/performance/skills/performance-lab/scripts/test/rank.test.mjs`, `pgstats.test.mjs`

**Interfaces:**
- Consumes: rows from Tasks 4–5.
- Produces: `rank(rows, wall): {shown: [{…row, share, selfShare}], hidden: number}` — share = total / wall, sorted by share desc, keep ≥ 0.02, cap 20 rows. `PG_QUERY`: the SQL reading `pg_stat_statements` (`query, calls, total_exec_time, mean_exec_time, rows`, top 20 by total time, excluding itself). `parsePg(tsv: string): [{query, calls, totalMs, meanMs, rows}]` from `psql -At -F '\t'`. `perRequest(pg, requestsTotal): [{…, callsPerRequest}]` (the N+1 hint).
- Ladder: `lab.mjs profile --scale <1|10|100>` writes `runs/<id>/ladder/<scale>.json` `{scale, items, endpoints}`; the agent seeds between scales (Task 10 text).

- [ ] **Step 1: Write failing tests**: `rank hides under 2% and counts them`; `rank sorts by share`; `parsePg reads psql tab output`; `perRequest flags queries called many times per request` (calls 5,500, requests 500 → 11).
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(performance): rank functions and read query stats`

### Task 7: `lab.mjs up | profile | down | sweep`

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/sandbox.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/profile-run.mjs`
- Test: `plugins/performance/skills/performance-lab/scripts/test/profile-run.test.mjs` (fake docker), `plugins/performance/skills/performance-lab/scripts/test/e2e-docker.test.mjs` (`{skip: !hasDocker}`), fixture app `test/fixtures/node-app/` (`server.js` with one slow route, `package.json`, `Dockerfile`)

**Interfaces:**
- Consumes: Tasks 1–6. `docker()` takes `PERFORMANCE_LAB_DOCKER` (path to a fake node script) as the test seam, like presales' `LAVISH_AXI_FAKE`.
- Produces CLI:
  - `up <runDir>`: sweep stale → build base + perf image → write `compose.json` → `docker compose -p perf-<id> -f compose.json up -d --wait --wait-timeout 180` (app service has a healthcheck from `sandbox.health`) → create `pg_stat_statements` extension on Postgres services. On failure: print the app's last 30 log lines, run `down`, exit 1.
  - `profile <runDir> [--scale N]`: `docker compose cp` `workload.mjs` and `workload.json` into `loader`, `exec loader node /workload.mjs /workload.json` → `endpoints`; stop the app (node: `exec app touch /perf/stop`; python: `kill -s SIGINT`); `cp app:/perf ./raw/`; aggregate + rank; read pg stats; write `findings.json` `{wall, functions, hidden, endpoints, queries, scale}` (and `ladder/<scale>.json`).
  - `up` also records `emulated: true` in `run.json` when `docker image inspect` `Architecture` differs from the host (`os.arch()`: `x64`→`amd64`, `arm64`→`arm64`).
  - `down <runDir>`: `docker compose … down -v --rmi local`, `endRun`.
  - `sweep`: removes stale containers (Task 2).

- [ ] **Step 1: Write failing tests** (fake docker records argv): `up runs compose with project name perf-<id> and --wait`; `profile fails with app logs when the app never listens` (fake `up` exits 1 → stdout has the logs, `down` was called); `profile writes findings.json with functions, endpoints, queries`; `no docker args go through a shell` (argv arrays only). E2E (real Docker, skipped without it): `node fixture app: slowRoute is the top function`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** First confirm spike 3 in the e2e test: the profile file appears after `touch /perf/stop`, and `docker compose cp` works on the exited container.
- [ ] **Step 4: Run** unit tests → PASS; e2e → PASS on a machine with Docker (record the run time in the commit body).
- [ ] **Step 5: Commit** `feat(performance): sandbox up, profile and down`

### Task 8: `data.json` and the proposal checks

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/check.mjs`, `plugins/performance/skills/performance-lab/references/data-schema.md`
- Test: `plugins/performance/skills/performance-lab/scripts/test/check.test.mjs`

**Interfaces:**
- `data.json` (agent writes from `findings.json` + reading code): `{project, scope, command, method: {items, scales, clients, seconds, mix, stubs, emulated}, verdict: {text, doFirst}, proposals: [{id, title, where: string[], evidence: [{text, source: 'profile'|'query-log'|'data-ladder'|'endpoints'}], ceilingPct, expectedPct: [lo, hi], effort: {lines, risk: 'low'|'medium'|'high', note}, check}], ruledOut: [{title, why, evidence}], suspected: [{title, why, how}], notMeasured: string[]}`.
- Produces: `checkData(data, findings): {problems: string[], labels: {[id]: 'measured'|'measured-one-source'|'guess'}}`. Rules: layer 1 — no evidence → problem "move to suspected"; layer 2 — `ceilingPct` must equal the share (±1) of a function or query named in evidence, and `expectedPct[1] ≤ ceilingPct`; layer 3 — distinct `source` count decides the label; a proposal whose title or text matches `/\b(rewrite|port) (it )?(in|to) (rust|go|c\+\+|java)\b/i` → problem. CLI `lab.mjs check <runDir>` prints problems, exit 1, or `data clean`.

- [ ] **Step 1: Write failing tests**: `no evidence is a problem`; `expected above ceiling is a problem`; `ceiling must match a measured share`; `one source labels measured-one-source`; `two sources label measured`; `another-language proposal is a problem`; `clean data prints data clean`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(performance): proposal checks`

### Task 9: Report and summary

**Files:**
- Create: `plugins/performance/skills/performance-lab/assets/report.html` (template from `docs/mockups/performance-lab/report-main.html` without the Trials section, Try buttons and mock badge), `plugins/performance/skills/performance-lab/scripts/lib/report-html.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/summary-md.mjs`
- Test: `plugins/performance/skills/performance-lab/scripts/test/report.test.mjs`

**Interfaces:**
- Consumes: `findings.json`, `ladder/*.json`, `data.json`, `checkData` labels.
- Produces: `renderReport({data, findings, ladder, labels, labDir}): string` (self-contained HTML, all text HTML-escaped); `renderSummary(...)`: markdown with verdict + proposals. CLI `lab.mjs report <runDir>` refuses unless `check` is clean, writes `report.html` + `summary.md`, prints the path. Sections in spec §8 order; proposals ordered by `expectedPct[1] / effort.lines` desc, two-source before one-source at equal rank; header shows the lab folder path; emulated runs show "emulated: numbers are much slower than native".

- [ ] **Step 1: Write failing tests**: `sections appear in spec order`; `report states when no project function passes 2%`; `blocked endpoints appear under Not measured` (endpoint with errors = count); `proposal shows ceiling and expected range`; `text is escaped` (`<script>` in a title renders inert); `report refuses unclean data`; `summary lists do-first and proposals`.
- [ ] **Step 2–4:** FAIL → implement → PASS. Open the fixture report in Chrome headless and look at it (light + dark).
- [ ] **Step 5: Commit** `feat(performance): html report and summary`

### Task 10: SKILL.md, steps and references

**Files:**
- Create: `plugins/performance/skills/performance-lab/SKILL.md`, `plugins/performance/skills/performance-lab/steps/sandbox.md`, `plugins/performance/skills/performance-lab/steps/profile.md`, `plugins/performance/skills/performance-lab/steps/report.md`, `plugins/performance/skills/performance-lab/references/credits.md`, `plugins/performance/skills/performance-lab/references/common-causes.md`, `plugins/performance/skills/performance-lab/references/sandbox-schema.md`
- Test: `plugins/performance/skills/performance-lab/scripts/test/skill-docs.test.mjs`

**Interfaces:**
- `SKILL.md` frontmatter `name: performance-lab`; description covers the phrases users use: slow app, find what is slow, profile, p95, "why is this endpoint slow", bottleneck. Body (< 120 lines): rules (never touch the project or a DB the skill did not create; never merge; propose only; never another language; ask one question at a time only for what the project does not answer), flow (spec §5 steps 1–6, 8; load/stress and trials say "not in this version"), and which step file to read when.
- `steps/sandbox.md`: how to fill `sandbox.json` (find Dockerfile, run command, port, health URL, services from compose/env/ORM config), seeding order (project seed script → app API → generated), stop-and-ask cases.
- `steps/profile.md`: `init` → `up` → seed 1× → `profile --scale 1` → seed → 10× → 100× (time-budget rule) → `down`; single-worker rule for Python servers; workload mix guessed from routes (read/write) and stated.
- `steps/report.md`: writing `data.json` from `findings.json` (verdict, proposals with ceilings, ruled out, suspected, not measured) → `check` until clean → `report` → open it.
- `common-causes.md` (own words): N+1, unbounded queries, missing index, per-request work that belongs at startup, sync I/O in handlers, serial awaits, loading whole collections to count. Each with the evidence that confirms it.

- [ ] **Step 1: Write failing tests**: `SKILL.md has name and description`; `every file SKILL.md names exists`; `every lab.mjs subcommand in the steps exists in the dispatcher`; `credits names both sources and their licences`.
- [ ] **Step 2–4:** FAIL → write the docs → PASS; `npm test` all PASS.
- [ ] **Step 5: Commit** `docs(performance): skill flow, steps and references`

---

**Left to the implementer:** module-internal helpers; CSS details of the template beyond the mockup; exact wording of usage messages.
**Not in this plan:** load/stress (phase 2), trials and bridge (phase 3), evals (added once phase 1 runs end to end), version bump and release.
