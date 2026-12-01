import { describe, expect, it } from 'vitest';
import { aircraftRegistry } from '../src/aircraft/registry';
import { FLIGHT_SWITCHES, STYLE_HEIGHT, SWITCH_BANK, SWITCH_DESIGNS, switchTopY, switchZ, type SwitchStyle } from '../src/cockpit/switchDesign';

describe('switch designs', () => {
  it('every aircraft has a design, and no design is for an unknown aircraft', () => {
    const keys = aircraftRegistry.list().map((a) => a.key);
    for (const k of keys) expect(SWITCH_DESIGNS[k], k).toBeDefined();
    for (const k of Object.keys(SWITCH_DESIGNS)) expect(keys).toContain(k);
  });
  it('all five styles are used', () => {
    const used = new Set(Object.values(SWITCH_DESIGNS).map((d) => d.style));
    for (const s of ['bat', 'paddle', 'rocker', 'guarded', 'slide'] as SwitchStyle[]) expect(used.has(s), s).toBe(true);
  });
  it('the bank never reaches the MFD glass and fits the panel width', () => {
    for (const [k, d] of Object.entries(SWITCH_DESIGNS)) {
      expect(switchTopY(d.style), k).toBeLessThanOrEqual(SWITCH_BANK.mfdBottomY - SWITCH_BANK.clearance + 1e-9);
      const z = switchZ(FLIGHT_SWITCHES.length, d.pitch);
      expect(Math.max(...z) + SWITCH_BANK.plateWidth / 2, k).toBeLessThanOrEqual(SWITCH_BANK.panelHalfWidth);
      expect(d.pitch, k).toBeGreaterThanOrEqual(SWITCH_BANK.plateWidth + 0.04); // room for a gloved finger
    }
    for (const h of Object.values(STYLE_HEIGHT)) expect(h).toBeGreaterThan(0);
  });
  it('only flight switches remain, with bilingual labels; guards point at real switches', () => {
    expect(FLIGHT_SWITCHES.map((s) => s.id)).not.toContain('PAUSE');
    expect(FLIGHT_SWITCHES.map((s) => s.id)).not.toContain('CENTER');
    for (const s of FLIGHT_SWITCHES) { expect(s.en.length).toBeGreaterThan(0); expect(s.zh.length).toBeGreaterThan(0); }
    const ids = FLIGHT_SWITCHES.map((s) => s.id);
    for (const d of Object.values(SWITCH_DESIGNS)) for (const g of d.guarded) expect(ids).toContain(g);
  });
  it('switchZ is centred and evenly spaced', () => {
    const z = switchZ(6, 0.16);
    expect(z[0] + z[5]).toBeCloseTo(0, 9);
    expect(z[1] - z[0]).toBeCloseTo(0.16, 9);
  });
});
