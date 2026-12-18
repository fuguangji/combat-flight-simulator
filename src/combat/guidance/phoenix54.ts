/**
 * emberwing54 guidance — very-long-range interceptor. Semi-active radar
 * cruise on a high loft (illumination requirement in seekerState.ts), then
 * the active seeker dives from altitude onto the target in the terminal
 * phase, trading height for endgame speed.
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, proNavDirection, raisedAim, rangeToAim, withAimPoint,
  type MissileGuidanceInput, type ProNavParams,
} from './common';

export const EMBERWING54_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  navigationConstant: 3.4,
  maxG: 25,
  useAugmented: true,
  fallbackLeadTime: 2.5,
};

export function guideEmberwing54(input: MissileGuidanceInput): Vec3 {
  if (input.guidancePhase === 'terminal') {
    return proNavDirection(input, EMBERWING54_GUIDANCE, EMBERWING54_GUIDANCE.fallbackLeadTime);
  }
  // High loft: climb well above the line of sight for the long cruise.
  const range = rangeToAim(input);
  const raise = range > 1500 ? Math.min(1400, range * 0.25) : Math.max(0, (range - 700) * 0.2);
  return interceptDirection(withAimPoint(input, raisedAim(input, raise)));
}
