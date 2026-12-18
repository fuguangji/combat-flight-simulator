import { describe, expect, it } from 'vitest';
import { resolveAircraftEffects } from '../src/aircraft/pods';
import {
  PodSystem, aggregatePodFactors, podDamageFromSubsystems, resolveActiveAircraftEffects,
} from '../src/aircraft/podSystems';
import { damageEffects } from '../src/combat/damage';

const ALL_PODS = ['ew-pod', 'targeting-pod', 'recon-pod', 'drop-tank', 'datalink-pod'];
const tick = (sys: PodSystem, seconds: number, env?: Parameters<PodSystem['update']>[1]) => {
  const events = [];
  for (let t = 0; t < seconds; t += 0.5) events.push(...sys.update(0.5, env));
  return events;
};

describe('passive compatibility', () => {
  it('fresh standby system reproduces resolveAircraftEffects exactly', () => {
    for (const key of ['accipiter-16', 'revenant-3', 'umbra-35']) {
      const passive = resolveAircraftEffects(key, ALL_PODS);
      const active = resolveActiveAircraftEffects(key, ALL_PODS, new PodSystem(ALL_PODS));
      expect(active.ewStrength).toBeCloseTo(passive.ewStrength, 10);
      expect(active.enemyRadarLockRangeFactor).toBeCloseTo(passive.enemyRadarLockRangeFactor, 10);
      expect(active.radarBreakLockBonus).toBeCloseTo(passive.radarBreakLockBonus, 10);
      expect(active.radarRangeFactor).toBeCloseTo(passive.radarRangeFactor, 10);
      expect(active.groundLockRangeFactor).toBeCloseTo(passive.groundLockRangeFactor, 10);
      expect(active.groundAccuracyFactor).toBeCloseTo(passive.groundAccuracyFactor, 10);
      expect(active.extraFuelKg).toBe(passive.extraFuelKg);
      expect(active.datalinkLockShareFactor).toBeCloseTo(passive.datalinkLockShareFactor, 10);
      expect(active.exposureFactor).toBeCloseTo(passive.exposureFactor, 10);
      expect(active.physicsOverrides.massKgDelta).toBe(passive.physicsOverrides.massKgDelta);
      expect(active.physicsOverrides.cd0Delta).toBeCloseTo(passive.physicsOverrides.cd0Delta!, 10);
      expect(active.physicsOverrides.fuelKgDelta).toBe(passive.physicsOverrides.fuelKgDelta);
      expect(active.laserDesignating).toBe(false);
    }
    // No system argument = passive aggregate too.
    expect(resolveActiveAircraftEffects('accipiter-16', ALL_PODS).ewStrength)
      .toBeCloseTo(resolveAircraftEffects('accipiter-16', ALL_PODS).ewStrength, 10);
  });

  it('unknown pod ids are ignored; missing pods reject commands in Chinese', () => {
    const sys = new PodSystem(['no-such-pod']);
    expect(sys.units).toHaveLength(0);
    expect(sys.setEwMode('active').ok).toBe(false);
    expect(sys.setEwMode('active').message).toContain('未掛載');
    expect(sys.jettisonTanks().ok).toBe(false);
    expect(sys.toggleLaser().ok).toBe(false);
  });
});

describe('EW pod active modes', () => {
  it('low/high power raise jamming and exposure above standby; off drops below', () => {
    const sys = new PodSystem(['ew-pod']);
    const standby = sys.factors();
    expect(standby.ewStrength).toBeCloseTo(0.55, 10);
    expect(sys.setEwMode('active', 'low').ok).toBe(true);
    const low = sys.factors();
    expect(low.ewStrength).toBeGreaterThan(standby.ewStrength);
    expect(low.exposureFactor).toBeGreaterThan(standby.exposureFactor);
    expect(low.powerDrawKw).toBeGreaterThan(standby.powerDrawKw);
    sys.setEwMode('active', 'high');
    const high = sys.factors();
    expect(high.ewStrength).toBeGreaterThan(low.ewStrength);
    expect(high.exposureFactor).toBeGreaterThan(low.exposureFactor);
    sys.setEwMode('off');
    expect(sys.factors().ewStrength).toBe(0);
    expect(sys.factors().exposureFactor).toBe(0);
  });

  it('cycleEw walks standby -> low -> high -> standby', () => {
    const sys = new PodSystem(['ew-pod']);
    sys.cycleEw();
    expect(sys.units[0]).toMatchObject({ ewMode: 'active', ewLevel: 'low' });
    sys.cycleEw();
    expect(sys.units[0]).toMatchObject({ ewMode: 'active', ewLevel: 'high' });
    sys.cycleEw();
    expect(sys.units[0].ewMode).toBe('standby');
  });

  it('high power overheats, forces standby + cooldown lock, then recovers', () => {
    const sys = new PodSystem(['ew-pod']);
    sys.setEwMode('active', 'high');
    const events = tick(sys, 60);
    expect(events.some((e) => e.type === 'overheat')).toBe(true);
    expect(sys.units[0].ewMode).toBe('standby');
    expect(sys.units[0].cooldownLock).toBe(true);
    expect(sys.factors().anyOverheated).toBe(true);
    // Activation is rejected while cooling, with a Chinese reason.
    const blocked = sys.setEwMode('active', 'low');
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('冷卻');
    const cooled = tick(sys, 90);
    expect(cooled.some((e) => e.type === 'cooldown-complete')).toBe(true);
    expect(sys.units[0].cooldownLock).toBe(false);
    expect(sys.setEwMode('active', 'low').ok).toBe(true);
  });

  it('standby and low power are thermally sustainable far longer than high', () => {
    const standby = new PodSystem(['ew-pod']);
    tick(standby, 300);
    expect(standby.units[0].heat01).toBe(0);
    const low = new PodSystem(['ew-pod']);
    low.setEwMode('active', 'low');
    tick(low, 60);
    expect(low.units[0].cooldownLock).toBe(false);
    expect(low.units[0].heat01).toBeGreaterThan(0);
  });
});

describe('power pool', () => {
  it('overload scales active bonuses down and warns once', () => {
    const sys = new PodSystem(['ew-pod', 'recon-pod'], { powerCapacityKw: 10 });
    sys.setEwMode('active', 'high'); // 12 kW
    sys.setReconMode('active'); // +8 kW = 20 kW demand vs 10 kW capacity
    const factors = sys.factors();
    expect(factors.powerDrawKw).toBe(20);
    expect(factors.powerFactor).toBeCloseTo(0.5, 10);
    const full = new PodSystem(['ew-pod', 'recon-pod']);
    full.setEwMode('active', 'high');
    full.setReconMode('active');
    expect(factors.ewStrength).toBeLessThan(full.factors().ewStrength);
    expect(factors.radarRangeFactor).toBeLessThan(full.factors().radarRangeFactor);
    const events = sys.update(0.1);
    expect(events.some((e) => e.type === 'power-overload')).toBe(true);
    expect(sys.update(0.1).some((e) => e.type === 'power-overload')).toBe(false);
  });

  it('electrical damage shrinks capacity', () => {
    const sys = new PodSystem(['ew-pod']);
    const before = sys.powerCapacityKw();
    sys.setDamage({ electricalHealth: 0 });
    expect(sys.powerCapacityKw()).toBeLessThan(before);
  });
});

describe('recon and datalink modes', () => {
  it('active scan expands range + classification at exposure cost', () => {
    const sys = new PodSystem(['recon-pod']);
    expect(sys.factors().radarRangeFactor).toBeCloseTo(1.5, 10);
    expect(sys.factors().contactClassificationLevel).toBe(1);
    sys.setReconMode('active');
    const active = sys.factors();
    expect(active.radarRangeFactor).toBeCloseTo(1.9, 10);
    expect(active.contactClassificationLevel).toBe(2);
    expect(active.exposureFactor).toBeGreaterThan(0.4);
    sys.setReconMode('off');
    expect(sys.factors().radarRangeFactor).toBe(1);
    expect(sys.factors().contactClassificationLevel).toBe(0);
  });

  it('datalink active boosts lock sharing and midcourse updates', () => {
    const sys = new PodSystem(['datalink-pod']);
    expect(sys.factors().datalinkLockShareFactor).toBeCloseTo(1.15, 10);
    sys.cycleDatalink();
    expect(sys.factors().datalinkLockShareFactor).toBeCloseTo(1.35, 10);
    expect(sys.factors().midcourseUpdateFactor).toBeCloseTo(1.25, 10);
    sys.setDatalinkMode('off');
    expect(sys.factors().datalinkLockShareFactor).toBe(1);
  });
});

describe('targeting pod: zoom, ground lock, laser', () => {
  const env = { targetId: 'GND-01', rangeM: 8000, lineOfSight: true, obscured01: 0.1, gimbalDeg: 20 };

  it('zoom steps clamp and extend ground-lock range', () => {
    const sys = new PodSystem(['targeting-pod']);
    expect(sys.snapshot().pods[0].zoom).toBe(2);
    sys.adjustZoom(10);
    expect(sys.snapshot().pods[0].zoom).toBe(16);
    sys.adjustZoom(-10);
    expect(sys.snapshot().pods[0].zoom).toBe(1);
    expect(sys.groundLockRangeM(16)).toBeGreaterThan(sys.groundLockRangeM(1));
    // Far target locks only when zoomed in.
    const far = { ...env, rangeM: 20_000 };
    expect(sys.setGroundTarget(far).ok).toBe(false);
    sys.adjustZoom(4);
    expect(sys.setGroundTarget(far).ok).toBe(true);
  });

  it('laser requires lock and boosts ground accuracy while designating', () => {
    const sys = new PodSystem(['targeting-pod']);
    const denied = sys.setLaser(true, env);
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('無地面鎖定');
    expect(sys.setGroundTarget(env).ok).toBe(true);
    const locked = sys.factors();
    expect(locked.groundAccuracyFactor).toBeGreaterThan(1.35);
    expect(sys.setLaser(true, env).ok).toBe(true);
    const designating = sys.factors();
    expect(designating.laserDesignating).toBe(true);
    expect(designating.laserTargetId).toBe('GND-01');
    expect(designating.groundAccuracyFactor).toBeGreaterThan(locked.groundAccuracyFactor);
    expect(sys.snapshot().laserDesignating).toBe(true);
  });

  it('laser breaks with a reason when geometry degrades in update()', () => {
    const sys = new PodSystem(['targeting-pod']);
    sys.setGroundTarget(env);
    sys.setLaser(true, env);
    const events = sys.update(0.1, { targeting: { ...env, obscured01: 0.9 } });
    expect(events.some((e) => e.type === 'laser-break' && e.message.includes('雲霧'))).toBe(true);
    expect(sys.factors().laserDesignating).toBe(false);
    expect(sys.snapshot().pods[0].laserBreakReason).toBe('obscured');
    // Re-lock when clear again, then break on range.
    sys.update(0.1, { targeting: env });
    expect(sys.units[0].groundLock).toBe('locked');
    sys.setLaser(true, env);
    const ranged = sys.update(0.1, { targeting: { ...env, rangeM: 16_000 } });
    expect(ranged.some((e) => e.type === 'laser-break' && e.message.includes('距離'))).toBe(true);
  });

  it('lock loss, gimbal and LOS blocks are reported distinctly', () => {
    const sys = new PodSystem(['targeting-pod']);
    expect(sys.setGroundTarget({ ...env, lineOfSight: false }).message).toContain('視線');
    expect(sys.units[0].groundLock).toBe('searching');
    expect(sys.setGroundTarget({ ...env, gimbalDeg: 80 }).message).toContain('萬向節');
    sys.setGroundTarget(env);
    const events = sys.update(0.1, { targeting: { ...env, lineOfSight: false } });
    expect(events.some((e) => e.type === 'lock-lost')).toBe(true);
    expect(sys.units[0].groundLock).toBe('lost');
    sys.setGroundTarget(null);
    expect(sys.units[0].groundLock).toBe('none');
  });
});

describe('drop tank', () => {
  it('fuel burns from the tank first and reports the shortfall', () => {
    const sys = new PodSystem(['drop-tank', 'drop-tank']);
    expect(sys.factors().fuelKgDelta).toBe(2800);
    const burn = sys.consumeFuel(1500);
    expect(burn.fromTankKg).toBe(1500);
    expect(burn.shortfallKg).toBe(0);
    expect(burn.events.some((e) => e.type === 'tank-empty')).toBe(true);
    expect(sys.factors().fuelKgDelta).toBe(1300);
    const over = sys.consumeFuel(5000);
    expect(over.fromTankKg).toBe(1300);
    expect(over.shortfallKg).toBe(3700);
    expect(sys.factors().fuelKgDelta).toBe(0);
    // Empty tanks still cost mass/drag until jettisoned.
    expect(sys.factors().massKgDelta).toBe(360);
    expect(sys.factors().cd0Delta).toBeGreaterThan(0);
  });

  it('jettison is one-way: mass/drag/fuel zero, second attempt rejected', () => {
    const sys = new PodSystem(['ew-pod', 'drop-tank']);
    sys.consumeFuel(400);
    const before = sys.factors();
    const result = sys.jettisonTanks();
    expect(result.ok).toBe(true);
    expect(result.message).toContain('損失剩餘燃油 1000 kg');
    const after = sys.factors();
    expect(after.fuelKgDelta).toBe(0);
    expect(after.massKgDelta).toBe(before.massKgDelta - 180);
    expect(after.cd0Delta).toBeCloseTo(before.cd0Delta - 0.006, 10);
    expect(after.jettisonedTankCount).toBe(1);
    expect(sys.jettisonTanks().ok).toBe(false);
    expect(sys.consumeFuel(100).fromTankKg).toBe(0);
    expect(sys.snapshot().pods.find((p) => p.kind === 'tank')?.jettisoned).toBe(true);
    // Physics overrides through the active resolver drop the tank too.
    const effects = resolveActiveAircraftEffects('accipiter-16', ['ew-pod', 'drop-tank'], sys);
    expect(effects.extraFuelKg).toBe(0);
    expect(effects.physicsOverrides.fuelKgDelta ?? 0).toBe(0);
  });
});

describe('damage linkage', () => {
  it('degraded sensors scale effects down; failed pods lose active modes', () => {
    const sys = new PodSystem(['ew-pod', 'recon-pod', 'targeting-pod']);
    sys.setEwMode('active', 'high');
    const healthy = sys.factors();
    const degradedEvents = sys.setDamage({ sensorsHealth: 0.55 });
    expect(degradedEvents.some((e) => e.type === 'degraded')).toBe(true);
    expect(sys.factors().ewStrength).toBeLessThan(healthy.ewStrength);
    expect(sys.factors().radarRangeFactor).toBeLessThan(healthy.radarRangeFactor);

    const failedEvents = sys.setDamage({ sensorsHealth: 0.2 });
    expect(failedEvents.filter((e) => e.type === 'failed')).toHaveLength(3);
    const failed = sys.factors();
    expect(failed.ewStrength).toBeCloseTo(0.1, 10); // residual only
    expect(failed.radarRangeFactor).toBeCloseTo(1.08, 10);
    expect(failed.exposureFactor).toBe(0);
    expect(sys.setEwMode('active', 'low').ok).toBe(false);
    expect(sys.setEwMode('active', 'low').message).toContain('失效');
    expect(sys.snapshot().pods[0].modeLabel).toContain('失效');
  });

  it('maps damage.ts subsystems: sensors drive pods, fuel drives the tank', () => {
    const sys = new PodSystem(ALL_PODS);
    const input = podDamageFromSubsystems(damageEffects(0.3).subsystems, 0.3);
    sys.setDamage(input);
    // At 30% hull the sensors subsystem is well below full health.
    expect(sys.units.find((u) => u.kind === 'ew')!.health).toBeLessThan(0.75);
    expect(sys.units.find((u) => u.kind === 'tank')!.health)
      .toBe(input.fuelHealth);
  });

  it('laser dies with the pod and reports pod-failed', () => {
    const sys = new PodSystem(['targeting-pod']);
    const env = { targetId: 'GND-01', rangeM: 5000, lineOfSight: true };
    sys.setGroundTarget(env);
    sys.setLaser(true, env);
    const events = sys.setDamage({ podHealth: { 'targeting-pod': 0.1 } });
    expect(events.some((e) => e.type === 'laser-break' && e.message.includes('失效'))).toBe(true);
    expect(sys.factors().laserDesignating).toBe(false);
  });
});

describe('snapshot / MFD event contract', () => {
  it('snapshot carries mode, heat, power, tank and targeting fields', () => {
    const sys = new PodSystem(ALL_PODS);
    sys.setEwMode('active', 'high');
    sys.consumeFuel(200);
    const snap = sys.snapshot('測試訊息');
    expect(snap.pods).toHaveLength(5);
    expect(snap.message).toBe('測試訊息');
    expect(snap.powerDrawKw).toBeGreaterThan(12);
    expect(snap.exposureFactor).toBeGreaterThan(0.7);
    const ew = snap.pods.find((p) => p.kind === 'ew')!;
    expect(ew.modeLabel).toContain('高功率');
    const tank = snap.pods.find((p) => p.kind === 'tank')!;
    expect(tank.tankFuelKg).toBe(1200);
    expect(tank.jettisoned).toBe(false);
    const targeting = snap.pods.find((p) => p.kind === 'targeting')!;
    expect(targeting.zoom).toBe(2);
    expect(targeting.groundLock).toBe('none');
    // Serializable for CustomEvent detail / structured clone.
    expect(JSON.parse(JSON.stringify(snap)).pods).toHaveLength(5);
  });

  it('aggregatePodFactors without a system is the passive baseline', () => {
    const factors = aggregatePodFactors(ALL_PODS);
    expect(factors.ewStrength).toBeCloseTo(0.55, 10);
    expect(factors.radarRangeFactor).toBeCloseTo(1.5, 10);
    expect(factors.fuelKgDelta).toBe(1400);
  });
});
