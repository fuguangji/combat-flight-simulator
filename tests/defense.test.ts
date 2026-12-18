import { describe, expect, it } from 'vitest';
import {
  MAX_SEDUCTION_PROBABILITY, decoySeductionProbability, decoyTimingWindow,
  type DecoySeductionContext,
} from '../src/combat/defense';
import { getMissileDefinition } from '../src/combat/missileCatalog';
import { CombatSimulation, PLAYER_TARGET_ID } from '../src/combat/simulation';
import type { Vec3 } from '../src/core/math';

/**
 * Batch A balance matrix. Reference contexts (heat 0.7, no EW, first
 * dispense, correct decoy kind, complete pair for dual seekers):
 * - straight: tail-chase aspect, 0 lateral g, 220 m/s, 4.0 s to impact
 * - skilled:  beam aspect, 6 lateral g, 280 m/s, 2.0 s to impact
 * - early/late: skilled geometry but 9.0 s / 0.45 s to impact
 */
const context = (partial: Partial<DecoySeductionContext> = {}): DecoySeductionContext => ({
  rangeM: 2400,
  closureMps: 600,
  targetSpeedMps: 220,
  lateralAccelG: 0,
  aspectDeg: 180,
  decoyAgeSec: 0,
  recentDispenses: 0,
  targetHeat: 0.7,
  breakLockBonus: 0,
  dualDecoyComplete: true,
  ...partial,
});

const STRAIGHT = context();
const SKILLED = context({ rangeM: 1200, targetSpeedMps: 280, lateralAccelG: 6, aspectDeg: 90 });
const EARLY = context({ ...SKILLED, rangeM: 5400 }); // 9.0 s to impact
const LATE = context({ ...SKILLED, rangeM: 270 }); // 0.45 s to impact

const probability = (id: string, ctx: DecoySeductionContext): number =>
  decoySeductionProbability(getMissileDefinition(id), ctx).probability;

describe('decoy seduction balance matrix (single decoy, correct kind)', () => {
  it('straight flight, ordinary timing: button-press defense mostly fails vs modern seekers', () => {
    // Modern imaging IR (0.85) and dual-mode ECCM (0.8).
    expect(probability('stellarine17', STRAIGHT)).toBeGreaterThanOrEqual(0.1);
    expect(probability('stellarine17', STRAIGHT)).toBeLessThanOrEqual(0.3);
    expect(probability('rimefang12', STRAIGHT)).toBeGreaterThanOrEqual(0.1);
    expect(probability('rimefang12', STRAIGHT)).toBeLessThanOrEqual(0.3);
    // Mid-tier active radar (0.55) and dual sea-skim (0.5).
    expect(probability('bolide88', STRAIGHT)).toBeGreaterThanOrEqual(0.25);
    expect(probability('bolide88', STRAIGHT)).toBeLessThanOrEqual(0.45);
    expect(probability('maelstrom33', STRAIGHT)).toBeGreaterThanOrEqual(0.25);
    expect(probability('maelstrom33', STRAIGHT)).toBeLessThanOrEqual(0.45);
    // Old light IR (0.35) is still fairly easy to decoy.
    expect(probability('thornsting05', STRAIGHT)).toBeGreaterThanOrEqual(0.45);
    expect(probability('thornsting05', STRAIGHT)).toBeLessThanOrEqual(0.65);
  });

  it('beam + hard turn + best timing roughly triples modern-seeker odds', () => {
    expect(probability('stellarine17', SKILLED)).toBeGreaterThanOrEqual(0.45);
    expect(probability('stellarine17', SKILLED)).toBeLessThanOrEqual(0.65);
    expect(probability('rimefang12', SKILLED)).toBeGreaterThanOrEqual(0.45);
    expect(probability('rimefang12', SKILLED)).toBeLessThanOrEqual(0.65);
    expect(probability('bolide88', SKILLED)).toBeGreaterThanOrEqual(0.6);
    expect(probability('bolide88', SKILLED)).toBeLessThanOrEqual(0.8);
    expect(probability('maelstrom33', SKILLED)).toBeGreaterThanOrEqual(0.6);
    expect(probability('maelstrom33', SKILLED)).toBeLessThanOrEqual(0.8);
    expect(probability('thornsting05', SKILLED)).toBeGreaterThanOrEqual(0.75);
    expect(probability('thornsting05', SKILLED)).toBeLessThanOrEqual(MAX_SEDUCTION_PROBABILITY);
  });

  it('far too early or too late costs at least about half the best-timing probability', () => {
    for (const id of ['stellarine17', 'rimefang12', 'bolide88', 'thornsting05']) {
      const best = probability(id, SKILLED);
      expect(probability(id, EARLY)).toBeLessThanOrEqual(best * 0.55);
      expect(probability(id, LATE)).toBeLessThanOrEqual(best * 0.55);
    }
    // And straight flight with bad timing is nearly hopeless vs modern seekers.
    expect(probability('stellarine17', context({ rangeM: 5400 }))).toBeLessThan(0.06);
    expect(probability('stellarine17', context({ rangeM: 270 }))).toBeLessThan(0.06);
  });

  it('never approaches certainty, even stacked in the defender favour', () => {
    const stacked = context({
      ...SKILLED, targetHeat: 0.1, breakLockBonus: 0.4,
    });
    for (const id of ['thornsting05', 'bolide88', 'rimefang12', 'stellarine17']) {
      expect(probability(id, stacked)).toBeLessThanOrEqual(MAX_SEDUCTION_PROBABILITY);
    }
    // A missile that is not closing cannot be decoyed in any useful sense.
    expect(probability('thornsting05', context({ closureMps: -100 }))).toBeLessThan(0.15);
  });
});

describe('decoy seduction factors', () => {
  const bolide = getMissileDefinition('bolide88');

  it('geometry: beam and lateral g each help, together they help most', () => {
    const straight = decoySeductionProbability(bolide, STRAIGHT);
    const beamOnly = decoySeductionProbability(bolide, context({ ...SKILLED, lateralAccelG: 0 }));
    const turnOnly = decoySeductionProbability(bolide, context({ ...SKILLED, aspectDeg: 180 }));
    const beamAndTurn = decoySeductionProbability(bolide, SKILLED);
    expect(beamOnly.geometryFactor).toBeGreaterThan(straight.geometryFactor);
    expect(turnOnly.geometryFactor).toBeGreaterThan(straight.geometryFactor);
    expect(beamAndTurn.geometryFactor).toBeGreaterThan(beamOnly.geometryFactor);
    expect(beamAndTurn.geometryFactor).toBeGreaterThan(turnOnly.geometryFactor);
    // Head-on and tail-chase aspects are equally poor.
    expect(decoySeductionProbability(bolide, context({ aspectDeg: 0 })).geometryFactor)
      .toBeCloseTo(straight.geometryFactor, 6);
  });

  it('energy: slow is bad, fast subsonic is best, overspeed is not rewarded', () => {
    const slow = decoySeductionProbability(bolide, context({ targetSpeedMps: 90 }));
    const cruise = decoySeductionProbability(bolide, context({ targetSpeedMps: 220 }));
    const fast = decoySeductionProbability(bolide, context({ targetSpeedMps: 300 }));
    const overspeed = decoySeductionProbability(bolide, context({ targetSpeedMps: 520 }));
    expect(slow.energyFactor).toBeLessThan(cruise.energyFactor);
    expect(fast.energyFactor).toBeGreaterThan(cruise.energyFactor);
    expect(overspeed.energyFactor).toBeLessThan(fast.energyFactor);
  });

  it('timing: window peaks mid-flight and stale decoys decay', () => {
    const at = (ttiSec: number, decoyAgeSec = 0) => decoySeductionProbability(
      bolide, context({ rangeM: ttiSec * 600, decoyAgeSec }),
    );
    expect(at(2).timingFactor).toBeGreaterThan(at(4).timingFactor);
    expect(at(4).timingFactor).toBeGreaterThan(at(7).timingFactor);
    expect(at(0.5).timingFactor).toBeLessThan(at(2).timingFactor * 0.25);
    expect(at(2, 2).timingFactor).toBeLessThan(at(2, 0).timingFactor * 0.7);
    expect(decoyTimingWindow(0.5)).toBe('too-late');
    expect(decoyTimingWindow(2)).toBe('optimal');
    expect(decoyTimingWindow(4.5)).toBe('ordinary');
    expect(decoyTimingWindow(8)).toBe('too-early');
    expect(decoyTimingWindow(null)).toBe('opening');
  });

  it('saturation: each recent dispense cuts the next decoy odds', () => {
    const first = decoySeductionProbability(bolide, STRAIGHT);
    const second = decoySeductionProbability(bolide, context({ recentDispenses: 1 }));
    const fourth = decoySeductionProbability(bolide, context({ recentDispenses: 3 }));
    expect(second.saturationFactor).toBeCloseTo(0.66, 6);
    expect(second.probability).toBeLessThan(first.probability);
    expect(fourth.probability).toBeLessThan(second.probability * 0.75);
  });

  it('heat hurts flare defense, EW helps vs radar, neither crosses over', () => {
    const stellarine = getMissileDefinition('stellarine17');
    const cold = decoySeductionProbability(stellarine, context({ targetHeat: 0.25 }));
    const burner = decoySeductionProbability(stellarine, context({ targetHeat: 1.6 }));
    expect(burner.probability).toBeLessThan(cold.probability * 0.7);
    // EW does nothing against a pure IR seeker; heat does nothing vs radar.
    expect(decoySeductionProbability(stellarine, context({ breakLockBonus: 0.3 })).ewFactor).toBe(1);
    expect(decoySeductionProbability(bolide, context({ targetHeat: 1.6 })).heatFactor).toBe(1);
    expect(decoySeductionProbability(bolide, context({ breakLockBonus: 0.2 })).probability)
      .toBeGreaterThan(decoySeductionProbability(bolide, STRAIGHT).probability * 1.3);
  });

  it('dual seekers discount a single decoy kind', () => {
    const rimefang = getMissileDefinition('rimefang12');
    const pair = decoySeductionProbability(rimefang, SKILLED);
    const single = decoySeductionProbability(rimefang, context({ ...SKILLED, dualDecoyComplete: false }));
    expect(single.dualFactor).toBeLessThan(0.5);
    expect(single.probability).toBeLessThan(pair.probability * 0.65);
    // The flag is meaningless for single-mode seekers.
    expect(decoySeductionProbability(bolide, context({ dualDecoyComplete: false })).dualFactor).toBe(1);
  });
});

const shooter = {
  position: [0, 1000, 0] as Vec3,
  velocity: [0, 0, -180] as Vec3,
  orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] as [number, number, number, number],
};

describe('defense model wired into the combat simulation', () => {
  it('dual seeker: chaff+flare pair seduces where a lone chaff is discounted', () => {
    // Roll 0.80 sits between the pair probability (~0.27) and the discounted
    // single-kind probability (~0.14) in this beam-aspect geometry.
    const run = (pair: boolean) => {
      const sim = new CombatSimulation(() => 0.8);
      sim.reset(shooter.position, 0);
      const target = sim.getContact('ECHO-01')!;
      target.position = [0, 1000, -2000]; // inside Rimefang-12 terminal range
      target.previousPosition = [...target.position];
      target.velocity = [240, 0, 0]; // beam aspect to the incoming missile
      sim.configureCountermeasures(target.id, 0, 0);
      expect(sim.fireMissile(shooter, target.id, '#b6a1ff', { id: 'rimefang12' })).toBe(true);
      sim.configureCountermeasures(target.id, 1, pair ? 1 : 0);
      expect(sim.dispense(target.id, 'chaff', target.position, target.velocity)).toBe(true);
      if (pair) expect(sim.dispense(target.id, 'flare', target.position, target.velocity)).toBe(true);
      sim.update(0.05);
      return sim;
    };

    const paired = run(true);
    expect(paired.missiles[0].seducedDecoyId).not.toBeNull();
    expect(paired.seducedCount).toBe(1);

    const lone = run(false);
    // The lone decoy is first held waiting for its pair half...
    expect(lone.missiles[0].checkedDecoyIds.size).toBe(0);
    expect(lone.missiles[0].seducedDecoyId).toBeNull();
    // ...then rolled at the single-kind discount and rejected.
    for (let i = 0; i < 24; i++) lone.update(0.05);
    expect(lone.missiles[0].checkedDecoyIds.size).toBe(1);
    expect(lone.missiles[0].seducedDecoyId).toBeNull();
  });

  it('contact lateral g from velocity history improves seduction', () => {
    // Roll 0.42: beam-aspect straight flight (~0.50) fails, the same
    // geometry with a sustained ~6 g turn (~0.65) succeeds.
    const run = (turning: boolean) => {
      const sim = new CombatSimulation(() => 0.42);
      sim.reset(shooter.position, 0);
      const target = sim.getContact('ECHO-01')!;
      target.position = [0, 1000, -2000];
      target.previousPosition = [...target.position];
      sim.configureCountermeasures(target.id, 0, 0);
      for (let i = 0; i < 20; i++) {
        const phi = turning ? -0.25 + i * 0.0125 : 0;
        sim.updateAirContact(target.id, target.position, [260 * Math.cos(phi), 0, 260 * Math.sin(phi)]);
        sim.update(0.05);
      }
      expect(sim.fireMissile(shooter, target.id, '#7de7ff', { id: 'bolide88' })).toBe(true);
      sim.configureCountermeasures(target.id, 5, 5);
      expect(sim.dispense(target.id, 'chaff', target.position, target.velocity)).toBe(true);
      sim.update(0.05);
      return sim.missiles[0].seducedDecoyId !== null;
    };
    expect(run(false)).toBe(false);
    expect(run(true)).toBe(true);
  });

  it('incomingThreats reports seeker, timing, bearing and recommended decoy', () => {
    const sim = new CombatSimulation(() => 0.5);
    sim.reset(shooter.position, 0);
    sim.setPlayerState([0, 1000, -1500], [220, 0, 0]); // beam to the shooter
    sim.configureCountermeasures(PLAYER_TARGET_ID, 5, 5);
    expect(sim.fireMissileAtPlayer(shooter, '#ffc56b', { id: 'thornsting05' })).toBe(true);
    expect(sim.fireMissileAtPlayer(shooter, '#7de7ff', { id: 'bolide88' })).toBe(true);

    const threats = sim.incomingThreats(0); // player nose pointing -Z (north)
    expect(threats).toHaveLength(2);
    const ir = threats.find((t) => t.equipmentId === 'thornsting05')!;
    expect(ir.seeker).toBe('infrared');
    expect(ir.recommendedDecoy).toBe('flare');
    expect(ir.recommendedAction).toBe('flare');
    expect(ir.rangeM).toBeCloseTo(1492, 0);
    expect(ir.closureMps).toBeGreaterThan(300);
    expect(ir.timeToImpactSec).toBeCloseTo(ir.rangeM / ir.closureMps, 6);
    expect(ir.timingWindow).toBe('optimal');
    // Missile is south of the player, dead astern for a northbound nose.
    expect(ir.worldBearingDeg).toBeCloseTo(180, 0);
    expect(Math.abs(ir.relativeBearingDeg!)).toBeCloseTo(180, 0);
    expect(ir.bearingDeg).toBe(ir.relativeBearingDeg);
    expect(ir.estimatedSeductionProbability).toBeGreaterThan(0.3);

    const radar = threats.find((t) => t.equipmentId === 'bolide88')!;
    expect(radar.recommendedDecoy).toBe('chaff');
    // Sorted most urgent first.
    expect(threats[0].timeToImpactSec!).toBeLessThanOrEqual(threats[1].timeToImpactSec!);
    // Without a heading, bearingDeg falls back to the world azimuth.
    const noHeading = sim.incomingThreats().find((t) => t.equipmentId === 'thornsting05')!;
    expect(noHeading.relativeBearingDeg).toBeNull();
    expect(noHeading.bearingDeg).toBe(noHeading.worldBearingDeg);

    // Dispensing now saturates the next decoy: the estimate drops.
    const before = ir.estimatedSeductionProbability!;
    expect(sim.dispense(PLAYER_TARGET_ID, 'flare', [0, 1000, -1500], [220, 0, 0])).toBe(true);
    const after = sim.incomingThreats(0).find((t) => t.equipmentId === 'thornsting05')!;
    expect(after.estimatedSeductionProbability!).toBeLessThan(before);
  });

  it('player lateral g from setPlayerState history raises the threat estimate', () => {
    const run = (turning: boolean) => {
      const sim = new CombatSimulation(() => 0.5);
      sim.reset(shooter.position, 0);
      for (let i = 0; i < 20; i++) {
        const phi = turning ? -0.25 + i * 0.0125 : 0;
        sim.setPlayerState([0, 1000, -1500], [260 * Math.cos(phi), 0, 260 * Math.sin(phi)]);
        sim.update(0.05);
      }
      expect(sim.fireMissileAtPlayer(shooter, '#ffc56b', { id: 'thornsting05' })).toBe(true);
      return sim.incomingThreats(0)[0].estimatedSeductionProbability!;
    };
    expect(run(true)).toBeGreaterThan(run(false) + 0.08);
  });
});
