import { useGLTF } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { wrapAngle, type HumanState } from '@world/core';
import { createContext, useContext, useEffect, useMemo, useRef, type RefObject } from 'react';
import { Group, Vector3, type Mesh } from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  createProceduralHuman,
  mixamoMapping,
  type GroundDetector,
  type ProceduralHuman,
  type StylePreset,
} from 'three-procedural-locomotion';
import type { HumanAppearance } from '../appearance';
import type { GroundQuery } from './foot-ik';

/** Walking style for the procedural slice: a library preset, or undefined for the default gait. */
export const MotionStyleContext = createContext<StylePreset | 'default' | undefined>(undefined);
export const PROCEDURAL_STYLES = ['default', 'tired', 'sneaky', 'athletic', 'heavy'] as const satisfies readonly (
  | StylePreset
  | 'default'
)[];

export interface ProceduralModelProps {
  readonly appearance: HumanAppearance;
  readonly ground: GroundQuery;
  /** Live physics state of the character capsule; the gait follows it. */
  readonly state: RefObject<HumanState>;
  readonly initialYaw: number;
  /** Natural-variation seed: different seeds never move quite the same. */
  readonly seed: number;
}

/** Horizontal error (m) beyond which the body is teleported to the capsule instead of eased toward it. */
const RESYNC_DISTANCE = 1.5;

/**
 * A clip-free human: every frame three-procedural-locomotion computes gait, footsteps, leg IK and posture
 * from a target speed and heading. The capsule stays the physics authority; the body is eased onto it.
 */
export function ProceduralModel({ appearance, ground, state, initialYaw, seed }: ProceduralModelProps) {
  const { scene } = useGLTF(appearance.url);
  const root = useThree((s) => s.scene);
  const preset = useContext(MotionStyleContext);
  const wrapper = useMemo(() => {
    const model = clone(scene);
    model.traverse((o) => {
      if ((o as Mesh).isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        o.raycast = () => undefined;
      }
    });
    model.rotation.y = appearance.yawOffset;
    model.scale.setScalar(appearance.scale);
    const g = new Group();
    g.add(model);
    return g;
  }, [scene, appearance.yawOffset, appearance.scale]);

  const detector = useMemo<GroundDetector>(
    () => ({
      castDown(origin, maxDistance, out) {
        const hit = ground(origin.x, origin.y, origin.z, maxDistance);
        if (!hit) return false;
        out.point.set(origin.x, hit.y, origin.z);
        out.normal.copy(hit.normal);
        out.distance = origin.y - hit.y;
        return true;
      },
    }),
    [ground],
  );

  const human = useRef<ProceduralHuman | null>(null);
  useEffect(() => {
    const s = state.current;
    wrapper.position.set(s.position.x, s.position.y, s.position.z);
    wrapper.rotation.y = initialYaw;
    root.add(wrapper);
    wrapper.updateMatrixWorld(true);
    const h = createProceduralHuman({
      model: wrapper,
      mapping: mixamoMapping,
      ground: detector,
      seed,
      ...(preset && preset !== 'default' ? { preset } : {}),
    });
    for (const w of h.warnings) console.warn('[procedural]', w);
    human.current = h;
    return () => {
      h.dispose();
      root.remove(wrapper);
      human.current = null;
    };
  }, [wrapper, root, detector, seed, preset, initialYaw, state]);

  const wasGrounded = useRef(true);
  const shift = useMemo(() => new Vector3(), []);
  useFrame((_, delta) => {
    const h = human.current;
    if (!h) return;
    const s = state.current;
    const dt = Math.min(delta, 0.1);
    h.targetSpeed = Math.hypot(s.velocity.x, s.velocity.z);
    h.targetHeading = h.heading + wrapAngle(s.yaw - initialYaw - h.heading);
    if (wasGrounded.current && !s.grounded && s.velocity.y > 1) h.jump();
    wasGrounded.current = s.grounded;
    h.update(dt);

    const p = h.position;
    const dx = s.position.x - p.x;
    const dz = s.position.z - p.z;
    if (dx * dx + dz * dz > RESYNC_DISTANCE * RESYNC_DISTANCE) {
      wrapper.position.set(s.position.x, s.position.y, s.position.z);
      h.reset();
    } else {
      const k = Math.min(1, dt * 6);
      h.shiftOrigin(shift.set(dx * k, 0, dz * k));
    }
  });
  return null;
}
