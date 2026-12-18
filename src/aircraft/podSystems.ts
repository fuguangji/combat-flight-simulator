import type { SubsystemState } from '../combat/damage';
import type { PhysicsOverrides } from './registry';
import { mergePhysicsOverrides } from './registry';
import {
  getPodDefinition,
  type PodDefinition, type PodKind, type ResolvedAircraftEffects,
} from './pods';
import {
  enemyRadarLockRangeFactor, getAircraftTraits, ownIrLockRangeFactor, ownRadarRangeFactor,
  radarBreakLockBonus, traitPhysicsOverrides,
} from './traits';

/**
 * Active pod systems (batch B): pure state machines on top of the passive
 * catalogue in ./pods.ts. No DOM, no rendering — the coordinator owns one
 * PodSystem per aircraft, feeds it button commands + a per-frame
 * `update(dt, env)`, reads `factors()` / `resolveActiveAircraftEffects()`
 * for combat, and publishes `snapshot()` as the 'cfs:pod-state' event the
 * MFD listens to.
 *
 * Compatibility contract: a fresh PodSystem sits at standby / passive /
 * carried, and its aggregate reproduces `resolveAircraftEffects` exactly
 * (pinned by tests). Driving a mode harder only adds on top of that passive
 * baseline, at power / heat / exposure cost; switching a pod off or losing
 * it to damage drops below baseline on purpose.
 *
 * Resource model (shared by every pod):
 * - Power pool: each mode draws kW against a capacity (default 30 kW,
 *   scaled down by electrical damage). Overload does not block activation;
 *   it scales the active bonus down (`powerFactor`) and heats faster.
 * - Heat: each unit carries heat01 0..1. Active modes generate heat,
 *   cooling always bleeds it off. Hitting 1.0 forces the unit back to
 *   standby/passive and locks active modes until it cools to 0.35.
 * - Damage: per-unit health (from damage.ts subsystems — sensors drive
 *   EW/recon/targeting/datalink, fuel drives the tank). Health <= 0.35 is
 *   FAILED: active modes die, only a small passive residual remains.
 */

export type EwMode = 'off' | 'standby' | 'active';
export type EwPowerLevel = 'low' | 'high';
export type ReconMode = 'off' | 'passive' | 'active';
export type DatalinkMode = 'off' | 'standby' | 'active';
export type TargetingMode = 'off' | 'standby';
export type GroundLockState = 'none' | 'searching' | 'locked' | 'lost';

export type LaserBreakReason =
  | 'no-lock' | 'out-of-range' | 'los-blocked' | 'obscured'
  | 'gimbal-limit' | 'pod-failed' | 'overheated' | 'power' | 'manual';

export const LASER_BREAK_LABEL: Record<LaserBreakReason, string> = {
  'no-lock': '無地面鎖定',
  'out-of-range': '超出照射距離',
  'los-blocked': '視線受遮蔽',
  obscured: '雲霧遮擋過重',
  'gimbal-limit': '超出萬向節角度',
  'pod-failed': '標定莢艙失效',
  overheated: '莢艙過熱冷卻',
  power: '電力不足',
  manual: '手動關閉',
};

/** Camera zoom steps for the targeting pod (× magnification). */
export const TARGETING_ZOOM_STEPS: readonly number[] = [1, 2, 4, 8, 16];
/** Laser designation envelope (simplified line-of-sight model). */
export const LASER_MAX_RANGE_M = 15_000;
export const LASER_MAX_OBSCURED01 = 0.6;
export const LASER_MAX_GIMBAL_DEG = 60;
/** Ground-lock range at zoom ×1; grows with sqrt(zoom), capped. */
export const GROUND_LOCK_BASE_RANGE_M = 10_000;
export const GROUND_LOCK_MAX_RANGE_M = 28_000;

export interface TargetingEnvironment {
  /** Ground target id the camera is pointed at; null/undefined = none. */
  targetId?: string | null;
  rangeM?: number;
  /** Simplified line-of-sight flag from the coordinator's geometry check. */
  lineOfSight?: boolean;
  /** 0 clear .. 1 fully obscured by cloud/smoke. */
  obscured01?: number;
  /** Angle between pod boresight and target, degrees. */
  gimbalDeg?: number;
}

export interface PodEnvironment {
  targeting?: TargetingEnvironment;
}

/** Damage inputs, shaped to map 1:1 from damage.ts subsystem health. */
export interface PodDamageInput {
  healthFraction?: number;
  sensorsHealth?: number;
  weaponsHealth?: number;
  fuelHealth?: number;
  electricalHealth?: number;
  /** Per-pod override by podId or instanceId (wins over subsystem inputs). */
  podHealth?: Readonly<Record<string, number>>;
}

/** Build a PodDamageInput from damage.ts `DamageEffects.subsystems`. */
export function podDamageFromSubsystems(
  subsystems: readonly SubsystemState[],
  healthFraction?: number,
): PodDamageInput {
  const health = (id: string): number | undefined =>
    subsystems.find((s) => s.id === id)?.health;
  return {
    healthFraction,
    sensorsHealth: health('sensors'),
    weaponsHealth: health('weapons'),
    fuelHealth: health('fuel'),
    // No dedicated electrical subsystem in damage.ts; sensors bus is the
    // closest proxy for pod power quality.
    electricalHealth: health('sensors'),
  };
}

export type PodSystemEventType =
  | 'mode' | 'overheat' | 'cooldown-complete' | 'laser-on' | 'laser-break'
  | 'lock' | 'lock-lost' | 'jettison' | 'tank-empty' | 'failed' | 'degraded'
  | 'power-overload';

export interface PodSystemEvent {
  type: PodSystemEventType;
  podId: string;
  instanceId: string;
  /** Traditional-Chinese pilot-facing message. */
  message: string;
}

export interface PodActionResult {
  ok: boolean;
  /** Traditional-Chinese feedback for HUD / voice / log. */
  message: string;
  events: PodSystemEvent[];
}

export interface PodUnitState {
  instanceId: string;
  podId: string;
  kind: PodKind;
  name: string;
  /** 0..1 unit health; <= 0.35 = failed. */
  health: number;
  failed: boolean;
  /** Normalized heat 0..1; 1 = overheat trip. */
  heat01: number;
  /** True while forced cooldown blocks active modes. */
  cooldownLock: boolean;
  // EW
  ewMode: EwMode;
  ewLevel: EwPowerLevel;
  // Recon / datalink / targeting power
  reconMode: ReconMode;
  datalinkMode: DatalinkMode;
  targetingMode: TargetingMode;
  // Targeting camera / laser
  zoomIndex: number;
  groundLock: GroundLockState;
  groundTargetId: string | null;
  laserOn: boolean;
  laserBreakReason: LaserBreakReason | null;
  // Drop tank
  tankFuelKg: number;
  tankCapacityKg: number;
  jettisoned: boolean;
}

/** Aggregated combat/physics factors from pod state alone (no airframe). */
export interface PodFactors {
  /** Sum of pod EW strength (feed to traits helpers / cap with built-in). */
  ewStrength: number;
  radarRangeFactor: number;
  groundLockRangeFactor: number;
  groundAccuracyFactor: number;
  datalinkLockShareFactor: number;
  midcourseUpdateFactor: number;
  /** Anti-radiation exposure 0..0.95 (union of emitters). */
  exposureFactor: number;
  laserDesignating: boolean;
  laserTargetId: string | null;
  /** 0 none, 1 contact, 2 classified (type/faction). */
  contactClassificationLevel: 0 | 1 | 2;
  /** Physics deltas: structure mass (fuel excluded), cd0, remaining tank fuel. */
  massKgDelta: number;
  cd0Delta: number;
  fuelKgDelta: number;
  extraFuelKg: number;
  powerDrawKw: number;
  powerCapacityKw: number;
  /** 1 = power sufficient; <1 scales active bonuses down. */
  powerFactor: number;
  anyOverheated: boolean;
  carriedTankFuelKg: number;
  jettisonedTankCount: number;
}

/** ResolvedAircraftEffects plus the active-mode extras combat may read. */
export interface ActiveAircraftEffects extends ResolvedAircraftEffects {
  laserDesignating: boolean;
  laserTargetId: string | null;
  contactClassificationLevel: 0 | 1 | 2;
  powerDrawKw: number;
  powerFactor: number;
  podFactors: PodFactors;
}

/** Flat per-unit snapshot for the MFD 'cfs:pod-state' event. */
export interface PodUnitSnapshot {
  instanceId: string;
  podId: string;
  kind: PodKind;
  name: string;
  /** Human mode label, e.g. 干擾·高功率 / 主動掃描 / 已拋棄 / 失效. */
  modeLabel: string;
  health: number;
  failed: boolean;
  degraded: boolean;
  heat01: number;
  cooldownLock: boolean;
  powerKw: number;
  exposureFactor: number;
  // targeting only
  zoom?: number;
  groundLock?: GroundLockState;
  groundTargetId?: string | null;
  laserOn?: boolean;
  laserDesignating?: boolean;
  laserBreakReason?: LaserBreakReason | null;
  laserBreakLabel?: string | null;
  // tank only
  tankFuelKg?: number;
  tankCapacityKg?: number;
  jettisoned?: boolean;
  // recon only
  classificationLevel?: 0 | 1 | 2;
}

/** Detail payload of the 'cfs:pod-state' CustomEvent (MFD contract). */
export interface PodStateEventDetail {
  pods: PodUnitSnapshot[];
  powerDrawKw: number;
  powerCapacityKw: number;
  powerFactor: number;
  exposureFactor: number;
  laserDesignating: boolean;
  /** Last pilot-facing message, if the coordinator wants it shown. */
  message?: string;
}

export const POD_STATE_EVENT = 'cfs:pod-state';

const clamp01 = (v: number): number =>
  Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

/** Health -> effectiveness scale; failed units keep only a residual. */
function healthScale(health: number): number {
  if (health <= 0.35) return 0;
  if (health >= 0.75) return 1;
  return 0.6 + 0.4 * ((health - 0.35) / 0.4);
}

/** Scale a multiplier's deviation from neutral 1. */
const scaleFactor = (factor: number, scale: number): number =>
  1 + (factor - 1) * scale;

interface ModeSpec {
  powerKw: number;
  /** Gross heat generation per second (cooling subtracts separately). */
  heatPerSec: number;
  exposure: number;
}
const COOLING_PER_SEC = 0.018;
const COOLDOWN_RELEASE_HEAT = 0.35;

function ewSpec(unit: PodUnitState): ModeSpec {
  if (unit.failed || unit.ewMode === 'off') return { powerKw: 0, heatPerSec: 0, exposure: 0 };
  if (unit.ewMode === 'standby') return { powerKw: 1, heatPerSec: 0.004, exposure: 0.05 };
  return unit.ewLevel === 'high'
    ? { powerKw: 12, heatPerSec: 0.048, exposure: 0.7 }
    : { powerKw: 6, heatPerSec: 0.023, exposure: 0.35 };
}
function reconSpec(unit: PodUnitState): ModeSpec {
  if (unit.failed || unit.reconMode === 'off') return { powerKw: 0, heatPerSec: 0, exposure: 0 };
  if (unit.reconMode === 'passive') return { powerKw: 1.5, heatPerSec: 0.005, exposure: 0.02 };
  return { powerKw: 8, heatPerSec: 0.033, exposure: 0.45 };
}
function datalinkSpec(unit: PodUnitState): ModeSpec {
  if (unit.failed || unit.datalinkMode === 'off') return { powerKw: 0, heatPerSec: 0, exposure: 0 };
  if (unit.datalinkMode === 'standby') return { powerKw: 1, heatPerSec: 0.004, exposure: 0.05 };
  return { powerKw: 4, heatPerSec: 0.016, exposure: 0.25 };
}
function targetingSpec(unit: PodUnitState): ModeSpec {
  if (unit.failed || unit.targetingMode === 'off') return { powerKw: 0, heatPerSec: 0, exposure: 0 };
  return unit.laserOn
    ? { powerKw: 3, heatPerSec: 0.014, exposure: 0.12 }
    : { powerKw: 1.2, heatPerSec: 0.005, exposure: 0 };
}
function modeSpec(unit: PodUnitState): ModeSpec {
  switch (unit.kind) {
    case 'ew': return ewSpec(unit);
    case 'recon': return reconSpec(unit);
    case 'datalink': return datalinkSpec(unit);
    case 'targeting': return targetingSpec(unit);
    case 'tank': return { powerKw: 0, heatPerSec: 0, exposure: 0 };
  }
}
function isActiveMode(unit: PodUnitState): boolean {
  return (unit.kind === 'ew' && unit.ewMode === 'active')
    || (unit.kind === 'recon' && unit.reconMode === 'active')
    || (unit.kind === 'datalink' && unit.datalinkMode === 'active')
    || (unit.kind === 'targeting' && unit.laserOn);
}

export interface PodSystemOptions {
  /** Electrical capacity available to pods, kW (default 30). */
  powerCapacityKw?: number;
}

export class PodSystem {
  readonly units: PodUnitState[] = [];
  private readonly basePowerCapacityKw: number;
  private electricalHealth = 1;
  private lastTargetingEnv: TargetingEnvironment = {};
  private overloadWarned = false;

  constructor(podIds: readonly string[] = [], options: PodSystemOptions = {}) {
    this.basePowerCapacityKw = Math.max(1, options.powerCapacityKw ?? 30);
    this.reset(podIds);
  }

  /** Rebuild units from a loadout (flight start / aircraft change). */
  reset(podIds: readonly string[]): void {
    this.units.length = 0;
    this.electricalHealth = 1;
    this.lastTargetingEnv = {};
    this.overloadWarned = false;
    const seen = new Map<string, number>();
    for (const podId of podIds) {
      const def = getPodDefinition(podId);
      if (!def) continue; // unknown ids are validatePodLoadout's problem
      const n = (seen.get(podId) ?? 0) + 1;
      seen.set(podId, n);
      this.units.push({
        instanceId: n === 1 ? podId : `${podId}#${n}`,
        podId,
        kind: def.kind,
        name: def.name,
        health: 1,
        failed: false,
        heat01: 0,
        cooldownLock: false,
        ewMode: 'standby',
        ewLevel: 'low',
        reconMode: 'passive',
        datalinkMode: 'standby',
        targetingMode: 'standby',
        zoomIndex: 1,
        groundLock: 'none',
        groundTargetId: null,
        laserOn: false,
        laserBreakReason: null,
        tankFuelKg: def.effects.fuelKg,
        tankCapacityKg: def.effects.fuelKg,
        jettisoned: false,
      });
    }
  }

  has(kind: PodKind): boolean {
    return this.units.some((u) => u.kind === kind);
  }

  private unitsOf(kind: PodKind, instanceId?: string): PodUnitState[] {
    return this.units.filter(
      (u) => u.kind === kind && (!instanceId || u.instanceId === instanceId));
  }

  private event(
    type: PodSystemEventType, unit: PodUnitState, message: string,
  ): PodSystemEvent {
    return { type, podId: unit.podId, instanceId: unit.instanceId, message };
  }

  private reject(message: string): PodActionResult {
    return { ok: false, message, events: [] };
  }

  /** Gate shared by every "drive it harder" command. */
  private activationBlock(unit: PodUnitState): string | null {
    if (unit.failed) return `${unit.name}已失效，無法啟用主動模式`;
    if (unit.cooldownLock) {
      return `${unit.name}過熱冷卻中（熱量 ${Math.round(unit.heat01 * 100)}%），暫時無法啟用主動模式`;
    }
    return null;
  }

  // ---- EW ---------------------------------------------------------------
  setEwMode(mode: EwMode, level?: EwPowerLevel, instanceId?: string): PodActionResult {
    const units = this.unitsOf('ew', instanceId);
    if (!units.length) return this.reject('未掛載電戰莢艙');
    if (mode === 'active') {
      const block = units.map((u) => this.activationBlock(u)).find(Boolean);
      if (block) return this.reject(block);
    }
    const events: PodSystemEvent[] = [];
    for (const unit of units) {
      unit.ewMode = mode;
      if (level) unit.ewLevel = level;
      const label = mode === 'off' ? '電戰莢艙關閉'
        : mode === 'standby' ? '電戰莢艙待命（被動干擾）'
          : `主動干擾${unit.ewLevel === 'high' ? '高功率' : '低功率'}開啟`;
      events.push(this.event('mode', unit, label));
    }
    return { ok: true, message: events[0].message, events };
  }

  /** One-button JAM cycle: standby -> active low -> active high -> standby. */
  cycleEw(instanceId?: string): PodActionResult {
    const unit = this.unitsOf('ew', instanceId)[0];
    if (!unit) return this.reject('未掛載電戰莢艙');
    if (unit.ewMode !== 'active') return this.setEwMode('active', 'low', instanceId);
    if (unit.ewLevel === 'low') return this.setEwMode('active', 'high', instanceId);
    return this.setEwMode('standby', undefined, instanceId);
  }

  // ---- Recon --------------------------------------------------------------
  setReconMode(mode: ReconMode, instanceId?: string): PodActionResult {
    const units = this.unitsOf('recon', instanceId);
    if (!units.length) return this.reject('未掛載偵照莢艙');
    if (mode === 'active') {
      const block = units.map((u) => this.activationBlock(u)).find(Boolean);
      if (block) return this.reject(block);
    }
    const events = units.map((unit) => {
      unit.reconMode = mode;
      const label = mode === 'off' ? '偵照莢艙關閉'
        : mode === 'passive' ? '偵照被動監聽' : '偵照主動掃描開啟（暴露風險上升）';
      return this.event('mode', unit, label);
    });
    return { ok: true, message: events[0].message, events };
  }

  cycleRecon(instanceId?: string): PodActionResult {
    const unit = this.unitsOf('recon', instanceId)[0];
    if (!unit) return this.reject('未掛載偵照莢艙');
    return this.setReconMode(unit.reconMode === 'active' ? 'passive' : 'active', instanceId);
  }

  // ---- Datalink -------------------------------------------------------------
  setDatalinkMode(mode: DatalinkMode, instanceId?: string): PodActionResult {
    const units = this.unitsOf('datalink', instanceId);
    if (!units.length) return this.reject('未掛載資料鏈莢艙');
    if (mode === 'active') {
      const block = units.map((u) => this.activationBlock(u)).find(Boolean);
      if (block) return this.reject(block);
    }
    const events = units.map((unit) => {
      unit.datalinkMode = mode;
      const label = mode === 'off' ? '資料鏈莢艙關閉'
        : mode === 'standby' ? '資料鏈待命' : '高速數據鏈開啟（僚機共享/中段更新增益）';
      return this.event('mode', unit, label);
    });
    return { ok: true, message: events[0].message, events };
  }

  cycleDatalink(instanceId?: string): PodActionResult {
    const unit = this.unitsOf('datalink', instanceId)[0];
    if (!unit) return this.reject('未掛載資料鏈莢艙');
    return this.setDatalinkMode(unit.datalinkMode === 'active' ? 'standby' : 'active', instanceId);
  }

  // ---- Targeting camera / ground lock / laser -------------------------------
  setTargetingPower(on: boolean, instanceId?: string): PodActionResult {
    const units = this.unitsOf('targeting', instanceId);
    if (!units.length) return this.reject('未掛載標定莢艙');
    if (on) {
      const block = units.map((u) => (u.failed ? `${u.name}已失效` : null)).find(Boolean);
      if (block) return this.reject(block);
    }
    const events: PodSystemEvent[] = [];
    for (const unit of units) {
      unit.targetingMode = on ? 'standby' : 'off';
      if (!on) {
        if (unit.laserOn) events.push(this.breakLaser(unit, 'manual'));
        unit.groundLock = 'none';
        unit.groundTargetId = null;
      }
      events.push(this.event('mode', unit, on ? '標定相機開啟' : '標定相機關閉'));
    }
    return { ok: true, message: events[events.length - 1].message, events };
  }

  zoomOf(unit: PodUnitState): number {
    return TARGETING_ZOOM_STEPS[clamp(unit.zoomIndex, 0, TARGETING_ZOOM_STEPS.length - 1)];
  }

  adjustZoom(steps: number, instanceId?: string): PodActionResult {
    const units = this.unitsOf('targeting', instanceId);
    if (!units.length) return this.reject('未掛載標定莢艙');
    const events = units.map((unit) => {
      unit.zoomIndex = clamp(
        unit.zoomIndex + Math.round(steps), 0, TARGETING_ZOOM_STEPS.length - 1);
      return this.event('mode', unit, `標定相機縮放 ×${this.zoomOf(unit)}`);
    });
    return { ok: true, message: events[0].message, events };
  }

  cycleZoom(instanceId?: string): PodActionResult {
    const unit = this.unitsOf('targeting', instanceId)[0];
    if (!unit) return this.reject('未掛載標定莢艙');
    return this.adjustZoom(
      unit.zoomIndex >= TARGETING_ZOOM_STEPS.length - 1 ? -unit.zoomIndex : 1, instanceId);
  }

  /** Ground-lock range for a zoom step. */
  groundLockRangeM(zoom: number): number {
    return Math.min(GROUND_LOCK_MAX_RANGE_M, GROUND_LOCK_BASE_RANGE_M * Math.sqrt(Math.max(1, zoom)));
  }

  private lockBlockReason(unit: PodUnitState, env: TargetingEnvironment): LaserBreakReason | null {
    if (unit.failed) return 'pod-failed';
    if (unit.targetingMode === 'off') return 'no-lock';
    if (!env.targetId) return 'no-lock';
    if (env.lineOfSight === false) return 'los-blocked';
    if ((env.obscured01 ?? 0) > LASER_MAX_OBSCURED01) return 'obscured';
    if ((env.gimbalDeg ?? 0) > LASER_MAX_GIMBAL_DEG) return 'gimbal-limit';
    if ((env.rangeM ?? 0) > this.groundLockRangeM(this.zoomOf(unit))) return 'out-of-range';
    return null;
  }

  private laserBlockReason(unit: PodUnitState, env: TargetingEnvironment): LaserBreakReason | null {
    if (unit.failed) return 'pod-failed';
    if (unit.cooldownLock) return 'overheated';
    if (unit.groundLock !== 'locked' || !unit.groundTargetId) return 'no-lock';
    if (env.targetId && env.targetId !== unit.groundTargetId) return 'no-lock';
    if (env.lineOfSight === false) return 'los-blocked';
    if ((env.obscured01 ?? 0) > LASER_MAX_OBSCURED01) return 'obscured';
    if ((env.gimbalDeg ?? 0) > LASER_MAX_GIMBAL_DEG) return 'gimbal-limit';
    if ((env.rangeM ?? 0) > LASER_MAX_RANGE_M) return 'out-of-range';
    if (this.powerFactor() < 0.35) return 'power';
    return null;
  }

  /**
   * Point the targeting camera at a ground target (or clear with null).
   * Lock is granted immediately when geometry allows; update() maintains it.
   */
  setGroundTarget(env: TargetingEnvironment | null, instanceId?: string): PodActionResult {
    const units = this.unitsOf('targeting', instanceId);
    if (!units.length) return this.reject('未掛載標定莢艙');
    this.lastTargetingEnv = env ?? {};
    const events: PodSystemEvent[] = [];
    let message = '';
    for (const unit of units) {
      if (!env?.targetId) {
        if (unit.laserOn) events.push(this.breakLaser(unit, 'no-lock'));
        unit.groundLock = 'none';
        unit.groundTargetId = null;
        message = '地面鎖定解除';
        continue;
      }
      const block = this.lockBlockReason(unit, env);
      unit.groundTargetId = env.targetId;
      if (block) {
        unit.groundLock = 'searching';
        message = `地面目標搜尋中：${LASER_BREAK_LABEL[block]}`;
      } else {
        const wasLocked = unit.groundLock === 'locked';
        unit.groundLock = 'locked';
        message = `地面目標鎖定 ${env.targetId}`;
        if (!wasLocked) events.push(this.event('lock', unit, message));
      }
    }
    return { ok: units.some((u) => u.groundLock === 'locked'), message, events };
  }

  private breakLaser(unit: PodUnitState, reason: LaserBreakReason): PodSystemEvent {
    unit.laserOn = false;
    unit.laserBreakReason = reason;
    return this.event('laser-break', unit, `雷射照射中斷：${LASER_BREAK_LABEL[reason]}`);
  }

  setLaser(on: boolean, env?: TargetingEnvironment, instanceId?: string): PodActionResult {
    const units = this.unitsOf('targeting', instanceId);
    if (!units.length) return this.reject('未掛載標定莢艙');
    if (env) this.lastTargetingEnv = env;
    const events: PodSystemEvent[] = [];
    for (const unit of units) {
      if (!on) {
        if (unit.laserOn) events.push(this.breakLaser(unit, 'manual'));
        continue;
      }
      const block = this.laserBlockReason(unit, this.lastTargetingEnv);
      if (block) return this.reject(`無法雷射照射：${LASER_BREAK_LABEL[block]}`);
      unit.laserOn = true;
      unit.laserBreakReason = null;
      events.push(this.event('laser-on', unit, `雷射照射中 ${unit.groundTargetId}`));
    }
    const message = on ? `雷射照射中 ${units[0].groundTargetId}` : '雷射照射關閉';
    return { ok: true, message, events };
  }

  toggleLaser(env?: TargetingEnvironment, instanceId?: string): PodActionResult {
    const unit = this.unitsOf('targeting', instanceId)[0];
    if (!unit) return this.reject('未掛載標定莢艙');
    return this.setLaser(!unit.laserOn, env, instanceId);
  }

  // ---- Drop tank -------------------------------------------------------------
  /**
   * Burn fuel, drop tanks first. Returns how much came from tanks so the
   * coordinator can debit internal fuel only for the shortfall.
   */
  consumeFuel(kg: number): { fromTankKg: number; shortfallKg: number; events: PodSystemEvent[] } {
    let remaining = Math.max(0, Number.isFinite(kg) ? kg : 0);
    let fromTankKg = 0;
    const events: PodSystemEvent[] = [];
    for (const unit of this.unitsOf('tank')) {
      if (remaining <= 0) break;
      if (unit.jettisoned || unit.tankFuelKg <= 0) continue;
      const take = Math.min(unit.tankFuelKg, remaining);
      unit.tankFuelKg -= take;
      remaining -= take;
      fromTankKg += take;
      if (unit.tankFuelKg <= 0) {
        unit.tankFuelKg = 0;
        events.push(this.event('tank-empty', unit, '副油箱燃油耗盡（可拋棄減阻）'));
      }
    }
    return { fromTankKg, shortfallKg: remaining, events };
  }

  /** One-way jettison of every carried tank (or one instance). */
  jettisonTanks(instanceId?: string): PodActionResult {
    const units = this.unitsOf('tank', instanceId).filter((u) => !u.jettisoned);
    if (!units.length) {
      return this.reject(this.has('tank') ? '副油箱已拋棄，無法再次拋棄' : '未掛載副油箱');
    }
    const lostFuel = units.reduce((sum, u) => sum + u.tankFuelKg, 0);
    const events = units.map((unit) => {
      unit.jettisoned = true;
      unit.tankFuelKg = 0;
      return this.event('jettison', unit, '副油箱已拋棄');
    });
    return {
      ok: true,
      message: lostFuel > 0
        ? `副油箱已拋棄（損失剩餘燃油 ${Math.round(lostFuel)} kg，重量/阻力卸除）`
        : '副油箱已拋棄（重量/阻力卸除）',
      events,
    };
  }

  // ---- Damage ------------------------------------------------------------------
  setDamage(input: PodDamageInput): PodSystemEvent[] {
    if (input.electricalHealth !== undefined) {
      this.electricalHealth = clamp01(input.electricalHealth);
    }
    const events: PodSystemEvent[] = [];
    for (const unit of this.units) {
      const override = input.podHealth?.[unit.instanceId] ?? input.podHealth?.[unit.podId];
      const subsystem = unit.kind === 'tank' ? input.fuelHealth : input.sensorsHealth;
      const health = override ?? subsystem
        ?? (input.healthFraction !== undefined ? clamp01(input.healthFraction) : undefined);
      if (health === undefined) continue;
      const wasFailed = unit.failed;
      const wasDegraded = unit.health < 0.75 && !unit.failed;
      unit.health = clamp01(health);
      unit.failed = unit.health <= 0.35;
      if (unit.failed && !wasFailed) {
        if (unit.laserOn) events.push(this.breakLaser(unit, 'pod-failed'));
        if (unit.groundLock === 'locked') unit.groundLock = 'lost';
        events.push(this.event('failed', unit, `${unit.name}失效`));
      } else if (!unit.failed && unit.health < 0.75 && !wasDegraded) {
        events.push(this.event('degraded', unit, `${unit.name}效能衰減`));
      }
    }
    return events;
  }

  // ---- Power / heat / maintain ---------------------------------------------------
  powerCapacityKw(): number {
    return this.basePowerCapacityKw * (0.4 + 0.6 * this.electricalHealth);
  }

  powerDrawKw(): number {
    return this.units.reduce((sum, u) => sum + modeSpec(u).powerKw, 0);
  }

  powerFactor(): number {
    const draw = this.powerDrawKw();
    if (draw <= 0) return 1;
    return clamp01(this.powerCapacityKw() / draw);
  }

  /**
   * Advance heat/power and maintain ground lock + laser against the latest
   * geometry. Call once per frame/tick; returns events for HUD/sound.
   */
  update(dtSec: number, env?: PodEnvironment): PodSystemEvent[] {
    const dt = clamp(dtSec, 0, 5);
    if (env?.targeting) this.lastTargetingEnv = env.targeting;
    const events: PodSystemEvent[] = [];
    const overload = this.powerFactor() < 1;
    if (overload && !this.overloadWarned) {
      this.overloadWarned = true;
      const culprit = this.units.find((u) => isActiveMode(u)) ?? this.units[0];
      if (culprit) {
        events.push(this.event('power-overload', culprit,
          `莢艙電力過載（需求 ${this.powerDrawKw().toFixed(0)} kW / 容量 ${this.powerCapacityKw().toFixed(0)} kW），主動效能衰減`));
      }
    } else if (!overload) {
      this.overloadWarned = false;
    }
    const heatMultiplier = overload ? 1.5 : 1;

    for (const unit of this.units) {
      const spec = modeSpec(unit);
      unit.heat01 = clamp01(unit.heat01 + (spec.heatPerSec * heatMultiplier - COOLING_PER_SEC) * dt);
      if (unit.cooldownLock && unit.heat01 <= COOLDOWN_RELEASE_HEAT) {
        unit.cooldownLock = false;
        events.push(this.event('cooldown-complete', unit, `${unit.name}冷卻完成，可再次啟用主動模式`));
      }
      if (unit.heat01 >= 1 && !unit.cooldownLock && unit.kind !== 'tank') {
        unit.cooldownLock = true;
        if (unit.kind === 'ew' && unit.ewMode === 'active') unit.ewMode = 'standby';
        if (unit.kind === 'recon' && unit.reconMode === 'active') unit.reconMode = 'passive';
        if (unit.kind === 'datalink' && unit.datalinkMode === 'active') unit.datalinkMode = 'standby';
        if (unit.laserOn) events.push(this.breakLaser(unit, 'overheated'));
        events.push(this.event('overheat', unit, `${unit.name}過熱，強制冷卻`));
      }
    }

    // Maintain targeting lock / laser against current geometry.
    for (const unit of this.unitsOf('targeting')) {
      if (unit.groundLock !== 'none') { // locked/searching/lost all re-evaluate
        const envNow: TargetingEnvironment = {
          ...this.lastTargetingEnv,
          targetId: this.lastTargetingEnv.targetId ?? unit.groundTargetId,
        };
        const block = this.lockBlockReason(unit, envNow);
        if (block && unit.groundLock === 'locked') {
          unit.groundLock = 'lost';
          events.push(this.event('lock-lost', unit, `地面鎖定遺失：${LASER_BREAK_LABEL[block]}`));
          if (unit.laserOn) events.push(this.breakLaser(unit, block));
        } else if (!block && unit.groundLock !== 'locked') {
          unit.groundLock = 'locked';
          events.push(this.event('lock', unit, `地面目標鎖定 ${unit.groundTargetId}`));
        }
      }
      if (unit.laserOn) {
        const block = this.laserBlockReason(unit, this.lastTargetingEnv);
        if (block) events.push(this.breakLaser(unit, block));
      }
    }
    return events;
  }

  // ---- Aggregation -----------------------------------------------------------------
  private unitEwStrength(unit: PodUnitState, def: PodDefinition, powerFactor: number): number {
    if (unit.failed) return 0.1; // residual airframe-adjacent jamming only
    const scale = healthScale(unit.health);
    if (unit.ewMode === 'off') return 0;
    if (unit.ewMode === 'standby') return def.effects.ewStrength * scale;
    const active = unit.ewLevel === 'high' ? 0.88 : 0.72;
    const boosted = def.effects.ewStrength + (active - def.effects.ewStrength) * powerFactor;
    return boosted * scale;
  }

  factors(): PodFactors {
    const powerFactor = this.powerFactor();
    let ewStrength = 0;
    let radarRangeFactor = 1;
    let groundLockRangeFactor = 1;
    let groundAccuracyFactor = 1;
    let datalinkLockShareFactor = 1;
    let midcourseUpdateFactor = 1;
    let exposureKeep = 1; // 1 - exposure, unioned multiplicatively
    let laserDesignating = false;
    let laserTargetId: string | null = null;
    let classification: 0 | 1 | 2 = 0;
    let massKgDelta = 0;
    let cd0Delta = 0;
    let fuelKgDelta = 0;
    let jettisonedTankCount = 0;

    for (const unit of this.units) {
      const def = getPodDefinition(unit.podId)!;
      const scale = healthScale(unit.health);
      exposureKeep *= 1 - clamp01(modeSpec(unit).exposure * (unit.failed ? 0 : 1));
      if (unit.kind === 'tank') {
        if (unit.jettisoned) {
          jettisonedTankCount += 1;
        } else {
          massKgDelta += def.massKg;
          cd0Delta += def.dragCd0;
          fuelKgDelta += unit.tankFuelKg;
        }
        continue;
      }
      massKgDelta += def.massKg;
      cd0Delta += def.dragCd0;
      switch (unit.kind) {
        case 'ew':
          ewStrength += this.unitEwStrength(unit, def, powerFactor);
          break;
        case 'recon': {
          if (unit.failed) {
            radarRangeFactor *= 1.08;
          } else if (unit.reconMode === 'passive') {
            radarRangeFactor *= scaleFactor(def.effects.radarRangeFactor, scale);
            classification = Math.max(classification, 1) as 0 | 1 | 2;
          } else if (unit.reconMode === 'active') {
            const active = def.effects.radarRangeFactor
              + (1.9 - def.effects.radarRangeFactor) * powerFactor;
            radarRangeFactor *= scaleFactor(active, scale);
            classification = Math.max(classification, scale >= 1 ? 2 : 1) as 0 | 1 | 2;
          }
          break;
        }
        case 'targeting': {
          if (unit.failed) {
            groundLockRangeFactor *= 1.05;
            groundAccuracyFactor *= 1.03;
          } else if (unit.targetingMode === 'standby') {
            let lock = def.effects.groundLockRangeFactor;
            let accuracy = def.effects.groundAccuracyFactor;
            if (unit.groundLock === 'locked') {
              lock *= 1 + 0.04 * unit.zoomIndex; // zoomed track holds farther
              accuracy *= 1.15;
            }
            if (unit.laserOn && unit.groundLock === 'locked') {
              laserDesignating = true;
              laserTargetId = unit.groundTargetId;
              accuracy = Math.max(accuracy, 1.9 * (0.7 + 0.3 * powerFactor));
              lock = Math.max(lock, 1.6);
            }
            groundLockRangeFactor *= scaleFactor(lock, scale);
            groundAccuracyFactor *= scaleFactor(accuracy, scale);
          }
          break;
        }
        case 'datalink': {
          if (unit.failed) {
            datalinkLockShareFactor *= 1.02;
            midcourseUpdateFactor *= 1.01;
          } else if (unit.datalinkMode === 'standby') {
            datalinkLockShareFactor *= scaleFactor(def.effects.datalinkLockShareFactor, scale);
            midcourseUpdateFactor *= scaleFactor(def.effects.midcourseUpdateFactor, scale);
          } else if (unit.datalinkMode === 'active') {
            const share = def.effects.datalinkLockShareFactor
              + (1.35 - def.effects.datalinkLockShareFactor) * powerFactor;
            const mid = def.effects.midcourseUpdateFactor
              + (1.25 - def.effects.midcourseUpdateFactor) * powerFactor;
            datalinkLockShareFactor *= scaleFactor(share, scale);
            midcourseUpdateFactor *= scaleFactor(mid, scale);
            classification = Math.max(classification, 1) as 0 | 1 | 2;
          }
          break;
        }
      }
    }

    return {
      ewStrength,
      radarRangeFactor,
      groundLockRangeFactor,
      groundAccuracyFactor,
      datalinkLockShareFactor,
      midcourseUpdateFactor,
      exposureFactor: Math.min(0.95, 1 - exposureKeep),
      laserDesignating,
      laserTargetId,
      contactClassificationLevel: classification,
      massKgDelta,
      cd0Delta,
      fuelKgDelta,
      extraFuelKg: fuelKgDelta,
      powerDrawKw: this.powerDrawKw(),
      powerCapacityKw: this.powerCapacityKw(),
      powerFactor,
      anyOverheated: this.units.some((u) => u.cooldownLock),
      carriedTankFuelKg: fuelKgDelta,
      jettisonedTankCount,
    };
  }

  private modeLabel(unit: PodUnitState): string {
    if (unit.kind === 'tank') {
      if (unit.jettisoned) return '已拋棄';
      return unit.tankFuelKg > 0 ? '供油中' : '燃油耗盡';
    }
    if (unit.failed) return '失效 FAILED';
    if (unit.cooldownLock) return '過熱冷卻中';
    switch (unit.kind) {
      case 'ew':
        return unit.ewMode === 'off' ? '關閉'
          : unit.ewMode === 'standby' ? '待命（被動干擾）'
            : `主動干擾·${unit.ewLevel === 'high' ? '高功率' : '低功率'}`;
      case 'recon':
        return unit.reconMode === 'off' ? '關閉'
          : unit.reconMode === 'passive' ? '被動監聽' : '主動掃描';
      case 'datalink':
        return unit.datalinkMode === 'off' ? '關閉'
          : unit.datalinkMode === 'standby' ? '待命' : '高速數據鏈';
      case 'targeting':
        if (unit.targetingMode === 'off') return '關閉';
        if (unit.laserOn) return '雷射照射中';
        return unit.groundLock === 'locked' ? '地面鎖定' : '相機待命';
    }
  }

  snapshot(message?: string): PodStateEventDetail {
    const factors = this.factors();
    return {
      pods: this.units.map((unit) => {
        const snap: PodUnitSnapshot = {
          instanceId: unit.instanceId,
          podId: unit.podId,
          kind: unit.kind,
          name: unit.name,
          modeLabel: this.modeLabel(unit),
          health: unit.health,
          failed: unit.failed,
          degraded: !unit.failed && unit.health < 0.75,
          heat01: unit.heat01,
          cooldownLock: unit.cooldownLock,
          powerKw: modeSpec(unit).powerKw,
          exposureFactor: unit.failed ? 0 : modeSpec(unit).exposure,
        };
        if (unit.kind === 'targeting') {
          snap.zoom = this.zoomOf(unit);
          snap.groundLock = unit.groundLock;
          snap.groundTargetId = unit.groundTargetId;
          snap.laserOn = unit.laserOn;
          snap.laserDesignating = unit.laserOn && unit.groundLock === 'locked';
          snap.laserBreakReason = unit.laserBreakReason;
          snap.laserBreakLabel = unit.laserBreakReason
            ? LASER_BREAK_LABEL[unit.laserBreakReason] : null;
        }
        if (unit.kind === 'tank') {
          snap.tankFuelKg = unit.tankFuelKg;
          snap.tankCapacityKg = unit.tankCapacityKg;
          snap.jettisoned = unit.jettisoned;
        }
        if (unit.kind === 'recon') {
          snap.classificationLevel = unit.failed || unit.reconMode === 'off' ? 0
            : unit.reconMode === 'active' && healthScale(unit.health) >= 1 ? 2 : 1;
        }
        return snap;
      }),
      powerDrawKw: factors.powerDrawKw,
      powerCapacityKw: factors.powerCapacityKw,
      powerFactor: factors.powerFactor,
      exposureFactor: factors.exposureFactor,
      laserDesignating: factors.laserDesignating,
      message,
    };
  }
}

/** Convenience: pod-only factors for a loadout + (optional) live system. */
export function aggregatePodFactors(
  podIds: readonly string[],
  system?: PodSystem,
): PodFactors {
  return (system ?? new PodSystem(podIds)).factors();
}

/**
 * Drop-in replacement for resolveAircraftEffects that honours active modes.
 * With no system (or a fresh standby system) it reproduces the passive
 * aggregate; the coordinator can swap call sites one at a time.
 */
export function resolveActiveAircraftEffects(
  aircraftKey: string,
  podIds: readonly string[] = [],
  system?: PodSystem,
): ActiveAircraftEffects {
  const traits = getAircraftTraits(aircraftKey);
  const factors = aggregatePodFactors(podIds, system);
  const podPhysics: PhysicsOverrides = {
    massKgDelta: factors.massKgDelta,
    cd0Delta: factors.cd0Delta,
    fuelKgDelta: factors.fuelKgDelta,
  };
  return {
    enemyRadarLockRangeFactor: enemyRadarLockRangeFactor(traits, factors.ewStrength),
    radarBreakLockBonus: radarBreakLockBonus(traits, factors.ewStrength),
    radarRangeFactor: ownRadarRangeFactor(traits) * factors.radarRangeFactor,
    irLockRangeFactor: ownIrLockRangeFactor(traits),
    groundLockRangeFactor: factors.groundLockRangeFactor,
    groundAccuracyFactor: factors.groundAccuracyFactor,
    ewStrength: Math.min(0.9, traits.builtInEw + factors.ewStrength),
    extraFuelKg: factors.fuelKgDelta,
    datalinkLockShareFactor: factors.datalinkLockShareFactor,
    midcourseUpdateFactor: factors.midcourseUpdateFactor,
    exposureFactor: factors.exposureFactor,
    physicsOverrides: mergePhysicsOverrides(traitPhysicsOverrides(traits), podPhysics),
    laserDesignating: factors.laserDesignating,
    laserTargetId: factors.laserTargetId,
    contactClassificationLevel: factors.contactClassificationLevel,
    powerDrawKw: factors.powerDrawKw,
    powerFactor: factors.powerFactor,
    podFactors: factors,
  };
}

/** Publish the MFD contract event; safe no-op outside a browser. */
export function publishPodState(system: PodSystem, message?: string): PodStateEventDetail {
  const detail = system.snapshot(message);
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent<PodStateEventDetail>(POD_STATE_EVENT, { detail }));
  }
  return detail;
}
