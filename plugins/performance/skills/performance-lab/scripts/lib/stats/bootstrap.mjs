// mulberry32
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const resampled = (xs, random) => median(xs.map(() => xs[Math.floor(random() * xs.length)]));

// Equal readings (0 and 0 too) are no change; x/0 stays Infinity.
export const ratio = (a, b) => (a === b ? 1 : a / b);

// Ratio above 1: the candidate is lower (better) than the base.
export function bootstrapRatio(base, cand, { resamples = 2000, seed = 1 } = {}) {
  const random = rng(seed);
  const ratios = Array.from({ length: resamples }, () => ratio(resampled(base, random), resampled(cand, random))).sort((a, b) => a - b);
  const at = (p) => ratios[Math.round(p * (resamples - 1))];
  const point = ratio(median(base), median(cand));
  return { point, low: Math.min(at(0.025), point), high: Math.max(at(0.975), point) };
}

export function noiseOf(base, control, seed) {
  const { low, high } = bootstrapRatio(base, control, { seed });
  return Math.max(Math.abs(1 - low), Math.abs(1 - high), 0.005);
}
