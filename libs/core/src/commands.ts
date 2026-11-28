import type { PlanarVector, Vec3 } from './math';

export type Gait = 'walk' | 'run';

/** Move in a world-space direction until told otherwise. Length is clamped to 1 (analog speed). */
export interface MoveCommand {
  readonly type: 'move';
  readonly direction: PlanarVector;
  readonly gait: Gait;
}

/** Walk/run to a point and stop there. */
export interface MoveToCommand {
  readonly type: 'moveTo';
  readonly target: Vec3;
  readonly gait: Gait;
  readonly stopDistance?: number;
}

export type HumanCommand =
  | MoveCommand
  | MoveToCommand
  | { readonly type: 'stop' }
  | { readonly type: 'jump' }
  | { readonly type: 'face'; readonly yaw: number };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isGait = (v: unknown): v is Gait => v === 'walk' || v === 'run';
const isPlanar = (v: unknown): v is PlanarVector =>
  isRecord(v) && isFiniteNumber(v['x']) && isFiniteNumber(v['z']);
const isVec3 = (v: unknown): v is Vec3 => isPlanar(v) && isRecord(v) && isFiniteNumber(v['y']);

/** Runtime check for commands coming from untrusted sources (AI agents, network, console). */
export function isHumanCommand(v: unknown): v is HumanCommand {
  if (!isRecord(v)) return false;
  switch (v['type']) {
    case 'move':
      return isPlanar(v['direction']) && isGait(v['gait']);
    case 'moveTo':
      return (
        isVec3(v['target']) &&
        isGait(v['gait']) &&
        (v['stopDistance'] === undefined || (isFiniteNumber(v['stopDistance']) && v['stopDistance'] >= 0))
      );
    case 'stop':
    case 'jump':
      return true;
    case 'face':
      return isFiniteNumber(v['yaw']);
    default:
      return false;
  }
}
