# Report

1. Read `<runDir>/findings/<scale>.json`, `<runDir>/timing/<scale>.json` and `<runDir>/scales/<scale>.json`.
2. Write `<runDir>/data.json` as described in references/data-schema.md. Every claim carries
   a ref into the findings or the timing. Name causes with references/common-causes.md.
3. `lab.mjs check <runDir>`: it prints the problems (exit 1) or `data clean`. Fix and repeat.
   A claim with no evidence moves to `suspected` with how to measure it.
4. `lab.mjs report <runDir>` writes `report.json`, `report.html` and `summary.md` in the run folder.
   `report.json` (schema `performance-lab/report@2`) is the report; `report.html` only draws it.
   `--json` also prints it.
5. Under Claude Code, start the bridge with `node scripts/bridge.mjs start <runDir>` and give the human
   its URL: it serves the same page live, with working Try, Keep, Drop and chat (see steps/trials.md). Otherwise open the file.
   Either way, give a short summary: the verdict, the first
   thing to do, and what was not measured and why.
