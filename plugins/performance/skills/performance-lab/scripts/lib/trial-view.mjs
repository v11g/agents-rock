// The step a running revision is on: {i, name}.
export function stepOf(rev) {
  const i = Math.max(0, rev.steps.findIndex((s) => s.status !== 'done'));
  return { i, name: rev.steps[i]?.name ?? '' };
}
