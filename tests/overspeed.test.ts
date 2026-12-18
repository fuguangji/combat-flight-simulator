import { describe, expect, it } from 'vitest';
import {
  buffetLevel,
  controlFactorFor,
  gLimitFactorFor,
  overspeedRatio,
  overspeedThrustFactor,
  stepStructuralDamage,
  stepStructuralStress,
  structuralDamageRate,
  thrustFactorFor,
} from '../src/physics/overspeed';
import { STATE_LEN, decodeSnapshot, interpolateSnapshots, S } from '../src/physics/stateLayout';

const DT = 1 / 30;

/** Fly at a constant overspeed ratio, mirroring the Rust substep update order. */
function fly(ratio: number, seconds: number, stress = 0, damage = 0): { stress: number; damage: number } {
  let s = stress;
  let d = damage;
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    s = stepStructuralStress(s, ratio, DT);
    d = stepStructuralDamage(d, s, ratio, DT);
  }
  return { stress: s, damage: d };
}

describe('overspeed ratio', () => {
  it('takes whichever limit binds first', () => {
    expect(overspeedRatio(62_000, 1.0, 62_000, 2.0)).toBe(1);
    expect(overspeedRatio(31_000, 2.4, 62_000, 2.0)).toBeCloseTo(1.2);
    expect(overspeedRatio(0, 0, 62_000, 2.0)).toBe(0);
    expect(overspeedRatio(1000, 1, 0, 0)).toBe(0); // degenerate limits never divide by zero
  });
});

describe('structural stress grading', () => {
  it('a brief exceedance only nudges stress and does no damage', () => {
    const { stress, damage } = fly(1.1, 2);
    expect(stress).toBeGreaterThan(0.1);
    expect(stress).toBeLessThan(0.3);
    expect(damage).toBe(0);
  });

  it('ratio 1.1 reaches high stress in about 6-10 s', () => {
    expect(fly(1.1, 6).stress).toBeGreaterThan(0.5);
    const at8 = fly(1.1, 8).stress;
    expect(at8).toBeGreaterThan(0.65);
    expect(at8).toBeLessThan(0.85);
  });

  it('ratio 1.3 saturates stress in about 2-3 s', () => {
    expect(fly(1.3, 2).stress).toBeGreaterThan(0.7);
    expect(fly(1.3, 2.6).stress).toBeGreaterThan(0.95);
  });

  it('stress recovers inside the limit, barely in the 0.95-1.0 band', () => {
    expect(fly(0.8, 10, 0.8).stress).toBeCloseTo(0.4, 1); // ~0.04/s
    const band = fly(0.98, 10, 0.8).stress;
    expect(band).toBeLessThan(0.8);
    expect(band).toBeGreaterThan(0.75);
    expect(stepStructuralStress(0.5, 1.0, 10)).toBe(0.5);
    expect(fly(0.5, 30, 1).stress).toBe(0);
  });
});

describe('structural damage', () => {
  it('needs sustained overstress: tens of seconds at ratio 1.3 to heavy damage', () => {
    expect(fly(1.3, 10).damage).toBeGreaterThan(0.03);
    expect(fly(1.3, 10).damage).toBeLessThan(0.2);
    expect(fly(1.3, 50).damage).toBeGreaterThan(0.5);
  });

  it('extreme ratios damage far faster', () => {
    expect(structuralDamageRate(1, 1.75)).toBeGreaterThan(4 * structuralDamageRate(1, 1.3));
    expect(fly(1.75, 10).damage).toBeGreaterThan(3 * fly(1.3, 10).damage);
    expect(structuralDamageRate(0.5, 1.1)).toBe(0);
    expect(structuralDamageRate(0, 1.25)).toBe(0);
  });

  it('back inside the limit stress recovers but damage does not', () => {
    const hurt = fly(1.3, 20);
    expect(hurt.damage).toBeGreaterThan(0.1);
    // stress first has to fall below the 0.55 damage threshold; then damage holds still
    const recovered = fly(0.8, 30, 0.5, hurt.damage);
    expect(recovered.stress).toBe(0);
    expect(recovered.damage).toBe(hurt.damage);
  });

  it('damage keeps accumulating while stress stays above the threshold', () => {
    const after = fly(0.9, 5, 1, 0);
    expect(after.stress).toBeGreaterThan(0.55);
    expect(after.damage).toBeGreaterThan(0);
  });
});

describe('buffet / surge / control consequences', () => {
  it('buffet rises monotonically with ratio and stress', () => {
    expect(buffetLevel(0.5, 0)).toBe(0);
    let prev = -1;
    for (const ratio of [0.9, 1.0, 1.1, 1.2, 1.3]) {
      const b = buffetLevel(ratio, 0.2);
      expect(b).toBeGreaterThan(prev);
      prev = b;
    }
    expect(buffetLevel(1.5, 0.2)).toBe(buffetLevel(1.3, 0.2)); // ratio term saturated
    expect(buffetLevel(1.1, 0.8)).toBeGreaterThan(buffetLevel(1.1, 0));
    expect(buffetLevel(2, 1)).toBe(1);
  });

  it('surge thrust factor is 1 up to 1.08 then falls monotonically with ratio', () => {
    expect(overspeedThrustFactor(1.08, 3)).toBe(1);
    for (const t of [0, 0.37, 1.9]) {
      expect(overspeedThrustFactor(1.2, t)).toBeLessThan(overspeedThrustFactor(1.1, t));
      expect(overspeedThrustFactor(1.4, t)).toBeLessThan(overspeedThrustFactor(1.2, t));
    }
    expect(thrustFactorFor(0.5, 0, 0.5)).toBe(0.5); // damage factor alone
    expect(thrustFactorFor(1.3, 0, 0.5)).toBeLessThan(0.5);
  });

  it('surge oscillation is deterministic and visible at a fixed ratio', () => {
    const samples = Array.from({ length: 40 }, (_, i) => overspeedThrustFactor(1.3, i * 0.05));
    expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(0.03);
    expect(overspeedThrustFactor(1.3, 0.37)).toBe(overspeedThrustFactor(1.3, 0.37));
  });

  it('control and G-limit factors fall monotonically with stress and scale damage', () => {
    let prev = Number.POSITIVE_INFINITY;
    for (const stress of [0, 0.25, 0.5, 0.75, 1]) {
      const c = controlFactorFor(stress, 1);
      expect(c).toBeLessThan(prev);
      prev = c;
    }
    expect(controlFactorFor(0, 0.5)).toBe(0.5);
    expect(controlFactorFor(1, 1)).toBeCloseTo(0.65);
    expect(gLimitFactorFor(1, 1)).toBeCloseTo(0.7);
    expect(gLimitFactorFor(0, 0.5)).toBe(0.5);
  });
});

describe('snapshot v8 overspeed tail', () => {
  it('decodes the six appended fields from their fixed offsets', () => {
    expect(STATE_LEN).toBe(46);
    const b = new Float64Array(STATE_LEN);
    b[S.OVERSPEED_RATIO] = 1.21;
    b[S.STRUCTURAL_STRESS] = 0.4;
    b[S.STRUCTURAL_DAMAGE] = 0.12;
    b[S.BUFFET] = 0.55;
    b[S.THRUST_FACTOR] = 0.8;
    b[S.CONTROL_FACTOR] = 0.86;
    const s = decodeSnapshot(b);
    expect(s.overspeedRatio).toBe(1.21);
    expect(s.structuralStress).toBe(0.4);
    expect(s.structuralDamage).toBe(0.12);
    expect(s.buffet).toBe(0.55);
    expect(s.thrustFactor).toBe(0.8);
    expect(s.controlFactor).toBe(0.86);
  });

  it('defaults neutrally for a pre-v8 short buffer', () => {
    const s = decodeSnapshot(new Float64Array(40));
    expect(s.overspeedRatio).toBe(0);
    expect(s.structuralStress).toBe(0);
    expect(s.structuralDamage).toBe(0);
    expect(s.buffet).toBe(0);
    expect(s.thrustFactor).toBe(1);
    expect(s.controlFactor).toBe(1);
  });

  it('interpolates the appended fields', () => {
    const rawA = new Float64Array(STATE_LEN);
    rawA[S.THRUST_FACTOR] = 1;
    rawA[S.CONTROL_FACTOR] = 1;
    const a = decodeSnapshot(rawA);
    const raw = new Float64Array(STATE_LEN);
    raw[S.OVERSPEED_RATIO] = 1.4;
    raw[S.STRUCTURAL_STRESS] = 0.8;
    raw[S.THRUST_FACTOR] = 0.6;
    raw[S.CONTROL_FACTOR] = 0.72;
    const mid = interpolateSnapshots(a, decodeSnapshot(raw), 0.5);
    expect(mid.overspeedRatio).toBeCloseTo(0.7);
    expect(mid.structuralStress).toBeCloseTo(0.4);
    expect(mid.thrustFactor).toBeCloseTo(0.8);
    expect(mid.controlFactor).toBeCloseTo(0.86);
  });
});
