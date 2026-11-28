import { RigidBody } from '@react-three/rapier';
import type { WorldStore } from '@world/core';
import { useMemo } from 'react';
import { terrainHeight } from '../terrain';
import type { AnyItemDefinition, ItemConfig, ItemRegistry } from './item';

export interface WorldItemsProps {
  readonly registry: ItemRegistry;
  readonly items: readonly ItemConfig[];
  readonly store: WorldStore;
}

/** Renders every item of the scene config through its registered definition. */
export function WorldItems({ registry, items, store }: WorldItemsProps) {
  const ids = new Set<string>();
  return (
    <>
      {items.map((item) => {
        const definition = registry.get(item.type);
        if (!definition) throw new Error(`Unknown item type "${item.type}" (id ${item.id})`);
        if (ids.has(item.id)) throw new Error(`Duplicate item id "${item.id}"`);
        ids.add(item.id);
        return <WorldItem key={item.id} definition={definition} item={item} store={store} />;
      })}
    </>
  );
}

function WorldItem({
  definition,
  item,
  store,
}: {
  definition: AnyItemDefinition;
  item: ItemConfig;
  store: WorldStore;
}) {
  const props: object = useMemo(() => ({ ...definition.defaults, ...item.props }), [definition, item.props]);
  const { x, z, elevation = 0, yaw = 0 } = item.transform;
  const y =
    groundUnder(x, z, definition.footprint?.(props) ?? 0) +
    elevation +
    (definition.groundOffset?.(props) ?? 0);
  const { physics, component: Component } = definition;

  if (physics.body === 'none') {
    return <Component id={item.id} props={props} position={{ x, y, z }} yaw={yaw} store={store} />;
  }
  return (
    <RigidBody
      type={physics.body}
      colliders={physics.colliders ?? 'hull'}
      position={[x, y, z]}
      rotation={[0, yaw, 0]}
      {...(physics.density === undefined ? {} : { density: physics.density })}
      {...(physics.friction === undefined ? {} : { friction: physics.friction })}
    >
      <Component id={item.id} props={props} position={{ x, y, z }} yaw={yaw} store={store} />
    </RigidBody>
  );
}

/** Lowest terrain height under a disc of radius r (centre + 8 points on the rim). */
function groundUnder(x: number, z: number, r: number): number {
  let h = terrainHeight(x, z);
  if (r <= 0) return h;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    h = Math.min(h, terrainHeight(x + Math.cos(a) * r, z + Math.sin(a) * r));
  }
  return h;
}
