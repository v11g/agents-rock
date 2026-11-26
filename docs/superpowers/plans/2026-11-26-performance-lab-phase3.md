# performance-lab Phase 3 (trials) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Try this fix" on a proposal in the phase 1 report starts a trial: a revision of the project on its own git branch, edited by a fresh `claude -p`, re-measured 3 times against a 3-run baseline, tested, and shown on a live trial page with a chat that asks for more revisions.

**Architecture:** One detached local server per project, `scripts/bridge.mjs`, owns everything that happens after the report: it serves the pages, runs the revision jobs, holds the chat sessions and is the **only writer** of HTML. A revision job is five steps; only step 2 (edit) is an LLM. The bridge does the rest itself with phase 1's `lab.mjs` machinery (a revision is measured as a new run folder in the same lab, whose project is the revision's worktree). All state is JSON under `runs/<id>/applied/`, so a restarted bridge restores every trial.

**Tech Stack:** Node ≥ 18.3 stdlib (`node:http`, `node:child_process`), git worktrees, Claude Code CLI (`claude -p --output-format stream-json`), phase 1's Docker sandbox.

**Spec:** `docs/superpowers/specs/2026-11-25-performance-lab-design.md` §9 (trials), §10 (files), §12 spikes 1–2. Phase 2 (load/stress) is on hold (spec §13); nothing here depends on it.

## Deviations from the spec (rulings for the human to confirm)

1. **Workers only edit.** Spec §9.2 gives the worker `Bash(git:*)`, the test command and `scripts/*`, and has it run all five steps. Here the bridge runs branch, measure, tests and record itself; the worker gets `Read Edit Write Grep Glob` and nothing else. Why: `git:*` allows `git push`, and steps 1, 3, 4, 5 need no judgment. `bridge.mjs step` is dropped (the bridge knows its own steps).
2. **Chat revises by text, not a brief file.** Spec: the chat "writes a brief → `bridge.mjs revise … --brief <file>`", but its tools cannot write files. Here `bridge.mjs revise <runDir> <n> --from <vN|baseline> --brief-text "<text>"`.
3. **Codex: no trials in this phase.** Spike 2 is dropped. Under Codex the report shows "Copy request" (the plain-file fallback) and SKILL.md says trials need Claude Code.
4. **URLs carry the run:** `/r/<runId>/…`; `/` redirects to the newest run that has a report.
5. **Baseline comes from a worktree too:** the 3 baseline runs measure `git HEAD` at the time of the first trial, never the user's working tree, so baseline and revisions build from the same kind of source. A dirty tree is reported on the trial page ("your uncommitted changes are not in trials").

## Global Constraints

- All phase 1 Global Constraints still bind (stdlib only, quality gates, VALIDATE before every commit, RED = behaviour failure, Docker rules, isolation, credential audit, paths via `openRun`/`writeInside`/`insideDir`, never write into the project's working tree). Copy them from `docs/superpowers/plans/2026-11-25-performance-lab-phase1.md` into the SDD ledger.
- **What trials may write in the project's repository:** only git metadata — a branch `perf/<n>-<slug>-v<k>` and a worktree registration for `<lab>/wt/<n>-v<k>` (and `<lab>/wt/baseline`). Never the project's working tree, index, stash or other branches. `slug` = proposal title lowercased, non-`[a-z0-9]` runs → `-`, trimmed, ≤ 30 chars.
- Nothing is merged or pushed. "Keep vN" sets `trial.json.kept = k` and shows `git merge perf/<n>-<slug>-v<k>` for the human to run.
- Server: binds `127.0.0.1` only; token = 32 random bytes hex, query `?t=` on every request, compared with `timingSafeEqual`; every request's `Host` must be `127.0.0.1:<port>`; every POST and SSE request's `Origin` must be exactly `http://127.0.0.1:<port>`. Anything else → 403, no body detail.
- The page sends only: a proposal id that exists in that run's `data.json`, a chat message (≤ 4000 chars), a keep choice (an existing revision). Never a command, path or brief.
- Concurrency: at most **3** revision jobs at once per project (more wait, FIFO); **one measuring slot** per project (baseline and revision measuring are serialised); baseline measured once per run (single flight).
- Measuring: scale = the scale of the proposal's `ceiling` ref, else of its first `fn`/`endpoint`/`query` ref, else 1, capped to the highest scale the run profiled. 3 windows of `workload.seconds` each. Target = the endpoint named by the proposal's first `endpoint`/`ladder` ref, else the baseline's slowest endpoint by median p95. Per side: `medianMs` (median of the 3 p95s), `spreadMs` (max − min). `changePct = (rev.medianMs − base.medianMs) / base.medianMs × 100`. **Noise** when `|rev.medianMs − base.medianMs| ≤ max(base.spreadMs, rev.spreadMs)`.
- Best (★): status `done`, tests `pass` or `none`, not noise, `changePct < 0`, lowest `medianMs`. Tests `fail` → shown hollow, never ★.
- Claude binary: `process.env.PERF_CLAUDE_BIN || 'claude'` (tests point it at a stub). Edit step: `claude -p --output-format stream-json --verbose --allowedTools Read Edit Write Grep Glob --permission-mode acceptEdits`, cwd = the revision worktree, brief on stdin, deadline 20 min.
- Chat turn: `claude -p --output-format json` with `--session-id <uuid>` on the first turn and `--resume <uuid>` after, `--allowedTools Read Grep Glob "Bash(node <abs bridge.mjs> revise:*)"`, cwd = `<lab>/wt/baseline`, `--add-dir <runDir>`, deadline 5 min. One turn at a time per trial; messages queue in `chat.json` until delivered.
- Project tests: run by the bridge in the worktree with the argv recorded in `scenario.tests`, deadline 10 min, child env = phase 1's reduced env + `CI=1`. Before the run, the project's `node_modules` / `.venv` (if present) are symlinked into the worktree; the links are removed right after (the sandbox staging must never see them).
- Lifecycle: `bridge.mjs start <runDir>` reuses a live bridge (pid alive and `GET /health?t=` answers) or starts `bridge.mjs serve <lab>` detached, waits ≤ 10 s for `<lab>/bridge.json` `{pid, port, token, startedAt}`, prints `{url}`. The bridge exits after 2 h with no open SSE connection and no job; `bridge.mjs stop <runDir>` ends it at once. On start it marks every `running` revision `interrupted` and re-queues `queued` ones.
- Only the bridge writes HTML (`report.html`, `trial-<n>.html`), through `rebuild(runDir)`, each file written to a temp name then renamed. After each rebuild it sends SSE `update`.
- Pages, copy and reports in English, sentence case, light/dark, built from the mockup `docs/mockups/performance-lab/trial.html` (drop the mock badge and mock data) and the Trials section, Try buttons of `report-main.html`.

## Review Focus

1. **Project without git (or without commits)** → no Try buttons; the report says "trials need a git repository with at least one commit". Task 2 `init records no git for a plain folder`, Task 9 `report hides Try without git`.
2. **Bridge killed mid-revision** → on restart the revision reads *interrupted* (log kept), the queue goes on, no sandbox is left (phase 1 `sweep` at the next `up`). Task 7 `restart marks running revisions interrupted and requeues queued ones`.
3. **claude missing, not logged in, or exits non-zero** → the revision fails at step 2 with the last 30 output lines in its log; the next queued job starts. Task 6 `a failing edit fails the revision and frees the slot`.
4. **Forged requests** (no token, wrong token, `Host: evil.test`, cross-origin POST or SSE, unknown proposal id, path traversal under `/raw/`) → 403/404. Task 7 `rejects…` tests.
5. **Two trials started together** → one baseline measurement, measuring serialised, 3 job cap held. Task 6 `baseline is measured once for two trials`, `measuring is serialised`.

---

### Task 1: Spike — Claude CLI stream and resume

**Files:**
- Create: `plugins/performance/skills/performance-lab/references/claude-cli.md` (what was confirmed, own words), `plugins/performance/skills/performance-lab/scripts/test/fixtures/trial/edit-stream.jsonl`, `plugins/performance/skills/performance-lab/scripts/test/fixtures/trial/fake-claude.mjs`

- [ ] **Step 1:** In a scratch git repo outside this repo, run the edit command of Global Constraints with a one-line brief ("add a comment to a.js"). Record: the event shapes for assistant text, `tool_use` (Edit, Bash) and `tool_result`, and the final `result` event; that an Edit outside cwd is refused (not prompted forever); exit code on success and on an invalid model.
- [ ] **Step 2:** Confirm a chat turn with `--session-id <uuid>` then `--resume <uuid>` remembers the first turn, **while** another `claude -p` edits in a sibling worktree of the same repo. Confirm a `Bash(node … revise:*)` allow rule lets exactly that command run and refuses `node -e …`.
- [ ] **Step 3:** Save a trimmed real stream (no account data) as `edit-stream.jsonl`. Write `fake-claude.mjs`: reads stdin; with `--output-format stream-json` it prints `edit-stream.jsonl` and appends `// perf trial` to the first file named in the brief after `EDIT:`; with `--output-format json` it prints `{"type":"result","result":"<reply>","session_id":"<id>"}` where reply echoes the message and, if the message contains `REVISE`, first runs the `node … revise` command line given after it; `FAIL` in the input → exit 1 with `boom` on stderr.
- [ ] **Fallback:** if `--resume` cannot run beside another `claude -p`, chat turns use a fresh session each time with the last 20 chat messages prepended; write the ruling in the ledger.
- [ ] **Step 4: Commit** `docs(performance): record claude cli stream shapes`

### Task 2: Reproducible runs — seeds, tests, git

**Files:**
- Modify: `plugins/performance/skills/performance-lab/scripts/lib/seed-record.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/lab.mjs` (`newRun`), `plugins/performance/skills/performance-lab/scripts/lab.mjs`
- Create: `plugins/performance/skills/performance-lab/scripts/lib/git.mjs`
- Test: `seed.test.mjs`, `lab.test.mjs`, `git.test.mjs`

**Interfaces:**
- `seed` / `seed-api` append `{kind: 'cmd', argv}` / `{kind: 'api', file: 'seeds/<i>.json'}` (the seed file copied into the run) to `seeds-pending.json`; `seed-record --scale N` (not `--skip`) moves them into `scales/<N>.json` as `steps`. Only successful seeds are recorded.
- `lab.mjs tests <runDir> -- <argv…>` sets `scenario.tests = {argv}`; `lab.mjs tests <runDir> --none "<reason>"` sets `{none: reason}`.
- `git.mjs`: `gitState(project) → {head, dirty, root} | null` (null: not a repo or no commit); `git(args, cwd) → Promise<{code, out, err}>` (spawn, no shell, phase 1 reduced env). `newRun` records `run.git = gitState(project)`.
- Produces for Task 5: `seedSteps(runDir, scale) → step[]` = steps of every recorded scale ≤ `scale`, in order.

- [ ] **Step 1: Failing tests:** `seed records its argv only on success`; `seed-api copies the seed file into the run`; `seed-record moves pending steps into the scale`; `seedSteps returns scales 1 and 10 for scale 10`; `tests records argv or a reason`; `init records git head and dirty`; `init records no git for a plain folder` (temp dirs; git via `git init` + one commit).
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): record seeds, tests and git head`

### Task 3: Repeated windows

**Files:**
- Modify: `plugins/performance/skills/performance-lab/scripts/lib/measure.mjs`, `plugins/performance/skills/performance-lab/scripts/lab.mjs`
- Test: `measure.test.mjs` (existing fakes in `measure-helpers.mjs`)

**Interfaces:**
- `profile(runDir, scale, {runs})`: `runs` defaults to 1 (phase 1 output unchanged). With `runs > 1`, window *i* writes `repeats/<scale>/<i>.json` = `{endpoints}` (workload output only) and `findings/<scale>.json` is written from window 1. Returns `{scale, runs: [{endpoints}…]}`. CLI: `profile <runDir> --scale N [--runs K]`, K ∈ 1..5.

- [ ] **Step 1: Failing tests:** `profile with runs 3 opens three windows and writes three repeats`; `runs defaults to one and writes no repeats`; `runs outside 1..5 is refused`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): repeated measurement windows`

### Task 4: Trial data and numbers (pure)

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/trial-store.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/trial-numbers.mjs`
- Test: `trial-store.test.mjs`, `trial-numbers.test.mjs`

**Interfaces:**
- Layout under `<runDir>/applied/`: `baseline.json` `{commit, scale, target?, runs, medianMs, spreadMs, status}`; `<n>/trial.json` `{n, proposal, slug, scale, target, kept?, createdAt}`; `<n>/v<k>.json` `{rev, from, base, branch, status: queued|running|done|failed|interrupted, steps: [{name, status, ms}], measure?, tests?, diff?: {files, patch}, error?}`; `<n>/v<k>.log`, `<n>/brief-v<k>.md`, `<n>/v<k>.diff`, `<n>/chat.json` `{session, messages: [{id, from: human|agent, text, status: queued|sent|answered, at}]}`, `<n>/requests.json` (revise requests not yet queued).
- `trial-store.mjs`: `newTrial(runDir, proposalId) → trial` (n = next integer; refuses an id missing from `data.json` or already tried), `newRevision(runDir, n, {from, brief}) → rev` (k = next; `from` must be `baseline` or an existing `vK`), `readTrial(runDir, n) → {trial, revs, chat}`, `listTrials(runDir)`, `updateRev(runDir, n, k, patch)`. Steps are `['branch', 'edit', 'measure', 'tests', 'record']`.
- `trial-numbers.mjs`: `trialScale(proposal, scalesDone) → number`; `trialTarget(proposal, baselineRuns) → endpoint name`; `side(runs, target) → {medianMs, spreadMs}`; `compare(base, rev) → {changePct, noise}`; `best(revs) → k | null`; `insight(changePct, noise, expectedPct) → string` — noise: "no change beyond noise"; improvement `-changePct` above `hi`: "beat its expected range (−X% vs −lo–hi%)"; within: "landed in its expected range"; below `lo`: "fell short of its expected range"; no `expectedPct`: "no expected range (no ceiling)"; `conflicts(trials, proposal) → [n]` = trials whose revisions' `diff.files` meet `proposal.where[].file`.

- [ ] **Step 1: Failing tests:** `trial numbers count up per run`; `an unknown or repeated proposal is refused`; `revision from an unknown base is refused`; `scale follows the ceiling ref, capped to profiled scales`; `target is the named endpoint, else the slowest`; `median and spread of three p95s`; `a change inside the spread is noise`; `best skips failed tests, noise and slower revisions`; `insight wording for beat, within, short, noise, no range`; `conflicts finds trials touching the same files`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): trial data and numbers`

### Task 5: Revision steps without the LLM

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/worktree.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/remeasure.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/project-tests.mjs`
- Test: `worktree.test.mjs`, `project-tests.test.mjs`, `remeasure.test.mjs` (unit, with phase 1 command fakes); e2e in `e2e-trial.test.mjs` behind `PERF_E2E=1`

**Interfaces:**
- `worktree.mjs`: `addWorktree(runDir, {name, branch, start}) → path` (`<lab>/wt/<name>`; `git worktree add -b <branch> <path> <start>`; `baseline` uses `--detach` and no branch; refuses an existing branch); `commitAll(path, message) → {commit, files}` (`git add -A`, commit with `-c user.name=performance-lab -c user.email=performance-lab@localhost`; nothing changed → `{commit: null, files: []}`); `diffOf(path, base) → patch`; `removeWorktree(path)` (`git worktree remove --force`, branch kept).
- `remeasure.mjs`: `measureSource(parentRunDir, sourceDir, {scale, runs: 3}) → {runs, runId}`: `newRun(<parent lab>, {project: sourceDir, from: parent run id})` with `run.trialOf`, copies `seeds/` and `scales/`, `up`, replays `seedSteps(scale)`, `profile --runs 3`, `down` (always, also on failure). Output lines go to a caller-supplied `log(line)`.
- `project-tests.mjs`: `runTests(runDir, wtPath) → {status: pass|fail|none|error, failing: string[], tail}`: links deps, runs `scenario.tests.argv`, unlinks; `failing` = up to 20 lines matching `/^(not ok|FAIL|✖|FAILED)\b/`; `none` when `scenario.tests.none` or no `tests`.

- [ ] **Step 1: Failing tests:** `worktree is created outside the project on a new branch`; `project working tree and other branches are untouched` (compare `git status --porcelain` and `git branch` before/after); `commitAll reports changed files`; `removeWorktree keeps the branch`; `tests pass, fail and none`; `dependency links are removed after tests, also on failure`; `remeasure replays seeds up to the scale and always goes down` (fakes); e2e `a revision of node-sqlite measures three windows against its own run`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): revision worktrees, re-measure, tests`

### Task 6: Jobs — queue, measuring slot, edit worker, brief

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/queue.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/revision.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/claude.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/brief.mjs`
- Test: `queue.test.mjs`, `revision.test.mjs`, `brief.test.mjs`

**Interfaces:**
- `queue.mjs`: `makeQueue({limit: 3}) → {push(job), running(), waiting()}`; `makeSlot() → {hold(fn)}` (one at a time); `once(key, fn)` (single flight, result cached in memory for the key).
- `claude.mjs`: `runClaude(args, {cwd, input, deadline, onLine}) → {code, out, err, timedOut}` (spawn `PERF_CLAUDE_BIN || 'claude'`, no shell).
- `brief.mjs`: `briefFor(proposal, trial, extra?) → markdown`: title, change kind, `where` files and lines, evidence notes, `check`, the human's text (`extra`, revisions after v1) and the rules: change only what the proposal needs, stay in the current stack, add no dependency, no new files unless needed, do not run anything.
- `revision.mjs`: `runRevision(ctx, runDir, n, k)` — the five steps, each step written to `v<k>.json` and a `{"perf":"step","n":i,"name":…}` line in `v<k>.log`; step outputs as `{"perf":"out","text":…}` lines; edit lines raw from the stream. Order: branch (`addWorktree` from baseline commit or the named revision's branch) → edit (`runClaude`) → measure (`ctx.slot.hold`: baseline via `ctx.once`, then the revision) → tests → record (`commitAll`, `v<k>.diff`, `measure` + `compare`, `status: done`). A step that throws → that step `failed`, `status: failed`, `error` = message, last 30 output lines kept; the job ends and the queue moves on. Edit that changes nothing → failed with "the worker changed no file". `ctx.onChange(runDir)` after every step (the bridge rebuilds and notifies).

- [ ] **Step 1: Failing tests** (fake claude, fake measure): `queue runs at most three jobs`; `measuring is serialised`; `baseline is measured once for two trials`; `revision runs five steps and records them`; `v2 from v1 starts at v1's branch`; `a failing edit fails the revision and frees the slot`; `an edit that changes nothing fails`; `brief carries where, evidence, check and the rules`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): revision jobs and edit worker`

### Task 7: Bridge server and CLI

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/bridge.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/bridge-http.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/bridge-routes.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/bridge-life.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/sse.mjs`
- Test: `bridge-http.test.mjs`, `bridge-life.test.mjs`

**Interfaces:**
- CLI: `bridge.mjs start <runDir>` → `{url}` (`http://127.0.0.1:<port>/r/<runId>/?t=<token>`); `serve <lab>` (internal); `stop <runDir>`; `try <runDir> <proposalId>` (same as the page's Try, via HTTP); `revise <runDir> <n> --from <vN|baseline> --brief-text <text>` (appends to `requests.json`; the bridge queues it after the chat turn); `close <runDir> <n>` (removes the trial's worktrees, keeps branches).
- Routes (all under the token, Host and Origin rules): `GET /health`; `GET /` → 302 newest run; `GET /r/<id>/` → `report.html`; `GET /r/<id>/trial/<n>` → `trial-<n>.html`; `GET /r/<id>/trial/<n>/log/<k>` → log fragment (Task 8); `GET /r/<id>/trial/<n>/chat` → chat fragment; `GET /r/<id>/raw/<path>` → file inside the run dir (`insideDir`); `POST /r/<id>/api/try {proposal}` → `{n}`; `POST …/api/trial/<n>/message {text}`; `POST …/api/trial/<n>/keep {rev}`; `GET …/api/trial/<n>/events` SSE (`update`, `log`, `chat`; comment ping every 15 s).
- `bridge-life.mjs`: `startBridge(lab)`, `stopBridge(lab)`, `restore(lab, queue)` (running → interrupted, queued → re-queued), idle timer (2 h, no SSE client, no job).

- [ ] **Step 1: Failing tests** (real server on port 0, fake jobs): `rejects a missing or wrong token`; `rejects a foreign Host`; `rejects a cross-origin POST and SSE`; `rejects an unknown proposal id`; `raw refuses paths outside the run`; `try creates trial 1 and queues v1`; `message is stored before delivery`; `start reuses a live bridge and writes bridge.json`; `stop ends it`; `restart marks running revisions interrupted and requeues queued ones`; `idle bridge exits after the idle time` (idle time injectable).
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): trial bridge server`

### Task 8: Chat and log

**Files:**
- Create: `plugins/performance/skills/performance-lab/scripts/lib/chat.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/log-html.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/ansi.mjs`
- Test: `chat.test.mjs`, `log-html.test.mjs`

**Interfaces:**
- `chat.mjs`: `deliver(ctx, runDir, n)` — takes the oldest `queued` message, runs one chat turn (Global Constraints), stores the reply (`from: agent`), then moves `requests.json` entries into revisions (`newRevision` + queue job). The turn's system prompt (`--append-system-prompt`) names: the trial and proposal, where `applied/<n>/*.json` lives, that every reply names the revision it is about, that a request whose base is unclear gets one question first, and that a change is requested only by the `revise` command.
- `log-html.mjs`: `logGroups(text) → [{n, name, status, ms, items: [{cmd?, out}]}]` from `v<k>.log` (`perf` lines + stream-json `tool_use`/`tool_result`/assistant text as shapes recorded in Task 1); `logHtml(groups, {open})` → `<details>` per step, ✔/✗/●/○ and duration, running and failed steps open.
- `ansi.mjs`: `ansiToHtml(s)`: HTML-escape first, then SGR 0, 1, 30–37, 90–97 → `<span class="a-…">`; any other escape sequence dropped.

- [ ] **Step 1: Failing tests:** `a message gets one reply and keeps order`; `chat resumes the same session`; `revise from chat queues v2 from v1`; `a failing chat turn marks the message and keeps the queue`; `log groups follow steps with commands and output` (fixture from Task 1); `running and failed steps are open`; `ansi colours become spans and html is escaped`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): trial chat and log`

### Task 9: Pages — trial page and report Trials section

**Files:**
- Create: `plugins/performance/skills/performance-lab/assets/trial.html`, `plugins/performance/skills/performance-lab/scripts/lib/trial-html.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/report-trials.mjs`, `plugins/performance/skills/performance-lab/scripts/lib/rebuild.mjs`
- Modify: `plugins/performance/skills/performance-lab/scripts/lib/report-html.mjs`, `plugins/performance/skills/performance-lab/assets/report.html`
- Test: `trial-page.test.mjs`, `report.test.mjs`

**Interfaces:**
- `rebuild(runDir)`: the phase 1 report (check must be clean) plus one `trial-<n>.html` per trial, temp file + rename.
- Report: each proposal gets "Try this fix" (`data-proposal`), disabled with the reason when `run.git` is null or the proposal already has a trial (then "Open trial #n"); a conflict line "touches files #n changed: merge #n first" from `conflicts`. Served over `http:` the button POSTs `/api/try`; opened as `file:` it becomes "Copy request" copying `Try proposal <id> of run <runDir> with performance-lab`. *Trials* section: per trial status, best revision, change vs baseline, insight; and the sentence "Each trial is measured alone; their combined effect is unknown until they are merged and profiled again."
- Trial page (mockup layout): result sentence + Keep; revision scale (ms axis, baseline mark, ceiling mark at `base.medianMs × (1 − ceiling/100)`, expected range band, hollow = tests failed, ★ best, click selects, running marker); revisions table; selected revision's endpoint numbers, failing tests, diff (`v<k>.diff`, escaped); right panel with header progress (five segments, "step i of 5: <name>") and tabs Chat / Log. The dirty-tree note when `run.git.dirty`. On SSE `update` the left panel is replaced from a fetched copy (chat input and scroll kept); `log` / `chat` refetch their fragment.

- [ ] **Step 1: Failing tests:** `report hides Try without git`; `report links an existing trial instead of Try`; `report shows the conflict line`; `trials section states trials are measured alone`; `trial page marks best, hollow and running revisions`; `ceiling and baseline marks sit at the right ms`; `diff and chat text are escaped`; `rebuild writes every trial page`.
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE. **Step 5: Commit** `feat(performance): trial page and report trials`

### Task 10: Skill docs and end-to-end

**Files:**
- Create: `plugins/performance/skills/performance-lab/steps/trials.md`
- Modify: `plugins/performance/skills/performance-lab/SKILL.md`, `plugins/performance/skills/performance-lab/steps/profile.md` (record tests: `lab.mjs tests`), `plugins/performance/skills/performance-lab/steps/report.md` (start the bridge, give the URL), `plugins/performance/skills/performance-lab/references/credits.md` (Lavish origin-check lesson, own words), `plugins/performance/skills/performance-lab/scripts/test/skill-docs.test.mjs`
- Test: `e2e-trial.test.mjs` (`PERF_E2E=1`, fake claude)

**Interfaces:**
- SKILL.md: trials are in this version (Claude Code only); `/performance-lab --open` → `bridge.mjs start <newest runDir>`; "Copy request" text → `bridge.mjs start` + `bridge.mjs try`; never merge, "Keep" only names the branch; `bridge.mjs close` when the human is done with a trial. Load/stress stays "not in this version".
- [ ] **Step 1: Failing tests:** `skill docs list every bridge command`; e2e `try on node-sqlite runs v1 to done and the report shows the trial` (fake claude edits `server.js`; real Docker).
- [ ] **Step 2–4:** FAIL → implement → PASS + VALIDATE; run `PERF_E2E=1 npm test` once and record the result in the ledger. **Step 5: Commit** `feat(performance): document trials`
