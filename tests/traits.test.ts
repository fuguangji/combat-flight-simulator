import { describe, expect, it } from 'vitest';
import { AIRCRAFT, PHYSICS_KEYS, aircraftRegistry } from '../src/aircraft/registry';
import {
  AIRCRAFT_TRAITS, carrierLandingTolerance, enemyRadarLockRangeFactor, getAircraftTraits,
  sweepAeroFactors, sweepAngleDeg, thermalState, traitPhysicsOverrides,
} from '../src/aircraft/traits';
import { resolveAircraftEffects } from '../src/aircraft/pods';
import { calculateLandingGuidance, createLandingApproach, landingAdvice } from '../src/navigation/landingGuidance';
import { SITE_MARKERS } from '../src/world/sites';

const physicsValue = (key: string, array: Float64Array): number =>
  array[PHYSICS_KEYS.indexOf(key)];

describe('aircraft traits data', () => {
  it('covers all 16 named aircraft with feature tags', () => {
    expect(Object.keys(AIRCRAFT_TRAITS)).toHaveLength(16);
    for (const aircraft of AIRCRAFT) {
      if (!AIRCRAFT_TRAITS[aircraft.key]) continue;
      expect(getAircraftTraits(aircraft.key).tags.length, aircraft.key).toBeGreaterThan(0);
      expect(getAircraftTraits(aircraft.key).thermal.ceilingM, aircraft.key)
        .toBe(aircraft.specs.ceilingM);
    }
  });

  it('stealth airframes have tiny RCS and compressed enemy lock range', () => {
    for (const key of ['umbra-35', 'aquila-22']) {
      const traits = getAircraftTraits(key);
      expect(traits.stealth, key).toBe(true);
      expect(traits.rcsM2, key).toBeLessThan(0.5);
      expect(enemyRadarLockRangeFactor(traits), key)
        .toBeLessThan(enemyRadarLockRangeFactor(getAircraftTraits('accipiter-16')) * 0.6);
    }
  });

  it('carrier airframes have tailhooks and wider deck tolerance', () => {
    for (const key of ['pelagia-9', 'vespa-18']) {
      const traits = getAircraftTraits(key);
      expect(traits.carrier, key).toBe(true);
      expect(traits.tailhook, key).toBe(true);
      const tolerance = carrierLandingTolerance(traits);
      expect(tolerance.maxSinkFactor).toBeGreaterThan(1);
      expect(tolerance.maxSpeedFactor).toBeGreaterThan(1);
      expect(tolerance.deckCaptureWindowM).toBeGreaterThan(0);
    }
    expect(carrierLandingTolerance(getAircraftTraits('crotalus-21')).maxSpeedFactor).toBe(1);
  });

  it('carrier tolerance widens the landing-advice speed limit on deck', () => {
    const carrier = SITE_MARKERS.find((site) => site.kind === 'carrier')!;
    const approach = createLandingApproach(carrier, [carrier.x, 800, carrier.z - 6000], 0);
    const guidance = calculateLandingGuidance(approach, {
      position: [carrier.x, 300, carrier.z - 3000],
      heading: 0, altitude: 300, speed: 110, verticalSpeed: -4,
    });
    // 110 m/s is over the generic limit but inside the carrier tolerance.
    expect(landingAdvice(guidance)).toContain('SLOW DOWN');
    expect(landingAdvice(guidance, getAircraftTraits('pelagia-9'))).not.toContain('SLOW DOWN');
  });
});

describe('trait flight mechanics', () => {
  it('Foehn-4 wings sweep back automatically with Mach', () => {
    const foehn = getAircraftTraits('foehn-4');
    expect(sweepAngleDeg(foehn, 0.4)).toBe(25);
    expect(sweepAngleDeg(foehn, 1.0)).toBeGreaterThan(40);
    expect(sweepAngleDeg(foehn, 1.8)).toBe(67);
    const unswept = sweepAeroFactors(25);
    const swept = sweepAeroFactors(67);
    expect(unswept.liftFactor).toBeGreaterThan(swept.liftFactor);
    expect(swept.dragFactor).toBeLessThan(unswept.dragFactor);
    expect(unswept.inducedFactor).toBeLessThan(swept.inducedFactor);
  });

  it('supercruise airframes get stronger mil thrust and lower wave drag in physics', () => {
    for (const key of ['acantha-15', 'aquila-22', 'sirocco-8']) {
      const definition = aircraftRegistry.find(key)!;
      const traits = getAircraftTraits(key);
      expect(traits.supercruiseMach, key).toBeGreaterThan(1);
      const overrides = traitPhysicsOverrides(traits);
      expect(overrides.milThrustFactor, key).toBeGreaterThan(1.15);
      expect(overrides.cdWaveFactor, key).toBeLessThan(0.65);
      const plain = definition.toPhysicsArray();
      const tuned = definition.toPhysicsArray(resolveAircraftEffects(key).physicsOverrides);
      expect(physicsValue('max_thrust_sl', tuned), key)
        .toBeGreaterThan(physicsValue('max_thrust_sl', plain));
      expect(physicsValue('cd_wave', tuned), key)
        .toBeLessThan(physicsValue('cd_wave', plain));
      // Afterburner thrust is untouched: supercruise is a military-power trait.
      expect(physicsValue('ab_thrust_sl', tuned), key)
        .toBe(physicsValue('ab_thrust_sl', plain));
    }
    expect(getAircraftTraits('accipiter-16').supercruiseMach).toBeUndefined();
  });

  it('thrust vectoring raises the stall-alpha tolerance in physics', () => {
    for (const key of ['crotalus-21', 'aquila-22']) {
      const definition = aircraftRegistry.find(key)!;
      expect(getAircraftTraits(key).thrustVectoring?.alphaToleranceDeg, key).toBeGreaterThan(8);
      const plain = definition.toPhysicsArray();
      const tuned = definition.toPhysicsArray(resolveAircraftEffects(key).physicsOverrides);
      expect(physicsValue('alpha_stall', tuned), key)
        .toBeGreaterThan(physicsValue('alpha_stall', plain) + 0.15);
    }
  });

  it('armoured airframes carry more hit points and damage resistance', () => {
    const helios = getAircraftTraits('helios-keep-37');
    const bastion = getAircraftTraits('bastion-99');
    const light = getAircraftTraits('accipiter-16');
    expect(helios.armor.hitPoints).toBeGreaterThan(bastion.armor.hitPoints);
    expect(bastion.armor.hitPoints).toBeGreaterThan(light.armor.hitPoints);
    expect(helios.armor.damageResistance).toBeGreaterThan(0.3);
    expect(bastion.armor.damageResistance).toBeGreaterThan(light.armor.damageResistance);
  });

  it('high-altitude fast flyers ride a thermal limit', () => {
    for (const key of ['borealis-7', 'noctua-12', 'pallas-s']) {
      const traits = getAircraftTraits(key);
      expect(traits.thermal.ceilingM, key).toBeGreaterThan(20000);
      const cruise = thermalState(traits, traits.thermal.heatWarningMach - 0.4, 15000);
      expect(cruise.warning, key).toBe(false);
      const hot = thermalState(traits, traits.thermal.thermalLimitMach, 8000);
      expect(hot.warning, key).toBe(true);
      expect(hot.heatIndex, key).toBeGreaterThan(cruise.heatIndex);
      expect(thermalState(traits, 1, traits.thermal.ceilingM + 1000).aboveCeiling, key).toBe(true);
    }
    // Same Mach heats more at low altitude (denser air).
    const borealis = getAircraftTraits('borealis-7');
    expect(thermalState(borealis, 2.6, 2000).heatIndex)
      .toBeGreaterThan(thermalState(borealis, 2.6, 20000).heatIndex);
  });
});
