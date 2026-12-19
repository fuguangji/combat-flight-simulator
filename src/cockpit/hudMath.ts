/** Pure helpers for the HUD (kept free of canvas types so they can be unit-tested). */

export interface Tick {
  value: number;
  /** Labelled, longer tick. */
  major: boolean;
}

/**
 * Ticks of a scrolling tape centred on `center` and covering ±`halfRange`.
 * `minor` is the tick spacing, `major` (a multiple of `minor`) the labelled spacing.
 */
export function tapeTicks(center: number, halfRange: number, minor: number, major: number): Tick[] {
  if (!(minor > 0) || !(major > 0) || !Number.isFinite(center) || !(halfRange > 0)) return [];
  const first = Math.ceil((center - halfRange) / minor);
  const last = Math.floor((center + halfRange) / minor);
  const out: Tick[] = [];
  for (let i = first; i <= last; i++) {
    const value = i * minor;
    out.push({ value, major: Math.abs(value / major - Math.round(value / major)) < 1e-9 });
  }
  return out;
}

/** Bank-scale graduations, degrees from the vertical. */
export const BANK_MARKS: readonly number[] = [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60];

/** 0 = normal, 1 = caution, 2 = warning. Works for "high is bad" (warn > caution) and "low is bad". */
export type Severity = 0 | 1 | 2;
export function severity(value: number, caution: number, warn: number): Severity {
  if (!Number.isFinite(value)) return 0;
  if (warn >= caution) return value >= warn ? 2 : value >= caution ? 1 : 0;
  return value <= warn ? 2 : value <= caution ? 1 : 0;
}

/**
 * Top-centre HUD stack layout (CSS px): heading tape, target/lock label,
 * incoming-threat rows and the ILS guidance panel, laid out top-down so
 * no two rows can overlap at any hudScale `u` / user fontScale.
 *
 * Before this, the lock label sat at a fixed 74u — its text (13px ×
 * fontScale, middle-baseline) reached up into the heading box (bottom
 * 70u), worse at fontScale 1.4 and on narrow screens; the ILS panel
 * (fixed 82u/96u) likewise covered the lock bar and threat rows.
 * Row heights here derive from the actual font sizes hud.ts draws:
 * heading labels 15.5, lock label 13, threat rows 16.5 (all × u ×
 * fontScale), heading box 22u tall, ILS panel 72u tall.
 */
export interface HudTopLayout {
  /** Heading tick baseline row (ticks hang below, labels above). */
  tapeY: number;
  headingLabelY: number;
  headingBoxTop: number;
  headingBoxBottom: number;
  /** Lock/target label text centre, or null when no lock row. */
  lockY: number | null;
  /** Lock quality bar top edge (4u tall), or null. */
  lockBarY: number | null;
  /** Threat row text centres (0–2 rows). */
  threatYs: number[];
  /** ILS guidance panel top edge, or null when not shown. */
  landingY: number | null;
  /** Bottom of the heading+lock block; bank scale must clear this. */
  bankClearY: number;
  /** Bottom of the whole stack. */
  bottom: number;
}

export function hudTopLayout(
  u: number,
  fontScale: number,
  rows: { lock: boolean; threats: number; landing: boolean },
): HudTopLayout {
  const scale = Number.isFinite(u) && u > 0 ? u : 1;
  const fs = Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 1;
  const tapeY = 36 * scale;
  const headingLabelY = tapeY - 8 * scale;
  const headingBoxTop = tapeY + 12 * scale;
  const headingBoxBottom = headingBoxTop + 22 * scale;
  let cursor = headingBoxBottom;
  let lockY: number | null = null;
  let lockBarY: number | null = null;
  if (rows.lock) {
    const half = (13 * fs * scale) / 2;
    lockY = cursor + 7 * scale + half;
    lockBarY = lockY + half + 3 * scale;
    cursor = lockBarY + 4 * scale;
  }
  const bankClearY = cursor;
  const threatYs: number[] = [];
  const threatCount = Math.max(0, Math.min(2, Math.floor(rows.threats) || 0));
  if (threatCount > 0) {
    const half = (16.5 * fs * scale) / 2;
    const step = 16.5 * fs * scale + 7 * scale;
    for (let i = 0; i < threatCount; i++) {
      threatYs.push(cursor + 7 * scale + half + i * step);
    }
    cursor = threatYs[threatCount - 1] + half;
  }
  let landingY: number | null = null;
  if (rows.landing) {
    landingY = cursor + 9 * scale;
    cursor = landingY + 72 * scale;
  }
  return {
    tapeY, headingLabelY, headingBoxTop, headingBoxBottom,
    lockY, lockBarY, threatYs, landingY, bankClearY, bottom: cursor,
  };
}

/** Wrap a compass heading in degrees to [0, 360). */
export const wrapDeg = (d: number): number => ((d % 360) + 360) % 360;
