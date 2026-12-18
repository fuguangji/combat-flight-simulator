/**
 * stellarine17 guidance program — short-range IR dogfight AAM: proportional navigation, modest N' for a smooth, agile intercept.
 * Tune the constants below; they only affect stellarine17.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const STELLARINE17_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  /** Navigation constant N'. */
  navigationConstant: 3.2,
  /** Max commanded lateral acceleration (g). */
  maxG: 50,
  /** Augmented PN (uses target acceleration when supplied). */
  useAugmented: true,
  /** Lead time (s) used when the target is opening (no closing speed). */
  fallbackLeadTime: 2.5,
};

export function guideStellarine17(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, STELLARINE17_GUIDANCE, STELLARINE17_GUIDANCE.fallbackLeadTime);
}
