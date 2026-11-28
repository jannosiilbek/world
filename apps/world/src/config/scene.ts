import { useGLTF } from '@react-three/drei';
// import { WanderAiController } from '@world/controllers';
import { scatterRocks } from '@world/world';
import { SOLDIER } from './assets';
import type { SceneItem } from './items';

useGLTF.preload(SOLDIER.url);

/** The whole world, declaratively. One entry per thing; add a human or a crate with one line. */
export const SCENE: readonly SceneItem[] = [
  // Humans. Unselected humans are driven by `controller` (or stand still).
  { type: 'human', id: 'alex', transform: { x: 0, z: 0 } },
  // { type: 'human', id: 'sam', transform: { x: 4, z: 2 }, props: { controller: () => new WanderAiController({ seed: 7 }) } },

  // Pushable crates near spawn.
  { type: 'crate', id: 'crate-1', transform: { x: 3, z: -4 } },
  { type: 'crate', id: 'crate-2', transform: { x: 3.8, z: -4.2, yaw: 0.7 } },
  { type: 'crate', id: 'crate-3', transform: { x: 3.4, z: -4.1, elevation: 0.7, yaw: 1.4 } },
  { type: 'crate', id: 'crate-4', transform: { x: -4, z: -2.5, yaw: 2.1 } },
  { type: 'crate', id: 'crate-5', transform: { x: -4.6, z: -1.6, yaw: 2.8 } },
  { type: 'crate', id: 'crate-6', transform: { x: 1.5, z: 5, yaw: 3.5 } },

  ...scatterRocks({ count: 70, seed: 7 }),
];
