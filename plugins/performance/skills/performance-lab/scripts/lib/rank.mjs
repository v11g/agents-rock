const MIN_SHARE = 0.02;
const TOP = 20;

// share = total / measured CPU seconds (<= 1); functions under 2% or past the top 20 count as hidden.
export function rank(rows, cpuSeconds) {
  const all = rows
    .map((r) => ({ ...r, share: r.total / cpuSeconds, selfShare: r.self / cpuSeconds }))
    .filter((r) => r.share >= MIN_SHARE)
    .sort((a, b) => b.share - a.share);
  return { shown: all.slice(0, TOP), hidden: rows.length - Math.min(all.length, TOP) };
}
