import type { WarningDef } from '../physics/warnings';
import {
  channelGain,
  clampAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  shouldDuckForWarning,
  type AudioSettings,
} from './audioSettings';

/**
 * Cockpit aural warnings (WebAudio oscillator tones, no assets). The AudioContext is created lazily
 * on unlock() / first update after a user gesture, as browsers require; unlock() is idempotent and
 * resumes a suspended context, so installAudioUnlock() can call it on every gesture.
 * Pattern per tone: continuous = steady, fast = 4 Hz beeps, slow = 1.5 Hz beeps, chime = one short ping.
 * Level follows the `warnings` channel × master. While a warning sounds it periodically
 * dispatches `cfs:audio-duck` so effects/engine buses duck underneath it.
 */
export class WarningAudio {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private osc: OscillatorNode | null = null;
  private lastChime = -1;
  private lastDuckAt = -Infinity;
  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };

  /** Back-compat mute flag; kept in sync with settings.muted. */
  get muted(): boolean {
    return this.settings.muted;
  }

  set muted(value: boolean) {
    this.settings = { ...this.settings, muted: value };
    if (value) this.silence();
  }

  /** Apply volume settings live (warnings channel × master; muted silences). */
  setVolumes(settings: AudioSettings): void {
    this.settings = clampAudioSettings(settings);
    if (this.settings.muted) this.silence();
  }

  get volumes(): AudioSettings {
    return { ...this.settings };
  }

  /** Create/resume the context. Safe to call repeatedly, from any user gesture. */
  unlock(): void {
    if (!this.ensure() || !this.ctx) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
  }

  private ensure(): boolean {
    if (this.ctx) return true;
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return false;
      this.ctx = new Ctor();
      // Gentle limiter so warning + effects summing never clips harshly.
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -12;
      limiter.ratio.value = 12;
      limiter.connect(this.ctx.destination);
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 0;
      this.osc = this.ctx.createOscillator();
      this.osc.type = 'square';
      this.osc.connect(this.gain).connect(limiter);
      this.osc.start();
      return true;
    } catch {
      return false;
    }
  }

  /** Call every frame with the highest-priority active warning (or null). */
  update(top: WarningDef | null, nowMs: number): void {
    if (!this.ensure() || !this.ctx || !this.gain || !this.osc) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    let level = 0;
    if (top && !this.settings.muted) {
      const t = nowMs / 1000;
      switch (top.tone) {
        case 'continuous':
          this.osc.frequency.value = 880;
          level = 0.06;
          break;
        case 'fast':
          this.osc.frequency.value = top.level === 3 ? 1200 : 900;
          level = Math.floor(t * 8) % 2 === 0 ? 0.07 : 0;
          break;
        case 'slow':
          this.osc.frequency.value = 660;
          level = Math.floor(t * 3) % 2 === 0 ? 0.05 : 0;
          break;
        case 'chime':
          if (nowMs - this.lastChime > 4000) this.lastChime = nowMs;
          this.osc.frequency.value = 520;
          level = nowMs - this.lastChime < 250 ? 0.05 : 0;
          break;
        default:
          break;
      }
      // Ask effects/engine buses to duck under an audible warning (throttled).
      // shouldDuckForWarning: warnings volume 0 must not duck anything.
      if (shouldDuckForWarning(level, this.settings) && nowMs - this.lastDuckAt >= 400) {
        this.lastDuckAt = nowMs;
        window.dispatchEvent(new CustomEvent('cfs:audio-duck', { detail: { source: 'warning' } }));
      }
    }
    this.gain.gain.setTargetAtTime(level * channelGain(this.settings, 'warnings'), this.ctx.currentTime, 0.01);
  }

  silence(): void {
    if (this.ctx && this.gain) this.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
  }
}
