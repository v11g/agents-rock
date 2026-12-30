// CPU, memory and disk areas, from the profiles, the clean windows' cgroup readings and limit verdicts.
export const figure = (label, value, unit) => (Number.isFinite(value) ? { label, value, unit } : { label, value: 'unavailable', unit: '' });

const round = (x) => Math.round(x * 10) / 10;
const UNITS = { MB: 1048576, KB: 1024 };
// null when no window has the reading: never 0.
function peak(timings, field, unit) {
  const seen = timings.flatMap((t) => t.windows.map((w) => w.resources?.[field])).filter(Number.isFinite);
  return seen.length ? round(Math.max(...seen) / UNITS[unit]) : null;
}

function judged(timings, limits, fields) {
  const states = timings.flatMap((t) => limits.map((k) => t.limits[k].state));
  if (states.includes('exceeded')) return 'regression';
  const unread = !timings.length || timings.some((t) => fields.some((f) => peak([t], f, 'KB') === null));
  return unread || states.includes('unavailable') ? 'unavailable' : 'ok';
}

const spark = (timings, field, unit) => timings.map((t) => peak([t], field, unit)).filter((v) => v !== null);

const HOT = 0.1;
const hottest = (f) => f.functions.reduce((a, b) => (b.share > a.share ? b : a), { share: 0 });

// A hot function or a passed limit is known; anything else needs a profile at every scale.
function speedState(findings, worst, over) {
  if (over) return 'regression';
  if (worst.share >= HOT) return 'attention';
  return !findings.length || findings.some((f) => f.profileMissing) ? 'unavailable' : 'ok';
}

export function speed({ findings, timing, scenario }) {
  const seen = Object.values(findings).filter((f) => !f.profileMissing);
  const worst = seen.map(hottest).reduce((a, b) => (b.share > a.share ? b : a), { share: 0 });
  const over = Object.values(timing).some((t) => t.limits.cpu.state === 'exceeded');
  const unjudged = Boolean(scenario.limits?.maxCpu)
    && Object.values(timing).some((t) => ['unavailable', 'inconclusive'].includes(t.limits.cpu.state));
  const read = speedState(Object.values(findings), worst, over);
  const state = read === 'ok' && unjudged ? 'unavailable' : read;
  const pct = Math.round(worst.share * 100);
  const headline = { regression: `Uses more CPU than your limit of ${scenario.limits?.maxCpu} cores`,
    attention: `${worst.name} uses ${pct} % of CPU`, ok: 'No function stands out',
    unavailable: unjudged ? 'CPU limit could not be judged' : 'A CPU profile could not be read' }[state];
  return { state, headline, ...(state === 'unavailable' && unjudged && { means: 'unjudged' }), spark: seen.map((f) => Math.round(hottest(f).share * 100)),
    figures: worst.name ? [figure(`CPU share of ${worst.name}`, pct, '%')] : [] };
}

export function memory({ timing, scenario }) {
  const all = Object.values(timing);
  const top = peak(all, 'memoryPeak', 'MB');
  const state = judged(all, ['memory'], ['memoryPeak']);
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
  const state = judged(all, ['read', 'write'], ['readPerRequest', 'writePerRequest']);
  const headline = { regression: 'Went over a disk limit', unavailable: 'Disk traffic could not be read in full',
    ok: `At most ${write} KB written and ${read} KB read per request` }[state];
  return { state, headline, spark: spark(all, 'writePerRequest', 'KB'),
    figures: [figure('Most read per request', read, 'KB'), figure('Most written per request', write, 'KB')] };
}
