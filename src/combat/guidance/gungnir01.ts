/**
 * astraea01 guidance — hypersonic glide weapon. After boost it glides at
 * high altitude toward the strike coordinate, bleeding altitude only as the
 * geometry allows, then dives in the terminal phase when the scene-match /
 * mmW seeker takes over (seekerState.ts).
 */
import type { Vec3 } from '../../core/math';
import {
  interceptDirection, leadPursuitDirection, rangeToAim, withAimPoint,
  type MissileGuidanceInput,
} from './common';

export const ASTRAEA01_GUIDANCE = {
  maxLeadTime: 3,
  minSpeed: 50,
  /** Glide slope: metres of range per metre of altitude surrendered. */
  glideRatio: 6,
} as const;

export function guideAstraea01(input: MissileGuidanceInput): Vec3 {
  if (input.guidancePhase === 'terminal') {
    return leadPursuitDirection(input, ASTRAEA01_GUIDANCE.maxLeadTime, ASTRAEA01_GUIDANCE.minSpeed);
  }
  // Hold altitude: aim at a point on the glide slope above the coordinate,
  // so the vehicle stays high and fast until the dive geometry closes.
  const range = rangeToAim(input);
  const aim: Vec3 = [...input.targetPosition];
  const slopeAltitude = input.targetPosition[1] + range / ASTRAEA01_GUIDANCE.glideRatio;
  aim[1] = Math.min(Math.max(aim[1], slopeAltitude), Math.max(aim[1], input.position[1]));
  return interceptDirection(withAimPoint(input, aim, [0, 0, 0]));
}
