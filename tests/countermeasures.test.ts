import { describe, expect, it } from 'vitest';
import { CombatSimulation, PLAYER_TARGET_ID, launchEnvelope } from '../src/combat/simulation';
import { getMissileDefinition, resolveWeaponId } from '../src/combat/missileCatalog';

const aircraft = {
  position: [0, 1000, 0] as [number, number, number],
  velocity: [0, 0, -180] as [number, number, number],
  orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] as [number, number, number, number],
};

function simWithTarget(rng: () => number, distance = 3000) {
  const sim = new CombatSimulation(rng);
  sim.reset(aircraft.position, 0);
  const target = sim.getContact('ECHO-01')!;
  target.position = [0, 1000, -distance];
  target.previousPosition = [...target.position];
  return { sim, target };
}

describe('countermeasures', () => {
  it('enforces stock and cooldown when dispensing', () => {
    const sim = new CombatSimulation(() => 0);
    sim.reset(aircraft.position, 0);
    sim.configureCountermeasures(PLAYER_TARGET_ID, 2, 1);
    expect(sim.dispense(PLAYER_TARGET_ID, 'chaff', aircraft.position, aircraft.velocity)).toBe(true);
    expect(sim.dispense(PLAYER_TARGET_ID, 'chaff', aircraft.position, aircraft.velocity)).toBe(false);
    // Cooldown is 0.5 s (batch A: slightly slower spam than the old 0.35 s).
    for (let i = 0; i < 8; i++) sim.update(0.05); // 0.40 s: still cooling down
    expect(sim.dispense(PLAYER_TARGET_ID, 'chaff', aircraft.position, aircraft.velocity)).toBe(false);
    sim.update(0.05);
    sim.update(0.05); // 0.50 s total
    expect(sim.dispense(PLAYER_TARGET_ID, 'chaff', aircraft.position, aircraft.velocity)).toBe(true);
    expect(sim.countermeasures(PLAYER_TARGET_ID).chaff).toBe(0);
    expect(sim.decoys.length).toBeGreaterThan(0);
  });

  it('chaff seduces a radar missile in its terminal phase when the seeker fails its resistance roll', () => {
    // 2000 m is inside Bolide-88's active-seeker terminal range.
    const { sim, target } = simWithTarget(() => 0.99, 2000); // roll above resistance
    sim.configureCountermeasures(target.id, 0, 0); // isolate from AI auto-dispense stock
    expect(sim.fireMissile(aircraft, target.id, '#7de7ff', { id: 'bolide88' })).toBe(true);
    sim.configureCountermeasures(target.id, 5, 5);
    expect(sim.dispense(target.id, 'chaff', target.position, target.velocity)).toBe(true);
    sim.update(0.05);
    expect(sim.missiles[0].seducedDecoyId).not.toBeNull();
    expect(sim.seducedCount).toBe(1);
  });

  it('a resistant seeker rejects the decoy and keeps homing', () => {
    const { sim, target } = simWithTarget(() => 0.01); // roll below resistance
    sim.configureCountermeasures(target.id, 0, 0);
    sim.fireMissile(aircraft, target.id, '#ffc56b', { id: 'stellarine17' });
    sim.configureCountermeasures(target.id, 5, 5);
    sim.dispense(target.id, 'flare', target.position, target.velocity);
    sim.update(0.05);
    expect(sim.missiles[0].seducedDecoyId).toBeNull();
  });

  it('flare does not seduce a radar missile and chaff does not seduce an IR missile', () => {
    const radar = simWithTarget(() => 0.99, 2000);
    radar.sim.configureCountermeasures(radar.target.id, 0, 0);
    radar.sim.fireMissile(aircraft, radar.target.id, '#7de7ff', { id: 'bolide88' });
    radar.sim.configureCountermeasures(radar.target.id, 5, 5);
    radar.sim.dispense(radar.target.id, 'flare', radar.target.position, radar.target.velocity);
    radar.sim.update(0.05);
    expect(radar.sim.missiles[0].seducedDecoyId).toBeNull();

    const ir = simWithTarget(() => 0.99);
    ir.sim.configureCountermeasures(ir.target.id, 0, 0);
    ir.sim.fireMissile(aircraft, ir.target.id, '#ffc56b', { id: 'stellarine17' });
    ir.sim.configureCountermeasures(ir.target.id, 5, 5);
    ir.sim.dispense(ir.target.id, 'chaff', ir.target.position, ir.target.velocity);
    ir.sim.update(0.05);
    expect(ir.sim.missiles[0].seducedDecoyId).toBeNull();
  });

  it('AI contacts dispense the matching decoy against an incoming missile', () => {
    const { sim, target } = simWithTarget(() => 0.01, 2200);
    const before = sim.countermeasures(target.id).chaff;
    sim.fireMissile(aircraft, target.id, '#7de7ff', { id: 'bolide88' });
    for (let i = 0; i < 40; i++) sim.update(0.05);
    expect(sim.countermeasures(target.id).chaff).toBeLessThan(before);
    expect(sim.decoys.some((d) => d.ownerId === target.id)).toBe(true);
  });

  it('a seduced missile whose decoy burns out flies straight instead of re-guiding onto the target', () => {
    const { sim, target } = simWithTarget(() => 0.99, 2000);
    sim.configureCountermeasures(target.id, 0, 0);
    expect(sim.fireMissile(aircraft, target.id, '#7de7ff', { id: 'bolide88' })).toBe(true);
    sim.configureCountermeasures(target.id, 5, 5);
    expect(sim.dispense(target.id, 'chaff', target.position, target.velocity)).toBe(true);
    sim.update(0.05);
    expect(sim.missiles[0].seducedDecoyId).not.toBeNull();
    // Target breaks hard sideways while the decoy burns out far from the
    // missile: the seeker committed to the decoy, so once it is gone the
    // missile must keep its heading, not turn back onto the target.
    target.position = [2500, 1000, -2000];
    target.previousPosition = [...target.position];
    for (const decoy of sim.decoys) decoy.age = decoy.life; // burn out next step
    sim.update(0.05);
    expect(sim.decoys).toHaveLength(0);
    const missile = sim.missiles[0];
    expect(missile).toBeDefined();
    expect(missile.seekerLocked).toBe(false);
    const heading = [...missile.velocity];
    const headingLen = Math.hypot(...heading);
    for (let i = 0; i < 20; i++) sim.update(0.05); // 1 s unguided
    const after = sim.missiles[0];
    expect(after).toBeDefined();
    const dot = (heading[0] * after.velocity[0] + heading[1] * after.velocity[1]
      + heading[2] * after.velocity[2]) / (headingLen * Math.hypot(...after.velocity));
    // Gravity droop only: a re-guiding missile would have turned tens of
    // degrees toward the sideways target within a second.
    expect(Math.acos(Math.min(1, dot)) * 180 / Math.PI).toBeLessThan(5);
  });

  it('battle-damaged AI dispenses countermeasures on a slower cadence', () => {
    const dispenseTimes = (healthFraction: number): number[] => {
      const { sim, target } = simWithTarget(() => 0.01, 2200); // resistant seeker: no seduction
      target.maxHealth = 1000;
      target.health = 1000 * healthFraction;
      sim.fireMissile(aircraft, target.id, '#7de7ff', { id: 'bolide88' });
      const times: number[] = [];
      let stock = sim.countermeasures(target.id).chaff;
      for (let i = 1; i <= 160 && times.length < 2; i++) {
        sim.update(0.05);
        const now = sim.countermeasures(target.id).chaff;
        if (now < stock) times.push(i * 0.05);
        stock = now;
      }
      return times;
    };
    const healthy = dispenseTimes(1);
    const damaged = dispenseTimes(0.1);
    expect(healthy).toHaveLength(2);
    expect(damaged).toHaveLength(2);
    expect(damaged[0]).toBeCloseTo(healthy[0], 5); // first response is immediate either way
    // aiDamageFactors().dispenseFactor stretches the 1.1 s interval.
    expect(damaged[1] - damaged[0]).toBeGreaterThan(healthy[1] - healthy[0] + 0.2);
  });

  it('incoming training missiles can hit the player and are reported', () => {
    const sim = new CombatSimulation(() => 0.01);
    sim.reset(aircraft.position, 0);
    sim.setPlayerState([0, 1000, -1500], [0, 0, 0]);
    const shooter = {
      position: [0, 1000, 0] as [number, number, number],
      velocity: [0, 0, -180] as [number, number, number],
      orientation: aircraft.orientation,
    };
    expect(sim.fireMissileAtPlayer(shooter, '#ff7d75', { id: 'thornsting05' })).toBe(true);
    expect(sim.incomingMissiles()).toHaveLength(1);
    for (let i = 0; i < 120 && sim.playerHits === 0; i++) {
      sim.setPlayerState([0, 1000, -1500], [0, 0, 0]);
      sim.update(0.05);
    }
    expect(sim.playerHits).toBe(1);
    expect(sim.drainProjectileHits()).toContainEqual({ targetId: PLAYER_TARGET_ID, weapon: 'missile', damage: 1, equipmentId: 'thornsting05' });
  });
});

describe('missile flight model', () => {
  it('resolves legacy weapon ids through the alias table', () => {
    expect(resolveWeaponId('nova17')).toBe('stellarine17');
    expect(getMissileDefinition('meteor88').seeker).toBe('radar');
  });

  it('enforces the scaled launch envelope', () => {
    expect(launchEnvelope('bolide88', 500).reason).toBe('too-close');
    expect(launchEnvelope('bolide88', 3000).ok).toBe(true);
    expect(launchEnvelope('stellarine17', 9000).reason).toBe('too-far');
  });

  it('boosts, then coasts with drag after burnout', () => {
    const { sim, target } = simWithTarget(() => 0.01, 9000);
    sim.configureCountermeasures(target.id, 0, 0);
    sim.fireMissile(aircraft, target.id, '#ffc56b', { id: 'thornsting05' });
    const speed = () => Math.hypot(...sim.missiles[0].velocity);
    sim.update(0.05);
    const early = speed();
    for (let i = 0; i < 30; i++) sim.update(0.05);
    const peak = speed();
    for (let i = 0; i < 60; i++) sim.update(0.05);
    expect(peak).toBeGreaterThan(early);
    expect(speed()).toBeLessThan(peak);
  });

  it('glide weapon has no thrust and only loses energy', () => {
    const def = getMissileDefinition('anvilfall20');
    expect(def.boostAcceleration).toBe(0);
    expect(def.profile).toBe('glide');
    const { sim, target } = simWithTarget(() => 0.01, 4000);
    target.position = [0, 0, -4000];
    target.previousPosition = [...target.position];
    sim.fireMissile(
      { ...aircraft, position: [0, 2000, 0] },
      target.id, '#ffb36b', { id: 'anvilfall20' },
    );
    const speeds: number[] = [];
    for (let i = 0; i < 20 && sim.missiles.length; i++) {
      sim.update(0.05);
      if (sim.missiles[0]) speeds.push(Math.hypot(...sim.missiles[0].velocity));
    }
    expect(Math.max(...speeds)).toBeLessThanOrEqual(def.maxSpeed + 1);
  });

  it('seeker field of view gates guidance', () => {
    const { sim, target } = simWithTarget(() => 0.01, 3000);
    sim.configureCountermeasures(target.id, 0, 0);
    // Fire away from the target: seeker cannot see it, missile flies straight.
    const backwards = {
      position: aircraft.position,
      velocity: [0, 0, 180] as [number, number, number],
      orientation: [0, -Math.SQRT1_2, 0, Math.SQRT1_2] as [number, number, number, number],
    };
    sim.fireMissile(backwards, target.id, '#ffc56b', { id: 'thornsting05' });
    sim.update(0.05);
    expect(sim.missiles[0].seekerLocked).toBe(false);
    expect(sim.missiles[0].velocity[2]).toBeGreaterThan(0);
  });

  it('warhead damage scales with the spec table', () => {
    expect(getMissileDefinition('thornsting05').damage).toBeLessThan(getMissileDefinition('bolide88').damage);
    expect(getMissileDefinition('anvilfall20').damage).toBeGreaterThan(getMissileDefinition('emberwing54').damage);
  });
});
