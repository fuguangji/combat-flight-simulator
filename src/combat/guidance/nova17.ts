/**
 * stellarine17 guidance — imaging-IR dogfight missile (LOAL, TVC).
 * The imaging seeker tracks the airframe, so the law is augmented PN with a
 * high navigation constant for the endgame snap; acquisition itself (lock-on
 * after launch, 90 deg basket, heat-limited range) lives in seekerState.ts.
 */
import type { Vec3 } from '../../core/math';
import { proNavDirection, type MissileGuidanceInput, type ProNavParams } from './common';

export const STELLARINE17_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  navigationConstant: 3.6,
  maxG: 50,
  useAugmented: true,
  fallbackLeadTime: 2.5,
};

export function guideStellarine17(input: MissileGuidanceInput): Vec3 {
  return proNavDirection(input, STELLARINE17_GUIDANCE, STELLARINE17_GUIDANCE.fallbackLeadTime);
}
