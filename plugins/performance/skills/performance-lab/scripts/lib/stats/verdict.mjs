export const bar = (noise, minGain = 0.03) => Math.max(1 + noise, 1 / (1 - minGain));

export function verdictOf(ci, noise, minGain = 0.03) {
  if (ci.low > bar(noise, minGain)) return 'faster';
  return ci.high < 1 / (1 + noise) ? 'slower' : 'inconclusive';
}

const RESOURCE = { faster: 'lower', slower: 'higher', inconclusive: 'inconclusive' };

// ci is the reduction ratio (base ÷ candidate) of the resource; speedCi the same for speed.
export function resourceVerdict(ci, noise, speedCi) {
  if (speedCi.high < 1 / 1.05) return { verdict: 'inconclusive', reason: 'slower by more than 5 %' };
  return { verdict: RESOURCE[verdictOf(ci, noise)] };
}

export function shouldExtend({ ci, noise, goal, runs }) {
  return goal === 'speed' && runs < 21 && ci.point > bar(noise) && ci.low <= bar(noise) && ci.point >= 1;
}
