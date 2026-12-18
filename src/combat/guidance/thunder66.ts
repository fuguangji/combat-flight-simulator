/**
 * stormlance66 guidance — anti-radiation missile. It homes passively on the
 * radar emission (or the GPS memory coordinate after shutdown, decided in
 * seekerState.ts) on a lofted profile that dives steeply onto the antenna.
 * Chaff cannot seduce a passive seeker.
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, proNavDirection, raisedAim, rangeToAim, withAimPoint,
  type MissileGuidanceInput, type ProNavParams,
} from './common';

export const STORMLANCE66_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  navigationConstant: 3,
  maxG: 20,
  useAugmented: false,
  fallbackLeadTime: 2.5,
};

export function guideStormlance66(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  if (range > 1800) {
    // Lofted approach so the terminal dive comes down on the emitter.
    return interceptDirection(withAimPoint(input, raisedAim(input, Math.min(700, range * 0.15))));
  }
  return proNavDirection(input, STORMLANCE66_GUIDANCE, STORMLANCE66_GUIDANCE.fallbackLeadTime);
}
