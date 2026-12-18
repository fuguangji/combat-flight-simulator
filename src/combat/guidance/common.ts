/**
 * Shared vector math and guidance-law building blocks used by every per-missile guidance program.
 * All `*Direction` helpers return a UNIT direction vector (the simulator's guidance contract).
 */
import type { Vec3 } from '../../core/math';
import type { GuidancePhase } from './seekerState';

export interface MissileGuidanceInput {
  position: Vec3;
  velocity: Vec3;
  targetPosition: Vec3;
  targetVelocity: Vec3;
  targetAcceleration?: Vec3; // optional, used by augmented PN
  deltaTime: number;
  gravity?: Vec3; // default none; e.g. [0, -9.81, 0]
  /** Seconds since launch (weave / profile shaping). */
  ageSeconds?: number;
  /** Seeker state-machine phase; midcourse and terminal laws differ. */
  guidancePhase?: GuidancePhase;
  /** Target IR heat signature (IR guidance weighting). */
  targetHeat?: number;
}

/** A missile-specific guidance program: returns the desired unit flight direction. */
export type MissileGuidanceProgram = (input: MissileGuidanceInput) => Vec3;

export const EPSILON = 1e-6;
export const G = 9.81;

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
export const normalize = (v: Vec3): Vec3 => {
  const mag = length(v);
  return mag > EPSILON ? scale(v, 1 / mag) : [1, 0, 0];
};
export const clampLength = (v: Vec3, maxLen: number): Vec3 => {
  const mag = length(v);
  return mag > maxLen ? scale(v, maxLen / mag) : v;
};

/** Closing speed along the line of sight (positive = closing). */
export function closingSpeed(input: MissileGuidanceInput): number {
  const relPos = subtract(input.targetPosition, input.position);
  const range = length(relPos);
  if (range <= EPSILON) return 0;
  return -dot(subtract(input.targetVelocity, input.velocity), scale(relPos, 1 / range));
}

/** Pure pursuit: point straight at the target's current position. */
export function purePursuitDirection(input: MissileGuidanceInput): Vec3 {
  return normalize(subtract(input.targetPosition, input.position));
}

/** Lead pursuit: aim at where the target will be after min(maxLeadTime, range/speed). */
export function leadPursuitDirection(input: MissileGuidanceInput, maxLeadTime: number, minSpeed = 50): Vec3 {
  const relPos = subtract(input.targetPosition, input.position);
  const dist = length(relPos);
  const speed = Math.max(length(input.velocity), minSpeed);
  const leadTime = Math.min(maxLeadTime, dist / speed);
  return normalize(add(relPos, scale(input.targetVelocity, leadTime)));
}

export interface ProNavParams {
  navigationConstant: number; // N', usually 3–5
  maxG: number; // commanded-acceleration limit (g)
  useAugmented: boolean; // add 0.5·N·a_target⊥ (APN)
  minClosingSpeed?: number; // floor on Vc (m/s), default 10
  terminalRange?: number; // below this range fall back to pure pursuit (m), default 5
}

/** True proportional navigation commanded acceleration (m/s²). */
export function proNavAcceleration(input: MissileGuidanceInput, p: ProNavParams): Vec3 {
  const relPos = subtract(input.targetPosition, input.position);
  const range = length(relPos);
  if (range < (p.terminalRange ?? 5)) return scale(purePursuitDirection(input), p.maxG * G * 0.6);
  const los = scale(relPos, 1 / range);
  const relVel = subtract(input.targetVelocity, input.velocity);
  const vc = -dot(relVel, los);
  const omega = scale(cross(relPos, relVel), 1 / (range * range));
  let accel = scale(cross(omega, los), p.navigationConstant * Math.max(vc, p.minClosingSpeed ?? 10));
  if (p.useAugmented && input.targetAcceleration) {
    const perp = subtract(input.targetAcceleration, scale(los, dot(input.targetAcceleration, los)));
    accel = add(accel, scale(perp, 0.5 * p.navigationConstant));
  }
  if (input.gravity) accel = subtract(accel, input.gravity);
  return clampLength(accel, p.maxG * G);
}

/** Integrate a commanded acceleration over one step and return the resulting unit direction. */
export function directionFromAcceleration(input: MissileGuidanceInput, accel: Vec3): Vec3 {
  return normalize(add(input.velocity, scale(accel, input.deltaTime)));
}

/**
 * PN direction with the simulator's safety fallbacks: zero range keeps current heading,
 * an opening target (no closing speed) switches to lead pursuit with `fallbackLeadTime`.
 */
export function proNavDirection(input: MissileGuidanceInput, p: ProNavParams, fallbackLeadTime = 2.5): Vec3 {
  const range = length(subtract(input.targetPosition, input.position));
  if (range <= EPSILON) return normalize(input.velocity);
  if (closingSpeed(input) <= 0) return leadPursuitDirection(input, fallbackLeadTime);
  return directionFromAcceleration(input, proNavAcceleration(input, p));
}

/** Range to the aim point, metres. */
export function rangeToAim(input: MissileGuidanceInput): number {
  return length(subtract(input.targetPosition, input.position));
}

/** Copy of the input aimed at a shaped point (loft / top-attack / skim). */
export function withAimPoint(input: MissileGuidanceInput, aim: Vec3, aimVelocity?: Vec3): MissileGuidanceInput {
  return { ...input, targetPosition: aim, targetVelocity: aimVelocity ?? input.targetVelocity };
}

/** Aim point raised above the target for loft / top-attack profiles. */
export function raisedAim(input: MissileGuidanceInput, raiseM: number): Vec3 {
  const aim: Vec3 = [...input.targetPosition];
  aim[1] += raiseM;
  return aim;
}

/**
 * True intercept direction: solve |relPos + vTarget*t| = speed*t for the
 * smallest positive t (constant-velocity target), falling back to lead
 * pursuit when no intercept solution exists.
 */
export function interceptDirection(input: MissileGuidanceInput): Vec3 {
  const relPos = subtract(input.targetPosition, input.position);
  const speed = Math.max(length(input.velocity), 50);
  const a = dot(input.targetVelocity, input.targetVelocity) - speed * speed;
  const b = 2 * dot(relPos, input.targetVelocity);
  const c = dot(relPos, relPos);
  let t = -1;
  if (Math.abs(a) < EPSILON) {
    if (Math.abs(b) > EPSILON) t = -c / b;
  } else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      const t1 = (-b - root) / (2 * a);
      const t2 = (-b + root) / (2 * a);
      t = t1 > 0 && t2 > 0 ? Math.min(t1, t2) : Math.max(t1, t2);
    }
  }
  if (t <= 0) return leadPursuitDirection(input, 3);
  return normalize(add(relPos, scale(input.targetVelocity, t)));
}
