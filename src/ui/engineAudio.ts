/**
 * CC0 jet-engine ambience. The sound files remain hosted by SFXMint; see ASSET-LICENSES.md.
 * Audio is unlocked from the user's Start/Resume gesture to satisfy browser autoplay policies.
 */
import type { AircraftSnapshot } from '../physics/stateLayout';

const ENGINE_LOOP = 'https://sfxmint.com/dl/jet-engine-02.wav';
const SPOOL_UP = 'https://sfxmint.com/dl/jet-engine-03.mp3';
const AFTERBURNER = 'https://sfxmint.com/dl/jet-engine-01.mp3';

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

export class EngineAudio {
  private readonly engine = new Audio(ENGINE_LOOP);
  private readonly spool = new Audio(SPOOL_UP);
  private readonly afterburner = new Audio(AFTERBURNER);
  private unlocked = false;
  private enabled = false;
  private muted = false;
  private lastAfterburner = false;

  constructor() {
    this.engine.loop = true;
    this.engine.preload = 'none';
    this.engine.volume = 0;
    this.spool.preload = 'none';
    this.afterburner.preload = 'none';
  }

  /** Call synchronously from a user-initiated Start button handler. */
  unlock(): void {
    if (!this.unlocked) {
      this.unlocked = true;
      this.enabled = true;
      this.spool.currentTime = 0;
      void this.spool.play().catch(() => undefined);
    }
    this.playEngine();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.engine.pause();
      this.spool.pause();
      this.afterburner.pause();
      this.engine.volume = 0;
      return;
    }
    this.playEngine();
  }

  toggleMuted(): boolean {
    this.muted = !this.muted;
    if (this.muted) this.engine.volume = 0;
    return this.muted;
  }

  update(snapshot: AircraftSnapshot, active: boolean): void {
    if (!active) this.setEnabled(false);
    if (!active || !this.enabled || !this.unlocked || this.muted) {
      this.engine.volume = 0;
      this.lastAfterburner = snapshot.afterburner;
      return;
    }

    const power = clamp(snapshot.power, 0, 1);
    const mach = clamp(snapshot.mach, 0, 2.5);
    this.engine.volume = clamp(0.07 + power * 0.28, 0, 0.36);
    this.engine.playbackRate = clamp(0.82 + power * 0.34 + mach * 0.025, 0.78, 1.3);

    if (snapshot.afterburner && !this.lastAfterburner) {
      this.afterburner.currentTime = 0;
      void this.afterburner.play().catch(() => undefined);
    }
    this.lastAfterburner = snapshot.afterburner;
  }

  private playEngine(): void {
    if (!this.unlocked || !this.enabled || this.engine.paused) {
      if (this.unlocked && this.enabled) void this.engine.play().catch(() => undefined);
    }
  }
}
