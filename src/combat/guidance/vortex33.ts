/**
 * maelstrom33 guidance — sea-skimming anti-ship missile. Cruise holds a
 * scaled 3-5 m altitude over the surface (4 m here) to stay under ship
 * radar; the terminal phase adds a lateral weave to spoil close-in defences
 * while the dual radar/IR seeker tracks (seekerState.ts).
 */
import type { Vec3 } from '../../core/math';
import {
  leadPursuitDirection, length, normalize, rangeToAim, subtract, withAimPoint,
  type MissileGuidanceInput,
} from './common';

export const MAELSTROM33_GUIDANCE = {
  maxLeadTime: 2,
  minSpeed: 50,
  /** Sea-skim altitude hold, metres above the surface (spec 3-5 m). */
  skimAltitudeM: 4,
  /** Range where the terminal weave starts, metres. */
  weaveRangeM: 700,
  weaveAmplitudeM: 55,
  weaveFrequencyRadS: 6,
} as const;

export function guideMaelstrom33(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  const aim: Vec3 = [...input.targetPosition];
  if (range > MAELSTROM33_GUIDANCE.weaveRangeM) {
    aim[1] = MAELSTROM33_GUIDANCE.skimAltitudeM;
  } else {
    const dir = length(subtract(input.targetPosition, input.position)) > 1e-6
      ? normalize(subtract(input.targetPosition, input.position))
      : [1, 0, 0] as Vec3;
    const weave = Math.sin((input.ageSeconds ?? 0) * MAELSTROM33_GUIDANCE.weaveFrequencyRadS)
      * MAELSTROM33_GUIDANCE.weaveAmplitudeM * (range / MAELSTROM33_GUIDANCE.weaveRangeM);
    aim[0] += -dir[2] * weave;
    aim[2] += dir[0] * weave;
    aim[1] = Math.max(MAELSTROM33_GUIDANCE.skimAltitudeM, aim[1]);
  }
  return leadPursuitDirection(
    withAimPoint(input, aim), MAELSTROM33_GUIDANCE.maxLeadTime, MAELSTROM33_GUIDANCE.minSpeed,
  );
}
