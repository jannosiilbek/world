import { describe, expect, it } from 'vitest';
import { HumanMotor } from './human-motor';

/** Simulates a flat floor at y=0 and lets the motor run for `seconds`. */
function simulate(motor: HumanMotor, seconds: number, start = { x: 0, y: 0, z: 0 }) {
  const dt = 1 / 60;
  const pos = { ...start };
  let grounded = pos.y <= 0;
  let maxY = pos.y;
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    const v = motor.step({ dt, position: pos, grounded });
    pos.x += v.x * dt;
    pos.z += v.z * dt;
    pos.y = Math.max(0, pos.y + v.y * dt);
    grounded = pos.y <= 0;
    maxY = Math.max(maxY, pos.y);
    motor.correct({ x: v.x, y: grounded ? 0 : v.y, z: v.z }, grounded);
  }
  return { pos, grounded, maxY };
}

describe('HumanMotor', () => {
  it('accelerates to walk and run speed and decelerates on stop', () => {
    const m = new HumanMotor();
    m.apply({ type: 'move', direction: { x: 1, z: 0 }, gait: 'walk' });
    simulate(m, 1);
    expect(m.horizontalSpeed).toBeCloseTo(1.5);
    expect(m.locomotion(true)).toBe('walk');
    m.apply({ type: 'move', direction: { x: 1, z: 0 }, gait: 'run' });
    simulate(m, 1);
    expect(m.horizontalSpeed).toBeCloseTo(4.5);
    expect(m.locomotion(true)).toBe('run');
    m.apply({ type: 'stop' });
    simulate(m, 1);
    expect(m.horizontalSpeed).toBe(0);
    expect(m.locomotion(true)).toBe('idle');
  });

  it('turns smoothly to face the movement direction', () => {
    const m = new HumanMotor();
    m.apply({ type: 'move', direction: { x: 1, z: 0 }, gait: 'walk' });
    m.step({ dt: 1 / 60, position: { x: 0, y: 0, z: 0 }, grounded: true });
    expect(m.yaw).toBeGreaterThan(0);
    expect(m.yaw).toBeLessThan(Math.PI / 2);
    simulate(m, 1);
    expect(m.yaw).toBeCloseTo(Math.PI / 2, 3);
  });

  it('face sets yaw when idle', () => {
    const m = new HumanMotor();
    m.apply({ type: 'face', yaw: -Math.PI / 2 });
    simulate(m, 1);
    expect(m.yaw).toBeCloseTo(-Math.PI / 2, 3);
  });

  it('jumps only when grounded and lands again', () => {
    const m = new HumanMotor();
    m.apply({ type: 'jump' });
    const air = simulate(m, 0.2);
    expect(air.grounded).toBe(false);
    m.apply({ type: 'jump' }); // ignored mid-air
    const landed = simulate(m, 1.5, air.pos);
    expect(landed.grounded).toBe(true);
    expect(landed.maxY).toBeGreaterThan(0.5);
    expect(landed.maxY).toBeLessThan(0.8);
  });

  it('moveTo arrives, stops and clears its goal', () => {
    const m = new HumanMotor();
    m.apply({ type: 'moveTo', target: { x: 3, y: 0, z: 4 }, gait: 'run', stopDistance: 0.2 });
    const { pos } = simulate(m, 5);
    expect(Math.hypot(pos.x - 3, pos.z - 4)).toBeLessThan(0.3);
    expect(m.goal).toBeNull();
    simulate(m, 1, pos);
    expect(m.horizontalSpeed).toBe(0);
  });

  it('clamps over-long directions to full speed', () => {
    const m = new HumanMotor();
    m.apply({ type: 'move', direction: { x: 10, z: 0 }, gait: 'walk' });
    simulate(m, 1);
    expect(m.horizontalSpeed).toBeCloseTo(1.5);
  });
});
