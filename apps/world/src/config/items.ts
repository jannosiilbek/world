import {
  createCrateItem,
  createHumanItem,
  createItemRegistry,
  rockItem,
  type ItemConfigOf,
} from '@world/world';
import { ANNY, ASSETS, SOLDIER } from './assets';

/** `?human=soldier` swaps back to the three.js Soldier for comparison. */
const HUMAN = new URLSearchParams(location.search).get('human') === 'soldier' ? SOLDIER : ANNY;

/** Every kind of item the world can contain. Add a definition here once. */
const DEFINITIONS = [rockItem, createCrateItem(ASSETS.crate), createHumanItem(HUMAN)] as const;

export const ITEM_REGISTRY = createItemRegistry(DEFINITIONS);

/** A scene entry; `type` decides which `props` are allowed. */
export type SceneItem = ItemConfigOf<(typeof DEFINITIONS)[number]>;
