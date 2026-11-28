import { MathUtils, Quaternion, Vector3, type Object3D } from 'three';

/** Result of a downward ground probe. */
export interface GroundHit {
  readonly y: number;
  readonly normal: Vector3;
}
/** Casts straight down from (x, y, z) up to `maxDistance` (default 3 m); null when nothing is below within reach. */
export type GroundQuery = (x: number, y: number, z: number, maxDistance?: number) => GroundHit | null;

export interface FootIkTuning {
  /** Toe counts as planted below this world speed (m/s)… */
  readonly contactSpeed: number;
  /** …and below this height above the character's feet origin (m). */
  readonly contactHeight: number;
  /** A lock releases once the animated toe drifts this far from it (m). */
  readonly unlockRadius: number;
  /** Half-life (s) of the offset that hides lock/unlock switches (inertialization). */
  readonly blendHalflife: number;
  /** Pelvis may drop at most this much (m) to let the lower foot reach the ground. */
  readonly maxPelvisDrop: number;
  readonly pelvisHalflife: number;
  /** 0..1: how much a planted foot tilts to the ground normal. */
  readonly footTilt: number;
  /** Highest ground (m above the feet origin) a foot will step onto. */
  readonly maxStepUp: number;
}

export const DEFAULT_FOOT_IK: FootIkTuning = {
  contactSpeed: 0.6,
  contactHeight: 0.1,
  unlockRadius: 0.25,
  blendHalflife: 0.06,
  maxPelvisDrop: 0.4,
  pelvisHalflife: 0.08,
  footTilt: 0.7,
  maxStepUp: 0.45,
};

/** Bone names for one leg, resolved with getObjectByName. Defaults are Mixamo (as sanitized by GLTFLoader). */
export interface LegBones {
  readonly hip: string;
  readonly knee: string;
  readonly ankle: string;
  readonly toe: string;
}
export const MIXAMO_LEGS: readonly LegBones[] = [
  { hip: 'mixamorigLeftUpLeg', knee: 'mixamorigLeftLeg', ankle: 'mixamorigLeftFoot', toe: 'mixamorigLeftToeBase' },
  { hip: 'mixamorigRightUpLeg', knee: 'mixamorigRightLeg', ankle: 'mixamorigRightFoot', toe: 'mixamorigRightToeBase' },
];
export const MIXAMO_PELVIS = 'mixamorigHips';

const VOTES = 5;
const decay = (halflife: number, dt: number): number => Math.exp((-Math.LN2 * dt) / Math.max(halflife, 1e-5));
const clampUnit = (v: number): number => Math.min(1, Math.max(-1, v));

interface Leg {
  readonly hip: Object3D;
  readonly knee: Object3D;
  readonly ankle: Object3D;
  readonly toe: Object3D;
  readonly prevToe: Vector3;
  readonly lock: Vector3;
  readonly lockNormal: Vector3;
  /** Output = raw target + offset; offset decays to zero after every switch. */
  readonly offset: Vector3;
  readonly output: Vector3;
  readonly votes: boolean[];
  locked: boolean;
  initialized: boolean;
}

// Scratch objects (single-threaded, never held across calls).
const _a = new Vector3();
const _b = new Vector3();
const _c = new Vector3();
const _toe = new Vector3();
const _target = new Vector3();
const _rawTarget = new Vector3();
const _root = new Vector3();
const _ac = new Vector3();
const _ab = new Vector3();
const _ba = new Vector3();
const _bc = new Vector3();
const _at = new Vector3();
const _axis0 = new Vector3();
const _axis1 = new Vector3();
const _tmp = new Vector3();
const _up = new Vector3(0, 1, 0);
const _qa = new Quaternion();
const _qb = new Quaternion();
const _qInv = new Quaternion();
const _r0 = new Quaternion();
const _r1 = new Quaternion();
const _r2 = new Quaternion();
const _foot = new Quaternion();
const _tilt = new Quaternion();
const _parentQ = new Quaternion();

function setWorldQuaternion(o: Object3D, q: Quaternion): void {
  if (o.parent) {
    o.parent.getWorldQuaternion(_parentQ);
    o.quaternion.copy(_parentQ.invert().multiply(q));
  } else {
    o.quaternion.copy(q);
  }
}

/**
 * Analytic two-bone IK (D. Holden, "Inverse Kinematics and Foot Locking", MIT). Rotates hip and knee so the
 * ankle reaches `target`, keeping the knee in its current bend plane. `fallbackAxis` is used when the leg is
 * straight and the bend plane is undefined.
 */
export function solveTwoBone(hip: Object3D, knee: Object3D, ankle: Object3D, target: Vector3, fallbackAxis: Vector3): void {
  hip.getWorldPosition(_a);
  knee.getWorldPosition(_b);
  ankle.getWorldPosition(_c);
  const lab = _b.distanceTo(_a);
  const lcb = _b.distanceTo(_c);
  const eps = 0.01 * (lab + lcb);
  const lat = MathUtils.clamp(target.distanceTo(_a), eps, lab + lcb - eps);

  _ac.subVectors(_c, _a).normalize();
  _ab.subVectors(_b, _a).normalize();
  _ba.subVectors(_a, _b).normalize();
  _bc.subVectors(_c, _b).normalize();
  _at.subVectors(target, _a).normalize();

  const acAb0 = Math.acos(clampUnit(_ac.dot(_ab)));
  const baBc0 = Math.acos(clampUnit(_ba.dot(_bc)));
  const acAt0 = Math.acos(clampUnit(_ac.dot(_at)));
  const acAb1 = Math.acos(clampUnit((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat)));
  const baBc1 = Math.acos(clampUnit((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb)));

  _axis0.crossVectors(_ac, _ab);
  if (_axis0.lengthSq() < 1e-8) _axis0.copy(fallbackAxis);
  _axis0.normalize();
  _axis1.crossVectors(_ac, _at);
  const hasAxis1 = _axis1.lengthSq() > 1e-10;
  _axis1.normalize();

  hip.getWorldQuaternion(_qa);
  knee.getWorldQuaternion(_qb);

  _qInv.copy(_qa).invert();
  _r0.setFromAxisAngle(_tmp.copy(_axis0).applyQuaternion(_qInv), acAb1 - acAb0);
  if (hasAxis1) _r2.setFromAxisAngle(_tmp.copy(_axis1).applyQuaternion(_qInv), acAt0);
  else _r2.identity();
  _qInv.copy(_qb).invert();
  _r1.setFromAxisAngle(_tmp.copy(_axis0).applyQuaternion(_qInv), baBc1 - baBc0);

  hip.quaternion.multiply(_r0.multiply(_r2));
  knee.quaternion.multiply(_r1);
  hip.updateMatrixWorld(true);
}

/**
 * Post-process for an animated skeleton: plants feet where the clip says they are in contact (no sliding),
 * puts them on the real ground (rocks, slopes, crates) and drops the pelvis so the lower foot can reach.
 * Call every frame after the AnimationMixer has posed the skeleton.
 */
export class FootIk {
  readonly tuning: FootIkTuning;
  enabled = true;
  private readonly legs: Leg[];
  private readonly pelvis: Object3D;
  private pelvisDrop = 0;

  constructor(
    private readonly root: Object3D,
    tuning: Partial<FootIkTuning> = {},
    legs: readonly LegBones[] = MIXAMO_LEGS,
    pelvis: string = MIXAMO_PELVIS,
  ) {
    this.tuning = { ...DEFAULT_FOOT_IK, ...tuning };
    const find = (name: string): Object3D => {
      const o = root.getObjectByName(name);
      if (!o) throw new Error(`FootIk: bone "${name}" not found`);
      return o;
    };
    this.pelvis = find(pelvis);
    this.legs = legs.map((l) => ({
      hip: find(l.hip),
      knee: find(l.knee),
      ankle: find(l.ankle),
      toe: find(l.toe),
      prevToe: new Vector3(),
      lock: new Vector3(),
      lockNormal: new Vector3(0, 1, 0),
      offset: new Vector3(),
      output: new Vector3(),
      votes: [],
      locked: false,
      initialized: false,
    }));
  }

  /** True per leg while its foot is planted. */
  get contacts(): readonly boolean[] {
    return this.legs.map((l) => l.locked);
  }

  update(dt: number, ground: GroundQuery): void {
    if (!this.enabled || dt <= 0) {
      for (const leg of this.legs) leg.initialized = false;
      return;
    }
    const t = this.tuning;
    const dtc = Math.min(dt, 0.1);
    this.root.updateMatrixWorld(true);
    this.root.getWorldPosition(_root);
    const rootY = _root.y;
    // Only ground a leg can actually step on counts: ignore walls/crate sides and drops beyond reach.
    const probe = (x: number, z: number): GroundHit | null => {
      const g = ground(x, rootY + t.maxStepUp + 0.05, z);
      return g && g.y <= rootY + t.maxStepUp && g.y >= rootY - t.maxPelvisDrop && g.normal.y > 0.5 ? g : null;
    };
    // Character's right axis: the knee bend axis when the leg is straight.
    const right = new Vector3(1, 0, 0).applyQuaternion(this.root.getWorldQuaternion(_qa));

    // 1. Contact detection, locking and per-leg ankle targets (from the unmodified animation).
    let drop = 0;
    const animFeet: Quaternion[] = [];
    for (const leg of this.legs) {
      leg.toe.getWorldPosition(_toe);
      leg.ankle.getWorldPosition(_c);
      animFeet.push(leg.ankle.getWorldQuaternion(new Quaternion()));
      if (!leg.initialized) leg.prevToe.copy(_toe);

      const speed = Math.hypot(_toe.x - leg.prevToe.x, _toe.z - leg.prevToe.z) / dtc;
      leg.prevToe.copy(_toe);
      const raw = speed < t.contactSpeed && _toe.y - _root.y < t.contactHeight;
      leg.votes.push(raw);
      if (leg.votes.length > VOTES) leg.votes.shift();
      const yes = leg.votes.filter(Boolean).length;
      const contact = leg.locked ? yes * 2 > leg.votes.length : yes === leg.votes.length && leg.votes.length === VOTES;

      // Raw target: animated ankle, lifted/lowered onto the ground under it.
      const heightAboveFeet = _c.y - _root.y;
      const g = probe(_c.x, _c.z);
      _rawTarget.set(_c.x, (g ? g.y : _root.y) + heightAboveFeet, _c.z);

      const drift = Math.hypot(_toe.x - leg.lock.x, _toe.z - leg.lock.z);
      const wasLocked = leg.locked;
      if (contact && !leg.locked) {
        const gt = probe(_toe.x, _toe.z);
        leg.lock.set(_toe.x, gt ? gt.y : _root.y, _toe.z);
        leg.lockNormal.copy(gt ? gt.normal : _up);
        leg.locked = true;
      } else if (leg.locked && (!contact || drift > t.unlockRadius)) {
        leg.locked = false;
      }
      if (leg.locked) {
        // Shift the ankle so the toe stays exactly on the lock point.
        _rawTarget.x += leg.lock.x - _toe.x;
        _rawTarget.z += leg.lock.z - _toe.z;
        _rawTarget.y = leg.lock.y + heightAboveFeet;
      }

      if (!leg.initialized) {
        leg.offset.set(0, 0, 0);
        leg.initialized = true;
      } else if (wasLocked !== leg.locked) {
        // Inertialize the switch: keep the output where it was and let the difference decay.
        leg.offset.subVectors(leg.output, _rawTarget);
      }
      leg.offset.multiplyScalar(decay(t.blendHalflife, dtc));
      leg.output.copy(_rawTarget).add(leg.offset);
      drop = Math.min(drop, leg.output.y - _c.y);
    }

    // 2. Pelvis: lower the body when one foot must go below where the clip had it.
    const targetDrop = Math.max(-t.maxPelvisDrop, drop);
    this.pelvisDrop = targetDrop + (this.pelvisDrop - targetDrop) * decay(t.pelvisHalflife, dtc);
    if (this.pelvisDrop < -1e-4 && this.pelvis.parent) {
      this.pelvis.getWorldPosition(_tmp);
      _tmp.y += this.pelvisDrop;
      this.pelvis.position.copy(this.pelvis.parent.worldToLocal(_tmp));
      this.pelvis.updateMatrixWorld(true);
    }

    // 3. Leg IK, then restore the animated foot orientation (tilted to the ground while planted).
    this.legs.forEach((leg, i) => {
      _target.copy(leg.output);
      solveTwoBone(leg.hip, leg.knee, leg.ankle, _target, right);
      _foot.copy(animFeet[i] as Quaternion);
      if (leg.locked && t.footTilt > 0) {
        _tilt.setFromUnitVectors(_up, leg.lockNormal);
        _tilt.slerp(_qb.identity(), 1 - t.footTilt);
        _foot.premultiply(_tilt);
      }
      setWorldQuaternion(leg.ankle, _foot);
      leg.ankle.updateMatrixWorld(true);
    });
  }
}
