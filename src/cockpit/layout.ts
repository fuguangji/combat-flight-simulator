import { variantFor } from './panelVariants';

/**
 * Single source of truth for the physical cockpit layout (2026-12-18 rework).
 * All coordinates are aircraft-body metres (+X forward, +Y up, +Z right),
 * absolute — controls attach to the model root, never to a rotated panel
 * component, so every aircraft gets exactly these positions.
 *
 * Keep-out rules (verified in tests/cockpitLayout.test.ts):
 * - interactive elements stay below the sightline: top edge screenY >= 0.68
 * - instrument panel top screenY >= 0.63 (keeps the -10 deg pitch ladder clear)
 * - centre column (|z| < 0.20) top edge y <= 0.65
 * - neighbouring elements keep >= 0.03 m clearance
 */
export const EYE: readonly [number, number, number] = [-0.72, 1.05, 0];
export const FOV_Y_DEG = 70;

export interface Box {
  center: [number, number, number];
  /** Full size along [x, y, z]. */
  size: [number, number, number];
}

export const boxTop = (b: Box): number => b.center[1] + b.size[1] / 2;
export const boxBottom = (b: Box): number => b.center[1] - b.size[1] / 2;

/** Screen-space Y (0 top, 1 bottom) of a body-frame point, looking straight ahead. */
export function screenYAt(x: number, y: number): number {
  const dx = x - EYE[0];
  const dy = y - EYE[1];
  const ndcY = (dy / Math.max(dx, 0.05)) / Math.tan(((FOV_Y_DEG / 2) * Math.PI) / 180);
  return (1 - ndcY) / 2;
}

/** Smallest axis-aligned gap between two boxes (negative when they overlap). */
export function boxGap(a: Box, b: Box): number {
  let gap = -Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const distance = Math.abs(a.center[axis] - b.center[axis])
      - (a.size[axis] + b.size[axis]) / 2;
    gap = Math.max(gap, distance);
  }
  return gap;
}

export interface CockpitLayout {
  panel: Box;
  mfdLeft: Box;
  mfdRight: Box;
  mfdGlass: { width: number; height: number; x: number };
  /** Autopilot knobs (altitude / heading / throttle) down the centre column. */
  knobs: Array<{ center: [number, number, number]; radius: number }>;
  /** Round-dial slots; panelVariants.dials decides how many are populated. */
  dials: Array<{ center: [number, number, number]; radius: number }>;
  switchBank: {
    plateX: number; plateY: number; plateDepth: number; plateHeight: number;
    plateWidth: number; tilt: number; pitch: number; panelHalfWidth: number;
  };
  throttle: Box & { travel: number };
}

const BASE = {
  panel: { center: [0.86, 0.40, 0] as [number, number, number], size: [0.18, 0.64, 1.48] as [number, number, number] },
  knobs: [0.60, 0.49, 0.38].map((y) => ({ center: [0.735, y, 0] as [number, number, number], radius: 0.032 })),
  dials: [
    { center: [0.75, 0.60, -0.115] as [number, number, number], radius: 0.04 },
    { center: [0.75, 0.60, 0.115] as [number, number, number], radius: 0.04 },
    { center: [0.75, 0.40, -0.115] as [number, number, number], radius: 0.04 },
  ],
  throttle: {
    center: [0.05, 0.20, 0.58] as [number, number, number],
    size: [0.34, 0.04, 0.10] as [number, number, number],
    travel: 0.26,
  },
};

/** Layout for one aircraft; variants only move elements inside the tested envelope. */
export function layoutFor(aircraftKey: string): CockpitLayout {
  const variant = variantFor(aircraftKey);
  const mfdZ = variant.layout === 'wide' ? 0.44 : variant.layout === 'compact' ? 0.39 : 0.42;
  const mfdYLeft = variant.layout === 'stack' ? 0.52 : 0.50;
  const mfdYRight = variant.layout === 'stack' ? 0.48 : 0.50;
  const housing = (y: number, z: number): Box => ({
    center: [0.775, y, z],
    size: [0.055, 0.30, 0.42],
  });
  return {
    panel: BASE.panel,
    mfdLeft: housing(mfdYLeft, -mfdZ),
    mfdRight: housing(mfdYRight, mfdZ),
    mfdGlass: {
      width: variant.layout === 'compact' ? 0.34 : 0.38,
      height: 0.26,
      x: 0.744,
    },
    knobs: BASE.knobs,
    dials: BASE.dials.slice(0, variant.dials),
    switchBank: {
      plateX: 0.75,
      plateY: 0.21,
      plateDepth: 0.10,
      plateHeight: 0.03,
      plateWidth: 0.10,
      tilt: 0.55,
      pitch: variant.layout === 'wide' ? 0.18 : 0.17,
      panelHalfWidth: 0.74,
    },
    throttle: BASE.throttle,
  };
}

/** Every interactive element of a layout as boxes, for overlap checks. */
export function interactiveBoxes(layout: CockpitLayout, switchCount: number, switchTopY: number): Box[] {
  const boxes: Box[] = [layout.mfdLeft, layout.mfdRight, layout.throttle];
  for (const knob of layout.knobs) {
    boxes.push({ center: knob.center, size: [0.04, knob.radius * 2, knob.radius * 2] });
  }
  for (const dial of layout.dials) {
    boxes.push({ center: dial.center, size: [0.03, dial.radius * 2, dial.radius * 2] });
  }
  const bank = layout.switchBank;
  for (let i = 0; i < switchCount; i++) {
    const z = (i - (switchCount - 1) / 2) * bank.pitch;
    boxes.push({
      center: [bank.plateX, (bank.plateY + switchTopY) / 2, z],
      size: [bank.plateDepth, switchTopY - bank.plateY, bank.plateWidth],
    });
  }
  return boxes;
}
