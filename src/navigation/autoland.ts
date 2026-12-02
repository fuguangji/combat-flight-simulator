import { LANDING } from '../world/sites';

/**
 * Autoland ("blind landing"): flies the 3° approach computed by landingGuidance.ts down to a flare,
 * using only the localizer / glide-slope numbers, so it works in any visibility.
 *
 * The control law is validated against the real Rust flight model in
 * wasm/physics-engine/tests/autoland.rs (same constants, same structure). Keep both in sync;
 * tests/autoland.test.ts pins a few numeric "golden" outputs of the Rust version.
 */

const GLIDE = (3 * Math.PI) / 180;
/** Approach speed as a multiple of the 1 g stall speed. */
export const APPROACH_SPEED_RATIO = 1.18;
/** Never plan an approach faster than this (the touchdown limit is LANDING.maxSpeed). */
export const APPROACH_SPEED_CAP = 94;
/** Heavier than this (stall speed, m/s) the aircraft cannot meet the touchdown speed limit reliably. */
export const MAX_AUTOLAND_STALL_SPEED = 80;
/** Where on the runway the glide path aims (metres past the threshold). */
export const RUNWAY_AIM_DISTANCE = 300;
export const CARRIER_AIM_DISTANCE = 110;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

export interface AutolandState {
  /** Integrators; create with {@link createAutolandState} on every engagement. */
  iPitch: number;
  iThrottle: number;
  iLateral: number;
}

export function createAutolandState(): AutolandState {
  return { iPitch: 0, iThrottle: 0, iLateral: 0 };
}

export interface AutolandInput {
  /** Metres before the threshold along the approach (negative = past it). */
  distanceAlong: number;
  /** Metres right of the centreline (positive = right of the landing direction). */
  lateralError: number;
  /** Landing direction, radians (0 = north). */
  course: number;
  /** Height of the aircraft reference point above the landing surface, m. */
  height: number;
  verticalSpeed: number;
  airspeed: number;
  beta: number;
  pitch: number;
  roll: number;
  heading: number;
  /** Body rates [roll, yaw, pitch] in rad/s. */
  rates: readonly [number, number, number];
  approachSpeed: number;
  aimDistance: number;
  dt: number;
}

export interface AutolandCommand {
  throttle: number;
  pitch: number;
  roll: number;
  yaw: number;
}

/** 1 g stall speed (m/s) from the aircraft's physics block and current mass. */
export function stallSpeed(physics: Record<string, number | number[][]>, fuelKg: number): number {
  const num = (k: string): number => Number(physics[k]);
  const mass = num('empty_mass') + Math.max(0, fuelKg);
  const clMax = num('cl0') + num('cl_alpha') * num('alpha_stall');
  return Math.sqrt((2 * mass * 9.81) / (1.225 * num('wing_area') * clMax));
}

export function approachSpeed(vStall: number): number {
  return Math.min(APPROACH_SPEED_CAP, vStall * APPROACH_SPEED_RATIO);
}

export function autolandAvailable(vStall: number): boolean {
  return Number.isFinite(vStall) && vStall <= MAX_AUTOLAND_STALL_SPEED;
}

export function autolandAdvice(vStall: number): string {
  return autolandAvailable(vStall)
    ? 'AUTOLAND READY · APPROACH ' + Math.round(approachSpeed(vStall) * 1.943844) + ' KT'
    : `AUTOLAND LOCKED · TOO HEAVY (STALL ${Math.round(vStall)} m/s, LIMIT ${MAX_AUTOLAND_STALL_SPEED}) · BURN FUEL`;
}

export function autolandCommand(state: AutolandState, input: AutolandInput): AutolandCommand {
  const v = Math.max(30, input.airspeed);
  const h = input.height;
  const dt = clamp(input.dt, 0, 0.1);
  const [p, r, q] = input.rates;

  // Lateral: aim at the extended centreline; the integrator absorbs a steady crosswind.
  state.iLateral = clamp(state.iLateral + input.lateralError * dt * 0.00006, -0.12, 0.12);
  const offset = clamp(-input.lateralError * 0.0035 - state.iLateral, -0.6, 0.6);
  const headingError = wrapPi(input.course + offset - input.heading);
  const bankLimit = h < 15 ? 0.1 : 0.38; // gentle wings-level bank near the ground (touchdown limit 10°)
  const bankCommand = clamp(headingError * 1.6, -bankLimit, bankLimit);
  const roll = clamp((bankCommand - input.roll) * 2.1 - p * 0.22, -0.85, 0.85);
  const yaw = clamp(-input.beta * 2.5 - r * 0.08, -0.3, 0.3);

  // Vertical: track a flight-path angle that follows the glide slope, then flare.
  const glideHeight = Math.max(0, input.distanceAlong + input.aimDistance) * Math.tan(GLIDE);
  const glideError = h - glideHeight;
  let gammaCommand = input.distanceAlong > -input.aimDistance ? clamp(-GLIDE - glideError * 0.0018, -0.09, 0.05) : -0.02;
  if (h < 24) {
    const sink = clamp(h * 0.07 + 0.8, 0.8, 2.4);
    gammaCommand = Math.asin(-sink / v);
  }
  const gamma = Math.asin(clamp(input.verticalSpeed / v, -1, 1));
  const gammaError = gammaCommand - gamma;
  state.iPitch = clamp(state.iPitch + gammaError * dt * 0.6, -0.25, 0.25);
  const pitch = clamp(gammaError * 7 + state.iPitch - q * 0.5, -0.8, 0.8);

  // Speed: hold the approach speed, slightly slower in the flare, idle just before touchdown.
  const targetSpeed = h < 24 ? input.approachSpeed - 4 : input.approachSpeed;
  const speedError = targetSpeed - v;
  state.iThrottle = clamp(state.iThrottle + speedError * dt * 0.006, -0.3, 0.5);
  let throttle = clamp(0.4 + speedError * 0.04 + state.iThrottle, 0, 1);
  if (h < 1.5) throttle = 0;
  return { throttle, pitch, roll, yaw };
}

/** Touchdown limits, re-exported so the UI can show them next to the autoland advice. */
export const AUTOLAND_TOUCHDOWN_LIMITS = LANDING;
