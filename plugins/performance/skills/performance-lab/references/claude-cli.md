# Claude CLI: what trials rely on

Confirmed on Claude Code 2.1.332 in a scratch git repo with two worktrees (2026-11-26).
The binary is `process.env.PERF_CLAUDE_BIN || 'claude'`.

## Command lines (use verbatim)

Isolation flags, on both lines:

```
--setting-sources user --settings '{"disableAllHooks":true}' --strict-mcp-config --mcp-config '{"mcpServers":{}}'
```

Edit step (cwd = the revision worktree, brief on stdin):

```
claude -p --output-format stream-json --verbose --tools Read Edit Write Grep Glob --permission-mode acceptEdits <isolation flags>
```

Chat turn (cwd = the run's baseline worktree, message on stdin):

```
claude -p --output-format json --tools Read Grep Glob Bash --allowedTools "Bash(node <abs bridge.mjs> revise:*)" --add-dir <runDir> <isolation flags> (--session-id <uuid> | --resume <uuid>)
```

A bridge path or run dir that needs shell quoting (a space, say) is written JSON-quoted, the same way in the allow rule and in the revise command the system prompt gives, so the rule stays a literal prefix of that command. Plain paths stay unquoted, as confirmed above. Not yet confirmed against the real CLI: whether its prefix match accepts a quoted path.

Do **not** add `Read`, `Edit`, `Write`, `Grep` or `Glob` to `--allowedTools`. A tool name with no path is an allow rule for every path. With `--allowedTools ... Edit Write`, the worker edited and created files outside the worktree. Adding `--tools` did not stop it. With no allow rule, `acceptEdits` allows edits in cwd only, and reads are allowed in cwd and `--add-dir` only.

`--tools` is the list of tools that exist. Without Bash in it, a Bash call fails with "No such tool available: Bash". `system/init.tools` lists the active set.

## Refusals (fail-closed)

Nothing waited on a prompt in `-p` mode. A refused call comes back at once as a `tool_result` with `is_error: true`, and it also appears in `result.permission_denials` (`tool_name`, `tool_use_id`, `tool_input`). The run continues, and the exit code is still 0.

| Attempt (edit line) | Result text |
|---|---|
| Read, Grep or Glob outside cwd: absolute path, `../`, a symlink pointing out, main repo `.git/config` | "Claude requested permissions to read from <path>, but you haven't granted it yet." |
| Edit or Write outside cwd, or a valid edit of `.claude/settings.json` | "Claude requested permissions to write to <path>, but you haven't granted it yet." |
| Edit through a symlink pointing out | "Refusing to write <link>: it is a symbolic link. ..." |
| Edit or Write the worktree's `.git` file, or main repo `.git/config` | "Claude requested permissions to edit <path> which is a sensitive file." |
| Bash, e.g. `rm .git` (it would delete the `.git` file) | "No such tool available: Bash." |

Inside cwd, Read and Edit work, and so does Read of the worktree's `.git` file.

Chat line:

- Reads in cwd and in `--add-dir` work. Reads outside both are refused, with Read, Grep, Glob and `cat` alike.
- `node <abs bridge.mjs> revise 7 "msg"` runs.
- These are refused, and none of their parts runs: `node -e ...`, `node <abs bridge.mjs> stop`, and `node <abs bridge.mjs> revise 8 x && touch ...`.

Hooks: a project `.claude/settings.json` with SessionStart and PostToolUse hooks wrote no marker under the isolation flags. This held on a `--session-id` turn, on a `--resume` turn, and after the worker tried to edit that file. Without the flags, the same hooks did fire.

## Sessions

- `--session-id <uuid>` on the first turn and `--resume <uuid>` after: the second turn remembered the first.
- A resume turn ran in one worktree while an edit `claude -p` ran in a sibling worktree of the same repo. It finished inside the edit's run time, so no fallback is needed.
- The json result has the keys `type: "result"`, `subtype`, `is_error`, `result` (the reply text), `session_id`, `permission_denials`, `num_turns` and `terminal_reason`. It also carries usage and cost fields; ignore them.

## Stream events (`--output-format stream-json --verbose`)

One JSON object per line:

- `{type: "system", subtype: "init", cwd, session_id, tools, model, permissionMode, ...}`, first.
- `{type: "assistant", message: {content: [block]}}`. Each event carries one block:
  - `{type: "text", text}`
  - `{type: "tool_use", id, name, input}`, e.g. Edit `{file_path, old_string, new_string, replace_all}`, Bash `{command, description}`
  - `{type: "thinking", ...}`
- `{type: "user", message: {content: [{type: "tool_result", tool_use_id, content, is_error?}]}, tool_use_result}`. `is_error` is only present on errors.
- `{type: "system", subtype: "thinking_tokens"}` and `{type: "rate_limit_event"}`. They carry account usage, so ignore them.
- `{type: "result", subtype: "success", is_error, result, session_id, permission_denials, ...}`, last.

## Exit codes

- Success: 0. This includes runs where tool calls were refused.
- Invalid `--model`: exit 1. Stderr is `[claude-code:unrecognized_model] {...}`. Stdout still has `init`, a synthetic assistant message and a `result` with `terminal_reason: "api_error"`.

## Test fixtures

`scripts/test/fixtures/trial/edit-stream.jsonl` is a real edit-line stream, trimmed to these events: init, a Read in cwd, a refused Read outside, a refused Bash, an Edit, the final text and the result. Paths are rewritten to `/work`, and usage, cost and account fields are dropped.

`fake-claude.mjs` stands in for the CLI. It reads stdin:

- `FAIL` anywhere in the input: exit 1 with `boom` on stderr.
- `HANG` anywhere in the input: prints nothing and runs until it is killed (in json mode, after the `REVISE` command below).
- `--output-format stream-json`: prints the fixture stream and appends `// perf trial` to the file named after `EDIT:`.
- Any other output format: prints `{"type":"result","result":<input>,"session_id":<--session-id or --resume>}`. Before that, it runs the command line written after `REVISE`, if there is one.
