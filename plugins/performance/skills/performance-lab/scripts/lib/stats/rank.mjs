// A gain or loss inside noise counts as no change.
export function conservative({ low, high, noise }) {
  if (low > 1 + noise) return low;
  return high < 1 / (1 + noise) ? high : 1;
}

function dominates(a, b) {
  const pairs = Object.keys(a.goals).filter((k) => b.goals[k])
    .map((k) => [conservative(a.goals[k]), conservative(b.goals[k])]);
  return pairs.every(([x, y]) => x >= y) && pairs.some(([x, y]) => x > y);
}

function geomean(xs) {
  return xs.reduce((p, x) => p * x, 1) ** (1 / (xs.length || 1));
}

export function rankRevisions(revs) {
  return revs.map((r) => ({
    rev: r.rev,
    dropped: revs.some((other) => dominates(other, r)),
    score: geomean(Object.values(r.goals).map(conservative)),
  })).sort((a, b) => a.dropped - b.dropped || b.score - a.score);
}
