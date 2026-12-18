/**
 * skylark00 guidance — inert IR training missile. Pure pursuit with a
 * deliberate, readable sinusoidal wobble around the line of sight: the
 * trainee can see it tracking, see a flare seduce it, and a hard break
 * reliably shakes it off. It is meant to be beaten — that is the lesson.
 */
import type { Vec3 } from '../../core/math';
import {
  length, normalize, purePursuitDirection, subtract, withAimPoint,
  type MissileGuidanceInput,
} from './common';

export const SKYLARK00_GUIDANCE = {
  program: 'pure-pursuit',
  /** Lateral wobble amplitude around the aim point, metres. */
  wobbleAmplitudeM: 22,
  wobbleFrequencyRadS: 5,
} as const;

export function guideSkylark00(input: MissileGuidanceInput): Vec3 {
  const dir = length(subtract(input.targetPosition, input.position)) > 1e-6
    ? normalize(subtract(input.targetPosition, input.position))
    : [1, 0, 0] as Vec3;
  const wobble = Math.sin((input.ageSeconds ?? 0) * SKYLARK00_GUIDANCE.wobbleFrequencyRadS)
    * SKYLARK00_GUIDANCE.wobbleAmplitudeM;
  const aim: Vec3 = [
    input.targetPosition[0] - dir[2] * wobble,
    input.targetPosition[1],
    input.targetPosition[2] + dir[0] * wobble,
  ];
  return purePursuitDirection(withAimPoint(input, aim));
}
