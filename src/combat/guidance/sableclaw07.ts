/**
 * sableclaw07 guidance — helmet-cued dogfight IR missile (LOAL, TVC).
 * While the seeker is still searching, the missile turns toward the helmet
 * cue point (the predicted aim handed over at launch, see seekerState.ts)
 * with a true intercept solution; once the imaging seeker confirms, it
 * snaps onto the target with high-gain augmented PN. The snap turn is the
 * point of the weapon — and why it bleeds energy so fast.
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, proNavDirection, type MissileGuidanceInput, type ProNavParams,
} from './common';

export const SABLECLAW07_GUIDANCE: Readonly<ProNavParams & { fallbackLeadTime: number }> = {
  navigationConstant: 4.2,
  maxG: 55,
  useAugmented: true,
  fallbackLeadTime: 1.8,
};

export function guideSableclaw07(input: MissileGuidanceInput): Vec3 {
  if (input.guidancePhase === 'searching') {
    // Turn toward the cue: intercept the predicted point, do not fly straight.
    return interceptDirection(input);
  }
  return proNavDirection(input, SABLECLAW07_GUIDANCE, SABLECLAW07_GUIDANCE.fallbackLeadTime);
}
