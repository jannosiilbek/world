import { createWorldStore, type EntityId, type HumanControlApi } from '@world/core';

export const store = createWorldStore();

/** Console / agent handle: `world.get('alex').moveTo({ x: 5, y: 0, z: 5 }, { gait: 'run' })`. */
export interface WorldDevHandle {
  list(): string[];
  get(id: string): HumanControlApi | undefined;
  select(id: string | null): void;
}

declare global {
  interface Window {
    world?: WorldDevHandle;
  }
}

if (import.meta.env.DEV) {
  window.world = {
    list: () => [...store.getState().humans.keys()],
    get: (id) => store.getState().humans.get(id as EntityId),
    select: (id) => store.getState().select(id as EntityId | null),
  };
}
