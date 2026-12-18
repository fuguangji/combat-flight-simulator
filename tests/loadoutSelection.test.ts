import { describe, expect, it } from 'vitest';
import { aircraftRegistry, PHYSICS_KEYS } from '../src/aircraft/registry';
import {
  STORE_CATALOG, clearedLoadout, defaultLoadout, loadLoadoutSelection,
  loadoutStorageKey, migrateLegacyLoadout, parseLoadoutSelection,
  physicsOverridesForLoadout, serializeLoadoutSelection, stationsFor,
  storeStationProblem, summarizeLoadout, type LoadoutSelection,
} from '../src/aircraft/loadoutSelection';
import { getCannonDefinition } from '../src/combat/cannonCatalog';
import { MAIN_NAV } from '../src/ui/mainNav';
import { MISSION_CHAPTERS } from '../src/ui/missions';

const find = (key: string) => aircraftRegistry.find(key)!;
const physicsValue = (key: string, array: Float64Array): number => array[PHYSICS_KEYS.indexOf(key)];

describe('main navigation deduplication', () => {
  it('has exactly one entry per destination, in the agreed order', () => {
    expect(MAIN_NAV.map((item) => item.id)).toEqual(
      ['takeoff', 'missions', 'hangar', 'loadout', 'tutorial', 'settings']);
    const pageIds = MAIN_NAV.map((item) => item.pageId).filter(Boolean);
    expect(new Set(pageIds).size).toBe(pageIds.length);
    expect(MAIN_NAV.filter((item) => item.primary)).toHaveLength(1);
  });

  it('missions skeleton exposes the chapter list interface for Phase C', () => {
    expect(Array.isArray(MISSION_CHAPTERS)).toBe(true);
    for (const chapter of MISSION_CHAPTERS) {
      expect(chapter.id).toBeTruthy();
      expect(Array.isArray(chapter.missions)).toBe(true);
    }
  });
});

describe('stations and compatibility', () => {
  it('stealth airframes get an internal bay; others do not', () => {
    expect(stationsFor(find('umbra-35')).filter((s) => s.kind === 'internal')).toHaveLength(4);
    expect(stationsFor(find('aquila-22')).filter((s) => s.kind === 'internal')).toHaveLength(6);
    expect(stationsFor(find('accipiter-16')).some((s) => s.kind === 'internal')).toBe(false);
  });

  it('outer wing stations are air-to-air only and pod stations carry pods only', () => {
    const crotalus = find('crotalus-21');
    const stations = stationsFor(crotalus);
    const outer = stations.find((s) => s.kind === 'wing-outer')!;
    const inner = stations.find((s) => s.kind === 'wing-inner')!;
    const pod = stations.find((s) => s.kind === 'pod')!;
    expect(storeStationProblem(crotalus, outer, 'emberfall09')).toBeTruthy();
    expect(storeStationProblem(crotalus, outer, 'stellarine17')).toBeNull();
    expect(storeStationProblem(crotalus, inner, 'emberfall09')).toBeNull();
    expect(storeStationProblem(crotalus, pod, 'stellarine17')).toBeTruthy();
    expect(storeStationProblem(crotalus, pod, 'targeting-pod')).toBeNull();
    // Targeting pod is pod-mount only; drop tank may go on the wing.
    expect(storeStationProblem(crotalus, inner, 'targeting-pod')).toBeTruthy();
    expect(storeStationProblem(crotalus, inner, 'drop-tank')).toBeNull();
  });

  it('heavy stores need a heavy airframe and respect station mass limits', () => {
    const accipiter = find('accipiter-16');
    const accInner = stationsFor(accipiter).find((s) => s.kind === 'wing-inner')!;
    expect(storeStationProblem(accipiter, accInner, 'astraea01')).toBeTruthy();
    const pallas = find('pallas-s');
    const pallasInner = stationsFor(pallas).find((s) => s.kind === 'wing-inner')!;
    expect(storeStationProblem(pallas, pallasInner, 'astraea01')).toBeNull();
    const umbra = find('umbra-35');
    const bay = stationsFor(umbra).find((s) => s.kind === 'internal')!;
    expect(storeStationProblem(umbra, bay, 'emberwing54')).toBeTruthy(); // 465 kg > bay limit
    expect(storeStationProblem(umbra, bay, 'bolide88')).toBeNull();
    expect(storeStationProblem(umbra, bay, 'ew-pod')).toBeTruthy();
  });
});

describe('default role presets', () => {
  it('every one of the 16 presets is legal', () => {
    expect(aircraftRegistry.list()).toHaveLength(16);
    for (const definition of aircraftRegistry.list()) {
      const summary = summarizeLoadout(definition, defaultLoadout(definition));
      expect(summary.problems, definition.key).toEqual([]);
      expect(summary.ok, definition.key).toBe(true);
      expect(summary.missileCount, definition.key).toBeGreaterThan(0);
    }
  });

  it('presets match roles: stealth internal, strike air-to-ground, Helios heavy', () => {
    const umbra = summarizeLoadout(find('umbra-35'), defaultLoadout(find('umbra-35')));
    expect(umbra.podIds).toEqual([]);
    expect(umbra.dragCd0Delta).toBe(0); // bay carriage only
    expect(Object.keys(umbra.weaponCounts).every(
      (id) => STORE_CATALOG[id].category === 'air-to-air')).toBe(true);

    const bastion = summarizeLoadout(find('bastion-99'), defaultLoadout(find('bastion-99')));
    expect(bastion.weaponCounts.anvilfall20).toBe(1);
    expect(bastion.podIds).toContain('targeting-pod');

    const helios = summarizeLoadout(find('helios-keep-37'), defaultLoadout(find('helios-keep-37')));
    expect(helios.missileCount).toBe(6);
    expect(helios.weaponCounts.anvilfall20).toBe(1);
    expect(helios.weaponCounts.maelstrom33).toBe(1);

    const crotalus = summarizeLoadout(find('crotalus-21'), defaultLoadout(find('crotalus-21')));
    expect(Object.keys(crotalus.weaponCounts).every(
      (id) => STORE_CATALOG[id].category === 'air-to-air')).toBe(true);
  });
});

describe('weight, capacity and performance summary', () => {
  it('adds stores, cannon ammunition and countermeasures to the payload', () => {
    const definition = find('accipiter-16');
    const selection = clearedLoadout(definition);
    selection.stations['wing-2'] = 'stellarine17'; // 88 kg
    const summary = summarizeLoadout(definition, selection);
    const cannon = getCannonDefinition(definition.key);
    const expectedAmmo = cannon.ammoCapacity * 0.000012 * cannon.caliberMm ** 3;
    const expectedCm = (selection.chaff + selection.flare) * 0.4;
    expect(summary.payloadUsedKg).toBeCloseTo(88 + expectedAmmo + expectedCm, 6);
    expect(summary.totalMassKg).toBeCloseTo(
      definition.specs.emptyMassKg + definition.specs.fuelKg + summary.payloadUsedKg, 6);
    expect(summary.ok).toBe(true);
    expect(summary.thrustToWeightLoaded).toBeLessThan(summary.thrustToWeightClean);
    expect(summary.estimatedMaxMachLoaded).toBeLessThan(summary.estimatedMaxMachClean);
    expect(summary.stallSpeedFactor).toBeGreaterThan(1);
  });

  it('flags capacity, cannon, countermeasure and weight overruns', () => {
    const pallas = find('pallas-s');
    const selection = defaultLoadout(pallas); // astraea + bolide + stellarine = 8 units
    selection.stations['wing-4'] = 'bolide88'; // 9 units > wing capacity 8
    const capacity = summarizeLoadout(pallas, selection);
    expect(capacity.ok).toBe(false);
    expect(capacity.problems.join()).toContain('翼下容量');

    const crotalus = find('crotalus-21');
    const over: LoadoutSelection = {
      ...clearedLoadout(crotalus),
      cannonRounds: getCannonDefinition(crotalus.key).ammoCapacity + 1,
      chaff: (crotalus.specs.countermeasures?.chaff ?? 0) + 1,
    };
    const overSummary = summarizeLoadout(crotalus, over);
    expect(overSummary.ok).toBe(false);
    expect(overSummary.problems.join()).toContain('機炮彈藥');
    expect(overSummary.problems.join()).toContain('干擾絲');

    // Stuffing every station (even incompatibly) must trip payload + MTOW.
    const stuffed = clearedLoadout(crotalus);
    for (const station of stationsFor(crotalus)) stuffed.stations[station.id] = 'drop-tank';
    const stuffedSummary = summarizeLoadout(crotalus, stuffed);
    expect(stuffedSummary.overPayloadKg).toBeGreaterThan(0);
    expect(stuffedSummary.overMtowKg).toBeGreaterThan(0);
    expect(stuffedSummary.ok).toBe(false);
  });

  it('physics overrides carry mass, drag and drop-tank fuel exactly once', () => {
    const definition = find('vespa-18');
    const selection = clearedLoadout(definition);
    selection.stations['wing-2'] = 'stellarine17';
    selection.stations['pod-1'] = 'drop-tank';
    const array = definition.toPhysicsArray(physicsOverridesForLoadout(definition, selection));
    const summary = summarizeLoadout(definition, selection);
    // empty_mass grows by payload minus drop-tank fuel (fuel rides fuel_capacity).
    expect(physicsValue('empty_mass', array)).toBeCloseTo(
      definition.specs.emptyMassKg + summary.payloadUsedKg - 1400, 4);
    expect(physicsValue('fuel_capacity', array)).toBeCloseTo(definition.specs.fuelKg + 1400, 4);
    expect(physicsValue('cd0', array)).toBeGreaterThan(Number(definition.physics.cd0));

    const umbra = find('umbra-35');
    const bayOnly = clearedLoadout(umbra);
    bayOnly.stations['internal-1'] = 'stellarine17';
    const bayArray = umbra.toPhysicsArray(physicsOverridesForLoadout(umbra, bayOnly));
    const cleanArray = umbra.toPhysicsArray(physicsOverridesForLoadout(umbra, clearedLoadout(umbra)));
    expect(physicsValue('cd0', bayArray)).toBeCloseTo(physicsValue('cd0', cleanArray), 9);
    expect(physicsValue('empty_mass', bayArray)).toBeGreaterThan(physicsValue('empty_mass', cleanArray));
  });
});

describe('persistence and legacy migration', () => {
  it('round-trips a selection through serialization', () => {
    const definition = find('bastion-99');
    const selection = defaultLoadout(definition);
    selection.cannonRounds = 123;
    selection.chaff = 10;
    const parsed = parseLoadoutSelection(serializeLoadoutSelection(selection), definition);
    expect(parsed).toEqual(selection);
  });

  it('corrupt or foreign saves fall back without throwing', () => {
    const definition = find('crotalus-21');
    expect(parseLoadoutSelection('not json', definition)).toBeNull();
    expect(parseLoadoutSelection(null, definition)).toBeNull();
    expect(parseLoadoutSelection('{"stations":42}', definition)).toBeNull();
    const sanitized = parseLoadoutSelection(JSON.stringify({
      version: 2,
      aircraftKey: 'someone-else',
      stations: { 'wing-1': 'no-such-store', 'wing-2': 'targeting-pod', 'pod-1': 'ew-pod', 'nope-1': 'bolide88' },
      cannonRounds: 99999,
      chaff: -5,
      flare: 'x',
      activeWeaponId: 'bolide88',
    }), definition)!;
    expect(sanitized.stations['wing-1']).toBeNull();
    expect(sanitized.stations['wing-2']).toBeNull(); // targeting pod cannot go on the wing
    expect(sanitized.stations['pod-1']).toBe('ew-pod');
    expect(sanitized.cannonRounds).toBe(getCannonDefinition(definition.key).ammoCapacity);
    expect(sanitized.chaff).toBe(0);
    expect(sanitized.activeWeaponId).toBeNull();
  });

  it('loads v2 saves per aircraft, migrates legacy saves, else uses the preset', () => {
    const definition = find('accipiter-16');
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null };

    expect(loadLoadoutSelection(definition, storage).source).toBe('default');
    expect(loadLoadoutSelection(definition, null).source).toBe('default');

    // Legacy single-equipment save, including a pre-rename weapon id.
    store.set('cfs.equipment', 'meteor88');
    store.set('cfs.loadout.mount', 'wing');
    store.set('cfs.loadout.count', '3');
    const migrated = loadLoadoutSelection(definition, storage);
    expect(migrated.source).toBe('legacy');
    expect(summarizeLoadout(definition, migrated.selection).weaponCounts).toEqual({ bolide88: 3 });
    expect(summarizeLoadout(definition, migrated.selection).ok).toBe(true);

    // A v2 save for this aircraft wins over the legacy keys.
    const saved = clearedLoadout(definition);
    saved.stations['wing-1'] = 'thornsting05';
    saved.activeWeaponId = 'thornsting05';
    store.set(loadoutStorageKey(definition.key), serializeLoadoutSelection(saved));
    const loaded = loadLoadoutSelection(definition, storage);
    expect(loaded.source).toBe('saved');
    expect(loaded.selection.stations['wing-1']).toBe('thornsting05');

    // Corrupt v2 + no legacy equipment -> preset, no crash.
    store.set(loadoutStorageKey(definition.key), '{broken');
    store.delete('cfs.equipment');
    expect(loadLoadoutSelection(definition, storage).source).toBe('default');
  });

  it('legacy migration caps copies at what legally fits', () => {
    const pelagia = find('pelagia-9'); // 2 wing stations, capacity 4
    const selection = migrateLegacyLoadout(pelagia, { equipment: 'maelstrom33', mount: 'pod', count: '6' });
    const summary = summarizeLoadout(pelagia, selection);
    expect(summary.ok).toBe(true);
    expect(summary.weaponCounts.maelstrom33).toBe(1); // 3 units each, capacity 4
    expect(migrateLegacyLoadout(pelagia, { equipment: 'bogus' }).stations)
      .toEqual(defaultLoadout(pelagia).stations);
  });
});
