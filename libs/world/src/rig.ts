import { useState } from 'react';
import { Vector3 } from 'three';

/** Mutable per-frame data shared between camera, lighting and controls (no React re-renders). */
export interface CameraRig {
  /** Point the camera orbits; lerps to the focused human. */
  readonly focus: Vector3;
  /** Camera look direction on the ground plane, normalized. */
  readonly forward: { x: number; z: number };
}

export function useCameraRig(): CameraRig {
  const [rig] = useState<CameraRig>(() => ({ focus: new Vector3(), forward: { x: 0, z: -1 } }));
  return rig;
}
