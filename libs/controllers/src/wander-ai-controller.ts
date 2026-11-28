import { createRng, type Gait, type HumanControlApi, type PlanarVector } from '@world/core';
import type { ControllerContext, HumanController } from './controller';

export interface WanderOptions {
  readonly seed?: number;
  /** Centre of the wander area; defaults to where the human is when first attached. */
  readonly home?: PlanarVector;
  readonly radius?: number;
  readonly gait?: Gait;
  /** Idle pause range in seconds between walks. */
  readonly pause?: readonly [min: number, max: number];
  /** Give up on a target after this many seconds (blocked by a rock etc.). */
  readonly giveUpAfter?: number;
}

export class WanderAiController implements HumanController {
  readonly kind = 'wander-ai';
  private readonly rng: () => number;
  private api: HumanControlApi | null = null;
  private home: PlanarVector | null;
  private phase: { kind: 'pause'; until: number } | { kind: 'walk'; since: number } | null = null;

  constructor(private readonly options: WanderOptions = {}) {
    this.rng = createRng(options.seed ?? 1);
    this.home = options.home ?? null;
  }

  attach(api: HumanControlApi): void {
    this.api = api;
    this.phase = null;
    if (!this.home) {
      const { x, z } = api.getState().position;
      this.home = { x, z };
    }
  }

  detach(): void {
    this.api?.stop();
    this.api = null;
  }

  update(ctx: ControllerContext): void {
    const api = this.api;
    const home = this.home;
    if (!api || !home) return;
    const [minPause, maxPause] = this.options.pause ?? [1, 4];
    const phase = this.phase;

    if (phase === null) {
      this.phase = { kind: 'pause', until: ctx.time + minPause + this.rng() * (maxPause - minPause) };
    } else if (phase.kind === 'pause' && ctx.time >= phase.until) {
      const angle = this.rng() * Math.PI * 2;
      const dist = Math.sqrt(this.rng()) * (this.options.radius ?? 8);
      const y = api.getState().position.y;
      api.moveTo(
        { x: home.x + Math.cos(angle) * dist, y, z: home.z + Math.sin(angle) * dist },
        { gait: this.options.gait ?? 'walk' },
      );
      this.phase = { kind: 'walk', since: ctx.time };
    } else if (phase.kind === 'walk') {
      const arrived = api.getState().goal === null;
      if (arrived || ctx.time - phase.since > (this.options.giveUpAfter ?? 15)) {
        if (!arrived) api.stop();
        this.phase = null;
      }
    }
  }
}
