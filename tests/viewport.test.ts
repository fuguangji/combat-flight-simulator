import { describe, expect, it } from 'vitest';
import { BREAKPOINTS, classifyViewport } from '../src/ui/viewport';

describe('classifyViewport', () => {
  it('classifies the required device sizes', () => {
    expect(classifyViewport(360, 640).tier).toBe('phone-portrait');
    expect(classifyViewport(844, 390).tier).toBe('phone-landscape');
    expect(classifyViewport(768, 1024).tier).toBe('tablet');
    expect(classifyViewport(1024, 768).tier).toBe('tablet');
    expect(classifyViewport(1366, 768).tier).toBe('desktop');
    expect(classifyViewport(1920, 1080).tier).toBe('wide');
    expect(classifyViewport(3440, 1440).tier).toBe('ultrawide');
  });

  it('short landscape is compact with a smaller radar and big touch targets', () => {
    const phone = classifyViewport(844, 390);
    expect(phone.shortHeight).toBe(true);
    expect(phone.compactHud).toBe(true);
    expect(phone.radarPx).toBeLessThanOrEqual(132);
    expect(phone.touchTargetPx).toBeGreaterThanOrEqual(44);
    expect(phone.panelWidthPx).toBeLessThan(844 / 2);
  });

  it('hud scale follows the short side, not ultrawide width', () => {
    const wide = classifyViewport(3440, 1440);
    const desktop = classifyViewport(1920, 1080);
    expect(wide.hudScale).toBeLessThanOrEqual(1.35);
    expect(desktop.hudScale).toBeGreaterThan(classifyViewport(844, 390).hudScale);
    expect(classifyViewport(360, 640).hudScale).toBeGreaterThanOrEqual(0.72);
  });

  it('breakpoints are the documented single source', () => {
    expect(BREAKPOINTS.phonePortraitMaxWidth).toBe(560);
    expect(BREAKPOINTS.shortLandscapeMaxHeight).toBe(520);
    expect(classifyViewport(560, 800).tier).toBe('phone-portrait');
    expect(classifyViewport(561, 800).tier).toBe('tablet');
    expect(classifyViewport(900, 520).tier).toBe('phone-landscape');
    expect(classifyViewport(900, 521).tier).toBe('tablet');
  });
});
