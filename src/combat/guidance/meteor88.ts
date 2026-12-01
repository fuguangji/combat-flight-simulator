/**
 * meteor88 guidance program — long-range ramjet BVR AAM: proportional navigation for energy-efficient long intercepts.
 * Tune the constants below; they only affect meteor88.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const METEOR88_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  /** Navigation constant N'. */
  navigationConstant: 3.5,
  /** Max commanded lateral acceleration (g). */
  maxG: 25,
  /** Augmented PN (uses target acceleration when supplied). */
  useAugmented: true,
  /** Lead time (s) used when the target is opening (no closing speed). */
  fallbackLeadTime: 2.5,
};

export function guideMeteor88(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, METEOR88_GUIDANCE, METEOR88_GUIDANCE.fallbackLeadTime);
}
