import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAY_SETUP, PLAY_MODES, PLAY_SETUP_STORAGE_KEY,
  buildPlaySetupPlan, evaluatePlaySetup, initialPlaySetupState,
  loadPlaySetup, normalizePlaySetup, parsePlaySetup, presetForMode,
  publishPlaySetup, readPlaySetupDataset, resolveStartPose, savePlaySetup,
  serializePlaySetup, type PlaySetupConfig, type PlaySetupStorage,
} from '../src/ui/playSetup';
import type { MissionObservation } from '../src/ui/missions';
import { aircraftRegistry } from '../src/aircraft/registry';
import { CARRIERS, RUNWAYS } from '../src/world/sites';
import { sampleTerrain } from '../src/terrain/procedural';

const config = (partial: Partial<PlaySetupConfig> = {}): PlaySetupConfig =>
  normalizePlaySetup({ ...DEFAULT_PLAY_SETUP, ...partial });

const observation = (partial: Partial<MissionObservation> = {}): MissionObservation => ({
  elapsedSec: 60,
  playerDown: false,
  destroyedIds: [],
  escortAlive: true,
  escortDistanceM: null,
  ...partial,
});

const fakeStorage = (): PlaySetupStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
};

describe('play setup config', () => {
  it('defaults to a combat setup and normalises garbage', () => {
    expect(normalizePlaySetup(null)).toEqual(DEFAULT_PLAY_SETUP);
    expect(normalizePlaySetup('nonsense')).toEqual(DEFAULT_PLAY_SETUP);
    const clamped = normalizePlaySetup({
      mode: 'bogus', enemyCount: 99, waves: 0, wingmen: -2, groundTargets: 3.6,
      difficulty: 'impossible', startLocation: 'moon', escort: 'yes',
      infiniteWeapons: true,
    });
    expect(clamped.mode).toBe(DEFAULT_PLAY_SETUP.mode);
    expect(clamped.enemyCount).toBe(8);
    expect(clamped.waves).toBe(1);
    expect(clamped.wingmen).toBe(0);
    expect(clamped.groundTargets).toBe(4);
    expect(clamped.difficulty).toBe('normal');
    expect(clamped.startLocation).toBe('airport');
    expect(clamped.escort).toBe(false);
    expect(clamped.infiniteWeapons).toBe(true);
  });

  it('mode presets set parameters but keep difficulty/start/infinite', () => {
    const current = config({
      mode: 'custom', difficulty: 'hard', startLocation: 'carrier',
      infiniteWeapons: true, enemyCount: 8, groundTargets: 8,
    });
    const free = presetForMode('free-flight', current);
    expect(free).toMatchObject({
      mode: 'free-flight', enemyCount: 0, groundTargets: 0, escort: false,
      difficulty: 'hard', startLocation: 'carrier', infiniteWeapons: true,
    });
    expect(presetForMode('escort', current).escort).toBe(true);
    expect(presetForMode('strike', current).groundTargets).toBe(4);
    for (const mode of PLAY_MODES) {
      expect(mode.label.length).toBeGreaterThan(0);
      expect(mode.objectiveText.length).toBeGreaterThan(0);
      expect(mode.winText.length).toBeGreaterThan(0);
    }
  });

  it('persists through storage and survives corrupt saves', () => {
    const storage = fakeStorage();
    const chosen = config({ mode: 'custom', enemyCount: 5, waves: 3, escort: true });
    savePlaySetup(chosen, storage);
    expect(storage.data.has(PLAY_SETUP_STORAGE_KEY)).toBe(true);
    expect(loadPlaySetup(storage)).toEqual(chosen);
    expect(parsePlaySetup(serializePlaySetup(chosen))).toEqual(chosen);
    expect(parsePlaySetup('{corrupt')).toEqual(DEFAULT_PLAY_SETUP);
    expect(parsePlaySetup(null)).toEqual(DEFAULT_PLAY_SETUP);
    expect(loadPlaySetup(null)).toEqual(DEFAULT_PLAY_SETUP);
  });

  it('publishes and reads back the dataset channel', () => {
    const dataset = {} as DOMStringMap;
    const chosen = config({ mode: 'strike', groundTargets: 6 });
    publishPlaySetup(chosen, dataset);
    expect(dataset.playMode).toBe('strike');
    expect(readPlaySetupDataset(dataset)).toEqual(chosen);
    expect(readPlaySetupDataset({} as DOMStringMap)).toBeNull();
  });
});

describe('play setup spawn plan', () => {
  it('free-flight spawns no hostiles and has no win condition', () => {
    const plan = buildPlaySetupPlan(config({
      mode: 'free-flight', enemyCount: 8, groundTargets: 8, escort: true, wingmen: 2,
    }));
    expect(plan.hasWinCondition).toBe(false);
    expect(plan.objectives).toEqual([]);
    expect(plan.timeLimitSec).toBeNull();
    expect(plan.totalHostileAir).toBe(0);
    expect(plan.totalGroundTargets).toBe(0);
    expect(plan.spawns.every((s) => s.faction === 'friendly')).toBe(true);
    expect(plan.spawns).toHaveLength(2); // wingmen only
  });

  it('combat generates tagged waves and one destroy-air objective over all', () => {
    const plan = buildPlaySetupPlan(config({ mode: 'combat', enemyCount: 3, waves: 2 }));
    const hostiles = plan.spawns.filter((s) => s.faction === 'hostile');
    expect(hostiles).toHaveLength(6);
    expect(hostiles.filter((s) => s.wave === 0)).toHaveLength(3);
    expect(hostiles.filter((s) => s.wave === 1)).toHaveLength(3);
    expect(new Set(plan.spawns.map((s) => s.id)).size).toBe(plan.spawns.length);
    expect(plan.objectives).toHaveLength(1);
    const objective = plan.objectives[0];
    expect(objective.kind).toBe('destroy-air');
    if (objective.kind === 'destroy-air') {
      expect(new Set(objective.targetIds)).toEqual(new Set(hostiles.map((s) => s.id)));
    }
    expect(plan.timeLimitSec).toBeGreaterThan(0);
  });

  it('escort adds a route transport and interceptors target it', () => {
    const plan = buildPlaySetupPlan(config({ mode: 'escort', enemyCount: 3 }));
    const escort = plan.spawns.find((s) => s.id === 'PS-ESCORT');
    expect(escort).toMatchObject({
      faction: 'friendly', behavior: 'route', aircraftKey: 'bastion-99',
    });
    expect(escort?.routeDestination).toBeDefined();
    const hostiles = plan.spawns.filter((s) => s.faction === 'hostile');
    expect(hostiles.every((s) => s.interceptTargetId === 'PS-ESCORT')).toBe(true);
    // Arrival alone wins (winText promise); interceptors are obstacles,
    // not a second objective. Custom mode keeps the combination.
    expect(plan.objectives.map((o) => o.kind)).toEqual(['escort']);
  });

  it('strike objectives are ground-only; patrols loiter', () => {
    const plan = buildPlaySetupPlan(config({
      mode: 'strike', enemyCount: 2, groundTargets: 4,
    }));
    expect(plan.objectives.map((o) => o.kind)).toEqual(['destroy-ground']);
    expect(plan.spawns.filter((s) => s.kind === 'ground')).toHaveLength(4);
    expect(plan.spawns.filter((s) => s.faction === 'hostile' && s.kind === 'air')
      .every((s) => s.behavior === 'cruise')).toBe(true);
  });

  it('custom combines everything, including optional escort, with no time limit', () => {
    const plan = buildPlaySetupPlan(config({
      mode: 'custom', enemyCount: 2, waves: 3, groundTargets: 3,
      wingmen: 2, escort: true,
    }));
    expect(plan.objectives.map((o) => o.kind))
      .toEqual(['escort', 'destroy-air', 'destroy-ground']);
    expect(plan.totalHostileAir).toBe(6);
    expect(plan.totalGroundTargets).toBe(3);
    expect(plan.timeLimitSec).toBeNull();
    const wingmen = plan.spawns.filter((s) => s.behavior === 'formation');
    expect(wingmen).toHaveLength(2);
    expect(wingmen.every((s) => s.faction === 'friendly')).toBe(true);
  });

  it('difficulty changes the enemy pool, ground health and launch pressure', () => {
    const easy = buildPlaySetupPlan(config({ difficulty: 'easy', groundTargets: 2, mode: 'custom' }));
    const hard = buildPlaySetupPlan(config({ difficulty: 'hard', groundTargets: 2, mode: 'custom' }));
    const easyKeys = new Set(easy.spawns.filter((s) => s.faction === 'hostile' && s.kind === 'air')
      .map((s) => s.aircraftKey));
    const hardKeys = new Set(hard.spawns.filter((s) => s.faction === 'hostile' && s.kind === 'air')
      .map((s) => s.aircraftKey));
    expect(easyKeys).not.toEqual(hardKeys);
    expect(easy.spawns.find((s) => s.kind === 'ground')?.health)
      .toBeLessThan(hard.spawns.find((s) => s.kind === 'ground')?.health ?? 0);
    expect(easy.hostileFirstLaunchSec).toBeGreaterThan(hard.hostileFirstLaunchSec);
    expect(easy.hostileLaunchIntervalFactor).toBeGreaterThan(hard.hostileLaunchIntervalFactor);
  });

  it('every air spawn references a real airframe; wingmen use the player key', () => {
    for (const mode of PLAY_MODES) {
      const plan = buildPlaySetupPlan(
        presetForMode(mode.id, config({ difficulty: 'hard' })),
        { playerAircraftKey: 'aquila-22', playerAircraftName: 'Aquila-22' },
      );
      for (const spawn of plan.spawns) {
        if (spawn.kind === 'air') {
          expect(aircraftRegistry.find(spawn.aircraftKey ?? ''),
            `${mode.id} spawn ${spawn.id}`).toBeDefined();
        }
      }
      for (const wingman of plan.spawns.filter((s) => s.behavior === 'formation')) {
        expect(wingman.aircraftKey).toBe('aquila-22');
      }
    }
  });
});

describe('play setup settlement', () => {
  const combatPlan = buildPlaySetupPlan(config({ mode: 'combat', enemyCount: 2, waves: 2 }));
  const hostileIds = combatPlan.spawns.filter((s) => s.faction === 'hostile').map((s) => s.id);

  it('succeeds only when every wave is destroyed', () => {
    let state = initialPlaySetupState(combatPlan);
    state = evaluatePlaySetup(combatPlan, state,
      observation({ destroyedIds: hostileIds.slice(0, 2) }));
    expect(state.phase).toBe('running');
    expect(state.objectives[0]).toMatchObject({ done: 2, total: 4, complete: false });
    state = evaluatePlaySetup(combatPlan, state,
      observation({ destroyedIds: hostileIds }));
    expect(state.phase).toBe('succeeded');
    // Terminal states stick.
    expect(evaluatePlaySetup(combatPlan, state,
      observation({ playerDown: true })).phase).toBe('succeeded');
  });

  it('player down beats a same-tick completion; timeout fails', () => {
    const state = initialPlaySetupState(combatPlan);
    expect(evaluatePlaySetup(combatPlan, state, observation({
      destroyedIds: hostileIds, playerDown: true,
    }))).toMatchObject({ phase: 'failed', failureReason: 'player-down' });
    expect(evaluatePlaySetup(combatPlan, state, observation({
      elapsedSec: (combatPlan.timeLimitSec ?? 0) + 1,
    }))).toMatchObject({ phase: 'failed', failureReason: 'timeout' });
  });

  it('escort arrival latches, escort down fails', () => {
    // With interceptors still alive: arrival alone settles the run.
    const plan = buildPlaySetupPlan(config({ mode: 'escort', enemyCount: 3 }));
    let state = initialPlaySetupState(plan);
    state = evaluatePlaySetup(plan, state, observation({ escortDistanceM: 5000 }));
    expect(state.phase).toBe('running');
    state = evaluatePlaySetup(plan, state, observation({ escortDistanceM: 800 }));
    expect(state.phase).toBe('succeeded');

    const down = evaluatePlaySetup(plan, initialPlaySetupState(plan),
      observation({ escortAlive: false, escortDistanceM: 800 }));
    expect(down).toMatchObject({ phase: 'failed', failureReason: 'escort-down' });
  });

  it('strike succeeds on ground targets alone; free-flight never succeeds', () => {
    const strike = buildPlaySetupPlan(config({ mode: 'strike', groundTargets: 2 }));
    const groundIds = strike.spawns.filter((s) => s.kind === 'ground').map((s) => s.id);
    expect(evaluatePlaySetup(strike, initialPlaySetupState(strike),
      observation({ destroyedIds: groundIds })).phase).toBe('succeeded');

    const free = buildPlaySetupPlan(config({ mode: 'free-flight' }));
    let state = initialPlaySetupState(free);
    state = evaluatePlaySetup(free, state, observation({ elapsedSec: 99999 }));
    expect(state.phase).toBe('running');
    state = evaluatePlaySetup(free, state, observation({ playerDown: true }));
    expect(state).toMatchObject({ phase: 'failed', failureReason: 'player-down' });
  });

  it('zeroed-out counts promise no win condition and no time limit', () => {
    for (const cfg of [
      config({ mode: 'combat', enemyCount: 0 }),
      config({ mode: 'strike', groundTargets: 0, enemyCount: 2 }),
      config({ mode: 'custom', enemyCount: 0, groundTargets: 0, escort: false }),
    ]) {
      const plan = buildPlaySetupPlan(cfg);
      expect(plan.objectives).toEqual([]);
      expect(plan.hasWinCondition).toBe(false);
      expect(plan.timeLimitSec).toBeNull();
      expect(plan.objectiveText).toContain('無任務目標');
      expect(plan.winText).toContain('無勝負條件');
    }
  });
});

describe('play setup start pose', () => {
  it('airport replicates the existing friendly-runway start', () => {
    const runway = RUNWAYS.find((item) => item.faction === 'friendly') ?? RUNWAYS[0];
    const pose = resolveStartPose(config({ startLocation: 'airport' }));
    const runwayZ = runway.cz + runway.halfLen - 120;
    expect(pose.position).toEqual(
      [runway.cx, sampleTerrain(runway.cx, runwayZ).height, runwayZ]);
    expect(pose.velocity).toEqual([0, 0, 0]);
    expect(pose.gearDown).toBe(true);
    expect(pose.throttle).toBe(0);
  });

  it('carrier starts on the friendly deck with catapult speed', () => {
    const carrier = CARRIERS.find((item) => item.faction === 'friendly') ?? CARRIERS[0];
    const pose = resolveStartPose(config({ startLocation: 'carrier' }));
    expect(pose.position[0]).toBe(carrier.cx);
    expect(pose.position[1]).toBe(carrier.deckY);
    expect(pose.groundLevel).toBe(carrier.deckY);
    expect(pose.velocity[2]).toBeLessThan(0); // northbound
    expect(pose.gearDown).toBe(true);
  });

  it('air start is airborne, gear up, at flying speed', () => {
    const pose = resolveStartPose(config({ startLocation: 'air' }),
      { aircraftStartSpeedMps: 190, aircraftStartAltitudeM: 3000 });
    expect(pose.position[1]).toBeGreaterThanOrEqual(3000);
    expect(pose.velocity).toEqual([0, 0, -190]);
    expect(pose.gearDown).toBe(false);
    expect(pose.throttle).toBeGreaterThan(0);
  });
});

describe('play setup wiring regressions', () => {
  // main.ts / arcadeProjectiles.ts are DOM wiring with no node test harness;
  // these source assertions pin the exact branches that silently broke
  // (same pattern as tests/keymap.test.ts).
  it('AI update looks up play-setup spawns so escort interceptors target the escort', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/combat/arcadeProjectiles.ts', import.meta.url), 'utf8');
    // Both spawn lookups (startAirEntities + updateAirEntities) must include
    // playPlan; an activeMission-only lookup drops interceptTargetId and
    // escort-mode interceptors chase the player instead of PS-ESCORT.
    expect(src).not.toMatch(/this\.activeMission \? this\.missionSpawnById/);
    expect(src.match(/\(this\.activeMission \|\| this\.playPlan\) \? this\.missionSpawnById/g))
      .toHaveLength(2);
  });

  it('player destroyed / collision feed the play-setup settlement, not just missions', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    // Combat-layer destruction never sets snap.crashed; without the flag the
    // settlement never fires in 自由戰鬥 and only the crash card shows.
    expect(main.match(/if \(activeMission \|\| playSettlementActive\(\)\) missionPlayerDown = true;/g))
      .toHaveLength(2);
    expect(main.match(/if \(!activeMission && !playSettlementActive\(\)\) showOverlay\('crash'\);/g))
      .toHaveLength(2);
  });

  it('play-setup settlement latches missionResultShown like finishMission', async () => {
    const { readFileSync } = await import('node:fs');
    const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
    // Without the latch the delayed crash card overwrites a crash/landing
    // settlement, and Esc/Enter resumes the already-finished run.
    expect(main).toMatch(
      /playState\.phase !== 'running' && playPlan\.hasWinCondition\) \{[\s\S]{0,400}?missionResultShown = true;/);
  });
});
