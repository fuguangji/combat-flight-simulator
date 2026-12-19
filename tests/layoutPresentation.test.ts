import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DETAIL_BASE_DISTANCE, DETAIL_EXPOSURE, THUMB_CAMERA_POSITION, THUMB_EXPOSURE,
  THUMB_TARGET_AIRCRAFT, THUMB_TARGET_OTHER, VIEWER_LIGHTING,
  encyclopediaDetailDistance,
} from '../src/encyclopedia/viewFraming';

const css = readFileSync(new URL('../src/ui/style.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

describe('encyclopedia framing (small/dark model fix)', () => {
  it('detail model starts closer than the old fixed 10.5 distance', () => {
    expect(DETAIL_BASE_DISTANCE).toBeLessThan(10.5);
    expect(encyclopediaDetailDistance(2.2)).toBe(DETAIL_BASE_DISTANCE);
    expect(encyclopediaDetailDistance(1.6)).toBe(DETAIL_BASE_DISTANCE);
  });

  it('portrait canvases pull back enough to avoid clipping, still closer than before', () => {
    const portrait = encyclopediaDetailDistance(1);
    expect(portrait).toBeGreaterThan(DETAIL_BASE_DISTANCE);
    expect(portrait).toBeLessThan(10.5);
    expect(encyclopediaDetailDistance(0.7)).toBeGreaterThan(portrait);
    expect(encyclopediaDetailDistance(Number.NaN)).toBe(DETAIL_BASE_DISTANCE);
  });

  it('thumbnail camera is closer and models are normalised larger', () => {
    const distance = Math.hypot(...THUMB_CAMERA_POSITION);
    expect(distance).toBeLessThan(9); // was ~10.6
    expect(THUMB_TARGET_AIRCRAFT).toBeGreaterThan(6.6);
    expect(THUMB_TARGET_OTHER).toBeGreaterThan(6.2);
  });

  it('exposure and lighting are lifted above the old dim rig', () => {
    expect(DETAIL_EXPOSURE).toBeGreaterThan(1.15);
    expect(THUMB_EXPOSURE).toBeGreaterThan(DETAIL_EXPOSURE);
    expect(VIEWER_LIGHTING.hemisphereIntensity).toBeGreaterThan(2.1);
    expect(VIEWER_LIGHTING.keyIntensity).toBeGreaterThan(3.1);
    expect(VIEWER_LIGHTING.fillIntensity).toBeGreaterThan(0);
  });
});

describe('settings brightness sliders are present and reachable', () => {
  it('cockpit/MFD sliders exist and DISPLAY precedes AUDIO (visible without scrolling)', () => {
    expect(html).toContain('data-display-setting="cockpitBrightness"');
    expect(html).toContain('data-display-setting="mfdBrightness"');
    expect(html.indexOf('settings-display')).toBeGreaterThan(-1);
    expect(html.indexOf('settings-display')).toBeLessThan(html.indexOf('音效 / AUDIO'));
  });

  it('menu sub-pages can touch-scroll despite global touch-action:none', () => {
    expect(css).toMatch(/\.overlay,\s*\.selection-page\s*\{[^}]*touch-action:\s*pan-y/);
  });

  it('slider rows shrink/wrap instead of overflowing narrow screens', () => {
    expect(css).toMatch(/\.settings-audio\s*\{[^}]*minmax\(min\(240px,\s*100%\)/);
    expect(css).toMatch(/\.settings-audio input\[type="range"\]\s*\{[^}]*min-width:\s*0/);
  });
});

describe('hangar performance rows and narrow layout', () => {
  it('metric head wraps and values cannot truncate', () => {
    expect(css).toMatch(/#hangar-grid \.hangar-metric-head\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/#hangar-grid \.hangar-metrics\s*\{[^}]*minmax\(0,\s*1fr\)/);
    expect(css).toMatch(/#hangar-grid\.hangar-layout\s*\{[^}]*min-height:\s*0/);
  });

  it('bottom hint and status keep safe-area margins and wrap', () => {
    expect(css).toMatch(/#help\s*\{[^}]*--safe-b/);
    expect(css).toMatch(/#help\s*\{[^}]*100vw - 24px/);
    expect(css).toMatch(/#status\s*\{[^}]*white-space:\s*pre-wrap/);
    expect(css).toMatch(/@media \(max-width: 560px\)[\s\S]*?\.spec\s*\{[^}]*grid-template-columns/);
  });
});
