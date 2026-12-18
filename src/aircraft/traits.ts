import type { PhysicsOverrides } from './registry';
import { resolveAircraftKey } from './aliases';

/**
 * Per-airframe trait layer (Phase A): the spec-table features of the 16 named
 * aircraft expressed as measurable game parameters. Every field is consumed
 * somewhere real:
 *
 * - `rcsM2` / `builtInEw` / `dasSensor` feed the combat sensor model
 *   (detection & lock ranges, radar-missile break-lock) in simulation.ts and
 *   arcadeProjectiles.ts, together with pod effects from ./pods.ts.
 * - `supercruiseMach`, `thrustVectoring` and `variableSweep` fold into the
 *   WASM physics scalars via `traitPhysicsOverrides` ->
 *   `AircraftDefinition.toPhysicsArray(overrides)`.
 * - `carrier` widens the carrier-landing tolerance used by landing guidance.
 * - `armor` sets contact health / damage resistance in the combat sim.
 * - `thermal` drives the high-altitude / high-Mach heat warning state.
 * - `helmetSight` (HMD/HMCS) caps the off-boresight cannon correction in
 *   combat/helmetCannon.ts and drives the HUD helmet symbol in cockpit/hud.ts.
 *
 * The next phase (UI / README) should read names and numbers from here rather
 * than restating them.
 */

/**
 * Helmet-mounted sight (HMD/HMCS) fit: the cannon may be deflected off the
 * nose toward where the pilot is looking (or a locked target's lead point),
 * up to `maxOffBoresightDeg`. Absent = no helmet sight, gun stays on the nose.
 */
export interface HelmetSightTraits {
  /** Largest look / aim angle off the nose the gun can follow, degrees. */
  maxOffBoresightDeg: number;
  /** How fast the corrected aim can swing onto a new look direction, deg/s. */
  slewRateDegPerSec?: number;
  /** Multiplier on the cannon's base dispersion while helmet-aimed (<1 = tighter). */
  dispersionFactor?: number;
}

export interface AircraftTraits {
  /** Radar cross-section, m^2 (game value; reference fighter = 5). */
  rcsM2: number;
  /** Stealth shaping: enemy radar lock range shrinks with sqrt(rcs). */
  stealth: boolean;
  /** Carrier-capable airframe with tailhook: wider deck-landing tolerance. */
  carrier: boolean;
  tailhook: boolean;
  /** Variable-sweep wing schedule, degrees (Foehn-4). */
  variableSweep?: { minDeg: number; maxDeg: number };
  /** Sustained supersonic cruise on military power, Mach (undefined = none). */
  supercruiseMach?: number;
  /** Thrust vectoring: extra post-stall alpha tolerance, degrees. */
  thrustVectoring?: { alphaToleranceDeg: number };
  /** Armour / structural durability: contact HP and fraction of damage ignored. */
  armor: { hitPoints: number; damageResistance: number };
  /** Service ceiling and thermal limits for the heat-warning model. */
  thermal: { ceilingM: number; heatWarningMach: number; thermalLimitMach: number };
  /** Built-in electronic-warfare suite (Revenant-3): 0..1 jamming strength. */
  builtInEw: number;
  /** Distributed-aperture sensor (Umbra-35 DAS): own radar / IR lock bonus. */
  dasSensor: boolean;
  /** Own radar range multiplier before pods. */
  radarRangeFactor: number;
  /** Helmet-mounted sight fit; undefined = unsupported airframe. */
  helmetSight?: HelmetSightTraits;
  /** Human-readable feature tags for UI / README (Traditional Chinese). */
  tags: readonly string[];
}

const base = (partial: Partial<AircraftTraits> & Pick<AircraftTraits, 'thermal' | 'tags'>): AircraftTraits => ({
  rcsM2: 5,
  stealth: false,
  carrier: false,
  tailhook: false,
  armor: { hitPoints: 6, damageResistance: 0 },
  builtInEw: 0,
  dasSensor: false,
  radarRangeFactor: 1,
  ...partial,
});

/** Traits keyed by current aircraft key (aliases resolve through ./aliases). */
export const AIRCRAFT_TRAITS: Readonly<Record<string, AircraftTraits>> = {
  // Crotalus-21: canard-delta dogfighter with thrust vectoring.
  'crotalus-21': base({
    rcsM2: 2.5,
    thrustVectoring: { alphaToleranceDeg: 14 },
    armor: { hitPoints: 6, damageResistance: 0.05 },
    thermal: { ceilingM: 16500, heatWarningMach: 1.9, thermalLimitMach: 2.05 },
    helmetSight: { maxOffBoresightDeg: 35, slewRateDegPerSec: 110, dispersionFactor: 0.9 },
    tags: ['向量推力', '鴨翼三角翼', '高機動', '頭盔瞄準'],
  }),
  // Pelagia-9: carrier fighter, tailhook, folding wing.
  'pelagia-9': base({
    rcsM2: 4,
    carrier: true,
    tailhook: true,
    armor: { hitPoints: 7, damageResistance: 0.1 },
    thermal: { ceilingM: 15000, heatWarningMach: 1.7, thermalLimitMach: 1.85 },
    helmetSight: { maxOffBoresightDeg: 25, slewRateDegPerSec: 80, dispersionFactor: 1.1 },
    tags: ['艦載機', '尾鉤', '折疊翼', '頭盔瞄準'],
  }),
  // Acantha-15: heavy strike platform that supercruises.
  'acantha-15': base({
    rcsM2: 6,
    supercruiseMach: 1.4,
    armor: { hitPoints: 9, damageResistance: 0.15 },
    thermal: { ceilingM: 19000, heatWarningMach: 2.2, thermalLimitMach: 2.5 },
    radarRangeFactor: 1.1,
    tags: ['超音速巡航', '重型攻擊', '翼身融合'],
  }),
  // Umbra-35: stealth + DAS distributed sensor.
  'umbra-35': base({
    rcsM2: 0.08,
    stealth: true,
    dasSensor: true,
    armor: { hitPoints: 6, damageResistance: 0.05 },
    thermal: { ceilingM: 15500, heatWarningMach: 1.45, thermalLimitMach: 1.6 },
    radarRangeFactor: 1.15,
    helmetSight: { maxOffBoresightDeg: 40, slewRateDegPerSec: 120, dispersionFactor: 0.8 },
    tags: ['匿蹤', 'DAS 全景感測', '低可視外型', '頭盔瞄準'],
  }),
  // Borealis-7: high-altitude supersonic interceptor / reconnaissance.
  'borealis-7': base({
    rcsM2: 5,
    armor: { hitPoints: 7, damageResistance: 0.05 },
    thermal: { ceilingM: 23000, heatWarningMach: 2.5, thermalLimitMach: 2.85 },
    radarRangeFactor: 1.2,
    tags: ['高空高速', '偵察截擊', '熱限制'],
  }),
  // Bastion-99: heavy fighter-bomber, armoured, many stations.
  'bastion-99': base({
    rcsM2: 8,
    armor: { hitPoints: 12, damageResistance: 0.3 },
    thermal: { ceilingM: 17000, heatWarningMach: 1.75, thermalLimitMach: 1.9 },
    radarRangeFactor: 1.05,
    tags: ['重裝甲', '重載荷', '12 個裝備站位'],
  }),
  // Accipiter-16: light, agile multirole fighter.
  'accipiter-16': base({
    rcsM2: 3,
    armor: { hitPoints: 5, damageResistance: 0 },
    thermal: { ceilingM: 15240, heatWarningMach: 1.85, thermalLimitMach: 2.0 },
    helmetSight: { maxOffBoresightDeg: 30, slewRateDegPerSec: 90, dispersionFactor: 1 },
    tags: ['輕型格鬥', '快速反應', '頭盔瞄準'],
  }),
  // Revenant-3: penetration electronic-warfare fighter, built-in jammer.
  'revenant-3': base({
    rcsM2: 3.5,
    builtInEw: 0.75,
    armor: { hitPoints: 7, damageResistance: 0.1 },
    thermal: { ceilingM: 15000, heatWarningMach: 1.65, thermalLimitMach: 1.8 },
    radarRangeFactor: 1.1,
    tags: ['內建電戰', '穿透支援', '電子任務'],
  }),
  // Brontide-97: low-speed close-support, armoured tub, rotary cannon.
  'brontide-97': base({
    rcsM2: 6,
    armor: { hitPoints: 11, damageResistance: 0.35 },
    thermal: { ceilingM: 13700, heatWarningMach: 0.55, thermalLimitMach: 0.58 },
    tags: ['近距密接支援', '重裝甲座艙', '低速短距起降'],
  }),
  // Aquila-22: stealth air-superiority, thrust vectoring, supercruise.
  'aquila-22': base({
    rcsM2: 0.12,
    stealth: true,
    supercruiseMach: 1.82,
    thrustVectoring: { alphaToleranceDeg: 12 },
    armor: { hitPoints: 7, damageResistance: 0.1 },
    thermal: { ceilingM: 20000, heatWarningMach: 2.05, thermalLimitMach: 2.25 },
    radarRangeFactor: 1.2,
    helmetSight: { maxOffBoresightDeg: 35, slewRateDegPerSec: 100, dispersionFactor: 0.9 },
    tags: ['匿蹤', '向量推力', '超音速巡航', '頭盔瞄準'],
  }),
  // Foehn-4: variable-sweep low-level strike.
  'foehn-4': base({
    rcsM2: 5,
    variableSweep: { minDeg: 25, maxDeg: 67 },
    armor: { hitPoints: 7, damageResistance: 0.1 },
    thermal: { ceilingM: 15200, heatWarningMach: 2.0, thermalLimitMach: 2.2 },
    tags: ['可變後掠翼', '低空突防'],
  }),
  // Sirocco-8: canard-delta, supercruise, high climb.
  'sirocco-8': base({
    rcsM2: 2,
    supercruiseMach: 1.5,
    armor: { hitPoints: 6, damageResistance: 0.05 },
    thermal: { ceilingM: 19800, heatWarningMach: 1.85, thermalLimitMach: 2.0 },
    radarRangeFactor: 1.1,
    helmetSight: { maxOffBoresightDeg: 30, slewRateDegPerSec: 90, dispersionFactor: 1 },
    tags: ['超音速巡航', '前翼三角翼', '高爬升', '頭盔瞄準'],
  }),
  // Pallas-S: hypersonic combined-cycle demonstrator, high and hot.
  'pallas-s': base({
    rcsM2: 4,
    armor: { hitPoints: 8, damageResistance: 0.1 },
    thermal: { ceilingM: 32000, heatWarningMach: 4.2, thermalLimitMach: 5.2 },
    radarRangeFactor: 1.1,
    tags: ['極音速', '高空高速', '組合動力', '熱限制'],
  }),
  // Vespa-18: carrier multirole strike fighter.
  'vespa-18': base({
    rcsM2: 4,
    carrier: true,
    tailhook: true,
    armor: { hitPoints: 7, damageResistance: 0.1 },
    thermal: { ceilingM: 15200, heatWarningMach: 1.65, thermalLimitMach: 1.8 },
    helmetSight: { maxOffBoresightDeg: 25, slewRateDegPerSec: 85, dispersionFactor: 1.1 },
    tags: ['艦載機', '尾鉤', '多用途', '頭盔瞄準'],
  }),
  // Noctua-12: high-altitude strategic reconnaissance / strike.
  'noctua-12': base({
    rcsM2: 7,
    armor: { hitPoints: 9, damageResistance: 0.15 },
    thermal: { ceilingM: 26000, heatWarningMach: 2.9, thermalLimitMach: 3.3 },
    radarRangeFactor: 1.25,
    tags: ['高空偵察', '長航程', '熱限制'],
  }),
  // Helios Keep-37: four-engine armoured gunship fortress.
  'helios-keep-37': base({
    rcsM2: 12,
    armor: { hitPoints: 16, damageResistance: 0.45 },
    thermal: { ceilingM: 17000, heatWarningMach: 1.55, thermalLimitMach: 1.7 },
    radarRangeFactor: 1.05,
    tags: ['重裝甲堡壘', '四發', '重載荷'],
  }),
};

/** Fallback for generic / trainer airframes without a trait entry. */
export const DEFAULT_TRAITS: AircraftTraits = base({
  thermal: { ceilingM: 15000, heatWarningMach: 1.8, thermalLimitMach: 2.0 },
  tags: [],
});

export function getAircraftTraits(key: string): AircraftTraits {
  return AIRCRAFT_TRAITS[resolveAircraftKey(key)] ?? DEFAULT_TRAITS;
}

/** Helmet-sight fit for an airframe key (aliases resolve); undefined = unsupported. */
export function helmetSightFor(key: string): HelmetSightTraits | undefined {
  return getAircraftTraits(key).helmetSight;
}

/** True when the airframe carries a helmet-mounted sight. */
export function hasHelmetSight(key: string): boolean {
  return helmetSightFor(key) !== undefined;
}

/** Reference RCS the detection model is normalised against, m^2. */
export const REFERENCE_RCS_M2 = 5;

/**
 * How far an enemy radar can lock this airframe, as a factor of its nominal
 * range: radar range scales with the fourth root of RCS, and built-in EW
 * (jamming strength 0..1) compresses it further. Stealth + EW stack.
 */
export function enemyRadarLockRangeFactor(traits: AircraftTraits, extraEwStrength = 0): number {
  const rcsFactor = Math.pow(traits.rcsM2 / REFERENCE_RCS_M2, 0.25);
  const ew = Math.min(0.9, traits.builtInEw + extraEwStrength);
  return rcsFactor * (1 - 0.45 * ew);
}

/**
 * Extra probability (0..1) that an incoming radar-guided missile breaks lock
 * / accepts a chaff seduction against this airframe, from EW jamming.
 */
export function radarBreakLockBonus(traits: AircraftTraits, extraEwStrength = 0): number {
  const ew = Math.min(0.9, traits.builtInEw + extraEwStrength);
  return 0.35 * ew;
}

/** Own sensor range factor: airframe radar + DAS bonus. */
export function ownRadarRangeFactor(traits: AircraftTraits): number {
  return traits.radarRangeFactor * (traits.dasSensor ? 1.25 : 1);
}

/** Own IR lock range factor (DAS gives all-aspect IR cueing). */
export function ownIrLockRangeFactor(traits: AircraftTraits): number {
  return traits.dasSensor ? 1.4 : 1;
}

/**
 * Variable-sweep schedule: wings sweep back automatically with Mach.
 * Returns the sweep angle in degrees (min at/below Mach 0.6, max at Mach 1.6+).
 */
export function sweepAngleDeg(traits: AircraftTraits, mach: number): number {
  const sweep = traits.variableSweep;
  if (!sweep) return 0;
  const t = Math.max(0, Math.min(1, (mach - 0.6) / 1.0));
  return sweep.minDeg + (sweep.maxDeg - sweep.minDeg) * t;
}

export interface SweepAeroFactors {
  /** Lift-slope factor: unswept wings lift better at low speed. */
  liftFactor: number;
  /** Parasite / wave drag factor: swept wings drag less when fast. */
  dragFactor: number;
  /** Induced-drag factor: unswept (high aspect) wings induce less drag. */
  inducedFactor: number;
}

/** Aerodynamic factors for a sweep angle; 45 deg is the neutral reference. */
export function sweepAeroFactors(angleDeg: number): SweepAeroFactors {
  const t = Math.max(0, Math.min(1, (angleDeg - 25) / 42)); // 25..67 deg
  return {
    liftFactor: 1.18 - 0.36 * t,
    dragFactor: 1.12 - 0.34 * t,
    inducedFactor: 0.82 + 0.45 * t,
  };
}

/**
 * Physics-scalar overrides for the airframe's built-in traits. Supercruise
 * airframes get stronger military thrust and lower wave drag so Mach 1+ is
 * reachable without afterburner; thrust vectoring raises the stall alpha;
 * the variable-sweep wing is baked at its mid-schedule aero factors (the
 * live schedule is reported by `sweepAngleDeg` / `sweepAeroFactors`).
 */
export function traitPhysicsOverrides(traits: AircraftTraits): PhysicsOverrides {
  const overrides: PhysicsOverrides = {};
  if (traits.supercruiseMach) {
    // Deeper supercruise = more mil thrust and less transonic wave drag.
    const depth = Math.min(1, (traits.supercruiseMach - 1) / 0.9);
    overrides.milThrustFactor = 1.18 + 0.22 * depth;
    overrides.cdWaveFactor = 0.62 - 0.2 * depth;
    overrides.cd0Delta = -0.003 * depth;
  }
  if (traits.thrustVectoring) {
    overrides.alphaStallDeltaRad = (traits.thrustVectoring.alphaToleranceDeg * Math.PI) / 180;
  }
  if (traits.variableSweep) {
    const mid = sweepAeroFactors((traits.variableSweep.minDeg + traits.variableSweep.maxDeg) / 2);
    overrides.clAlphaFactor = mid.liftFactor;
    overrides.inducedKFactor = mid.inducedFactor;
    overrides.cdWaveFactor = (overrides.cdWaveFactor ?? 1) * mid.dragFactor;
  }
  return overrides;
}

/** Carrier-landing tolerance multipliers (1 = generic airframe). */
export function carrierLandingTolerance(traits: AircraftTraits): {
  maxSinkFactor: number;
  maxSpeedFactor: number;
  deckCaptureWindowM: number;
} {
  if (!traits.carrier) return { maxSinkFactor: 1, maxSpeedFactor: 1, deckCaptureWindowM: 0 };
  return {
    maxSinkFactor: 1.6,
    maxSpeedFactor: 1.25,
    deckCaptureWindowM: traits.tailhook ? 60 : 25,
  };
}

export interface ThermalState {
  /** 0..1+ heat index; >= 0.8 warning, >= 1 limit exceeded. */
  heatIndex: number;
  warning: boolean;
  limitExceeded: boolean;
  aboveCeiling: boolean;
}

/**
 * High-altitude / high-Mach thermal model: aerodynamic heating grows with
 * Mach^2 and is only partly relieved by thin air, so the fast high flyers
 * (Borealis-7 / Noctua-12 / Pallas-S) ride a real heat limit.
 */
export function thermalState(traits: AircraftTraits, mach: number, altitudeM: number): ThermalState {
  const { ceilingM, heatWarningMach, thermalLimitMach } = traits.thermal;
  const densityRelief = Math.exp(-Math.max(0, altitudeM) / 22000); // 1 at sea level
  const heating = Math.pow(mach / thermalLimitMach, 2) * (0.55 + 0.45 * densityRelief);
  const heatIndex = heating;
  return {
    heatIndex,
    warning: mach >= heatWarningMach || heatIndex >= 0.8,
    limitExceeded: heatIndex >= 1,
    aboveCeiling: altitudeM > ceilingM,
  };
}
