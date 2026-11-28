import type { HumanController } from '@world/controllers';
import type { EntityId, PlanarVector } from '@world/core';
import type { HumanAppearance } from '@world/entities';

export interface HumanSpawn {
  readonly id: EntityId;
  /** Ground position; height comes from the terrain. */
  readonly position: PlanarVector;
  readonly yaw?: number;
  readonly appearance?: HumanAppearance;
  /** Who drives this human while it is not selected. Omitted = it stands still. */
  readonly defaultController?: () => HumanController;
}
