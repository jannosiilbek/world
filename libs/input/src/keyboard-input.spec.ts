import { describe, expect, it } from 'vitest';
import { KeyboardInput } from './index';

const key = (type: 'keydown' | 'keyup', code: string, repeat = false): Event =>
  Object.assign(new Event(type, { cancelable: true }), { code, repeat });

describe('KeyboardInput', () => {
  it('tracks held actions and one-shot presses', () => {
    const target = new EventTarget();
    const input = new KeyboardInput();
    const detach = input.attach(target);

    const down = key('keydown', 'KeyW');
    target.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(input.isActive('moveForward')).toBe(true);
    target.dispatchEvent(key('keydown', 'ArrowUp'));
    target.dispatchEvent(key('keyup', 'KeyW'));
    expect(input.isActive('moveForward')).toBe(true);
    target.dispatchEvent(key('keyup', 'ArrowUp'));
    expect(input.isActive('moveForward')).toBe(false);

    target.dispatchEvent(key('keydown', 'Space'));
    target.dispatchEvent(key('keydown', 'Space', true));
    expect(input.consumePressed('jump')).toBe(true);
    expect(input.consumePressed('jump')).toBe(false);

    detach();
    target.dispatchEvent(key('keydown', 'KeyD'));
    expect(input.isActive('moveRight')).toBe(false);
  });

  it('clears on blur and ignores unbound keys and typing', () => {
    const target = new EventTarget();
    const input = new KeyboardInput();
    input.attach(target);
    const unbound = key('keydown', 'KeyQ');
    target.dispatchEvent(unbound);
    expect(unbound.defaultPrevented).toBe(false);

    target.dispatchEvent(key('keydown', 'ShiftLeft'));
    target.dispatchEvent(new Event('blur'));
    expect(input.isActive('run')).toBe(false);

    const typed = key('keydown', 'KeyW');
    Object.defineProperty(typed, 'target', { value: { tagName: 'INPUT' } });
    target.dispatchEvent(typed);
    expect(input.isActive('moveForward')).toBe(false);
  });
});
