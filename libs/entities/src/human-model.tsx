import { useAnimations, useGLTF } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { LoopRepeat, type Group, type Mesh } from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { HumanAppearance } from './appearance';

export interface HumanModelProps {
  readonly appearance: HumanAppearance;
  /** Live horizontal speed (m/s) and the speeds that map to full walk / full run. */
  readonly speedRef: RefObject<number>;
  readonly walkSpeed: number;
  readonly runSpeed: number;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** Skinned, animated model. Idle/walk/run blended by speed; walk and run share one gait phase. */
export function HumanModel({ appearance, speedRef, walkSpeed, runSpeed }: HumanModelProps) {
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

  return (
    <group ref={group} scale={appearance.scale} rotation-y={appearance.yawOffset}>
      <primitive object={model} />
    </group>
  );
}
