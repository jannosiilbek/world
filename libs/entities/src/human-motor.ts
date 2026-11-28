import {
  planarLength,
  wrapAngle,
  type HumanCommand,
  type Locomotion,
  type MoveCommand,
  type MoveToCommand,
  type Vec3,
} from '@world/core';

export interface MotorTuning {
  /** m/s */
  readonly walkSpeed: number;
  readonly runSpeed: number;
  /** m/s² when speeding up / slowing down on the ground. */
  readonly acceleration: number;
  readonly deceleration: number;
  /** Fraction of ground acceleration available in the air. */
  readonly airControl: number;
  /** Yaw smoothing rate (1/s); higher turns faster. */
  readonly turnRate: number;
  /** m/s², negative. */
  readonly gravity: number;
  /** Initial upward speed of a jump (m/s). */
  readonly jumpSpeed: number;
  /** moveTo slows down inside this radius (m). */
  readonly arrivalRadius: number;
  readonly defaultStopDistance: number;
}

export const DEFAULT_MOTOR_TUNING: MotorTuning = {
  walkSpeed: 1.5,
  runSpeed: 4.5,
  acceleration: 12,
  deceleration: 16,
  airControl: 0.25,
  turnRate: 12,
  gravity: -20,
  jumpSpeed: 5,
  arrivalRadius: 1.2,
  defaultStopDistance: 0.25,
};

export interface MotorStepInput {
  readonly dt: number;
  /** Current feet position. */
  readonly position: Vec3;
  readonly grounded: boolean;
}

/**
 * Pure locomotion model: turns commands into a desired velocity each physics step.
 * The physics layer moves the body and feeds back what actually happened via `correct`.
 */
export class HumanMotor {
  readonly tuning: MotorTuning;
  private goalCmd: MoveCommand | MoveToCommand | null = null;
  private facing: number | null = null;
  private jumpQueued = false;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private yawValue: number;

  constructor(tuning: Partial<MotorTuning> = {}, initialYaw = 0) {
    this.tuning = { ...DEFAULT_MOTOR_TUNING, ...tuning };
    this.yawValue = initialYaw;
  }

  get yaw(): number {
    return this.yawValue;
  }
  get velocity(): Vec3 {
    return { x: this.vx, y: this.vy, z: this.vz };
  }
  get goal(): MoveCommand | MoveToCommand | null {
    return this.goalCmd;
  }
  get horizontalSpeed(): number {
    return Math.hypot(this.vx, this.vz);
  }

  locomotion(grounded: boolean): Locomotion {
    if (!grounded) return 'airborne';
    const s = this.horizontalSpeed;
    if (s < 0.15) return 'idle';
    return s < (this.tuning.walkSpeed + this.tuning.runSpeed) / 2 ? 'walk' : 'run';
  }

  apply(cmd: HumanCommand): void {
    switch (cmd.type) {
      case 'move':
      case 'moveTo':
        this.goalCmd = cmd;
        this.facing = null;
        break;
      case 'stop':
        this.goalCmd = null;
        break;
      case 'jump':
        this.jumpQueued = true;
        break;
      case 'face':
        this.facing = cmd.yaw;
        break;
    }
  }

  /** Advances one step and returns the desired velocity (m/s) for the character controller. */
  step({ dt, position, grounded }: MotorStepInput): Vec3 {
    const t = this.tuning;
    let tx = 0;
    let tz = 0;
    const goal = this.goalCmd;
    if (goal?.type === 'move') {
      const len = planarLength(goal.direction);
      const scale = len > 1 ? 1 / len : 1;
      const speed = goal.gait === 'run' ? t.runSpeed : t.walkSpeed;
      tx = goal.direction.x * scale * speed;
      tz = goal.direction.z * scale * speed;
    } else if (goal?.type === 'moveTo') {
      const dx = goal.target.x - position.x;
      const dz = goal.target.z - position.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= (goal.stopDistance ?? t.defaultStopDistance)) {
        this.goalCmd = null;
      } else {
        const max = goal.gait === 'run' ? t.runSpeed : t.walkSpeed;
        const speed = max * Math.min(1, dist / t.arrivalRadius);
        tx = (dx / dist) * Math.max(speed, 0.3);
        tz = (dz / dist) * Math.max(speed, 0.3);
      }
    }

    // Horizontal: accelerate towards target velocity, capped per step.
    const speeding = Math.hypot(tx, tz) > this.horizontalSpeed;
    const rate = (speeding ? t.acceleration : t.deceleration) * (grounded ? 1 : t.airControl);
    const ex = tx - this.vx;
    const ez = tz - this.vz;
    const err = Math.hypot(ex, ez);
    const maxDelta = rate * dt;
    if (err <= maxDelta) {
      this.vx = tx;
      this.vz = tz;
    } else {
      this.vx += (ex / err) * maxDelta;
      this.vz += (ez / err) * maxDelta;
    }

    // Vertical.
    if (grounded && this.jumpQueued) this.vy = t.jumpSpeed;
    else if (grounded && this.vy <= 0)
      this.vy = -1; // keep pressed onto slopes
    else this.vy += t.gravity * dt;
    this.jumpQueued = false;

    // Facing: movement direction wins, then an explicit face command.
    const desiredYaw = Math.hypot(tx, tz) > 0.05 ? Math.atan2(tx, tz) : this.facing;
    if (desiredYaw !== null) {
      this.yawValue = wrapAngle(
        this.yawValue + wrapAngle(desiredYaw - this.yawValue) * (1 - Math.exp(-t.turnRate * dt)),
      );
    }
    return this.velocity;
  }

  /** Feed back the velocity the physics actually achieved (walls, slopes, landing). */
  correct(actual: Vec3, grounded: boolean): void {
    this.vx = actual.x;
    this.vz = actual.z;
    if (grounded && this.vy <= 0) this.vy = 0;
    else if (this.vy > 0 && actual.y < this.vy * 0.5) this.vy = Math.min(this.vy, actual.y); // bumped head
  }
}
