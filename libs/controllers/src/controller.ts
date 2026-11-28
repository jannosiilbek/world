import type { EntityId, HumanControlApi, PlanarVector } from '@world/core';

export interface ControllerContext {
  readonly dt: number;
  readonly time: number;
  /** Camera look direction projected on the ground, normalized. */
  readonly cameraForward: PlanarVector;
  readonly humans: ReadonlyMap<EntityId, HumanControlApi>;
}

/** Drives one human through its control API. Input, AI and network controllers all look like this. */
export interface HumanController {
  readonly kind: string;
  attach(api: HumanControlApi): void;
  detach(): void;
  update(ctx: ControllerContext): void;
}
