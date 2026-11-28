import type { HumanController } from '@world/controllers';
import { entityId, registryOf, type EntityId } from '@world/core';
import { Human, type HumanAppearance, type MotorTuning } from '@world/entities';
import { useMemo } from 'react';
import { useStore } from 'zustand';
import { defineItem, type ItemConfig } from './item';

export interface HumanItemProps {
  readonly appearance: HumanAppearance;
  /** Who drives this human while it is not selected. Omitted = it stands still. */
  readonly controller?: () => HumanController;
  readonly tuning?: Partial<MotorTuning>;
}

/** A controllable human. Owns its physics (kinematic character), so no wrapper body. */
export const createHumanItem = (defaultAppearance: HumanAppearance) =>
  defineItem({
    type: 'human',
    defaults: { appearance: defaultAppearance } as HumanItemProps,
    physics: { body: 'none' },
    groundOffset: () => 0.05,
    component: function HumanItem({ id, props, position, yaw, store }) {
      const eid = useMemo(() => entityId(id), [id]);
      const registry = useMemo(() => registryOf(store), [store]);
      const selected = useStore(store, (s) => s.selectedId === eid);
      const select = useStore(store, (s) => s.select);
      return (
        <Human
          id={eid}
          spawn={position}
          initialYaw={yaw}
          registry={registry}
          appearance={props.appearance}
          selected={selected}
          onSelect={select}
          {...(props.tuning ? { tuning: props.tuning } : {})}
        />
      );
    },
  });

/** Default controller factory per human id, read from the scene config. */
export function humanControllers(items: readonly ItemConfig[]): ReadonlyMap<EntityId, () => HumanController> {
  const out = new Map<EntityId, () => HumanController>();
  for (const item of items) {
    const controller = (item.props as Partial<HumanItemProps> | undefined)?.controller;
    if (item.type === 'human' && controller) out.set(entityId(item.id), controller);
  }
  return out;
}
