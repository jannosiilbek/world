import { OrbitControls } from '@react-three/drei';
import { useFrame } from '@react-three/fiber';
import type { WorldStore } from '@world/core';
import { useRef, type ComponentRef } from 'react';
import { Vector3 } from 'three';
import type { CameraRig } from './rig';
import { terrainHeight } from './terrain';

const LOOK_HEIGHT = 1.3;
const FOLLOW_RATE = 8;
const desired = new Vector3();
const delta = new Vector3();
const look = new Vector3();

/** Orbit camera whose target follows the selected (or first) human; publishes the camera's ground forward. */
export function FollowCamera({ store, rig }: { readonly store: WorldStore; readonly rig: CameraRig }) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const snapped = useRef(false);

  useFrame(({ camera }, dt) => {
    const c = controls.current;
    if (!c) return;
    const { humans, selectedId } = store.getState();
    const focus = (selectedId && humans.get(selectedId)) || humans.values().next().value;
    if (focus) {
      const p = focus.getState().position;
      desired.set(p.x, p.y + LOOK_HEIGHT, p.z);
      if (!snapped.current) {
        rig.focus.copy(desired);
        camera.position.set(p.x, p.y + 3, p.z + 7);
        snapped.current = true;
      }
      delta.copy(rig.focus);
      rig.focus.lerp(desired, 1 - Math.exp(-FOLLOW_RATE * Math.min(dt, 0.1)));
      delta.subVectors(rig.focus, delta);
      camera.position.add(delta);
      c.target.copy(rig.focus);
    }
    const minY = terrainHeight(camera.position.x, camera.position.z) + 0.4;
    if (camera.position.y < minY) camera.position.y = minY;

    camera.getWorldDirection(look);
    const len = Math.hypot(look.x, look.z);
    if (len > 1e-3) {
      rig.forward.x = look.x / len;
      rig.forward.z = look.z / len;
    }
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping
      dampingFactor={0.1}
      enablePan={false}
      minDistance={1.1}
      maxDistance={22}
      maxPolarAngle={Math.PI * 0.49}
    />
  );
}
