/* eslint-disable @typescript-eslint/no-non-null-assertion -- grid indices are in range by construction */
/** Messages between the page and the physical-human worker. Positions are MuJoCo world frame (Z up, metres). */
export type ToWorker =
  | {
      readonly type: 'init';
      readonly base: string;
      readonly x: number;
      readonly y: number;
      readonly heading: number;
      readonly terrain?: TerrainGrid | undefined;
    }
  | { readonly type: 'intent'; readonly vx: number; readonly vy: number; readonly facing: number; readonly jump: boolean }
  /** World-frame force (N) on a tracker body for `steps` control steps. */
  | { readonly type: 'push'; readonly body: number; readonly fx: number; readonly fy: number; readonly fz: number; readonly steps: number }
  | { readonly type: 'limp' };

/** Square height grid centred on the origin, MuJoCo frame: heights[i * n + j] at x = -half + j·step, y = -half + i·step. */
export interface TerrainGrid {
  readonly half: number;
  readonly n: number;
  readonly heights: Float32Array;
}

/** Bilinear height lookup in a TerrainGrid (clamped at the edges). */
export function sampleGrid(t: TerrainGrid, x: number, y: number): number {
  const step = (2 * t.half) / (t.n - 1);
  const fx = Math.min(Math.max((x + t.half) / step, 0), t.n - 1.001);
  const fy = Math.min(Math.max((y + t.half) / step, 0), t.n - 1.001);
  const j = Math.floor(fx), i = Math.floor(fy);
  const a = fx - j, b = fy - i;
  const h = t.heights;
  const r0 = h[i * t.n + j]! * (1 - a) + h[i * t.n + j + 1]! * a;
  const r1 = h[(i + 1) * t.n + j]! * (1 - a) + h[(i + 1) * t.n + j + 1]! * a;
  return r0 * (1 - b) + r1 * b;
}

export interface GeomInfo {
  readonly body: number;
  /** mjtGeom: 2 sphere, 3 capsule, 4 ellipsoid, 5 cylinder, 6 box. */
  readonly type: number;
  readonly size: readonly [number, number, number];
  readonly pos: readonly [number, number, number];
  readonly quat: readonly [number, number, number, number];
}

export type FromWorker =
  | {
      readonly type: 'ready';
      readonly geoms: readonly GeomInfo[];
      readonly bodyNames: readonly string[];
      /** nbody × 3 body positions in the T-pose (qpos0). */
      readonly rest: readonly number[];
    }
  | {
      readonly type: 'frame';
      readonly time: number;
      /** nbody × 3 body positions (index 0 is the world body). */
      readonly pos: Float32Array;
      /** nbody × 4 body orientations, w x y z. */
      readonly quat: Float32Array;
      readonly clip: string;
      readonly policyMs: number;
      readonly physicsMs: number;
      /** Falls (not counting going limp) since start. */
      readonly falls: number;
    }
  | { readonly type: 'error'; readonly message: string };
