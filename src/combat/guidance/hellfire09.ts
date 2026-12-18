/**
 * emberfall09 guidance — semi-active laser anti-armour missile. It rides the
 * designator spot (continuous designation enforced in seekerState.ts) on a
 * top-attack profile: climb above the target, then dive onto the roof where
 * armour is thinnest.
 */
import type { Vec3 } from '../../core/math';
import {
  leadPursuitDirection, raisedAim, rangeToAim, withAimPoint, type MissileGuidanceInput,
} from './common';

export const EMBERFALL09_GUIDANCE = {
  maxLeadTime: 1.4,
  minSpeed: 50,
  /** Altitude held above the target until the terminal dive, metres. */
  topAttackRaiseM: 160,
  /** Range at which the dive onto the spot begins, metres. */
  diveRangeM: 450,
} as const;

export function guideEmberfall09(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  const aim = range > EMBERFALL09_GUIDANCE.diveRangeM
    ? raisedAim(input, EMBERFALL09_GUIDANCE.topAttackRaiseM)
    : input.targetPosition;
  return leadPursuitDirection(
    withAimPoint(input, aim), EMBERFALL09_GUIDANCE.maxLeadTime, EMBERFALL09_GUIDANCE.minSpeed,
  );
}
