import { createContext, useContext } from 'react';

/**
 * Experimental motion pipelines, switched at runtime so they can be compared side by side.
 * - baseline: canned idle/walk/run blended by speed.
 * - footik: baseline + foot locking, two-bone leg IK onto the physics ground and pelvis adjustment.
 * - ragdoll: footik + a powered ragdoll (physics bodies that track the animation with motors).
 * - procedural: no clips; gait, footsteps and posture computed every frame (three-procedural-locomotion).
 * - physical: a fully simulated body (MuJoCo) driven by an RL motion-tracking policy following motion-matched mocap.
 */
export const MOTION_SLICES = ['baseline', 'footik', 'ragdoll', 'procedural', 'physical'] as const;
export type MotionSlice = (typeof MOTION_SLICES)[number];

export const isMotionSlice = (v: string | null): v is MotionSlice =>
  v !== null && (MOTION_SLICES as readonly string[]).includes(v);

export const MotionSliceContext = createContext<MotionSlice>('baseline');
export const useMotionSlice = (): MotionSlice => useContext(MotionSliceContext);
