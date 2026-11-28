/* eslint-disable @typescript-eslint/no-non-null-assertion -- dense typed-array math; indices are in range by construction */
/** Minimal quaternion helpers on plain arrays, MuJoCo order (w, x, y, z). */
export type Quat = [number, number, number, number];

export function qmul(a: ArrayLike<number>, b: ArrayLike<number>, out: number[] | Float64Array = [0, 0, 0, 0]): number[] | Float64Array {
  const [aw, ax, ay, az] = [a[0]!, a[1]!, a[2]!, a[3]!];
  const [bw, bx, by, bz] = [b[0]!, b[1]!, b[2]!, b[3]!];
  out[0] = aw * bw - ax * bx - ay * by - az * bz;
  out[1] = aw * bx + ax * bw + ay * bz - az * by;
  out[2] = aw * by - ax * bz + ay * bw + az * bx;
  out[3] = aw * bz + ax * by - ay * bx + az * bw;
  return out;
}

export const qconj = (q: ArrayLike<number>): Quat => [q[0]!, -q[1]!, -q[2]!, -q[3]!];

export function qnormalize(q: number[] | Float64Array): void {
  const n = Math.hypot(q[0]!, q[1]!, q[2]!, q[3]!) || 1;
  for (let i = 0; i < 4; i++) q[i] = q[i]! / n;
}

/** Rotation about world Z by `yaw` radians. */
export const qyaw = (yaw: number): Quat => [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)];

/** Heading of a body frame: yaw of its local +X axis projected on the ground. */
export function headingOf(q: ArrayLike<number>): number {
  const [w, x, y, z] = [q[0]!, q[1]!, q[2]!, q[3]!];
  const fx = 1 - 2 * (y * y + z * z);
  const fy = 2 * (x * y + w * z);
  return Math.atan2(fy, fx);
}

/** Rotation vector (axis * angle) taking unit quaternion `a` to `b`: log(conj(a) * b) * 2, shortest path. */
export function qlogDiff(a: ArrayLike<number>, b: ArrayLike<number>, out: number[] | Float64Array): void {
  const d = qmul(qconj(a), b);
  if (d[0]! < 0) for (let i = 0; i < 4; i++) d[i] = -d[i]!;
  const s = Math.hypot(d[1]!, d[2]!, d[3]!);
  const k = s > 1e-9 ? (2 * Math.atan2(s, d[0]!)) / s : 2;
  out[0] = d[1]! * k;
  out[1] = d[2]! * k;
  out[2] = d[3]! * k;
}

/** exp of a rotation vector, as quaternion. */
export function qexp(v: ArrayLike<number>, out: number[] | Float64Array = [1, 0, 0, 0]): number[] | Float64Array {
  const a = Math.hypot(v[0]!, v[1]!, v[2]!);
  const s = a > 1e-9 ? Math.sin(a / 2) / a : 0.5;
  out[0] = Math.cos(a / 2);
  out[1] = v[0]! * s;
  out[2] = v[1]! * s;
  out[3] = v[2]! * s;
  return out;
}

/** Rotate vector v by unit quaternion q. */
export function qrot(q: ArrayLike<number>, v: ArrayLike<number>, out: number[] | Float64Array = [0, 0, 0]): number[] | Float64Array {
  const [w, x, y, z] = [q[0]!, q[1]!, q[2]!, q[3]!];
  const [vx, vy, vz] = [v[0]!, v[1]!, v[2]!];
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  out[0] = vx + w * tx + (y * tz - z * ty);
  out[1] = vy + w * ty + (z * tx - x * tz);
  out[2] = vz + w * tz + (x * ty - y * tx);
  return out;
}

export const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
