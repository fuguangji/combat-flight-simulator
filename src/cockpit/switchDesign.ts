import { variantFor } from './panelVariants';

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

/** Switch bank envelope, in aircraft-body metres (+X forward, +Y up, +Z right). */
export const SWITCH_BANK = {
  /** Absolute height of the plate centre. The MFD glass starts at y = 0.42, so the whole bank stays below it. */
  plateY: 0.27,
  plateX: 0.765,
  plateHeight: 0.03,
  plateDepth: 0.12,
  plateWidth: 0.1,
  /** Lowest edge of the MFD housings; nothing of the bank may reach above `mfdBottomY - clearance`. */
  /** Rotation about the lateral axis (rad) that tips each plate back so its lettering faces the pilot's eye. */
  tilt: 0.85,
  mfdBottomY: 0.42,
  clearance: 0.03,
  /** Instrument panel half width (z). */
  panelHalfWidth: 0.74,
} as const;

/** Height of the lever / paddle above the plate top (m). */
export const STYLE_HEIGHT: Record<SwitchStyle, number> = {
  bat: 0.085,
  paddle: 0.07,
  rocker: 0.045,
  guarded: 0.085,
  slide: 0.03,
};

const D = (style: SwitchStyle, pitch: number, guarded: readonly string[] = []): SwitchDesign => ({ style, pitch, guarded });

/** Role → look. Heavy, long-range types get guarded gear/canopy switches; stealth types use flat paddles. */
export const SWITCH_DESIGNS: Readonly<Record<string, SwitchDesign>> = {
  'viper-t21': D('bat', 0.16),
  'falcon-16': D('bat', 0.16),
  'hornet-18': D('bat', 0.165),
  'atlantic-9': D('rocker', 0.165),
  'raptor-22': D('paddle', 0.155),
  'shadow-35': D('paddle', 0.15),
  'typhoon-08': D('rocker', 0.16),
  'spectre-03': D('rocker', 0.155),
  'aurora-07': D('rocker', 0.16),
  'athena-s': D('slide', 0.15),
  'black-eagle-12': D('slide', 0.155),
  'tornado-04': D('bat', 0.17, ['GEAR']),
  'strike-15': D('guarded', 0.175, ['GEAR', 'CANOPY']),
  'thunder-97': D('guarded', 0.175, ['GEAR', 'CANOPY']),
  'titan-99': D('guarded', 0.18, ['GEAR', 'CANOPY', 'AUTO']),
  'apollo-castle-37': D('guarded', 0.18, ['GEAR', 'CANOPY', 'AUTO']),
};

const FALLBACK: SwitchDesign = D('bat', 0.16);

export function switchDesignFor(key: string): SwitchDesign {
  return SWITCH_DESIGNS[key] ?? FALLBACK;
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
  return SWITCH_BANK.plateY + SWITCH_BANK.plateHeight / 2 + STYLE_HEIGHT[style];
}
