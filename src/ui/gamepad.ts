/**
 * Basic gamepad support (standard mapping): left stick = pitch/roll,
 * right stick Y = throttle trim, triggers/buttons for weapons and systems.
 * Pure mapping functions are unit-tested; the poller only reads
 * navigator.getGamepads() and emits the same events the keyboard paths use,
 * so every existing system (lock, fire, countermeasures, pause) works
 * unchanged. Keyboard/touch remain fully functional alongside it.
 */
export interface GamepadAxes {
  pitch: number; // +1 = stick back / nose up
  roll: number; // +1 = right
  yaw: number; // +1 = right rudder
  throttleDelta: number; // per-second throttle change from right stick / triggers
}

export const GAMEPAD_DEADZONE = 0.14;

export function applyDeadzone(value: number, deadzone = GAMEPAD_DEADZONE): number {
  const v = Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0));
  if (Math.abs(v) <= deadzone) return 0;
  return Math.sign(v) * ((Math.abs(v) - deadzone) / (1 - deadzone));
}

/** Standard-mapping axes: [leftX, leftY, rightX, rightY]. */
export function mapGamepadAxes(axes: readonly number[]): GamepadAxes {
  const [lx = 0, ly = 0, rx = 0, ry = 0] = axes;
  return {
    // Left stick pulled back (positive Y) = nose up (+1), matching
    // ArrowDown / touch ▼ in the shared control axes.
    pitch: applyDeadzone(ly),
    roll: applyDeadzone(lx),
    yaw: applyDeadzone(rx),
    // Right stick up = more throttle.
    throttleDelta: -applyDeadzone(ry) * 0.55,
  };
}

export type GamepadAction =
  | 'fire' | 'cycle-weapon' | 'cannon' | 'chaff' | 'flare'
  | 'cycle-target' | 'lock' | 'pause' | 'recenter' | 'autopilot';

/** Standard-mapping button index → action (Xbox/PlayStation layout). */
export const GAMEPAD_BUTTONS: Readonly<Record<number, GamepadAction>> = {
  0: 'fire', // A / Cross
  1: 'cycle-weapon', // B / Circle
  2: 'cannon', // X / Square (held)
  3: 'lock', // Y / Triangle
  4: 'chaff', // LB / L1
  5: 'flare', // RB / R1
  8: 'recenter', // Back / Share
  9: 'pause', // Start / Options
  10: 'cycle-target', // L3
  11: 'autopilot', // R3
};

export interface GamepadHandlers {
  onAxes(axes: GamepadAxes, dt: number): void;
  onAction(action: GamepadAction, pressed: boolean): void;
  onConnected?(id: string): void;
}

/** Polls the first connected gamepad each animation frame while running. */
export class GamepadPoller {
  private raf = 0;
  private last = 0;
  private pressed = new Set<number>();
  connectedId: string | null = null;

  constructor(private readonly handlers: GamepadHandlers) {}

  start(): void {
    if (this.raf) return;
    const loop = (now: number): void => {
      this.raf = requestAnimationFrame(loop);
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
      this.last = now;
      this.pollOnce(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.releaseAll();
  }

  /** Emit release edges for every held button. Without this a disconnect
   *  (or pad swap) while the cannon button is held leaves the consumer's
   *  held-state stuck on, and it resumes firing on reconnect. */
  private releaseAll(): void {
    for (const index of this.pressed) {
      const action = GAMEPAD_BUTTONS[index];
      if (action) this.handlers.onAction(action, false);
    }
    this.pressed.clear();
  }

  /** One poll step; public so tests can drive disconnect/reconnect. */
  pollOnce(dt: number): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads
      ? navigator.getGamepads() : [];
    const pad = [...pads].find((p): p is Gamepad => Boolean(p?.connected));
    if (!pad) {
      if (this.connectedId) {
        this.connectedId = null;
        this.releaseAll();
        this.handlers.onAxes({ pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 }, dt);
      }
      return;
    }
    if (this.connectedId !== pad.id) {
      if (this.connectedId) this.releaseAll(); // swapped pads mid-hold
      this.connectedId = pad.id;
      this.handlers.onConnected?.(pad.id);
    }
    this.handlers.onAxes(mapGamepadAxes(pad.axes), dt);
    pad.buttons.forEach((button, index) => {
      const action = GAMEPAD_BUTTONS[index];
      if (!action) return;
      const down = button.pressed || button.value > 0.5;
      if (down && !this.pressed.has(index)) {
        this.pressed.add(index);
        this.handlers.onAction(action, true);
      } else if (!down && this.pressed.has(index)) {
        this.pressed.delete(index);
        this.handlers.onAction(action, false);
      }
    });
  }
}
