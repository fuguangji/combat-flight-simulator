import { describe, expect, it } from 'vitest';
import { aiDamageFactors, damageEffects, damageTier } from '../src/combat/damage';

describe('damage model', () => {
  it('tiers follow health fraction thresholds', () => {
    expect(damageTier(1)).toBe('intact');
    expect(damageTier(0.8)).toBe('light');
    expect(damageTier(0.6)).toBe('moderate');
    expect(damageTier(0.4)).toBe('heavy');
    expect(damageTier(0.1)).toBe('critical');
    expect(damageTier(0)).toBe('destroyed');
  });

  it('intact aircraft has no penalties', () => {
    const e = damageEffects(1);
    expect(e.thrustFactor).toBeCloseTo(1, 5);
    expect(e.controlFactor).toBe(1);
    expect(e.radarRangeFactor).toBe(1);
    expect(e.weaponFailureChance).toBe(0);
    expect(e.fuelLeakKgMin).toBe(0);
    expect(e.gearOk).toBe(true);
    expect(e.autopilotOk).toBe(true);
    expect(e.smokeLevel).toBe(0);
  });

  it('performance degrades monotonically as health falls', () => {
    const fractions = [1, 0.85, 0.75, 0.5, 0.25, 0.1];
    const effects = fractions.map((f) => damageEffects(f));
    for (let i = 1; i < effects.length; i++) {
      expect(effects[i].thrustFactor).toBeLessThanOrEqual(effects[i - 1].thrustFactor);
      expect(effects[i].controlFactor).toBeLessThanOrEqual(effects[i - 1].controlFactor);
      expect(effects[i].rollFactor).toBeLessThanOrEqual(effects[i - 1].rollFactor);
      expect(effects[i].maxGFactor).toBeLessThanOrEqual(effects[i - 1].maxGFactor);
      expect(effects[i].radarRangeFactor).toBeLessThanOrEqual(effects[i - 1].radarRangeFactor);
      expect(effects[i].weaponFailureChance).toBeGreaterThanOrEqual(effects[i - 1].weaponFailureChance);
      expect(effects[i].fuelLeakKgMin).toBeGreaterThanOrEqual(effects[i - 1].fuelLeakKgMin);
    }
  });

  it('half health is a real handicap, quarter health is critical', () => {
    const half = damageEffects(0.5);
    expect(half.thrustFactor).toBeLessThan(0.8);
    expect(half.controlFactor).toBeLessThan(0.8);
    expect(half.radarRangeFactor).toBeLessThan(0.7);
    expect(half.fuelLeakKgMin).toBeGreaterThan(0);
    expect(half.smokeLevel).toBeGreaterThanOrEqual(1);
    const quarter = damageEffects(0.25);
    expect(quarter.tier).toBe('critical');
    expect(quarter.thrustFactor).toBeLessThan(0.6);
    expect(quarter.weaponFailureChance).toBeGreaterThan(0.15);
    expect(quarter.smokeLevel).toBe(2);
    expect(damageEffects(0.1).smokeLevel).toBe(3);
  });

  it('subsystems fail in a believable order and report status', () => {
    const e = damageEffects(0.3, 7);
    expect(e.subsystems).toHaveLength(7);
    for (const sub of e.subsystems) {
      expect(sub.health).toBeGreaterThanOrEqual(0);
      expect(sub.health).toBeLessThanOrEqual(1);
      expect(['OK', 'DEGRADED', 'FAILED']).toContain(sub.status);
    }
    // Sensors degrade earlier than gear.
    const sensors = e.subsystems.find((s) => s.id === 'sensors')!;
    const gear = e.subsystems.find((s) => s.id === 'gear')!;
    expect(sensors.health).toBeLessThan(gear.health);
    expect(damageEffects(0.05).gearOk).toBe(false);
    expect(damageEffects(0.05).autopilotOk).toBe(false);
  });

  it('damaged AI manoeuvres worse and shoots less often', () => {
    const fresh = aiDamageFactors(1);
    const hurt = aiDamageFactors(0.4);
    expect(fresh.maneuverFactor).toBeCloseTo(1, 5);
    expect(hurt.maneuverFactor).toBeLessThan(0.65);
    expect(hurt.launchIntervalFactor).toBeGreaterThan(1.8);
    expect(hurt.dispenseFactor).toBeLessThan(fresh.dispenseFactor);
  });
});
