import type { SeekerType } from './missileCatalog';

/**
 * Missile-defense (decoy seduction) difficulty model — batch A.
 *
 * The old model was a flat roll: `rng > effectiveDecoyResistance`, so pressing
 * chaff/flare on cue beat almost everything. This module makes a single decoy
 * a *maneuver* problem instead of a button press:
 *
 *   probability = odds(baseProbability
 *                      × timingFactor      (time-to-impact window + decoy age)
 *                      × geometryFactor    (beam aspect + lateral g)
 *                      × energyFactor      (target speed band)
 *                      × saturationFactor  (recent dispenses, diminishing)
 *                      × heatFactor × ewFactor × dualFactor)
 *
 * The factors are odds multipliers (1 = neutral reference), combined in
 * log-odds space so probabilities saturate instead of stacking past 100%.
 * The reference scenario for `baseProbability` is: correct decoy kind,
 * ordinary timing (~4 s to impact), straight flight (head-on or tail-chase
 * aspect, ~0 lateral g), ~220 m/s, first dispense, heat 0.7, no EW, and —
 * for dual seekers — a complete chaff+flare pair. Skilled defense (beam +
 * hard turn + best timing window) multiplies the odds by roughly 5×, which
 * lifts a modern seeker from ~18% to ~50% per decoy, while straight flight
 * with a panicked early/late press stays in single digits against it.
 *
 * Balance targets (single decoy, correct kind, heat 0.7, no EW):
 *   straight, ordinary timing : modern (resistance ≥ 0.8) 10–30%,
 *                               mid (0.5–0.7) 25–45%, Thornsting ~55%
 *   beam + 6 g + best timing  : modern 45–65%, mid 60–80%, Thornsting ≥ 75%
 *   far too early / too late  : roughly half (or less) of the best-timing
 *                               probability with the same geometry
 * No context reaches certainty: probability is capped at 0.86.
 */

/** Per-kind dispense cooldown (s). Slightly up from 0.35 so spam is slower. */
export const DECOY_COOLDOWN_SEC = 0.5;
/** Window (s) over which prior dispenses count toward saturation. */
export const RECENT_DISPENSE_WINDOW_SEC = 3;
/** Hard cap: even a perfect defense against an old seeker can fail. */
export const MAX_SEDUCTION_PROBABILITY = 0.86;

/** Structural subset of MissileDefinition this model needs (easy to fake in tests). */
export interface DecoySeductionDefinition {
  countermeasureResistance: number;
  seeker?: SeekerType;
  seekerModel?: { eccm: number };
}

export interface DecoySeductionContext {
  /** Missile-to-target range (m). */
  rangeM: number;
  /** Closing speed (m/s); positive when the range is shrinking. */
  closureMps: number;
  /** Target airspeed (m/s). */
  targetSpeedMps: number;
  /**
   * Target lateral acceleration in g: magnitude of the acceleration
   * component perpendicular to the velocity vector, divided by 9.81.
   * Straight level flight ≈ 0, a hard defensive turn ≈ 5–7.
   */
  lateralAccelG: number;
  /**
   * Aspect angle (deg, 0–180): angle between the target's velocity vector
   * and the line of sight from the target toward the missile.
   * 0° = flying straight at the missile (head-on), 90° = beam (velocity
   * perpendicular to the line of sight, best decoy separation),
   * 180° = flying straight away (tail chase).
   */
  aspectDeg: number;
  /** Seconds since this decoy was dispensed (flare burn / chaff drift). */
  decoyAgeSec: number;
  /**
   * Dispenses by the same owner in the last ~3 s *before* this decoy
   * (excluding this decoy, and excluding the opposite-kind half of a
   * chaff+flare pair dispensed together). Each one cuts the odds.
   */
  recentDispenses: number;
  /** Target IR heat signature (~0.2 cold … 0.7 cruise … 1.6 afterburner). */
  targetHeat: number;
  /** EW break-lock bonus (0 … ~0.32); only helps vs radar/dual seekers. */
  breakLockBonus: number;
  /**
   * Dual seekers only: true when chaff *and* flare are both present near
   * the target. A single kind against a dual seeker is heavily discounted.
   * Defaults to true; callers that know only one kind is out must pass false.
   */
  dualDecoyComplete?: boolean;
}

export interface DecoySeductionResult {
  /** Final per-decoy seduction probability, 0.01 … 0.86. */
  probability: number;
  /** Reference-scenario probability from resistance + ECCM alone. */
  baseProbability: number;
  /** Odds multiplier from the time-to-impact window and decoy age. */
  timingFactor: number;
  /** Odds multiplier from beam aspect and lateral g. */
  geometryFactor: number;
  /** Odds multiplier from the target speed band. */
  energyFactor: number;
  /** Odds multiplier from recent dispenses (diminishing returns). */
  saturationFactor: number;
  /** Odds multiplier from target heat (IR/dual seekers only). */
  heatFactor: number;
  /** Odds multiplier from EW break-lock bonus (radar/dual seekers only). */
  ewFactor: number;
  /** Odds multiplier for dual-seeker decoy completeness (0.42 if single). */
  dualFactor: number;
  /** rangeM / closureMps, or null when not closing. */
  timeToImpactSec: number | null;
  /** Compressed resistance actually used for the base probability. */
  effectiveResistance: number;
}

export type DecoyTimingWindow = 'too-late' | 'optimal' | 'ordinary' | 'too-early' | 'opening';

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

/** Piecewise-linear interpolation over sorted [x, y] points, clamped at the ends. */
function piecewise(points: readonly (readonly [number, number])[], x: number): number {
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i][0]) {
      const [x0, y0] = points[i - 1];
      const [x1, y1] = points[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return points[points.length - 1][1];
}

/** Estimated seconds to impact, or null when the missile is not closing. */
export function timeToImpactSec(rangeM: number, closureMps: number): number | null {
  if (!(closureMps > 5) || !(rangeM > 0)) return null;
  return rangeM / closureMps;
}

/** Coarse timing classification for HUD / warning cues. */
export function decoyTimingWindow(ttiSec: number | null): DecoyTimingWindow {
  if (ttiSec === null) return 'opening';
  if (ttiSec < 1) return 'too-late';
  if (ttiSec <= 3.5) return 'optimal';
  if (ttiSec <= 5.5) return 'ordinary';
  return 'too-early';
}

/**
 * Timing odds by time-to-impact. The decoy must still be burning / blooming
 * and angularly separated when the seeker commits: dispensing > ~6 s out
 * lets the flare burn out or the chaff drift behind and the seeker
 * reacquires; < ~0.7 s leaves no separation time at all. Best window is
 * roughly 1.3–3.5 s. Decoy age decays the factor further (a decoy rolled
 * late because the missile only just entered seeker range is already stale).
 */
const TIMING_POINTS: readonly (readonly [number, number])[] = [
  [0.25, 0.12],
  [0.5, 0.2],
  [0.7, 0.32],
  [1.0, 0.8],
  [1.3, 1.35],
  [1.6, 1.5],
  [2.8, 1.5],
  [3.5, 1.22],
  [4.5, 0.95],
  [5.5, 0.62],
  [6.5, 0.38],
  [8, 0.2],
  [11, 0.13],
];

/**
 * Energy odds by target speed. Too slow and the decoy cannot separate from
 * the airframe (and the jet cannot turn); the useful band is fast subsonic.
 * Overspeed is not rewarded — a very hot, fast target is if anything easier
 * for the seeker to keep.
 */
const ENERGY_POINTS: readonly (readonly [number, number])[] = [
  [0, 0.62],
  [80, 0.7],
  [140, 0.85],
  [200, 0.97],
  [250, 1.08],
  [320, 1.12],
  [420, 1.0],
  [550, 0.9],
];

/** Per-decoy seduction probability for one decoy against one missile. Pure. */
export function decoySeductionProbability(
  definition: DecoySeductionDefinition,
  context: DecoySeductionContext,
): DecoySeductionResult {
  // Compressed resistance: the catalog resistance is the main term and ECCM
  // a secondary one. (The legacy effectiveDecoyResistance stacks ECCM at
  // 0.5×, which pins modern seekers at the 0.98 clamp and leaves no room
  // for maneuver to matter; here Rimefang-12 lands at ~0.84, Stellarine-17
  // at ~0.86, Bolide-88 at ~0.57, Thornsting-5 at 0.35.)
  const effectiveResistance = clamp(
    definition.countermeasureResistance + (definition.seekerModel?.eccm ?? 0) * 0.12,
    0.05,
    0.95,
  );
  const baseProbability = clamp(
    0.95 - 1.25 * effectiveResistance + 0.4 * effectiveResistance * effectiveResistance,
    0.05,
    0.65,
  );

  const tti = timeToImpactSec(context.rangeM, context.closureMps);
  const ageFactor = Math.max(0.22, Math.exp(-0.3 * Math.max(0, context.decoyAgeSec)));
  const timingFactor = (tti === null ? 0.08 : piecewise(TIMING_POINTS, tti)) * ageFactor;

  // Beam aspect separates the decoy across the seeker's line of sight;
  // lateral g moves the airframe away from where the decoy was dropped.
  // Either alone helps; together they are the classic beam-and-break.
  const aspectDeg = clamp(Math.abs(context.aspectDeg) % 360, 0, 360);
  const foldedAspect = aspectDeg > 180 ? 360 - aspectDeg : aspectDeg;
  const beamness = Math.pow(Math.sin((foldedAspect * Math.PI) / 180), 1.2);
  const maneuver = Math.sqrt(clamp((context.lateralAccelG - 0.3) / 5.2, 0, 1));
  const geometryFactor = 1 + 0.55 * beamness + 0.45 * maneuver + 0.9 * beamness * maneuver;

  const energyFactor = piecewise(ENERGY_POINTS, Math.max(0, context.targetSpeedMps));

  // Spam is self-defeating: each recent dispense teaches the seeker
  // (track-while-scan / flare-rejection logic) and splits its attention
  // budget, so the marginal decoy is worth about 2/3 of the previous one.
  const saturationFactor = Math.pow(0.66, clamp(context.recentDispenses, 0, 8));

  const seeker = definition.seeker;
  const heatFactor = seeker === 'infrared' || seeker === 'dual'
    ? Math.exp(-0.55 * (clamp(context.targetHeat, 0, 1.6) - 0.7))
    : 1;
  const ewFactor = seeker === 'radar' || seeker === 'dual'
    ? Math.exp(3.1 * clamp(context.breakLockBonus, 0, 0.4))
    : 1;
  const dualFactor = seeker === 'dual' && context.dualDecoyComplete === false ? 0.42 : 1;

  const odds = (baseProbability / (1 - baseProbability))
    * timingFactor * geometryFactor * energyFactor * saturationFactor
    * heatFactor * ewFactor * dualFactor;
  const probability = clamp(odds / (1 + odds), 0.01, MAX_SEDUCTION_PROBABILITY);

  return {
    probability,
    baseProbability,
    timingFactor,
    geometryFactor,
    energyFactor,
    saturationFactor,
    heatFactor,
    ewFactor,
    dualFactor,
    timeToImpactSec: tti,
    effectiveResistance,
  };
}
