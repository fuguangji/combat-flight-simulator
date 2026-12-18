/**
 * Registry: equipmentId -> that missile's own guidance program.
 * Every id in MISSILE_CATALOG must appear here (enforced by tests/missileGuidance.test.ts).
 * Module filenames keep their pre-rename names; exported programs use the new names.
 */
import type { MissileGuidanceProgram } from './common';
import { guideStellarine17 } from './nova17';
import { guideBolide88 } from './meteor88';
import { guideEmberfall09 } from './hellfire09';
import { guideMaelstrom33 } from './vortex33';
import { guideThornsting05 } from './stinger05';
import { guideStormlance66 } from './thunder66';
import { guideAstraea01 } from './gungnir01';
import { guideRimefang12 } from './frostbite12';
import { guideAnvilfall20 } from './ironhammer20';
import { guideEmberwing54 } from './phoenix54';
import { guideSableclaw07 } from './sableclaw07';
import { guideSkyreaver91 } from './skyreaver91';
import { guideGlasswing14 } from './glasswing14';
import { guideSeawraith28 } from './seawraith28';
import { guideDriftwing40 } from './driftwing40';
import { guideSkylark00 } from './skylark00';

export * from './common';
export * from './seekerState';

export const MISSILE_GUIDANCE_REGISTRY: Readonly<Record<string, MissileGuidanceProgram>> = {
  stellarine17: guideStellarine17,
  bolide88: guideBolide88,
  emberfall09: guideEmberfall09,
  maelstrom33: guideMaelstrom33,
  thornsting05: guideThornsting05,
  stormlance66: guideStormlance66,
  astraea01: guideAstraea01,
  rimefang12: guideRimefang12,
  anvilfall20: guideAnvilfall20,
  emberwing54: guideEmberwing54,
  sableclaw07: guideSableclaw07,
  skyreaver91: guideSkyreaver91,
  glasswing14: guideGlasswing14,
  seawraith28: guideSeawraith28,
  driftwing40: guideDriftwing40,
  skylark00: guideSkylark00,
};

export function getMissileGuidance(equipmentId: string): MissileGuidanceProgram | undefined {
  // Legacy ids from before the 2026-12-18 rename resolve through the alias table.
  const aliases: Record<string, string> = {
    nova17: 'stellarine17', meteor88: 'bolide88', hellfire09: 'emberfall09',
    vortex33: 'maelstrom33', stinger05: 'thornsting05', thunder66: 'stormlance66',
    gungnir01: 'astraea01', frostbite12: 'rimefang12', ironhammer20: 'anvilfall20',
    phoenix54: 'emberwing54',
  };
  return MISSILE_GUIDANCE_REGISTRY[aliases[equipmentId] ?? equipmentId];
}
