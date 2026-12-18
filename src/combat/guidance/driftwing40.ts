/**
 * driftwing40 guidance — light unpowered glide bomb. The big wing kit gives
 * a 7:1 glide (vs Anvilfall-20's 4:1), so the law is pure energy
 * management: stretch the glide level while far out, surrender altitude
 * only as the slope allows, and dive steeply at the end — onto the strike
 * coordinate, or onto the laser spot when one is provided terminally.
 */
import type { Vec3 } from '../../core/math';
import {
  leadPursuitDirection, rangeToAim, withAimPoint, type MissileGuidanceInput,
} from './common';

export const DRIFTWING40_GUIDANCE = {
  maxLeadTime: 1.6,
  minSpeed: 40,
  /** Glide ratio of the wing kit: range per unit altitude. */
  glideRatio: 7,
  /** Range inside which the final dive is flown directly at the aim point. */
  diveRangeM: 700,
} as const;

export function guideDriftwing40(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  if (input.guidancePhase === 'terminal' || range <= DRIFTWING40_GUIDANCE.diveRangeM) {
    return leadPursuitDirection(input, DRIFTWING40_GUIDANCE.maxLeadTime, DRIFTWING40_GUIDANCE.minSpeed);
  }
  const aim: Vec3 = [...input.targetPosition];
  const altitudeAboveTarget = input.position[1] - input.targetPosition[1];
  if (range > altitudeAboveTarget * DRIFTWING40_GUIDANCE.glideRatio) {
    // Too far to dive yet: stretch the glide by aiming level.
    aim[1] = Math.max(aim[1], input.position[1]);
  } else {
    // On the glide slope: aim at the slope point above the coordinate.
    aim[1] = Math.max(aim[1], input.targetPosition[1] + range / DRIFTWING40_GUIDANCE.glideRatio);
    aim[1] = Math.min(aim[1], Math.max(input.targetPosition[1], input.position[1]));
  }
  return leadPursuitDirection(
    withAimPoint(input, aim, [0, 0, 0]),
    DRIFTWING40_GUIDANCE.maxLeadTime, DRIFTWING40_GUIDANCE.minSpeed,
  );
}
