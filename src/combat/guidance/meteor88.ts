/**
 * bolide88 guidance — ramjet BVR missile. Midcourse is inertial flight
 * corrected by datalink: an energy-efficient lofted intercept of the
 * predicted point. Inside terminal range the active seeker takes over with
 * proportional navigation and the missile is fire-and-forget (phase and
 * chaff susceptibility come from seekerState.ts).
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, proNavDirection, raisedAim, rangeToAim, withAimPoint,
  type MissileGuidanceInput, type ProNavParams,
} from './common';

export const BOLIDE88_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  navigationConstant: 3.5,
  maxG: 30,
  useAugmented: true,
  fallbackLeadTime: 2.5,
};

export function guideBolide88(input: MissileGuidanceInput): Vec3 {
  if (input.guidancePhase === 'terminal') {
    return proNavDirection(input, BOLIDE88_GUIDANCE, BOLIDE88_GUIDANCE.fallbackLeadTime);
  }
  // Loft above the line of sight while far out, settling onto the intercept.
  const range = rangeToAim(input);
  const raise = range > 2500 ? Math.min(900, range * 0.18) : Math.max(0, (range - 900) * 0.12);
  return interceptDirection(withAimPoint(input, raisedAim(input, raise)));
}
