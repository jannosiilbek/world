import { createControlApi, entityId, type HumanCommand, type HumanState } from '@world/core';
import type { ActionSource, InputAction } from '@world/input';
import { describe, expect, it } from 'vitest';
import { ControlRouter, KeyboardController, WanderAiController, type ControllerContext } from './index';

function fakeHuman(name = 'h') {
  const id = entityId(name);
  const commands: HumanCommand[] = [];
  let state: HumanState = {
    id,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    yaw: 0,
    grounded: true,
    locomotion: 'idle',
    goal: null,
  };
  const api = createControlApi(
    id,
    (c) => {
      commands.push(c);
      state = {
        ...state,
        goal: c.type === 'move' || c.type === 'moveTo' ? c : c.type === 'stop' ? null : state.goal,
      };
    },
    () => state,
  );
  return { api, commands, arrive: () => (state = { ...state, goal: null }) };
}

class FakeInput implements ActionSource {
  held = new Set<InputAction>();
  pressed = new Set<InputAction>();
  isActive = (a: InputAction) => this.held.has(a);
  consumePressed = (a: InputAction) => this.pressed.delete(a);
}

const ctx = (over: Partial<ControllerContext> = {}): ControllerContext => ({
  dt: 1 / 60,
  time: 0,
  cameraForward: { x: 0, z: -1 },
  humans: new Map(),
  ...over,
});

describe('KeyboardController', () => {
  it('moves camera-relative, dedupes and stops', () => {
    const { api, commands } = fakeHuman();
    const input = new FakeInput();
    const c = new KeyboardController(input);
    c.attach(api);

    c.update(ctx());
    expect(commands).toEqual([{ type: 'stop' }]);

    input.held.add('moveForward');
    c.update(ctx());
    c.update(ctx());
    expect(commands.slice(1)).toEqual([{ type: 'move', direction: { x: 0, z: -1 }, gait: 'walk' }]);

    // Camera looking +X: "right" is +Z.
    input.held.clear();
    input.held.add('moveRight').add('run');
    c.update(ctx({ cameraForward: { x: 1, z: 0 } }));
    expect(commands.at(-1)).toEqual({ type: 'move', direction: { x: 0, z: 1 }, gait: 'run' });

    input.pressed.add('jump');
    c.update(ctx({ cameraForward: { x: 1, z: 0 } }));
    expect(commands.at(-1)).toEqual({ type: 'jump' });

    c.detach();
    expect(commands.at(-1)).toEqual({ type: 'stop' });
  });

  it('normalizes diagonals', () => {
    const { api, commands } = fakeHuman();
    const input = new FakeInput();
    input.held.add('moveForward').add('moveLeft');
    const c = new KeyboardController(input);
    c.attach(api);
    c.update(ctx());
    const move = commands[0];
    expect(move?.type).toBe('move');
    if (move?.type === 'move') expect(Math.hypot(move.direction.x, move.direction.z)).toBeCloseTo(1);
  });
});

describe('WanderAiController', () => {
  it('pauses, walks to points near home, repeats; deterministic per seed', () => {
    const run = () => {
      const h = fakeHuman();
      const c = new WanderAiController({ seed: 3, radius: 5, pause: [1, 1] });
      c.attach(h.api);
      for (let t = 0; t < 2; t += 0.1) c.update(ctx({ time: t }));
      h.arrive();
      for (let t = 2; t < 4; t += 0.1) c.update(ctx({ time: t }));
      return h.commands;
    };
    const commands = run();
    const moves = commands.filter((c) => c.type === 'moveTo');
    expect(moves).toHaveLength(2);
    for (const m of moves)
      if (m.type === 'moveTo') expect(Math.hypot(m.target.x, m.target.z)).toBeLessThanOrEqual(5);
    expect(run()).toEqual(commands);
  });
});

describe('ControlRouter', () => {
  it('swaps controllers and detaches the old one', () => {
    const a = fakeHuman('a');
    const router = new ControlRouter();
    const kb = new KeyboardController(new FakeInput());
    const ai = new WanderAiController();
    router.assign(a.api, ai);
    expect(router.controllerOf(a.api.id)).toBe(ai);
    router.assign(a.api, kb);
    expect(a.commands.at(-1)).toEqual({ type: 'stop' }); // ai detached
    expect(router.controllerOf(a.api.id)).toBe(kb);
    router.update(ctx());
    router.release(a.api.id);
    expect(router.controllerOf(a.api.id)).toBeNull();
    expect(router.ids()).toEqual([]);
  });
});
