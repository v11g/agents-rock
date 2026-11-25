# performance-lab Phase 1 (profile + report) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new `performance` plugin whose `performance-lab` skill profiles a Node or Python project inside a no-internet Docker sandbox and writes an evidence-checked HTML report with proposals.

**Architecture:** The agent reads the project and writes `sandbox.json` (how to build, start and seed it) and `workload.json` (which requests to send). One CLI, `scripts/lab.mjs`, does the mechanics with Node's standard library only. Load and readiness probes run from a `loader` container on the sandbox's internal network (an `internal: true` network publishes no ports to the host). Every measurement (CPU profile, query stats, endpoint latency) shares one **measurement window** that starts after seeding and ends when the workload ends.

**Tech Stack:** Node ≥ 18.3 (stdlib only, `node --test`), Docker Compose v2 CLI + BuildKit, `node:inspector` / `--cpu-prof`, Python `cProfile`/`pstats`, Postgres `pg_stat_statements`.

**Spec:** `docs/superpowers/specs/2026-11-25-performance-lab-design.md` (phase 1 = §5–§8, §10; load/stress §7.2 and trials §9 are later plans).

## Global Constraints

- Scripts: JavaScript, Node ≥ 18.3, **no npm dependencies**; tests in `plugins/performance/skills/performance-lab/scripts/test/*.test.mjs` (matched by the root `npm test` glob).
- Quality gates: ≤ 200 lines and ≤ 10 functions per file, ≤ 20 lines per function, ≤ 3 parameters, nesting ≤ 2 — enforced by `test/quality-gates.test.mjs` (Task 1).
- **VALIDATE before every commit:** `node --test --experimental-test-coverage --test-coverage-lines=80 plugins/performance/skills/performance-lab/scripts/test/` (Node ≥ 22.8 on the dev machine; fails under 80%), `npm test` green, `quality-gates.test.mjs` green. **Waived by the human (2026-11-25):** no linter or type checker — the repo has none and none is added; coverage + `quality-gates.test.mjs` stand in.
- **RED means a behaviour failure:** each task first adds its module with exported functions that `throw new Error('not implemented')`, so Step 2 fails on assertions, not on a missing import.
- Docker: Compose v2 only; never bind mounts; files leave containers via `docker cp`/`docker compose cp`; Docker called with `spawn('docker', args)` (no shell, so no globs: file operations inside containers go through `/perf-lib/perf-ctl.cjs` or `perf_ctl.py`); generated files LF + relative paths.
- Compose isolation: every compose call runs with `cwd = runDir`, explicit `-f compose.json -p <name> --env-file empty.env`, and a child env reduced to `PATH, HOME, USERPROFILE, SYSTEMROOT, DOCKER_HOST, DOCKER_CONTEXT, DOCKER_CONFIG, DOCKER_CERT_PATH, DOCKER_TLS_VERIFY` (no `COMPOSE_*`).
- Paths: every command taking `<runDir>` first calls `openRun(runDir)` (Task 1), which requires the canonical path to be `<lab root>/<lab>/runs/<id>` with a matching `run.json` and to lie outside the project; outputs are written with `writeInside(base, rel, data)`, which resolves the `realpath` of every existing ancestor and refuses any that leaves `base`. Lab root and run dirs are `realpath`-canonicalised; a lab root inside the project (directly or via symlink) is refused; `runId` must match `/^\d{8}-\d{6}(-\d+)?$/`, `scale` ∈ {1, 10, 100}; every output path is joined with `insideDir(base, rel)` which throws on escape.
- Ownership: compose project `perf-<projectHash>-<runId>`; labels `performance-lab.project=<projectHash>`, `performance-lab.run=<runId>`, `performance-lab.dir=<runDir>` on every service, network and volume.
- Network: runtime network `internal: true`. **Host reachability check** (in `up`, fail-closed): `lab.mjs` opens a disposable TCP listener on the host (`0.0.0.0`, random port), then from `loader` tries the `lab` network gateway and `host.docker.internal` on that port (3 s). If either connects, `up` stops with "the sandbox can reach this machine's services" and the agent asks the human; only `--allow-host-reach` (recorded in `run.json` and shown in the report) continues. **Build safety:** images are built from a staged copy of the project (tracked + untracked-not-ignored files) that passes a **credential audit**: files named `.env*`, `.npmrc`, `.pypirc`, `.netrc`, `*.pem`, `*.key`, `id_rsa*`, `*credentials*.json`, `*service-account*.json` are left out; any staged file whose content matches `AKIA[0-9A-Z]{16}`, `-----BEGIN [A-Z ]*PRIVATE KEY-----`, `sk_live_`, `xox[bp]-`, `ghp_[A-Za-z0-9]{36}`, `//[^/]*:_authToken=` stops the run and is reported by path (the agent asks the human). Generic Dockerfiles fetch dependencies with lifecycle scripts off (Python: wheels only) and run build steps with `RUN --network=none`. A project's own Dockerfile runs as written; the report says "build steps of your Dockerfile had network access; staged files passed the credential audit".
- Lab folder: `~/.performance-lab/<project-name>-<projectHash>/` (`projectHash` = first 8 hex of sha1 of the absolute path); `PERFORMANCE_LAB_HOME` overrides `~/.performance-lab`. Never write into the project.
- Hide functions under **2%** of the measured CPU. Run budget ~15 min; skip 100× when seeding 10× took > 2 min.
- Proposal labels: `measured`, `measured-one-source`, `guess` (→ Suspected). Proposals stay in the current stack: `change.kind ∈ code | query | index | config | cache | schema`.
- Reports in English, sentence-case, light/dark; no trials UI in phase 1.
- No text or code copied from fast-anything or borghei; credits in `references/credits.md`.
- Test fixtures never in a folder named `dist` (root `.gitignore`).

## Review Focus

1. **App never becomes ready** (crash, wrong port): readiness probe times out after 180 s, the app's last 30 log lines are printed, the sandbox is removed — Task 7 test `up fails with app logs when the app never answers`.
2. **Project path with spaces or a drive letter**: lab dir stable, every path passed as one argv item — Task 1 `labDir is stable for paths with spaces`, Task 2 `staging copies a project whose path has spaces`.
3. **No project function above 2%**: report says so instead of an empty table — Task 10 `report states when no project function passes 2%`.
4. **Endpoints that fail** (often an outside call that the sandbox blocks): failure rate per endpoint; ≥ 50% failures → excluded from latency and proposals, listed under *Not measured* as "failed in the sandbox (cause unknown; outside calls are blocked)" — Task 3 `failures are kept apart from latency`, Task 10 `failing endpoints appear under Not measured`.
5. **Crash mid-run**: any `lab.mjs` failure after `up` removes the sandbox unless `--keep`; stale sandboxes from killed runs are swept on next start — Task 7 `failure after up removes the sandbox`, `sweep removes a stale unfinished run of another project`.

---

### Task 1: Plugin scaffold, lab folder, scenario, quality gates

**Files:**
- Create: `plugins/performance/.claude-plugin/plugin.json` (name `performance`, version `0.1.0`, author as other plugins)
- Modify: `.claude-plugin/marketplace.json` (entry; category `development`; keywords `performance, profiling, docker`), `README.md` (plugin row; *Model-invoked* skill entry)
- Create: `plugins/performance/skills/performance-lab/scripts/lib/lab.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/config.mjs`, `plugins/performance/skills/performance-lab/scripts/lab.mjs` (dispatcher)
- Test: `plugins/performance/skills/performance-lab/scripts/test/lab.test.mjs`, `plugins/performance/skills/performance-lab/scripts/test/quality-gates.test.mjs`

**Interfaces:**
- Produces: `labDir(projectPath): string`; `projectHash(projectPath): string`; `newRun(lab, opts: {project, scope?, from?}): {id, dir}` — id `YYYYMMDD-HHmmss` (+`-2`… on collision); writes `run.json` `{id, project, projectHash, from?, startedAt}` and `scenario.json` `{scope, sandbox: null, workload: null, scales: [1,10,100]}`, copying `sandbox`/`workload` from `runs/<from>/scenario.json` when `from` is given; `endRun(runDir)` sets `endedAt`. CLI `lab.mjs init <project> [--scope <folder>] [--from <runId>]` prints `{"lab","run","runDir"}`; unknown subcommand → usage, exit 1. `openRun(runDir): {run, scenario, lab}`, `insideDir(base, rel): string`, `writeInside(base, rel, data): void`.
- **Configuration handoff (one format):** the agent writes `sandbox.json` and `workload.json` into the run dir; `lab.mjs config <runDir>` validates both (`validateSandbox`, `validateWorkload` in `lib/config.mjs`: required fields, types, `kind`-dependent fields, finite numbers) and stores them in `scenario.json`; every later command reads only `scenario.json`.
- `quality-gates.test.mjs` scans every authored file in the skill (`scripts/**/*.mjs` incl. tests, `assets/perf-lib/*.cjs`, `*.py`): ≤ 200 lines; ≤ 10 functions (all `function`/arrow/`def` declarations, nested included); ≤ 3 parameters per declaration; ≤ 20 lines per function; ≤ 2 nested blocks inside a function (brace depth for JS, indent depth for Python). Heuristic parser; a violation names file and line.

- [ ] **Step 1: Failing tests**: `a lab root inside the project is refused, also through a symlink`; `a runId or scale with ../ is refused`; `a project directory passed as runDir is refused`; `writeInside refuses a symlinked output dir pointing into the project`; `config stores validated sandbox and workload in scenario.json`; `config rejects a server without port`; `run.json keeps from`; `labDir is under PERFORMANCE_LAB_HOME and named <basename>-<8 hex>`; `labDir is stable for paths with spaces`; `newRun writes run.json and scenario.json with scope`; `newRun --from copies sandbox and workload`; `two runs in the same second get distinct ids`; `unknown subcommand exits 1`.
- [ ] **Step 2: Run** `node --test plugins/performance/skills/performance-lab/scripts/test/lab.test.mjs` → FAIL on assertions.
- [ ] **Step 3: Implement.** **Step 4:** PASS + VALIDATE. **Step 5: Commit** `feat(performance): scaffold plugin and lab folder`

### Task 2: Staged build context, compose file, safe env, Dockerfiles

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/stage.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/compose.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/env.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/docker.mjs`
- Create: `plugins/performance/skills/performance-lab/assets/docker/node.Dockerfile`, `python.Dockerfile`, `perf.Dockerfile`
- Test: `stage.test.mjs`, `compose.test.mjs`, `env.test.mjs`

**Interfaces:**
- `sandbox.json` (agent-written; schema doc in Task 11): `{runtime: 'node'|'python', kind: 'server'|'script', dockerfile?: string, buildArgs?: object, command: string[], port?: number, readyPath?: string, bootstrap?: string[], env: object, services: [{name, image, env?}], postgres?: {service, db, user, password}, volumes?: [{name, path}], runtimeBin?: string}` (`runtimeBin`: path of `node`/`python` in the image, default `node`/`python`; distroless images need e.g. `/nodejs/bin/node`; every helper exec uses it) (`port`, `readyPath` required when `kind = server`). `buildArgs` carries sandbox-only build switches the agent found (source maps on, minify off); the report lists whether they were applied.
- **Launch contract:** the `app` service sets `entrypoint: sandbox.command` and `command: []` (the project's ENTRYPOINT never wraps it); bootstrap runs as `run --no-deps --entrypoint <bootstrap[0]> app <bootstrap[1..]>`; `NODE_OPTIONS` = inherited value + `--require /perf-lib/perf-agent.cjs`; Python apps declare `sandbox.python = {script?: string, module?: string, args: string[]}` (exactly one of script/module) and run as `[runtimeBin,'-m','cProfile','-o','/perf/out.prof', script, …args]` or `[…, '-m', module, …args]` (`runtimeBin` everywhere a Python executable is named: launch, conversion, `pkg_files.py`, helpers); `config` translates `uvicorn …`/`hypercorn …`/`waitress-serve …` commands into `module` form and **rejects** `gunicorn` and any multi-worker flag with "run one worker as a module, e.g. python -m uvicorn app:app" (cProfile cannot follow forked workers); runtime defaults `NODE_ENV=production`, `DEBUG=False` (unless the agent sets them).
- Produces:
  - `stageProject(project, dest): Promise<{files: number, excluded: string[]}>` — file list from `git -C <project> ls-files -co --exclude-standard -z` (non-git: walk, skipping `node_modules`, `.git`, `.venv`), minus **every** name in the global credential-audit list; content audit per Global Constraints on **the bytes actually copied**; copied to `runs/<id>/src/`. Symlinks: a link whose `realpath` leaves the project is skipped and listed; a link inside the project is copied as a regular file of its target, with the exclusion list applied to the target's name too.
  - `docker(args, opts?): Promise<{code, out}>` (`PERFORMANCE_LAB_DOCKER` = fake script path, the test seam).
  - `safeEnv(env, serviceNames): {env, blocked: string[]}` — URL values whose host is not a service name → `http://blocked.invalid`; keys ending `KEY|TOKEN|SECRET|PASSWORD` (except service credentials the agent set) → `perf-lab-dummy`. Applied to `sandbox.env` **and** to the image's inherited `Config.Env` (`docker image inspect`), flagged inherited keys get an explicit override.
  - `escapeCompose(value): string` doubles every `$`.
  - `buildCompose(sandbox, run, image: {name, user, workdir}): object` → services `app` (no healthcheck; launch contract above; started later, see Task 7), `services[]` (Postgres: `command: ['postgres','-c','shared_preload_libraries=pg_stat_statements']`, healthcheck `pg_isready`), `loader` (`node:22-alpine`, `sleep infinity`); all on `lab` (`internal: true`); `sandbox.volumes` become named volumes mounted at `path` in `app` (and in every `seed`/`bootstrap` container, which are `app`-service runs), so SQLite files and uploads survive seed-container removal and `--force-recreate`; services, the network and named volumes all labelled; all values through `escapeCompose`. Written as `compose.json`, plus an empty `empty.env`.
- `perf.Dockerfile` (no `RUN` in the final stage, so shell-free/distroless images work): first line `ARG BASE` (global, before any `FROM`); `FROM busybox:1.36 AS prep` + `RUN mkdir -p /perf && chmod 777 /perf`; `FROM ${BASE}`; `USER root`; `COPY --from=prep /perf /perf`; `COPY perf-lib/ /perf-lib/`; `USER <original user from inspect, or root>`; `WORKDIR <original workdir>` only when the inspected `WorkingDir` is non-empty (empty → no instruction; the effective root for profile filtering is then `/`). Build context = the run dir (holds `perf-lib/`), never the project.
- **Build argv:** project Dockerfile → `docker build -t perf-<projectHash>-<runId>-base -f src/<dockerfile> [--build-arg k=v…] src`; no Dockerfile → the asset is copied to `runs/<id>/generic.Dockerfile` with `generic.Dockerfile.dockerignore` beside it, and `docker build -t … -f <runDir>/generic.Dockerfile … src` (BuildKit reads the ignore file next to the Dockerfile). Perf image: `docker build -t perf-<projectHash>-<runId>-app -f perf.Dockerfile --build-arg BASE=… .` from the run dir.
- Generic `node.Dockerfile`: `npm ci --ignore-scripts` then `RUN --network=none npm rebuild && npm run build --if-present`. `python.Dockerfile`: with network, only `pip download --only-binary=:all: -d /wheels` of (a) `requirements.txt`, or (b) for `pyproject.toml`: `[build-system].requires` and static `[project].dependencies`, read with `tomllib` by `assets/docker/py_deps.py` (dynamic dependencies → stop and ask). Without network: `pip install --no-index --find-links /wheels <build requires>`, then `pip wheel --no-index --no-build-isolation --find-links /wheels -w /wheels .` and `pip install --no-index --find-links /wheels <project>` — the project's build backend only ever runs with `--network=none`. **Two branches:** requirements-only projects (no `pyproject.toml`/`setup.py`) install the wheels offline and `COPY` the app; packaged projects also build and install their own wheel. **Dependency policy** (checked by `config` before any build): requirement lines must be plain `name[extras] specifier`; local paths, `-e`, VCS (`git+`), direct URLs (`@ https://`) and pip options (`--index-url`, `-f`, `-r` to files outside the project…) are rejected with the line quoted. A dependency with no wheel stops the run with its name (the agent asks the human).

- [ ] **Step 1: Failing tests**: `perf.Dockerfile declares ARG BASE before the first FROM and runs no command in the final stage`; E2E (Task 8) builds it for real with a supplied base; `credential audit leaves out .npmrc and service-account files`; `a private key inside a staged file stops the run`; `compose runs with a reduced env and empty env file` (a hostile project `.env` and `COMPOSE_FILE` in the parent env change nothing); `declared volumes are mounted in app and kept across recreate`; `app entrypoint overrides the image ENTRYPOINT`; `python script and module launches are wrapped by cProfile`; `gunicorn is rejected with the one-worker hint`; `NODE_OPTIONS keeps the inherited value`; `a symlink to a file outside the project is skipped`; `a symlink to an excluded .env is skipped`; `staging copies a project whose path has spaces`; `staging leaves out .env and ignored files`; `compose puts every service on an internal network`; `every service carries project and run labels`; `dollar signs are escaped` (`pa$$word`, `${HOME}` survive literally); `safeEnv blocks outside URLs, keeps service URLs` (`postgres://db:5432` kept; `https://api.stripe.com` blocked); `safeEnv flags inherited image env`; `perf.Dockerfile restores the original user and workdir`; `an image without WORKDIR builds and uses / as root`; `build argv uses the copied generic Dockerfile when the project has none`; `py_deps reads build requires and static dependencies, refuses dynamic ones`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): staged build and sandbox compose`

### Task 3: Workload runner and readiness probe (run inside `loader`)

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/workload.mjs`, `plugins/performance/skills/performance-lab/scripts/probe.mjs` (self-contained: copied into `loader`), `plugins/performance/skills/performance-lab/scripts/lib/stats.mjs`
- Test: `workload.test.mjs`, `probe.test.mjs`

**Interfaces:**
- `workload.json`: `{target: 'http://app:<port>', seconds, clients, requests: [{name, method, path, weight, body?}]}`.
- Produces: `node workload.mjs <file>` prints `{seconds, endpoints: {[name]: {count, ok, failed, cancelled, failRate, rps, p50, p95, p99, latencySumMs}}}`. Each request has an `AbortController` bounded by the global deadline and a 30 s per-request cap; the body is fully read (`arrayBuffer()`) before latency stops. Status ≥ 500 or network error → `failed`; aborted at the deadline → `cancelled` (not counted anywhere else). Percentiles over `ok` only, `null` when none. `latencySumMs` = sum over `ok` (Task 6 uses it as a denominator). `percentile(sorted, p)` nearest-rank (duplicated inside `workload.mjs`: it runs alone).
- `node probe.mjs <url> <timeoutS>`: polls every 1 s; each attempt has its own `AbortController` (5 s or the time left, whichever is less) and cancels the body; a status < 500 → exit 0; overall timeout → exit 1.

- [ ] **Step 1: Failing tests** (local `http.createServer`): `weights split requests roughly by weight` (±15% of 400); `failures are kept apart from latency` (503 route and refused route: `failed > 0`, percentiles from `ok` only); `a hanging response is cancelled at the deadline` (`seconds: 1` returns < 3 s, `cancelled ≥ 1`); `a hanging body is cancelled too`; `percentile nearest-rank`; `probe waits until the server answers`; `probe exits 1 after the timeout`; `probe does not hang on a server that never sends headers`; `probe does not hang on an endless body`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): workload runner and probe`

### Task 4: Node profiling — measurement window, aggregation, source maps

**Files:**
- Create: `plugins/performance/skills/performance-lab/assets/perf-lib/perf-agent.cjs`, `plugins/performance/skills/performance-lab/assets/perf-lib/perf-ctl.cjs`, `plugins/performance/skills/performance-lab/scripts/lib/cpuprofile.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/sourcemap.mjs`
- Test: `perf-agent.test.mjs`, `cpuprofile.test.mjs`, `sourcemap.test.mjs`; fixtures `test/fixtures/node/two.cpuprofile`, `test/fixtures/node/maps/server.js(+.map, + src/server.ts)`

**Interfaces:**
- `perf-agent.cjs` (loaded by `NODE_OPTIONS=--require /perf-lib/perf-agent.cjs` in every node process). **Servers:** polls `/perf/start` and `/perf/stop` every 100 ms; on start: `Profiler.enable` + `Profiler.start`, then writes `/perf/<pid>-<threadId>.started` (the acknowledgement); on stop: `Profiler.stop` → `/perf/<pid>-<threadId>.cpuprofile`, maps, then `<pid>-<threadId>.done`. Worker threads inherit the preload and get their own key; a thread that exits before stop writes `<key>.gone` from its `process.on('exit')` (fires per worker thread). `perf-ctl stop` waits until every key has `.done` or `.gone`, or its pid is dead. **Scripts** (`PERF_WINDOW=all`): starts at load and stops in a `process.on('exit')` handler. Maps file `/perf/<pid>-<threadId>.maps.json` = `{[generatedUrl]: {mapUrl, map}}`, `mapUrl` being the resolved location of the map (file URL, or the generated URL for inline maps) so sources resolve relative to the map.
- **Spike (first step of this task):** confirm that an in-thread `inspector.Session.post` completes synchronously inside `process.on('exit')`; if it does not, scripts use `--cpu-prof` and stay unmapped (`unmapped: true`, stated in the report).
- **Control processes are never profiled:** `perf-agent.cjs` returns immediately when `process.env.PERF_CTL === '1'`; every helper runs as `exec -e PERF_CTL=1 -e NODE_OPTIONS= app <runtimeBin> /perf-lib/perf-ctl.cjs …`. `*.started` files hold the pid; `stop` waits only for pids still alive (`process.kill(pid, 0)`).
- `perf-ctl.cjs <cmd>` (inside the app container): `start` (create `/perf/start`, wait ≤ 10 s for at least one `*.started`, exit 1 otherwise), `stop` (create `/perf/stop`, wait ≤ 30 s until every `*.started` has a `*.done`), `list`.
- `aggregate(profiles, opts: {root, scope?, maps?}): {cpuSeconds, rows: [{file, line, name, self, total}]}` — seconds; frames mapped **before** filtering; kept when under `root` (image workdir), not `node_modules`, and under `scope`; recursion counted once per sample in `total`; profiles summed; `cpuSeconds` = sum of all samples' time (the share denominator).
- `mapFrame({file, line, column}, entry: {mapUrl, map}): {file, line}` — Base64 VLQ decode; nearest segment at or before `(line, column)`; `sourceRoot` and `sources` resolved relative to `mapUrl`; no map → unchanged. When most project frames have no map, `aggregate` returns `unmapped: true` (report notes "rows point at built files").

- [ ] **Step 1: Failing tests**: `perf-ctl start waits for the acknowledgement`; `a control process with the inherited NODE_OPTIONS cannot acknowledge or block` (real preload, child app process + ctl process); `stop ignores a started pid that has exited`; `a worker thread and the main thread keep separate profiles and stop waits for both` (real worker fixture); `a worker that exits after start does not block stop`; `a map in another directory resolves its sources`; `an inline map resolves`; `perf-agent profiles only between start and stop` (child node process with busy work before start: its function absent); `perf-agent writes maps for built files`; `mapFrame resolves line and column among several segments on one line`; `mapFrame resolves sources outside the build folder via sourceRoot`; `self and total per function`; `recursion counted once in total`; `node_modules and internal frames dropped`; `scope applies to mapped paths`; `two profiles are summed`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): node profiling window and aggregation`

### Task 5: Python profiling — shutdown and conversion

**Files:**
- Create: `plugins/performance/skills/performance-lab/assets/perf-lib/pstats_to_json.py`, `plugins/performance/skills/performance-lab/assets/perf-lib/pkg_files.py`, `plugins/performance/skills/performance-lab/scripts/lib/pyprofile.mjs`
- Test: `pyprofile.test.mjs`; fixture `test/fixtures/python/stats.json`

**Interfaces:**
- The app runs as `python -m cProfile -o /perf/out.prof <…>` in one process (`steps/profile.md` says how to run one worker). The profile covers the **process lifetime** (startup and readiness included). The app is restarted right before each window to keep that short, findings carry `window: 'lifetime'`, and the report says so; endpoint and query numbers still use the workload window. The share denominator is the profile's own total time.
- `stopPython(runCtx): Promise<'exited'|'killed'>`: `docker compose kill -s SIGINT app`, poll `docker compose ps -a --format json` until exited (20 s); then SIGTERM (10 s); then SIGKILL. Returns `{exit: 'sigint'|'sigterm'|'sigkill', profile: boolean}`, `profile` = `/perf/out.prof` exists and is non-empty, checked after **every** outcome. No profile → findings keep endpoints and queries, set `functions: []`, `profileMissing: '<exit reason>'`, and the report states it under *Not measured*; the run does not fail.
- `pstats_to_json.py` reads a `.prof` from stdin, prints `[{file, line, name, ncalls, tottime, cumtime}]`; run with the app's own image: `docker compose run --rm --no-deps -T --entrypoint <runtimeBin> app /perf-lib/pstats_to_json.py < out.prof`.
- `normalizePy(rows, opts: {root, scope?, ownPackages?}): {cpuSeconds, rows: [{file, line, name, self, total, calls}]}` — `cpuSeconds` = Σ tottime; built-ins dropped; site-packages dropped **except** paths whose first segment after `site-packages/` is in `ownPackages`, which are kept and reported as `<package>/…` (the project's own installed wheel). `ownPackages` comes from `pkg_files.py <dist>` (top-level names in the installed dist's `RECORD`), run in the app image during `up` for packaged projects and stored in `scenario.json`.

- [ ] **Step 1: Failing tests**: `normalizePy keeps the project's own installed package and drops third-party ones`; `normalizePy maps tottime and cumtime`; `drops site-packages and built-ins`; `scope filter`; `cpuSeconds is the sum of tottime`; `stopPython escalates to SIGTERM and reports a missing profile` (fake docker); `pstats_to_json.py converts a real profile` (`{skip: !hasPython3}`).
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): python profiling`

### Task 6: Ranking, query stats and ceilings

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/rank.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/pgstats.mjs`
- Test: `rank.test.mjs`, `pgstats.test.mjs`

**Interfaces:**
- `rank(rows, cpuSeconds): {shown: [{…row, share, selfShare}], hidden}` — `share = total / cpuSeconds` (≤ 1 by construction), ≥ 0.02 kept, top 20, sorted desc.
- `PG_RESET = 'SELECT pg_stat_statements_reset()'` (run at window start); `PG_QUERY`: one row of JSON, `SELECT coalesce(json_agg(t), '[]') FROM (SELECT query, calls, total_exec_time, mean_exec_time, rows FROM pg_stat_statements WHERE query NOT ILIKE '%pg_stat_statements%' ORDER BY total_exec_time DESC LIMIT 20) t`, run with `psql -At`. `parsePg(stdout): [{query, calls, totalMs, meanMs, rows}]` = `JSON.parse`.
- `queryShares(queries, endpoints): [{…, share, callsPerRequest}]` — `share = totalMs / Σ endpoints.latencySumMs` (a query runs inside a request, so this bounds its part of request time); `callsPerRequest = calls / Σ ok` (N+1 hint).
- **Ceiling model** (used by Task 9): only `cpu` — a function's `share`. Query `share` is a **diagnostic ratio** shown in the report, never a savings ceiling (it can include background and parallel queries). Endpoint and ladder measurements support a proposal but carry no ceiling. A proposal backed only by query/endpoint/ladder evidence has `ceiling: null`, no `expectedPct`, and the report shows "no ceiling: database evidence".

- [ ] **Step 1: Failing tests**: `rank hides under 2% and counts them`; `shares never exceed 1`; `parsePg reads queries with tabs, newlines and quotes`; `query share uses summed request time and is labelled diagnostic`; `callsPerRequest flags N+1` (5,500 calls / 500 requests → 11).
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): ranking and query ceilings`

### Task 7: Sandbox lifecycle — `up`, `down`, `sweep`, failure cleanup

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/sandbox.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/sweep.mjs`
- Test: `sandbox.test.mjs` (fake docker), `sweep.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–3.
- `lab.mjs up <runDir>` (reads `scenario.json` → `sandbox`):
  1. `sweep`; 2. `stageProject` + credential audit; 3. build base image (project Dockerfile, else generic) from `src/` with `buildArgs`; inspect `Config.User`, `WorkingDir`, `Env`, `Architecture`; build perf image; 4. write `compose.json`; 5. `up -d --wait` for `services` and `loader` only; 6. `cp` `probe.mjs` and `workload.mjs` into `loader`; 7. `bootstrap` (migrations, may create the app database); 8. Postgres: `exec <postgres.service> psql -U <user> -d <db> -c 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements'` in the **app database**; 9. servers: `up -d app`, then `exec loader node /probe.mjs http://app:<port><readyPath> 180`.
  Records `emulated` in `run.json` when the image `Architecture` ≠ host (`x64→amd64`, `arm64→arm64`).
- `lab.mjs down <runDir>`: `compose down -v --remove-orphans`; then `docker image rm` of the image IDs this run built (`run.json.images`, recorded right after each `docker build`, including a base image whose app build later failed); service images (postgres, node:22-alpine, busybox) are never removed; `endRun`. Built images also carry the `performance-lab.project`/`performance-lab.run` labels (`docker build --label`).
- **Deadlines:** bootstrap 10 min, each seed command 30 min, script runs 30 min, probes 180 s, workload `seconds + 60`; on expiry the container is killed (`docker kill`), artifacts collected so far are copied, and failure cleanup runs.
- **Failure cleanup:** every `lab.mjs` command that runs after `up` wraps its work so that on any error it prints the app's last 30 log lines, saves what it collected, runs `down`, exits 1 — unless `--keep`.
- `sweep`: lists containers, networks and volumes carrying both `performance-lab.project` and `performance-lab.run`; the run dir comes from the `performance-lab.dir` label (any lab root). Stale when: `run.json` has `endedAt`; or unfinished and started > 6 h ago; or the run dir/`run.json` is gone and the oldest container was created > 1 h ago. Removal is always by inspected object ID: `docker rm -f`, `docker network rm`, `docker volume rm`, `docker image rm` of exactly the containers, networks, volumes and images whose `performance-lab.project` **and** `performance-lab.run` labels match the stale run (sweep never executes the compose file at the labelled path). Never touches unlabelled objects.

- [ ] **Step 1: Failing tests**: `up starts services before the app and probes from loader`; `up runs bootstrap before starting the app`; `up stops when the sandbox can reach a host listener` (fake loader connect succeeds) and `--allow-host-reach is recorded`; `up fails with app logs when the app never answers` (probe exit 1 → logs printed, `down` called, exit 1); `failure after up removes the sandbox`; `--keep leaves it`; `sweep removes a stale unfinished run of another project by object ID`; `a modified compose file at the labelled dir cannot make sweep remove an unrelated object`; `sweep removes labelled objects when the run dir is gone`; `down removes the run's built images but not service images`; `a failed app build still removes the base image`; `sweep removes images of an abandoned run`; `extension is created in the app database after bootstrap`; `probe and workload are copied into loader before the first probe`; `sweep keeps a fresh unfinished run`; `sweep ignores unlabelled containers`; `no docker call goes through a shell`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): sandbox lifecycle and sweep`

### Task 8: Measuring — `profile --scale`, scripts, seed records, end-to-end

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/measure.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/seed-record.mjs`
- Test: `measure.test.mjs` (fake docker), `e2e-docker.test.mjs` (`{skip: !hasDocker}`); fixtures `test/fixtures/node-server/`, `node-script/`, `python-server/` (stdlib `http.server`), each with a slow function and a Dockerfile whose last line is `USER` non-root and `WORKDIR /srv/app`

**Interfaces:**
- Seeding, never profiled: `lab.mjs seed <runDir> -- <argv…>` runs the project's seed command as `run --rm --no-deps --entrypoint <argv[0]> -e NODE_OPTIONS= -e PERF_CTL=1 app <argv[1..]>` (sandbox services only; the configured server never starts); `lab.mjs seed-api <runDir> <seed.json>` writes `loader-seed.json` = `seed.json` (`{requests: [{method, path, body}], repeat}`) + `target` from `scenario.sandbox` (`http://app:<port>`), copies it into `loader` and runs `workload.mjs --seed /loader-seed.json` (sequential, stops at the first failure, prints `{created, failed}`). Both print elapsed seconds.
- `lab.mjs seed-record <runDir> --scale N --items K --seconds S` and `--skip "<reason>"` write `scales/<N>.json` `{scale, items, seedSeconds, skipped?: reason}` (the agent calls it after seeding).
- `lab.mjs profile <runDir> --scale N` (server):
  1. Restart the app for a clean `/perf` (both runtimes): `up -d --force-recreate --no-deps app` + probe.
  2. Write `loader-workload.json` from `scenario.workload` (never from the agent's `workload.json`) and `cp` it to `loader:/workload.json`. 3. Postgres: `PG_RESET`. 4. Node: `exec app <runtimeBin> /perf-lib/perf-ctl.cjs start` (fails the run if not acknowledged). 5. `exec loader node /workload.mjs /workload.json`. 6. **Immediately** read query stats (`PG_QUERY`). 7. Node: `perf-ctl stop`; Python: `stopPython`, then convert. 8. `cp app:/perf raw/<N>/`; aggregate, rank. 9. Write `findings/<N>.json` `{scale, window: 'workload'|'lifetime', cpuSeconds, functions, hidden, unmapped, endpoints, queries, profileMissing?}`. 10. `up -d app` + probe again so the agent can seed the next scale.
- `profile` for `kind: script`: `run --no-deps --name perf-<projectHash>-<runId>-script app` (no `--rm`) with `PERF_WINDOW=all` (Node) or `cProfile` (Python); records exit code and duration; then `docker cp <name>:/perf raw/<N>/` and `docker rm -f <name>` in a `finally`; no workload, no endpoints.
- Uses failure cleanup from Task 7.

- [ ] **Step 1: Failing tests** (fake docker records argv): `profile resets query stats before the workload`; `profile writes findings per scale`; `a second scale does not reuse the first scale's profile`; `script kind runs to completion without probe or workload`; `script artifacts are copied before the container is removed, also after a failing exit`; `query stats are read before the profiler stops`; `profile fails when the profiler does not acknowledge start`; `seed-record writes items, seconds and skip reasons`; `seed runs the seed argv with its own entrypoint and no profiler`; `seed-api stops at the first failing request`; `seed-api works right after up, before any profile`; `editing workload.json after config does not change the measured workload`; `config rejects local, editable, VCS and URL dependencies and pip options in requirements`; `a script, bootstrap or seed that never exits is stopped at its deadline and cleaned up`. E2E: `the configured requests actually reach the app` (fixture counts hits); `SQLite data seeded through seed survives app recreation` (fixture `node-sqlite/`, `node:sqlite` on Node 22); `the host reachability check runs on this machine` (records the result, passes either way); E2E adds `a project without a Dockerfile builds with the generic one` and `a pyproject app whose build backend is not in the base image builds offline`. E2E (real Docker): `a non-root distroless image (gcr.io/distroless/nodejs22-debian12:nonroot) profiles with runtimeBin`; `image with its own ENTRYPOINT still runs the sandbox command`; `node server: slow function tops the ranking and startup work is absent`; `node script: slow function tops the ranking`; `python server: SIGINT stop yields a profile`; `python server that ignores SIGINT: report still builds and says the profile is missing`; `packaged python module: its slow function appears in the findings`; `a python image whose interpreter exists only at runtimeBin (/opt/venv/bin/python) launches and converts`; `1× then 10× both produce findings`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4:** unit PASS; e2e PASS on a machine with Docker (note run time in the commit body); VALIDATE.
- [ ] **Step 5: Commit** `feat(performance): measure per scale`

### Task 9: `data.json` and proposal checks

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/check.mjs`, `plugins/performance/skills/performance-lab/references/data-schema.md`
- Test: `check.test.mjs`

**Interfaces:**
- `data.json` (agent-written): `{stack: string[], verdict: {text, doFirst}, proposals: [{id, title, change: {kind}, where: [{file, line?}], evidence: [{ref, note}], ceiling: {ref}, expectedPct: [lo, hi], effort: {lines, risk, note}, check}], ruledOut: [{title, why, evidence: [{ref}]}], suspected: [{title, why, how}], notMeasured: string[]}`.
- `ref` grammar (resolved against `findings/<scale>.json` and `scales/*.json`): `fn:<scale>:<file>:<line>`, `query:<scale>:<index>`, `endpoint:<scale>:<name>`, `ladder:<endpoint>`.
- `checkData(data, findings, scales): {problems, labels}`:
  - layer 1: every `ref` resolves; ≥ 1 evidence → else "move to suspected". `endpoint` refs with `failRate ≥ 0.5`, and `ladder` refs for such an endpoint at any scale, do not resolve (problem: "endpoint failed in the sandbox").
  - layer 2: when `ceiling` is set, `ceiling.ref` is an `fn` ref that is also among `evidence` and whose file is in `where`; ceiling = share × 100; `expectedPct` = two finite numbers with `0 ≤ lo ≤ hi ≤ ceiling`. `ceiling: null` requires no `expectedPct`. `effort.lines` a positive integer; `risk` in the enum.
  - layer 3: `measured` needs ≥ 2 resolving refs of different kinds that concern the same place: an `fn` whose file is in `where`, a `query` whose text is issued from `where` (the agent states it in `note`), or an `endpoint`/`ladder` the proposal names; else `measured-one-source`.
  - stack: `change.kind` in the enum; backstop regex over title and notes: `/\b(rewrite|re-write|port|migrate|move|switch|replace)\b[^.]{0,40}\b(to|in|into|with|using)\b[^.]{0,20}\b(rust|go|golang|c\+\+|java|kotlin|python|node|deno|bun|fastify|express|nestjs|django|flask|fastapi|rails|spring)\b/i`, ignoring the project's own runtime and framework names (from `sandbox.json` and the agent's `data.stack`).
- CLI `lab.mjs check <runDir>` prints problems and exits 1, or prints `data clean`.

- [ ] **Step 1: Failing tests**: `evidence from a failing endpoint is a problem, also through a ladder ref`; `a ceiling ref outside the evidence is a problem`; `reversed, negative or null expected ranges are problems`; `a database-only proposal needs ceiling null`; `an unresolved ref is a problem`; `no evidence is a problem`; `ceiling must be a function ref`; `expected above ceiling is a problem`; `two refs about the same file label measured`; `two unrelated refs label measured-one-source`; `replace Express with Fastify is a problem`; `rewrite the service using Rust is a problem`; `clean data prints data clean`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): proposal checks`

### Task 10: Report, summary and comparison with a previous run

**Files:**
- Create: `plugins/performance/skills/performance-lab/assets/report.html` (from `docs/mockups/performance-lab/report-main.html` without Trials, Try buttons and the mock badge), `plugins/performance/skills/performance-lab/scripts/lib/report-html.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/summary-md.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/compare.mjs`
- Test: `report.test.mjs`, `compare.test.mjs`

**Interfaces:**
- `renderReport({data, findings, scales, labels, run, scenario, compare?}): string` (all text HTML-escaped); `renderSummary(...)`: markdown verdict + proposals; `compareRuns(before, after): [{endpoint, p95Before, p95After, changePct, noise}]` — scale 1 of each run; `noise` when |change| < 5% (phase 1 has one run per scale, so the report says the threshold is fixed, not measured).
- CLI `lab.mjs report <runDir>` refuses unless `check` is clean; writes `report.html` + `summary.md`; when `run.json` has `from`, adds a *Compared with <runId>* section. Sections in spec §8 order. **Method** is built from `scenario.json` + `run.json` + `scales/*.json`: runtime and kind, Dockerfile used (project or generic) and `buildArgs` applied, scope, items per scale, clients and seconds, request mix with "guessed from routes", the build-network note, and "absolute numbers hold on this machine only". Proposal order: proposals with a CPU ceiling by `expectedPct[1] / max(effort.lines, 1)` desc; then `ceiling: null` proposals by number of resolving refs desc, then `effort.lines` asc; within ties `measured` before `measured-one-source`. Header shows the lab folder; `emulated` adds "emulated: numbers are much slower than native"; `unmapped` adds "rows point at built files (no source maps)"; skipped scales show their reason and the command to run them; `profileMissing` and generic-vs-project Dockerfile build notes go to *Not measured*.

- [ ] **Step 1: Failing tests**: `method discloses the guessed mix and machine-specific numbers`; `lifetime window is stated for Python runs`; `init with --from then report shows the comparison`; `sections appear in spec order`; `report states when no project function passes 2%`; `failing endpoints appear under Not measured`; `proposal shows ceiling and expected range`; `mixed CPU and database proposals are ordered without errors`; `a skipped 100× scale shows its reason`; `text is escaped`; `report refuses unclean data`; `comparison lists p95 before and after`; `summary lists do-first and proposals`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE; open the fixture report in Chrome headless, light and dark.
- [ ] **Step 5: Commit** `feat(performance): report, summary, comparison`

### Task 11: SKILL.md, steps and references

**Files:**
- Create: `plugins/performance/skills/performance-lab/SKILL.md`, `plugins/performance/skills/performance-lab/steps/sandbox.md`, `plugins/performance/skills/performance-lab/steps/profile.md`, `plugins/performance/skills/performance-lab/steps/report.md`, `plugins/performance/skills/performance-lab/references/credits.md`, `plugins/performance/skills/performance-lab/references/common-causes.md`, `plugins/performance/skills/performance-lab/references/sandbox-schema.md`
- Test: `skill-docs.test.mjs`

**Interfaces:**
- `SKILL.md` (< 120 lines): frontmatter `name: performance-lab`, description with the words users say (slow app, find what is slow, profile, p95, bottleneck, why is this endpoint slow). Rules: never write into the project or a DB the skill did not create; never merge; propose only; stay in the current stack; one question at a time, only for what the project does not answer; always `down` when stopping early. Flow = spec §5 steps 1–6 and 8 with the `lab.mjs` command per step; load/stress and trials: "not in this version".
- `steps/sandbox.md`: filling `sandbox.json` (server vs script; `volumes` for SQLite files, uploads and other local state, found from config and ORM settings — a project storing data locally without a declared volume measures an empty app; Dockerfile; command; port and ready path; bootstrap/migrations; services from compose files, env and ORM config; Python servers in one process with cProfile), seed order (project seed script run against the sandbox DB via `run --rm app` → the app's API from `loader` → generated rows), stop-and-ask cases.
- `steps/profile.md`: `init [--scope] [--from]` → write `sandbox.json` + `workload.json` → `config` → `up` → `seed` or `seed-api` for 1× → `seed-record` → `profile --scale 1` → 10× → 100× under the time budget (`--skip` with a reason) → `down`; workload mix guessed from routes and stated.
- `steps/report.md`: writing `data.json` with refs → `check` until clean → `report` → open it.
- `common-causes.md` (own words): N+1, unbounded queries, missing index, loading whole collections to count, work per request that belongs at startup, sync I/O in handlers, serial awaits — each with the refs that confirm it.

- [ ] **Step 1: Failing tests**: `SKILL.md has name and description`; `every file SKILL.md names exists`; `every lab.mjs subcommand named in the docs exists in the dispatcher`; `the documented sequence runs config before up`; `credits names both sources and their licences`.
- [ ] **Step 2–4:** FAIL → write → PASS + VALIDATE. **Step 5: Commit** `docs(performance): skill flow, steps and references`

---

**Left to the implementer:** module-internal helpers; template CSS beyond the mockup; usage wording.
**Not in this plan:** load/stress (phase 2), trials and bridge (phase 3), evals (after phase 1 runs end to end), version bump and release.
