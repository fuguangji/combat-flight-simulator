/**
 * seawraith28 guidance — subsonic low-observable anti-ship missile. Cruise
 * holds a 3 m sea-skim (lower than Maelstrom-33's 4 m, and without the
 * terminal weave — stealth instead of agility); inside pop-up range it
 * climbs to strike the deck from above, then dives. The long, slow,
 * predictable run-in is the price of the reach and decoy rejection.
 */
import type { Vec3 } from '../../core/math';
import {
  leadPursuitDirection, rangeToAim, withAimPoint, type MissileGuidanceInput,
} from './common';

export const SEAWRAITH28_GUIDANCE = {
  maxLeadTime: 2.2,
  minSpeed: 50,
  /** Sea-skim altitude hold, metres above the surface. */
  skimAltitudeM: 3,
  /** Range where the pop-up climb begins, metres. */
  popUpRangeM: 650,
  /** Range where the pop-up ends and the deck dive begins, metres. */
  diveRangeM: 260,
  /** Pop-up apex height above the target, metres. */
  popUpHeightM: 120,
} as const;

export function guideSeawraith28(input: MissileGuidanceInput): Vec3 {
  const range = rangeToAim(input);
  const aim: Vec3 = [...input.targetPosition];
  if (range > SEAWRAITH28_GUIDANCE.popUpRangeM) {
    aim[1] = SEAWRAITH28_GUIDANCE.skimAltitudeM;
  } else if (range > SEAWRAITH28_GUIDANCE.diveRangeM) {
    // Pop-up: climb over the ship so the warhead comes down on the deck.
    aim[1] = input.targetPosition[1] + SEAWRAITH28_GUIDANCE.popUpHeightM;
  }
  return leadPursuitDirection(
    withAimPoint(input, aim), SEAWRAITH28_GUIDANCE.maxLeadTime, SEAWRAITH28_GUIDANCE.minSpeed,
  );
}
