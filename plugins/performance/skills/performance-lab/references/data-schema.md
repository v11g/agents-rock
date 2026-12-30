# data.json and workload limits

You write `data.json` in the run folder; `lab.mjs check <runDir>` prints the problems (exit 1) or `data clean`. Fix every problem before building the report.

```json
{
  "stack": ["node", "express"],
  "verdict": { "text": "...", "doFirst": "<proposal id>" },
  "proposals": [{
    "id": "p1", "title": "...",
    "dimension": "speed | latency | memory | leak | io | database | size",
    "change": { "kind": "code | query | index | config | cache | schema" },
    "where": [{ "file": "src/items.js", "line": 42 }],
    "evidence": [{ "ref": "fn:10:src/items.js:42", "note": "..." }],
    "ceiling": { "ref": "fn:10:src/items.js:42" },
    "expectedPct": [10, 30],
    "effort": { "lines": 20, "risk": "low | medium | high", "note": "..." },
    "check": "how to confirm after the change"
  }],
  "ruledOut": [{ "title": "...", "dimension": "...", "why": "...", "evidence": [{ "ref": "..." }] }],
  "suspected": [{ "title": "...", "why": "...", "how": "how to measure it" }],
  "notMeasured": ["..."]
}
```

## Refs

| Ref | Points at |
| --- | --- |
| `fn:<scale>:<file>:<line>` | a function in `findings/<scale>.json` |
| `query:<scale>:<index>` | an entry of `queries` in that file |
| `route:<scale>:<name>` (or `endpoint:`) | a route's times in `timing/<scale>.json` |
| `ladder:<route>` | the route's times across all scales |
| `res:<scale>:memory` or `res:<scale>:cpu` | the app's peak memory, or CPU per request, in `timing/<scale>.json` |
| `io:<scale>:read` or `io:<scale>:write` | the app's disk bytes per request there |

So `fn:` and `query:` read the findings (`profile`); the others read the timing (`timing`).
A ref that points at nothing is a problem, and so is a reading that was not taken. A route that failed in
the sandbox (half or more of its requests), at any scale it is asked about, is not usable as evidence.
`res:` and `io:` are about the whole app, so they do not count as a second kind of evidence below.

## Rules

- `verdict.text` is required: it is the answer sentence at the top of the report.
- Every proposal and every `ruledOut` item needs a `dimension`, one of the seven above.
- Proposal ids are page addresses: not `summary`, not an area name (`speed`, `latency`, `memory`, `leaks`,
  `io`, `database`, `size`, `history`), not `t<digits>`. Use `p1`, `p2`…
- At least one evidence ref per proposal; with none, move the item to `suspected`.
- Only `speed` and `latency` proposals may have a ceiling; every other dimension sets `"ceiling": null`.
- `ceiling` is an `fn` ref that is also in `evidence`, from a Node run (CPU time), whose file is in `where`. The ceiling is that function's share of CPU in percent.
- `expectedPct` is `[lo, hi]` with `0 <= lo <= hi <= ceiling`.
- Python profiles are sampled, so no function can be a ceiling. A database-only change also has no ceiling. Set `"ceiling": null` and leave `expectedPct` out.
- Label `measured` needs two evidence refs of different kinds about the same place: an `fn` in `where`, a `query` whose note says which `where` file issues it, or a `route`/`ladder` the title or note names. Otherwise the proposal is `measured-one-source`.
- `effort.lines` is a positive integer.
- Stay in the current stack. A rewrite, port or framework swap (for example "replace Express with Fastify") is a problem; list the project's own runtime and frameworks in `stack`.

## Limits in workload.json

Optional: `"limits": {"maxMemory": 268435456, "maxCpu": 1.5, "maxRead": 65536, "maxWrite": 65536}`.

| Key | Means |
| --- | --- |
| `maxMemory` | bytes, the peak of each window |
| `maxCpu` | cores, the average over a window; windows under 50 ms of CPU make the limit inconclusive |
| `maxRead` / `maxWrite` | disk bytes per request |

A limit that is reached counts as exceeded. Any other key is refused.
