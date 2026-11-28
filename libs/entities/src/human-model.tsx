import { useAnimations, useGLTF } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useBeforePhysicsStep, useRapier } from '@react-three/rapier';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { LoopRepeat, Quaternion, Vector3, type Bone, type Group, type Mesh, type Object3D } from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { HumanAppearance } from './appearance';
import { FaceLife } from './motion/face-life';
import { FootIk, type GroundQuery } from './motion/foot-ik';
import { PoweredRagdoll } from './motion/powered-ragdoll';

export interface HumanModelProps {
  readonly appearance: HumanAppearance;
  /** Live horizontal speed (m/s) and the speeds that map to full walk / full run. */
  readonly speedRef: RefObject<number>;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  /** When set, feet are planted and placed on this ground (foot locking + leg IK). */
  readonly ground?: GroundQuery | undefined;
  /** When set, the body is a powered ragdoll owned by this id (physics bodies tracking the animation). */
  readonly ragdollOwner?: string | undefined;
  /** Keyboard shortcuts (shove/limp) only act on the selected human. */
  readonly selected?: boolean;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Skinned, animated model. Idle/walk/run blended by speed; walk and run share one gait phase. */
export function HumanModel({
  appearance,
  speedRef,
  walkSpeed,
  runSpeed,
  ground,
  ragdollOwner,
  selected = false,
}: HumanModelProps) {
  const group = useRef<Group>(null);
  const { scene, animations } = useGLTF(appearance.url);
  const model = useMemo(() => {
    const c = clone(scene);
    c.traverse((o) => {
      if ((o as Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.raycast = () => undefined; // picking uses the invisible capsule instead
      }
    });
    return c;
  }, [scene]);
  const { actions } = useAnimations(animations, group);
  const footIk = useMemo(() => (ground ? new FootIk(model) : null), [ground, model]);
  const face = useMemo(() => new FaceLife(model), [model]);
  const { rapier, world } = useRapier();
  const camera = useThree((st) => st.camera);
  const ragdoll = useRef<PoweredRagdoll | null>(null);
  useEffect(
    () => () => {
      ragdoll.current?.dispose();
      ragdoll.current = null;
    },
    [model, ragdollOwner, world],
  );
  useBeforePhysicsStep((w) => ragdoll.current?.step(w.timestep));
  useEffect(() => {
    if (!ragdollOwner || !selected) return;
    const onKey = (e: KeyboardEvent): void => {
      const r = ragdoll.current;
      if (!r || e.repeat) return;
      if (e.code === 'KeyF') r.shove(camera.getWorldDirection(new Vector3()));
      else if (e.code === 'KeyG') r.goLimp();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ragdollOwner, selected, camera]);
  const phase = useRef(0);

  const { idle, walk, run } = appearance.clips;
  useEffect(() => {
    for (const name of [idle, walk, run]) {
      const a = actions[name];
      if (!a) throw new Error(`Clip "${name}" not found in ${appearance.url}`);
      a.setLoop(LoopRepeat, Infinity).play();
    }
    const w = actions[walk];
    const r = actions[run];
    if (w) w.timeScale = 0; // driven manually through the shared phase
    if (r) r.timeScale = 0;
    return () => {
      for (const name of [idle, walk, run]) actions[name]?.stop();
    };
  }, [actions, idle, walk, run, appearance.url]);

  useFrame((_, delta) => {
    const i = actions[idle];
    const w = actions[walk];
    const r = actions[run];
    if (!i || !w || !r) return;
    const s = speedRef.current ?? 0;
    const t = clamp01((s - walkSpeed) / (runSpeed - walkSpeed)); // 0 = walk, 1 = run
    const moving = clamp01(s / walkSpeed);
    i.setEffectiveWeight(1 - moving);
    w.setEffectiveWeight(moving * (1 - t));
    r.setEffectiveWeight(moving * t);

    const walkDur = w.getClip().duration;
    const runDur = r.getClip().duration;
    const stride = appearance.walkClipSpeed * walkDur * (1 - t) + appearance.runClipSpeed * runDur * t;
    phase.current = (phase.current + (s / stride) * Math.min(delta, 0.1)) % 1;
    w.time = phase.current * walkDur;
    r.time = phase.current * runDur;
  });

  // AnimationMixer only writes a bone when its clip value changes, so a constant track (e.g. a still
  // head) would keep last frame's IK/ragdoll edits and feed them back as the "animated" pose. Keep the
  // animated pose and put it back before the mixer runs.
  const animated = useMemo(() => {
    const bones: Object3D[] = [];
    model.traverse((o) => {
      if ((o as Bone).isBone) bones.push(o);
    });
    return {
      bones,
      pos: bones.map(() => new Vector3()),
      rot: bones.map(() => new Quaternion()),
      valid: false,
    };
  }, [model]);
  useFrame(() => {
    if (!animated.valid) return;
    animated.bones.forEach((b, i) => {
      b.position.copy(animated.pos[i] as Vector3);
      b.quaternion.copy(animated.rot[i] as Quaternion);
    });
  }, -1);

  // Registered after useAnimations' own frame callback, so it sees this frame's animated pose.
  useFrame((_, delta) => {
    face.update(Math.min(delta, 0.1));
    if (footIk || ragdollOwner) {
      animated.bones.forEach((b, i) => {
        (animated.pos[i] as Vector3).copy(b.position);
        (animated.rot[i] as Quaternion).copy(b.quaternion);
      });
      animated.valid = true;
    }
    if (footIk && ground) {
      group.current?.parent?.updateMatrixWorld(true);
      footIk.update(delta, ground);
    }
    if (ragdollOwner) {
      ragdoll.current ??= new PoweredRagdoll(rapier, world, model, { humanId: ragdollOwner });
      ragdoll.current.captureTargets();
      ragdoll.current.writePose();
    }
  });

  return (
    <group ref={group} scale={appearance.scale} rotation-y={appearance.yawOffset}>
      <primitive object={model} />
    </group>
  );
}
