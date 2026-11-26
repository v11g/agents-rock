# performance-lab — design

Date: 2026-11-25 · Status: draft for approval · Plugin: `performance` (new) · Skill: `performance-lab`

## 1. Intent

Find out where a project is slow, say what to change and why, and let a
human try each change safely and compare the attempts — without the agent
touching the human's working tree or merging anything.

The skill combines two sources, rewritten in our own words:

- **fast-anything** (MIT, EL4CTEO): run the app under the language's own
  profiler and rank functions by share of the run. We take the profiling
  idea only. Nothing about porting to Rust is kept, and the skill never
  proposes rewriting code in another language or framework.
- **borghei performance-profiler** (MIT + Commons Clause): measure-first
  method, p50/p95/p99 thinking, N+1 detection, load/stress practice. Ideas
  only — no code or text copied, because Commons Clause conflicts with this
  repo's MIT npm release.

Credits go in `references/credits.md`, as `draft-scope` does.

A real run that shaped this design: `/tmp/api-perf-report.md` (an agent
using fast-anything by hand on `apps/api`: own sandbox, seeded DB, 8
clients for 75 s, findings, ordered proposals, caveats). The skill turns
that improvised method into repeatable steps.

## 2. Goals, non-goals, anti-goals

Goals
- Point the skill at a project folder (whole project or one folder) and get
  a ranked, evidence-backed report without answering setup questions the
  project already answers.
- Two modes: **profile** (where is time spent) and **load/stress** (how much
  traffic, what breaks first).
- Every proposal is checked (evidence, ceiling, two sources) and labelled by
  how sure we are.
- A human can **Try this fix** on any proposal: a dedicated agent applies it
  on its own branch, re-measures, runs the project's tests, and records a
  revision. The human can ask for further revisions and compare them.

Non-goals (first version)
- Replaying real production traffic (GoReplay, access logs) and copying a
  production database (Greenmask). The report says the read/write mix was
  guessed.
- Spike and soak tests.
- Languages other than Node.js and Python.
- Sizing production capacity from sandbox numbers.

Anti-goals (a failure even if it works)
- Touching the human's working tree, uncommitted work, or a database the
  skill did not create.
- Merging anything. The human merges.
- Real side effects during seeding or load: emails, payments, webhooks.
- Proposals that promise more than their ceiling allows.
- Recommending a rewrite in another language.

## 3. Constraints

- Scripts in JavaScript (Node ≥ 18.3, the installer's floor), tested with
  `node --test` like the rest of the repo. Reading Python profiles calls
  `python` once (only when profiling a Python app).
- Docker with Compose v2 (`docker compose`) is required for the sandbox, on
  Linux, macOS (Docker Desktop, OrbStack, Colima) or Windows (Docker Desktop +
  WSL2). No Docker → stop and say so; never fall back to running against the
  human's own services. Compose v1 and Podman are not supported.
- OS-neutral by construction: profile files leave containers through
  `docker compose cp` (no bind mounts: avoids root-owned files on Linux and
  Windows paths); source is built into the image, never mounted (mounts
  through the macOS/Windows VM are slow and skew numbers); generated files use
  relative paths and LF endings; Docker is called with `spawn('docker', …)`.
  An image running under CPU emulation (amd64 on Apple silicon) is flagged in
  the report.
- The npx installer copies each skill folder on its own
  (`src/cli/registry.mjs`), so everything shared lives inside this one
  skill.
- House quality gates: ≤ 200 lines per file, ≤ 20 lines per function.
- Reports are written in English.

## 4. Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Port fast-anything's profiling as is | Rust CLI, 30k lines, portability scoring we don't need | Rejected |
| Two skills (profiling, load test) | Sandbox, seed and report code duplicated, since skills can't share files | Rejected |
| **One skill, two modes, steps loaded on demand** | One bigger skill; SKILL.md stays short via `steps/*.md` | **Chosen** |
| Testcontainers for the sandbox | Nicer JS API and auto-cleanup (Ryuk), but 15 runtime deps (ssh2, dockerode…) to install on first run, since the installer copies folders without `npm install`; Ryuk removes containers when the starting process exits, which fights trial sandboxes owned by the bridge | Rejected; revisit if cleanup proves flaky |
| **`docker compose` CLI + label sweep** | Generated `compose.yml` (or an override on the project's own), `up --wait`, `down -v`; containers labelled `performance-lab=<run>` and orphans swept on start | **Chosen** |
| Lavish for the interactive report | Free chat panel, but one conversation per page and to one agent; 26k lines | Rejected for trials; lessons kept (§9.6) |
| Trial revisions as subagents inside one `claude -p` | Simple, but the session is busy for the whole run, so chat locks | Rejected |
| **Bridge spawns one `claude -p` per revision, plus a chat session per trial** | More moving parts; chat stays responsive, each revision gets fresh context and its own log | **Chosen** |

## 5. Flow

```
/performance-lab <dir> ["what the user said"]
  1. Read the project: language, build + run command, routes, services it needs,
     seed scripts, test command. Ask only what can't be inferred (one question at a time).
  2. Scope: whole project, or one folder (still runs the whole app; keeps only
     functions under that folder).
  3. Mode from the request: profile (default) | load | stress. No question unless unclear.
  4. Sandbox: production build, own DB, external services stubbed.
  5. Seed data, then run the mode.
  6. Write the report; serve it; open it in the browser.
  7. From the report, the human may "Try this fix" (trials, §9).
  8. Clean up the sandbox (trial sandboxes live and die with their revisions).
```

Profile ends by offering load/stress; a load test that misses its target
offers profile. Both modes share one sandbox and seeded data in a run.

## 6. Sandbox and data

- **Production build**: `npm run build` / `NODE_ENV=production`, Python
  without reload and with `DEBUG=False`. Keep source maps so profile rows
  point at source files; if the bundler minifies, turn minification off in
  the sandbox build only.
- **Isolation**: the app itself runs in a container, next to its own
  Postgres/Redis etc., in a Docker Compose project per run (`perf-<run>`).
  Uses the project's Dockerfile when there is one; otherwise the skill writes
  a generic Node or Python one into the lab folder (never into the project).
  Profile files come out through a mounted folder. Ports picked free.
  Removed on cleanup.
- **No way out**: the Compose network is internal (no internet egress). Any
  call to an outside service (payment, mail, SMS, webhooks, SDKs with
  built-in hosts) fails instead of happening for real. The report lists
  endpoints that tried to call out; they are left out of the load. Env vars
  that point outside are still set to harmless values so the app starts.
- **Seed**, in this order of preference:
  1. the project's own seed script, run only against the sandbox DB;
  2. create data through the app's own API (data stays valid by its rules —
     what `/tmp/api-perf-report.md` did);
  3. Faker-style generated rows when neither exists.
- **Data ladder**: measure at 1×, 10×, 100× of the base size to show how time
  grows with data. Base size is inferred; the report states it.
- **Time budget** (builder-check call): a profile run aims for ~15 minutes.
  100× is skipped when seeding 10× took over 2 minutes; the report says so
  and how to run it. Each trial revision aims for ~5 minutes.
- **Load for profile mode**: for servers, wait for the port, then send a mixed
  read/write workload (mix guessed from routes, stated in the report) for a
  fixed time; scripts that end by themselves just run.

## 7. Modes

### 7.1 Profile
- Node: `node --cpu-prof`; Python: `cProfile`. The run stops after N seconds
  for servers (the app is ended so the profile is written, as fast-anything's
  `--duration` does).
- Aggregate self and total time per function from the profile; keep project
  files only (and only the chosen folder); hide functions under 2% of the run.
- Also record per-endpoint latency (p50/p95/p99, errors, req/s) and a query
  log (queries per request, slowest queries) where the stack allows.
- Raw `.cpuprofile` kept so it opens in speedscope or Chrome DevTools.

### 7.2 Load and stress
- k6 from its Docker image (nothing to install). Profiler **off**.
- 30 s warm-up, not counted.
- **Load**: ramp → hold at the target → ramp down; pass/fail against a target
  the user gives (asked if missing; suggested default p95 < 500 ms, errors < 1%).
- **Stress**: steps doubling virtual users, 1 min each, until p95 passes the
  target or errors pass 1%. Report the breaking step and what broke first,
  from `docker stats` (app/DB CPU, memory) and DB connections in use.
- The report says absolute numbers hold on this machine only.

## 8. The report

One self-contained HTML page per run plus `summary.md`. Sections, in order:
Verdict (2–3 sentences + "do first"), Trials (once any exist), Method,
Findings (endpoint table, function table, data ladder, stress table),
Proposals, Ruled out, Suspected, Not measured.

### 8.1 Proposals: propose only, checked three ways
Each proposal has: where (file:line), evidence (with its source: profile,
query log, data ladder, docker stats), ceiling, effort/risk, and how to check
it after the fix.

- **Layer 1, evidence**: points at a measured number. None → goes to
  *Suspected*, not *Proposals*.
- **Layer 2, ceiling**: a part that takes X% can save at most X%. A promise
  above the ceiling is wrong. Expected gain is shown inside the ceiling
  (CPU-only profiles: user-felt gain is lower, since DB wait is outside).
- **Layer 3, two sources**: at least two sources point at the same place.

Labels: ◐ MEASURED (1–3 pass) · ◐ MEASURED, ONE SOURCE (1–2 pass; stays in
*Proposals*, ranked after two-source ones, since CPU-only runs often have one
source) · ? GUESS (layer 1 fails → *Suspected*). Ordered by gain ÷ effort.
*Ruled out* lists ideas the evidence rejected, with that evidence.
Changes stay within the project's current stack: code, queries, indexes,
config, caching.

### 8.2 Look
The mockups in `docs/mockups/performance-lab/` are the reference:
`report-main.html` (main report) and `trial.html` (a trial page,
interactive). House colours and fonts from the estimate pages; light and dark;
keyboard focus; sentence-case labels.

## 9. Trials

### 9.1 What a trial is
"Try this fix" on a proposal starts a **trial**. A trial holds **revisions**
(v1, v2, …). v1 is the proposal as written; later revisions come from the
human's chat requests. Every revision runs the same baseline and the same
`scenario.json`, so revisions compare directly.

### 9.2 Processes
```
bridge (one local server per project)
 ├─ chat session per trial   claude -p --resume <session>   one short turn per message
 │     tools: Read, Grep, Glob, and only Bash(node <skill>/scripts/bridge.mjs revise:*)
 │     a change request → writes a brief → bridge.mjs revise <trial> --from <vN|baseline> --brief <file>
 │     unclear base ("make it faster") → asks one question first
 └─ worker per revision      claude -p --output-format stream-json < brief   fresh context
       tools: Read, Edit, Write, Grep, Glob, Bash(git:*), Bash(<test command>), Bash(node <skill>/scripts/*)
       steps: branch+sandbox → edit → re-measure (3 runs) → project tests → record
       announces each step: node bridge.mjs step <trial> <rev> <n> "<name>"
```
v1 needs no chat session: the bridge writes its brief from the proposal data.

Codex: `codex exec` in place of `claude -p`. If a resumable chat session is
not possible there, Codex gets trials without chat (spike, §12).

### 9.3 Rules
- Each revision: its own git worktree and branch `perf/<n>-<slug>-v<k>`,
  based on the baseline commit or on the revision the human named. Its own
  Docker sandbox.
- At most 3 workers at once per project; more wait in a queue.
- **Re-measuring is serialised** (one worker at a time holds the measuring
  slot), since parallel load on one machine skews p95.
- 3 runs before (baseline cached per run) and 3 after; a change smaller
  than the spread between runs reads "no change (noise)".
- Project tests must pass for a revision to count as best (★). A faster
  revision that fails tests is shown, hollow, never starred.
- Two trials touching the same files: the report warns before "Try this fix"
  ("touches files #2 changed: merge #2 first").
- Nothing is merged. "Keep vN" only marks the choice and names the branch.

### 9.4 The trial page
Left: result sentence + Keep button; **the revision scale** (every revision
on one ms axis with ceiling and baseline marks; hollow = tests failed;
click to select); revisions table; the selected revision's endpoint numbers,
failing tests, diff. Right: the trial's agent, tabs **Chat** and **Log**.

- Progress lives in the agent header (five-segment bar + "step 3 of 5: …"),
  the running row in the table, and a marker on the scale. No Steps tab.
- **Log**: grouped by step like CI logs; each step collapsed with ✔/✗/●/○ and
  duration; the running step and a failed step open. Follows the running
  revision live; selecting a revision on the left shows its recorded log.
  Rendered from the worker's stream-json events (command + output per
  group), ANSI colours converted to HTML. No xterm.js.
- Chat is one conversation per trial; agent messages name the revision.

### 9.5 Report ↔ trials
Workers write `applied/<trial>/v<k>.json` (+ `v<k>.log`). Only
`report.mjs` writes HTML: it rebuilds the main report and the trial page
from data, so parallel workers never overwrite each other. Open pages get a
"report updated" event and reload in place. The main report's *Trials*
section lists each trial's status, best revision and change vs baseline,
plus an insight line (e.g. "beat its expected range, so DB wait is smaller
than assumed"). It also states that trials are measured alone and their
combined effect is unknown until merged and re-profiled.

### 9.6 Server and security
One bridge per project serves everything:
`/` report · `/trial/<n>` · `/api/trial/<n>/try` · `/api/trial/<n>/message` ·
`/api/trial/<n>/events` (SSE) · `/raw/…`.

- Binds 127.0.0.1 only; random secret token in the URL, required on every
  request.
- SSE/WebSocket requests must carry the page's exact Origin (lesson from
  Lavish `src/server.js`: CORS does not protect them).
- The page can only send a proposal id it was given, or a chat message. It
  never sends commands. Chat text goes to the chat session, whose tools
  cannot edit or run anything but `bridge.mjs revise`.
- Messages queue until delivered; a page that drops reconnects within a
  grace period (Lavish uses 10 s).
- State is on disk, so a restarted bridge restores every trial and chat.
- **Lifecycle** (builder-check call): the skill runs `node bridge.mjs start`,
  which starts the bridge detached and writes `bridge.json` in the lab folder (§10)
  (pid, port, token). One bridge per project serves every run. It outlives
  the agent session, so workers keep going. It stops on `bridge.mjs stop`,
  or by itself after 2 hours with no open page and no worker. Opening the
  report again (`/performance-lab --open`) restarts it if needed. Flow
  step 8's cleanup removes sandboxes, not the bridge.
- Opened as a plain file (no bridge), the report still reads; "Try this
  fix" becomes "Copy request" for the terminal.

## 10. Files

```
plugins/performance/
  .claude-plugin/plugin.json
  skills/performance-lab/
    SKILL.md
    steps/  sandbox.md  profile.md  load.md  report.md  trials.md
    references/  credits.md  common-causes.md  (own words)
    scripts/  profile-node.mjs  profile-python.mjs  measure.mjs  report.mjs
              bridge.mjs  (+ lib/, test/)
    assets/   report.html  trial.html   (templates)

~/.performance-lab/<project-name>-<short hash of its path>/
  bridge.json
  runs/<date>-<mode>/
    report.html  summary.md  scenario.json  data.json  raw/
    applied/<trial>/v<k>.json  v<k>.log  brief-v<k>.md
  wt/<trial>-v<k>/                     (worktrees, removed when the trial is closed)
```
The lab folder lives in the home directory, not in the project and not in
/tmp: nested worktrees inside the project would be picked up by its test
runner, linter and watchers, and /tmp loses trial history on reboot. The
report header shows the folder path.

Re-running the skill creates a new run folder; it reads the previous run's
`scenario.json` when asked to re-run exactly, and the new report compares
with that run.

## 11. Decided, at a glance

| Topic | Decision |
|---|---|
| Name | plugin `performance`, skill `performance-lab` |
| Language | JS scripts; Node + Python apps |
| Mode choice | inferred from the request; default profile |
| Run as | production build; app + services in containers on a network with no internet |
| Lab folder | `~/.performance-lab/<project>-<hash>/`, outside the project |
| Data | seed script → app API → generated; data ladder 1×/10×/100× |
| Proposals | propose only; layers 1–3; labels ◐ / ?; never another language |
| Fixing | only via "Try this fix", on branches; human merges |
| Trial agents | bridge spawns a `claude -p` per revision + one chat session per trial |
| Page | main report + one page per trial on one local server; Chat + Log tabs |

## 12. Left to the builder, and spikes first

Spikes (first plan tasks, before building on them):
1. `claude -p --output-format stream-json`: confirm the event shapes for
   Bash commands and output, and that `--resume` works for short chat turns
   while another `claude -p` runs in the same project.
2. Codex: `codex exec` equivalents for streaming and resume.
3. Stopping a Node server so `--cpu-prof` writes its file (fast-anything's
   `stop.cjs` approach), and the Python equivalent.

Left to the builder: exact brief template; how the project's test command is
found; the k6 scenario template; ANSI-to-HTML details; port selection (reuse
`findFreePort` from presales); how the chat session learns trial history
(read `applied/<trial>/*.json` each turn).

## 13. Phases

The design is one skill, but it is large. Each phase gets its own plan and
ships on its own (builder-check call: the first plan covers phase 1 only;
spikes 1–2 belong to the phase 3 plan, spike 3 to phase 1):
1. **Profile + report** (sandbox, seed, profile, proposals, static report).
2. **Load/stress** mode. *On hold (2026-11-26):* absolute numbers from one
   machine mislead; if revived, likely a slim step test (what saturates first)
   rather than a pass/fail target.
3. **Trials** (bridge, workers, chat, trial page).
