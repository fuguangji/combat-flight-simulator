/**
 * anvilfall20 guidance — unpowered GPS/INS glide bomb. There is no seeker:
 * the aim point is the strike coordinate fixed at launch (seekerState.ts),
 * and the law is energy management — hold altitude while far out, then dive
 * along a feasible glide slope. A target that moves away is simply missed.
 */
import type { Vec3 } from '../../core/math';
import {
  leadPursuitDirection, rangeToAim, withAimPoint, type MissileGuidanceInput,
} from './common';

export const ANVILFALL20_GUIDANCE = {
  maxLeadTime: 1.8,
  minSpeed: 50,
  /** Glide ratio of the wing kit: range per unit altitude. */
  glideRatio: 4,
} as const;

export function guideAnvilfall20(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  const aim: Vec3 = [...input.targetPosition];
  const altitudeAboveTarget = input.position[1] - input.targetPosition[1];
  if (range > altitudeAboveTarget * ANVILFALL20_GUIDANCE.glideRatio && range > 1200) {
    // Too far to dive yet: stretch the glide by aiming level.
    aim[1] = Math.max(aim[1], input.position[1]);
  }
  return leadPursuitDirection(
    withAimPoint(input, aim, [0, 0, 0]),
    ANVILFALL20_GUIDANCE.maxLeadTime, ANVILFALL20_GUIDANCE.minSpeed,
  );
}
