// Memory and disk areas, from the clean windows' cgroup readings and limit verdicts.
export const figure = (label, value, unit) => (Number.isFinite(value) ? { label, value, unit } : { label, value: 'unavailable', unit: '' });

const round = (x) => Math.round(x * 10) / 10;
const UNITS = { MB: 1048576, KB: 1024 };
// null when no window has the reading: never 0.
function peak(timings, field, unit) {
  const seen = timings.flatMap((t) => t.windows.map((w) => w.resources?.[field])).filter(Number.isFinite);
  return seen.length ? round(Math.max(...seen) / UNITS[unit]) : null;
}

function judged(timings, limits, worst) {
  const states = timings.flatMap((t) => limits.map((k) => t.limits[k].state));
  if (states.includes('exceeded')) return 'regression';
  return worst.includes(null) || states.includes('unavailable') ? 'unavailable' : 'ok';
}

const spark = (timings, field, unit) => timings.map((t) => peak([t], field, unit)).filter((v) => v !== null);

export function memory({ timing, scenario }) {
  const all = Object.values(timing);
  const top = peak(all, 'memoryPeak', 'MB');
  const state = judged(all, ['memory'], [top]);
  const max = scenario.limits?.maxMemory;
  const limit = max ? `limit ${round(max / UNITS.MB)} MB` : 'no limit set';
  const headline = { regression: `Went over the memory limit: ${top} MB at most, ${limit}`,
    unavailable: 'Memory could not be read in full', ok: `${top} MB at most, ${limit}` }[state];
  return { state, headline, spark: spark(all, 'memoryPeak', 'MB'), figures: [figure('Highest memory', top, 'MB')] };
}

export function io({ timing }) {
  const all = Object.values(timing);
  const read = peak(all, 'readPerRequest', 'KB');
  const write = peak(all, 'writePerRequest', 'KB');
  const state = judged(all, ['read', 'write'], [read, write]);
  const headline = { regression: 'Went over a disk limit', unavailable: 'Disk traffic could not be read in full',
    ok: `At most ${write} KB written and ${read} KB read per request` }[state];
  return { state, headline, spark: spark(all, 'writePerRequest', 'KB'),
    figures: [figure('Most read per request', read, 'KB'), figure('Most written per request', write, 'KB')] };
}
