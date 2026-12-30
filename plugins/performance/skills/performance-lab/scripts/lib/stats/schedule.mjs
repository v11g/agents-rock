import { rng } from './bootstrap.mjs';

export const ORDERS = ['ABC', 'CBA', 'BCA', 'ACB', 'CAB', 'BAC'];

function shuffled(xs, random) {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Round 0 is the warm-up.
export function schedule(rounds, seed) {
  const [A, B, C] = shuffled(['base', 'candidate', 'control'], rng(seed));
  const windows = Array.from({ length: rounds + 1 }, (_, round) =>
    [...ORDERS[round ? (round - 1) % ORDERS.length : 0]].map((letter) => ({ round, letter }))).flat();
  return { roles: { A, B, C }, windows };
}
