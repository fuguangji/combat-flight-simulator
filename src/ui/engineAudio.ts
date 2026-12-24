/**
 * CC0 jet-engine ambience. The sound files remain hosted by SFXMint; see ASSET-LICENSES.md.
 * Audio is unlocked from a user gesture to satisfy browser autoplay policies; unlock() is
 * idempotent, so installAudioUnlock() can call it on any pointer/key/touch gesture.
 *
 * Reliability: if the hosted loop fails (error event, play() rejection other than the
 * autoplay NotAllowedError, or no playable data within a few seconds), a procedural
 * WebAudio fallback (oscillator + filtered noise, pitch/level following power/mach/
 * afterburner) takes over so the engine is never silent. If the hosted file later
 * becomes playable, the fallback fades out and the original recording resumes.
 * Level follows the `engine` channel × master and ducks under `cfs:audio-duck`.
 */
import type { AircraftSnapshot } from '../physics/stateLayout';
import {
  channelGain,
  clampAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  DUCK_FACTOR,
  DUCK_HOLD_MS,
  type AudioSettings,
} from './audioSettings';

const ENGINE_LOOP = 'https://sfxmint.com/dl/jet-engine-02.wav';
const SPOOL_UP = 'https://sfxmint.com/dl/jet-engine-03.mp3';
const AFTERBURNER = 'https://sfxmint.com/dl/jet-engine-01.mp3';
/** Give the hosted loop this long to produce playable data before falling back. */
const LOAD_TIMEOUT_MS = 6000;

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

interface FallbackGraph {
  ctx: AudioContext;
  gain: GainNode;
  osc: OscillatorNode;
  sub: OscillatorNode;
  noiseFilter: BiquadFilterNode;
  noiseGain: GainNode;
}

export class EngineAudio {
  private readonly engine = new Audio(ENGINE_LOOP);
  private readonly spool = new Audio(SPOOL_UP);
  private readonly afterburner = new Audio(AFTERBURNER);
  private unlocked = false;
  private enabled = false;
  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
  private lastAfterburner = false;
  private externalOk = false;
  private externalFailed = false;
  private loadTimer = 0;
  private fallback: FallbackGraph | null = null;
  private lastSnapshot: AircraftSnapshot | null = null;
  private lastActive = false;
  private duckUntil = 0;
  private duckTimer = 0;
  private spoolPending = false;

  constructor() {
    this.engine.loop = true;
    this.engine.preload = 'none';
    this.engine.volume = 0;
    this.spool.preload = 'none';
    this.afterburner.preload = 'none';
    const markOk = (): void => {
      this.externalOk = true;
      this.externalFailed = false;
      window.clearTimeout(this.loadTimer);
      this.applyLevels();
    };
    this.engine.addEventListener('canplay', markOk);
    this.engine.addEventListener('playing', markOk);
    this.engine.addEventListener('error', () => this.failExternal());
    // Spool/afterburner one-shots failing is non-fatal: the loop (or fallback) carries on.
    this.spool.addEventListener('error', () => undefined);
    this.afterburner.addEventListener('error', () => undefined);
    window.addEventListener('cfs:audio-duck', () => {
      this.duckUntil = performance.now() + DUCK_HOLD_MS;
      this.applyLevels();
      window.clearTimeout(this.duckTimer);
      this.duckTimer = window.setTimeout(() => this.applyLevels(), DUCK_HOLD_MS + 30);
    });
  }

  /** Call synchronously from any user gesture; safe to repeat. */
  unlock(): void {
    if (!this.unlocked) {
      this.unlocked = true;
      this.enabled = true;
      // Spool-up waits for the first audible flight frame, so unlocking from a
      // menu click (installAudioUnlock) does not blare the spool in the menus.
      this.spoolPending = true;
      this.armLoadTimeout();
    }
    if (this.fallback && this.fallback.ctx.state === 'suspended') {
      void this.fallback.ctx.resume().catch(() => undefined);
    }
    this.playEngine();
    this.applyLevels();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.engine.pause();
      this.spool.pause();
      this.afterburner.pause();
      this.engine.volume = 0;
      this.applyLevels();
      return;
    }
    this.playEngine();
    this.applyLevels();
  }

  /** Apply volume settings live (engine channel × master; muted silences loop + fallback). */
  setVolumes(settings: AudioSettings): void {
    this.settings = clampAudioSettings(settings);
    this.applyLevels();
  }

  get volumes(): AudioSettings {
    return { ...this.settings };
  }

  toggleMuted(): boolean {
    this.settings = { ...this.settings, muted: !this.settings.muted };
    this.applyLevels();
    return this.settings.muted;
  }

  /** True while the procedural fallback is carrying the engine sound. */
  get usingFallback(): boolean {
    return this.externalFailed && !this.externalOk;
  }

  update(snapshot: AircraftSnapshot, active: boolean): void {
    this.lastSnapshot = snapshot;
    this.lastActive = active;
    if (!active) this.setEnabled(false);
    if (snapshot.afterburner && !this.lastAfterburner && active && this.enabled && this.unlocked
      && !this.settings.muted && this.externalOk) {
      this.afterburner.currentTime = 0;
      this.afterburner.volume = this.channelLevel() * 0.9;
      void this.afterburner.play().catch(() => undefined);
    }
    this.lastAfterburner = snapshot.afterburner;
    this.applyLevels();
  }

  private channelLevel(): number {
    const ducked = performance.now() < this.duckUntil;
    return channelGain(this.settings, 'engine') * (ducked ? DUCK_FACTOR : 1);
  }

  private audible(): boolean {
    return this.unlocked && this.enabled && this.lastActive && !this.settings.muted
      && Boolean(this.lastSnapshot) && !this.lastSnapshot?.crashed;
  }

  /** Single place that pushes current state into element volumes + fallback graph. */
  private applyLevels(): void {
    const snap = this.lastSnapshot;
    const level = this.channelLevel();
    if (!snap || !this.audible()) {
      this.engine.volume = 0;
      // One-shots too: mute / volume 0 must silence a spool or afterburner
      // clip already playing, not just the loop.
      this.spool.volume = 0;
      this.afterburner.volume = 0;
      if (this.fallback) {
        this.fallback.gain.gain.setTargetAtTime(0, this.fallback.ctx.currentTime, 0.12);
      }
      return;
    }
    // Keep playing one-shots on the live channel level (slider/mute/duck),
    // not the level captured when they triggered.
    this.spool.volume = clamp(level * 0.8, 0, 1);
    this.afterburner.volume = clamp(level * 0.9, 0, 1);
    if (this.spoolPending) {
      this.spoolPending = false;
      this.spool.currentTime = 0;
      this.spool.volume = level * 0.8;
      void this.spool.play().catch(() => undefined);
    }
    const power = clamp(snap.power, 0, 1);
    const mach = clamp(snap.mach, 0, 2.5);
    if (this.externalOk && !this.externalFailed) {
      this.engine.volume = clamp((0.07 + power * 0.28) * level, 0, 0.4);
      this.engine.playbackRate = clamp(0.82 + power * 0.34 + mach * 0.025, 0.78, 1.3);
      if (this.fallback) {
        this.fallback.gain.gain.setTargetAtTime(0, this.fallback.ctx.currentTime, 0.25);
      }
      return;
    }
    // Hosted file not (yet) playable: procedural engine so there is never silence.
    this.engine.volume = 0;
    const fb = this.ensureFallback();
    if (!fb) return;
    if (fb.ctx.state === 'suspended') void fb.ctx.resume().catch(() => undefined);
    const t = fb.ctx.currentTime;
    const ab = snap.afterburner ? 1 : 0;
    const baseHz = 52 + power * 135 + mach * 26 + ab * 55;
    fb.osc.frequency.setTargetAtTime(baseHz, t, 0.12);
    fb.sub.frequency.setTargetAtTime(baseHz * 0.5, t, 0.12);
    fb.noiseFilter.frequency.setTargetAtTime(420 + power * 1500 + mach * 500 + ab * 900, t, 0.15);
    fb.noiseGain.gain.setTargetAtTime(0.35 + power * 0.65 + ab * 0.5, t, 0.15);
    fb.gain.gain.setTargetAtTime(
      clamp((0.035 + power * 0.11 + ab * 0.05) * level, 0, 0.22), t, 0.12);
  }

  private ensureFallback(): FallbackGraph | null {
    if (this.fallback) return this.fallback;
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      const ctx = new Ctor();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -12;
      limiter.ratio.value = 12;
      limiter.connect(ctx.destination);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(limiter);
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 70;
      const oscFilter = ctx.createBiquadFilter();
      oscFilter.type = 'lowpass';
      oscFilter.frequency.value = 620;
      const oscGain = ctx.createGain();
      oscGain.gain.value = 0.5;
      osc.connect(oscFilter).connect(oscGain).connect(gain);
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.value = 35;
      const subGain = ctx.createGain();
      subGain.gain.value = 0.7;
      sub.connect(subGain).connect(gain);
      const noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = noiseBuffer.getChannelData(0);
      let brown = 0;
      for (let i = 0; i < data.length; i++) {
        // Pinkish/brownish noise reads as jet roar rather than hiss.
        brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
        data[i] = brown * 3.2;
      }
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      noise.loop = true;
      const noiseFilter = ctx.createBiquadFilter();
      noiseFilter.type = 'bandpass';
      noiseFilter.frequency.value = 700;
      noiseFilter.Q.value = 0.55;
      const noiseGain = ctx.createGain();
      noiseGain.gain.value = 0.5;
      noise.connect(noiseFilter).connect(noiseGain).connect(gain);
      osc.start();
      sub.start();
      noise.start();
      this.fallback = { ctx, gain, osc, sub, noiseFilter, noiseGain };
      return this.fallback;
    } catch {
      return null;
    }
  }

  private failExternal(): void {
    if (this.externalOk) return; // a late error after successful playback: keep the recording
    this.externalFailed = true;
    window.clearTimeout(this.loadTimer);
    this.applyLevels();
  }

  private armLoadTimeout(): void {
    window.clearTimeout(this.loadTimer);
    this.loadTimer = window.setTimeout(() => {
      if (!this.externalOk && this.engine.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
        this.failExternal();
      }
    }, LOAD_TIMEOUT_MS);
  }

  private playEngine(): void {
    if (!this.unlocked || !this.enabled || !this.engine.paused) return;
    void this.engine.play().catch((error: unknown) => {
      // NotAllowedError = autoplay policy, not a broken file: retry on the next gesture.
      if ((error as { name?: string } | null)?.name !== 'NotAllowedError') this.failExternal();
    });
  }
}
