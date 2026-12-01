/**
 * ironhammer20 guidance program — heavy bunker-buster: lead pursuit, medium-short horizon.
 * Tune the constants below; they only affect ironhammer20.
 */
import type { Vec3 } from '../../core/math';
import { leadPursuitDirection, type MissileGuidanceInput } from './common';

export const IRONHAMMER20_GUIDANCE = {
  /** Maximum prediction horizon (s) for the intercept point. */
  maxLeadTime: 1.8,
  /** Speed floor (m/s) used for time-to-go when the missile is still slow off the rail. */
  minSpeed: 50,
} as const;

export function guideIronhammer20(input: MissileGuidanceInput): Vec3 {
  return leadPursuitDirection(input, IRONHAMMER20_GUIDANCE.maxLeadTime, IRONHAMMER20_GUIDANCE.minSpeed);
}
