import { variantFor } from './panelVariants';
import { layoutFor } from './layout';
import { resolveAircraftKey } from '../aircraft/aliases';

/**
 * Physical toggle-switch design for the 3D cockpit, one look per aircraft.
 * Everything is invented game art. The rules behind these numbers are written down in
 * `editor/docs/aircraft-visual-format.md` (section 「座艙撥動開關設計規範」); keep both in sync.
 */
export type SwitchStyle = 'bat' | 'paddle' | 'rocker' | 'guarded' | 'slide';

export interface SwitchDesign {
  style: SwitchStyle;
  /** Centre-to-centre distance between switches (m, along the aircraft's Z axis). */
  pitch: number;
  /** Labels (ids from FLIGHT_SWITCHES) that sit under a flip-up guard. */
  guarded: readonly string[];
}

/** Flight-related switches only, in left-to-right order (aircraft's left = -Z). */
export interface SwitchSpec { id: string; en: string; zh: string; toggle: boolean }
export const FLIGHT_SWITCHES: readonly SwitchSpec[] = [
  { id: 'AUTO', en: 'AUTO', zh: '自動駕駛', toggle: true },
  { id: 'GEAR', en: 'GEAR', zh: '起落架', toggle: true },
  { id: 'CANOPY', en: 'CANOPY', zh: '座艙罩', toggle: true },
  { id: 'WAYPOINT', en: 'WPT', zh: '下一航點', toggle: false },
  { id: 'AIRFIELD', en: 'FIELD', zh: '機場航艦', toggle: false },
  { id: 'APPROACH', en: 'APP', zh: '降落引導', toggle: true },
];

/** Switch bank envelope, from the shared cockpit layout (src/cockpit/layout.ts). */
const BANK = layoutFor('').switchBank;
export const SWITCH_BANK = {
  plateY: BANK.plateY,
  plateX: BANK.plateX,
  plateHeight: BANK.plateHeight,
  plateDepth: BANK.plateDepth,
  plateWidth: BANK.plateWidth,
  tilt: BANK.tilt,
  /** Lowest edge of the MFD housings; nothing of the bank may reach above `mfdBottomY - clearance`. */
  mfdBottomY: 0.33,
  clearance: 0.02,
  panelHalfWidth: BANK.panelHalfWidth,
} as const;

/** Height of the lever / paddle above the plate top (m). */
export const STYLE_HEIGHT: Record<SwitchStyle, number> = {
  bat: 0.07,
  paddle: 0.07,
  rocker: 0.045,
  guarded: 0.07,
  slide: 0.03,
};

const D = (style: SwitchStyle, pitch: number, guarded: readonly string[] = []): SwitchDesign => ({ style, pitch, guarded });

/** Role → look. Heavy, long-range types get guarded gear/canopy switches; stealth types use flat paddles. */
export const SWITCH_DESIGNS: Readonly<Record<string, SwitchDesign>> = {
  'crotalus-21': D('bat', 0.16),
  'accipiter-16': D('bat', 0.16),
  'vespa-18': D('bat', 0.165),
  'pelagia-9': D('rocker', 0.165),
  'aquila-22': D('paddle', 0.155),
  'umbra-35': D('paddle', 0.15),
  'sirocco-8': D('rocker', 0.16),
  'revenant-3': D('rocker', 0.155),
  'borealis-7': D('rocker', 0.16),
  'pallas-s': D('slide', 0.15),
  'noctua-12': D('slide', 0.155),
  'foehn-4': D('bat', 0.17, ['GEAR']),
  'acantha-15': D('guarded', 0.175, ['GEAR', 'CANOPY']),
  'brontide-97': D('guarded', 0.175, ['GEAR', 'CANOPY']),
  'bastion-99': D('guarded', 0.18, ['GEAR', 'CANOPY', 'AUTO']),
  'helios-keep-37': D('guarded', 0.18, ['GEAR', 'CANOPY', 'AUTO']),
};

const FALLBACK: SwitchDesign = D('bat', 0.16);

export function switchDesignFor(key: string): SwitchDesign {
  const design = SWITCH_DESIGNS[resolveAircraftKey(key)] ?? FALLBACK;
  // Pitch floor from the layout envelope: plates keep >= 0.07 m clearance.
  return { ...design, pitch: Math.max(design.pitch, layoutFor(key).switchBank.pitch) };
}

export interface ResolvedSwitchLook extends SwitchDesign {
  /** Plate colour (dark, from the panel body colour). */
  plate: number;
  /** LED / label accent. */
  accent: number;
  trim: number;
}

const hex = (s: string): number => Number.parseInt(s.replace('#', ''), 16);

export function switchLookFor(key: string): ResolvedSwitchLook {
  const v = variantFor(key);
  return { ...switchDesignFor(key), plate: hex(v.body), accent: hex(v.accent), trim: hex(v.trim) };
}

/** Z positions (centred on the panel) for `count` switches. */
export function switchZ(count: number, pitch: number): number[] {
  return Array.from({ length: count }, (_, i) => (i - (count - 1) / 2) * pitch);
}

/** Highest point of any switch of this style, as an absolute body-frame height. */
export function switchTopY(style: SwitchStyle): number {
  // True highest point including plate tilt: half the tilted plate depth plus
  // the lever height projected through the tilt.
  const { plateY, plateHeight, plateDepth, tilt } = SWITCH_BANK;
  return plateY
    + (plateHeight / 2) * Math.cos(tilt)
    + (plateDepth / 2) * Math.sin(tilt)
    + STYLE_HEIGHT[style] * Math.cos(tilt);
}
