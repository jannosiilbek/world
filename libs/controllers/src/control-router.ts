import type { EntityId, HumanControlApi } from '@world/core';
import type { ControllerContext, HumanController } from './controller';

/** Owns which controller drives which human. One controller per human at a time. */
export class ControlRouter {
  private readonly entries = new Map<EntityId, { api: HumanControlApi; controller: HumanController }>();

  assign(api: HumanControlApi, controller: HumanController | null): void {
    this.release(api.id);
    if (!controller) return;
    controller.attach(api);
    this.entries.set(api.id, { api, controller });
  }

  release(id: EntityId): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    entry.controller.detach();
  }

  controllerOf(id: EntityId): HumanController | null {
    return this.entries.get(id)?.controller ?? null;
  }

  ids(): EntityId[] {
    return [...this.entries.keys()];
  }

  update(ctx: ControllerContext): void {
    for (const { controller } of this.entries.values()) controller.update(ctx);
  }
}
