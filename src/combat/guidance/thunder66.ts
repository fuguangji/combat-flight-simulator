/**
 * stormlance66 guidance program — medium-range AAM: classic proportional navigation, N'=3.
 * Tune the constants below; they only affect stormlance66.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const STORMLANCE66_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  /** Navigation constant N'. */
  navigationConstant: 3,
  /** Max commanded lateral acceleration (g). */
  maxG: 20,
  /** Augmented PN (uses target acceleration when supplied). */
  useAugmented: true,
  /** Lead time (s) used when the target is opening (no closing speed). */
  fallbackLeadTime: 2.5,
};

export function guideStormlance66(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, STORMLANCE66_GUIDANCE, STORMLANCE66_GUIDANCE.fallbackLeadTime);
}
