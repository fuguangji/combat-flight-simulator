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
  /** Side consoles the physical buttons/knobs sit on (left = radar, right = throttle + ILS/G/A). */
  consoleLeft: Box;
  consoleRight: Box;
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
      // 放大到接近 bezel 內框（housing 0.42×0.30、glTF bezel 黑框
      // 0.42×0.30）：實玩回饋 MFD 內文太小，玻璃面積 +~16%。
      // 上緣 screenY：一般版 0.50+0.1425 → 0.699、stack 左 0.52 → 0.689，
      // 仍在互動件 keep-out（>= 0.68）內；外緣與 softkey proxy 間隙
      // 最窄 0.025 m（wide/一般版），不重疊（cockpitInteraction 驗證）。
      width: variant.layout === 'compact' ? 0.365 : 0.405,
      height: 0.285,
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
    consoleLeft: { center: [0.05, 0.145, -0.62], size: [0.80, 0.05, 0.52] },
    consoleRight: { center: [0.05, 0.145, 0.62], size: [0.80, 0.05, 0.52] },
  };
}

/**
 * Placement of every physical control (ids from controls.ts COCKPIT_CONTROLS).
 * `center`/`visibleSize` describe the visible mesh; `proxySize` is the
 * invisible hit box raycast instead — deliberately much larger than the mesh
 * so controls are easy to hit, while proxies never overlap each other or the
 * MFD glass (verified in tests/cockpitInteraction.test.ts).
 * Orientation: 'panel' faces the pilot (-X), 'console' faces up (+Y),
 * 'bank' is a tilted toggle switch, 'knob'/'throttle' are drag controls.
 */
export interface ControlPlacement {
  id: string;
  center: [number, number, number];
  visibleSize: [number, number, number];
  proxySize: [number, number, number];
  orientation: 'panel' | 'console' | 'bank' | 'knob' | 'throttle';
}

const BANK_IDS = ['AUTO', 'GEAR', 'CANOPY', 'WAYPOINT', 'AIRFIELD', 'APPROACH'] as const;
const WEAPON_ROW = ['WPN', 'TGT', 'LOCK', 'FIRE', 'GUN', 'CHAFF', 'FLARE'] as const;
const RIGHT_SOFTKEYS = ['MFD-RADAR', 'MFD-FLIGHT', 'MFD-STORES', 'MFD-ILS', 'MFD-SYS', 'PAGE'] as const;
const LEFT_SOFTKEYS = ['MFD-MAP', 'MFD-POD', 'NAV'] as const;

/**
 * All control placements for one aircraft. `switchPitch` is the resolved
 * per-aircraft bank pitch (switchDesign); it defaults to the layout floor.
 */
export function controlPlacements(layout: CockpitLayout, switchPitch = layout.switchBank.pitch): ControlPlacement[] {
  const placements: ControlPlacement[] = [];
  const bank = layout.switchBank;
  BANK_IDS.forEach((id, i) => {
    const z = (i - (BANK_IDS.length - 1) / 2) * switchPitch;
    placements.push({
      id,
      center: [bank.plateX, 0.235, z],
      visibleSize: [bank.plateDepth, 0.12, bank.plateWidth],
      proxySize: [0.16, 0.15, 0.15],
      orientation: 'bank',
    });
  });
  // Autopilot knobs down the centre column (existing positions).
  ['AP-ALT', 'AP-HDG', 'AP-THR'].forEach((id, i) => {
    const knob = layout.knobs[i];
    placements.push({
      id,
      center: [...knob.center] as [number, number, number],
      visibleSize: [0.04, knob.radius * 2, knob.radius * 2],
      proxySize: [0.12, 0.1, 0.1],
      orientation: 'knob',
    });
  });
  // Left console: radar power switch + range / sensitivity knobs.
  placements.push(
    { id: 'RADAR', center: [0.38, 0.21, -0.50], visibleSize: [0.09, 0.08, 0.09], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    { id: 'RNG', center: [0.18, 0.21, -0.50], visibleSize: [0.07, 0.06, 0.07], proxySize: [0.16, 0.14, 0.14], orientation: 'knob' },
    { id: 'SENS', center: [-0.02, 0.21, -0.50], visibleSize: [0.07, 0.06, 0.07], proxySize: [0.16, 0.14, 0.14], orientation: 'knob' },
    { id: 'HMD', center: [-0.22, 0.21, -0.50], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    // Pod active-mode row, outboard of the radar row.
    { id: 'JAM', center: [0.38, 0.21, -0.74], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    { id: 'SCAN', center: [0.18, 0.21, -0.74], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    { id: 'LINK', center: [-0.02, 0.21, -0.74], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
  );
  // Weapons row on the lower front panel, below the switch bank.
  WEAPON_ROW.forEach((id, i) => {
    placements.push({
      id,
      center: [0.72, 0.105, (i - (WEAPON_ROW.length - 1) / 2) * 0.165],
      visibleSize: [0.05, 0.05, 0.11],
      proxySize: [0.12, 0.075, 0.15],
      orientation: 'panel',
    });
  });
  // Right console, forward of the throttle: ILS enable + go-around.
  placements.push(
    { id: 'ILS', center: [0.38, 0.21, 0.50], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    { id: 'GA', center: [0.38, 0.21, 0.66], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    // Targeting-pod / drop-tank row, outboard of the throttle.
    { id: 'LASER', center: [0.18, 0.21, 0.74], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    { id: 'ZOOM', center: [-0.02, 0.21, 0.74], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    { id: 'JETTISON', center: [-0.22, 0.21, 0.74], visibleSize: [0.08, 0.05, 0.08], proxySize: [0.16, 0.14, 0.14], orientation: 'console' },
    {
      id: 'THROTTLE',
      center: [layout.throttle.center[0], 0.24, layout.throttle.center[2]],
      visibleSize: [layout.throttle.size[0], 0.12, layout.throttle.size[2]],
      proxySize: [0.4, 0.18, 0.16],
      orientation: 'throttle',
    },
  );
  // MFD bezel soft keys: a physical column just outboard of each glass.
  const softkey = (id: string, mfd: Box, yOffset: number): ControlPlacement => ({
    id,
    center: [0.72, mfd.center[1] + yOffset, mfd.center[2] + Math.sign(mfd.center[2]) * 0.265],
    visibleSize: [0.04, 0.038, 0.048],
    proxySize: [0.11, 0.056, 0.075],
    orientation: 'panel',
  });
  LEFT_SOFTKEYS.forEach((id, i) => {
    placements.push(softkey(id, layout.mfdLeft, [0.06, -0.06, -0.18][i]));
  });
  RIGHT_SOFTKEYS.forEach((id, i) => {
    placements.push(softkey(id, layout.mfdRight, 0.135 - i * 0.062));
  });
  return placements;
}

/** Hit-proxy boxes of every control plus the two MFD glass panes. */
export function proxyBoxes(layout: CockpitLayout, switchPitch = layout.switchBank.pitch): Array<Box & { id: string }> {
  const boxes = controlPlacements(layout, switchPitch).map((p) => ({
    id: p.id, center: p.center, size: p.proxySize,
  }));
  for (const [id, mfd] of [['MFD-GLASS-L', layout.mfdLeft], ['MFD-GLASS-R', layout.mfdRight]] as const) {
    boxes.push({
      id,
      center: [layout.mfdGlass.x, mfd.center[1], mfd.center[2]],
      size: [0.02, layout.mfdGlass.height, layout.mfdGlass.width],
    });
  }
  return boxes;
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
