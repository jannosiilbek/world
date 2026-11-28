import type { HumanAppearance } from '@world/entities';

/** Resolves a file in public/assets against Vite's base (so it works under GitHub Pages' /world/). */
export const asset = (path: string): string => `${import.meta.env.BASE_URL}assets/${path}`;

export const ASSETS = {
  grass: asset('textures/terrain/grasslight-big.jpg'),
  crate: asset('textures/hardwood2_diffuse.jpg'),
  environment: asset('textures/equirectangular/spruit_sunrise_1k.hdr'),
} as const;

/** three.js example "Soldier" (Mixamo rig). Swap url/clips to use another character. */
export const SOLDIER: HumanAppearance = {
  url: asset('models/gltf/Soldier.glb'),
  scale: 1,
  yawOffset: Math.PI,
  clips: { idle: 'Idle', walk: 'Walk', run: 'Run' },
  walkClipSpeed: 1.3,
  runClipSpeed: 4.2,
};
