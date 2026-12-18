/**
 * thornsting05 guidance — light dual-colour IR missile, lock-on before
 * launch only. The seeker centroids on the hottest spot, so the law is pure
 * pursuit of the current position (no lead): cheap, fast-reacting, and the
 * reason flares seduce it so easily. Lock conditions live in seekerState.ts.
 */
import type { Vec3 } from '../../core/math';
import { purePursuitDirection, type MissileGuidanceInput } from './common';

export const THORNSTING05_GUIDANCE = {
  program: 'pure-pursuit',
} as const;

export function guideThornsting05(input: MissileGuidanceInput): Vec3 {
  return purePursuitDirection(input);
}
