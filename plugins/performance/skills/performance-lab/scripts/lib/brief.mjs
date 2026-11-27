const RULES = [
  'Change only what this proposal needs.',
  'Stay in the current stack: same language, framework and libraries.',
  'Add no dependency.',
  'Create no new files unless the change needs one.',
  'Do not run anything (no tests, builds or scripts): the lab builds and measures your change.',
];

const place = (w) => (w.line ? `${w.file}:${w.line}` : w.file);
const list = (xs) => (xs.length ? xs.map((x) => `- ${x}`) : ['- (none)']);

// The edit worker's instructions. extra: the human's text, for revisions after v1.
export function briefFor(proposal, trial, extra) {
  const p = proposal;
  return [
    `# ${p.title}`, '',
    `Change kind: ${p.change?.kind ?? 'code'}. Measured on ${trial.target ?? 'the slowest endpoint'} with ${trial.scale}× data.`, '',
    '## Where', ...list((p.where ?? []).map(place)), '',
    '## Evidence', ...list((p.evidence ?? []).map((e) => (e.note ? `${e.ref}: ${e.note}` : e.ref))), '',
    '## Check', p.check ?? 'The lab measures the change.', '',
    ...(extra ? ['## From the human', extra, ''] : []),
    '## Rules', ...list(RULES), '',
  ].join('\n');
}
