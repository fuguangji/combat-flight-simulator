/**
 * phoenix54 guidance program — long-range interceptor AAM: proportional navigation.
 * Tune the constants below; they only affect phoenix54.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const PHOENIX54_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  /** Navigation constant N'. */
  navigationConstant: 3.4,
  /** Max commanded lateral acceleration (g). */
  maxG: 25,
  /** Augmented PN (uses target acceleration when supplied). */
  useAugmented: true,
  /** Lead time (s) used when the target is opening (no closing speed). */
  fallbackLeadTime: 2.5,
};

export function guidePhoenix54(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, PHOENIX54_GUIDANCE, PHOENIX54_GUIDANCE.fallbackLeadTime);
}
