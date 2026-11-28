export type InputAction = 'moveForward' | 'moveBackward' | 'moveLeft' | 'moveRight' | 'run' | 'jump';

type Letter =
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'I'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'O'
  | 'P'
  | 'Q'
  | 'R'
  | 'S'
  | 'T'
  | 'U'
  | 'V'
  | 'W'
  | 'X'
  | 'Y'
  | 'Z';
type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

/** Physical key, as in KeyboardEvent.code (layout independent: WASD stays WASD on AZERTY). */
export type KeyCode =
  | `Key${Letter}`
  | `Digit${Digit}`
  | `Arrow${'Up' | 'Down' | 'Left' | 'Right'}`
  | `${'Shift' | 'Control' | 'Alt' | 'Meta'}${'Left' | 'Right'}`
  | 'Space'
  | 'Enter'
  | 'Escape'
  | 'Tab';

export type KeyBindings = Readonly<Record<InputAction, readonly KeyCode[]>>;

export const DEFAULT_KEY_BINDINGS: KeyBindings = {
  moveForward: ['KeyW', 'ArrowUp'],
  moveBackward: ['KeyS', 'ArrowDown'],
  moveLeft: ['KeyA', 'ArrowLeft'],
  moveRight: ['KeyD', 'ArrowRight'],
  run: ['ShiftLeft', 'ShiftRight'],
  jump: ['Space'],
};

/** Anything that can answer "is this action held / was it just pressed". */
export interface ActionSource {
  isActive(action: InputAction): boolean;
  /** True once per press; clears the press. */
  consumePressed(action: InputAction): boolean;
}

interface KeyEventLike extends Event {
  readonly code: string;
  readonly repeat: boolean;
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  return (
    el.isContentEditable === true ||
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT'
  );
}

export class KeyboardInput implements ActionSource {
  private readonly actionsByCode = new Map<string, InputAction[]>();
  private readonly down = new Set<string>();
  private readonly pressed = new Set<InputAction>();

  constructor(private readonly bindings: KeyBindings = DEFAULT_KEY_BINDINGS) {
    for (const [action, codes] of Object.entries(bindings) as [InputAction, readonly KeyCode[]][]) {
      for (const code of codes)
        this.actionsByCode.set(code, [...(this.actionsByCode.get(code) ?? []), action]);
    }
  }

  isActive(action: InputAction): boolean {
    return this.bindings[action].some((code) => this.down.has(code));
  }

  consumePressed(action: InputAction): boolean {
    return this.pressed.delete(action);
  }

  clear(): void {
    this.down.clear();
    this.pressed.clear();
  }

  /** Listens on the target (usually window). Returns detach. */
  attach(target: EventTarget): () => void {
    const onKeyDown = (e: Event): void => {
      const { code, repeat } = e as KeyEventLike;
      const actions = this.actionsByCode.get(code);
      if (!actions || isTyping(e.target)) return;
      e.preventDefault();
      if (!repeat) for (const a of actions) if (!this.isActive(a)) this.pressed.add(a);
      this.down.add(code);
    };
    const onKeyUp = (e: Event): void => {
      this.down.delete((e as KeyEventLike).code);
    };
    const onBlur = (): void => this.clear();
    target.addEventListener('keydown', onKeyDown);
    target.addEventListener('keyup', onKeyUp);
    target.addEventListener('blur', onBlur);
    return () => {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
      this.clear();
    };
  }
}
