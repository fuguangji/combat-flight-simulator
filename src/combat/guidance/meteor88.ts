/**
 * bolide88 guidance program — long-range ramjet BVR AAM: proportional navigation for energy-efficient long intercepts.
 * Tune the constants below; they only affect bolide88.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const BOLIDE88_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  /** Navigation constant N'. */
  navigationConstant: 3.5,
  /** Max commanded lateral acceleration (g). */
  maxG: 30,
  /** Augmented PN (uses target acceleration when supplied). */
  useAugmented: true,
  /** Lead time (s) used when the target is opening (no closing speed). */
  fallbackLeadTime: 2.5,
};

export function guideBolide88(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, BOLIDE88_GUIDANCE, BOLIDE88_GUIDANCE.fallbackLeadTime);
}
