import { registryOf, type WorldStore } from '@world/core';
import { Human, type HumanAppearance } from '@world/entities';
import { useMemo } from 'react';
import { useStore } from 'zustand';
import type { HumanSpawn } from './spawns';
import { terrainHeight } from './terrain';

export interface HumanSpawnerProps {
  readonly store: WorldStore;
  readonly spawns: readonly HumanSpawn[];
  readonly defaultAppearance: HumanAppearance;
}

export function HumanSpawner({ store, spawns, defaultAppearance }: HumanSpawnerProps) {
  const registry = useMemo(() => registryOf(store), [store]);
  const selectedId = useStore(store, (s) => s.selectedId);
  const select = useStore(store, (s) => s.select);
  const placed = useMemo(
    () =>
      spawns.map((s) => ({
        spawn: s,
        feet: { x: s.position.x, y: terrainHeight(s.position.x, s.position.z) + 0.05, z: s.position.z },
      })),
    [spawns],
  );

  return (
    <>
      {placed.map(({ spawn, feet }) => (
        <Human
          key={spawn.id}
          id={spawn.id}
          spawn={feet}
          initialYaw={spawn.yaw ?? 0}
          registry={registry}
          appearance={spawn.appearance ?? defaultAppearance}
          selected={spawn.id === selectedId}
          onSelect={select}
        />
      ))}
    </>
  );
}
