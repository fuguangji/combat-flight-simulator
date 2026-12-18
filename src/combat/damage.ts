/**
 * Airframe damage model (batch A): health fraction drives graded performance
 * loss for the player and AI alike. Pure logic — the arcade layer owns the
 * health values, physics receives thrust/control/G/leak factors, HUD/MFD read
 * the same effects object, and tests pin the tier table.
 *
 * Tiers by remaining health fraction:
 *   >0.75  light   — cosmetic, small sensor loss
 *   >0.50  moderate — thrust/control/radar measurably down, fuel leak starts
 *   >0.25  heavy   — big losses, weapon faults, autopilot unreliable
 *   <=0.25 critical — barely flyable, gear/autopilot may be dead, fire risk
 * Effects interpolate continuously inside the curve so every hit matters,
 * while the tier label gives the pilot a readable state.
 */

export type DamageTier = 'intact' | 'light' | 'moderate' | 'heavy' | 'critical' | 'destroyed';
export type DamageSource = 'missile' | 'cannon' | 'overspeed' | 'collision' | 'unknown';
export type SubsystemId = 'engine' | 'flightControls' | 'sensors' | 'weapons' | 'fuel' | 'gear' | 'autopilot';

export interface SubsystemState {
  id: SubsystemId;
  label: string;
  /** 0..1 health of this subsystem. */
  health: number;
  status: 'OK' | 'DEGRADED' | 'FAILED';
}

export interface DamageEffects {
  healthFraction: number;
  tier: DamageTier;
  tierLabel: string;
  /** Multipliers (1 = intact). */
  thrustFactor: number;
  controlFactor: number;
  rollFactor: number;
  maxGFactor: number;
  radarRangeFactor: number;
  lockRangeFactor: number;
  /** Probability a weapon launch / cannon burst faults (0..0.5). */
  weaponFailureChance: number;
  /** Extra fuel burn from leaks, kg per minute. */
  fuelLeakKgMin: number;
  gearOk: boolean;
  autopilotOk: boolean;
  /** 0 none, 1 light smoke, 2 heavy smoke, 3 fire. */
  smokeLevel: 0 | 1 | 2 | 3;
  subsystems: SubsystemState[];
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Piecewise-linear curve through [healthFraction, value] knots (descending x). */
function curve(knots: readonly (readonly [number, number])[], x: number): number {
  if (x >= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [x1, y1] = knots[i];
    if (x >= x1) {
      const [x0, y0] = knots[i - 1];
      return lerp(y1, y0, (x - x1) / (x0 - x1));
    }
  }
  return knots[knots.length - 1][1];
}

export function damageTier(healthFraction: number): DamageTier {
  const f = clamp01(healthFraction);
  if (f <= 0) return 'destroyed';
  if (f > 0.92) return 'intact';
  if (f > 0.75) return 'light';
  if (f > 0.5) return 'moderate';
  if (f > 0.25) return 'heavy';
  return 'critical';
}

export const DAMAGE_TIER_LABEL: Record<DamageTier, string> = {
  intact: '完整 INTACT',
  light: '輕損 LIGHT',
  moderate: '中損 MODERATE',
  heavy: '重損 HEAVY',
  critical: '危急 CRITICAL',
  destroyed: '摧毀 DESTROYED',
};

/**
 * Deterministic per-subsystem health: each subsystem has its own damage
 * onset so the SYS page shows a believable spread instead of identical bars.
 * `seed` (aircraft id hash) shifts onsets slightly per airframe.
 */
const SUBSYSTEMS: readonly { id: SubsystemId; label: string; onset: number; floor: number }[] = [
  { id: 'engine', label: '引擎 ENGINE', onset: 0.85, floor: 0.25 },
  { id: 'flightControls', label: '飛控 FLT CTRL', onset: 0.8, floor: 0.3 },
  { id: 'sensors', label: '感測器 SENSORS', onset: 0.92, floor: 0.2 },
  { id: 'weapons', label: '武器 WEAPONS', onset: 0.75, floor: 0.35 },
  { id: 'fuel', label: '燃油 FUEL', onset: 0.7, floor: 0.4 },
  { id: 'gear', label: '起落架 GEAR', onset: 0.45, floor: 0 },
  { id: 'autopilot', label: '自動駕駛 AUTOPILOT', onset: 0.55, floor: 0 },
];

export function subsystemStates(healthFraction: number, seed = 0): SubsystemState[] {
  const f = clamp01(healthFraction);
  return SUBSYSTEMS.map((sub, i) => {
    const shift = (((seed + i * 37) % 11) - 5) * 0.012; // deterministic ±0.06 onset spread
    const onset = Math.max(0.2, Math.min(0.98, sub.onset + shift));
    const health = f >= onset
      ? 1
      : Math.max(sub.floor, sub.floor + (1 - sub.floor) * (f / onset) ** 1.4);
    return {
      id: sub.id,
      label: sub.label,
      health,
      status: health > 0.75 ? 'OK' : health > 0.35 ? 'DEGRADED' : 'FAILED',
    } satisfies SubsystemState;
  });
}

export function damageEffects(healthFraction: number, seed = 0): DamageEffects {
  const f = clamp01(healthFraction);
  const tier = damageTier(f);
  const subsystems = subsystemStates(f, seed);
  const sub = (id: SubsystemId): number => subsystems.find((s) => s.id === id)?.health ?? 1;
  return {
    healthFraction: f,
    tier,
    tierLabel: DAMAGE_TIER_LABEL[tier],
    // Engine: full until ~85%, ~72% at half health, ~45% critical.
    thrustFactor: curve([[1, 1], [0.85, 0.97], [0.5, 0.72], [0.25, 0.55], [0, 0.35]], f)
      * (0.75 + 0.25 * sub('engine')),
    controlFactor: curve([[1, 1], [0.8, 0.94], [0.5, 0.74], [0.25, 0.55], [0, 0.4]], f),
    rollFactor: curve([[1, 1], [0.75, 0.9], [0.5, 0.66], [0.25, 0.45], [0, 0.3]], f),
    maxGFactor: curve([[1, 1], [0.75, 0.88], [0.5, 0.7], [0.25, 0.52], [0, 0.4]], f),
    radarRangeFactor: curve([[1, 1], [0.9, 0.92], [0.5, 0.62], [0.25, 0.45], [0, 0.3]], f),
    lockRangeFactor: curve([[1, 1], [0.9, 0.9], [0.5, 0.6], [0.25, 0.42], [0, 0.28]], f),
    weaponFailureChance: curve([[1, 0], [0.75, 0.02], [0.5, 0.1], [0.25, 0.24], [0, 0.5]], f),
    fuelLeakKgMin: curve([[1, 0], [0.7, 0], [0.5, 18], [0.25, 55], [0, 120]], f),
    gearOk: sub('gear') > 0.35,
    autopilotOk: sub('autopilot') > 0.35,
    smokeLevel: f > 0.6 ? 0 : f > 0.4 ? 1 : f > 0.22 ? 2 : f > 0 ? 3 : 0,
    subsystems,
  };
}

/** AI weakening from damage: manoeuvre authority and launch cadence scale. */
export function aiDamageFactors(healthFraction: number): {
  maneuverFactor: number;
  launchIntervalFactor: number;
  dispenseFactor: number;
} {
  const e = damageEffects(healthFraction);
  return {
    maneuverFactor: Math.min(e.controlFactor, e.rollFactor) * (0.7 + 0.3 * e.thrustFactor),
    // Damaged AI shoots less often: interval multiplier >1.
    launchIntervalFactor: 1 + (1 - e.healthFraction) * 1.6,
    dispenseFactor: 0.5 + 0.5 * e.controlFactor,
  };
}

/** Player health pool from armour hit points (same scale as contacts). */
export function playerMaxHealth(armorHitPoints: number): number {
  return Math.max(4, armorHitPoints);
}
