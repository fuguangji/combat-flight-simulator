/**
 * vortex33 guidance program — multi-role AGM: lead pursuit with a medium prediction horizon.
 * Tune the constants below; they only affect vortex33.
 */
import type { Vec3 } from '../../core/math';
import { leadPursuitDirection, type MissileGuidanceInput } from './common';

export const VORTEX33_GUIDANCE = {
  /** Maximum prediction horizon (s) for the intercept point. */
  maxLeadTime: 2,
  /** Speed floor (m/s) used for time-to-go when the missile is still slow off the rail. */
  minSpeed: 50,
} as const;

export function guideVortex33(input: MissileGuidanceInput): Vec3 {
  return leadPursuitDirection(input, VORTEX33_GUIDANCE.maxLeadTime, VORTEX33_GUIDANCE.minSpeed);
}
