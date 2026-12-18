/**
 * glasswing14 guidance — light IR scene-matching precision store. GPS
 * midcourse flies a shallow top-attack profile toward the snapshot scene;
 * inside terminal range the imager takes over and the law steepens into a
 * dive on the matched aim point. Slow and gentle by design: it wins by
 * being cheap and fire-and-forget, not by out-turning anything.
 */
import type { Vec3 } from '../../core/math';
import {
  leadPursuitDirection, raisedAim, rangeToAim, withAimPoint, type MissileGuidanceInput,
} from './common';

export const GLASSWING14_GUIDANCE = {
  maxLeadTime: 1.2,
  minSpeed: 40,
  /** Altitude held above the scene until the terminal dive, metres. */
  topAttackRaiseM: 90,
  /** Range at which the dive onto the matched scene begins, metres. */
  diveRangeM: 380,
} as const;

export function guideGlasswing14(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  if (input.guidancePhase === 'terminal' || range <= GLASSWING14_GUIDANCE.diveRangeM) {
    return leadPursuitDirection(input, GLASSWING14_GUIDANCE.maxLeadTime, GLASSWING14_GUIDANCE.minSpeed);
  }
  return leadPursuitDirection(
    withAimPoint(input, raisedAim(input, GLASSWING14_GUIDANCE.topAttackRaiseM), [0, 0, 0]),
    GLASSWING14_GUIDANCE.maxLeadTime, GLASSWING14_GUIDANCE.minSpeed,
  );
}
