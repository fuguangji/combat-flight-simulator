import type { AircraftDefinition, PhysicsOverrides } from './registry';
import { mergePhysicsOverrides } from './registry';
import {
  enemyRadarLockRangeFactor, getAircraftTraits, ownIrLockRangeFactor, ownRadarRangeFactor,
  radarBreakLockBonus, traitPhysicsOverrides,
} from './traits';

/**
 * Pod / external-store system (Phase A): catalogue, compatibility and the
 * aggregated effect model. Effects are read by the combat layer:
 *
 * - EW pod: enemy radar lock range shrinks and radar missiles break lock /
 *   accept chaff more readily (simulation seduction + hostile launch range).
 * - Targeting pod: air-to-ground lock range and missile accuracy improve
 *   (launch envelope + terminal guidance gain in the combat sim).
 * - Recon / sensor pod: own radar range grows (radar publish + lock checks).
 * - Drop tank: extra fuel in the physics scalars, at mass + drag cost.
 * - Datalink pod: wingman lock sharing + missile midcourse-update gains.
 *
 * This module is the passive catalogue / aggregate. Active modes (EW power
 * levels, laser designation, recon scan, tank jettison, heat/power pools)
 * live in ./podSystems.ts, whose aggregate keeps these passive numbers as
 * the standby baseline and only adds on top when a mode is driven harder.
 *
 * Built-in equivalents (Revenant-3 EW suite, Umbra-35 DAS) are folded into
 * the same aggregate so callers read one set of numbers.
 */

export type PodMountType = 'pod' | 'wing';

/** Functional family driving the active-mode state machine (podSystems.ts). */
export type PodKind = 'ew' | 'targeting' | 'recon' | 'tank' | 'datalink';

export interface PodEffects {
  /** Jamming strength 0..1 added to the airframe's built-in EW. */
  ewStrength: number;
  /** Own radar range multiplier. */
  radarRangeFactor: number;
  /** Air-to-ground lock / launch range multiplier. */
  groundLockRangeFactor: number;
  /** Air-to-ground missile accuracy multiplier (terminal guidance gain). */
  groundAccuracyFactor: number;
  /** Extra fuel, kg. */
  fuelKg: number;
  /** Wingman datalink lock-sharing range/quality multiplier (datalink pod). */
  datalinkLockShareFactor: number;
  /** Missile midcourse-update quality multiplier (datalink pod). */
  midcourseUpdateFactor: number;
  /**
   * Passive emission exposure 0..1: how attractive this store is to
   * anti-radiation seekers at standby. Active modes raise it (podSystems).
   */
  exposureFactor: number;
}

export interface PodDefinition {
  id: string;
  name: string;
  kind: PodKind;
  description: string;
  /** Active-mode summary shown in the loadout page / tutorial （繁中）. */
  activeSummary: string;
  massKg: number;
  /** Parasite drag added to cd0 while carried. */
  dragCd0: number;
  /** Loadout capacity units consumed (see AircraftLoadoutConfig). */
  capacityUnits: number;
  mountTypes: readonly PodMountType[];
  /**
   * Aircraft keys that can carry it; empty = any airframe whose loadout
   * enables a compatible mount. Stealth airframes refuse external pods that
   * would spoil their shaping unless listed.
   */
  compatibleKeys: readonly string[];
  effects: PodEffects;
}

const noEffects: PodEffects = {
  ewStrength: 0, radarRangeFactor: 1, groundLockRangeFactor: 1, groundAccuracyFactor: 1, fuelKg: 0,
  datalinkLockShareFactor: 1, midcourseUpdateFactor: 1, exposureFactor: 0,
};

export const POD_CATALOG: Readonly<Record<string, PodDefinition>> = {
  'ew-pod': {
    id: 'ew-pod',
    name: '電戰莢艙 EW Pod',
    kind: 'ew',
    description: '干擾敵雷達鎖定，提高敵雷達導彈脫鎖率。主動干擾分低/高功率：高功率干擾更強，但耗電、發熱並提高被反輻射飛彈盯上的暴露風險，過熱會強制冷卻。',
    activeSummary: '主動：待命／低功率／高功率干擾，過熱強制冷卻，暴露風險隨功率上升。',
    massKg: 420,
    dragCd0: 0.004,
    capacityUnits: 3,
    mountTypes: ['pod', 'wing'],
    compatibleKeys: [],
    effects: { ...noEffects, ewStrength: 0.55, exposureFactor: 0.05 },
  },
  'targeting-pod': {
    id: 'targeting-pod',
    name: '標定莢艙 Targeting Pod',
    kind: 'targeting',
    description: '提高對地飛彈鎖定距離與命中精度。主動功能：相機縮放檔位、地面目標鎖定與雷射照射——照射維持需視線通暢、距離與雲霧遮擋在限制內，中斷會回報原因。',
    activeSummary: '主動：相機縮放、地面鎖定、雷射照射（半主動導引需維持照射）。',
    massKg: 260,
    dragCd0: 0.003,
    capacityUnits: 2,
    mountTypes: ['pod'],
    compatibleKeys: [],
    effects: { ...noEffects, groundLockRangeFactor: 1.45, groundAccuracyFactor: 1.35 },
  },
  'recon-pod': {
    id: 'recon-pod',
    name: '偵照感測莢艙 Recon Pod',
    kind: 'recon',
    description: '擴大雷達與感測範圍，提早發現接觸點。主動掃描再擴大探測倍率並提升接觸分類等級，但耗電、發熱且暴露因子上升。',
    activeSummary: '主動：被動監聽／主動掃描，分類等級與暴露風險同步上升。',
    massKg: 380,
    dragCd0: 0.0045,
    capacityUnits: 3,
    mountTypes: ['pod', 'wing'],
    compatibleKeys: [],
    effects: { ...noEffects, radarRangeFactor: 1.5, exposureFactor: 0.02 },
  },
  'drop-tank': {
    id: 'drop-tank',
    name: '副油箱 Drop Tank',
    kind: 'tank',
    description: '增加燃油與航程，代價是重量與阻力。燃油優先消耗副油箱；可一次性拋棄以卸除重量與阻力，拋棄後不可回收、剩餘燃油一併損失。',
    activeSummary: '主動：燃油優先消耗、一次性拋棄（質量/阻力/燃油歸零）。',
    massKg: 180,
    dragCd0: 0.006,
    capacityUnits: 2,
    mountTypes: ['wing', 'pod'],
    compatibleKeys: [],
    effects: { ...noEffects, fuelKg: 1400 },
  },
  'datalink-pod': {
    id: 'datalink-pod',
    name: '資料鏈莢艙 Datalink Pod',
    kind: 'datalink',
    description: '僚機數據鏈鎖定共享與飛彈中段更新增益。主動高速鏈路再提高共享鎖定與中段更新品質，但耗電並提高暴露因子。',
    activeSummary: '主動：待命／高速數據鏈，僚機鎖定共享與飛彈中段更新增益。',
    massKg: 240,
    dragCd0: 0.003,
    capacityUnits: 2,
    mountTypes: ['pod', 'wing'],
    compatibleKeys: [],
    effects: {
      ...noEffects,
      datalinkLockShareFactor: 1.15, midcourseUpdateFactor: 1.1, exposureFactor: 0.05,
    },
  },
};

export function getPodDefinition(id: string): PodDefinition | undefined {
  return POD_CATALOG[id];
}

export interface PodLoadoutValidation {
  ok: boolean;
  problems: string[];
}

/**
 * Check a pod selection against the airframe's mount rules. Wing-capable
 * pods (EW / recon / drop tank) may overflow onto wing stations, so this is
 * an exact assignment search over pod vs wing mounts honouring each mount's
 * slot limit and capacity units, not a simple pod-slot count. Unknown or
 * airframe-incompatible ids are rejected outright.
 */
export function validatePodLoadout(
  definition: AircraftDefinition,
  podIds: readonly string[],
): PodLoadoutValidation {
  const problems: string[] = [];
  const pods: PodDefinition[] = [];
  for (const id of podIds) {
    const pod = POD_CATALOG[id];
    if (!pod) {
      problems.push(`unknown pod: ${id}`);
      continue;
    }
    if (pod.compatibleKeys.length > 0 && !pod.compatibleKeys.includes(definition.key)) {
      problems.push(`${pod.id} is not compatible with ${definition.key}`);
    }
    pods.push(pod);
  }
  if (problems.length > 0) return { ok: false, problems };

  const podRule = definition.loadout.pod;
  const wingRule = definition.loadout.wing;
  const fits = (
    index: number,
    podSlots: number,
    podCapacity: number,
    wingSlots: number,
    wingCapacity: number,
  ): boolean => {
    if (index >= pods.length) return true;
    const pod = pods[index];
    if (pod.mountTypes.includes('pod') && podRule.enabled
      && podSlots < podRule.slotLimit && podCapacity + pod.capacityUnits <= podRule.capacity
      && fits(index + 1, podSlots + 1, podCapacity + pod.capacityUnits, wingSlots, wingCapacity)) {
      return true;
    }
    if (pod.mountTypes.includes('wing') && wingRule.enabled
      && wingSlots < wingRule.slotLimit && wingCapacity + pod.capacityUnits <= wingRule.capacity
      && fits(index + 1, podSlots, podCapacity, wingSlots + 1, wingCapacity + pod.capacityUnits)) {
      return true;
    }
    return false;
  };
  if (!fits(0, 0, 0, 0, 0)) {
    problems.push(`${definition.key} cannot mount pods: ${podIds.join(', ')}`);
  }
  return { ok: problems.length === 0, problems };
}

/** Aggregated, ready-to-read effect numbers for one aircraft + pod selection. */
export interface ResolvedAircraftEffects {
  /** Enemy radar lock range factor against this aircraft (< 1 = harder to lock). */
  enemyRadarLockRangeFactor: number;
  /** Extra break-lock / chaff-seduction probability vs radar missiles. */
  radarBreakLockBonus: number;
  /** Own radar range factor (airframe + DAS + recon pod). */
  radarRangeFactor: number;
  /** Own IR lock range factor (DAS). */
  irLockRangeFactor: number;
  /** Air-to-ground lock / launch range factor (targeting pod). */
  groundLockRangeFactor: number;
  /** Air-to-ground missile accuracy factor (targeting pod). */
  groundAccuracyFactor: number;
  /** Total EW strength (built-in + pods), capped below 1. */
  ewStrength: number;
  /** Extra fuel from drop tanks, kg. */
  extraFuelKg: number;
  /** Wingman datalink lock-sharing multiplier (datalink pod, passive base). */
  datalinkLockShareFactor: number;
  /** Missile midcourse-update quality multiplier (datalink pod, passive base). */
  midcourseUpdateFactor: number;
  /** Passive emission exposure 0..1 (anti-radiation attractiveness, standby). */
  exposureFactor: number;
  /** Physics overrides: traits + pod mass / drag / fuel. */
  physicsOverrides: PhysicsOverrides;
}

/**
 * Resolve traits + pods into the numbers the combat and physics layers read.
 * Unknown pod ids are ignored here (validation is `validatePodLoadout`).
 */
export function resolveAircraftEffects(
  aircraftKey: string,
  podIds: readonly string[] = [],
): ResolvedAircraftEffects {
  const traits = getAircraftTraits(aircraftKey);
  const pods = podIds
    .map((id) => POD_CATALOG[id])
    .filter((pod): pod is PodDefinition => Boolean(pod));

  const podEw = pods.reduce((sum, pod) => sum + pod.effects.ewStrength, 0);
  const ewStrength = Math.min(0.9, traits.builtInEw + podEw);
  const radarRangeFactor = ownRadarRangeFactor(traits)
    * pods.reduce((factor, pod) => factor * pod.effects.radarRangeFactor, 1);
  const groundLockRangeFactor = pods.reduce(
    (factor, pod) => factor * pod.effects.groundLockRangeFactor, 1);
  const groundAccuracyFactor = pods.reduce(
    (factor, pod) => factor * pod.effects.groundAccuracyFactor, 1);
  const extraFuelKg = pods.reduce((sum, pod) => sum + pod.effects.fuelKg, 0);
  const datalinkLockShareFactor = pods.reduce(
    (factor, pod) => factor * pod.effects.datalinkLockShareFactor, 1);
  const midcourseUpdateFactor = pods.reduce(
    (factor, pod) => factor * pod.effects.midcourseUpdateFactor, 1);
  // Union of independent emitters (matches podSystems aggregate exactly).
  const exposureFactor = Math.min(0.95,
    1 - pods.reduce((keep, pod) => keep * (1 - pod.effects.exposureFactor), 1));

  const podOverrides: PhysicsOverrides = {
    massKgDelta: pods.reduce((sum, pod) => sum + pod.massKg, 0),
    cd0Delta: pods.reduce((sum, pod) => sum + pod.dragCd0, 0),
    fuelKgDelta: extraFuelKg,
  };

  return {
    enemyRadarLockRangeFactor: enemyRadarLockRangeFactor(traits, podEw),
    radarBreakLockBonus: radarBreakLockBonus(traits, podEw),
    radarRangeFactor,
    irLockRangeFactor: ownIrLockRangeFactor(traits),
    groundLockRangeFactor,
    groundAccuracyFactor,
    ewStrength,
    extraFuelKg,
    datalinkLockShareFactor,
    midcourseUpdateFactor,
    exposureFactor,
    physicsOverrides: mergePhysicsOverrides(traitPhysicsOverrides(traits), podOverrides),
  };
}
