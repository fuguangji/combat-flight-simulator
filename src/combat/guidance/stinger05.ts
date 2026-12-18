/**
 * thornsting05 guidance program — very short-range, highly agile AAM: pure pursuit.
 * It has the highest turn rate in the catalog, so it simply chases the target's current position.
 * Tune the constants below; they only affect thornsting05.
 */
import type { Vec3 } from '../../core/math';
import { purePursuitDirection, type MissileGuidanceInput } from './common';

export const THORNSTING05_GUIDANCE = {
  /** Pure pursuit has no gain; kept as a hook for future seeker tuning. */
  program: 'pure-pursuit',
} as const;

export function guideThornsting05(input: MissileGuidanceInput): Vec3 {
  return purePursuitDirection(input);
}
