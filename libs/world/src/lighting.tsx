import { Environment, Sky } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import { Vector3, type DirectionalLight } from 'three';
import type { CameraRig } from './rig';

export const FOG_COLOR = '#c6d3dc';
const SUN_DIRECTION = new Vector3(0.55, 0.42, 0.35).normalize();
const SHADOW_EXTENT = 28;

export interface LightingProps {
  readonly rig: CameraRig;
  readonly environmentUrl: string;
}

/** Sky, sun with soft shadows that follow the focus, HDR image-based light and matching fog. */
export function Lighting({ rig, environmentUrl }: LightingProps) {
  const sun = useRef<DirectionalLight>(null);
  const sunPosition = useMemo(() => SUN_DIRECTION.clone().multiplyScalar(100), []);

  useFrame(() => {
    const light = sun.current;
    if (!light) return;
    light.position.copy(rig.focus).addScaledVector(SUN_DIRECTION, 60);
    light.target.position.copy(rig.focus);
    light.target.updateMatrixWorld();
  });

  return (
    <>
      <Sky
        sunPosition={sunPosition}
        turbidity={6}
        rayleigh={1.2}
        mieCoefficient={0.004}
        mieDirectionalG={0.85}
      />
      <Environment files={environmentUrl} background={false} environmentIntensity={0.55} />
      <fog attach="fog" args={[FOG_COLOR, 50, 190]} />
      <hemisphereLight args={['#dfe9f3', '#5d6b43', 0.25]} />
      <directionalLight
        ref={sun}
        color="#fff1dc"
        intensity={2.6}
        castShadow
        shadow-mapSize={[4096, 4096]}
        shadow-bias={-0.0002}
        shadow-normalBias={0.03}
        shadow-radius={4}
        shadow-camera-left={-SHADOW_EXTENT}
        shadow-camera-right={SHADOW_EXTENT}
        shadow-camera-top={SHADOW_EXTENT}
        shadow-camera-bottom={-SHADOW_EXTENT}
        shadow-camera-near={1}
        shadow-camera-far={160}
      />
    </>
  );
}
