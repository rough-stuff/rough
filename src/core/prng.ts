import { PRNGHandle } from './types.js';

const INV_2_32 = 1 / 4294967296;
// 1 / sqrt(3 * (1/12)) = 2; wait: Var(U1+U2+U3) = 3/12 = 1/4, so stddev = 0.5 -> multiply by 2!
// Actually keeping standard normal stddev = 1: (u1 + u2 + u3 - 1.5) * 2 has range [-3, 3] and stddev = 1.
const IRWIN_HALL_3_SCALE = 2;

/**
 * SplitMix32 mixer for deriving uncorrelated deterministic seeds from (seed, salt).
 */
export function hashSeed(seed: number, salt: number): number {
  let h = ((seed | 0) + Math.imul((salt | 0) + 0x9e3779b9, 0x85ebca6b)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Fast, high-quality 32-bit Mulberry32 PRNG.
 * Supports seed === 0 deterministically and independent sub-streams via fork().
 */
export class PRNG implements PRNGHandle {
  private readonly initialSeed: number;
  private state: number;

  constructor(seed: number) {
    const s = seed >>> 0;
    this.initialSeed = s;
    this.state = s;
  }

  get seed(): number {
    return this.initialSeed;
  }

  /** Uniform float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) * INV_2_32;
  }

  /** Uniform float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Uniform float in [-amp, +amp). */
  signed(amp: number): number {
    return (this.next() * 2 - 1) * amp;
  }

  /** Approximate standard normal (mean 0, stddev 1, bounded [-3, 3]) via 3-sample Irwin-Hall. */
  gaussian(): number {
    return (this.next() + this.next() + this.next() - 1.5) * IRWIN_HALL_3_SCALE;
  }

  /** Derive a deterministic, uncorrelated sub-stream seeded from initialSeed and salt. */
  fork(salt: number): PRNG {
    return new PRNG(hashSeed(this.initialSeed, salt));
  }
}

/** Generate a fresh random 32-bit unsigned integer seed. */
export function randomSeed(): number {
  return (Math.random() * 4294967296) >>> 0;
}
