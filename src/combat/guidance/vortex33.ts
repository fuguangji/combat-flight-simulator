/**
 * maelstrom33 guidance program — multi-role AGM: lead pursuit with a medium prediction horizon.
 * Tune the constants below; they only affect maelstrom33.
 */
import type { Vec3 } from '../../core/math';
import { leadPursuitDirection, type MissileGuidanceInput } from './common';

export const MAELSTROM33_GUIDANCE = {
  /** Maximum prediction horizon (s) for the intercept point. */
  maxLeadTime: 2,
  /** Speed floor (m/s) used for time-to-go when the missile is still slow off the rail. */
  minSpeed: 50,
} as const;

export function guideMaelstrom33(input: MissileGuidanceInput): Vec3 {
  return leadPursuitDirection(input, MAELSTROM33_GUIDANCE.maxLeadTime, MAELSTROM33_GUIDANCE.minSpeed);
}
