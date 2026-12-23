import { clamp } from '../core/math';
import type { ControlInput } from '../physics/PhysicsClient';
import { bindingsForAction, isActionKey } from './keymap';

/**
 * Keyboard → smoothed control axes. Axes ramp toward the pressed direction and return to centre
 * when released, which approximates a spring-loaded stick.
 *
 * Key codes come from keymap.ts (single source of truth). Weapon keys are
 * handled by the combat system; this class owns flight axes + system keys.
 * Space is context-shared: in flight it is 一鍵發射 (combat), on menu /
 * paused / crashed screens it confirms — Enter always confirms.
 */
const codesFor = (action: string): string[] => bindingsForAction(action).map((entry) => entry.code);

const GAME_KEYS = new Set([
  ...codesFor('pitch-up'), ...codesFor('pitch-down'),
  ...codesFor('roll-left'), ...codesFor('roll-right'),
  ...codesFor('yaw-left'), ...codesFor('yaw-right'),
  ...codesFor('throttle-up'), ...codesFor('throttle-down'),
]);
const STICK_KEYS = new Set([
  ...codesFor('pitch-up'), ...codesFor('pitch-down'),
  ...codesFor('roll-left'), ...codesFor('roll-right'),
  ...codesFor('yaw-left'), ...codesFor('yaw-right'),
]);

/** Minimal shape of a keydown event / its target, for the pure guard below. */
export interface GameKeyEventLike {
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  /** A real KeyboardEvent target, or the minimal shape in tests. */
  target?: { tagName?: string; isContentEditable?: boolean } | EventTarget | null;
}

/**
 * Whether a keydown may drive the game at all. Two exclusions:
 *  - Browser/OS chords (Ctrl/Meta/Alt + key, e.g. Ctrl+Shift+R hard
 *    reload) must never trigger game shortcuts — Shift alone is fine
 *    (cannon / ? need it).
 *  - Typing in a form field (play-setup number inputs, selects, settings
 *    sliders): keys belong to the field. Without this, pressing R while
 *    a setup input had focus restarted straight into flight, bypassing
 *    the setup page, and W/A/S/D/arrows were preventDefault-ed away from
 *    the field.
 */
export function isGameKeyEvent(event: GameKeyEventLike): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null | undefined;
  if (target?.isContentEditable) return false;
  const tag = target?.tagName;
  return tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT';
}

export class KeyboardControls {
  readonly state: ControlInput;
  onReset: (() => void) | null = null;
  onManualInput: (() => void) | null = null;
  onThrottleInput: (() => void) | null = null;
  onPause: (() => void) | null = null;
  /** Enter (and Space outside flight): confirm the primary action of whatever overlay is showing. */
  onConfirm: (() => void) | null = null;
  /** C: put the head back straight ahead. */
  onRecenter: (() => void) | null = null;
  /** N: skip the current tutorial step. */
  onSkip: (() => void) | null = null;
  private readonly down = new Set<string>();
  /** Added to the keyboard axes (virtual stick / rudder on touch devices). */
  touch: { pitch: number; roll: number; yaw: number } | null = null;
  /** Added to the keyboard axes (gamepad sticks, standard mapping). */
  gamepad: { pitch: number; roll: number; yaw: number } | null = null;
  private readonly kb = { pitch: 0, roll: 0, yaw: 0 };

  constructor(startThrottle: number) {
    this.state = { throttle: startThrottle, pitch: 0, roll: 0, yaw: 0 };
    window.addEventListener('keydown', (e) => {
      if (!isGameKeyEvent(e as GameKeyEventLike)) return;
      const flying = document.body.dataset.mode === 'flying';
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      // Space fires in flight (combat system); keep it from scrolling /
      // activating a focused dashboard button. Tab cycles targets in flight.
      if (flying && (isActionKey(e.code, 'fire') || isActionKey(e.code, 'cycle-target'))) {
        e.preventDefault();
      }
      if (STICK_KEYS.has(e.code)) this.onManualInput?.();
      if (isActionKey(e.code, 'throttle-up') || isActionKey(e.code, 'throttle-down')) {
        this.onThrottleInput?.();
      }
      if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isActionKey(e.code, 'restart')) this.onReset?.();
        else if (isActionKey(e.code, 'tutorial-skip')) this.onSkip?.();
        else if (isActionKey(e.code, 'look-recenter')) this.onRecenter?.();
        else if (isActionKey(e.code, 'pause')) this.onPause?.();
        else if (e.code === 'Enter' || (isActionKey(e.code, 'confirm') && !flying)) {
          this.onConfirm?.();
        }
      }
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => this.down.clear());
  }

  /** Set the throttle directly (touch slider). */
  setThrottle(v: number): void {
    this.state.throttle = clamp(v, 0, 1);
  }

  /** Back to neutral; used after a simulation reset. */
  reset(startThrottle: number): void {
    Object.assign(this.state, { throttle: startThrottle, pitch: 0, roll: 0, yaw: 0 });
    Object.assign(this.kb, { pitch: 0, roll: 0, yaw: 0 });
  }

  private axis(current: number, neg: boolean, pos: boolean, dt: number, rate = 4, centre = 6): number {
    const target = (pos ? 1 : 0) - (neg ? 1 : 0);
    if (target === 0) {
      const step = centre * dt;
      return Math.abs(current) <= step ? 0 : current - Math.sign(current) * step;
    }
    return clamp(current + target * rate * dt, -1, 1);
  }

  private held(action: string): boolean {
    return codesFor(action).some((code) => this.down.has(code));
  }

  update(dt: number): void {
    const s = this.state;
    // ArrowDown = stick back = nose up (+1)
    const kb = this.kb;
    kb.pitch = this.axis(kb.pitch, this.held('pitch-down'), this.held('pitch-up'), dt);
    kb.roll = this.axis(kb.roll, this.held('roll-left'), this.held('roll-right'), dt);
    kb.yaw = this.axis(kb.yaw, this.held('yaw-left'), this.held('yaw-right'), dt);
    const t = this.touch;
    const g = this.gamepad;
    s.pitch = clamp(kb.pitch + (t?.pitch ?? 0) + (g?.pitch ?? 0), -1, 1);
    s.roll = clamp(kb.roll + (t?.roll ?? 0) + (g?.roll ?? 0), -1, 1);
    s.yaw = clamp(kb.yaw + (t?.yaw ?? 0) + (g?.yaw ?? 0), -1, 1);
    if (this.held('throttle-up')) s.throttle = clamp(s.throttle + 0.4 * dt, 0, 1);
    if (this.held('throttle-down')) s.throttle = clamp(s.throttle - 0.4 * dt, 0, 1);
  }
}
