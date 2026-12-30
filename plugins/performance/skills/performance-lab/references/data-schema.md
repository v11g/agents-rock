# data.json

You write `data.json` in the run folder; `lab.mjs check <runDir>` prints the problems (exit 1) or `data clean`. Fix every problem before building the report.

```json
{
  "stack": ["node", "express"],
  "verdict": { "text": "...", "doFirst": "<proposal id>" },
  "proposals": [{
    "id": "p1", "title": "...",
    "change": { "kind": "code | query | index | config | cache | schema" },
    "where": [{ "file": "src/items.js", "line": 42 }],
    "evidence": [{ "ref": "fn:10:src/items.js:42", "note": "..." }],
    "ceiling": { "ref": "fn:10:src/items.js:42" },
    "expectedPct": [10, 30],
    "effort": { "lines": 20, "risk": "low | medium | high", "note": "..." },
    "check": "how to confirm after the change"
  }],
  "ruledOut": [{ "title": "...", "why": "...", "evidence": [{ "ref": "..." }] }],
  "suspected": [{ "title": "...", "why": "...", "how": "how to measure it" }],
  "notMeasured": ["..."]
}
```

## Refs

| Ref | Points at |
| --- | --- |
| `fn:<scale>:<file>:<line>` | a function in `findings/<scale>.json` |
| `query:<scale>:<index>` | an entry of `queries` in that file |
| `endpoint:<scale>:<name>` | an entry of `endpoints` in that file |
| `ladder:<endpoint>` | the endpoint across all scales |

A ref that points at nothing is a problem. An endpoint that failed in the sandbox (failRate 0.5 or more), at any scale, is not usable as evidence.

## Rules

- `verdict.text` is required: it is the answer sentence at the top of the report.
- At least one evidence ref per proposal; with none, move the item to `suspected`.
- `ceiling` is an `fn` ref that is also in `evidence`, from a Node run (CPU time), whose file is in `where`. The ceiling is that function's share of CPU in percent.
- `expectedPct` is `[lo, hi]` with `0 <= lo <= hi <= ceiling`.
- Python profiles are sampled, so no function can be a ceiling. A database-only change also has no ceiling. Set `"ceiling": null` and leave `expectedPct` out.
- Label `measured` needs two evidence refs of different kinds about the same place: an `fn` in `where`, a `query` whose note says which `where` file issues it, or an `endpoint`/`ladder` the title or note names. Otherwise the proposal is `measured-one-source`.
- `effort.lines` is a positive integer.
- Stay in the current stack. A rewrite, port or framework swap (for example "replace Express with Fastify") is a problem; list the project's own runtime and frameworks in `stack`.
