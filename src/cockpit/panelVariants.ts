/**
 * Per-aircraft cockpit panel looks. Everything here is invented for this game: colours, layouts and
 * nameplates describe the fictional aircraft in `src/aircraft/data`, not any real cockpit.
 */
import { resolveAircraftKey } from '../aircraft/aliases';

export type PanelLayout = 'wide' | 'twin' | 'stack' | 'compact';
export type CanopyStyle = 'bubble' | 'framed' | 'heavy' | 'slim';

export interface PanelVariant {
  /** Nameplate printed on the glare shield. */
  plate: string;
  layout: PanelLayout;
  canopy: CanopyStyle;
  /** Instrument accent colour (readouts, screen glow). */
  accent: string;
  /** Console body colour (dark). */
  body: string;
  /** Console trim colour. */
  trim: string;
  /** Number of round dials beside the screens (0–3). */
  dials: 0 | 1 | 2 | 3;
  /** Number of cockpit seats shown as a second nameplate strip. */
  seats: 1 | 2;
}

const V = (
  plate: string, layout: PanelLayout, canopy: CanopyStyle, accent: string, body: string, trim: string,
  dials: 0 | 1 | 2 | 3, seats: 1 | 2 = 1,
): PanelVariant => ({ plate, layout, canopy, accent, body, trim, dials, seats });

export const PANEL_VARIANTS: Readonly<Record<string, PanelVariant>> = {
  'crotalus-21': V('CROTALUS-21', 'compact', 'bubble', '#9dffb8', '#101a16', '#5f7468', 2),
  'pelagia-9': V('PELAGIA-9', 'twin', 'framed', '#8fe3ff', '#0e1822', '#586f80', 3),
  'acantha-15': V('ACANTHA-15', 'wide', 'heavy', '#ffd27a', '#1a1710', '#7d7152', 3),
  'umbra-35': V('UMBRA-35', 'compact', 'slim', '#b7a4ff', '#12101c', '#5b5578', 0),
  'borealis-7': V('BOREALIS-7', 'stack', 'framed', '#ffa98a', '#1a1210', '#7b5f55', 2),
  'bastion-99': V('BASTION-99', 'wide', 'heavy', '#ffc470', '#19150f', '#756a4e', 3, 2),
  'accipiter-16': V('ACCIPITER-16', 'compact', 'bubble', '#a6ffcf', '#0f1a17', '#58786a', 1),
  'revenant-3': V('REVENANT-3', 'twin', 'slim', '#7fffe0', '#0c1a1a', '#4f7370', 1),
  'brontide-97': V('BRONTIDE-97', 'wide', 'heavy', '#d6ff8a', '#161a0f', '#6b7a4a', 3),
  'aquila-22': V('AQUILA-22', 'twin', 'slim', '#8affc2', '#0e1712', '#566e63', 1),
  'foehn-4': V('FOEHN-4', 'stack', 'framed', '#ffb27a', '#1a130e', '#7a6150', 2, 2),
  'sirocco-8': V('SIROCCO-8', 'twin', 'bubble', '#9fe8ff', '#0d1719', '#52707a', 2),
  'pallas-s': V('PALLAS S', 'compact', 'slim', '#ff9fd2', '#1a0f16', '#7a5568', 0),
  'noctua-12': V('NOCTUA-12', 'wide', 'framed', '#c9d4ff', '#10121a', '#5c6580', 3, 2),
  'helios-keep-37': V('HELIOS KEEP-37', 'wide', 'heavy', '#ffe08a', '#1a170d', '#80764a', 3, 2),
  'vespa-18': V('VESPA-18', 'stack', 'bubble', '#9affc0', '#0f1914', '#5b7567', 2),
};

const FALLBACK: PanelVariant = V('GENERIC', 'twin', 'framed', '#a8ffc9', '#0b1410', '#53645b', 2);

export function variantFor(key: string): PanelVariant {
  return PANEL_VARIANTS[resolveAircraftKey(key)] ?? FALLBACK;
}

/** Head offset (px) from turning the head: the eye sits ahead of the neck pivot, so the panel slides. */
export function headShift(yaw: number, pitch: number, neckPx = 70): { x: number; y: number } {
  const cy = Math.max(-1.4, Math.min(1.4, yaw));
  const cp = Math.max(-1.0, Math.min(1.0, pitch));
  return { x: -Math.sin(cy) * neckPx, y: Math.sin(cp) * neckPx * 0.55 };
}
