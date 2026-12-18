/**
 * Procedural environmental soundscape.
 *
 * External ambience is spatially attenuated by source distance and altitude, then filtered
 * by canopy state, plus airspeed-driven wind noise and stall-buffet / over-g airframe
 * sounds from the flight snapshot. Level follows the `engine` channel x master
 * (see audioSettings.ts); unlock() is idempotent and resumes a suspended context.
 * The current world has coastline/water biomes and airport facilities,
 * but no authored city districts; the urban bed therefore represents ground activity around
 * airport terminal/building zones until proper settlement zones are added.
 */
import type { AircraftSnapshot } from '../physics/stateLayout';
import {
  channelGain,
  clampAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  SoundThrottle,
  type AudioSettings,
} from './audioSettings';
import { RUNWAYS } from '../world/sites';
import { sampleTerrain } from '../terrain/procedural';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const distance3 = (a: readonly number[], b: readonly number[]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export class EnvironmentAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private seaGain: GainNode | null = null;
  private urbanGain: GainNode | null = null;
  private seaFilter: BiquadFilterNode | null = null;
  private urbanFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private buffetGain: GainNode | null = null;
  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
  private readonly throttle = new SoundThrottle({ 'over-g': 1100 });
  private unlocked = false;
  private enabled = false;
  private canopyOpen = false;
  private player: AircraftSnapshot | null = null;
  private lastSpatialUpdate = 0;
  private lastCrash = false;
  private lastLanded = false;
  private previousAiMach = new Map<string, number>();
  private boomTimers = new Set<number>();

  constructor() {
    window.addEventListener('cfs:aircraft-traffic-visuals', (event) => {
      const detail = (event as CustomEvent<{ traffic?: Array<{ id: string; snapshot: AircraftSnapshot }> }>).detail;
      this.onTraffic(detail?.traffic ?? []);
    });
    window.addEventListener('cfs:aircraft-collision', (event) => {
      const detail = (event as CustomEvent<{ position?: [number, number, number] }>).detail;
      if (!detail?.position || !this.player || !this.unlocked || this.settings.muted) return;
      const d = distance3(this.player.position, detail.position);
      if (d < 1800) this.playImpact(clamp(1 - d / 2200, 0.18, 0.8));
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.fadeAmbience(0);
      else {
        if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => undefined);
        if (this.enabled && this.player && !this.player.crashed) this.refreshSpatial(true);
      }
    });
  }

  /** Call from any user gesture to satisfy autoplay restrictions; safe to repeat. */
  unlock(): void {
    if (!this.ctx && !this.createGraph()) return;
    this.unlocked = true;
    if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    this.applyVolumes();
  }

  /** Apply volume settings live (engine channel x master; muted silences ambience + wind). */
  setVolumes(settings: AudioSettings): void {
    this.settings = clampAudioSettings(settings);
    this.applyVolumes();
    if (this.player && !this.player.crashed) this.refreshSpatial(true);
  }

  get volumes(): AudioSettings {
    return { ...this.settings };
  }

  toggleMuted(): boolean {
    this.settings = { ...this.settings, muted: !this.settings.muted };
    this.applyVolumes();
    if (this.settings.muted) this.fadeAmbience(0);
    else if (this.player && !this.player.crashed) this.refreshSpatial(true);
    return this.settings.muted;
  }

  private applyVolumes(): void {
    if (!this.ctx || !this.master) return;
    this.master.gain.setTargetAtTime(
      0.62 * channelGain(this.settings, 'engine'), this.ctx.currentTime, 0.05);
  }

  resetFlight(): void {
    this.lastCrash = false;
    this.lastLanded = false;
    this.previousAiMach.clear();
    for (const timer of this.boomTimers) window.clearTimeout(timer);
    this.boomTimers.clear();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.fadeAmbience(0);
    else if (this.player && !this.player.crashed) this.refreshSpatial(true);
  }

  setCanopyOpen(open: boolean): void {
    this.canopyOpen = open;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const cutoff = open ? 2400 : 820;
    this.seaFilter?.frequency.setTargetAtTime(cutoff, now, 0.18);
    this.urbanFilter?.frequency.setTargetAtTime(open ? 1800 : 680, now, 0.18);
  }

  update(snapshot: AircraftSnapshot, active: boolean): void {
    this.player = snapshot;
    if (!this.unlocked || !this.ctx) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();

    if (snapshot.crashed && !this.lastCrash) {
      this.playImpact(snapshot.crashKind === 2 ? 1 : 0.86);
    } else if (snapshot.landed && !this.lastLanded) {
      this.playImpact(clamp(snapshot.landingSink / 5, 0.12, 0.72));
    }
    this.lastCrash = snapshot.crashed;
    this.lastLanded = snapshot.landed;

    if (!active || snapshot.crashed || document.hidden) {
      this.fadeAmbience(0);
      return;
    }
    if (performance.now() - this.lastSpatialUpdate >= 250) this.refreshSpatial(false);
    this.updateWindAndBuffet(snapshot);
  }

  /** Wind rush follows airspeed/mach + canopy; buffet shakes on stall warning; creak on over-g. */
  private updateWindAndBuffet(snapshot: AircraftSnapshot): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const speed = Math.max(0, snapshot.airspeed);
    const canopyFactor = this.canopyOpen ? 1 : 0.42;
    const windLevel = this.settings.muted || !this.enabled
      ? 0
      : 0.16 * Math.pow(smoothstep(25, 320, speed), 1.4) * canopyFactor
        + 0.05 * smoothstep(0.85, 1.6, snapshot.mach) * canopyFactor;
    this.windGain?.gain.setTargetAtTime(windLevel, now, 0.18);
    this.windFilter?.frequency.setTargetAtTime(
      (this.canopyOpen ? 900 : 480) + speed * 4.2 + snapshot.mach * 650, now, 0.2);
    // Stall buffet: low-frequency shudder, pulsed so it reads as shaking, not a tone.
    const buffet = snapshot.stallWarning && this.enabled && !this.settings.muted
      ? 0.1 + 0.07 * Math.sin(performance.now() / 55)
      : 0;
    this.buffetGain?.gain.setTargetAtTime(Math.max(0, buffet), now, 0.03);
    if (Math.abs(snapshot.loadFactor) >= 7.5 && this.enabled && !this.settings.muted
      && this.throttle.tryAcquire('over-g', performance.now())) {
      this.playTransient(0.16, 0.45, 420, 55); // airframe creak under load
    }
  }

  private createGraph(): boolean {
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return false;
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = 0.62 * channelGain(this.settings, 'engine');
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -12;
      limiter.ratio.value = 12;
      master.connect(limiter).connect(ctx.destination);

      const seaSource = ctx.createBufferSource();
      seaSource.buffer = this.makeSurfBuffer(ctx, 7);
      seaSource.loop = true;
      const seaHighpass = ctx.createBiquadFilter();
      seaHighpass.type = 'highpass';
      seaHighpass.frequency.value = 65;
      const seaFilter = ctx.createBiquadFilter();
      seaFilter.type = 'lowpass';
      seaFilter.frequency.value = this.canopyOpen ? 2400 : 820;
      const seaGain = ctx.createGain();
      seaGain.gain.value = 0;
      seaSource.connect(seaHighpass).connect(seaFilter).connect(seaGain).connect(master);
      seaSource.start();

      const urbanSource = ctx.createBufferSource();
      urbanSource.buffer = this.makeNoiseBuffer(ctx, 8);
      urbanSource.loop = true;
      const urbanFilter = ctx.createBiquadFilter();
      urbanFilter.type = 'bandpass';
      urbanFilter.frequency.value = this.canopyOpen ? 1800 : 680;
      urbanFilter.Q.value = 0.55;
      const urbanGain = ctx.createGain();
      urbanGain.gain.value = 0;
      urbanSource.connect(urbanFilter).connect(urbanGain).connect(master);
      urbanSource.start();

      // Wind rush: looped noise through a speed-tracked bandpass.
      const windSource = ctx.createBufferSource();
      windSource.buffer = this.makeNoiseBuffer(ctx, 4);
      windSource.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 700;
      windFilter.Q.value = 0.45;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windSource.connect(windFilter).connect(windGain).connect(master);
      windSource.start();

      // Stall buffet: deep low-passed noise, gain pulsed from update().
      const buffetSource = ctx.createBufferSource();
      buffetSource.buffer = this.makeNoiseBuffer(ctx, 3);
      buffetSource.loop = true;
      const buffetFilter = ctx.createBiquadFilter();
      buffetFilter.type = 'lowpass';
      buffetFilter.frequency.value = 160;
      const buffetGain = ctx.createGain();
      buffetGain.gain.value = 0;
      buffetSource.connect(buffetFilter).connect(buffetGain).connect(master);
      buffetSource.start();

      this.ctx = ctx;
      this.master = master;
      this.windGain = windGain;
      this.windFilter = windFilter;
      this.buffetGain = buffetGain;
      this.seaGain = seaGain;
      this.urbanGain = urbanGain;
      this.seaFilter = seaFilter;
      this.urbanFilter = urbanFilter;
      return true;
    } catch (error) {
      console.warn('Environmental audio unavailable', error);
      return false;
    }
  }

  private makeNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.38;
    return buffer;
  }

  private makeSurfBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const t = i / data.length;
      const swell = 0.14 + 0.86 * Math.pow(0.5 + 0.5 * Math.sin(t * Math.PI * 2 - Math.PI / 2), 2.2);
      const detail = 0.72 + 0.28 * Math.sin(t * Math.PI * 2 * 19);
      data[i] = (Math.random() * 2 - 1) * swell * detail * 0.5;
    }
    return buffer;
  }

  private refreshSpatial(force: boolean): void {
    if (!this.ctx || !this.player || !this.enabled || this.settings.muted) {
      this.fadeAmbience(0);
      return;
    }
    this.lastSpatialUpdate = performance.now();
    const [x, altitude, z] = this.player.position;
    const coastDistance = this.nearestWaterDistance(x, z);
    const coast3d = Math.hypot(coastDistance, Math.max(0, altitude) * 1.25);
    const seaProximity = Number.isFinite(coastDistance) ? Math.pow(1 - smoothstep(250, 5200, coast3d), 1.45) : 0;

    const airportDistance = Math.min(...RUNWAYS.map((r) => Math.hypot(x - r.cx, z - r.cz)));
    const airport3d = Math.hypot(airportDistance, Math.max(0, altitude) * 1.45);
    const urbanProximity = Math.pow(1 - smoothstep(120, 3300, airport3d), 1.35);
    const canopyFactor = this.canopyOpen ? 1 : 0.19;
    const seaLevel = this.settings.muted ? 0 : 0.27 * seaProximity * canopyFactor;
    const urbanLevel = this.settings.muted ? 0 : 0.14 * urbanProximity * canopyFactor;
    const now = this.ctx.currentTime;
    const timeConstant = force ? 0.08 : 0.55;
    this.seaGain?.gain.setTargetAtTime(seaLevel, now, timeConstant);
    this.urbanGain?.gain.setTargetAtTime(urbanLevel, now, timeConstant);
  }

  /** Search nearby terrain cells for the closest water/shore source; refreshed at 4 Hz, not per frame. */
  private nearestWaterDistance(x: number, z: number): number {
    if (sampleTerrain(x, z).biome === 'water' || sampleTerrain(x, z).biome === 'shore') return 0;
    let best = Infinity;
    const radii = [250, 500, 850, 1250, 1750, 2400, 3200, 4200];
    for (const radius of radii) {
      if (radius >= best) break;
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2;
        const sample = sampleTerrain(x + Math.cos(angle) * radius, z + Math.sin(angle) * radius);
        if (sample.biome === 'water' || sample.biome === 'shore') best = Math.min(best, radius);
      }
    }
    return best;
  }

  private onTraffic(traffic: Array<{ id: string; snapshot: AircraftSnapshot }>): void {
    if (!this.player || !this.unlocked || this.settings.muted) return;
    const activeIds = new Set<string>();
    for (const item of traffic) {
      const { id, snapshot } = item;
      activeIds.add(id);
      const previous = this.previousAiMach.get(id);
      if (previous !== undefined && previous < 1 && snapshot.mach >= 1 && !snapshot.crashed) {
        const d = distance3(this.player.position, snapshot.position);
        if (d < 8500) this.scheduleSonicBoom(d);
      }
      this.previousAiMach.set(id, snapshot.mach);
    }
    for (const id of this.previousAiMach.keys()) if (!activeIds.has(id)) this.previousAiMach.delete(id);
  }

  private scheduleSonicBoom(distance: number): void {
    if (!this.ctx || !this.enabled) return;
    const delay = clamp(distance / 343, 0.04, 24) * 1000;
    const timer = window.setTimeout(() => {
      this.boomTimers.delete(timer);
      if (!this.enabled || !this.ctx || this.settings.muted) return;
      const canopyFactor = this.canopyOpen ? 1 : 0.22;
      const distanceGain = 1 / (1 + Math.pow(distance / 1500, 1.7));
      this.playBoom(0.72 * canopyFactor * distanceGain);
    }, delay);
    this.boomTimers.add(timer);
  }

  private playImpact(intensity: number): void {
    this.playTransient(intensity, 0.55, 260, 45);
  }

  private playBoom(intensity: number): void {
    this.playTransient(intensity, 1.45, 145, 28);
  }

  private playTransient(intensity: number, seconds: number, lowpassHz: number, highpassHz: number): void {
    if (!this.ctx || !this.master || !this.unlocked || this.settings.muted || intensity <= 0.01) return;
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.makeNoiseBuffer(ctx, seconds);
    const low = ctx.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = lowpassHz;
    const high = ctx.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = highpassHz;
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.001, intensity * 0.7), now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
    source.connect(low).connect(high).connect(gain).connect(this.master);
    source.start(now);
    source.stop(now + seconds + 0.03);
  }

  private fadeAmbience(level: number): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.seaGain?.gain.setTargetAtTime(level, now, 0.22);
    this.urbanGain?.gain.setTargetAtTime(level, now, 0.22);
    if (level === 0) {
      this.windGain?.gain.setTargetAtTime(0, now, 0.22);
      this.buffetGain?.gain.setTargetAtTime(0, now, 0.1);
    }
  }
}
