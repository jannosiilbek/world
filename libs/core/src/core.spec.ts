import { describe, expect, it, vi } from 'vitest';
import {
  createControlApi,
  createRng,
  createWorldStore,
  entityId,
  isHumanCommand,
  wrapAngle,
  type HumanState,
} from './index';

const id = entityId('h1');
const state: HumanState = {
  id,
  position: { x: 0, y: 0, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  yaw: 0,
  grounded: true,
  locomotion: 'idle',
  goal: null,
};

describe('isHumanCommand', () => {
  it('accepts valid commands', () => {
    expect(isHumanCommand({ type: 'move', direction: { x: 1, z: 0 }, gait: 'run' })).toBe(true);
    expect(
      isHumanCommand({ type: 'moveTo', target: { x: 1, y: 0, z: 2 }, gait: 'walk', stopDistance: 1 }),
    ).toBe(true);
    expect(isHumanCommand({ type: 'stop' })).toBe(true);
    expect(isHumanCommand({ type: 'jump' })).toBe(true);
    expect(isHumanCommand({ type: 'face', yaw: 1 })).toBe(true);
  });
  it('rejects malformed input', () => {
    for (const bad of [
      null,
      'move',
      { type: 'fly' },
      { type: 'move', direction: { x: NaN, z: 0 }, gait: 'walk' },
      { type: 'move', direction: { x: 1, z: 0 }, gait: 'sprint' },
      { type: 'moveTo', target: { x: 1, z: 0 }, gait: 'walk' },
      { type: 'moveTo', target: { x: 1, y: 0, z: 0 }, gait: 'walk', stopDistance: -1 },
      { type: 'face', yaw: '1' },
    ]) {
      expect(isHumanCommand(bad)).toBe(false);
    }
  });
});

describe('createControlApi', () => {
  it('builds sugar on dispatch and validates', () => {
    const apply = vi.fn();
    const api = createControlApi(id, apply, () => state);
    api.move({ x: 0, z: 1 });
    api.moveTo({ x: 1, y: 0, z: 1 }, { gait: 'run', stopDistance: 0.5 });
    api.jump();
    expect(apply.mock.calls.map((c) => c[0])).toEqual([
      { type: 'move', direction: { x: 0, z: 1 }, gait: 'walk' },
      { type: 'moveTo', target: { x: 1, y: 0, z: 1 }, gait: 'run', stopDistance: 0.5 },
      { type: 'jump' },
    ]);
    expect(() => api.dispatch({ type: 'nope' } as never)).toThrow(TypeError);
    expect(api.getState()).toBe(state);
  });
});

describe('createWorldStore', () => {
  it('registers, selects and unregisters humans', () => {
    const store = createWorldStore();
    const api = createControlApi(id, vi.fn(), () => state);
    const unregister = store.getState().registerHuman(api);
    expect(() => store.getState().registerHuman(api)).toThrow();
    store.getState().select(entityId('ghost'));
    expect(store.getState().selectedId).toBeNull();
    store.getState().select(id);
    expect(store.getState().selectedId).toBe(id);
    unregister();
    expect(store.getState().humans.size).toBe(0);
    expect(store.getState().selectedId).toBeNull();
  });
});

describe('math', () => {
  it('wraps angles and makes deterministic rngs', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(Math.PI);
    expect(wrapAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
    const a = createRng(42);
    const b = createRng(42);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});
