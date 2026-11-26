# Report

1. Read `<runDir>/findings/<scale>.json` and `<runDir>/scales/<scale>.json`.
2. Write `<runDir>/data.json` as described in references/data-schema.md. Every claim carries
   a ref into the findings. Name causes with references/common-causes.md.
3. `lab.mjs check <runDir>`: it prints the problems (exit 1) or `data clean`. Fix and repeat.
   A claim with no evidence moves to `suspected` with how to measure it.
4. `lab.mjs report <runDir>` writes `report.html` and `summary.md` in the run folder.
5. Open `report.html` for the human and give a short summary: the verdict, the first
   thing to do, and what was not measured and why.
