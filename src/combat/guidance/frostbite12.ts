/**
 * rimefang12 guidance program — IR AAM: low-gain proportional navigation (gentle corrections).
 * Tune the constants below; they only affect rimefang12.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const RIMEFANG12_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  /** Navigation constant N'. */
  navigationConstant: 2.8,
  /** Max commanded lateral acceleration (g). */
  maxG: 40,
  /** Augmented PN (uses target acceleration when supplied). */
  useAugmented: true,
  /** Lead time (s) used when the target is opening (no closing speed). */
  fallbackLeadTime: 2.5,
};

export function guideRimefang12(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, RIMEFANG12_GUIDANCE, RIMEFANG12_GUIDANCE.fallbackLeadTime);
}
