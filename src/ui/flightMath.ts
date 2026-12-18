/**
 * Simple flight calculations taught in the tutorial — the same formulas the
 * game itself uses (HUD units, 3° glide path, approach speed = 1.18 × stall,
 * missile range scaling 1 spec km = 100 game m), as pure functions so the
 * interactive exercises and their answer checks share one implementation.
 */
export const MS_TO_KT = 1.943844;
export const KT_TO_MS = 1 / MS_TO_KT;
export const MS_TO_KMH = 3.6;
export const M_TO_FT = 3.28084;
export const GLIDE_ANGLE_DEG = 3;

export const msToKt = (ms: number): number => ms * MS_TO_KT;
export const ktToMs = (kt: number): number => kt * KT_TO_MS;
export const msToKmh = (ms: number): number => ms * MS_TO_KMH;
export const kmhToMs = (kmh: number): number => kmh / MS_TO_KMH;

/** Seconds to cover a distance at a (closing) speed. */
export function timeToCoverSec(distanceM: number, speedMps: number): number {
  return speedMps > 0 ? distanceM / speedMps : Infinity;
}

/** Fuel endurance in minutes at a burn rate (kg/min, as in aircraft specs). */
export function fuelEnduranceMin(fuelKg: number, burnKgPerMin: number): number {
  return burnKgPerMin > 0 ? fuelKg / burnKgPerMin : Infinity;
}

/** Still-air range (km) from endurance and ground speed. */
export function fuelRangeKm(fuelKg: number, burnKgPerMin: number, speedMps: number): number {
  return (fuelEnduranceMin(fuelKg, burnKgPerMin) * 60 * speedMps) / 1000;
}

/** Height on a 3° glide path at a distance from the threshold (m). */
export function glideHeightM(distanceM: number, angleDeg = GLIDE_ANGLE_DEG): number {
  return Math.max(0, distanceM) * Math.tan((angleDeg * Math.PI) / 180);
}

/** 1-in-60 rule approximation of glideHeightM: height ≈ distance / 19.1 for 3°. */
export function glideHeightApproxM(distanceM: number): number {
  return Math.max(0, distanceM) / 19.1;
}

/** Sink rate (m/s, positive down) to hold the glide path at a speed. */
export function glideSinkMps(speedMps: number, angleDeg = GLIDE_ANGLE_DEG): number {
  return speedMps * Math.sin((angleDeg * Math.PI) / 180);
}

/** Approach speed: 1.18 × stall, capped like autoland (94 m/s). */
export function approachSpeedMps(stallMps: number): number {
  return Math.min(94, stallMps * 1.18);
}

/** Stall speed grows with sqrt(weight): factor for a mass change. */
export function stallSpeedFactor(massKg: number, referenceMassKg: number): number {
  return referenceMassKg > 0 ? Math.sqrt(massKg / referenceMassKg) : 1;
}

/** Load factor in a level coordinated turn at a bank angle. */
export function turnLoadFactor(bankDeg: number): number {
  const cos = Math.cos((bankDeg * Math.PI) / 180);
  return cos > 0.05 ? 1 / cos : Infinity;
}

/** Turn radius (m) at a speed and bank angle: r = v² / (g·tan bank). */
export function turnRadiusM(speedMps: number, bankDeg: number): number {
  const tan = Math.tan((bankDeg * Math.PI) / 180);
  return tan > 0.01 ? (speedMps * speedMps) / (9.81 * tan) : Infinity;
}

/** Turn rate (deg/s) at a speed and bank angle. */
export function turnRateDegPerSec(speedMps: number, bankDeg: number): number {
  const r = turnRadiusM(speedMps, bankDeg);
  return Number.isFinite(r) && r > 0 ? (speedMps / r) * (180 / Math.PI) : 0;
}

/** Missile spec range (km) → in-game metres (1 km = 100 m scaling). */
export function missileGameRangeM(specKm: number): number {
  return specKm * 100;
}

/** Rough missile time of flight (s) at average speed. */
export function missileTimeOfFlightSec(rangeM: number, avgSpeedMps: number): number {
  return timeToCoverSec(rangeM, avgSpeedMps);
}

/** Check a numeric exercise answer within a relative tolerance. */
export function answerWithin(given: number, expected: number, relTol = 0.08): boolean {
  if (!Number.isFinite(given) || !Number.isFinite(expected)) return false;
  return Math.abs(given - expected) <= Math.max(1, Math.abs(expected) * relTol);
}
