import { normalizePlanar, type Gait, type HumanControlApi, type PlanarVector } from '@world/core';
import type { ActionSource } from '@world/input';
import type { ControllerContext, HumanController } from './controller';

const SAME = 1e-3;

/** Camera-relative WASD driving. Only sends a command when the intent changes. */
export class KeyboardController implements HumanController {
  readonly kind = 'keyboard';
  private api: HumanControlApi | null = null;
  private last: { direction: PlanarVector; gait: Gait } | 'stop' | null = null;

  constructor(private readonly input: ActionSource) {}

  attach(api: HumanControlApi): void {
    this.api = api;
    this.last = null;
  }

  detach(): void {
    this.api?.stop();
    this.api = null;
  }

  update(ctx: ControllerContext): void {
    const api = this.api;
    if (!api) return;
    const axis = (pos: 'moveForward' | 'moveRight', neg: 'moveBackward' | 'moveLeft'): number =>
      (this.input.isActive(pos) ? 1 : 0) - (this.input.isActive(neg) ? 1 : 0);
    const forward = axis('moveForward', 'moveBackward');
    const strafe = axis('moveRight', 'moveLeft');
    const f = normalizePlanar(ctx.cameraForward);
    const right = { x: -f.z, z: f.x };
    const direction = normalizePlanar({
      x: f.x * forward + right.x * strafe,
      z: f.z * forward + right.z * strafe,
    });

    if (direction.x === 0 && direction.z === 0) {
      if (this.last !== 'stop') {
        api.stop();
        this.last = 'stop';
      }
    } else {
      const gait: Gait = this.input.isActive('run') ? 'run' : 'walk';
      const l = this.last;
      const changed =
        l === null ||
        l === 'stop' ||
        l.gait !== gait ||
        Math.abs(l.direction.x - direction.x) > SAME ||
        Math.abs(l.direction.z - direction.z) > SAME;
      if (changed) {
        api.move(direction, gait);
        this.last = { direction, gait };
      }
    }
    if (this.input.consumePressed('jump')) api.jump();
  }
}
