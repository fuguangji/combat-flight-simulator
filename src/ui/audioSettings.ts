/**
 * Shared audio settings + pure audio logic (no DOM audio graph here).
 *
 * Coordinator integration:
 *   const settings = loadAudioSettings();
 *   for (const a of [warningAudio, combatAudio, engineAudio, environmentAudio]) a.setVolumes(settings);
 *   // On slider change: saveAudioSettings(next); then setVolumes(next) on all four (live, incl. loops).
 *   // Unlock from ANY first gesture + return-to-foreground (not just Start buttons):
 *   installAudioUnlock([() => warningAudio.unlock(), () => combatAudio.unlock(),
 *                       () => engineAudio.unlock(), () => environmentAudio.unlock()]);
 *   // Fire one-shot UI/cockpit sounds from anywhere:
 *   emitSound('switch', { variant: 'heavy' });
 *
 * Channels: warnings = aural warnings / lock / alerts; engine = engine + wind/ambience;
 * effects = weapons, UI, cockpit mechanisms. Every channel is multiplied by master; muted wins.
 */

export interface AudioSettings {
  /** 0..1 overall level. */
  master: number;
  /** 0..1 engine + wind/ambience. */
  engine: number;
  /** 0..1 weapons / UI / cockpit mechanisms. */
  effects: number;
  /** 0..1 aural warnings, lock tones, alerts. */
  warnings: number;
  muted: boolean;
}

export type AudioChannel = 'engine' | 'effects' | 'warnings';

export const AUDIO_SETTINGS_KEY = 'cfs.audio.settings';

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  master: 1,
  engine: 0.9,
  effects: 0.9,
  warnings: 1,
  muted: false,
};

export const clamp01 = (v: number): number =>
  Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;

const level = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? clamp01(v) : fallback;

/** Coerce anything (parsed JSON, partial UI state) into valid settings; unknown fields dropped. */
export function clampAudioSettings(input: unknown): AudioSettings {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  return {
    master: level(o.master, DEFAULT_AUDIO_SETTINGS.master),
    engine: level(o.engine, DEFAULT_AUDIO_SETTINGS.engine),
    effects: level(o.effects, DEFAULT_AUDIO_SETTINGS.effects),
    warnings: level(o.warnings, DEFAULT_AUDIO_SETTINGS.warnings),
    muted: typeof o.muted === 'boolean' ? o.muted : DEFAULT_AUDIO_SETTINGS.muted,
  };
}

export function parseAudioSettings(raw: string | null | undefined): AudioSettings {
  if (!raw) return { ...DEFAULT_AUDIO_SETTINGS };
  try {
    return clampAudioSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

export function serializeAudioSettings(settings: AudioSettings): string {
  return JSON.stringify(clampAudioSettings(settings));
}

/** Minimal storage shape so tests / non-browser callers can inject a fake. */
export interface AudioSettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultStorage = (): AudioSettingsStorage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // privacy mode etc.
  }
};

export function loadAudioSettings(storage: AudioSettingsStorage | null = defaultStorage()): AudioSettings {
  if (!storage) return { ...DEFAULT_AUDIO_SETTINGS };
  try {
    return parseAudioSettings(storage.getItem(AUDIO_SETTINGS_KEY));
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

/** Persist (clamped) settings; returns the clamped value actually stored. Never throws. */
export function saveAudioSettings(
  settings: AudioSettings,
  storage: AudioSettingsStorage | null = defaultStorage(),
): AudioSettings {
  const clamped = clampAudioSettings(settings);
  try {
    storage?.setItem(AUDIO_SETTINGS_KEY, serializeAudioSettings(clamped));
  } catch {
    /* quota / privacy mode: settings still apply for this session */
  }
  return clamped;
}

/**
 * Slider 0..1 → linear gain. A power curve gives fine control at low levels and
 * keeps the top end from slamming into clipping when several buses sum.
 */
export function volumeToGain(volume: number): number {
  return Math.pow(clamp01(volume), 1.6);
}

/** Effective bus gain for a channel: curve(master) × curve(channel), 0 when muted. */
export function channelGain(settings: AudioSettings, channel: AudioChannel): number {
  if (settings.muted) return 0;
  return volumeToGain(settings.master) * volumeToGain(settings[channel]);
}

/** Pure throttle predicate: may a sound whose last start was `lastMs` start again at `nowMs`? */
export function shouldPlaySound(lastMs: number, nowMs: number, minIntervalMs: number): boolean {
  if (minIntervalMs <= 0) return true;
  return nowMs - lastMs >= minIntervalMs;
}

/** Per-category minimum-interval throttle (cannon rounds, UI clicks, hits…). */
export class SoundThrottle {
  private last = new Map<string, number>();

  constructor(private readonly minIntervals: Readonly<Record<string, number>> = {}) {}

  /** Returns true (and records the start) when `key` may play at `nowMs`. */
  tryAcquire(key: string, nowMs: number, minIntervalMs?: number): boolean {
    const interval = minIntervalMs ?? this.minIntervals[key] ?? 0;
    const last = this.last.get(key);
    if (last !== undefined && !shouldPlaySound(last, nowMs, interval)) return false;
    this.last.set(key, nowMs);
    return true;
  }

  reset(key?: string): void {
    if (key === undefined) this.last.clear();
    else this.last.delete(key);
  }
}

/**
 * Radar lock-acquisition beeps: as track quality rises 0→1 the beeps come faster
 * (650 ms → 110 ms) and higher (700 Hz → 1500 Hz), like a real seeker settling.
 */
export function lockBeepIntervalMs(quality: number): number {
  const q = clamp01(quality);
  return Math.round(650 - 540 * Math.pow(q, 1.35));
}

export function lockBeepFrequencyHz(quality: number): number {
  const q = clamp01(quality);
  return Math.round(700 + 800 * q);
}

/** Ducking: non-warning buses drop to this factor while a warning sounds, then recover. */
export const DUCK_FACTOR = 0.35;

/**
 * May an audible warning at `level` ask other buses to duck? Only when the
 * warning itself is actually audible: with warnings (or master) at 0, or
 * muted, ducking would just pump the other buses for a silent warning.
 */
export function shouldDuckForWarning(level: number, settings: AudioSettings): boolean {
  return level > 0 && channelGain(settings, 'warnings') > 0;
}
export const DUCK_HOLD_MS = 650;

/** Sound names accepted by the `cfs:sound` event (detail: { name, variant?, kind?, severity? }). */
export type SoundName =
  | 'switch' | 'knob' | 'mfd-beep' | 'ui-select' | 'ui-confirm' | 'ui-back'
  | 'countermeasure' | 'incoming-warning' | 'touchdown' | 'go-around'
  | 'autoland-engage' | 'autoland-disengage' | 'decision-height' | 'ils-deviation'
  | 'mission-complete' | 'mission-failed' | 'tutorial-step' | 'tutorial-wrong'
  | 'over-g' | 'stall-buffet' | 'throttle-detent' | 'afterburner' | 'radar-sweep' | 'lock-lost'
  | 'helmet';

export interface SoundDetail {
  name: SoundName;
  /** switch texture: 'light' | 'heavy' | 'guard' (free-form; unknown → standard). */
  variant?: string;
  /** countermeasure kind. */
  kind?: 'chaff' | 'flare' | string;
  /** ils-deviation severity 0..1 (or dot deviation; clamped). */
  severity?: number;
  /**
   * Settings-page audition: play even while CombatAudio is disabled outside
   * a flight (menu/pause). Only the enabled gate is bypassed — mute and the
   * channel volumes still apply, and no other combat sound is let through.
   */
  preview?: boolean;
}

/** Dispatch a `cfs:sound` one-shot. Safe no-op outside a browser. */
export function emitSound(name: SoundName, detail: Omit<SoundDetail, 'name'> = {}): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<SoundDetail>('cfs:sound', { detail: { ...detail, name } }));
}

export interface AudioUnlockEnv {
  window: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  document: Pick<Document, 'addEventListener' | 'removeEventListener' | 'hidden'>;
}

/**
 * Call every unlock callback on pointerdown / keydown / touchstart anywhere in the
 * window and whenever the tab returns to the foreground. Unlocks must be idempotent
 * (all four audio classes are), so listeners stay installed for the whole session —
 * this also recovers contexts the browser suspends in the background.
 * Returns an uninstall function.
 */
export function installAudioUnlock(
  callbacks: ReadonlyArray<() => void> | (() => void),
  env?: AudioUnlockEnv,
): () => void {
  const list = typeof callbacks === 'function' ? [callbacks] : [...callbacks];
  const target: AudioUnlockEnv | null =
    env ?? (typeof window !== 'undefined' && typeof document !== 'undefined' ? { window, document } : null);
  if (!target) return () => undefined;
  const run = (): void => {
    for (const cb of list) {
      try {
        cb();
      } catch {
        /* one broken unlock must not block the others */
      }
    }
  };
  const onVisibility = (): void => {
    if (!target.document.hidden) run();
  };
  const opts: AddEventListenerOptions = { capture: true, passive: true };
  target.window.addEventListener('pointerdown', run, opts);
  target.window.addEventListener('keydown', run, opts);
  target.window.addEventListener('touchstart', run, opts);
  target.document.addEventListener('visibilitychange', onVisibility);
  return () => {
    target.window.removeEventListener('pointerdown', run, opts);
    target.window.removeEventListener('keydown', run, opts);
    target.window.removeEventListener('touchstart', run, opts);
    target.document.removeEventListener('visibilitychange', onVisibility);
  };
}
