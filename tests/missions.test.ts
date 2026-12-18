import { describe, expect, it } from 'vitest';
import {
  ALL_MISSIONS, MISSION_CHAPTERS, evaluateMission, findMission,
  initialMissionState, isMissionUnlocked, missionSpawnPlan, nextMission,
  parseCampaignProgress, recommendedLoadout, recordMissionCompletion,
  serializeCampaignProgress, type MissionObservation,
} from '../src/ui/missions';
import { aircraftRegistry } from '../src/aircraft/registry';
import { STORE_CATALOG, summarizeLoadout } from '../src/aircraft/loadoutSelection';
import { CombatSimulation } from '../src/combat/simulation';

const observation = (partial: Partial<MissionObservation> = {}): MissionObservation => ({
  elapsedSec: 60,
  playerDown: false,
  destroyedIds: [],
  escortAlive: true,
  escortDistanceM: null,
  ...partial,
});

describe('campaign definitions', () => {
  it('has 6-8 missions across chapters with all three mission types', () => {
    expect(ALL_MISSIONS.length).toBeGreaterThanOrEqual(6);
    expect(ALL_MISSIONS.length).toBeLessThanOrEqual(8);
    expect(MISSION_CHAPTERS.length).toBeGreaterThanOrEqual(1);
    const types = new Set(ALL_MISSIONS.map((m) => m.type));
    expect(types).toEqual(new Set(['strike', 'air-superiority', 'escort']));
    const ids = ALL_MISSIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every mission is complete: briefing, suggestion, objectives, spawns, limit', () => {
    for (const mission of ALL_MISSIONS) {
      expect(mission.title.length).toBeGreaterThan(0);
      expect(mission.summary.length).toBeGreaterThan(10);
      expect(mission.briefing.length).toBeGreaterThan(50);
      expect(mission.loadoutHint.length).toBeGreaterThan(10);
      expect(aircraftRegistry.find(mission.aircraftKey)).toBeDefined();
      expect(mission.timeLimitSec).toBeGreaterThan(0);
      expect(mission.objectives.length).toBeGreaterThanOrEqual(1);
      expect(mission.recommendedStores.length).toBeGreaterThan(0);
      for (const storeId of mission.recommendedStores) {
        expect(STORE_CATALOG[storeId], `${mission.id} store ${storeId}`).toBeDefined();
      }
      const spawnIds = mission.spawns.map((s) => s.id);
      expect(new Set(spawnIds).size).toBe(spawnIds.length);
      for (const spawn of mission.spawns) {
        if (spawn.kind === 'air') {
          expect(aircraftRegistry.find(spawn.aircraftKey ?? ''),
            `${mission.id} spawn ${spawn.id}`).toBeDefined();
          expect(spawn.altitudeM).toBeGreaterThanOrEqual(1800);
        } else {
          expect(spawn.health ?? 0).toBeGreaterThan(0);
        }
        if (spawn.behavior === 'route') {
          expect(spawn.faction).toBe('friendly');
          expect(spawn.routeDestination).toBeDefined();
          expect(spawn.routeDestination!.aheadM).toBeGreaterThan(spawn.aheadM);
        }
        if (spawn.interceptTargetId) {
          expect(spawnIds).toContain(spawn.interceptTargetId);
        }
      }
      for (const objective of mission.objectives) {
        if (objective.kind === 'escort') {
          const escort = mission.spawns.find((s) => s.id === objective.escortId);
          expect(escort?.faction).toBe('friendly');
          expect(escort?.behavior).toBe('route');
          expect(objective.arrivalRadiusM).toBeGreaterThan(0);
        } else {
          expect(objective.targetIds.length).toBeGreaterThan(0);
          for (const targetId of objective.targetIds) {
            const spawn = mission.spawns.find((s) => s.id === targetId);
            expect(spawn, `${mission.id} target ${targetId}`).toBeDefined();
            expect(spawn!.faction).toBe('hostile');
            expect(spawn!.kind).toBe(objective.kind === 'destroy-air' ? 'air' : 'ground');
          }
        }
      }
      // The declared type matches its primary objective.
      const primary = mission.objectives[0];
      const expectedKind = mission.type === 'escort' ? 'escort'
        : mission.type === 'strike' ? 'destroy-ground' : 'destroy-air';
      expect(primary.kind).toBe(expectedKind);
    }
  });

  it('unlock chain follows campaign order', () => {
    for (let i = 0; i < ALL_MISSIONS.length; i++) {
      expect(nextMission(ALL_MISSIONS[i].id)?.id ?? null)
        .toBe(ALL_MISSIONS[i + 1]?.id ?? null);
    }
    expect(findMission('nope')).toBeNull();
    expect(findMission(null)).toBeNull();
  });

  it('spawn plan is a defensive copy', () => {
    const mission = ALL_MISSIONS.find((m) => m.type === 'escort')!;
    const plan = missionSpawnPlan(mission);
    plan[0].aheadM = -999;
    if (plan[0].routeDestination) plan[0].routeDestination.aheadM = -999;
    expect(mission.spawns[0].aheadM).not.toBe(-999);
    expect(mission.spawns[0].routeDestination?.aheadM).not.toBe(-999);
  });
});

describe('mission objective state machine', () => {
  const airMission = ALL_MISSIONS.find((m) => m.id === 'm01-mist-patrol')!;
  const escortMission = ALL_MISSIONS.find((m) => m.id === 'm03-white-route')!;
  const finale = ALL_MISSIONS[ALL_MISSIONS.length - 1];

  it('counts destroyed targets and succeeds when all are down', () => {
    let state = initialMissionState(airMission);
    state = evaluateMission(airMission, state, observation({ destroyedIds: ['M01-E1'] }));
    expect(state.phase).toBe('running');
    expect(state.objectives[0]).toMatchObject({ done: 1, total: 2, complete: false });
    state = evaluateMission(airMission, state,
      observation({ destroyedIds: ['M01-E1', 'M01-E2', 'UNRELATED'] }));
    expect(state.phase).toBe('succeeded');
    expect(state.objectives[0]).toMatchObject({ done: 2, total: 2, complete: true });
  });

  it('escort arrival succeeds and latches', () => {
    let state = initialMissionState(escortMission);
    state = evaluateMission(escortMission, state,
      observation({ escortDistanceM: 5000 }));
    expect(state.phase).toBe('running');
    state = evaluateMission(escortMission, state,
      observation({ escortDistanceM: 800 }));
    expect(state.phase).toBe('succeeded');
  });

  it('escort down fails even after arrival would have completed', () => {
    const state = evaluateMission(escortMission, initialMissionState(escortMission),
      observation({ escortAlive: false, escortDistanceM: 100 }));
    expect(state.phase).toBe('failed');
    expect(state.failureReason).toBe('escort-down');
  });

  it('player down fails, taking precedence over a same-tick completion', () => {
    const state = evaluateMission(airMission, initialMissionState(airMission),
      observation({ playerDown: true, destroyedIds: ['M01-E1', 'M01-E2'] }));
    expect(state.phase).toBe('failed');
    expect(state.failureReason).toBe('player-down');
  });

  it('timeout fails; completing exactly at the limit still succeeds', () => {
    const late = evaluateMission(airMission, initialMissionState(airMission),
      observation({ elapsedSec: airMission.timeLimitSec + 1, destroyedIds: ['M01-E1'] }));
    expect(late.phase).toBe('failed');
    expect(late.failureReason).toBe('timeout');
    const justInTime = evaluateMission(airMission, initialMissionState(airMission),
      observation({
        elapsedSec: airMission.timeLimitSec,
        destroyedIds: ['M01-E1', 'M01-E2'],
      }));
    expect(justInTime.phase).toBe('succeeded');
  });

  it('terminal states are sticky', () => {
    const done = evaluateMission(airMission, initialMissionState(airMission),
      observation({ destroyedIds: ['M01-E1', 'M01-E2'] }));
    const after = evaluateMission(airMission, done,
      observation({ playerDown: true, elapsedSec: 99999 }));
    expect(after).toBe(done);
  });

  it('finale needs both escort arrival and all kills', () => {
    let state = initialMissionState(finale);
    state = evaluateMission(finale, state, observation({ escortDistanceM: 500 }));
    expect(state.phase).toBe('running');
    expect(state.objectives[0].complete).toBe(true);
    // Escort orbits away after arrival: arrival stays latched.
    state = evaluateMission(finale, state, observation({
      escortDistanceM: 4000,
      destroyedIds: ['M07-E1', 'M07-E2'],
    }));
    expect(state.phase).toBe('running');
    expect(state.objectives[0].complete).toBe(true);
    state = evaluateMission(finale, state, observation({
      escortDistanceM: 4000,
      destroyedIds: ['M07-E1', 'M07-E2', 'M07-E3'],
    }));
    expect(state.phase).toBe('succeeded');
  });
});

describe('campaign progress persistence', () => {
  it('round-trips through serialization', () => {
    let progress = parseCampaignProgress(null);
    progress = recordMissionCompletion(progress, ALL_MISSIONS[0].id, 240);
    progress = recordMissionCompletion(progress, ALL_MISSIONS[1].id, 300);
    const restored = parseCampaignProgress(serializeCampaignProgress(progress));
    expect(restored).toEqual(progress);
  });

  it('corrupt saves fall back to a clean progress', () => {
    for (const raw of ['{not json', '', '42', '"text"', '[]', '{"completed":"x"}']) {
      const progress = parseCampaignProgress(raw);
      expect(progress.completed).toEqual([]);
      expect(isMissionUnlocked(progress, ALL_MISSIONS[0].id)).toBe(true);
      expect(isMissionUnlocked(progress, ALL_MISSIONS[1].id)).toBe(false);
    }
  });

  it('unknown ids and bad times are dropped, duplicates removed', () => {
    const progress = parseCampaignProgress(JSON.stringify({
      version: 1,
      completed: [ALL_MISSIONS[0].id, ALL_MISSIONS[0].id, 'm99-fake', 7],
      bestTimesSec: { [ALL_MISSIONS[0].id]: 200, 'm99-fake': 10, [ALL_MISSIONS[1].id]: -5 },
    }));
    expect(progress.completed).toEqual([ALL_MISSIONS[0].id]);
    expect(progress.bestTimesSec).toEqual({ [ALL_MISSIONS[0].id]: 200 });
  });

  it('unlocks one mission at a time and keeps the best time', () => {
    let progress = parseCampaignProgress(null);
    expect(isMissionUnlocked(progress, ALL_MISSIONS[0].id)).toBe(true);
    expect(isMissionUnlocked(progress, ALL_MISSIONS[1].id)).toBe(false);
    expect(isMissionUnlocked(progress, 'nope')).toBe(false);
    progress = recordMissionCompletion(progress, ALL_MISSIONS[0].id, 300);
    expect(isMissionUnlocked(progress, ALL_MISSIONS[1].id)).toBe(true);
    expect(isMissionUnlocked(progress, ALL_MISSIONS[2].id)).toBe(false);
    progress = recordMissionCompletion(progress, ALL_MISSIONS[0].id, 400);
    expect(progress.bestTimesSec[ALL_MISSIONS[0].id]).toBe(300);
    progress = recordMissionCompletion(progress, ALL_MISSIONS[0].id, 250);
    expect(progress.bestTimesSec[ALL_MISSIONS[0].id]).toBe(250);
    expect(progress.completed.filter((id) => id === ALL_MISSIONS[0].id)).toHaveLength(1);
    // Unknown mission completion is a no-op.
    expect(recordMissionCompletion(progress, 'nope', 100)).toBe(progress);
  });
});

describe('recommended loadout', () => {
  it('is legal and mission-appropriate for every suggested airframe', () => {
    for (const mission of ALL_MISSIONS) {
      const definition = aircraftRegistry.find(mission.aircraftKey)!;
      const selection = recommendedLoadout(definition, mission);
      const summary = summarizeLoadout(definition, selection);
      expect(summary.ok, `${mission.id}: ${summary.problems.join('; ')}`).toBe(true);
      expect(summary.missileCount).toBeGreaterThanOrEqual(3);
      const categories = Object.keys(summary.weaponCounts)
        .map((id) => STORE_CATALOG[id].category);
      if (mission.type === 'strike') {
        expect(categories.some((c) => c !== 'air-to-air')).toBe(true);
      } else {
        expect(categories.filter((c) => c === 'air-to-air').length)
          .toBeGreaterThanOrEqual(2);
      }
      expect(selection.activeWeaponId).not.toBeNull();
    }
  });

  it('is legal on every airframe, not just the suggested one', () => {
    // The player may bring any aircraft; the one-click recommended loadout
    // must never produce an unflyable selection (batch A matrix guard).
    for (const mission of ALL_MISSIONS) {
      for (const definition of aircraftRegistry.list()) {
        const summary = summarizeLoadout(definition, recommendedLoadout(definition, mission));
        expect(summary.ok, `${mission.id}/${definition.key}: ${summary.problems.join('; ')}`)
          .toBe(true);
        expect(summary.missileCount, `${mission.id}/${definition.key}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('mission contacts in the combat simulation', () => {
  it('resetEmpty + addContact generates hostile and friendly contacts', () => {
    const sim = new CombatSimulation(() => 0.5);
    sim.resetEmpty([0, 100, 0], 0);
    expect(sim.contacts).toHaveLength(0);
    sim.addContact({
      id: 'ESCORT', className: '護送對象', kind: 'air', faction: 'friendly',
      position: [0, 2400, -3000], health: 12,
    });
    sim.addContact({
      id: 'SITE', className: '雷達站點', kind: 'ground',
      position: [500, 0, -6000], health: 4,
    });
    expect(sim.getContact('ESCORT')?.faction).toBe('friendly');
    expect(sim.getContact('SITE')?.faction).toBe('hostile');
    sim.configureContactAircraft('ESCORT', 'bastion-99');
    expect(sim.getContact('ESCORT')?.maxHealth).toBe(12);
  });

  it('an enemy missile can destroy the escort (escort-down path)', () => {
    const sim = new CombatSimulation(() => 0); // decoys never seduce this missile
    sim.resetEmpty([0, 100, 0], 0);
    sim.addContact({
      id: 'ESCORT', className: '護送對象', kind: 'air', faction: 'friendly',
      position: [0, 2400, -800], health: 1,
    });
    sim.addContact({
      id: 'ENEMY', className: '敵機', kind: 'air',
      position: [0, 2400, 0], health: 6,
    });
    // Shooter faces north (-z) toward the escort: body +X rotated to -z.
    const fired = sim.fireMissile(
      { position: [0, 2400, 0], velocity: [0, 0, -180], orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
      'ESCORT', '#ff7d75', { id: 'bolide88' },
    );
    expect(fired).toBe(true);
    for (let i = 0; i < 600 && sim.getContact('ESCORT')?.alive; i++) sim.update(1 / 30);
    expect(sim.getContact('ESCORT')?.alive).toBe(false);
  });

  it('free-flight reset still spawns the training set', () => {
    const sim = new CombatSimulation(() => 0.5);
    sim.reset([0, 100, 0], 0);
    expect(sim.contacts.map((c) => c.id)).toEqual(
      ['ECHO-01', 'ECHO-02', 'ECHO-03', 'SITE-01', 'SITE-02']);
    expect(sim.contacts.every((c) => c.faction === 'hostile')).toBe(true);
  });
});
