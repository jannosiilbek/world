import { useFrame } from '@react-three/fiber';
import { ControlRouter, KeyboardController, type HumanController } from '@world/controllers';
import type { EntityId, WorldStore } from '@world/core';
import { KeyboardInput, type KeyBindings } from '@world/input';
import { useEffect, useRef, useState } from 'react';
import type { CameraRig } from './rig';
import type { HumanSpawn } from './spawns';

export interface ControlSystemProps {
  readonly store: WorldStore;
  readonly spawns: readonly HumanSpawn[];
  readonly rig: CameraRig;
  readonly keyBindings?: KeyBindings;
  /** Where keyboard events are read from. Defaults to window. */
  readonly keyTarget?: EventTarget;
}

/** Routes control: selected human -> keyboard, every other human -> its spawn's default controller (or none). */
export function ControlSystem({ store, spawns, rig, keyBindings, keyTarget }: ControlSystemProps) {
  const [keyboard] = useState(() => new KeyboardInput(keyBindings));
  const [router] = useState(() => new ControlRouter());

  useEffect(() => keyboard.attach(keyTarget ?? window), [keyboard, keyTarget]);

  useEffect(() => {
    const defaults = new Map<EntityId, HumanController | null>();
    const defaultFor = (id: EntityId): HumanController | null => {
      if (!defaults.has(id)) defaults.set(id, spawns.find((s) => s.id === id)?.defaultController?.() ?? null);
      return defaults.get(id) ?? null;
    };
    const reconcile = (): void => {
      const { humans, selectedId, setControllerKind } = store.getState();
      for (const id of router.ids()) {
        if (!humans.has(id)) {
          router.release(id);
          setControllerKind(id, null);
        }
      }
      for (const [id, api] of humans) {
        const current = router.controllerOf(id);
        if (id === selectedId) {
          if (!(current instanceof KeyboardController)) router.assign(api, new KeyboardController(keyboard));
        } else {
          const fallback = defaultFor(id);
          if (current !== fallback) router.assign(api, fallback);
        }
        setControllerKind(id, router.controllerOf(id)?.kind ?? null);
      }
    };
    reconcile();
    const unsubscribe = store.subscribe((s, prev) => {
      if (s.humans !== prev.humans || s.selectedId !== prev.selectedId) reconcile();
    });
    return () => {
      unsubscribe();
      for (const id of router.ids()) {
        router.release(id);
        store.getState().setControllerKind(id, null);
      }
    };
  }, [store, spawns, router, keyboard]);

  const time = useRef(0);
  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.1);
    time.current += dt;
    router.update({
      dt,
      time: time.current,
      cameraForward: rig.forward,
      humans: store.getState().humans,
    });
  });

  return null;
}
