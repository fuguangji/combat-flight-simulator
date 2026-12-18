/**
 * Overspeed / structural-stress model — pure-function mirror of the Rust physics core.
 *
 * KEEP IN SYNC: every constant and formula here must match
 * `wasm/physics-engine/src/flight.rs` (the `overspeed_*` / `structural_*` / `buffet_level`
 * functions and the `OVERSPEED_*` constants). The Rust side is authoritative during flight;
 * this mirror exists for HUD prediction, tutorials, arcade entities and unit tests.
 *
 * Model summary (ratio = max(q/maxQ, mach/maxMach)):
 * - ratio > 1: structural stress (0..1) builds at 0.75e + 1.8e^2 per second, e = ratio - 1.
 *   ratio 1.1 reaches high stress (~0.75) in ~8 s; ratio 1.3 saturates in ~2.6 s.
 * - ratio < 0.95: stress recovers at 0.04/s. Between 0.95 and 1.0 it recovers only
 *   marginally (up to 0.01/s at 0.95, fading to 0 at 1.0).
 * - Structural damage (0..1, irreversible until reset) accumulates while stress > 0.55
 *   or ratio > 1.25. Sustained ratio 1.3 needs ~40 s to reach 0.5 damage; ratio >= 1.75
 *   is several times faster. Damage keeps accumulating while stress stays above 0.55,
 *   even after the speed comes back inside the limit, until the stress recovers.
 * - Buffet (0..1) rises with ratio (onset 0.95, full at 1.3) and with stress.
 * - Above ratio 1.08 the intake surges: thrust factor falls off and dips with a
 *   deterministic ~3.7 Hz oscillation (no randomness, replay-safe).
 * - Control authority scales with (1 - 0.35 * stress); the effective G limit scales
 *   with (1 - 0.30 * stress). Both also multiply the external damage-input factors.
 */

export const STRESS_RATE_LINEAR = 0.75;
export const STRESS_RATE_QUADRATIC = 1.8;
export const STRESS_RECOVERY_RATIO = 0.95;
export const STRESS_RECOVERY_RATE = 0.04; // per second below STRESS_RECOVERY_RATIO
export const STRESS_MICRO_RECOVERY_RATE = 0.01; // max per second in the 0.95..1.0 band

export const DAMAGE_STRESS_THRESHOLD = 0.55;
export const DAMAGE_RATIO_THRESHOLD = 1.25;
export const DAMAGE_STRESS_COEFF = 0.012; // per second at full stress
export const DAMAGE_RATIO_COEFF = 0.12; // x (ratio - 1.25)^2 per second
export const DAMAGE_EXTREME_RATIO = 1.5;
export const DAMAGE_EXTREME_COEFF = 0.35; // x (ratio - 1.5)^2 per second

export const BUFFET_RATIO_ONSET = 0.95;
export const BUFFET_RATIO_FULL = 1.3;
export const BUFFET_RATIO_WEIGHT = 0.7;
export const BUFFET_STRESS_WEIGHT = 0.5;

export const SURGE_ONSET_RATIO = 1.08;
export const SURGE_DEPTH = 0.45; // asymptotic thrust loss before the oscillation dip
export const SURGE_SCALE = 0.25; // ratio excess over which the loss develops
export const SURGE_DIP = 0.1; // max extra loss from the surge oscillation
export const SURGE_DIP_FULL_EXCESS = 0.25;
export const SURGE_ANGULAR_FREQUENCY = 23.0; // rad/s (~3.7 Hz), deterministic
export const THRUST_FACTOR_FLOOR = 0.25;

export const CONTROL_STRESS_LOSS = 0.35;
export const G_LIMIT_STRESS_LOSS = 0.3;

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Overspeed ratio: 1.0 = exactly at the structural q or Mach limit, whichever binds first. */
export function overspeedRatio(q: number, mach: number, maxQ: number, maxMach: number): number {
  const qRatio = maxQ > 0 && Number.isFinite(q) ? q / maxQ : 0;
  const machRatio = maxMach > 0 && Number.isFinite(mach) ? mach / maxMach : 0;
  return Math.max(0, qRatio, machRatio);
}

/** Advance structural stress (0..1) by `dt` seconds at a constant overspeed ratio. */
export function stepStructuralStress(stress: number, ratio: number, dt: number): number {
  const s = clamp01(stress);
  if (!(dt > 0) || !Number.isFinite(dt)) return s;
  const r = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
  let rate: number;
  if (r > 1) {
    const e = r - 1;
    rate = STRESS_RATE_LINEAR * e + STRESS_RATE_QUADRATIC * e * e;
  } else if (r < STRESS_RECOVERY_RATIO) {
    rate = -STRESS_RECOVERY_RATE;
  } else {
    // 0.95..1.0: only a marginal recovery, fading to zero at the limit.
    rate = (-STRESS_MICRO_RECOVERY_RATE * (1 - r)) / (1 - STRESS_RECOVERY_RATIO);
  }
  return clamp01(s + rate * dt);
}

/**
 * Structural damage accumulation rate (per second). Zero unless stress > 0.55 or
 * ratio > 1.25; damage itself never decreases (only reset clears it).
 */
export function structuralDamageRate(stress: number, ratio: number): number {
  const s = clamp01(stress);
  const r = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
  if (s <= DAMAGE_STRESS_THRESHOLD && r <= DAMAGE_RATIO_THRESHOLD) return 0;
  const stressTerm = Math.max(0, s - DAMAGE_STRESS_THRESHOLD) / (1 - DAMAGE_STRESS_THRESHOLD);
  const ratioExcess = Math.max(0, r - DAMAGE_RATIO_THRESHOLD);
  const extremeExcess = Math.max(0, r - DAMAGE_EXTREME_RATIO);
  return (
    DAMAGE_STRESS_COEFF * stressTerm * stressTerm +
    DAMAGE_RATIO_COEFF * ratioExcess * ratioExcess +
    DAMAGE_EXTREME_COEFF * extremeExcess * extremeExcess
  );
}

/** Advance structural damage (0..1, irreversible) by `dt` seconds. */
export function stepStructuralDamage(damage: number, stress: number, ratio: number, dt: number): number {
  const d = clamp01(damage);
  if (!(dt > 0) || !Number.isFinite(dt)) return d;
  return clamp01(d + structuralDamageRate(stress, ratio) * dt);
}

/** Buffet / airframe shake intensity 0..1 from the current ratio and accumulated stress. */
export function buffetLevel(ratio: number, stress: number): number {
  const r = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
  return clamp01(
    BUFFET_RATIO_WEIGHT * smoothstep(BUFFET_RATIO_ONSET, BUFFET_RATIO_FULL, r) +
      BUFFET_STRESS_WEIGHT * clamp01(stress),
  );
}

/**
 * Intake-surge thrust factor (before the external damage factor) at an overspeed ratio.
 * 1.0 up to ratio 1.08, then a smooth loss plus a deterministic oscillation dip;
 * `time` is simulated seconds. Monotonically non-increasing in ratio at any fixed time.
 */
export function overspeedThrustFactor(ratio: number, time: number): number {
  const r = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
  const excess = r - SURGE_ONSET_RATIO;
  if (excess <= 0) return 1;
  const base = 1 - SURGE_DEPTH * (1 - Math.exp(-excess / SURGE_SCALE));
  const dipAmplitude = SURGE_DIP * clamp01(excess / SURGE_DIP_FULL_EXCESS);
  const t = Number.isFinite(time) ? time : 0;
  const dip = dipAmplitude * (0.5 + 0.5 * Math.sin(SURGE_ANGULAR_FREQUENCY * t));
  return Math.max(THRUST_FACTOR_FLOOR, base - dip);
}

/** Effective thrust factor: external (battle-damage) factor times the overspeed surge factor. */
export function thrustFactorFor(ratio: number, time: number, damageThrustFactor: number): number {
  const damage = Number.isFinite(damageThrustFactor) ? Math.min(1, Math.max(0, damageThrustFactor)) : 1;
  return damage * overspeedThrustFactor(ratio, time);
}

/** Effective control-authority factor: external damage factor degraded by structural stress. */
export function controlFactorFor(stress: number, damageControlFactor: number): number {
  const damage = Number.isFinite(damageControlFactor) ? Math.min(1, Math.max(0, damageControlFactor)) : 1;
  return damage * (1 - CONTROL_STRESS_LOSS * clamp01(stress));
}

/** Effective G-limit factor: external damage factor degraded by structural stress. */
export function gLimitFactorFor(stress: number, damageGLimitFactor: number): number {
  const damage = Number.isFinite(damageGLimitFactor) ? Math.min(1, Math.max(0, damageGLimitFactor)) : 1;
  return damage * (1 - G_LIMIT_STRESS_LOSS * clamp01(stress));
}
