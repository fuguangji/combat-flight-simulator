/**
 * Registry: equipmentId -> that missile's own guidance program.
 * Every id in MISSILE_CATALOG must appear here (enforced by tests/missileGuidance.test.ts).
 */
import type { MissileGuidanceProgram } from './common';
import { guideNova17 } from './nova17';
import { guideMeteor88 } from './meteor88';
import { guideHellfire09 } from './hellfire09';
import { guideVortex33 } from './vortex33';
import { guideStinger05 } from './stinger05';
import { guideThunder66 } from './thunder66';
import { guideGungnir01 } from './gungnir01';
import { guideFrostbite12 } from './frostbite12';
import { guideIronhammer20 } from './ironhammer20';
import { guidePhoenix54 } from './phoenix54';

export * from './common';

export const MISSILE_GUIDANCE_REGISTRY: Readonly<Record<string, MissileGuidanceProgram>> = {
  nova17: guideNova17,
  meteor88: guideMeteor88,
  hellfire09: guideHellfire09,
  vortex33: guideVortex33,
  stinger05: guideStinger05,
  thunder66: guideThunder66,
  gungnir01: guideGungnir01,
  frostbite12: guideFrostbite12,
  ironhammer20: guideIronhammer20,
  phoenix54: guidePhoenix54,
};

export function getMissileGuidance(equipmentId: string): MissileGuidanceProgram | undefined {
  return MISSILE_GUIDANCE_REGISTRY[equipmentId];
}
