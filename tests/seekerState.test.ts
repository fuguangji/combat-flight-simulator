import { describe, expect, it } from 'vitest';
import { getMissileDefinition } from '../src/combat/missileCatalog';
import {
  checkLaunchLock, effectiveDecoyResistance, heatSignature, initialSeekerState,
  irLockRangeM, stepSeeker, type SeekerEnvironment,
} from '../src/combat/guidance/seekerState';
import { CombatSimulation } from '../src/combat/simulation';
import type { Vec3 } from '../src/core/math';

const env = (partial: Partial<SeekerEnvironment> = {}): SeekerEnvironment => ({
  rangeM: 1500,
  offBoresightDeg: 5,
  targetPosition: [0, 1000, -1500],
  targetVelocity: [0, 0, 0],
  targetHeat: 0.8,
  radarEmitting: true,
  laserDesignated: true,
  illumination: true,
  datalinkAvailable: true,
  dt: 0.05,
  ...partial,
});

const aircraft = {
  position: [0, 1000, 0] as Vec3,
  velocity: [0, 0, -180] as Vec3,
  orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] as [number, number, number, number],
};

function simWithTarget(rng: () => number, distance = 2000, kind: 'air' | 'ground' = 'air') {
  const sim = new CombatSimulation(rng);
  sim.reset(aircraft.position, 0);
  const target = sim.getContact(kind === 'air' ? 'ECHO-01' : 'SITE-01')!;
  target.position = [0, kind === 'air' ? 1000 : 0, -distance];
  target.previousPosition = [...target.position];
  sim.configureCountermeasures(target.id, 0, 0);
  return { sim, target };
}

describe('heat signature and IR lock range', () => {
  it('afterburner roughly triples the plume over idle', () => {
    const idle = heatSignature({ throttle: 0.2, afterburner: false });
    const mil = heatSignature({ throttle: 1, afterburner: false });
    const burner = heatSignature({ throttle: 1, afterburner: true });
    expect(mil).toBeGreaterThan(idle);
    expect(burner).toBeGreaterThan(mil + 0.7);
  });

  it('IR lock range grows with target heat and DAS sensor factor', () => {
    const def = getMissileDefinition('thornsting05');
    expect(irLockRangeM(def, 1.5)).toBeGreaterThan(irLockRangeM(def, 0.3));
    expect(irLockRangeM(def, 0.8, 1.4)).toBeGreaterThan(irLockRangeM(def, 0.8));
    expect(irLockRangeM(getMissileDefinition('bolide88'), 1)).toBe(0);
  });
});

describe('launch-lock conditions per guidance mode', () => {
  const base = {
    lockEstablished: false, offBoresightDeg: 10, rangeM: 1200,
    targetHeat: 0.8, radarEmitting: true, datalinkAvailable: false,
  };

  it('Thornsting-5 requires lock before launch inside its heat basket', () => {
    const def = getMissileDefinition('thornsting05');
    expect(checkLaunchLock(def, base).reason).toBe('no-lock');
    expect(checkLaunchLock(def, { ...base, lockEstablished: true }).ok).toBe(true);
    expect(checkLaunchLock(def, { ...base, lockEstablished: true, rangeM: 4000 }).reason).toBe('ir-range');
    expect(checkLaunchLock(def, { ...base, lockEstablished: true, offBoresightDeg: 70 }).reason).toBe('off-boresight');
  });

  it('Stellarine-17 launches without lock at high off-boresight (LOAL)', () => {
    const def = getMissileDefinition('stellarine17');
    expect(checkLaunchLock(def, { ...base, offBoresightDeg: 85 }).ok).toBe(true);
    expect(checkLaunchLock(def, { ...base, offBoresightDeg: 95 }).reason).toBe('off-boresight');
  });

  it('Emberfall-9 needs designation and Stormlance-66 needs an emitting radar', () => {
    expect(checkLaunchLock(getMissileDefinition('emberfall09'), base).reason).toBe('no-designation');
    expect(checkLaunchLock(getMissileDefinition('stormlance66'), { ...base, radarEmitting: false }).reason).toBe('no-emission');
    expect(checkLaunchLock(getMissileDefinition('stormlance66'), base).ok).toBe(true);
  });

  it('Rimefang-12 may launch on a third-party datalink track (A shoots, B guides)', () => {
    const def = getMissileDefinition('rimefang12');
    expect(checkLaunchLock(def, base).reason).toBe('no-lock');
    expect(checkLaunchLock(def, { ...base, datalinkAvailable: true }).ok).toBe(true);
  });
});

describe('seeker state machines', () => {
  it('Stellarine-17 searches after launch, then acquires inside its basket', () => {
    const def = getMissileDefinition('stellarine17');
    let state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 1000, -1500] });
    expect(state.phase).toBe('searching');
    let step = stepSeeker(def, state, env({ rangeM: 4000 })); // beyond IR range
    expect(step.guiding).toBe(false);
    step = stepSeeker(def, step.state, env({ rangeM: 1500, offBoresightDeg: 60 }));
    expect(step.state.phase).toBe('terminal');
    expect(step.guiding).toBe(true);
    expect(step.susceptibleToDecoy).toBe(true);
    state = step.state;
    // Imaging seeker can reacquire after a break.
    step = stepSeeker(def, state, env({ offBoresightDeg: 120 }));
    expect(step.guiding).toBe(false);
    step = stepSeeker(def, step.state, env({ offBoresightDeg: 20 }));
    expect(step.guiding).toBe(true);
  });

  it('Thornsting-5 loses the missile for good after a sustained break', () => {
    const def = getMissileDefinition('thornsting05');
    let state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 1000, -1000] });
    for (let i = 0; i < 20; i++) {
      state = stepSeeker(def, state, env({ offBoresightDeg: 90 })).state;
    }
    expect(state.phase).toBe('ballistic');
    const step = stepSeeker(def, state, env({ offBoresightDeg: 0 }));
    expect(step.guiding).toBe(false);
  });

  it('Bolide-88 midcourse is datalink-guided and chaff-immune; terminal is active', () => {
    const def = getMissileDefinition('bolide88');
    const state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 1000, -6000] });
    const mid = stepSeeker(def, state, env({ rangeM: 6000 }));
    expect(mid.state.phase).toBe('midcourse');
    expect(mid.aimSource).toBe('datalink');
    expect(mid.susceptibleToDecoy).toBe(false);
    const noLink = stepSeeker(def, mid.state, env({ rangeM: 5500, datalinkAvailable: false }));
    expect(noLink.aimSource).toBe('memory');
    expect(noLink.guiding).toBe(true); // inertial prediction continues
    const terminal = stepSeeker(def, noLink.state, env({ rangeM: 2000, datalinkAvailable: false }));
    expect(terminal.state.phase).toBe('terminal');
    expect(terminal.susceptibleToDecoy).toBe(true);
    expect(terminal.guiding).toBe(true); // fire-and-forget
  });

  it('Emberwing-54 SARH cruise degrades without illumination, active terminal saves it', () => {
    const def = getMissileDefinition('emberwing54');
    const state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 1000, -8000] });
    const lit = stepSeeker(def, state, env({ rangeM: 8000, illumination: true }));
    expect(lit.aimSource).toBe('target');
    const dark = stepSeeker(def, lit.state, env({ rangeM: 7000, illumination: false }));
    expect(dark.aimSource).toBe('memory');
    expect(dark.state.lockQuality).toBeLessThan(lit.state.lockQuality);
    const terminal = stepSeeker(def, dark.state, env({ rangeM: 2000, illumination: false }));
    expect(terminal.state.phase).toBe('terminal');
    expect(terminal.guiding).toBe(true);
  });

  it('Emberfall-9 needs continuous designation; interruption loses the spot', () => {
    const def = getMissileDefinition('emberfall09');
    let state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 0, -1000] });
    let step = stepSeeker(def, state, env({ laserDesignated: true }));
    expect(step.guiding).toBe(true);
    expect(step.susceptibleToDecoy).toBe(false); // laser spot cannot be decoyed
    state = step.state;
    for (let i = 0; i < 12; i++) {
      step = stepSeeker(def, state, env({ laserDesignated: false }));
      state = step.state;
    }
    expect(state.phase).toBe('designation-lost');
    expect(step.guiding).toBe(false);
    step = stepSeeker(def, state, env({ laserDesignated: true }));
    expect(step.guiding).toBe(true); // redesignation reacquires
  });

  it('Stormlance-66 homes on emissions, then GPS memory after shutdown', () => {
    const def = getMissileDefinition('stormlance66');
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 0, -5000] });
    const homing = stepSeeker(def, state, env({
      rangeM: 5000, targetPosition: [100, 0, -5000], radarEmitting: true,
    }));
    expect(homing.aimSource).toBe('target');
    const memory = stepSeeker(def, homing.state, env({
      rangeM: 4500, targetPosition: [900, 0, -5000], radarEmitting: false,
    }));
    expect(memory.state.phase).toBe('memory');
    expect(memory.aimPosition).toEqual([100, 0, -5000]); // last emitter coordinates
    expect(memory.susceptibleToDecoy).toBe(false);
  });

  it('Anvilfall-20 strikes fixed coordinates and ignores target motion', () => {
    const def = getMissileDefinition('anvilfall20');
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 0, -3000] });
    const step = stepSeeker(def, state, env({
      rangeM: 3000, targetPosition: [800, 0, -3000], targetVelocity: [120, 0, 0],
    }));
    expect(step.state.phase).toBe('coordinate');
    expect(step.aimPosition).toEqual([0, 0, -3000]);
    expect(step.susceptibleToDecoy).toBe(false);
  });

  it('Astraea-1 glides to coordinates, then terminal seeker tracks', () => {
    const def = getMissileDefinition('astraea01');
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 0, -9000] });
    const glide = stepSeeker(def, state, env({ rangeM: 9000, targetPosition: [0, 0, -9000] }));
    expect(glide.state.phase).toBe('coordinate');
    const terminal = stepSeeker(def, glide.state, env({ rangeM: 2000, targetPosition: [50, 0, -2000] }));
    expect(terminal.state.phase).toBe('terminal');
    expect(terminal.aimPosition).toEqual([50, 0, -2000]);
  });

  it('Maelstrom-33 cruises on datalink coordinates, dual seeker terminally', () => {
    const def = getMissileDefinition('maelstrom33');
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 0, -8000] });
    const cruise = stepSeeker(def, state, env({ rangeM: 8000, targetPosition: [0, 0, -8000] }));
    expect(cruise.state.phase).toBe('midcourse');
    expect(cruise.susceptibleToDecoy).toBe(false);
    const terminal = stepSeeker(def, cruise.state, env({ rangeM: 1200, targetPosition: [0, 0, -1200] }));
    expect(terminal.state.phase).toBe('terminal');
    expect(terminal.susceptibleToDecoy).toBe(true);
  });

  it('Rimefang-12 ECCM makes it far harder to seduce than Bolide-88', () => {
    const input = { targetHeat: 0.8, breakLockBonus: 0 };
    expect(effectiveDecoyResistance(getMissileDefinition('rimefang12'), input))
      .toBeGreaterThan(effectiveDecoyResistance(getMissileDefinition('bolide88'), input) + 0.2);
    // EW break-lock bonus works the other way.
    expect(effectiveDecoyResistance(getMissileDefinition('bolide88'), { targetHeat: 0.8, breakLockBonus: 0.3 }))
      .toBeLessThan(effectiveDecoyResistance(getMissileDefinition('bolide88'), input));
    // A hot afterburning target is harder for a flare to outshine.
    expect(effectiveDecoyResistance(getMissileDefinition('stellarine17'), { targetHeat: 1.6, breakLockBonus: 0 }))
      .toBeGreaterThan(effectiveDecoyResistance(getMissileDefinition('stellarine17'), { targetHeat: 0.2, breakLockBonus: 0 }));
  });
});

describe('guidance modes wired into the combat simulation', () => {
  it('rejects a Thornsting-5 launch without lock but accepts Stellarine-17 LOAL', () => {
    const { sim, target } = simWithTarget(() => 0.5, 1200);
    expect(sim.fireMissile(aircraft, target.id, '#a8ffc9', {
      id: 'thornsting05', lockEstablished: false,
    })).toBe(false);
    expect(sim.fireMissile(aircraft, target.id, '#ffc56b', {
      id: 'stellarine17', lockEstablished: false,
    })).toBe(true);
    sim.update(0.05);
    expect(sim.missiles[0].guidancePhase).toBe('terminal'); // acquired after launch
  });

  it('chaff cannot seduce Bolide-88 in datalink midcourse, only terminally', () => {
    const { sim, target } = simWithTarget(() => 0.99, 5000);
    expect(sim.fireMissile(aircraft, target.id, '#7de7ff', {
      id: 'bolide88', lockEstablished: true, datalinkAvailable: true,
    })).toBe(true);
    sim.configureCountermeasures(target.id, 5, 5);
    sim.dispense(target.id, 'chaff', target.position, target.velocity);
    sim.update(0.05);
    expect(sim.missiles[0].guidancePhase).toBe('midcourse');
    expect(sim.missiles[0].seducedDecoyId).toBeNull();
  });

  it('Emberfall-9 goes ballistic when designation is interrupted', () => {
    const { sim, target } = simWithTarget(() => 0.5, 1600, 'ground');
    expect(sim.fireMissile(aircraft, target.id, '#ff985c', {
      id: 'emberfall09', lockEstablished: true, laserDesignated: true,
    })).toBe(true);
    sim.missiles[0].laserDesignated = false;
    for (let i = 0; i < 12; i++) sim.update(0.05);
    expect(sim.missiles[0].guidancePhase).toBe('designation-lost');
    expect(sim.missiles[0].seekerLocked).toBe(false);
  });

  it('Anvilfall-20 misses a target that moves away from the strike coordinate', () => {
    const { sim, target } = simWithTarget(() => 0.5, 3000, 'ground');
    expect(sim.fireMissile(
      { ...aircraft, position: [0, 1500, 0] }, target.id, '#ffb36b',
      { id: 'anvilfall20', lockEstablished: false, aimPoint: [...target.position] },
    )).toBe(true);
    target.position = [1500, 0, -3000];
    target.previousPosition = [...target.position];
    for (let i = 0; i < 200 && sim.missiles.length; i++) sim.update(0.05);
    expect(target.alive).toBe(true);
    expect(target.health).toBe(target.maxHealth);
  });

  it('AI shuts its radar down against Stormlance-66 instead of dispensing chaff', () => {
    const { sim, target } = simWithTarget(() => 0.5, 4000);
    sim.configureCountermeasures(target.id, 30, 30);
    expect(sim.fireMissile(aircraft, target.id, '#b6a1ff', {
      id: 'stormlance66', lockEstablished: false,
    })).toBe(true);
    for (let i = 0; i < 70 && target.radarEmitting; i++) sim.update(0.05);
    expect(target.radarEmitting).toBe(false);
    expect(sim.missiles[0]?.guidancePhase).toBe('memory');
  });
});

describe('batch-B launch conditions and seeker state machines', () => {
  const base = {
    lockEstablished: false, offBoresightDeg: 10, rangeM: 1200,
    targetHeat: 0.8, radarEmitting: true, datalinkAvailable: false,
  };

  it('Sableclaw-7 launches lock-free at 105 deg off-boresight and turns to the cue', () => {
    const def = getMissileDefinition('sableclaw07');
    expect(checkLaunchLock(def, { ...base, offBoresightDeg: 105 }).ok).toBe(true);
    expect(checkLaunchLock(def, { ...base, offBoresightDeg: 115 }).reason).toBe('off-boresight');
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 1000, -1500] });
    expect(state.phase).toBe('searching');
    // Searching still guides (toward the helmet cue), unlike Stellarine-17.
    const searching = stepSeeker(def, state, env({ rangeM: 4000 }));
    expect(searching.guiding).toBe(true);
    expect(searching.aimSource).toBe('memory');
    expect(searching.susceptibleToDecoy).toBe(false);
    const acquired = stepSeeker(def, searching.state, env({ rangeM: 1200, offBoresightDeg: 80 }));
    expect(acquired.state.phase).toBe('terminal');
    expect(acquired.susceptibleToDecoy).toBe(true);
  });

  it('Skyreaver-91 needs a lock or datalink, and its narrow basket can miss terminally', () => {
    const def = getMissileDefinition('skyreaver91');
    expect(checkLaunchLock(def, base).reason).toBe('no-lock');
    expect(checkLaunchLock(def, { ...base, datalinkAvailable: true }).ok).toBe(true);
    expect(checkLaunchLock(def, { ...base, lockEstablished: true }).ok).toBe(true);
    const state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 1000, -9000] });
    const mid = stepSeeker(def, state, env({ rangeM: 9000 }));
    expect(mid.state.phase).toBe('midcourse');
    expect(mid.susceptibleToDecoy).toBe(false);
    const noLink = stepSeeker(def, mid.state, env({ rangeM: 8000, datalinkAvailable: false }));
    expect(noLink.aimSource).toBe('memory');
    expect(noLink.state.lockQuality).toBeLessThan(mid.state.lockQuality);
    // Terminal but outside the 42 deg basket: memory guidance, no decoy risk.
    const blind = stepSeeker(def, noLink.state, env({ rangeM: 2500, offBoresightDeg: 60 }));
    expect(blind.state.phase).toBe('terminal');
    expect(blind.aimSource).toBe('memory');
    expect(blind.susceptibleToDecoy).toBe(false);
    const active = stepSeeker(def, blind.state, env({ rangeM: 2000, offBoresightDeg: 10 }));
    expect(active.aimSource).toBe('target');
    expect(active.susceptibleToDecoy).toBe(true);
  });

  it('Glasswing-14 needs a snapshot, cruises on coordinates, matches the scene terminally', () => {
    const def = getMissileDefinition('glasswing14');
    expect(checkLaunchLock(def, base).reason).toBe('no-lock');
    expect(checkLaunchLock(def, { ...base, lockEstablished: true }).ok).toBe(true);
    const state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 0, -1500] });
    expect(state.phase).toBe('coordinate');
    const cruise = stepSeeker(def, state, env({ rangeM: 1500, targetPosition: [400, 0, -1500] }));
    expect(cruise.aimSource).toBe('coordinate');
    expect(cruise.aimPosition).toEqual([0, 0, -1500]); // snapshot scene, not the moved target
    expect(cruise.susceptibleToDecoy).toBe(false);
    const terminal = stepSeeker(def, cruise.state, env({ rangeM: 700, targetPosition: [400, 0, -700] }));
    expect(terminal.state.phase).toBe('terminal');
    expect(terminal.aimPosition).toEqual([400, 0, -700]);
    expect(terminal.susceptibleToDecoy).toBe(true); // flares can spoil the scene match
    const masked = stepSeeker(def, terminal.state, env({ rangeM: 600, offBoresightDeg: 90 }));
    expect(masked.state.phase).toBe('memory');
    expect(masked.guiding).toBe(true);
  });

  it('Seawraith-28 cruises quietly on datalink coordinates, dual seeker terminally', () => {
    const def = getMissileDefinition('seawraith28');
    expect(checkLaunchLock(def, base).ok).toBe(true); // coordinate launch
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 0, -12000] });
    const cruise = stepSeeker(def, state, env({ rangeM: 12000, targetPosition: [0, 0, -12000] }));
    expect(cruise.state.phase).toBe('midcourse');
    expect(cruise.aimSource).toBe('datalink');
    expect(cruise.susceptibleToDecoy).toBe(false);
    const terminal = stepSeeker(def, cruise.state, env({ rangeM: 1500, targetPosition: [0, 0, -1500] }));
    expect(terminal.state.phase).toBe('terminal');
    expect(terminal.susceptibleToDecoy).toBe(true); // chaff+flare pair needed (dual)
  });

  it('Driftwing-40 glides to coordinates and only tracks with a laser spot', () => {
    const def = getMissileDefinition('driftwing40');
    expect(checkLaunchLock(def, base).ok).toBe(true); // no designation needed to launch
    const state = initialSeekerState(def, { lockEstablished: false, aimPoint: [0, 0, -4000] });
    expect(state.phase).toBe('coordinate');
    const glide = stepSeeker(def, state, env({
      rangeM: 4000, targetPosition: [900, 0, -4000], laserDesignated: true,
    }));
    expect(glide.aimSource).toBe('coordinate'); // spot ignored outside terminal range
    expect(glide.aimPosition).toEqual([0, 0, -4000]);
    expect(glide.susceptibleToDecoy).toBe(false);
    const spotted = stepSeeker(def, glide.state, env({
      rangeM: 900, targetPosition: [900, 0, -900], laserDesignated: true,
    }));
    expect(spotted.state.phase).toBe('terminal');
    expect(spotted.aimPosition).toEqual([900, 0, -900]);
    // Losing the spot falls back to coordinates instead of going ballistic.
    const lost = stepSeeker(def, spotted.state, env({
      rangeM: 800, targetPosition: [1400, 0, -800], laserDesignated: false,
    }));
    expect(lost.state.phase).toBe('coordinate');
    expect(lost.guiding).toBe(true);
    expect(lost.aimPosition).toEqual([900, 0, -900]); // last known coordinate
  });

  it('Skylark-00 trainer needs LOBL, reacquires after a break, and is easy to decoy', () => {
    const def = getMissileDefinition('skylark00');
    expect(checkLaunchLock(def, base).reason).toBe('no-lock');
    expect(checkLaunchLock(def, { ...base, lockEstablished: true, rangeM: 900 }).ok).toBe(true);
    expect(checkLaunchLock(def, { ...base, lockEstablished: true, rangeM: 4000 }).reason).toBe('ir-range');
    let state = initialSeekerState(def, { lockEstablished: true, aimPoint: [0, 1000, -1000] });
    for (let i = 0; i < 20; i++) {
      state = stepSeeker(def, state, env({ offBoresightDeg: 90 })).state;
    }
    expect(state.phase).toBe('searching'); // not ballistic: the lesson continues
    const reacquired = stepSeeker(def, state, env({ offBoresightDeg: 0 }));
    expect(reacquired.state.phase).toBe('terminal');
    expect(reacquired.guiding).toBe(true);
    const input = { targetHeat: 0.8, breakLockBonus: 0 };
    expect(effectiveDecoyResistance(def, input))
      .toBeLessThan(effectiveDecoyResistance(getMissileDefinition('thornsting05'), input));
  });
});

describe('batch-B missiles wired into the combat simulation', () => {
  it('all six launch and fly under their own state machines', () => {
    const cases: Array<{
      id: string; kind: 'air' | 'ground'; distance: number;
      spec: Record<string, unknown>; phases: string[];
    }> = [
      { id: 'sableclaw07', kind: 'air', distance: 1200, spec: { lockEstablished: false }, phases: ['searching', 'terminal'] },
      { id: 'skyreaver91', kind: 'air', distance: 9000, spec: { lockEstablished: true, datalinkAvailable: true }, phases: ['midcourse'] },
      { id: 'glasswing14', kind: 'ground', distance: 1500, spec: { lockEstablished: true }, phases: ['coordinate', 'terminal', 'memory'] },
      { id: 'seawraith28', kind: 'ground', distance: 8000, spec: { lockEstablished: false, datalinkAvailable: true }, phases: ['midcourse'] },
      { id: 'driftwing40', kind: 'ground', distance: 4000, spec: { lockEstablished: false, laserDesignated: false }, phases: ['coordinate'] },
      { id: 'skylark00', kind: 'air', distance: 900, spec: { lockEstablished: true }, phases: ['terminal', 'searching'] },
    ];
    for (const c of cases) {
      const { sim, target } = simWithTarget(() => 0.5, c.distance, c.kind);
      expect(sim.fireMissile(aircraft, target.id, '#ffffff', {
        id: c.id, aimPoint: [...target.position], ...c.spec,
      }), c.id).toBe(true);
      for (let i = 0; i < 20; i++) sim.update(0.05);
      expect(sim.missiles.length, c.id).toBe(1);
      expect(c.phases, c.id).toContain(sim.missiles[0].guidancePhase);
    }
  });

  it('Skylark-00 hits deal no damage', () => {
    const { sim, target } = simWithTarget(() => 0.5, 700);
    const before = target.health;
    expect(sim.fireMissile(aircraft, target.id, '#4da3ff', {
      id: 'skylark00', lockEstablished: true,
    })).toBe(true);
    for (let i = 0; i < 200 && sim.missiles.length; i++) sim.update(0.05);
    expect(target.health).toBe(before);
    expect(target.alive).toBe(true);
  });
});
