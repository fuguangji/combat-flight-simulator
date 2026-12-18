import * as THREE from 'three';
import { POD_CATALOG, type PodKind } from '../aircraft/pods';
import { getCannonDefinition } from '../combat/cannonCatalog';
import {
  KitBuilder, glowMat, hexToNumber, instantiate, mixColor, stdMat, type ModelKit,
} from './modelKit';

/**
 * Procedural encyclopedia models for pods and cannons (批次 C).
 * Same conventions as weaponModels.ts: nose / muzzle +X, up +Y, right +Z,
 * kit-cached geometry + materials shared between instances (never dispose
 * them — `instantiate` marks the group `userData.shared`). All silhouettes
 * are original game art; proportions are illustrative, not engineering data.
 */

const cache = new Map<string, ModelKit>();

function cachedKit(key: string, build: () => ModelKit): THREE.Group {
  let kit = cache.get(key);
  if (!kit) {
    kit = build();
    cache.set(key, kit);
  }
  return instantiate(kit);
}

interface Palette {
  body: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  accent: THREE.MeshStandardMaterial;
  glow: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
}

function palette(colorHex: string, bodyBase: number): Palette {
  const accent = hexToNumber(colorHex, 0x7dff9a);
  return {
    body: stdMat(mixColor(bodyBase, accent, 0.22), 0.5, 0.42),
    dark: stdMat(0x232b28, 0.65, 0.45),
    accent: stdMat(accent, 0.35, 0.35),
    glow: glowMat(accent, 1.6),
    glass: stdMat(0x0d2b33, 0.15, 0.12, { emissive: accent, emissiveIntensity: 0.35 }),
  };
}

/** Top pylon stub every externally carried pod hangs from. */
function addPylon(k: KitBuilder, p: Palette, x: number, topY: number): void {
  k.add(k.box(1.15, 0.5, 0.16), p.dark, { pos: [x, topY + 0.22, 0] });
  k.add(k.box(1.5, 0.12, 0.34), p.dark, { pos: [x, topY + 0.5, 0] });
  k.add(k.box(0.5, 0.1, 0.2), p.accent, { pos: [x, topY + 0.02, 0] });
}

/** Small tail fins (pair or cross) at the rear of a pod body. */
function addTailFins(k: KitBuilder, p: Palette, x: number, span: number, cross: boolean): void {
  const fin = k.plateXZ([[0.34, 0], [-0.3, 0], [-0.42, span], [0.02, span]], 0.05);
  for (const side of [1, -1]) {
    k.add(fin, p.body, { pos: [x, 0, 0], scale: [1, 1, side] });
  }
  if (cross) {
    const vfin = k.plateXY([[0.34, 0], [-0.3, 0], [-0.42, span], [0.02, span]], 0.05);
    k.add(vfin, p.body, { pos: [x, 0, 0] });
    k.add(vfin, p.body, { pos: [x, 0, 0], scale: [1, -1, 1] });
  }
}

function podKit(kind: PodKind | 'generic', colorHex: string): ModelKit {
  const k = new KitBuilder();
  const p = palette(colorHex, 0x6d7d74);

  if (kind === 'tank') {
    // Streamlined drop tank: fat lathe body, pointed nose, cross tail fins.
    const body = k.lathe([
      [-2.5, 0.02], [-2.35, 0.3], [-1.9, 0.52], [-0.6, 0.62], [0.9, 0.62],
      [1.9, 0.5], [2.55, 0.26], [2.9, 0.02],
    ], 20);
    k.add(body, p.body);
    k.add(k.ringX(0.63, 0.035), p.accent, { pos: [0.9, 0, 0] });
    k.add(k.ringX(0.6, 0.03), p.dark, { pos: [-1.2, 0, 0] });
    k.add(k.box(2.6, 0.07, 0.2), p.accent, { pos: [0.1, 0.6, 0] }); // spine stripe
    addTailFins(k, p, -2.05, 0.62, true);
    addPylon(k, p, 0.1, 0.58);
    k.add(k.cylX(0.09, 0.09, 0.22, 10), p.dark, { pos: [1.55, 0.48, 0.3], rot: [0, 0, 0.7] }); // filler cap
    k.anchor('nose', '流線鼻錐', 'NOSE', [2.9, 0, 0]);
    k.anchor('tank', '燃油艙', 'FUEL CELL', [0.1, 0, 0]);
    k.anchor('fins', '尾翼', 'FINS', [-2.3, 0.4, 0]);
    return k.build();
  }

  if (kind === 'targeting') {
    // Short body with a gimballed electro-optical ball under the nose.
    const body = k.lathe([
      [-2.1, 0.02], [-1.95, 0.34], [-1.2, 0.46], [0.6, 0.48], [1.5, 0.42],
      [2.0, 0.3], [2.25, 0.05],
    ], 18);
    k.add(body, p.body);
    k.add(k.ringX(0.49, 0.035), p.accent, { pos: [-0.4, 0, 0] });
    k.add(k.ringX(0.44, 0.03), p.dark, { pos: [1.15, 0, 0] });
    // Gimbal housing + sensor ball + glowing lens.
    k.add(k.cylX(0.34, 0.38, 0.55, 14), p.dark, { pos: [1.62, -0.32, 0], rot: [0, 0, 0.5] });
    k.add(k.sphere(18, 12), p.dark, { pos: [1.95, -0.55, 0], scale: [0.42, 0.42, 0.42] });
    k.add(k.sphere(14, 10), p.glass, { pos: [2.24, -0.62, 0], scale: [0.2, 0.26, 0.26] });
    k.add(k.sphere(10, 8), p.glow, { pos: [2.38, -0.62, 0], scale: [0.07, 0.1, 0.1] });
    k.add(k.box(0.9, 0.06, 0.3), p.glass, { pos: [0.55, 0.2, 0.44], rot: [0.5, 0, 0] }); // side window
    k.add(k.box(0.9, 0.06, 0.3), p.glass, { pos: [0.55, 0.2, -0.44], rot: [-0.5, 0, 0] });
    addTailFins(k, p, -1.75, 0.42, false);
    addPylon(k, p, -0.1, 0.44);
    k.anchor('ball', '光電球', 'EO BALL', [1.95, -0.55, 0]);
    k.anchor('lens', '感測鏡頭', 'LENS', [2.4, -0.62, 0]);
    k.anchor('body', '處理艙', 'PROCESSOR', [-0.6, 0, 0]);
    return k.build();
  }

  if (kind === 'ew') {
    // Boxy emitter pod: flat radome nose, antenna array panels, blade aerials.
    const body = k.lathe([
      [-2.3, 0.02], [-2.1, 0.36], [-1.0, 0.5], [1.2, 0.52], [2.0, 0.46], [2.35, 0.3],
    ], 14);
    k.add(body, p.body, { scale: [1, 1.05, 0.82] });
    k.add(k.cylX(0.3, 0.3, 0.14, 14), p.glass, { pos: [2.42, 0, 0], scale: [1, 1.05, 0.82] }); // radome face
    for (const side of [1, -1]) {
      // Phased-array panel with emitter dots.
      k.add(k.box(1.7, 0.62, 0.08), p.dark, { pos: [0.55, 0.02, side * 0.46] });
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 6; col++) {
          k.add(k.box(0.09, 0.09, 0.05), (row + col) % 3 === 0 ? p.glow : p.accent, {
            pos: [-0.12 + col * 0.27, -0.18 + row * 0.2, side * 0.52],
          });
        }
      }
      k.add(k.box(0.7, 0.4, 0.08), p.dark, { pos: [-1.45, 0, side * 0.42] });
    }
    // Blade antennas top and bottom.
    const blade = k.plateXY([[-0.22, 0], [0.22, 0], [0.05, 0.42], [-0.1, 0.42]], 0.05);
    for (const x of [1.5, 0.7, -0.9]) {
      k.add(blade, p.dark, { pos: [x, 0.48, 0] });
      k.add(blade, p.dark, { pos: [x - 0.4, -0.48, 0], scale: [1, -1, 1] });
    }
    k.add(k.ringX(0.53, 0.035), p.accent, { pos: [1.85, 0, 0], scale: [1, 1.05, 0.82] });
    addTailFins(k, p, -1.95, 0.45, false);
    addPylon(k, p, 0.2, 0.5);
    k.anchor('radome', '天線罩', 'RADOME', [2.45, 0, 0]);
    k.anchor('array', '干擾天線陣列', 'EMITTER ARRAY', [0.55, 0, 0.52]);
    k.anchor('blades', '刀型天線', 'BLADE ANTENNA', [1.5, 0.8, 0]);
    return k.build();
  }

  if (kind === 'recon') {
    // Long sensor pod: window strip along the flank, dorsal dome, tail fins.
    const body = k.lathe([
      [-2.7, 0.02], [-2.5, 0.3], [-1.4, 0.44], [1.0, 0.46], [2.1, 0.38], [2.6, 0.16], [2.8, 0.02],
    ], 18);
    k.add(body, p.body);
    for (const side of [1, -1]) {
      k.add(k.box(2.4, 0.2, 0.06), p.glass, { pos: [0.35, -0.08, side * 0.45] }); // sensor window strip
      for (let i = 0; i < 5; i++) {
        k.add(k.box(0.3, 0.12, 0.04), p.glow, { pos: [-0.6 + i * 0.48, -0.08, side * 0.49] });
      }
      k.add(k.box(0.55, 0.3, 0.06), p.dark, { pos: [-1.85, 0.12, side * 0.4] });
    }
    k.add(k.dome(16, 8), p.glass, { pos: [1.35, 0.34, 0], scale: [0.55, 0.34, 0.4] }); // dorsal dome
    k.add(k.ringX(0.47, 0.035), p.accent, { pos: [1.95, 0, 0] });
    k.add(k.ringX(0.45, 0.03), p.dark, { pos: [-1.15, 0, 0] });
    addTailFins(k, p, -2.3, 0.5, true);
    addPylon(k, p, -0.2, 0.42);
    k.anchor('windows', '感測窗', 'SENSOR WINDOWS', [0.35, -0.08, 0.5]);
    k.anchor('dome', '感測穹頂', 'DOME', [1.35, 0.68, 0]);
    k.anchor('body', '記錄艙', 'RECORDER', [-1.4, 0, 0]);
    return k.build();
  }

  if (kind === 'datalink') {
    // Datalink pod: bulbous radome hump, mast aerials, cooling vents.
    const body = k.lathe([
      [-2.2, 0.02], [-2.0, 0.34], [-0.8, 0.46], [1.1, 0.46], [1.9, 0.36], [2.3, 0.1], [2.45, 0.02],
    ], 18);
    k.add(body, p.body);
    k.add(k.dome(18, 10), p.glass, { pos: [0.75, 0.3, 0], scale: [0.95, 0.62, 0.52] }); // radome hump
    k.add(k.ringX(0.5, 0.04), p.accent, { pos: [0.75, 0.3, 0], rot: [0, 0, 0], scale: [1, 1, 1] });
    const mast = k.plateXY([[-0.16, 0], [0.16, 0], [0.03, 0.55], [-0.07, 0.55]], 0.05);
    k.add(mast, p.dark, { pos: [-1.15, 0.4, 0] });
    k.add(mast, p.dark, { pos: [-1.7, -0.4, 0], scale: [1, -1, 1] });
    k.add(k.sphere(10, 8), p.glow, { pos: [-1.15, 1.0, 0], scale: [0.07, 0.07, 0.07] });
    for (const side of [1, -1]) {
      for (let i = 0; i < 4; i++) {
        k.add(k.box(0.08, 0.34, 0.05), p.dark, { pos: [-0.55 + i * 0.24, -0.12, side * 0.45] }); // vents
      }
      k.add(k.box(0.8, 0.16, 0.06), p.accent, { pos: [1.35, 0.05, side * 0.42] });
    }
    addTailFins(k, p, -1.85, 0.44, false);
    addPylon(k, p, -0.35, 0.42);
    k.anchor('radome', '資料鏈天線罩', 'RADOME', [0.75, 0.85, 0]);
    k.anchor('mast', '天線桅杆', 'MAST', [-1.15, 0.85, 0]);
    k.anchor('vents', '散熱孔', 'VENTS', [-0.2, -0.12, 0.47]);
    return k.build();
  }

  // Generic fallback store for unknown ids.
  const body = k.lathe([
    [-2.3, 0.02], [-2.05, 0.36], [-0.8, 0.48], [1.2, 0.48], [2.0, 0.34], [2.4, 0.02],
  ], 18);
  k.add(body, p.body);
  k.add(k.ringX(0.49, 0.035), p.accent, { pos: [0.6, 0, 0] });
  addTailFins(k, p, -1.95, 0.46, false);
  addPylon(k, p, 0, 0.44);
  k.anchor('body', '莢艙本體', 'POD BODY', [0, 0, 0]);
  return k.build();
}

/** Pod model by catalogue id; shape follows the pod's `kind` in POD_CATALOG. */
export function buildPodModel(id: string, colorHex: string): THREE.Group {
  const kind = POD_CATALOG[id]?.kind ?? 'generic';
  return cachedKit(`pod|${id}|${colorHex}`, () => podKit(kind, colorHex));
}

function cannonKit(aircraftKey: string, colorHex: string): ModelKit {
  const def = getCannonDefinition(aircraftKey);
  const k = new KitBuilder();
  const p = palette(colorHex, 0x59665e);
  const steel = stdMat(0x3a4340, 0.85, 0.3);
  const bore = stdMat(0x0a0d0c, 0.4, 0.6);

  const caliber = def.caliberMm;
  const barrelR = 0.045 + caliber * 0.0016; // 20 mm → .077, 70 mm → .157
  const barrelLen = caliber >= 50 ? 3.1 : 3.7;
  const muzzleX = 1.15 + barrelLen / 2;
  const heavy = caliber >= 50; // Helios-style separate large guns
  const rotary = !heavy && def.barrels >= 4;

  // Receiver / cradle block behind the barrels.
  const receiverW = heavy ? 1.5 : rotary ? 0.95 : def.barrels === 2 ? 0.85 : 0.62;
  k.add(k.box(1.7, receiverW * 0.92, receiverW), p.body, { pos: [-0.55, 0, 0] });
  k.add(k.box(1.78, 0.14, receiverW * 0.7), p.accent, { pos: [-0.55, receiverW * 0.5, 0] });
  k.add(k.cylX(receiverW * 0.42, receiverW * 0.42, 0.5, 16), p.dark, { pos: [0.45, 0, 0] });

  // Ammunition drum / box + feed chute.
  if (rotary || heavy) {
    k.add(k.cylX(0.62, 0.62, 0.85, 18), p.dark, { pos: [-1.75, -0.15, 0] });
    k.add(k.ringX(0.63, 0.04), p.accent, { pos: [-1.45, -0.15, 0] });
    k.add(k.ringX(0.63, 0.04), p.accent, { pos: [-2.05, -0.15, 0] });
  } else {
    k.add(k.box(1.25, 0.95, 0.8), p.dark, { pos: [-1.85, -0.25, 0] });
    k.add(k.box(1.3, 0.12, 0.84), p.accent, { pos: [-1.85, 0.28, 0] });
    for (let i = 0; i < 3; i++) {
      k.add(k.box(0.07, 0.7, 0.84), steel, { pos: [-2.25 + i * 0.4, -0.25, 0] });
    }
  }
  k.add(k.box(0.85, 0.3, 0.34), steel, { pos: [-1.15, 0.42, 0], rot: [0, 0, -0.35] }); // feed chute

  const addBarrel = (y: number, z: number, r: number, len: number): void => {
    const cx = 1.15 + len / 2 - 0.55;
    k.add(k.cylX(r, r * 0.88, len, 12), steel, { pos: [cx, y, z] });
    // Muzzle brake: fatter slotted section near the tip.
    const brakeX = cx + len / 2 - 0.28;
    k.add(k.cylX(r * 1.55, r * 1.55, 0.5, 12), p.dark, { pos: [brakeX, y, z] });
    for (let i = 0; i < 3; i++) {
      k.add(k.ringX(r * 1.62, r * 0.22, 14), steel, { pos: [brakeX - 0.16 + i * 0.16, y, z] });
    }
    k.add(k.cylX(r * 0.62, r * 0.62, 0.06, 10), bore, { pos: [cx + len / 2 + 0.02, y, z] }); // bore
    k.add(k.ringX(r * 1.5, r * 0.3, 12), p.accent, { pos: [cx - len / 2 + 0.35, y, z] }); // collar
  };

  if (heavy) {
    // Five separate large guns in a shallow arc, firing together.
    const spread = 0.52;
    for (let i = 0; i < def.barrels; i++) {
      const t = def.barrels === 1 ? 0 : i / (def.barrels - 1) - 0.5;
      addBarrel(Math.cos(t * Math.PI) * 0.18 - 0.05, t * spread * 2, barrelR, barrelLen);
    }
    k.add(k.box(0.35, 0.55, spread * 2 + 0.5), p.dark, { pos: [0.85, 0, 0] }); // cross brace
  } else if (rotary) {
    // Rotating barrel cluster around a central shaft, held by support rings.
    const clusterR = 0.3;
    for (let i = 0; i < def.barrels; i++) {
      const a = (i / def.barrels) * Math.PI * 2 + Math.PI / def.barrels;
      addBarrel(Math.sin(a) * clusterR, Math.cos(a) * clusterR, barrelR, barrelLen);
    }
    k.add(k.cylX(0.11, 0.11, barrelLen * 0.92, 10), p.dark, { pos: [1.15 + barrelLen / 2 - 0.55, 0, 0] });
    for (const x of [1.35, 2.5, muzzleX - 0.75]) {
      k.add(k.ringX(clusterR + barrelR * 1.4, 0.055, 20), p.dark, { pos: [x, 0, 0] });
    }
    k.add(k.cylX(0.5, 0.42, 0.7, 16), p.body, { pos: [0.75, 0, 0] }); // drive housing
  } else if (def.barrels === 2) {
    const gap = 0.24 + caliber * 0.002;
    addBarrel(0, gap, barrelR * 1.15, barrelLen);
    addBarrel(0, -gap, barrelR * 1.15, barrelLen);
    k.add(k.box(0.3, 0.4, gap * 2 + 0.3), p.dark, { pos: [1.5, 0, 0] });
  } else {
    addBarrel(0, 0, barrelR * 1.35, barrelLen);
    k.add(k.cylX(barrelR * 2.6, barrelR * 2.2, 1.1, 14), p.body, { pos: [0.95, 0, 0] }); // shroud
    for (let i = 0; i < 4; i++) {
      k.add(k.ringX(barrelR * 2.65, 0.03, 14), p.dark, { pos: [0.6 + i * 0.26, 0, 0] });
    }
  }

  // Mounting trunnions + sight block so it reads as an installation, not a tube.
  for (const side of [1, -1]) {
    k.add(k.cylX(0.16, 0.16, 0.2, 10), steel, { pos: [-0.5, -0.1, side * (receiverW / 2 + 0.08)], rot: [0, Math.PI / 2, 0] });
  }
  k.add(k.box(0.55, 0.22, 0.3), p.dark, { pos: [-0.35, receiverW * 0.62, 0] });
  k.add(k.box(0.1, 0.1, 0.12), p.glow, { pos: [-0.05, receiverW * 0.62, 0] });

  k.anchor('muzzle', '炮口制退器', 'MUZZLE BRAKE', [muzzleX, 0, 0]);
  k.anchor('barrels', rotary ? '旋轉炮管束' : '炮管', 'BARRELS', [2.2, 0.3, 0]);
  k.anchor('receiver', '炮身機匣', 'RECEIVER', [-0.55, 0.3, 0]);
  k.anchor('ammo', '彈藥箱', 'AMMO DRUM', [-1.85, -0.2, 0]);
  return k.build();
}

/** Cannon installation model for an airframe, from CANNON_CATALOG. */
export function buildCannonModel(aircraftKey: string, colorHex: string): THREE.Group {
  return cachedKit(`cannon|${aircraftKey}|${colorHex}`, () => cannonKit(aircraftKey, colorHex));
}
