/* eslint-disable @typescript-eslint/no-non-null-assertion -- dense typed-array math; indices are in range by construction */
import { useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useLayoutEffect, useMemo } from 'react';
import { AnimationMixer, type Bone, type Object3D, Quaternion, Vector3 } from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';

/** Simulated (SOMA) body -> Mixamo bone. Parents come before children. */
export const SOMA_TO_MIXAMO: readonly (readonly [string, string])[] = [
  ['Hips', 'Hips'],
  ['Spine1', 'Spine'],
  ['Spine2', 'Spine1'],
  ['Chest', 'Spine2'],
  ['Neck1', 'Neck'],
  ['Head', 'Head'],
  ['LeftShoulder', 'LeftShoulder'],
  ['LeftArm', 'LeftArm'],
  ['LeftForeArm', 'LeftForeArm'],
  ['LeftHand', 'LeftHand'],
  ['RightShoulder', 'RightShoulder'],
  ['RightArm', 'RightArm'],
  ['RightForeArm', 'RightForeArm'],
  ['RightHand', 'RightHand'],
  ['LeftLeg', 'LeftUpLeg'],
  ['LeftShin', 'LeftLeg'],
  ['LeftFoot', 'LeftFoot'],
  ['LeftToeBase', 'LeftToeBase'],
  ['RightLeg', 'RightUpLeg'],
  ['RightShin', 'RightLeg'],
  ['RightFoot', 'RightFoot'],
  ['RightToeBase', 'RightToeBase'],
];

/** Interpolated simulated pose, MuJoCo world frame (Z up), quaternions w x y z. */
export interface SimPose {
  pos: Float32Array;
  quat: Float32Array;
}

/** MuJoCo world -> three world, as a rotation (the -90° about X that the capsule group also uses). */
const C = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
const C_INV = C.clone().invert();
const UP = new Vector3(0, 1, 0);

const stripPrefix = (n: string): string => n.replace(/^mixamorig\d*[:_]?/, '');

interface Link {
  readonly body: number;
  readonly bone: Bone;
  /** World rotation of this bone in the calibration T-pose (character facing +X). */
  readonly tpose: Quaternion;
  /** Index of the parent link, or -1 when the parent is a static node. */
  readonly parent: number;
}

const _q = new Quaternion();
const _d = new Quaternion();
const _v = new Vector3();
const _a = new Vector3();
const _b = new Vector3();
const _t = new Vector3();

/**
 * Skinned human driven by the simulated body: each mapped bone takes its simulated body's rotation change from the
 * T-pose (world-space delta), the mesh is scaled to the simulated leg length, the hips follow the simulated pelvis
 * and a two-bone IK puts each ankle exactly on the simulated ankle, so the skin's feet stand where physics put them.
 */
export function PhysicalSkin({
  url,
  bodyNames,
  rest,
  pose,
  tposeClip = 'TPose',
}: {
  readonly url: string;
  readonly bodyNames: readonly string[];
  readonly rest: readonly number[];
  /** Called every frame to fill the current interpolated pose; false when none is available yet. */
  readonly pose: (out: SimPose) => boolean;
  readonly tposeClip?: string;
}) {
  const { scene, animations } = useGLTF(url);
  const root = useMemo(() => clone(scene), [scene]);
  const sim = useMemo<SimPose>(() => ({ pos: new Float32Array(bodyNames.length * 3), quat: new Float32Array(bodyNames.length * 4) }), [bodyNames]);

  const rig = useMemo(() => {
    const bones = new Map<string, Bone>();
    root.traverse((o) => {
      if ((o as Bone).isBone) bones.set(stripPrefix(o.name), o as Bone);
      o.frustumCulled = false;
      o.castShadow = true;
      o.receiveShadow = true;
    });
    // Calibrate in the T-pose: from the clip when the model has one, else its rest pose.
    const clipT = animations.find((a) => a.name === tposeClip);
    if (clipT) {
      const mixer = new AnimationMixer(root);
      mixer.clipAction(clipT).play();
      mixer.update(0);
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    }
    root.position.set(0, 0, 0);
    root.quaternion.identity();
    root.scale.setScalar(1);
    root.updateMatrixWorld(true);
    // Turn the character to face +X like the simulated T-pose; its facing follows from where its left arm is.
    const left = bones.get('LeftArm')!.getWorldPosition(_a).sub(bones.get('RightArm')!.getWorldPosition(_b));
    const fwd = left.cross(UP);
    root.quaternion.setFromAxisAngle(UP, Math.PI / 2 - Math.atan2(fwd.x, fwd.z));
    root.updateMatrixWorld(true);
    const leg = (up: string, foot: string): number =>
      bones.get(up)!.getWorldPosition(_a).distanceTo(bones.get(foot)!.getWorldPosition(_b));
    const restAt = (name: string, out: Vector3): Vector3 => {
      const i = bodyNames.indexOf(name);
      return out.set(rest[i * 3]!, rest[i * 3 + 1]!, rest[i * 3 + 2]!);
    };
    const simLeg = restAt('LeftLeg', _a).distanceTo(restAt('LeftFoot', _b));
    const scale = simLeg / leg('LeftUpLeg', 'LeftFoot');
    root.scale.setScalar(scale);
    root.updateMatrixWorld(true);

    const links: Link[] = [];
    for (const [body, boneName] of SOMA_TO_MIXAMO) {
      const bone = bones.get(boneName);
      const b = bodyNames.indexOf(body);
      if (!bone || b < 0) continue;
      const parent = links.findIndex((l) => l.bone === bone.parent);
      links.push({ body: b, bone, tpose: bone.getWorldQuaternion(new Quaternion()), parent });
    }
    const hips = links[0]!.bone;
    const find = (n: string): Link => links.find((l) => l.bone === bones.get(n))!;
    return {
      links,
      hips,
      hipsParentQ: hips.parent!.getWorldQuaternion(new Quaternion()),
      legs: [
        [find('LeftUpLeg'), find('LeftLeg'), find('LeftFoot')],
        [find('RightUpLeg'), find('RightLeg'), find('RightFoot')],
      ] as const,
      world: links.map(() => new Quaternion()),
    };
  }, [root, animations, bodyNames, rest, tposeClip]);

  useLayoutEffect(() => {
    root.visible = false;
  }, [root]);

  useFrame(() => {
    if (!pose(sim)) return;
    root.visible = true;
    const { links, world, hips, hipsParentQ } = rig;
    // Rotations: world delta of the simulated body since its T-pose, applied to the bone's T-pose world rotation.
    for (let i = 0; i < links.length; i++) {
      const l = links[i]!;
      const b = l.body;
      _q.set(sim.quat[b * 4 + 1]!, sim.quat[b * 4 + 2]!, sim.quat[b * 4 + 3]!, sim.quat[b * 4]!);
      _d.copy(C).multiply(_q).multiply(C_INV);
      world[i]!.copy(_d).multiply(l.tpose);
      const parentQ = l.parent < 0 ? hipsParentQ : world[l.parent]!;
      l.bone.quaternion.copy(parentQ).invert().multiply(world[i]!);
    }
    // Pelvis on the simulated pelvis.
    const h = links[0]!.body;
    _v.set(sim.pos[h * 3]!, sim.pos[h * 3 + 2]!, -sim.pos[h * 3 + 1]!);
    hips.parent!.updateWorldMatrix(true, false);
    hips.position.copy(hips.parent!.worldToLocal(_v));
    root.updateMatrixWorld(true);
    // Ankles onto the simulated ankles (bone lengths differ slightly between the two skeletons).
    for (const [up, knee, foot] of rig.legs) {
      const f = foot.body;
      _t.set(sim.pos[f * 3]!, sim.pos[f * 3 + 2]!, -sim.pos[f * 3 + 1]!);
      twoBoneIk(up.bone, knee.bone, foot.bone, _t);
      // Keep the foot's world rotation from the simulation after its parents moved.
      const fi = links.indexOf(foot);
      foot.bone.quaternion.copy(knee.bone.getWorldQuaternion(_q).invert().multiply(world[fi]!));
      foot.bone.updateMatrixWorld(true);
    }
  });

  return <primitive object={root} />;
}

/** Analytic two-bone IK (after Holden): bend the knee and swing the hip so the ankle reaches `target`. */
function twoBoneIk(a: Object3D, b: Object3D, c: Object3D, target: Vector3): void {
  const pa = a.getWorldPosition(new Vector3());
  const pb = b.getWorldPosition(new Vector3());
  const pc = c.getWorldPosition(new Vector3());
  const lab = pa.distanceTo(pb);
  const lcb = pb.distanceTo(pc);
  const lat = Math.min(Math.max(pa.distanceTo(target), 0.01), lab + lcb - 1e-4);
  const clamp = (x: number): number => Math.min(1, Math.max(-1, x));
  const ac = new Vector3().subVectors(pc, pa).normalize();
  const ab = new Vector3().subVectors(pb, pa).normalize();
  const ba = new Vector3().subVectors(pa, pb).normalize();
  const bc = new Vector3().subVectors(pc, pb).normalize();
  const at = new Vector3().subVectors(target, pa).normalize();
  const acab0 = Math.acos(clamp(ac.dot(ab)));
  const babc0 = Math.acos(clamp(ba.dot(bc)));
  const acat0 = Math.acos(clamp(ac.dot(at)));
  const acab1 = Math.acos(clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat)));
  const babc1 = Math.acos(clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb)));
  const axis0 = new Vector3().crossVectors(ac, ab);
  if (axis0.lengthSq() < 1e-10) return;
  axis0.normalize();
  const axis1 = new Vector3().crossVectors(ac, at);
  const qa = a.getWorldQuaternion(new Quaternion());
  const qb = b.getWorldQuaternion(new Quaternion());
  const ia = qa.clone().invert();
  const r0 = new Quaternion().setFromAxisAngle(axis0.clone().applyQuaternion(ia), acab1 - acab0);
  const r1 = new Quaternion().setFromAxisAngle(axis0.clone().applyQuaternion(qb.invert()), babc1 - babc0);
  const r2 = axis1.lengthSq() > 1e-10 ? new Quaternion().setFromAxisAngle(axis1.normalize().applyQuaternion(ia), acat0) : new Quaternion();
  a.quaternion.multiply(r0.multiply(r2));
  b.quaternion.multiply(r1);
  a.updateMatrixWorld(true);
}
