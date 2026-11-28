/* eslint-disable @typescript-eslint/no-non-null-assertion -- table indices are in range by construction */
import type { MotionIntent } from './motion-matcher';

/** Fastest the tracker reliably holds on a grade (rise / run, absolute): runs on the flat, walks on steep hills. */
export function slopeSpeedLimit(grade: number): number {
  const g = Math.abs(grade);
  for (let k = 1; k < LIMITS.length; k++) {
    const [g0, v0] = LIMITS[k - 1]!, [g1, v1] = LIMITS[k]!;
    if (g <= g1) return g <= g0 ? v0 : v0 + ((g - g0) / (g1 - g0)) * (v1 - v0);
  }
  return LIMITS[LIMITS.length - 1]![1];
}

/** (grade, max speed m/s), measured in a terrain stress drive. */
const LIMITS: readonly (readonly [number, number])[] = [
  [0.06, 3.6],
  [0.2, 1.4],
  [0.3, 0.9],
  [0.4, 0.6],
];

/**
 * Slow the requested velocity on steep ground, like a person would. The policy was trained on flat ground; running
 * up or down a hill at full speed makes it fall, walking does not.
 */
export function limitOnSlope(intent: MotionIntent, x: number, y: number, ground: (x: number, y: number) => number): MotionIntent {
  const speed = Math.hypot(intent.vx, intent.vy);
  if (speed < 1e-3) return intent;
  const dx = intent.vx / speed, dy = intent.vy / speed;
  // Grade over a stride or two ahead and behind.
  const grade = (ground(x + dx * 1.5, y + dy * 1.5) - ground(x - dx * 0.5, y - dy * 0.5)) / 2;
  const max = slopeSpeedLimit(grade);
  if (speed <= max) return intent;
  return { ...intent, vx: dx * max, vy: dy * max };
}
