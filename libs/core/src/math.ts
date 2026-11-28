export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A direction or point on the ground plane (y is up in the world). */
export interface PlanarVector {
  readonly x: number;
  readonly z: number;
}

export const planarLength = (v: PlanarVector): number => Math.hypot(v.x, v.z);

export function normalizePlanar(v: PlanarVector): PlanarVector {
  const len = planarLength(v);
  return len > 1e-9 ? { x: v.x / len, z: v.z / len } : { x: 0, z: 0 };
}

/** Wraps an angle to (-PI, PI]. */
export function wrapAngle(a: number): number {
  const t = (a + Math.PI) % (2 * Math.PI);
  return (t <= 0 ? t + 2 * Math.PI : t) - Math.PI;
}

/** Deterministic PRNG (mulberry32). Returns floats in [0, 1). */
export function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
