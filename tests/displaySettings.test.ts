import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_SETTINGS,
  DISPLAY_SETTING_RANGES,
  DISPLAY_SETTINGS_EVENT,
  DISPLAY_SETTINGS_KEY,
  MFD_ZOOM_KEY,
  clampDisplaySettings,
  cockpitEmissiveChannel,
  cockpitLightRig, cockpitMaterialLiftApplies,
  isMfdZoomKey,
  liftCockpitChannel,
  loadDisplaySettings,
  nextMfdZoomOpen,
  parseDisplaySettings,
  saveDisplaySettings,
  serializeDisplaySettings,
  type DisplaySettings,
  type DisplaySettingsStorage,
} from '../src/cockpit/displaySettings';
import {
  MFD_CANVAS_HEIGHT,
  MFD_CANVAS_WIDTH,
  MFD_FONT,
  MFD_LOGICAL_HEIGHT,
  MFD_LOGICAL_WIDTH,
  MFD_RENDER_SCALE,
} from '../src/cockpit/mfd';

const fakeStorage = (initial: Record<string, string> = {}): DisplaySettingsStorage & { data: Map<string, string> } => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
};

describe('display settings defaults / clamp', () => {
  it('defaults when missing or corrupt', () => {
    expect(parseDisplaySettings(null)).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(parseDisplaySettings(undefined)).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(parseDisplaySettings('')).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(parseDisplaySettings('{not json')).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(parseDisplaySettings('"a string"')).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(parseDisplaySettings('42')).toEqual(DEFAULT_DISPLAY_SETTINGS);
  });

  it('default is clearly brighter / larger than the legacy cockpit', () => {
    // 舊版：exposure 1.05、hemisphere 1.7、無補光、MFD 字級 12–14px。
    // 第二輪預設（實玩回饋上一版 1.35/1.25/1.1 仍吃力）。
    expect(DEFAULT_DISPLAY_SETTINGS).toEqual({
      cockpitBrightness: 1.55, mfdBrightness: 1.45, fontScale: 1.2,
    });
  });

  it('clamps each field to its range and drops junk', () => {
    const parsed = parseDisplaySettings(JSON.stringify({
      cockpitBrightness: 99, mfdBrightness: 0, fontScale: 'big', extra: 1,
    }));
    expect(parsed).toEqual({
      cockpitBrightness: DISPLAY_SETTING_RANGES.cockpitBrightness.max,
      mfdBrightness: DISPLAY_SETTING_RANGES.mfdBrightness.min,
      fontScale: DEFAULT_DISPLAY_SETTINGS.fontScale,
    });
    expect(clampDisplaySettings({ cockpitBrightness: Number.NaN, fontScale: Infinity }))
      .toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(clampDisplaySettings(null)).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(clampDisplaySettings({ fontScale: 0.1 }).fontScale)
      .toBe(DISPLAY_SETTING_RANGES.fontScale.min);
  });

  it('round-trips through serialize/parse and load/save with the documented key', () => {
    const settings: DisplaySettings = { cockpitBrightness: 1.6, mfdBrightness: 1.4, fontScale: 1.2 };
    expect(parseDisplaySettings(serializeDisplaySettings(settings))).toEqual(settings);
    const storage = fakeStorage();
    expect(saveDisplaySettings({ ...settings, cockpitBrightness: 99 }, storage).cockpitBrightness)
      .toBe(DISPLAY_SETTING_RANGES.cockpitBrightness.max);
    expect(storage.data.has(DISPLAY_SETTINGS_KEY)).toBe(true);
    expect(loadDisplaySettings(storage).mfdBrightness).toBe(1.4);
    expect(loadDisplaySettings(fakeStorage())).toEqual(DEFAULT_DISPLAY_SETTINGS);
    expect(loadDisplaySettings(null)).toEqual(DEFAULT_DISPLAY_SETTINGS);
  });

  it('event name is stable for coordinator UI integration', () => {
    expect(DISPLAY_SETTINGS_EVENT).toBe('cfs:display-settings');
  });
});

describe('cockpit light rig', () => {
  it('default rig beats every legacy lighting value', () => {
    const rig = cockpitLightRig(DEFAULT_DISPLAY_SETTINGS.cockpitBrightness);
    expect(rig.exposure).toBeGreaterThan(1.05);
    expect(rig.hemisphere).toBeGreaterThan(1.7);
    expect(rig.ambient).toBeGreaterThan(0);
    expect(rig.point).toBeGreaterThan(0);
    expect(rig.colorLift).toBeGreaterThan(1);
    expect(rig.metalnessScale).toBeLessThan(1);
  });

  it('is monotonic in brightness and clamps out-of-range input', () => {
    const dim = cockpitLightRig(DISPLAY_SETTING_RANGES.cockpitBrightness.min);
    const mid = cockpitLightRig(1);
    const bright = cockpitLightRig(DISPLAY_SETTING_RANGES.cockpitBrightness.max);
    for (const key of ['exposure', 'hemisphere', 'ambient', 'point', 'colorLift'] as const) {
      expect(dim[key]).toBeLessThan(mid[key]);
      expect(mid[key]).toBeLessThan(bright[key]);
    }
    expect(cockpitLightRig(999)).toEqual(bright);
    expect(cockpitLightRig(Number.NaN)).toEqual(cockpitLightRig(DEFAULT_DISPLAY_SETTINGS.cockpitBrightness));
  });
});

describe('cockpit material lift', () => {
  const rig = cockpitLightRig(DEFAULT_DISPLAY_SETTINGS.cockpitBrightness);

  it('lifts dark panel colours several-fold without clipping light ones', () => {
    const panel = liftCockpitChannel(0.015, rig.colorLift); // cockpit_panel_mat
    expect(panel).toBeGreaterThan(0.015 * 2);
    expect(panel).toBeLessThan(0.12);
    const placard = liftCockpitChannel(0.58, rig.colorLift);
    expect(placard).toBeGreaterThan(0.58);
    expect(placard).toBeLessThanOrEqual(1);
    expect(liftCockpitChannel(1, rig.colorLift)).toBe(1);
    expect(liftCockpitChannel(0, rig.colorLift)).toBe(0);
    expect(liftCockpitChannel(Number.NaN, rig.colorLift)).toBe(0);
  });

  it('default rig no longer washes the cockpit to light grey', () => {
    // Playtest recording: arch/mirrors/HUD frame washed white at the
    // old point 4.5 / ambient 0.96. Caps keep the rebalance honest.
    expect(rig.point).toBeLessThan(2.6);
    expect(rig.ambient).toBeLessThan(0.65);
    expect(rig.emissiveCap).toBeLessThanOrEqual(0.04);
  });

  it('light materials (steel/placard/mirror) skip the lift', () => {
    expect(cockpitMaterialLiftApplies(0.015, 0.015, 0.019)).toBe(true); // panel
    expect(cockpitMaterialLiftApplies(0.25, 0.29, 0.31)).toBe(false); // steel
    expect(cockpitMaterialLiftApplies(0.58, 0.55, 0.46)).toBe(false); // placard
    expect(cockpitMaterialLiftApplies(Number.NaN, 0, 0)).toBe(false);
  });

  it('backlight emissive is capped so light parts do not glow', () => {
    expect(cockpitEmissiveChannel(0.037, rig)).toBeGreaterThan(0);
    expect(cockpitEmissiveChannel(0.9, rig)).toBe(rig.emissiveCap);
    expect(cockpitEmissiveChannel(0, rig)).toBe(0);
  });
});

describe('MFD resolution and font sizes', () => {
  it('canvas is 1024x640 over the unchanged 512x320 logical space', () => {
    expect(MFD_CANVAS_WIDTH).toBe(1024);
    expect(MFD_CANVAS_HEIGHT).toBe(640);
    expect(MFD_LOGICAL_WIDTH).toBe(512);
    expect(MFD_LOGICAL_HEIGHT).toBe(320);
    expect(MFD_RENDER_SCALE).toBe(2);
  });

  it('body text is at least 16px logical, key numbers larger', () => {
    expect(MFD_FONT.body).toBeGreaterThanOrEqual(16);
    expect(MFD_FONT.body * DEFAULT_DISPLAY_SETTINGS.fontScale).toBeGreaterThanOrEqual(21);
    expect(MFD_FONT.value).toBeGreaterThan(MFD_FONT.body);
    expect(MFD_FONT.title).toBeGreaterThan(MFD_FONT.value);
    expect(MFD_FONT.label).toBeGreaterThanOrEqual(14);
    expect(MFD_FONT.button).toBeGreaterThanOrEqual(16);
  });
});

describe('MFD zoom toggle logic', () => {
  it('uses KeyL because KeyM is already bound (POD page / map panel)', () => {
    expect(MFD_ZOOM_KEY).toBe('KeyL');
    expect(isMfdZoomKey('KeyL')).toBe(true);
    expect(isMfdZoomKey('KeyM')).toBe(false);
    expect(isMfdZoomKey('KeyB')).toBe(false);
  });

  it('ignores repeats and modifier combos', () => {
    expect(isMfdZoomKey('KeyL', { repeat: true })).toBe(false);
    expect(isMfdZoomKey('KeyL', { ctrlKey: true })).toBe(false);
    expect(isMfdZoomKey('KeyL', { metaKey: true })).toBe(false);
    expect(isMfdZoomKey('KeyL', { altKey: true })).toBe(false);
  });

  it('toggles open/closed only on the zoom key', () => {
    expect(nextMfdZoomOpen(false, 'KeyL')).toBe(true);
    expect(nextMfdZoomOpen(true, 'KeyL')).toBe(false);
    expect(nextMfdZoomOpen(true, 'KeyM')).toBe(true);
    expect(nextMfdZoomOpen(false, 'Digit1')).toBe(false);
    expect(nextMfdZoomOpen(true, 'KeyL', { repeat: true })).toBe(true);
  });
});
