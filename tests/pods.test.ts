import { describe, expect, it } from 'vitest';
import { aircraftRegistry, PHYSICS_KEYS } from '../src/aircraft/registry';
import { POD_CATALOG, resolveAircraftEffects, validatePodLoadout } from '../src/aircraft/pods';
import { CombatSimulation, launchEnvelope } from '../src/combat/simulation';
import type { Vec3 } from '../src/core/math';

const physicsValue = (key: string, array: Float64Array): number =>
  array[PHYSICS_KEYS.indexOf(key)];

describe('pod catalogue and compatibility', () => {
  it('defines EW, targeting, recon, drop-tank and datalink pods with mass and drag', () => {
    expect(Object.keys(POD_CATALOG).sort()).toEqual(
      ['datalink-pod', 'drop-tank', 'ew-pod', 'recon-pod', 'targeting-pod']);
    for (const pod of Object.values(POD_CATALOG)) {
      expect(pod.massKg, pod.id).toBeGreaterThan(0);
      expect(pod.dragCd0, pod.id).toBeGreaterThan(0);
      expect(pod.capacityUnits, pod.id).toBeGreaterThan(0);
      expect(pod.mountTypes.length, pod.id).toBeGreaterThan(0);
      // Batch B: every pod documents its active mode for loadout/tutorial.
      expect(pod.activeSummary, pod.id).toContain('主動');
      expect(pod.description.length, pod.id).toBeGreaterThan(20);
    }
    expect(POD_CATALOG['ew-pod'].kind).toBe('ew');
    expect(POD_CATALOG['datalink-pod'].kind).toBe('datalink');
  });

  it('datalink pod validates on pod/wing mounts and adds passive link factors', () => {
    const crotalus = aircraftRegistry.find('crotalus-21')!;
    expect(validatePodLoadout(crotalus, ['datalink-pod']).ok).toBe(true);
    const clean = resolveAircraftEffects('accipiter-16');
    const linked = resolveAircraftEffects('accipiter-16', ['datalink-pod']);
    expect(clean.datalinkLockShareFactor).toBe(1);
    expect(linked.datalinkLockShareFactor).toBeGreaterThan(1);
    expect(linked.midcourseUpdateFactor).toBeGreaterThan(1);
    expect(linked.exposureFactor).toBeGreaterThan(clean.exposureFactor);
    // Passive EW/recon exposure is part of the standby baseline too.
    expect(resolveAircraftEffects('accipiter-16', ['ew-pod']).exposureFactor).toBeGreaterThan(0);
  });

  it('validates mounts, slot limits and capacity against the airframe', () => {
    const crotalus = aircraftRegistry.find('crotalus-21')!; // 1 pod slot, capacity 4
    expect(validatePodLoadout(crotalus, ['ew-pod']).ok).toBe(true);
    // Phase B: wing-capable pods may overflow onto wing stations, so two
    // flexible pods fit Crotalus-21 (1 pod slot + wing); a pod-only pod
    // plus two more still fits, but unknown ids never do.
    expect(validatePodLoadout(crotalus, ['ew-pod', 'recon-pod']).ok).toBe(true);
    expect(validatePodLoadout(crotalus, ['targeting-pod', 'targeting-pod']).ok).toBe(false);
    expect(validatePodLoadout(crotalus, ['no-such-pod']).ok).toBe(false);
    const pelagia = aircraftRegistry.find('pelagia-9')!; // no pod mount
    expect(validatePodLoadout(pelagia, ['targeting-pod']).ok).toBe(false);
    expect(validatePodLoadout(pelagia, ['drop-tank']).ok).toBe(true); // wing mount
  });
});

describe('pod and built-in effects', () => {
  it('EW pod compresses enemy radar lock range and raises break-lock chance', () => {
    const clean = resolveAircraftEffects('accipiter-16');
    const jammed = resolveAircraftEffects('accipiter-16', ['ew-pod']);
    expect(jammed.enemyRadarLockRangeFactor).toBeLessThan(clean.enemyRadarLockRangeFactor);
    expect(jammed.radarBreakLockBonus).toBeGreaterThan(clean.radarBreakLockBonus);
  });

  it('Revenant-3 built-in EW and Umbra-35 DAS work without pods', () => {
    const revenant = resolveAircraftEffects('revenant-3');
    const plain = resolveAircraftEffects('accipiter-16');
    expect(revenant.ewStrength).toBeGreaterThan(0.5);
    expect(revenant.enemyRadarLockRangeFactor).toBeLessThan(plain.enemyRadarLockRangeFactor);
    const umbra = resolveAircraftEffects('umbra-35');
    expect(umbra.radarRangeFactor).toBeGreaterThan(plain.radarRangeFactor);
    expect(umbra.irLockRangeFactor).toBeGreaterThan(1);
    // Stealth compresses enemy lock range far below a conventional fighter.
    expect(umbra.enemyRadarLockRangeFactor).toBeLessThan(0.5);
    expect(resolveAircraftEffects('aquila-22').enemyRadarLockRangeFactor).toBeLessThan(0.55);
  });

  it('recon pod expands own radar range; targeting pod stretches ground lock', () => {
    const clean = resolveAircraftEffects('bastion-99');
    expect(resolveAircraftEffects('bastion-99', ['recon-pod']).radarRangeFactor)
      .toBeGreaterThan(clean.radarRangeFactor);
    const targeting = resolveAircraftEffects('bastion-99', ['targeting-pod']);
    expect(targeting.groundLockRangeFactor).toBeGreaterThan(1);
    expect(targeting.groundAccuracyFactor).toBeGreaterThan(1);
    // ...and the launch envelope actually reads it.
    const base = launchEnvelope('emberfall09', 1500);
    const stretched = launchEnvelope('emberfall09', 1500, {
      maxRangeFactor: targeting.groundLockRangeFactor,
    });
    expect(base.ok).toBe(false);
    expect(stretched.ok).toBe(true);
  });

  it('drop tank adds fuel to the physics scalars at mass and drag cost', () => {
    const definition = aircraftRegistry.find('accipiter-16')!;
    const clean = definition.toPhysicsArray(resolveAircraftEffects('accipiter-16').physicsOverrides);
    const tanked = definition.toPhysicsArray(
      resolveAircraftEffects('accipiter-16', ['drop-tank']).physicsOverrides);
    expect(physicsValue('fuel_capacity', tanked)).toBeGreaterThan(physicsValue('fuel_capacity', clean));
    expect(physicsValue('empty_mass', tanked)).toBeGreaterThan(physicsValue('empty_mass', clean));
    expect(physicsValue('cd0', tanked)).toBeGreaterThan(physicsValue('cd0', clean));
    expect(resolveAircraftEffects('accipiter-16', ['drop-tank']).extraFuelKg).toBeGreaterThan(0);
  });

  it('EW pod on the target makes chaff seduction succeed where it otherwise fails', () => {
    const aircraft = {
      position: [0, 1000, 0] as Vec3,
      velocity: [0, 0, -180] as Vec3,
      orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] as [number, number, number, number],
    };
    const run = (podIds: string[]): boolean => {
      // Roll 0.62: Bolide-88 terminal resistance ~0.63 clean, lower when jammed.
      const sim = new CombatSimulation(() => 0.62);
      sim.reset(aircraft.position, 0);
      const target = sim.getContact('ECHO-01')!;
      target.position = [0, 1000, -2000];
      target.previousPosition = [...target.position];
      sim.configureContactAircraft(target.id, 'accipiter-16', podIds);
      sim.configureCountermeasures(target.id, 0, 0);
      sim.fireMissile(aircraft, target.id, '#7de7ff', { id: 'bolide88', lockEstablished: true });
      sim.configureCountermeasures(target.id, 5, 5);
      sim.dispense(target.id, 'chaff', target.position, target.velocity);
      sim.update(0.05);
      return sim.missiles[0].seducedDecoyId !== null;
    };
    expect(run([])).toBe(false);
    expect(run(['ew-pod'])).toBe(true);
  });
});
