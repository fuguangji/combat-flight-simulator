import { describe, expect, it, vi } from 'vitest';
import {
  AUDIO_SETTINGS_KEY,
  channelGain,
  clampAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  installAudioUnlock,
  loadAudioSettings,
  lockBeepFrequencyHz,
  lockBeepIntervalMs,
  parseAudioSettings,
  saveAudioSettings,
  serializeAudioSettings,
  shouldDuckForWarning,
  shouldPlaySound,
  SoundThrottle,
  volumeToGain,
  type AudioSettings,
  type AudioSettingsStorage,
} from '../src/ui/audioSettings';

const fakeStorage = (initial: Record<string, string> = {}): AudioSettingsStorage & { data: Map<string, string> } => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
};

describe('audio settings parse/clamp', () => {
  it('defaults when missing or corrupt', () => {
    expect(parseAudioSettings(null)).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(parseAudioSettings(undefined)).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(parseAudioSettings('')).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(parseAudioSettings('{not json')).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(parseAudioSettings('"a string"')).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(parseAudioSettings('42')).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it('clamps out-of-range levels and drops junk fields', () => {
    const parsed = parseAudioSettings(JSON.stringify({
      master: 2, engine: -0.5, effects: 0.25, warnings: 'loud', muted: 'yes', extra: 1,
    }));
    expect(parsed).toEqual({
      master: 1, engine: 0, effects: 0.25,
      warnings: DEFAULT_AUDIO_SETTINGS.warnings, muted: false,
    });
    expect(clampAudioSettings({ master: Number.NaN, engine: Infinity })).toEqual({
      ...DEFAULT_AUDIO_SETTINGS,
      master: DEFAULT_AUDIO_SETTINGS.master,
      engine: DEFAULT_AUDIO_SETTINGS.engine,
    });
    expect(clampAudioSettings(null)).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it('round-trips through serialize/parse and load/save with the documented key', () => {
    const settings: AudioSettings = { master: 0.7, engine: 0.4, effects: 0.55, warnings: 0.9, muted: true };
    expect(parseAudioSettings(serializeAudioSettings(settings))).toEqual(settings);
    const storage = fakeStorage();
    expect(saveAudioSettings({ ...settings, master: 5 }, storage).master).toBe(1);
    expect(storage.data.has(AUDIO_SETTINGS_KEY)).toBe(true);
    expect(AUDIO_SETTINGS_KEY).toBe('cfs.audio.settings');
    expect(loadAudioSettings(storage)).toEqual({ ...settings, master: 1 });
    expect(loadAudioSettings(fakeStorage())).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(loadAudioSettings(null)).toEqual(DEFAULT_AUDIO_SETTINGS);
  });

  it('survives a throwing storage', () => {
    const broken: AudioSettingsStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(loadAudioSettings(broken)).toEqual(DEFAULT_AUDIO_SETTINGS);
    expect(() => saveAudioSettings(DEFAULT_AUDIO_SETTINGS, broken)).not.toThrow();
  });
});

describe('volume mapping', () => {
  it('is 0 at 0, 1 at 1, monotonic, and below linear in between (anti-clip headroom)', () => {
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(1)).toBe(1);
    expect(volumeToGain(-1)).toBe(0);
    expect(volumeToGain(2)).toBe(1);
    let prev = -1;
    for (let v = 0; v <= 1.0001; v += 0.05) {
      const gain = volumeToGain(v);
      expect(gain).toBeGreaterThan(prev);
      if (v > 0 && v < 1) expect(gain).toBeLessThan(v);
      prev = gain;
    }
  });

  it('channelGain multiplies master x channel and muted silences everything', () => {
    const s: AudioSettings = { master: 0.5, engine: 0.5, effects: 1, warnings: 0, muted: false };
    expect(channelGain(s, 'engine')).toBeCloseTo(volumeToGain(0.5) ** 2);
    expect(channelGain(s, 'effects')).toBeCloseTo(volumeToGain(0.5));
    expect(channelGain(s, 'warnings')).toBe(0);
    expect(channelGain({ ...s, muted: true }, 'effects')).toBe(0);
    expect(channelGain({ ...DEFAULT_AUDIO_SETTINGS, master: 0 }, 'warnings')).toBe(0);
  });
});

describe('sound throttle', () => {
  it('shouldPlaySound respects the minimum interval', () => {
    expect(shouldPlaySound(1000, 1044, 45)).toBe(false);
    expect(shouldPlaySound(1000, 1045, 45)).toBe(true);
    expect(shouldPlaySound(1000, 1000, 0)).toBe(true);
  });

  it('SoundThrottle gates per category and resets', () => {
    const throttle = new SoundThrottle({ cannon: 45, ui: 40 });
    expect(throttle.tryAcquire('cannon', 0)).toBe(true);
    expect(throttle.tryAcquire('cannon', 30)).toBe(false);
    expect(throttle.tryAcquire('ui', 30)).toBe(true); // independent category
    expect(throttle.tryAcquire('cannon', 45)).toBe(true);
    expect(throttle.tryAcquire('unknown', 46)).toBe(true); // no interval configured
    expect(throttle.tryAcquire('unknown', 46)).toBe(true);
    throttle.reset('cannon');
    expect(throttle.tryAcquire('cannon', 46)).toBe(true);
    expect(throttle.tryAcquire('cannon', 50, 10)).toBe(false); // explicit interval wins
    expect(throttle.tryAcquire('cannon', 56, 10)).toBe(true);
  });
});

describe('radar lock acquisition beeps', () => {
  it('interval shrinks monotonically as quality rises', () => {
    let prev = Infinity;
    for (let q = 0; q <= 1.0001; q += 0.05) {
      const interval = lockBeepIntervalMs(q);
      expect(interval).toBeLessThanOrEqual(prev);
      prev = interval;
    }
    expect(lockBeepIntervalMs(0)).toBe(650);
    expect(lockBeepIntervalMs(1)).toBe(110);
    expect(lockBeepIntervalMs(-1)).toBe(650);
    expect(lockBeepIntervalMs(2)).toBe(110);
  });

  it('frequency rises monotonically with quality', () => {
    let prev = -Infinity;
    for (let q = 0; q <= 1.0001; q += 0.05) {
      const hz = lockBeepFrequencyHz(q);
      expect(hz).toBeGreaterThanOrEqual(prev);
      prev = hz;
    }
    expect(lockBeepFrequencyHz(0)).toBe(700);
    expect(lockBeepFrequencyHz(1)).toBe(1500);
  });
});

describe('installAudioUnlock', () => {
  it('fires on gestures and foreground return, isolates failures, uninstalls', () => {
    const handlers = new Map<string, Set<() => void>>();
    const target = {
      addEventListener: (name: string, fn: () => void) => {
        if (!handlers.has(name)) handlers.set(name, new Set());
        handlers.get(name)!.add(fn);
      },
      removeEventListener: (name: string, fn: () => void) => { handlers.get(name)?.delete(fn); },
    };
    const fire = (name: string): void => { handlers.get(name)?.forEach((fn) => fn()); };
    const doc = { ...target, hidden: false };
    const a = vi.fn();
    const boom = vi.fn(() => { throw new Error('nope'); });
    const uninstall = installAudioUnlock([boom, a], { window: target as never, document: doc as never });

    fire('pointerdown');
    fire('keydown');
    fire('touchstart');
    expect(a).toHaveBeenCalledTimes(3);

    doc.hidden = true;
    fire('visibilitychange');
    expect(a).toHaveBeenCalledTimes(3); // backgrounding does not unlock
    doc.hidden = false;
    fire('visibilitychange');
    expect(a).toHaveBeenCalledTimes(4);

    uninstall();
    fire('pointerdown');
    fire('visibilitychange');
    expect(a).toHaveBeenCalledTimes(4);
  });
});

describe('warning ducking gate', () => {
  it('ducks only for an audible warning (warnings/master 0 or muted: no duck)', () => {
    const base = { ...DEFAULT_AUDIO_SETTINGS };
    expect(shouldDuckForWarning(0.06, base)).toBe(true);
    expect(shouldDuckForWarning(0, base)).toBe(false);
    // Regression: warnings volume 0 still ducked effects/engine buses.
    expect(shouldDuckForWarning(0.06, { ...base, warnings: 0 })).toBe(false);
    expect(shouldDuckForWarning(0.06, { ...base, master: 0 })).toBe(false);
    expect(shouldDuckForWarning(0.06, { ...base, muted: true })).toBe(false);
  });
});
