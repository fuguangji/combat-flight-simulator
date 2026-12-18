import { describe, expect, it } from 'vitest';
import { STATE_LEN, decodeSnapshot, S } from '../src/physics/stateLayout';
import { WARNINGS, activeWarnings } from '../src/physics/warnings';

describe('warning table', () => {
  it('lists bits 0..n-1 in order with non-increasing level (priority order)', () => {
    WARNINGS.forEach((w, i) => expect(w.bit).toBe(i));
    for (let i = 1; i < WARNINGS.length; i++) expect(WARNINGS[i].level).toBeLessThanOrEqual(WARNINGS[i - 1].level);
  });

  it('keeps warning levels ordered and G-limit / stall are thresholded in the physics core', () => {
    expect(WARNINGS.find((w) => w.text === 'G LIMIT')?.level).toBe(1);
    expect(WARNINGS.find((w) => w.text === 'STALL')?.level).toBe(3);
  });

  it('returns active warnings highest priority first', () => {
    const mask = (1 << 5) | (1 << 0) | (1 << 12);
    expect(activeWarnings(mask).map((w) => w.text)).toEqual(['PULL UP', 'TERRAIN', 'G LIMIT']);
    expect(activeWarnings(0)).toEqual([]);
  });
});

describe('snapshot decoding (v8 layout)', () => {
  it('reads the warning / engine fields from their fixed offsets', () => {
    const b = new Float64Array(STATE_LEN);
    b[S.WARN_MASK] = 33;
    b[S.WARN_LEVEL] = 3;
    b[S.WARN_PRIMARY] = 0;
    b[S.FUEL] = 1234;
    b[S.AFTERBURNER] = 1;
    b[S.G_AVAIL] = 7.5;
    const s = decodeSnapshot(b);
    expect(s.warnMask).toBe(33);
    expect(s.warnLevel).toBe(3);
    expect(s.warnPrimary).toBe(0);
    expect(s.fuel).toBe(1234);
    expect(s.afterburner).toBe(true);
    expect(s.gAvailable).toBe(7.5);
  });

  it('reads the v8 overspeed/damage tail and defaults it for a pre-v8 buffer', () => {
    expect(STATE_LEN).toBe(46);
    const b = new Float64Array(STATE_LEN);
    b[S.OVERSPEED_RATIO] = 1.15;
    b[S.STRUCTURAL_STRESS] = 0.3;
    b[S.STRUCTURAL_DAMAGE] = 0.05;
    b[S.BUFFET] = 0.42;
    b[S.THRUST_FACTOR] = 0.9;
    b[S.CONTROL_FACTOR] = 0.895;
    const s = decodeSnapshot(b);
    expect(s.overspeedRatio).toBe(1.15);
    expect(s.structuralStress).toBe(0.3);
    expect(s.structuralDamage).toBe(0.05);
    expect(s.buffet).toBe(0.42);
    expect(s.thrustFactor).toBe(0.9);
    expect(s.controlFactor).toBe(0.895);
    const old = decodeSnapshot(new Float64Array(40));
    expect(old.overspeedRatio).toBe(0);
    expect(old.thrustFactor).toBe(1);
    expect(old.controlFactor).toBe(1);
  });
});
