/* eslint-disable @typescript-eslint/no-non-null-assertion -- dense typed-array math; indices are in range by construction */
import type { ReferenceSource } from './physical-sim';
import { headingOf, qconj, qexp, qlogDiff, qmul, qnormalize, qrot, qyaw, wrapAngle } from './quat';

/** Index written by the export script next to clips.bin (float32 qpos frames, 30 fps, MuJoCo layout). */
export interface ClipIndex {
  readonly fps: number;
  readonly nq: number;
  readonly clips: readonly ClipInfo[];
}
export interface ClipInfo {
  readonly name: string;
  readonly desc: string;
  readonly tags: readonly string[];
  readonly start: number;
  readonly frames: number;
  /** Frames appended at the end that hold the final (standing) pose. */
  readonly hold: number;
}

/** What the player wants, in MuJoCo world coordinates (Z up). */
export interface MotionIntent {
  /** Desired ground velocity (m/s). */
  readonly vx: number;
  readonly vy: number;
  /** Desired facing (rad, CCW from +X). */
  readonly facing: number;
  /** Rising edge: start a jump now. */
  readonly jump: boolean;
}

/** World positions of the two foot bodies for a qpos (from forward kinematics). */
export type FootKinematics = (qpos: Float64Array, out: Float64Array) => void;

const TRAJ = [10, 20, 30] as const;
const HORIZON = 30;
/** The tracker looks 25 control steps ahead; keep that inside the clip. */
const TRACKER_LOOKAHEAD = 26;
const NF = 27;
const RUNWAY = 12;
const GROUPS: readonly (readonly [number, number, number])[] = [
  // [start, end, weight]
  [0, 6, 2.0], // future root positions
  [6, 12, 1.5], // future facing
  [12, 18, 0.75], // feet positions
  [18, 24, 0.5], // feet velocities
  [24, 27, 0.5], // hips velocity
];
const VEL_HALFLIFE = 0.27;
const FACE_HALFLIFE = 0.2;

interface Offsets {
  pos: Float64Array; // root xyz
  rot: Float64Array; // world rotation vector
  joints: Float64Array;
  vpos: Float64Array;
  vrot: Float64Array;
  vjoints: Float64Array;
}

/**
 * Kinematic motion matching over the retargeted mocap library, producing the reference that the physics
 * tracker follows. Switches between clips are smoothed with inertialization (decaying offsets), and every
 * new clip is re-anchored at the simulated body so the reference never drifts away from the physical one.
 */
export class MotionMatcher implements ReferenceSource {
  private readonly nq: number;
  private readonly features: Float32Array;
  private readonly valid: Uint8Array;
  private readonly clipOf: Int32Array;
  /** For jump clips: frame index of take-off (hips rising fast), else -1. */
  private readonly takeoff: Int32Array;
  private readonly scale = new Float32Array(NF);
  private readonly weight = new Float32Array(NF);
  private clip = 0;
  private frame = 0;
  private yaw = 0;
  private tx = 0;
  private ty = 0;
  private sinceSwitch = 0;
  private stepsToSearch = 0;
  private lockedUntil = -1;
  private readonly off: Offsets;
  private readonly tmpA: Float64Array;
  private readonly tmpB: Float64Array;
  private readonly tmpC: Float64Array;
  private readonly query = new Float32Array(NF);
  /** Last chosen clip name, for the HUD. */
  current = '';
  /** Re-anchor new clips at the simulated body (true) or at the reference stream (false). */
  anchorToSim = true;
  /** Carry velocity mismatch into the inertialization offsets. */
  velocityOffsets = true;
  /** Control steps between searches. */
  searchEvery = 6;
  /** A different frame must be this much cheaper than continuing. */
  switchMargin = 0.05;
  /** Ground height under a point; the mocap was captured on flat ground at z = 0. */
  groundAt: (x: number, y: number) => number = () => 0;
  /** Max change of requested ground velocity (m/s²). */
  maxAccel = 1.8;
  private vx = 0;
  private vy = 0;
  /** Time constant (s) of the reference following the simulated body. */
  followTime = 0.5;
  /** The reference root never gets farther than this from the simulated root (m). */
  maxDrift = 0.2;
  /** Halflife (s) of the inertialization offsets. */
  blendHalflife = 0.25;

  constructor(
    readonly index: ClipIndex,
    private readonly frames: Float32Array,
    feet: FootKinematics,
  ) {
    this.nq = index.nq;
    const total = frames.length / this.nq;
    this.features = new Float32Array(total * NF);
    this.valid = new Uint8Array(total);
    this.clipOf = new Int32Array(total);
    this.takeoff = new Int32Array(index.clips.length).fill(-1);
    const nj = this.nq - 7;
    this.off = {
      pos: new Float64Array(3),
      rot: new Float64Array(3),
      joints: new Float64Array(nj),
      vpos: new Float64Array(3),
      vrot: new Float64Array(3),
      vjoints: new Float64Array(nj),
    };
    this.tmpA = new Float64Array(this.nq);
    this.tmpB = new Float64Array(this.nq);
    this.tmpC = new Float64Array(this.nq);
    this.buildFeatures(feet);
  }

  private raw(g: number): Float32Array {
    return this.frames.subarray(g * this.nq, (g + 1) * this.nq);
  }

  private buildFeatures(feet: FootKinematics): void {
    const nq = this.nq;
    const fps = this.index.fps;
    const q = new Float64Array(nq);
    const total = this.frames.length / nq;
    const footPos = new Float64Array(total * 6);
    const f6 = new Float64Array(6);
    for (let g = 0; g < total; g++) {
      q.set(this.raw(g));
      feet(q, f6);
      footPos.set(f6, g * 6);
    }
    const local = [0, 0, 0];
    this.index.clips.forEach((c, ci) => {
      if (!c.tags.includes('jump')) return;
      for (let i = 1; i + 1 < c.frames; i++) {
        const vz = ((this.raw(c.start + i + 1)[2]! - this.raw(c.start + i - 1)[2]!) * fps) / 2;
        if (vz > 1.0) {
          this.takeoff[ci] = i;
          break;
        }
      }
    });
    const looped = new Set(this.index.clips.filter((c) => c.tags.includes('loop')).map((c) => c.name.replace(/_loop$/, '')));
    this.index.clips.forEach((c, ci) => {
      // A clip whose cycle exists as a seamless loop only adds near-duplicate candidates.
      const searchable = !looped.has(c.name);
      for (let i = 0; i < c.frames; i++) {
        const g = c.start + i;
        this.clipOf[g] = ci;
        // Candidates must leave runway to play a while after being picked.
        this.valid[g] = searchable && i + HORIZON + RUNWAY < c.frames && i >= 1 ? 1 : 0;
        const r = this.raw(g);
        const h = headingOf(r.subarray(3, 7));
        const inv = qyaw(-h);
        const F = this.features.subarray(g * NF, (g + 1) * NF);
        TRAJ.forEach((k, j) => {
          const o = this.raw(c.start + Math.min(i + k, c.frames - 1));
          qrot(inv, [o[0]! - r[0]!, o[1]! - r[1]!, 0], local);
          F[j * 2] = local[0]!;
          F[j * 2 + 1] = local[1]!;
          const dh = headingOf(o.subarray(3, 7)) - h;
          F[6 + j * 2] = Math.cos(dh);
          F[6 + j * 2 + 1] = Math.sin(dh);
        });
        const prev = c.start + Math.max(i - 1, 0);
        const next = c.start + Math.min(i + 1, c.frames - 1);
        const span = (next - prev) / fps || 1 / fps;
        for (let s = 0; s < 2; s++) {
          const p = footPos.subarray(g * 6 + s * 3, g * 6 + s * 3 + 3);
          qrot(inv, [p[0]! - r[0]!, p[1]! - r[1]!, p[2]!], local);
          F.set(local, 12 + s * 3);
          const a = footPos.subarray(prev * 6 + s * 3);
          const b = footPos.subarray(next * 6 + s * 3);
          qrot(inv, [(b[0]! - a[0]!) / span, (b[1]! - a[1]!) / span, (b[2]! - a[2]!) / span], local);
          F.set(local, 18 + s * 3);
        }
        const ra = this.raw(prev);
        const rb = this.raw(next);
        qrot(inv, [(rb[0]! - ra[0]!) / span, (rb[1]! - ra[1]!) / span, (rb[2]! - ra[2]!) / span], local);
        F.set(local, 24);
      }
    });
    // Normalize each group by its own standard deviation so no group dominates by units.
    for (const [a, b, w] of GROUPS) {
      let n = 0, sum = 0, sq = 0;
      for (let g = 0; g < total; g++)
        for (let k = a; k < b; k++) {
          const v = this.features[g * NF + k]!;
          sum += v;
          sq += v * v;
          n++;
        }
      const std = Math.sqrt(Math.max(sq / n - (sum / n) ** 2, 1e-8));
      for (let k = a; k < b; k++) {
        this.scale[k] = 1 / std;
        this.weight[k] = w;
      }
    }
  }

  /** Start playing a clip (by name) at frame `frame`, anchored at a ground position and heading. */
  start(name: string, frame: number, x: number, y: number, heading: number): void {
    const ci = Math.max(0, this.index.clips.findIndex((c) => c.name === name));
    this.anchor(ci, frame, x, y, heading);
    for (const v of Object.values(this.off)) (v as Float64Array).fill(0);
    this.sinceSwitch = 10;
  }

  private anchor(ci: number, frame: number, x: number, y: number, heading: number): void {
    const c = this.index.clips[ci]!;
    const r = this.raw(c.start + frame);
    this.yaw = wrapAngle(heading - headingOf(r.subarray(3, 7)));
    const p = qrot(qyaw(this.yaw), [r[0]!, r[1]!, 0]);
    this.tx = x - p[0]!;
    this.ty = y - p[1]!;
    this.clip = ci;
    this.frame = frame;
    this.current = `${c.name} · ${c.desc}`;
  }

  /** Clip pose at fractional frame, aligned to world (no offsets). */
  private aligned(ci: number, frame: number, out: Float64Array): void {
    const c = this.index.clips[ci]!;
    const f = Math.min(Math.max(frame, 0), c.frames - 1);
    const i = Math.floor(f);
    const j = Math.min(i + 1, c.frames - 1);
    const a = f - i;
    const A = this.raw(c.start + i);
    const B = this.raw(c.start + j);
    const nq = this.nq;
    for (let k = 0; k < nq; k++) out[k] = A[k]! + (B[k]! - A[k]!) * a;
    // Quaternion: flip B into A's hemisphere before blending.
    if (A[3]! * B[3]! + A[4]! * B[4]! + A[5]! * B[5]! + A[6]! * B[6]! < 0)
      for (let k = 3; k < 7; k++) out[k] = A[k]! * (1 - a) - B[k]! * a;
    qnormalize(out.subarray(3, 7));
    const rz = qyaw(this.yaw);
    const p = qrot(rz, [out[0]!, out[1]!, 0]);
    out[0] = p[0]! + this.tx;
    out[1] = p[1]! + this.ty;
    out[2] = out[2]! + this.groundAt(out[0]!, out[1]!);
    out.set(qmul(rz, out.subarray(3, 7)), 3);
  }

  /** Reference pose `t` seconds after the current control time: aligned clip plus decaying switch offsets. */
  sample(t: number, out: Float64Array): void {
    this.aligned(this.clip, this.frame + t * this.index.fps, out);
    const s = this.sinceSwitch + t;
    if (s > 8 * this.blendHalflife) return;
    const y = (2 * Math.LN2) / this.blendHalflife;
    const e = Math.exp(-y * s);
    const o = this.off;
    const dec = (x0: number, v0: number): number => e * (x0 + (v0 + y * x0) * s);
    for (let k = 0; k < 3; k++) out[k] = out[k]! + dec(o.pos[k]!, o.vpos[k]!);
    const rv = [dec(o.rot[0]!, o.vrot[0]!), dec(o.rot[1]!, o.vrot[1]!), dec(o.rot[2]!, o.vrot[2]!)];
    const rq = qmul(qexp(rv), out.subarray(3, 7));
    qnormalize(rq);
    out.set(rq, 3);
    for (let k = 7; k < this.nq; k++) out[k] = out[k]! + dec(o.joints[k - 7]!, o.vjoints[k - 7]!);
  }

  /**
   * Advance one control step and maybe switch clips.
   * `simRoot` is the simulated hips (x, y, heading) used to re-anchor new clips.
   */
  advance(dt: number, raw: MotionIntent, simRoot: { x: number; y: number; heading: number }): void {
    // A body can only change speed so fast: ramp the requested velocity (walk -> jog -> run).
    const ax = raw.vx - this.vx, ay = raw.vy - this.vy;
    const dv = Math.hypot(ax, ay);
    const maxDv = this.maxAccel * dt;
    const k = dv > maxDv ? maxDv / dv : 1;
    this.vx += ax * k;
    this.vy += ay * k;
    const intent: MotionIntent = { ...raw, vx: this.vx, vy: this.vy };
    this.frame += dt * this.index.fps;
    this.sinceSwitch += dt;
    const c = this.index.clips[this.clip]!;
    const ended = Math.round(this.frame) + TRACKER_LOOKAHEAD >= c.frames;
    this.followBody(dt, simRoot);
    const locked = this.frame < this.lockedUntil && !ended;
    this.stepsToSearch--;
    if (locked) return;
    if (intent.jump || ended || this.stepsToSearch <= 0) {
      this.stepsToSearch = this.searchEvery;
      this.search(intent, simRoot, ended);
    }
  }

  /** Body-to-reference leash: drift continuously toward the simulated body, hard-limited to `maxDrift`. */
  private followBody(dt: number, simRoot: { x: number; y: number; heading: number }): void {
    const r = this.tmpA;
    this.sample(0, r);
    const dx = simRoot.x - r[0]!;
    const dy = simRoot.y - r[1]!;
    const dist = Math.hypot(dx, dy);
    const k = 1 - Math.exp(-dt / this.followTime);
    let sx = dx * k, sy = dy * k;
    if (dist - Math.hypot(sx, sy) > this.maxDrift) {
      const excess = dist - this.maxDrift;
      sx = (dx / dist) * excess;
      sy = (dy / dist) * excess;
    }
    // Shift the clip anchor; rotate about the current reference root so the pose itself is unchanged.
    const dyaw = wrapAngle(simRoot.heading - headingOf(r.subarray(3, 7))) * k;
    const c = Math.cos(dyaw), s = Math.sin(dyaw);
    const ox = this.tx - r[0]!, oy = this.ty - r[1]!;
    this.tx = r[0]! + c * ox - s * oy + sx;
    this.ty = r[1]! + s * ox + c * oy + sy;
    this.yaw = wrapAngle(this.yaw + dyaw);
  }

  private search(intent: MotionIntent, simRoot: { x: number; y: number; heading: number }, force: boolean): void {
    const fps = this.index.fps;
    const cur = this.index.clips[this.clip]!;
    const gNow = cur.start + Math.min(Math.round(this.frame), cur.frames - 1);
    // Query: current pose features + the trajectory the player asks for.
    const Q = this.query;
    Q.set(this.features.subarray(gNow * NF, (gNow + 1) * NF));
    const stream = this.tmpA;
    this.sample(0, stream);
    const h = headingOf(stream.subarray(3, 7));
    const inv = qyaw(-h);
    // Current ground velocity of the reference (world).
    this.sample(-1 / fps, this.tmpB);
    this.sample(1 / fps, this.tmpC);
    let vx = ((this.tmpC[0]! - this.tmpB[0]!) * fps) / 2;
    let vy = ((this.tmpC[1]! - this.tmpB[1]!) * fps) / 2;
    let px = 0, py = 0;
    let face = h;
    const kv = (2 * Math.LN2) / VEL_HALFLIFE;
    const kf = (2 * Math.LN2) / FACE_HALFLIFE;
    const step = 1 / fps;
    const local = [0, 0, 0];
    let j = 0;
    for (let f = 1; f <= HORIZON; f++) {
      const a = 1 - Math.exp(-kv * step);
      vx += (intent.vx - vx) * a;
      vy += (intent.vy - vy) * a;
      px += vx * step;
      py += vy * step;
      face += wrapAngle(intent.facing - face) * (1 - Math.exp(-kf * step));
      if (f === TRAJ[j]) {
        qrot(inv, [px, py, 0], local);
        Q[j * 2] = local[0]!;
        Q[j * 2 + 1] = local[1]!;
        Q[6 + j * 2] = Math.cos(face - h);
        Q[6 + j * 2 + 1] = Math.sin(face - h);
        j++;
      }
    }
    const jumpOnly = intent.jump;
    let best = -1;
    let bestCost = Infinity;
    const total = this.valid.length;
    for (let g = 0; g < total; g++) {
      if (!this.valid[g]) continue;
      const clip = this.index.clips[this.clipOf[g]!]!;
      const isJump = clip.tags.includes('jump');
      if (jumpOnly !== isJump) continue;
      if (jumpOnly) {
        // Enter shortly before take-off so the jump answers the key press, not a second later.
        const before = this.takeoff[this.clipOf[g]!]! - (g - clip.start);
        if (before < 4 || before > 14) continue;
      }
      const F = this.features.subarray(g * NF, (g + 1) * NF);
      let cost = 0;
      for (let k = 0; k < NF; k++) {
        const d = (F[k]! - Q[k]!) * this.scale[k]!;
        cost += this.weight[k]! * d * d;
        if (cost >= bestCost) break;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = g;
      }
    }
    if (best < 0) return;
    const bestClip = this.clipOf[best]!;
    const bestFrame = best - this.index.clips[bestClip]!.start;
    if (!force && !jumpOnly) {
      // Keep playing when the natural continuation is about as good.
      let curCost = 0;
      const F = this.features.subarray(gNow * NF, (gNow + 1) * NF);
      for (let k = 0; k < NF; k++) {
        const d = (F[k]! - Q[k]!) * this.scale[k]!;
        curCost += this.weight[k]! * d * d;
      }
      if (this.valid[gNow] && curCost <= bestCost + this.switchMargin) return;
      if (bestClip === this.clip && Math.abs(bestFrame - this.frame) < 8) return;
    }
    this.switchTo(bestClip, bestFrame, simRoot);
    if (jumpOnly) this.lockedUntil = this.index.clips[bestClip]!.frames - TRACKER_LOOKAHEAD - 4;
    else this.lockedUntil = -1;
  }

  /** Jump to a new clip frame with inertialization: offsets start at (old - new) and decay to zero. */
  private switchTo(ci: number, frame: number, simRoot: { x: number; y: number; heading: number }): void {
    const fps = this.index.fps;
    const h = 1 / fps;
    const nq = this.nq;
    const o0 = new Float64Array(nq), o1 = new Float64Array(nq), oP = new Float64Array(nq);
    this.sample(-h, oP);
    this.sample(0, o0);
    this.sample(h, o1);
    if (this.anchorToSim) this.anchor(ci, frame, simRoot.x, simRoot.y, simRoot.heading);
    else this.anchor(ci, frame, o0[0]!, o0[1]!, headingOf(o0.subarray(3, 7)));
    this.sinceSwitch = 0;
    for (const v of Object.values(this.off)) (v as Float64Array).fill(0);
    const n0 = new Float64Array(nq), n1 = new Float64Array(nq), nP = new Float64Array(nq);
    this.aligned(ci, frame - 1, nP);
    this.aligned(ci, frame, n0);
    this.aligned(ci, frame + 1, n1);
    const o = this.off;
    for (let k = 0; k < 3; k++) {
      o.pos[k] = o0[k]! - n0[k]!;
      o.vpos[k] = (o1[k]! - oP[k]! - (n1[k]! - nP[k]!)) / (2 * h);
    }
    // Root rotation offset as a world-frame rotation vector: old = exp(r) * new.
    const dq = qmul(o0.subarray(3, 7), qconj(n0.subarray(3, 7)));
    qlogDiff([1, 0, 0, 0], dq, o.rot);
    const dq1 = qmul(o1.subarray(3, 7), qconj(n1.subarray(3, 7)));
    const dqP = qmul(oP.subarray(3, 7), qconj(nP.subarray(3, 7)));
    const r1 = [0, 0, 0], rP = [0, 0, 0];
    qlogDiff([1, 0, 0, 0], dq1, r1);
    qlogDiff([1, 0, 0, 0], dqP, rP);
    for (let k = 0; k < 3; k++) o.vrot[k] = (r1[k]! - rP[k]!) / (2 * h);
    for (let k = 7; k < nq; k++) {
      o.joints[k - 7] = o0[k]! - n0[k]!;
      o.vjoints[k - 7] = (o1[k]! - oP[k]! - (n1[k]! - nP[k]!)) / (2 * h);
    }
    if (!this.velocityOffsets) for (const v of [o.vpos, o.vrot, o.vjoints]) v.fill(0);
  }
}
