import { useGLTF } from '@react-three/drei';
// import { WanderAiController } from '@world/controllers';
import { entityId } from '@world/core';
import type { HumanAppearance } from '@world/entities';
import type { HumanSpawn } from '@world/world';

/** three.js example "Soldier" (Mixamo rig). Swap url/clips to use another character. */
export const SOLDIER: HumanAppearance = {
  url: '/assets/models/gltf/Soldier.glb',
  scale: 1,
  yawOffset: Math.PI,
  clips: { idle: 'Idle', walk: 'Walk', run: 'Run' },
  walkClipSpeed: 1.3,
  runClipSpeed: 4.2,
};
useGLTF.preload(SOLDIER.url);

/** One line per human. Unselected humans are driven by `defaultController` (or stand still). */
export const HUMANS: readonly HumanSpawn[] = [
  { id: entityId('alex'), position: { x: 0, z: 0 } },
  // { id: entityId('sam'), position: { x: 4, z: 2 }, defaultController: () => new WanderAiController({ seed: 7 }) },
];

export const ASSETS = {
  grass: '/assets/textures/terrain/grasslight-big.jpg',
  crate: '/assets/textures/hardwood2_diffuse.jpg',
  environment: '/assets/textures/equirectangular/spruit_sunrise_1k.hdr',
} as const;
