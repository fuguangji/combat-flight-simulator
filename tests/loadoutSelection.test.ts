import { describe, expect, it } from 'vitest';
import { aircraftRegistry, PHYSICS_KEYS } from '../src/aircraft/registry';
import {
  STORE_CATALOG, aircraftKeysForStore, clearedLoadout,
  compatibleStationsForStore, defaultLoadout, loadLoadoutSelection,
  loadoutStorageKey, migrateLegacyLoadout, parseLoadoutSelection,
  physicsOverridesForLoadout, serializeLoadoutSelection, stationsFor,
  storeRestrictionNote, storeStationProblem, summarizeLoadout,
  unmountableStoresFor, type LoadoutSelection,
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
    // Bay limit is 500 kg: Emberwing-54 (465) and Stormlance-66 (360) fit
    // internally, heavy glide / anti-ship weapons do not.
    expect(storeStationProblem(umbra, bay, 'emberwing54')).toBeNull();
    expect(storeStationProblem(umbra, bay, 'stormlance66')).toBeNull();
    expect(storeStationProblem(umbra, bay, 'anvilfall20')).toBeTruthy();
    expect(storeStationProblem(umbra, bay, 'maelstrom33')).toBeTruthy(); // anti-ship, external only
    expect(storeStationProblem(umbra, bay, 'bolide88')).toBeNull();
    expect(storeStationProblem(umbra, bay, 'ew-pod')).toBeTruthy();
    // Stealth beast mode: inner wing stations take external heavy stores,
    // outer stations stay light air-to-air, Astraea-1 still does not fit.
    const umbraInner = stationsFor(umbra).find((s) => s.kind === 'wing-inner')!;
    const umbraOuter = stationsFor(umbra).find((s) => s.kind === 'wing-outer')!;
    expect(storeStationProblem(umbra, umbraInner, 'maelstrom33')).toBeNull();
    expect(storeStationProblem(umbra, umbraInner, 'anvilfall20')).toBeNull();
    expect(storeStationProblem(umbra, umbraInner, 'astraea01')).toBeTruthy();
    expect(storeStationProblem(umbra, umbraOuter, 'emberfall09')).toBeTruthy();
    expect(storeStationProblem(umbra, umbraOuter, 'emberwing54')).toBeTruthy(); // 465 > 300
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
    const selection = defaultLoadout(pallas); // astraea(4) + bolide(1) + stellarine(1) = 6 units
    selection.stations['wing-4'] = 'astraea01'; // +4 = 10 units > wing capacity 8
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
    expect(summary.weaponCounts.maelstrom33).toBe(2); // 2 units each, capacity 4
    expect(migrateLegacyLoadout(pelagia, { equipment: 'bogus' }).stations)
      .toEqual(defaultLoadout(pelagia).stations);
  });
});

describe('aircraft x missile compatibility matrix', () => {
  const definitions = aircraftRegistry.list();
  const weapons = Object.values(STORE_CATALOG).filter((s) => s.kind === 'weapon');

  it('no orphan missile: every weapon legally single-mounts on at least 4 airframes', () => {
    expect(weapons).toHaveLength(10);
    for (const weapon of weapons) {
      const keys = aircraftKeysForStore(weapon.id, definitions);
      expect(keys.length, weapon.id).toBeGreaterThanOrEqual(4);
    }
    // Exact carrier counts after the batch-A loosening (regression guard):
    // only the heavy glide weapons stay restricted, to heavy airframes.
    expect(aircraftKeysForStore('astraea01', definitions)).toHaveLength(10);
    expect(aircraftKeysForStore('anvilfall20', definitions)).toHaveLength(14);
    for (const weapon of weapons) {
      if (weapon.id === 'astraea01' || weapon.id === 'anvilfall20') continue;
      expect(aircraftKeysForStore(weapon.id, definitions), weapon.id).toHaveLength(16);
    }
  });

  it('every airframe can legally mount at least one missile (in fact at least 8 of 10)', () => {
    for (const definition of definitions) {
      const mountable = weapons.filter(
        (w) => compatibleStationsForStore(definition, w.id).length > 0);
      expect(mountable.length, definition.key).toBeGreaterThanOrEqual(8);
    }
  });

  it('compatibleStationsForStore means cleared + one store + full cannon/cm is flyable', () => {
    for (const definition of definitions) {
      for (const weapon of weapons) {
        for (const station of compatibleStationsForStore(definition, weapon.id)) {
          const selection = clearedLoadout(definition);
          selection.stations[station.id] = weapon.id;
          expect(summarizeLoadout(definition, selection).ok,
            `${definition.key}/${weapon.id}/${station.id}`).toBe(true);
        }
      }
    }
    // Light fighters still cannot take the heavy glide weapons.
    expect(compatibleStationsForStore(find('crotalus-21'), 'astraea01')).toEqual([]);
    expect(compatibleStationsForStore(find('accipiter-16'), 'anvilfall20')).toEqual([]);
    // Stealth pair: Emberwing-54 fits the bay, Astraea-1 fits nowhere.
    const umbraBay = compatibleStationsForStore(find('umbra-35'), 'emberwing54');
    expect(umbraBay.some((s) => s.kind === 'internal')).toBe(true);
    expect(compatibleStationsForStore(find('aquila-22'), 'astraea01')).toEqual([]);
    expect(compatibleStationsForStore(find('umbra-35'), 'no-such-store')).toEqual([]);
  });

  it('unmountable stores and restriction notes name the alternative airframes', () => {
    expect(unmountableStoresFor(find('crotalus-21')).map((s) => s.id).sort())
      .toEqual(['anvilfall20', 'astraea01']);
    expect(unmountableStoresFor(find('umbra-35')).map((s) => s.id)).toEqual(['astraea01']);
    expect(unmountableStoresFor(find('acantha-15'))).toEqual([]);

    const note = storeRestrictionNote('astraea01', definitions);
    expect(note).toContain('超重型彈');
    expect(note).toContain('13,000');
    expect(note).toContain('可掛機型（10）');
    expect(note).toContain(find('pallas-s').displayName);
    expect(note).not.toContain(find('crotalus-21').displayName);
    expect(storeRestrictionNote('emberwing54', definitions)).toContain('可掛機型（16）');
    expect(storeRestrictionNote('bogus', definitions)).toContain('未知裝備');
  });

  it('old v2 saves stay legal and unchanged under the loosened rules', () => {
    // A save written before batch A (preset stations only) parses identically.
    for (const definition of definitions) {
      const preset = defaultLoadout(definition);
      expect(parseLoadoutSelection(serializeLoadoutSelection(preset), definition),
        definition.key).toEqual(preset);
    }
    // Hand-written old-format save: stations, counts and active weapon kept.
    const crotalus = find('crotalus-21');
    const parsed = parseLoadoutSelection(JSON.stringify({
      version: 2,
      aircraftKey: 'crotalus-21',
      stations: { 'wing-1': 'stellarine17', 'wing-2': 'bolide88', 'wing-3': 'bolide88', 'wing-4': 'stellarine17', 'pod-1': 'ew-pod' },
      cannonRounds: 400, chaff: 30, flare: 30, activeWeaponId: 'bolide88',
    }), crotalus)!;
    expect(parsed.stations['wing-2']).toBe('bolide88');
    expect(parsed.activeWeaponId).toBe('bolide88');
    expect(summarizeLoadout(crotalus, parsed).ok).toBe(true);
    // Newly-legal carriage (Emberwing-54 in the bay) is kept, not dropped.
    const umbra = find('umbra-35');
    const baySave = parseLoadoutSelection(JSON.stringify({
      version: 2, aircraftKey: 'umbra-35',
      stations: { 'internal-1': 'emberwing54' },
      cannonRounds: 100, chaff: 10, flare: 10, activeWeaponId: 'emberwing54',
    }), umbra)!;
    expect(baySave.stations['internal-1']).toBe('emberwing54');
    expect(summarizeLoadout(umbra, baySave).ok).toBe(true);
  });
});
