import { describe, expect, it } from 'vitest';
import { MISSILE_CATALOG } from '../src/combat/missileCatalog';
import { guideMissile } from '../src/combat/missileGuidance';
import { MISSILE_GUIDANCE_REGISTRY } from '../src/combat/guidance';
import weaponCatalog from '../src/combat/weapons.json';

const movingTarget = {
  position: [1000, 0, 0] as [number, number, number],
  velocity: [0, 0, 200] as [number, number, number],
};
const missile = {
  position: [0, 0, 0] as [number, number, number],
  velocity: [200, 0, 0] as [number, number, number],
  targetPosition: movingTarget.position,
  targetVelocity: movingTarget.velocity,
  deltaTime: 1 / 30,
};

describe('missile guidance programs', () => {
  it('keeps pure pursuit aimed at the target current position', () => {
    expect(guideMissile(missile, { program: 'pure-pursuit' })[2]).toBe(0);
  });

  it('leads a moving target when lead-pursuit is selected', () => {
    expect(guideMissile(missile, { program: 'lead-pursuit' })[2]).toBeGreaterThan(0);
  });

  it('uses configured proportional navigation to account for target motion', () => {
    const direction = guideMissile(missile, { program: 'proportional-navigation', navigationConstant: 3.5 });
    expect(direction[2]).toBeGreaterThan(0);
  });
});

describe('missile database', () => {
  it('defines independent guidance and 3D model data for every equipment missile', () => {
    const entries = Object.values(MISSILE_CATALOG);
    expect(entries).toHaveLength(16);
    expect(Object.keys(MISSILE_CATALOG)).toEqual(weaponCatalog.map(({ id }) => id));
    expect(new Set(entries.map(({ guidance }) => guidance.program)).size).toBeGreaterThan(1);
    for (const missile of entries) {
      expect(missile.launchSpeed).toBeGreaterThan(0);
      expect(missile.flightTime).toBeGreaterThan(0);
      expect(missile.model.length).toBeGreaterThan(0);
      expect(missile.model.radius).toBeGreaterThan(0);
      expect(missile.model.fins).toBeGreaterThan(0);
    }
  });
});

describe('per-missile guidance modules', () => {
  it('registers an independent guidance program for every catalog missile, returning unit vectors', () => {
    const ids = Object.keys(MISSILE_CATALOG);
    expect(Object.keys(MISSILE_GUIDANCE_REGISTRY).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      const program = MISSILE_GUIDANCE_REGISTRY[id];
      expect(typeof program).toBe('function');
      const direction = program(missile);
      expect(Math.hypot(...direction)).toBeCloseTo(1, 6);
    }
  });

  it('each missile flies a genuinely different law, not one PN with new gains', () => {
    const directions = Object.keys(MISSILE_CATALOG).map((id) =>
      MISSILE_GUIDANCE_REGISTRY[id]({ ...missile, guidancePhase: 'midcourse', ageSeconds: 1 })
        .map((v) => v.toFixed(4)).join(','));
    // Loft, sea-skim, top-attack, glide, pure pursuit etc. must diverge.
    expect(new Set(directions).size).toBeGreaterThanOrEqual(12);
  });

  it('midcourse and terminal laws differ for datalink / active-radar missiles', () => {
    for (const id of ['bolide88', 'rimefang12', 'emberwing54']) {
      const program = MISSILE_GUIDANCE_REGISTRY[id];
      const far = { ...missile, targetPosition: [6000, 0, 1200] as [number, number, number] };
      const midcourse = program({ ...far, guidancePhase: 'midcourse' });
      const terminal = program({ ...far, guidancePhase: 'terminal' });
      expect(midcourse, id).not.toEqual(terminal);
      // Midcourse lofts above the terminal line.
      expect(midcourse[1], id).toBeGreaterThan(terminal[1]);
    }
  });

  it('sea-skim guidance holds the scaled 3-5 m altitude and weaves terminally', () => {
    const program = MISSILE_GUIDANCE_REGISTRY.maelstrom33;
    const cruise = program({
      position: [0, 300, 0], velocity: [300, 0, 0],
      targetPosition: [4000, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
    });
    expect(cruise[1]).toBeLessThan(0); // descending toward skim altitude
    const weaveA = program({
      position: [0, 4, 0], velocity: [300, 0, 0],
      targetPosition: [500, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30, ageSeconds: 0.26,
    });
    const weaveB = program({
      position: [0, 4, 0], velocity: [300, 0, 0],
      targetPosition: [500, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30, ageSeconds: 0.78,
    });
    expect(Math.sign(weaveA[2])).not.toBe(Math.sign(weaveB[2]));
  });
});

describe('batch-B guidance laws', () => {
  it('Sableclaw-7 turns toward the helmet cue while searching, then snaps with PN', () => {
    const program = MISSILE_GUIDANCE_REGISTRY.sableclaw07;
    const cue = {
      position: [0, 1000, 0] as [number, number, number],
      velocity: [250, 0, 0] as [number, number, number],
      targetPosition: [300, 1000, -900] as [number, number, number],
      targetVelocity: [0, 0, -180] as [number, number, number],
      deltaTime: 1 / 30,
    };
    const searching = program({ ...cue, guidancePhase: 'searching' });
    // Intercept of the cue point: already turning hard toward it.
    expect(searching[2]).toBeLessThan(-0.5);
    const terminal = program({ ...cue, guidancePhase: 'terminal' });
    expect(terminal).not.toEqual(searching);
  });

  it('Skyreaver-91 lofts higher than Bolide-88 in midcourse and dives terminally', () => {
    const far = {
      position: [0, 1000, 0] as [number, number, number],
      velocity: [400, 0, 0] as [number, number, number],
      targetPosition: [9000, 1000, 0] as [number, number, number],
      targetVelocity: [0, 0, 0] as [number, number, number],
      deltaTime: 1 / 30,
    };
    const sky = MISSILE_GUIDANCE_REGISTRY.skyreaver91({ ...far, guidancePhase: 'midcourse' });
    const bolide = MISSILE_GUIDANCE_REGISTRY.bolide88({ ...far, guidancePhase: 'midcourse' });
    expect(sky[1]).toBeGreaterThan(bolide[1]);
    const terminal = MISSILE_GUIDANCE_REGISTRY.skyreaver91({ ...far, guidancePhase: 'terminal' });
    expect(terminal[1]).toBeLessThan(sky[1]);
  });

  it('Glasswing-14 holds a shallow top-attack, then dives on the scene', () => {
    const program = MISSILE_GUIDANCE_REGISTRY.glasswing14;
    const cruise = program({
      position: [0, 300, 0], velocity: [150, 0, 0],
      targetPosition: [1500, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
      guidancePhase: 'coordinate',
    });
    const dive = program({
      position: [0, 300, 0], velocity: [150, 0, 0],
      targetPosition: [300, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
      guidancePhase: 'terminal',
    });
    expect(dive[1]).toBeLessThan(cruise[1]); // steeper descent in the dive
  });

  it('Seawraith-28 sea-skims at 3 m, pops up, then dives on the deck', () => {
    const program = MISSILE_GUIDANCE_REGISTRY.seawraith28;
    const cruise = program({
      position: [0, 300, 0], velocity: [260, 0, 0],
      targetPosition: [5000, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
    });
    expect(cruise[1]).toBeLessThan(0); // descending to skim altitude
    const popUp = program({
      position: [0, 3, 0], velocity: [260, 0, 0],
      targetPosition: [500, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
      guidancePhase: 'terminal',
    });
    expect(popUp[1]).toBeGreaterThan(0); // climbing for the deck attack
    const dive = program({
      position: [0, 120, 0], velocity: [260, 0, 0],
      targetPosition: [200, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
      guidancePhase: 'terminal',
    });
    expect(dive[1]).toBeLessThan(0);
  });

  it('Driftwing-40 stretches its glide level when too far to dive', () => {
    const program = MISSILE_GUIDANCE_REGISTRY.driftwing40;
    const stretch = program({
      position: [0, 800, 0], velocity: [180, 0, 0],
      targetPosition: [9000, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
      guidancePhase: 'coordinate',
    });
    expect(stretch[1]).toBeCloseTo(0, 2); // level glide, altitude preserved
    const dive = program({
      position: [0, 800, 0], velocity: [180, 0, 0],
      targetPosition: [600, 0, 0], targetVelocity: [0, 0, 0], deltaTime: 1 / 30,
      guidancePhase: 'terminal',
    });
    expect(dive[1]).toBeLessThan(-0.5);
  });

  it('Skylark-00 wobbles visibly around the line of sight', () => {
    const program = MISSILE_GUIDANCE_REGISTRY.skylark00;
    const base = {
      position: [0, 1000, 0] as [number, number, number],
      velocity: [300, 0, 0] as [number, number, number],
      targetPosition: [900, 1000, 0] as [number, number, number],
      targetVelocity: [0, 0, 0] as [number, number, number],
      deltaTime: 1 / 30,
    };
    const a = program({ ...base, ageSeconds: 0.31 });
    const b = program({ ...base, ageSeconds: 0.94 });
    expect(Math.sign(a[2])).not.toBe(Math.sign(b[2]));
    expect(Math.abs(a[2])).toBeGreaterThan(0.01);
  });
});
