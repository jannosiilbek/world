import { createStore, type StoreApi } from 'zustand/vanilla';
import type { HumanControlApi, HumanRegistry } from './human';
import type { EntityId } from './ids';

export interface WorldState {
  readonly humans: ReadonlyMap<EntityId, HumanControlApi>;
  readonly selectedId: EntityId | null;
  /** Kind of the controller currently driving each human (e.g. 'keyboard', 'wander-ai'). */
  readonly controllerKinds: ReadonlyMap<EntityId, string>;
  registerHuman(api: HumanControlApi): () => void;
  select(id: EntityId | null): void;
  setControllerKind(id: EntityId, kind: string | null): void;
}

export type WorldStore = StoreApi<WorldState>;

export function createWorldStore(): WorldStore {
  return createStore<WorldState>()((set, get) => ({
    humans: new Map(),
    selectedId: null,
    controllerKinds: new Map(),
    registerHuman(api) {
      if (get().humans.has(api.id)) throw new Error(`Human ${api.id} is already registered`);
      set((s) => ({ humans: new Map(s.humans).set(api.id, api) }));
      return () => {
        if (get().humans.get(api.id) !== api) return;
        set((s) => {
          const humans = new Map(s.humans);
          humans.delete(api.id);
          return { humans, selectedId: s.selectedId === api.id ? null : s.selectedId };
        });
      };
    },
    select(id) {
      if (id !== null && !get().humans.has(id)) return;
      set({ selectedId: id });
    },
    setControllerKind(id, kind) {
      if ((get().controllerKinds.get(id) ?? null) === kind) return;
      set((s) => {
        const controllerKinds = new Map(s.controllerKinds);
        if (kind === null) controllerKinds.delete(id);
        else controllerKinds.set(id, kind);
        return { controllerKinds };
      });
    },
  }));
}

export const registryOf = (store: WorldStore): HumanRegistry => ({
  register: (api) => store.getState().registerHuman(api),
});
