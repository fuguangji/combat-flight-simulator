import type { AircraftDefinition, PhysicsOverrides } from './registry';
import { mergePhysicsOverrides } from './registry';
import { POD_CATALOG, resolveAircraftEffects, validatePodLoadout, type PodDefinition } from './pods';
import { getAircraftTraits } from './traits';
import { getCannonDefinition } from '../combat/cannonCatalog';
import { resolveWeaponId } from '../combat/missileCatalog';
import weaponCatalog from '../combat/weapons.json';

/**
 * Per-station loadout selection (Phase B): the single source of truth for what
 * the player carries. The loadout page edits a `LoadoutSelection`; the flight
 * layer reads the same object (missile counts, pods, cannon rounds,
 * countermeasures) and the physics layer folds its mass / drag / fuel into
 * `PhysicsOverrides`. There is no second equipment state.
 *
 * Stations are derived from the airframe's existing loadout rules
 * (`definition.loadout.wing/pod` slot limits and capacity units) plus an
 * internal bay for the two stealth airframes. Weight limits come from the
 * spec table: stores + cannon ammunition + countermeasures must fit the net
 * payload (`specs.payloadKg`) and empty + full internal fuel + payload must
 * fit MTOW (`specs.mtowKg`).
 */

export type WeaponCategory = 'air-to-air' | 'air-to-ground' | 'anti-ship';
export type StationKind = 'internal' | 'wing-inner' | 'wing-mid' | 'wing-outer' | 'pod';

export interface StoreDefinition {
  id: string;
  name: string;
  kind: 'weapon' | 'pod';
  /** Weapon category, or 'pod' for external pods / drop tanks. */
  category: WeaponCategory | 'pod';
  /** Carried mass, kg. Drop tanks include their fuel. */
  massKg: number;
  /** Capacity units consumed on the station group (wing or pod). */
  capacityUnits: number;
  /** Parasite drag added to cd0 while carried externally (0 in the bay). */
  dragCd0: number;
  color: string;
  description: string;
}

const weaponCategory = (category: string): WeaponCategory =>
  category.includes('AIR-TO-AIR') ? 'air-to-air'
    : category.includes('空對艦') || category.includes('SURFACE') ? 'anti-ship'
      : 'air-to-ground';

/**
 * Capacity units for a missile: one unit per started 400 kg. (Was 250 kg,
 * which made a 1,350 kg store cost 6 of a typical 8-unit wing capacity, so
 * swapping it into a preset almost always tripped the capacity limit and
 * blocked takeoff even on airframes structurally cleared for it.)
 */
export const weaponCapacityUnits = (massKg: number): number => Math.max(1, Math.ceil(massKg / 400));

/** External-store drag estimate from store mass (game tuning, labelled as estimate in UI). */
export const weaponDragCd0 = (massKg: number): number => 0.0015 + massKg / 100_000;

const POD_COLORS: Record<string, string> = {
  'ew-pod': '#b6a1ff',
  'targeting-pod': '#7de7d2',
  'recon-pod': '#65d9e8',
  'drop-tank': '#a8ffc9',
  'datalink-pod': '#ffd28a',
};

export const STORE_CATALOG: Readonly<Record<string, StoreDefinition>> = Object.fromEntries([
  ...weaponCatalog.map((weapon): [string, StoreDefinition] => [weapon.id, {
    id: weapon.id,
    name: weapon.name,
    kind: 'weapon',
    category: weaponCategory(weapon.category),
    massKg: weapon.massKg,
    capacityUnits: weaponCapacityUnits(weapon.massKg),
    dragCd0: weaponDragCd0(weapon.massKg),
    color: weapon.color,
    description: `${weapon.category} · ${weapon.role} · ${weapon.massKg} kg`,
  }]),
  ...Object.values(POD_CATALOG).map((pod: PodDefinition): [string, StoreDefinition] => [pod.id, {
    id: pod.id,
    name: pod.name,
    kind: 'pod',
    category: 'pod',
    massKg: pod.massKg + pod.effects.fuelKg,
    capacityUnits: pod.capacityUnits,
    dragCd0: pod.dragCd0,
    color: POD_COLORS[pod.id] ?? '#9fc5ab',
    description: pod.description,
  }]),
]);

export function getStoreDefinition(id: string): StoreDefinition | undefined {
  return STORE_CATALOG[id];
}

export interface LoadoutStation {
  id: string;
  label: string;
  kind: StationKind;
  maxMassKg: number;
  /** Weapon categories this station may carry (pods are checked separately). */
  allowedCategories: readonly WeaponCategory[];
  /** Whether a pod whose mount types include this station group fits here. */
  acceptsPods: boolean;
}

/** Internal-bay slots for the stealth airframes. */
export const INTERNAL_BAY_SLOTS: Readonly<Record<string, number>> = {
  'umbra-35': 4,
  'aquila-22': 6,
};

/**
 * Internal-bay station limit, kg. 500 kg (roughly a 1,000 lb-class weapon per
 * bay station) so the 465 kg Emberwing-54 and the 360 kg Stormlance-66 fit
 * internally; anti-ship / heavy glide weapons still need external carriage.
 */
export const INTERNAL_BAY_MAX_MASS_KG = 500;

/** Heavy-store structural gates: store mass -> minimum airframe empty mass. */
export const HEAVY_STORE_MASS_KG = 900;
export const HEAVY_STORE_MIN_EMPTY_MASS_KG = 11_000;
export const SUPER_HEAVY_STORE_MASS_KG = 1300;
export const SUPER_HEAVY_STORE_MIN_EMPTY_MASS_KG = 13_000;

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));

/** Stations for one airframe, in display order: bay, wing left→right, pods. */
export function stationsFor(definition: AircraftDefinition): LoadoutStation[] {
  const traits = getAircraftTraits(definition.key);
  const stations: LoadoutStation[] = [];
  const baySlots = INTERNAL_BAY_SLOTS[definition.key] ?? 0;
  for (let i = 0; i < baySlots; i++) {
    stations.push({
      id: `internal-${i + 1}`,
      label: `內彈艙 ${i + 1}`,
      kind: 'internal',
      maxMassKg: INTERNAL_BAY_MAX_MASS_KG,
      allowedCategories: ['air-to-air', 'air-to-ground'],
      acceptsPods: false,
    });
  }

  const wing = definition.loadout.wing;
  if (wing.enabled && wing.slotLimit > 0) {
    const payload = definition.specs.payloadKg;
    // Stealth airframes: the bay is the primary carriage, but the inner wing
    // stations accept external "beast mode" stores up to 1,000 kg of any
    // category (drag applies; the outer stations stay light air-to-air).
    // Without this, anti-ship / heavy air-to-ground weapons could not be
    // carried by the stealth pair at all.
    const innerMax = traits.stealth ? 1000 : clamp(Math.round(payload * 0.2), 1600, 2600) // floor fits a full drop tank;
    const midMax = traits.stealth ? 500 : clamp(Math.round(payload * 0.1), 450, 1200);
    const layouts: Record<number, Array<{ kind: StationKind; label: string; maxMassKg: number }>> = {
      2: [
        { kind: 'wing-inner', label: '左翼掛點', maxMassKg: innerMax },
        { kind: 'wing-inner', label: '右翼掛點', maxMassKg: innerMax },
      ],
      4: [
        { kind: 'wing-outer', label: '左翼外側', maxMassKg: 300 },
        { kind: 'wing-inner', label: '左翼內側', maxMassKg: innerMax },
        { kind: 'wing-inner', label: '右翼內側', maxMassKg: innerMax },
        { kind: 'wing-outer', label: '右翼外側', maxMassKg: 300 },
      ],
      6: [
        { kind: 'wing-outer', label: '左翼外側', maxMassKg: 300 },
        { kind: 'wing-mid', label: '左翼中段', maxMassKg: midMax },
        { kind: 'wing-inner', label: '左翼內側', maxMassKg: innerMax },
        { kind: 'wing-inner', label: '右翼內側', maxMassKg: innerMax },
        { kind: 'wing-mid', label: '右翼中段', maxMassKg: midMax },
        { kind: 'wing-outer', label: '右翼外側', maxMassKg: 300 },
      ],
    };
    const layout = layouts[wing.slotLimit] ?? Array.from({ length: wing.slotLimit }, (_, i) => ({
      kind: 'wing-inner' as StationKind,
      label: `翼下掛點 ${i + 1}`,
      maxMassKg: innerMax,
    }));
    layout.forEach((entry, i) => {
      stations.push({
        id: `wing-${i + 1}`,
        label: entry.label,
        kind: entry.kind,
        maxMassKg: entry.maxMassKg,
        allowedCategories: entry.kind === 'wing-outer'
          ? ['air-to-air']
          : ['air-to-air', 'air-to-ground', 'anti-ship'],
        acceptsPods: true,
      });
    });
  }

  const pod = definition.loadout.pod;
  if (pod.enabled) {
    for (let i = 0; i < pod.slotLimit; i++) {
      stations.push({
        id: `pod-${i + 1}`,
        label: `莢艙掛點 ${i + 1}`,
        kind: 'pod',
        maxMassKg: 2000,
        allowedCategories: [],
        acceptsPods: true,
      });
    }
  }
  return stations;
}

/**
 * Why a store cannot go on a station, or null when it fits. Heavy stores
 * additionally need a structurally heavy airframe, so a light fighter cannot
 * hang a 1,350 kg glide weapon on a nominally strong pylon: >= 900 kg needs
 * empty mass >= 11,000 kg, >= 1,300 kg needs >= 13,000 kg (Tornado / Hornet
 * class and up; the two light fighters stay excluded from both).
 */
export function storeStationProblem(
  definition: AircraftDefinition,
  station: LoadoutStation,
  storeId: string,
): string | null {
  const store = STORE_CATALOG[storeId];
  if (!store) return `未知裝備 ${storeId}`;
  if (store.kind === 'pod') {
    const pod = POD_CATALOG[storeId]!;
    if (!station.acceptsPods) return '內彈艙不能掛莢艙';
    const mount = station.kind === 'pod' ? 'pod' : 'wing';
    if (!pod.mountTypes.includes(mount)) return mount === 'pod' ? '此莢艙只能掛翼下' : '此莢艙只能掛莢艙掛點';
    if (pod.compatibleKeys.length > 0 && !pod.compatibleKeys.includes(definition.key)) return '與此機型不相容';
  } else {
    if (station.kind === 'pod') return '莢艙掛點只能掛莢艙／副油箱';
    if (!station.allowedCategories.includes(store.category as WeaponCategory)) {
      return store.category === 'air-to-air' ? '此掛點不支援空對空' : '此掛點僅限空對空';
    }
    if (store.massKg >= HEAVY_STORE_MASS_KG && definition.specs.emptyMassKg < HEAVY_STORE_MIN_EMPTY_MASS_KG) {
      return `機體結構不支援重型掛載（需空重 ≥${HEAVY_STORE_MIN_EMPTY_MASS_KG.toLocaleString('en-US')} kg）`;
    }
    if (store.massKg >= SUPER_HEAVY_STORE_MASS_KG && definition.specs.emptyMassKg < SUPER_HEAVY_STORE_MIN_EMPTY_MASS_KG) {
      return `機體結構不支援超重型掛載（需空重 ≥${SUPER_HEAVY_STORE_MIN_EMPTY_MASS_KG.toLocaleString('en-US')} kg）`;
    }
  }
  if (store.massKg > station.maxMassKg) return `超過掛點上限 ${station.maxMassKg} kg`;
  return null;
}

export interface LoadoutSelection {
  version: 2;
  aircraftKey: string;
  /** stationId -> storeId (weapon or pod), null = empty. */
  stations: Record<string, string | null>;
  cannonRounds: number;
  chaff: number;
  flare: number;
  /** Weapon fired first / currently selected; null when no missile is loaded. */
  activeWeaponId: string | null;
}

export interface LoadoutSummary {
  ok: boolean;
  problems: string[];
  weaponCounts: Record<string, number>;
  podIds: string[];
  missileCount: number;
  /** Missiles + pods (incl. drop-tank fuel) + cannon ammo + countermeasures. */
  payloadUsedKg: number;
  payloadLimitKg: number;
  overPayloadKg: number;
  emptyMassKg: number;
  fuelKg: number;
  totalMassKg: number;
  mtowKg: number;
  overMtowKg: number;
  storesMassKg: number;
  cannonAmmoMassKg: number;
  dragCd0Delta: number;
  wingCapacityUsed: number;
  wingCapacityLimit: number;
  podCapacityUsed: number;
  podCapacityLimit: number;
  /** Thrust-to-weight (afterburner / max thrust) clean vs loaded. */
  thrustToWeightClean: number;
  thrustToWeightLoaded: number;
  /** Estimated top Mach from parasite-drag growth (estimate, not a sim result). */
  estimatedMaxMachClean: number;
  estimatedMaxMachLoaded: number;
  /** Stall-speed growth factor from weight alone. */
  stallSpeedFactor: number;
  /** Rough sustained-turn / acceleration penalty from weight, percent. */
  maneuverPenaltyPct: number;
}

/** Cannon ammunition mass estimate per round, kg (calibre-cubed game estimate). */
export const cannonAmmoMassKg = (aircraftKey: string, rounds: number): number => {
  const caliber = getCannonDefinition(aircraftKey).caliberMm;
  return rounds * 0.000012 * caliber ** 3;
};

export const countermeasureMassKg = (chaff: number, flare: number): number => (chaff + flare) * 0.4;

export function summarizeLoadout(
  definition: AircraftDefinition,
  selection: LoadoutSelection,
): LoadoutSummary {
  const problems: string[] = [];
  const stations = stationsFor(definition);
  const stationById = new Map(stations.map((s) => [s.id, s]));
  const weaponCounts: Record<string, number> = {};
  const podIds: string[] = [];
  let storesMassKg = 0;
  let dragCd0Delta = 0;
  let wingCapacityUsed = 0;
  let podCapacityUsed = 0;

  for (const [stationId, storeId] of Object.entries(selection.stations)) {
    if (!storeId) continue;
    const station = stationById.get(stationId);
    if (!station) {
      problems.push(`未知掛點 ${stationId}`);
      continue;
    }
    const problem = storeStationProblem(definition, station, storeId);
    if (problem) problems.push(`${station.label}：${problem}`);
    const store = STORE_CATALOG[storeId];
    if (!store) continue;
    storesMassKg += store.massKg;
    if (station.kind !== 'internal') dragCd0Delta += store.dragCd0;
    if (station.kind.startsWith('wing')) wingCapacityUsed += store.capacityUnits;
    if (station.kind === 'pod') podCapacityUsed += store.capacityUnits;
    if (store.kind === 'weapon') weaponCounts[storeId] = (weaponCounts[storeId] ?? 0) + 1;
    else podIds.push(storeId);
  }

  const cannon = getCannonDefinition(definition.key);
  if (selection.cannonRounds > cannon.ammoCapacity) {
    problems.push(`機炮彈藥 ${selection.cannonRounds} 超過上限 ${cannon.ammoCapacity}`);
  }
  if (selection.cannonRounds < 0) problems.push('機炮彈藥不可為負');
  const cmLimit = definition.specs.countermeasures ?? { chaff: 60, flare: 60 };
  if (selection.chaff > cmLimit.chaff) problems.push(`干擾絲 ${selection.chaff} 超過配給 ${cmLimit.chaff}`);
  if (selection.flare > cmLimit.flare) problems.push(`熱焰彈 ${selection.flare} 超過配給 ${cmLimit.flare}`);
  if (selection.chaff < 0 || selection.flare < 0) problems.push('反制存量不可為負');

  const wingCapacityLimit = definition.loadout.wing.enabled ? definition.loadout.wing.capacity : 0;
  const podCapacityLimit = definition.loadout.pod.enabled ? definition.loadout.pod.capacity : 0;
  if (wingCapacityUsed > wingCapacityLimit) {
    problems.push(`翼下容量 ${wingCapacityUsed} 超過上限 ${wingCapacityLimit}`);
  }
  if (podCapacityUsed > podCapacityLimit) {
    problems.push(`莢艙容量 ${podCapacityUsed} 超過上限 ${podCapacityLimit}`);
  }
  const podValidation = validatePodLoadout(definition, podIds);
  if (!podValidation.ok) problems.push(...podValidation.problems);

  const ammoMassKg = cannonAmmoMassKg(definition.key, Math.max(0, selection.cannonRounds));
  const payloadUsedKg = storesMassKg + ammoMassKg
    + countermeasureMassKg(Math.max(0, selection.chaff), Math.max(0, selection.flare));
  const payloadLimitKg = definition.specs.payloadKg;
  const overPayloadKg = Math.max(0, payloadUsedKg - payloadLimitKg);
  if (overPayloadKg > 0) problems.push(`超過淨負載 ${Math.round(overPayloadKg)} kg`);
  const totalMassKg = definition.specs.emptyMassKg + definition.specs.fuelKg + payloadUsedKg;
  const overMtowKg = Math.max(0, totalMassKg - definition.specs.mtowKg);
  if (overMtowKg > 0) problems.push(`超過最大起飛重量 ${Math.round(overMtowKg)} kg`);

  const cleanMassKg = definition.specs.emptyMassKg + definition.specs.fuelKg;
  const thrustN = Math.max(
    Number(definition.physics.ab_thrust_sl) || 0,
    Number(definition.physics.max_thrust_sl) || 0,
    definition.specs.thrustKN * 1000,
  );
  const cd0 = Number(definition.physics.cd0) || 0.022;
  return {
    ok: problems.length === 0,
    problems,
    weaponCounts,
    podIds,
    missileCount: Object.values(weaponCounts).reduce((a, b) => a + b, 0),
    payloadUsedKg,
    payloadLimitKg,
    overPayloadKg,
    emptyMassKg: definition.specs.emptyMassKg,
    fuelKg: definition.specs.fuelKg,
    totalMassKg,
    mtowKg: definition.specs.mtowKg,
    overMtowKg,
    storesMassKg,
    cannonAmmoMassKg: ammoMassKg,
    dragCd0Delta,
    wingCapacityUsed,
    wingCapacityLimit,
    podCapacityUsed,
    podCapacityLimit,
    thrustToWeightClean: thrustN / (cleanMassKg * 9.81),
    thrustToWeightLoaded: thrustN / (totalMassKg * 9.81),
    estimatedMaxMachClean: definition.maxMach,
    estimatedMaxMachLoaded: definition.maxMach * Math.sqrt(cd0 / (cd0 + dragCd0Delta)),
    stallSpeedFactor: Math.sqrt(totalMassKg / cleanMassKg),
    maneuverPenaltyPct: (1 - cleanMassKg / totalMassKg) * 100,
  };
}

/**
 * Physics overrides for a selection: trait + pod effects from Phase A, plus
 * missile / ammunition / countermeasure mass and external-store drag.
 * Pod structure mass and drop-tank fuel already ride in
 * `resolveAircraftEffects`, so they are not counted twice here.
 */
export function physicsOverridesForLoadout(
  definition: AircraftDefinition,
  selection: LoadoutSelection,
): PhysicsOverrides {
  const summary = summarizeLoadout(definition, selection);
  const effects = resolveAircraftEffects(definition.key, summary.podIds);
  const podMassAndFuelKg = summary.podIds.reduce(
    (sum, id) => sum + (STORE_CATALOG[id]?.massKg ?? 0), 0);
  const nonPodPayloadKg = summary.payloadUsedKg - podMassAndFuelKg;
  const podDragCd0 = summary.podIds.reduce(
    (sum, id) => sum + (POD_CATALOG[id]?.dragCd0 ?? 0), 0);
  return mergePhysicsOverrides(effects.physicsOverrides, {
    massKgDelta: nonPodPayloadKg,
    cd0Delta: Math.max(0, summary.dragCd0Delta - podDragCd0),
  });
}

interface PresetSpec {
  internal?: string[];
  /** Wing stores left→right, matching `stationsFor` wing order. */
  wing?: (string | null)[];
  pods?: (string | null)[];
}

/** Role presets: air-superiority = air-to-air, strike = air-to-ground first. */
const PRESETS: Readonly<Record<string, PresetSpec>> = {
  'umbra-35': { internal: ['stellarine17', 'rimefang12', 'rimefang12', 'stellarine17'] },
  'aquila-22': { internal: ['stellarine17', 'bolide88', 'rimefang12', 'rimefang12', 'bolide88', 'stellarine17'] },
  'crotalus-21': { wing: ['stellarine17', 'bolide88', 'bolide88', 'stellarine17'], pods: ['ew-pod'] },
  'accipiter-16': { wing: ['stellarine17', 'rimefang12', 'rimefang12', 'stellarine17'] },
  'sirocco-8': { wing: ['thornsting05', 'bolide88', 'rimefang12', 'thornsting05'] },
  'borealis-7': { wing: ['bolide88', 'emberwing54', 'emberwing54', 'bolide88'], pods: ['recon-pod', 'ew-pod'] },
  'pelagia-9': { wing: ['maelstrom33', 'stellarine17'] },
  'vespa-18': { wing: ['stellarine17', 'maelstrom33', 'emberfall09', 'stellarine17'], pods: ['targeting-pod', 'drop-tank'] },
  'acantha-15': {
    wing: ['stellarine17', 'stormlance66', 'maelstrom33', 'emberfall09', 'emberfall09', 'bolide88'],
    pods: ['targeting-pod', 'drop-tank'],
  },
  'bastion-99': {
    wing: ['stellarine17', 'anvilfall20', 'maelstrom33', 'stormlance66', 'emberfall09', 'stellarine17'],
    pods: ['targeting-pod', 'ew-pod'],
  },
  'foehn-4': { wing: ['stellarine17', 'stormlance66', 'emberfall09', 'emberfall09'], pods: ['targeting-pod', 'ew-pod'] },
  'brontide-97': {
    wing: ['stellarine17', 'emberfall09', 'anvilfall20', 'emberfall09', 'emberfall09', 'stellarine17'],
    pods: ['targeting-pod', 'ew-pod'],
  },
  'helios-keep-37': {
    wing: ['stellarine17', 'anvilfall20', 'maelstrom33', 'stormlance66', 'emberfall09', 'stellarine17'],
    pods: ['targeting-pod', 'ew-pod'],
  },
  'revenant-3': { wing: ['stormlance66', 'stellarine17'], pods: ['recon-pod', 'targeting-pod'] },
  'noctua-12': { wing: ['stellarine17', 'stormlance66', 'bolide88', 'bolide88'], pods: ['recon-pod', 'ew-pod'] },
  'pallas-s': { wing: ['stellarine17', 'astraea01', 'bolide88', null] },
};

function emptySelection(definition: AircraftDefinition): LoadoutSelection {
  const cm = definition.specs.countermeasures ?? { chaff: 60, flare: 60 };
  return {
    version: 2,
    aircraftKey: definition.key,
    stations: Object.fromEntries(stationsFor(definition).map((s) => [s.id, null])),
    cannonRounds: getCannonDefinition(definition.key).ammoCapacity,
    chaff: cm.chaff,
    flare: cm.flare,
    activeWeaponId: null,
  };
}

const firstLoadedWeapon = (selection: LoadoutSelection): string | null => {
  for (const storeId of Object.values(selection.stations)) {
    if (storeId && STORE_CATALOG[storeId]?.kind === 'weapon') return storeId;
  }
  return null;
};

/** Default role preset for an airframe; guaranteed legal (covered by tests). */
export function defaultLoadout(definition: AircraftDefinition): LoadoutSelection {
  const selection = emptySelection(definition);
  const stations = stationsFor(definition);
  const preset = PRESETS[definition.key];
  const assign = (kind: StationKind, storeIds: readonly (string | null)[] | undefined): void => {
    const targets = stations.filter((s) => s.kind === kind || (kind === 'wing-inner' && s.kind.startsWith('wing')));
    storeIds?.forEach((storeId, i) => {
      const station = targets[i];
      if (station && storeId && !storeStationProblem(definition, station, storeId)) {
        selection.stations[station.id] = storeId;
      }
    });
  };
  if (preset) {
    assign('internal', preset.internal);
    assign('wing-inner', preset.wing);
    assign('pod', preset.pods);
  } else {
    // Generic fallback by role keywords.
    const strike = /攻擊|轟炸|密接|突防/.test(definition.role);
    const wingStores = stations.filter((s) => s.kind.startsWith('wing'))
      .map((s) => (s.kind === 'wing-outer' ? 'stellarine17' : strike ? 'emberfall09' : 'bolide88'));
    assign('wing-inner', wingStores);
    assign('internal', stations.filter((s) => s.kind === 'internal').map(() => 'stellarine17'));
  }
  selection.activeWeaponId = firstLoadedWeapon(selection);
  return selection;
}

/** Clean aircraft: no stores, full cannon and countermeasures. */
export function clearedLoadout(definition: AircraftDefinition): LoadoutSelection {
  return emptySelection(definition);
}

// ---------------------------------------------------------------------------
// Compatibility audit API (loadout page hints + matrix tests)
// ---------------------------------------------------------------------------

/**
 * Stations where this store can legally be carried on its own: cleared
 * loadout + this one store, full cannon ammunition and countermeasures, and
 * the whole summary (station rules, capacity, payload, MTOW) is legal.
 * Empty means the store cannot be mounted on this airframe at all.
 */
export function compatibleStationsForStore(
  definition: AircraftDefinition,
  storeId: string,
): LoadoutStation[] {
  if (!STORE_CATALOG[storeId]) return [];
  return stationsFor(definition).filter((station) => {
    if (storeStationProblem(definition, station, storeId)) return false;
    const selection = clearedLoadout(definition);
    selection.stations[station.id] = storeId;
    return summarizeLoadout(definition, selection).ok;
  });
}

/** Keys of the airframes that can legally carry this store (single mount). */
export function aircraftKeysForStore(
  storeId: string,
  definitions: readonly AircraftDefinition[],
): string[] {
  return definitions
    .filter((definition) => compatibleStationsForStore(definition, storeId).length > 0)
    .map((definition) => definition.key);
}

/** Weapon stores this airframe cannot mount on any station. */
export function unmountableStoresFor(
  definition: AircraftDefinition,
): StoreDefinition[] {
  return Object.values(STORE_CATALOG).filter(
    (store) => store.kind === 'weapon'
      && compatibleStationsForStore(definition, store.id).length === 0,
  );
}

/**
 * Traditional-Chinese restriction note for one store, naming the airframes
 * that can carry it. The loadout page shows this for stores the current
 * airframe cannot mount, so a disabled option never reads as a dead end.
 */
export function storeRestrictionNote(
  storeId: string,
  definitions: readonly AircraftDefinition[],
): string {
  const store = STORE_CATALOG[storeId];
  if (!store) return `未知裝備 ${storeId}`;
  const mass = `${store.massKg.toLocaleString('en-US')} kg`;
  let restriction: string;
  if (store.kind === 'pod') {
    restriction = '莢艙／副油箱，限莢艙掛點或相容的翼下掛點';
  } else if (store.massKg >= SUPER_HEAVY_STORE_MASS_KG) {
    restriction = `超重型彈，限空重 ≥${SUPER_HEAVY_STORE_MIN_EMPTY_MASS_KG.toLocaleString('en-US')} kg 機型的翼下內側掛點`;
  } else if (store.massKg >= HEAVY_STORE_MASS_KG) {
    restriction = `重型彈，限空重 ≥${HEAVY_STORE_MIN_EMPTY_MASS_KG.toLocaleString('en-US')} kg 機型的內側掛點`;
  } else if (store.category === 'anti-ship') {
    restriction = '反艦彈，限翼下內側／中段掛點（內彈艙與外側掛點不支援）';
  } else if (store.category === 'air-to-ground') {
    restriction = `空對地彈，限內彈艙（≤${INTERNAL_BAY_MAX_MASS_KG} kg）或翼下內側／中段掛點`;
  } else if (store.massKg > 300) {
    restriction = `重型空對空彈，限內彈艙（≤${INTERNAL_BAY_MAX_MASS_KG} kg）或翼下內側／中段掛點（外側掛點上限 300 kg）`;
  } else {
    restriction = '內彈艙與各翼下掛點皆可掛';
  }
  const carriers = aircraftKeysForStore(storeId, definitions)
    .map((key) => definitions.find((d) => d.key === key)?.displayName ?? key);
  const carrierText = carriers.length > 0
    ? `可掛機型（${carriers.length}）：${carriers.join('、')}`
    : '目前沒有機型可掛';
  return `${store.name}（${mass}）：${restriction}。${carrierText}。`;
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? clamp(Math.floor(n), min, max) : fallback;
};

/**
 * Parse + sanitize an untrusted selection (stored JSON, dataset channel).
 * Unknown / incompatible stores are dropped; over-weight selections are kept
 * so the UI can show the warning and block takeoff until fixed. Returns null
 * for anything that is not a recognisable selection object.
 */
export function parseLoadoutSelection(raw: unknown, definition: AircraftDefinition): LoadoutSelection | null {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!value || typeof value !== 'object') return null;
  const o = value as Partial<LoadoutSelection>;
  if (!o.stations || typeof o.stations !== 'object') return null;
  const selection = emptySelection(definition);
  for (const station of stationsFor(definition)) {
    const storeId = (o.stations as Record<string, unknown>)[station.id];
    if (typeof storeId === 'string' && !storeStationProblem(definition, station, storeId)) {
      selection.stations[station.id] = storeId;
    }
  }
  const cannon = getCannonDefinition(definition.key);
  const cm = definition.specs.countermeasures ?? { chaff: 60, flare: 60 };
  selection.cannonRounds = clampInt(o.cannonRounds, 0, cannon.ammoCapacity, cannon.ammoCapacity);
  selection.chaff = clampInt(o.chaff, 0, cm.chaff, cm.chaff);
  selection.flare = clampInt(o.flare, 0, cm.flare, cm.flare);
  const active = typeof o.activeWeaponId === 'string' ? resolveWeaponId(o.activeWeaponId) : null;
  selection.activeWeaponId = active && Object.values(selection.stations).includes(active)
    ? active
    : firstLoadedWeapon(selection);
  return selection;
}

export const serializeLoadoutSelection = (selection: LoadoutSelection): string => JSON.stringify(selection);

export const loadoutStorageKey = (aircraftKey: string): string => `cfs.loadout.v2.${aircraftKey}`;

/** Legacy single-equipment save keys (pre-Phase-B), read only for migration. */
export const LEGACY_LOADOUT_KEYS = {
  equipment: 'cfs.equipment',
  mount: 'cfs.loadout.mount',
  count: 'cfs.loadout.count',
} as const;

/**
 * Migrate the old save (one equipment type + mount + count) into stations:
 * copies of the old weapon go on compatible stations while the result stays
 * legal. The old mount choice has no station equivalent for weapons (pod
 * stations now carry pods only), so it is ignored.
 */
export function migrateLegacyLoadout(
  definition: AircraftDefinition,
  legacy: { equipment?: string | null; mount?: string | null; count?: string | number | null },
): LoadoutSelection {
  const selection = emptySelection(definition);
  const weaponId = legacy.equipment ? resolveWeaponId(legacy.equipment) : '';
  if (!STORE_CATALOG[weaponId] || STORE_CATALOG[weaponId].kind !== 'weapon') {
    return defaultLoadout(definition);
  }
  const count = clampInt(legacy.count, 1, 12, 2);
  const stations = stationsFor(definition)
    .filter((s) => !storeStationProblem(definition, s, weaponId))
    .sort((a, b) => b.maxMassKg - a.maxMassKg);
  let placed = 0;
  for (const station of stations) {
    if (placed >= count) break;
    selection.stations[station.id] = weaponId;
    if (!summarizeLoadout(definition, selection).ok) {
      selection.stations[station.id] = null;
      continue;
    }
    placed++;
  }
  if (placed === 0) return defaultLoadout(definition);
  selection.activeWeaponId = weaponId;
  return selection;
}

export interface LoadoutStorage {
  getItem(key: string): string | null;
}

export type LoadoutSource = 'saved' | 'legacy' | 'default';

/** Load a selection: v2 save → legacy migration → role preset. Never throws. */
export function loadLoadoutSelection(
  definition: AircraftDefinition,
  storage: LoadoutStorage | null,
): { selection: LoadoutSelection; source: LoadoutSource } {
  if (storage) {
    try {
      const saved = parseLoadoutSelection(storage.getItem(loadoutStorageKey(definition.key)), definition);
      if (saved) return { selection: saved, source: 'saved' };
      const equipment = storage.getItem(LEGACY_LOADOUT_KEYS.equipment);
      if (equipment) {
        return {
          selection: migrateLegacyLoadout(definition, {
            equipment,
            mount: storage.getItem(LEGACY_LOADOUT_KEYS.mount),
            count: storage.getItem(LEGACY_LOADOUT_KEYS.count),
          }),
          source: 'legacy',
        };
      }
    } catch {
      /* storage blocked: fall through to the preset */
    }
  }
  return { selection: defaultLoadout(definition), source: 'default' };
}
