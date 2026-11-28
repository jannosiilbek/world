import type { WorldStore } from '@world/core';
import type { ComponentType } from 'react';

/** Where an item sits. Height comes from the terrain; `elevation` lifts it above the ground. */
export interface ItemTransform {
  readonly x: number;
  readonly z: number;
  readonly elevation?: number;
  /** Rotation around the up axis (rad). */
  readonly yaw?: number;
}

export interface ItemPhysics {
  /** 'none' = no wrapper body: the component owns its physics (e.g. humans). */
  readonly body: 'fixed' | 'dynamic' | 'none';
  readonly colliders?: 'hull' | 'cuboid' | 'ball' | 'trimesh';
  readonly density?: number;
  readonly friction?: number;
}

export interface WorldItemProps<TProps> {
  readonly id: string;
  readonly props: TProps;
  /** World position of the item's origin (ground point) and yaw. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly yaw: number;
  readonly store: WorldStore;
}

/** A kind of thing that can be placed in the world. Define once, place many times from config. */
export interface WorldItemDefinition<TType extends string = string, TProps extends object = object> {
  readonly type: TType;
  readonly defaults: TProps;
  readonly physics: ItemPhysics;
  /** Extra height of the origin above the ground surface, e.g. half a box. */
  readonly groundOffset?: (props: TProps) => number;
  /** Radius (m) of the item's base. The item then sits on the lowest ground under it, so it doesn't
   * float on slopes. */
  readonly footprint?: (props: TProps) => number;
  /** Rendered at the item's origin inside its rigid body (or at world space when physics.body is 'none'). */
  readonly component: ComponentType<WorldItemProps<TProps>>;
}

export const defineItem = <TType extends string, TProps extends object>(
  definition: WorldItemDefinition<TType, TProps>,
): WorldItemDefinition<TType, TProps> => definition;

// Props are checked per definition by ItemConfigOf; the registry only needs "some definition".
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyItemDefinition = WorldItemDefinition<string, any>;

/** One entry of the declarative scene config. Typed per definition: `type` picks which props are allowed. */
export type ItemConfigOf<D extends AnyItemDefinition> =
  D extends WorldItemDefinition<infer TType, infer TProps>
    ? {
        readonly type: TType;
        readonly id: string;
        readonly transform: ItemTransform;
        readonly props?: Partial<TProps>;
      }
    : never;

export type ItemConfig = ItemConfigOf<AnyItemDefinition>;

export type ItemRegistry = ReadonlyMap<string, AnyItemDefinition>;

export function createItemRegistry(definitions: readonly AnyItemDefinition[]): ItemRegistry {
  const registry = new Map<string, AnyItemDefinition>();
  for (const d of definitions) {
    if (registry.has(d.type)) throw new Error(`Item type "${d.type}" registered twice`);
    registry.set(d.type, d);
  }
  return registry;
}
