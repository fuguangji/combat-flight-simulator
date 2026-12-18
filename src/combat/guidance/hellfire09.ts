/**
 * emberfall09 guidance program — anti-armour AGM: lead pursuit with a short horizon (slow ground targets).
 * Tune the constants below; they only affect emberfall09.
 */
import type { Vec3 } from '../../core/math';
import { leadPursuitDirection, type MissileGuidanceInput } from './common';

export const EMBERFALL09_GUIDANCE = {
  /** Maximum prediction horizon (s) for the intercept point. */
  maxLeadTime: 1.4,
  /** Speed floor (m/s) used for time-to-go when the missile is still slow off the rail. */
  minSpeed: 50,
} as const;

export function guideEmberfall09(input: MissileGuidanceInput): Vec3 {
  return leadPursuitDirection(input, EMBERFALL09_GUIDANCE.maxLeadTime, EMBERFALL09_GUIDANCE.minSpeed);
}
