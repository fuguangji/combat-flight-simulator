/**
 * gungnir01 guidance program — heavy stand-off strike missile: lead pursuit with a long prediction horizon.
 * Tune the constants below; they only affect gungnir01.
 */
import type { Vec3 } from '../../core/math';
import { leadPursuitDirection, type MissileGuidanceInput } from './common';

export const GUNGNIR01_GUIDANCE = {
  /** Maximum prediction horizon (s) for the intercept point. */
  maxLeadTime: 3,
  /** Speed floor (m/s) used for time-to-go when the missile is still slow off the rail. */
  minSpeed: 50,
} as const;

export function guideGungnir01(input: MissileGuidanceInput): Vec3 {
  return leadPursuitDirection(input, GUNGNIR01_GUIDANCE.maxLeadTime, GUNGNIR01_GUIDANCE.minSpeed);
}
