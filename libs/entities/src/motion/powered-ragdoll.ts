import type { useRapier } from '@react-three/rapier';
import { Quaternion, Vector3, type Object3D } from 'three';

type Rapier = ReturnType<typeof useRapier>['rapier'];
type World = ReturnType<typeof useRapier>['world'];
type Body = ReturnType<World['createRigidBody']>;

/** Collision group bits. Ragdoll parts ignore each other and their own character capsule. */
export const GROUP_RAGDOLL = 0x0002;
export const GROUP_CHARACTER = 0x0004;
const groups = (membership: number, filter: number): number =>
  ((membership & 0xffff) << 16) | (filter & 0xffff);
export const CHARACTER_COLLISION_GROUPS = groups(GROUP_CHARACTER, 0xffff);
const PART_COLLISION_GROUPS = groups(GROUP_RAGDOLL, 0xffff & ~(GROUP_RAGDOLL | GROUP_CHARACTER));

interface PartSpec {
  readonly bone: string;
  /** Bone whose origin ends this segment. */
  readonly end: string;
  readonly parent: string | null;
  readonly radius: number;
  /** kg; parts sum to ~73 kg. */
  readonly mass: number;
}

const m = (n: string): string => `mixamorig${n}`;
/** Mixamo body plan: 15 capsules, root first, parents before children. */
const MIXAMO_PARTS: readonly PartSpec[] = [
  { bone: m('Hips'), end: m('Spine'), parent: null, radius: 0.13, mass: 11 },
  { bone: m('Spine'), end: m('Spine2'), parent: m('Hips'), radius: 0.13, mass: 10 },
  { bone: m('Spine2'), end: m('Neck'), parent: m('Spine'), radius: 0.15, mass: 15 },
  { bone: m('Head'), end: m('HeadTop_End'), parent: m('Spine2'), radius: 0.1, mass: 5 },
  { bone: m('LeftArm'), end: m('LeftForeArm'), parent: m('Spine2'), radius: 0.055, mass: 2.5 },
  { bone: m('LeftForeArm'), end: m('LeftHand'), parent: m('LeftArm'), radius: 0.045, mass: 1.8 },
  { bone: m('RightArm'), end: m('RightForeArm'), parent: m('Spine2'), radius: 0.055, mass: 2.5 },
  { bone: m('RightForeArm'), end: m('RightHand'), parent: m('RightArm'), radius: 0.045, mass: 1.8 },
  { bone: m('LeftUpLeg'), end: m('LeftLeg'), parent: m('Hips'), radius: 0.08, mass: 7 },
  { bone: m('LeftLeg'), end: m('LeftFoot'), parent: m('LeftUpLeg'), radius: 0.06, mass: 3.5 },
  { bone: m('LeftFoot'), end: m('LeftToe_End'), parent: m('LeftLeg'), radius: 0.045, mass: 1.2 },
  { bone: m('RightUpLeg'), end: m('RightLeg'), parent: m('Hips'), radius: 0.08, mass: 7 },
  { bone: m('RightLeg'), end: m('RightFoot'), parent: m('RightUpLeg'), radius: 0.06, mass: 3.5 },
  { bone: m('RightFoot'), end: m('RightToe_End'), parent: m('RightLeg'), radius: 0.045, mass: 1.2 },
];

export interface RagdollTuning {
  /** Fraction of the rotation error removed per physics step at full strength (0..1). */
  readonly angularGain: number;
  /** Same for position; keeps the body standing where the animation is. */
  readonly linearGain: number;
  /** Seconds to regain full strength after a shove or going limp. */
  readonly recoverTime: number;
  /** Strength right after a shove (0 = limp, 1 = unaffected). */
  readonly shoveStrength: number;
  readonly limpTime: number;
}
export const DEFAULT_RAGDOLL: RagdollTuning = {
  angularGain: 0.45,
  linearGain: 0.35,
  recoverTime: 1.2,
  shoveStrength: 0.08,
  limpTime: 2.5,
};

interface Part {
  readonly spec: PartSpec;
  readonly bone: Object3D;
  readonly body: Body;
  readonly targetPos: Vector3;
  readonly targetRot: Quaternion;
}

const _p = new Vector3();
const _q = new Quaternion();
const _e = new Quaternion();
const _d = new Vector3();
const _parentQ = new Quaternion();
const _y = new Vector3(0, 1, 0);

/**
 * A powered ragdoll: one dynamic Rapier body per limb segment, joined by ball joints, each driven every
 * physics step toward the animated pose with velocity motors. Full strength looks like the animation;
 * lower strength lets impacts, shoves and gravity act on the body, then it recovers.
 */
export class PoweredRagdoll {
  readonly tuning: RagdollTuning;
  private readonly parts: Part[] = [];
  private strength = 1;
  private limpLeft = 0;
  private hasTargets = false;

  constructor(
    rapier: Rapier,
    private readonly world: World,
    root: Object3D,
    ownerData: Record<string, unknown>,
    tuning: Partial<RagdollTuning> = {},
  ) {
    this.tuning = { ...DEFAULT_RAGDOLL, ...tuning };
    root.updateMatrixWorld(true);
    const byBone = new Map<string, Part>();
    for (const spec of MIXAMO_PARTS) {
      const bone = root.getObjectByName(spec.bone);
      const end = root.getObjectByName(spec.end);
      if (!bone || !end) throw new Error(`PoweredRagdoll: bone ${spec.bone} or ${spec.end} missing`);
      const pos = bone.getWorldPosition(new Vector3());
      const rot = bone.getWorldQuaternion(new Quaternion());
      const endPos = end.getWorldPosition(new Vector3());
      // Segment in the bone's (= body's) local frame.
      const local = endPos.sub(pos).applyQuaternion(rot.clone().invert());
      const len = Math.max(local.length(), 0.02);
      const half = Math.max(len / 2 - spec.radius, 0.01);
      const align = new Quaternion().setFromUnitVectors(_y, local.clone().normalize());

      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation({ x: rot.x, y: rot.y, z: rot.z, w: rot.w })
          .setLinearDamping(0.2)
          .setAngularDamping(1.5)
          .setUserData(ownerData),
      );
      world.createCollider(
        rapier.ColliderDesc.capsule(half, spec.radius)
          .setTranslation(local.x / 2, local.y / 2, local.z / 2)
          .setRotation({ x: align.x, y: align.y, z: align.z, w: align.w })
          .setMass(spec.mass)
          .setFriction(0.9)
          .setCollisionGroups(PART_COLLISION_GROUPS),
        body,
      );
      const part: Part = { spec, bone, body, targetPos: pos.clone(), targetRot: rot.clone() };
      if (spec.parent) {
        const parent = byBone.get(spec.parent);
        if (!parent) throw new Error(`PoweredRagdoll: parent ${spec.parent} must come first`);
        const pt = parent.body.translation();
        const pr = parent.body.rotation();
        _q.set(pr.x, pr.y, pr.z, pr.w).invert();
        const anchor = pos
          .clone()
          .sub(_p.set(pt.x, pt.y, pt.z))
          .applyQuaternion(_q);
        world.createImpulseJoint(
          rapier.JointData.spherical({ x: anchor.x, y: anchor.y, z: anchor.z }, { x: 0, y: 0, z: 0 }),
          parent.body,
          body,
          true,
        );
      }
      byBone.set(spec.bone, part);
      this.parts.push(part);
    }
  }

  /** Current motor strength 0..1 (for UI). */
  get power(): number {
    return this.strength;
  }

  /** Record the animated pose the motors should track (call after animation + IK, before writePose). */
  captureTargets(): void {
    for (const p of this.parts) {
      p.bone.getWorldPosition(p.targetPos);
      p.bone.getWorldQuaternion(p.targetRot);
    }
    this.hasTargets = true;
  }

  /** Drive every body toward its target. Call once per physics step. */
  step(dt: number): void {
    if (!this.hasTargets || dt <= 0) return;
    const t = this.tuning;
    if (this.limpLeft > 0) {
      this.limpLeft -= dt;
      this.strength = 0;
    } else {
      this.strength = Math.min(1, this.strength + dt / t.recoverTime);
    }
    // Ease in: weak motors stay weak until most of the recovery is done.
    const s = this.strength * this.strength;
    if (s <= 0) return;
    for (const p of this.parts) {
      const b = p.body;
      const r = b.rotation();
      _q.set(r.x, r.y, r.z, r.w);
      _e.copy(p.targetRot).multiply(_q.invert());
      if (_e.w < 0) _e.set(-_e.x, -_e.y, -_e.z, -_e.w);
      const angle = 2 * Math.acos(Math.min(1, _e.w));
      const sin = Math.sqrt(Math.max(1 - _e.w * _e.w, 0));
      const k = sin > 1e-6 ? (angle / sin) * (t.angularGain / dt) : 0;
      const w = b.angvel();
      b.setAngvel(
        { x: w.x + (_e.x * k - w.x) * s, y: w.y + (_e.y * k - w.y) * s, z: w.z + (_e.z * k - w.z) * s },
        true,
      );
      const tr = b.translation();
      _d.copy(p.targetPos)
        .sub(_p.set(tr.x, tr.y, tr.z))
        .multiplyScalar(t.linearGain / dt);
      const v = b.linvel();
      b.setLinvel({ x: v.x + (_d.x - v.x) * s, y: v.y + (_d.y - v.y) * s, z: v.z + (_d.z - v.z) * s }, true);
    }
  }

  /** Copy the simulated body pose onto the visible skeleton. */
  writePose(): void {
    for (const p of this.parts) {
      const r = p.body.rotation();
      _q.set(r.x, r.y, r.z, r.w);
      const bone = p.bone;
      if (!bone.parent) continue;
      if (!p.spec.parent) {
        const tr = p.body.translation();
        bone.position.copy(bone.parent.worldToLocal(_p.set(tr.x, tr.y, tr.z)));
      }
      bone.parent.getWorldQuaternion(_parentQ);
      bone.quaternion.copy(_parentQ.invert().multiply(_q));
      bone.updateMatrixWorld(true);
    }
  }

  /** Push the upper body (world impulse, N·s) and let it stagger. */
  shove(dir: Vector3, impulse = 45): void {
    const chest = this.parts[2];
    if (!chest) return;
    _d.copy(dir).setY(0).normalize().multiplyScalar(impulse);
    chest.body.applyImpulse({ x: _d.x, y: impulse * 0.1, z: _d.z }, true);
    this.strength = Math.min(this.strength, this.tuning.shoveStrength);
  }

  /** Switch the motors off for a while: a full ragdoll fall, then it pulls itself back up. */
  goLimp(): void {
    this.limpLeft = this.tuning.limpTime;
    this.strength = 0;
  }

  dispose(): void {
    for (const p of this.parts) {
      if (this.world.getRigidBody(p.body.handle)) this.world.removeRigidBody(p.body);
    }
    this.parts.length = 0;
  }
}
