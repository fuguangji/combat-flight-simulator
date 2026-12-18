/**
 * rimefang12 guidance — datalink BVR missile (A shoots, B guides). Midcourse
 * flies a gentle, energy-efficient intercept of the third-party datalink
 * track; the dual-mode terminal seeker uses high-gain PN with strong ECCM
 * (decoy resistance in seekerState.ts).
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, proNavDirection, raisedAim, rangeToAim, withAimPoint,
  type MissileGuidanceInput, type ProNavParams,
} from './common';

export const RIMEFANG12_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  navigationConstant: 3.8,
  maxG: 40,
  useAugmented: true,
  fallbackLeadTime: 2.5,
};

export function guideRimefang12(input: MissileGuidanceInput): Vec3 {
  if (input.guidancePhase === 'terminal') {
    return proNavDirection(input, RIMEFANG12_GUIDANCE, RIMEFANG12_GUIDANCE.fallbackLeadTime);
  }
  const range = rangeToAim(input);
  const raise = range > 2000 ? Math.min(600, range * 0.12) : 0;
  return interceptDirection(withAimPoint(input, raisedAim(input, raise)));
}
