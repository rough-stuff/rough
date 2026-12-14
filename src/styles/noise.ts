/**
 * Seeded 1D smooth gradient noise (quintic Hermite C2 fade + 2-octave fBm + periodic loop noise).
 * Shared by both 'marker' and 'wobbly' rendering styles with zero allocations.
 */

const INV_HALF_2_31 = 1 / 1073741824; // maps signed 32-bit int to [-2, 2)

/** Deterministic gradient slope in [-1, 1] for integer grid coordinate `ix` and `seed`. */
function hashGrad1D(ix: number, seed: number): number {
  let h = (Math.imul(ix | 0, 0x27d4eb2d) ^ (seed | 0)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) | 0;
  return (h >> 1) * INV_HALF_2_31;
}

/** Quintic Hermite fade: 6t^5 - 15t^4 + 10t^3 (C2 continuous). */
function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Smooth 1D gradient noise approximately in [-1, 1]. */
export function noise1D(x: number, seed: number): number {
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = fade(f);
  const g0 = hashGrad1D(i0, seed) * f;
  const g1 = hashGrad1D(i0 + 1, seed) * (f - 1);
  // Max theoretical amplitude of 1D gradient noise is 0.5 -> multiply by 2
  return (g0 + (g1 - g0) * u) * 2;
}

/** 2-octave 1D smooth gradient fBm approximately in [-1, 1]. */
export function fbm1D(x: number, seed: number): number {
  return (
    0.72 * noise1D(x, seed) +
    0.28 * noise1D(x * 2.13 + 17.3, (seed ^ 0x9e3779b9) | 0)
  );
}

/**
 * Seamlessly periodic 1D gradient noise on [0, period) where `period` is a positive integer.
 * Guarantees exact C2 continuity across closed-shape seams (t = 0 and t = 1).
 */
export function periodicNoise1D(x: number, period: number, seed: number): number {
  const p = Math.max(1, Math.round(period));
  const i0 = Math.floor(x);
  const f = x - i0;
  const u = fade(f);
  const w0 = ((i0 % p) + p) % p;
  const w1 = (w0 + 1) % p;
  const g0 = hashGrad1D(w0, seed) * f;
  const g1 = hashGrad1D(w1, seed) * (f - 1);
  return (g0 + (g1 - g0) * u) * 2;
}

/** 2-octave periodic 1D smooth gradient fBm on t in [0, 1) with integer base cycles `cycles`. */
export function periodicFbm1D(t01: number, cycles: number, seed: number): number {
  const c1 = Math.max(2, Math.round(cycles));
  const c2 = c1 * 2;
  return (
    0.72 * periodicNoise1D(t01 * c1, c1, seed) +
    0.28 * periodicNoise1D(t01 * c2 + 0.37, c2, (seed ^ 0x9e3779b9) | 0)
  );
}
