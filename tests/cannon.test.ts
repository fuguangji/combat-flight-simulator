import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '../src/aircraft/registry';
import {
  CANNON_CATALOG, cannonTriggerIntervalSeconds, cannonVolleyDamage, getCannonDefinition,
} from '../src/combat/cannonCatalog';
import { CombatSimulation } from '../src/combat/simulation';
import type { Vec3 } from '../src/core/math';

const aircraft = {
  position: [0, 1000, 0] as Vec3,
  velocity: [0, 0, -180] as Vec3,
  orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] as [number, number, number, number],
};

describe('per-airframe cannon fits', () => {
  it('every named aircraft has its own cannon definition', () => {
    const named = AIRCRAFT.filter((a) => CANNON_CATALOG[a.key]);
    expect(named).toHaveLength(16);
    for (const definition of Object.values(CANNON_CATALOG)) {
      expect(definition.caliberMm).toBeGreaterThanOrEqual(20);
      expect(definition.ammoCapacity).toBeGreaterThan(0);
      expect(definition.muzzleVelocityMps).toBeGreaterThan(500);
      expect(definition.damagePerHit).toBeGreaterThan(0);
    }
  });

  it('Brontide-97: 30 mm seven-barrel rotary at very high rate', () => {
    const brontide = getCannonDefinition('brontide-97');
    expect(brontide.caliberMm).toBe(30);
    expect(brontide.barrels).toBe(7);
    expect(brontide.rateOfFireRpm).toBeGreaterThan(3500);
    expect(brontide.ammoCapacity).toBeGreaterThan(1000);
    expect(cannonTriggerIntervalSeconds(brontide)).toBeLessThan(0.02);
  });

  it('Helios Keep-37: five 70 mm guns together, slow but huge volley damage', () => {
    const helios = getCannonDefinition('helios-keep-37');
    expect(helios.caliberMm).toBe(70);
    expect(helios.barrels).toBe(5);
    expect(helios.roundsPerTrigger).toBe(5);
    expect(helios.rateOfFireRpm).toBeLessThan(200);
    expect(cannonVolleyDamage(helios)).toBeGreaterThan(cannonVolleyDamage(getCannonDefinition('brontide-97')) * 5);
  });

  it('fighters carry single-installation 20-30 mm guns with distinct rates', () => {
    const rates = new Set(Object.values(CANNON_CATALOG).map((c) => c.rateOfFireRpm));
    expect(rates.size).toBeGreaterThanOrEqual(6);
    expect(getCannonDefinition('crotalus-21').caliberMm).toBe(27);
    expect(getCannonDefinition('umbra-35').caliberMm).toBe(25);
    // Aliases from before the rename still resolve.
    expect(getCannonDefinition('thunder-97').barrels).toBe(7);
  });
});

describe('cannon wired into the simulation', () => {
  it('configureCannon seeds the HUD ammunition count from the fit', () => {
    const sim = new CombatSimulation(() => 0.5);
    sim.reset(aircraft.position, 0);
    sim.configureCannon(getCannonDefinition('brontide-97'));
    expect(sim.cannonRounds).toBe(1174);
    sim.configureCannon(getCannonDefinition('pallas-s'));
    expect(sim.cannonRounds).toBe(300);
  });

  it('Helios Keep-37 spawns five projectiles and consumes five rounds per trigger', () => {
    const sim = new CombatSimulation(() => 0.5);
    sim.reset(aircraft.position, 0);
    sim.configureCannon(getCannonDefinition('helios-keep-37'));
    expect(sim.fireCannon(aircraft)).toBe(true);
    expect(sim.bullets).toHaveLength(5);
    expect(sim.cannonRounds).toBe(495);
    expect(sim.bullets[0].damage).toBeGreaterThan(3);
  });

  it('muzzle velocity and damage differ per fit; armour reduces cannon damage', () => {
    const sim = new CombatSimulation(() => 0.5);
    sim.reset(aircraft.position, 0);
    const target = sim.getContact('ECHO-01')!;
    target.position = [0, 1000, -300];
    target.previousPosition = [...target.position];
    sim.configureContactAircraft(target.id, 'helios-keep-37'); // armoured fortress
    const healthBefore = target.health;
    expect(healthBefore).toBe(16);
    sim.configureCannon(getCannonDefinition('accipiter-16'));
    sim.fireCannon(aircraft);
    const bulletSpeed = Math.hypot(...sim.bullets[0].velocity);
    expect(bulletSpeed).toBeGreaterThan(1100); // 1036 m/s muzzle + aircraft speed
    for (let i = 0; i < 10 && sim.bullets.length; i++) sim.update(0.05);
    // 1 damage * (1 - 0.45 resistance) = 0.55 removed.
    expect(target.health).toBeCloseTo(healthBefore - 0.55, 5);
    expect(target.alive).toBe(true);
  });

  it('dispersion spreads projectiles inside the cone', () => {
    let seed = 0.13;
    const rng = () => { seed = (seed * 7.13) % 1; return seed; };
    const sim = new CombatSimulation(rng);
    sim.reset(aircraft.position, 0);
    sim.configureCannon(getCannonDefinition('helios-keep-37'));
    sim.fireCannon(aircraft);
    const directions = new Set(sim.bullets.map((b) =>
      b.velocity.map((v) => v.toFixed(1)).join(',')));
    expect(directions.size).toBeGreaterThan(1);
  });
});
