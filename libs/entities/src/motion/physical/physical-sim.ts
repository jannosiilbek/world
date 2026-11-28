/* eslint-disable @typescript-eslint/no-non-null-assertion -- dense typed-array math; indices are in range by construction */
import type { MainModule, MjData, MjModel } from '@mujoco/mujoco';
import { qlogDiff } from './quat';

/** Sidecar of the exported ProtoMotions tracker (written by our export script from unified_pipeline.yaml). */
export interface TrackerSpec {
  readonly control_dt: number;
  readonly decimation: number;
  readonly physics_dt: number;
  /** Future reference frames, in control steps ahead. */
  readonly future_steps: readonly number[];
  readonly joint_names: readonly string[];
  readonly body_names: readonly string[];
  readonly anchor: number;
}

/** Runs the policy graph. Input tensors are flat float32 arrays in the graph's own names. */
export type PolicyRunner = (feeds: Readonly<Record<string, Float32Array>>) => Promise<Float32Array>;

/** Anything that can say where every joint of the reference body should be `t` seconds from now. */
export interface ReferenceSource {
  sample(t: number, out: Float64Array): void;
}

/** Shapes of every graph input, so the runner can build tensors. */
export function policyInputDims(spec: TrackerSpec): Record<string, number[]> {
  const nb = spec.body_names.length;
  const nf = spec.future_steps.length;
  return {
    current_ground_heights: [1],
    current_rigid_body_pos: [1, nb, 3],
    current_rigid_body_rot: [1, nb, 4],
    current_rigid_body_vel: [1, nb, 3],
    current_rigid_body_ang_vel: [1, nb, 3],
    mimic_future_pos: [1, nf, nb, 3],
    mimic_future_rot: [1, nf, nb, 4],
    mimic_future_vel: [1, nf, nb, 3],
    mimic_future_ang_vel: [1, nf, nb, 3],
  };
}

/**
 * A physically simulated human: MuJoCo body with 52 position-controlled hinges, driven at 30 Hz by NVIDIA's
 * ProtoMotions anatomical-SOMA motion tracker (an RL policy) toward a reference motion. Physics runs at 960 Hz.
 * Nothing here is animated: gravity, contacts and motor limits decide where every limb ends up.
 */
export class PhysicalHumanSim {
  readonly model: MjModel;
  readonly data: MjData;
  readonly nb: number;
  private readonly scratch: MjData;
  private readonly feeds: Record<string, Float32Array>;
  private readonly q: Float64Array[];
  private readonly ground: () => number;
  /** Ground height (m) under the anchor body; flat floor by default. */
  groundHeight: (x: number, y: number) => number = () => 0;
  /** Wall-clock cost of the last control step's physics and policy, ms. */
  lastPhysicsMs = 0;
  lastPolicyMs = 0;

  constructor(
    private readonly mj: MainModule,
    xml: string,
    readonly spec: TrackerSpec,
    private readonly policy: PolicyRunner,
  ) {
    this.model = mj.MjModel.from_xml_string(xml);
    this.model.opt.timestep = spec.physics_dt;
    this.data = new mj.MjData(this.model);
    this.scratch = new mj.MjData(this.model);
    this.nb = spec.body_names.length;
    const dims = policyInputDims(spec);
    this.feeds = Object.fromEntries(Object.entries(dims).map(([k, d]) => [k, new Float32Array(d.reduce((a, b) => a * b, 1))]));
    this.q = [0, 1, 2].map(() => new Float64Array(this.model.nq));
    this.ground = () => {
      const a = (this.spec.anchor + 1) * 3;
      const xp = this.data.xpos as Float64Array;
      return this.groundHeight(xp[a]!, xp[a + 1]!);
    };
  }

  /** Teleport to a pose (qpos layout: root xyz, root quat wxyz, 52 hinge angles) with the given velocities. */
  reset(qpos: ArrayLike<number>, qvel?: ArrayLike<number>): void {
    const d = this.data;
    (d.qpos as Float64Array).set(qpos);
    const v = d.qvel as Float64Array;
    if (qvel) v.set(qvel);
    else v.fill(0);
    (d.ctrl as Float64Array).set((d.qpos as Float64Array).subarray(7));
    (d.xfrc_applied as Float64Array).fill(0);
    this.mj.mj_forward(this.model, d);
  }

  /** Teleport onto the reference's current pose, moving with the reference's velocity. */
  resetTo(ref: ReferenceSource): void {
    this.referenceState(ref, 0, this.spec.control_dt);
    this.reset(this.scratch.qpos as Float64Array, this.scratch.qvel as Float64Array);
  }

  /** One control step (1/30 s): observe, run the policy, then integrate 32 physics substeps. */
  async control(ref: ReferenceSource): Promise<void> {
    const f = this.feeds;
    this.readBodies(this.data, f['current_rigid_body_pos']!, f['current_rigid_body_rot']!, f['current_rigid_body_vel']!, f['current_rigid_body_ang_vel']!, 0);
    f['current_ground_heights']![0] = this.ground();
    const dt = this.spec.control_dt;
    const nb = this.nb;
    this.spec.future_steps.forEach((k, j) => {
      this.referenceState(ref, k * dt, dt);
      this.readBodies(this.scratch, f['mimic_future_pos']!, f['mimic_future_rot']!, f['mimic_future_vel']!, f['mimic_future_ang_vel']!, j * nb);
    });
    const t0 = performance.now();
    const targets = await this.policy(f);
    const t1 = performance.now();
    (this.data.ctrl as Float64Array).set(targets);
    for (let i = 0; i < this.spec.decimation; i++) this.mj.mj_step(this.model, this.data);
    this.mj.mj_forward(this.model, this.data);
    this.lastPolicyMs = t1 - t0;
    this.lastPhysicsMs = performance.now() - t1;
  }

  /** Reference pose and velocity at time t into the scratch data (central differences, like the training data). */
  private referenceState(ref: ReferenceSource, t: number, h: number): void {
    const [a, b, c] = this.q as [Float64Array, Float64Array, Float64Array];
    ref.sample(t - h, a);
    ref.sample(t, b);
    ref.sample(t + h, c);
    const s = this.scratch;
    (s.qpos as Float64Array).set(b);
    const v = s.qvel as Float64Array;
    const inv = 1 / (2 * h);
    for (let i = 0; i < 3; i++) v[i] = (c[i]! - a[i]!) * inv;
    // Free-joint angular velocity is in the body's local frame.
    const w = [0, 0, 0];
    qlogDiff(a.subarray(3, 7), c.subarray(3, 7), w);
    v[3] = w[0]! * inv;
    v[4] = w[1]! * inv;
    v[5] = w[2]! * inv;
    for (let i = 7; i < this.model.nq; i++) v[i - 1] = (c[i]! - a[i]!) * inv;
    this.mj.mj_kinematics(this.model, s);
    this.mj.mj_comPos(this.model, s);
    this.mj.mj_comVel(this.model, s);
  }

  /** Body link-frame states in world frame: positions, xyzw quaternions, velocities of the link origin. */
  private readBodies(d: MjData, pos: Float32Array, rot: Float32Array, vel: Float32Array, ang: Float32Array, offset: number): void {
    const xpos = d.xpos as Float64Array;
    const xquat = d.xquat as Float64Array;
    const cvel = d.cvel as Float64Array;
    const com = d.subtree_com as Float64Array;
    const cx = com[3]!, cy = com[4]!, cz = com[5]!; // subtree COM of the root body (id 1)
    for (let i = 0; i < this.nb; i++) {
      const b = i + 1;
      const o = (offset + i) * 3;
      const r = (offset + i) * 4;
      const px = xpos[b * 3]!, py = xpos[b * 3 + 1]!, pz = xpos[b * 3 + 2]!;
      pos[o] = px;
      pos[o + 1] = py;
      pos[o + 2] = pz;
      rot[r] = xquat[b * 4 + 1]!;
      rot[r + 1] = xquat[b * 4 + 2]!;
      rot[r + 2] = xquat[b * 4 + 3]!;
      rot[r + 3] = xquat[b * 4]!;
      const wx = cvel[b * 6]!, wy = cvel[b * 6 + 1]!, wz = cvel[b * 6 + 2]!;
      const dx = px - cx, dy = py - cy, dz = pz - cz;
      ang[o] = wx;
      ang[o + 1] = wy;
      ang[o + 2] = wz;
      vel[o] = cvel[b * 6 + 3]! + wy * dz - wz * dy;
      vel[o + 1] = cvel[b * 6 + 4]! + wz * dx - wx * dz;
      vel[o + 2] = cvel[b * 6 + 5]! + wx * dy - wy * dx;
    }
  }

  /** Motors off for 1/30 s: only joint damping resists, so the body collapses like a ragdoll. */
  stepLimp(): void {
    const ctrl = this.data.ctrl as Float64Array;
    for (let i = 0; i < this.spec.decimation; i++) {
      ctrl.set((this.data.qpos as Float64Array).subarray(7));
      this.mj.mj_step(this.model, this.data);
    }
    this.mj.mj_forward(this.model, this.data);
  }

  /** Push a body with a world-frame force (N) until cleared; index in the tracker's body order. */
  setForce(body: number, fx: number, fy: number, fz: number): void {
    const x = this.data.xfrc_applied as Float64Array;
    x.set([fx, fy, fz, 0, 0, 0], (body + 1) * 6);
  }

  clearForces(): void {
    (this.data.xfrc_applied as Float64Array).fill(0);
  }

  dispose(): void {
    this.scratch.delete();
    this.data.delete();
    this.model.delete();
  }
}
