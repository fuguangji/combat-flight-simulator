/**
 * skyreaver91 guidance — dual-pulse very-long-range AAM. Midcourse is a
 * steep energy-conserving loft on the datalink picture (higher and longer
 * than Bolide-88's), holding altitude until the geometry lets it dive; the
 * second pulse and the active seeker arrive together in the terminal
 * phase, where plain PN with a modest navigation constant trades agility
 * for endgame speed.
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, proNavDirection, raisedAim, rangeToAim, withAimPoint,
  type MissileGuidanceInput, type ProNavParams,
} from './common';

export const SKYREAVER91_GUIDANCE: Readonly<ProNavParams & {
  fallbackLeadTime: number;
  /** Peak loft height above the line of sight, metres. */
  loftRaiseM: number;
  /** Range where the dive onto the intercept begins, metres. */
  diveRangeM: number;
}> = {
  navigationConstant: 3.1,
  maxG: 22,
  useAugmented: false,
  fallbackLeadTime: 3,
  loftRaiseM: 1600,
  diveRangeM: 4200,
};

export function guideSkyreaver91(input: MissileGuidanceInput): Vec3 {
  if (input.guidancePhase === 'terminal') {
    return proNavDirection(input, SKYREAVER91_GUIDANCE, SKYREAVER91_GUIDANCE.fallbackLeadTime);
  }
  const range = rangeToAim(input);
  const raise = range > SKYREAVER91_GUIDANCE.diveRangeM
    ? Math.min(SKYREAVER91_GUIDANCE.loftRaiseM, range * 0.22)
    : Math.max(0, (range - 1200) * 0.18);
  return interceptDirection(withAimPoint(input, raisedAim(input, raise)));
}
