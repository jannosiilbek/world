import {
  isHumanCommand,
  type Gait,
  type HumanCommand,
  type MoveCommand,
  type MoveToCommand,
} from './commands';
import type { EntityId } from './ids';
import type { PlanarVector, Vec3 } from './math';

export type Locomotion = 'idle' | 'walk' | 'run' | 'airborne';

export interface HumanState {
  readonly id: EntityId;
  /** Feet position. */
  readonly position: Vec3;
  readonly velocity: Vec3;
  /** Facing angle in radians; 0 faces +Z, PI/2 faces +X. */
  readonly yaw: number;
  readonly grounded: boolean;
  readonly locomotion: Locomotion;
  /** What the human is currently trying to do; null when idle. */
  readonly goal: MoveCommand | MoveToCommand | null;
}

/** The one way anything (keyboard, AI, network) drives a human. */
export interface HumanControlApi {
  readonly id: EntityId;
  /** Validates and applies a command. Throws TypeError on malformed input. */
  dispatch(command: HumanCommand): void;
  getState(): HumanState;
  move(direction: PlanarVector, gait?: Gait): void;
  moveTo(target: Vec3, options?: { gait?: Gait; stopDistance?: number }): void;
  stop(): void;
  jump(): void;
  face(yaw: number): void;
}

export function createControlApi(
  id: EntityId,
  apply: (command: HumanCommand) => void,
  getState: () => HumanState,
): HumanControlApi {
  const dispatch = (command: HumanCommand): void => {
    if (!isHumanCommand(command))
      throw new TypeError(`Invalid command for ${id}: ${JSON.stringify(command)}`);
    apply(command);
  };
  return Object.freeze({
    id,
    dispatch,
    getState,
    move: (direction, gait = 'walk') => dispatch({ type: 'move', direction, gait }),
    moveTo: (target, options = {}) =>
      dispatch({
        type: 'moveTo',
        target,
        gait: options.gait ?? 'walk',
        ...(options.stopDistance === undefined ? {} : { stopDistance: options.stopDistance }),
      }),
    stop: () => dispatch({ type: 'stop' }),
    jump: () => dispatch({ type: 'jump' }),
    face: (yaw) => dispatch({ type: 'face', yaw }),
  } satisfies HumanControlApi);
}

export interface HumanRegistry {
  /** Returns the unregister function. */
  register(api: HumanControlApi): () => void;
}
