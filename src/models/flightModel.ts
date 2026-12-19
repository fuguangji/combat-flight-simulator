import * as THREE from 'three';
import { realisticModelFor } from './manifest';
import { cloneRealisticShared, loadRealisticTemplate } from './realisticModel';

/**
 * In-flight realistic model swap (batch D3).
 *
 * The procedural model shows immediately (and stays as the far-LOD /
 * failure fallback); when the Blender glTF arrives it takes over at near
 * range and its `anim_*` hinge nodes are driven from the same control
 * channels as the procedural component animation.  Geometry/materials are
 * shared with the cached template (clone shares buffers), so many AI
 * aircraft of one type cost one upload; dispose paths must skip meshes
 * flagged `userData.shared`.
 *
 * Body frame: +X forward, +Y up, +Z right.  Inside the glTF the local
 * axes are X right / Y up / Z backward, so hinge rotations are:
 * aileron/stab/canopy/gear about X, rudder/sweep about Y, fold about Z.
 */

export interface FlightModelControls {
  /** -1..1 stick pitch (positive = pull). */
  pitch?: number;
  /** -1..1 stick roll (positive = right). */
  roll?: number;
  /** -1..1 rudder (positive = right). */
  yaw?: number;
  /** 0 = retracted, 1 = down. */
  gear?: number;
  /** 0 = closed, 1 = open. */
  canopy?: number;
  /** 0 = spread, 1 = fully swept (variable-sweep types, if modelled). */
  sweep?: number;
  /** 0 = spread, 1 = folded (carrier types, if modelled). */
  fold?: number;
}

export type AnimRotation = { x: number; y: number; z: number };

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;

/**
 * Pure control -> hinge rotation mapping for the named anim_* nodes.
 * Nodes absent from a model are simply never looked up, so sweep/fold/
 * nozzle entries are forward-compatible with later Blender stages.
 */
export function animNodeRotations(c: FlightModelControls): Record<string, AnimRotation> {
  const pitch = clamp(c.pitch ?? 0, -1, 1);
  const roll = clamp(c.roll ?? 0, -1, 1);
  const yaw = clamp(c.yaw ?? 0, -1, 1);
  const gear = clamp(c.gear ?? 0, 0, 1);
  const canopy = clamp(c.canopy ?? 0, 0, 1);
  const sweep = clamp(c.sweep ?? 0, 0, 1);
  const fold = clamp(c.fold ?? 0, 0, 1);
  const gearAngle = (gear - 1) * 1.45; // swing back/up into the bay
  return {
    // Canopy hinge is at the rear; positive X rotation lifts the front.
    anim_canopy: { x: canopy * 0.62, y: 0, z: 0 },
    anim_gear_nose: { x: gearAngle, y: 0, z: 0 },
    anim_gear_main_l: { x: gearAngle, y: 0, z: 0 },
    anim_gear_main_r: { x: gearAngle, y: 0, z: 0 },
    // Differential ailerons: right roll raises the right aileron.
    anim_aileron_l: { x: roll * 0.42, y: 0, z: 0 },
    anim_aileron_r: { x: -roll * 0.42, y: 0, z: 0 },
    // Stabilators follow pitch (pull = trailing edge up).
    anim_stab_l: { x: pitch * 0.38, y: 0, z: 0 },
    anim_stab_r: { x: pitch * 0.38, y: 0, z: 0 },
    anim_rudder_l: { x: 0, y: yaw * 0.42, z: 0 },
    anim_rudder_r: { x: 0, y: yaw * 0.42, z: 0 },
    // Wing sweep/fold (D7 nodes on foehn-4 / pelagia-9 / vespa-18).
    // glTF local axes: X right / Y up / Z backward, so the right tip
    // sits at +X and the left at -X.  Sweep=1 must move tips backward
    // (+Z): rotation about Y sends (1,0,0) to z=-sin, so the right
    // hinge takes a negative angle and the left (tip -X, z=+sin) a
    // positive one.  Fold=1 must move tips up (+Y): rotation about Z
    // sends (1,0,0) to y=+sin, so the right hinge is positive and the
    // left negative.  (D3 shipped both pairs inverted; geometry-checked
    // in D7.)
    anim_wing_sweep_l: { x: 0, y: sweep * 0.65, z: 0 },
    anim_wing_sweep_r: { x: 0, y: -sweep * 0.65, z: 0 },
    anim_wing_fold_l: { x: 0, y: 0, z: -fold * 1.85 },
    anim_wing_fold_r: { x: 0, y: 0, z: fold * 1.85 },
    anim_nozzle_l: { x: pitch * 0.22, y: yaw * 0.12, z: 0 },
    anim_nozzle_r: { x: pitch * 0.22, y: yaw * 0.12, z: 0 },
  };
}

export type FlightLod = 'realistic' | 'procedural';

/** Near/far LOD with hysteresis so AI aircraft do not flicker at the edge. */
export function lodForDistance(distance: number, current: FlightLod): FlightLod {
  if (!Number.isFinite(distance)) return current;
  if (current === 'realistic') return distance > 1500 ? 'procedural' : 'realistic';
  return distance < 1000 ? 'realistic' : 'procedural';
}

/**
 * Map exhaust nozzle points from the procedural model's bounds into the
 * realistic model's bounds (per-axis affine), so the plume stays glued to
 * the glTF tail after the swap.
 */
export function calibrateNozzles(
  nozzles: readonly (readonly [number, number, number])[],
  from: { min: readonly number[]; max: readonly number[] },
  to: { min: readonly number[]; max: readonly number[] },
): [number, number, number][] {
  return nozzles.map((nozzle) => [0, 1, 2].map((axis) => {
    const fromSpan = from.max[axis] - from.min[axis];
    const toSpan = to.max[axis] - to.min[axis];
    if (!(fromSpan > 1e-6) || !(toSpan > 1e-6)) return nozzle[axis];
    const t = (nozzle[axis] - from.min[axis]) / fromSpan;
    return to.min[axis] + t * toSpan;
  }) as [number, number, number]);
}

/**
 * Generic store station in body coordinates from measured airframe bounds.
 * Wing stores hang under the wing at increasing span ranks; pod stores sit
 * on the belly.  Shared by the procedural and realistic airframes so the
 * loadout re-seats itself on whichever model is showing.
 */
export function storeStationPosition(
  bounds: { min: readonly number[]; max: readonly number[] },
  kind: 'wing' | 'pod',
  index: number,
  count: number,
): [number, number, number] {
  const size = [0, 1, 2].map((a) => bounds.max[a] - bounds.min[a]);
  const center = [0, 1, 2].map((a) => (bounds.max[a] + bounds.min[a]) / 2);
  const span = Math.max(size[2], 1);
  const side = index % 2 === 0 ? -1 : 1;
  const rank = Math.floor(index / 2);
  if (kind === 'wing') {
    return [
      center[0] + (rank - Math.max(0, Math.ceil(count / 2) - 1) / 2) * size[0] * 0.11,
      bounds.min[1] - size[1] * 0.025,
      center[2] + side * span * (0.34 + rank * 0.045),
    ];
  }
  return [
    center[0] - size[0] * 0.12 - rank * size[0] * 0.12,
    bounds.min[1] - size[1] * 0.12,
    center[2] + side * span * 0.12,
  ];
}

/** Cockpit-interior node names hidden from the pilot's own eye point. */
const INTERIOR_NODE = /^(seat_|instrument_panel|mfd_|hud_glass|console_|control_stick|stick_grip|canopy_rail_|canopy_arch)/;

/**
 * First-person canopy-glass opacity cap.
 *
 * Root cause of the "translucent blue-grey / orange trapezoid over the
 * centre instruments" report: the airframe glTF is scaled to display
 * length and centred on the origin for external views, so its canopy
 * bubble ends up entirely ahead of and below the eye point
 * ([-0.72, 1.05, 0]) — e.g. accipiter-16 body X 0.37..2.63,
 * Y -0.09..0.69.  Projected from the eye it covers exactly the
 * panel/MFD band (NDC x ±0.26, y -1.49..-0.15; the eye->MFD-centre
 * ray passes through the bubble).  The authored canopy_glass alpha is
 * 0.52 (blue-grey on most types, orange-gold on aquila-22 / umbra-35 /
 * pallas-s), and the old hideInterior pass only disabled depthWrite
 * while forcing DoubleSide — two 0.52 layers ≈ 77% tint over the MFDs.
 *
 * From the pilot's seat real glass is nearly invisible; the physical
 * cockpit asset already provides the canopy frame.  So first-person
 * keeps a single faint layer (FrontSide: the eye is outside the
 * bubble, the visible surface is its exterior) at most this opacity.
 * External / AI views never take this path and keep the authored tint.
 */
export const FIRST_PERSON_CANOPY_OPACITY = 0.06;

/** Opacity for the player's own canopy glass: authored value, capped faint. */
export function firstPersonCanopyOpacity(authored: number): number {
  const a = Number.isFinite(authored) ? Math.max(0, Math.min(1, authored)) : 1;
  return Math.min(a, FIRST_PERSON_CANOPY_OPACITY);
}

export interface FlightModelOptions {
  /** Hide glTF cockpit interior (player first-person; physical controls show instead). */
  hideInterior?: boolean;
  /** Called once the glTF is in place, with its body-frame bounds. */
  onSwap?: (bounds: THREE.Box3) => void;
  /** Loader override for tests. */
  loadTemplate?: (key: string) => Promise<THREE.Group>;
}

/**
 * One aircraft's flight visual: procedural now, realistic when loaded,
 * procedural again beyond LOD range or if the load fails.
 */
export class RealisticFlightModel {
  readonly root = new THREE.Group();
  private readonly procedural: THREE.Group;
  private realistic: THREE.Group | null = null;
  private readonly animNodes = new Map<string, THREE.Object3D>();
  private target: Required<FlightModelControls> = {
    pitch: 0, roll: 0, yaw: 0, gear: 0, canopy: 0, sweep: 0, fold: 0,
  };
  private current: Required<FlightModelControls> = { ...this.target };
  private lod: FlightLod = 'realistic';
  private disposed = false;
  /** True once the glTF replaced the procedural model at near range. */
  loaded = false;
  loadError: string | null = null;

  constructor(
    readonly key: string,
    procedural: THREE.Group,
    options: FlightModelOptions = {},
  ) {
    this.procedural = procedural;
    this.root.name = `flight-model:${key}`;
    this.root.add(procedural);
    const entry = realisticModelFor('aircraft', key);
    if (!entry && !options.loadTemplate) return; // procedural only
    const load = options.loadTemplate
      ? options.loadTemplate(key)
      : loadRealisticTemplate(entry!);
    load.then((template) => {
      if (this.disposed) return;
      const clone = cloneRealisticShared(template);
      if (options.hideInterior) {
        clone.traverse((object) => {
          if (INTERIOR_NODE.test(object.name)) object.visible = false;
          const mesh = object as THREE.Mesh;
          if (mesh.isMesh && object.name === 'anim_canopy') {
            // Glass must not depth-block the physical cockpit behind it.
            // Clone the material first: buffers are shared with the template.
            mesh.material = Array.isArray(mesh.material)
              ? mesh.material.map((m) => m.clone())
              : mesh.material.clone();
            mesh.userData.ownMaterial = true;
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const material of materials) {
              material.transparent = true;
              material.depthWrite = false;
              // Single faint layer only: the bubble sits ahead/below the
              // eye and projects over the panel/MFDs, so the authored
              // 0.52 alpha (x2 with DoubleSide) buried the instruments.
              material.opacity = firstPersonCanopyOpacity(material.opacity);
              material.side = THREE.FrontSide;
            }
          }
        });
      }
      clone.traverse((object) => {
        if (object.name.startsWith('anim_')) this.animNodes.set(object.name, object);
      });
      this.realistic = clone;
      this.root.add(clone);
      this.loaded = true;
      this.applyLod();
      this.applyRotations();
      const bounds = new THREE.Box3().setFromObject(clone);
      options.onSwap?.(bounds);
    }).catch((error: unknown) => {
      this.loadError = error instanceof Error ? error.message : String(error);
      console.warn(`[FlightModel] ${key} 載入失敗，保留程序模型：${this.loadError}`);
    });
  }

  setControls(input: FlightModelControls): void {
    for (const channel of Object.keys(this.target) as (keyof FlightModelControls)[]) {
      const value = input[channel];
      if (typeof value === 'number' && Number.isFinite(value)) this.target[channel] = value;
    }
  }

  /** Distance from the camera in metres; drives near/far LOD for AI. */
  setDistance(distance: number): void {
    const next = lodForDistance(distance, this.lod);
    if (next !== this.lod) {
      this.lod = next;
      this.applyLod();
    }
  }

  get currentLod(): FlightLod {
    return this.loaded ? this.lod : 'procedural';
  }

  /** Mesh/draw-call accounting for the showing model (perf reporting). */
  stats(): { meshes: number; triangles: number } {
    const showing = this.loaded && this.lod === 'realistic' ? this.realistic : this.procedural;
    let meshes = 0;
    let triangles = 0;
    showing?.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !object.visible) return;
      meshes += 1;
      const index = mesh.geometry.getIndex();
      const position = mesh.geometry.getAttribute('position');
      triangles += Math.floor((index ? index.count : position?.count ?? 0) / 3);
    });
    return { meshes, triangles };
  }

  update(deltaSeconds: number): void {
    const alpha = 1 - Math.exp(-Math.max(0, Math.min(deltaSeconds, 0.1)) * 12);
    let moved = false;
    for (const channel of Object.keys(this.target) as (keyof FlightModelControls)[]) {
      const next = THREE.MathUtils.lerp(this.current[channel], this.target[channel], alpha);
      if (Math.abs(next - this.current[channel]) > 1e-5) moved = true;
      this.current[channel] = next;
    }
    if (moved && this.animNodes.size) this.applyRotations();
  }

  dispose(): void {
    this.disposed = true;
    // Realistic clone shares template buffers: drop references only.
    if (this.realistic) this.root.remove(this.realistic);
    this.realistic = null;
    this.animNodes.clear();
    this.procedural.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.shared) return;
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    });
    this.root.remove(this.procedural);
  }

  private applyLod(): void {
    const showRealistic = this.loaded && this.lod === 'realistic';
    if (this.realistic) this.realistic.visible = showRealistic;
    this.procedural.visible = !showRealistic;
  }

  private applyRotations(): void {
    const rotations = animNodeRotations(this.current);
    for (const [name, node] of this.animNodes) {
      const rotation = rotations[name];
      if (rotation) node.rotation.set(rotation.x, rotation.y, rotation.z);
    }
  }
}
