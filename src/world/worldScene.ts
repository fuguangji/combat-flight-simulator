import * as THREE from 'three';
import { CARRIERS, RUNWAYS, inAirportZone, type Carrier, type Runway } from './sites';
import { SEA_LEVEL, sampleTerrain, terrainHash, type Biome, type TerrainSample } from '../terrain/procedural';
import { realisticModelFor } from '../models/manifest';
import { cloneRealisticShared, loadSceneTemplate } from '../models/realisticModel';

/**
 * D5 world scene layer: Blender set pieces (airport / carrier / ground
 * site / terrain props) plus a runtime terrain patch, rendered in the
 * AircraftView Three.js overlay.
 *
 * The overlay camera sits at the origin of the player's body frame, so
 * every world-anchored object is placed with the same transform the
 * traffic aircraft use: (world - player) -> worldToBody -> bodyToThree.
 * The shader world underneath keeps drawing its block scenery; this
 * layer only adds near-range detail on top and hides again beyond LOD
 * range, and a failed glTF load simply leaves the shader blocks as the
 * fallback.  Nothing here reads or writes judgement state: anchors,
 * dimensions and landing logic stay in sites.ts, untouched.
 *
 * Scene glTF contract (manifest kind 'scene'): true world scale, Y-up,
 * origin on the judgement anchor, runway/deck along Z, airport buildings
 * on +X, carrier island at +50,-58 with deck top y=24.  No scaling, no
 * centring — clones are placed on the anchor as authored.
 */

// ---------------------------------------------------------------- LOD

/** Airport/carrier glTF shows inside 16 km, hides beyond 18 km. */
export const SCENE_SITE_NEAR_M = 16_000;
export const SCENE_SITE_FAR_M = 18_000;
/** Ground-site glTF shows inside 12 km, hides beyond 14 km. */
export const SCENE_GROUND_NEAR_M = 12_000;
export const SCENE_GROUND_FAR_M = 14_000;

/** Distance LOD with hysteresis so set pieces do not flicker at the edge. */
export function sceneLodVisible(
  distanceM: number, current: boolean, nearM: number, farM: number,
): boolean {
  if (!Number.isFinite(distanceM)) return current;
  if (current) return distanceM <= farM;
  return distanceM < nearM;
}

// ------------------------------------------------------- site placement

/**
 * Which side of the runway the airport buildings sit on, mirroring the
 * shader-block rule in sites.ts airportBuildings(): cx<0 -> +1 else -1.
 */
export function airportBuildingSide(cx: number): 1 | -1 {
  return cx < 0 ? 1 : -1;
}

/**
 * Yaw for the airport clone.  The model is authored with buildings on
 * +X; when the site rule puts buildings on -X the whole set piece turns
 * 180 degrees (the runway is symmetric along Z, so only the building
 * side changes).
 */
export function airportMirrorYaw(cx: number): number {
  return airportBuildingSide(cx) === 1 ? 0 : Math.PI;
}

const BODY_TO_THREE = new THREE.Quaternion()
  .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);

/**
 * Overlay transform for a world-anchored object, identical to the
 * traffic transform in AircraftView: position (world-player) rotated
 * worldToBody then bodyToThree; orientation bodyToThree * worldToBody
 * * rotY(yawY), where yawY is the object's own world yaw (airport
 * mirror).  Pure: inputs are plain arrays, outputs fresh objects.
 */
export function overlayTransform(
  worldPos: readonly number[],
  playerPos: readonly number[],
  playerOrientation: readonly number[],
  yawY = 0,
): { position: THREE.Vector3; quaternion: THREE.Quaternion } {
  const worldToBody = new THREE.Quaternion(
    playerOrientation[0], playerOrientation[1],
    playerOrientation[2], playerOrientation[3],
  ).normalize().invert();
  const position = new THREE.Vector3(
    worldPos[0] - playerPos[0],
    worldPos[1] - playerPos[1],
    worldPos[2] - playerPos[2],
  ).applyQuaternion(worldToBody).applyQuaternion(BODY_TO_THREE);
  const quaternion = BODY_TO_THREE.clone().multiply(worldToBody);
  if (yawY !== 0) {
    quaternion.multiply(new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawY));
  }
  return { position, quaternion };
}

// ---------------------------------------------------------- terrain patch

/** Near-field terrain patch: ~12 km square, ~75 m grid. */
export const TERRAIN_PATCH_SIZE_M = 12_000;
export const TERRAIN_PATCH_STEP_M = 75;
/** Rebuild the patch after the player moves this far from its centre. */
export const TERRAIN_PATCH_SNAP_M = 400;
/** Edge band over which the patch alpha fades out to the shader ground. */
export const TERRAIN_PATCH_FADE_M = 1_400;

const smoothstep = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Distance outside an axis-aligned rectangle (0 when inside). */
function rectOutsideDistance(
  x: number, z: number, cx: number, cz: number, halfX: number, halfZ: number,
): number {
  const ox = Math.max(Math.abs(x - cx) - halfX, 0);
  const oz = Math.max(Math.abs(z - cz) - halfZ, 0);
  return Math.hypot(ox, oz);
}

/**
 * Visual terrain height at a world point: sampleTerrain's height with
 * water pressed to SEA_LEVEL, blended flat to the runway judgement
 * plane (y=0) around every airport and to sea level around every
 * carrier, so the set pieces sit on their判定 surfaces.  Pure and
 * shared by the patch mesh, prop scatter and ground-site grounding;
 * outside the flatten bands it equals sampleTerrain exactly (water
 * clamp aside).
 */
export function terrainPatchHeight(x: number, z: number): number {
  return flattenHeight(x, z, sampleTerrain(x, z));
}

function flattenHeight(x: number, z: number, sample: TerrainSample): number {
  let height = sample.biome === 'water' || sample.height < SEA_LEVEL
    ? SEA_LEVEL
    : sample.height;
  for (const r of RUNWAYS) {
    // Flat apron corridor around the runway, feathered into the hills.
    const d = rectOutsideDistance(x, z, r.cx, r.cz, 300, r.halfLen + 300);
    if (d < 800) height += (0 - height) * (1 - smoothstep(0, 800, d));
  }
  for (const c of CARRIERS) {
    const d = rectOutsideDistance(x, z, c.cx, c.cz, c.halfWid + 220, c.halfLen + 320);
    if (d < 700) height += (SEA_LEVEL - height) * (1 - smoothstep(0, 700, d));
  }
  return height;
}

type Rgb = readonly [number, number, number];
const BIOME_COLORS: Record<Biome, Rgb> = {
  water: [0.05, 0.23, 0.34],
  shore: [0.76, 0.68, 0.47],
  desert: [0.78, 0.62, 0.38],
  plain: [0.36, 0.52, 0.26],
  forest: [0.16, 0.34, 0.18],
  ridge: [0.45, 0.40, 0.34],
  snow: [0.92, 0.94, 0.96],
};
const ROCK_COLOR: Rgb = [0.42, 0.39, 0.36];
const SNOW_COLOR: Rgb = [0.93, 0.95, 0.97];

/**
 * Vertex colour from biome, height and slope: biome base, steep ground
 * blends to exposed rock, high ground blends to the snow line, moisture
 * deepens vegetation.  Pure; returns linear-ish RGB in 0..1.
 */
export function terrainVertexColor(sample: TerrainSample, slope: number): [number, number, number] {
  const base = BIOME_COLORS[sample.biome];
  let [r, g, b] = base;
  if (sample.biome === 'plain' || sample.biome === 'forest') {
    const lush = 0.85 + sample.moisture * 0.35;
    r *= lush; g *= lush; b *= lush;
  }
  if (sample.biome !== 'water') {
    const rock = smoothstep(0.45, 0.95, slope);
    r += (ROCK_COLOR[0] - r) * rock;
    g += (ROCK_COLOR[1] - g) * rock;
    b += (ROCK_COLOR[2] - b) * rock;
    const snow = smoothstep(1050, 1250, sample.height) * (1 - rock * 0.6);
    r += (SNOW_COLOR[0] - r) * snow;
    g += (SNOW_COLOR[1] - g) * snow;
    b += (SNOW_COLOR[2] - b) * snow;
  }
  return [Math.min(1, r), Math.min(1, g), Math.min(1, b)];
}

/**
 * Next patch centre for a player position: keep the current centre
 * until the player is TERRAIN_PATCH_SNAP_M away, then snap to the
 * world grid (multiples of the grid step) so vertices, heights and
 * prop placements stay stable across rebuilds.  Returns null when the
 * current centre is still good.
 */
export function nextPatchCenter(
  playerX: number, playerZ: number,
  current: { x: number; z: number } | null,
): { x: number; z: number } | null {
  if (current
    && Math.hypot(playerX - current.x, playerZ - current.z) <= TERRAIN_PATCH_SNAP_M) {
    return null;
  }
  const step = TERRAIN_PATCH_STEP_M;
  return {
    x: Math.round(playerX / step) * step,
    z: Math.round(playerZ / step) * step,
  };
}

export interface TerrainPatchData {
  centerX: number;
  centerZ: number;
  /** Grid vertices per side. */
  grid: number;
  /** xyz per vertex, x/z relative to the centre, y absolute height. */
  positions: Float32Array;
  /** rgba per vertex; alpha fades to 0 at the patch edge. */
  colors: Float32Array;
  indices: Uint32Array;
  triangleCount: number;
}

/** Optional world-grid sample cache so patch rebuilds reuse overlap. */
export type TerrainSampleCache = Map<string, TerrainSample>;

/**
 * Build the patch geometry data around a centre.  Vertex heights are
 * terrainPatchHeight at each world grid point (sampleTerrain outside
 * the airport/carrier flatten bands); slope for colouring comes from
 * the height grid itself.  Pure apart from the optional cache.
 */
export function buildTerrainPatchData(
  centerX: number, centerZ: number, cache?: TerrainSampleCache,
): TerrainPatchData {
  const step = TERRAIN_PATCH_STEP_M;
  const half = TERRAIN_PATCH_SIZE_M / 2;
  const grid = Math.round(TERRAIN_PATCH_SIZE_M / step) + 1;
  const heights = new Float32Array(grid * grid);
  const samples: TerrainSample[] = new Array(grid * grid);
  for (let iz = 0; iz < grid; iz++) {
    for (let ix = 0; ix < grid; ix++) {
      const wx = centerX - half + ix * step;
      const wz = centerZ - half + iz * step;
      let sample: TerrainSample | undefined;
      if (cache) {
        const key = `${Math.round(wx / step)},${Math.round(wz / step)}`;
        sample = cache.get(key);
        if (!sample) {
          sample = sampleTerrain(wx, wz);
          cache.set(key, sample);
        }
      } else {
        sample = sampleTerrain(wx, wz);
      }
      const i = iz * grid + ix;
      samples[i] = sample;
      heights[i] = flattenHeight(wx, wz, sample);
    }
  }
  const positions = new Float32Array(grid * grid * 3);
  const colors = new Float32Array(grid * grid * 4);
  for (let iz = 0; iz < grid; iz++) {
    for (let ix = 0; ix < grid; ix++) {
      const i = iz * grid + ix;
      const lx = -half + ix * step;
      const lz = -half + iz * step;
      positions[i * 3] = lx;
      positions[i * 3 + 1] = heights[i];
      positions[i * 3 + 2] = lz;
      const hx = heights[iz * grid + Math.min(ix + 1, grid - 1)]
        - heights[iz * grid + Math.max(ix - 1, 0)];
      const hz = heights[Math.min(iz + 1, grid - 1) * grid + ix]
        - heights[Math.max(iz - 1, 0) * grid + ix];
      const slope = Math.hypot(hx, hz) / (2 * step);
      const [r, g, b] = terrainVertexColor(samples[i], slope);
      const edge = half - Math.max(Math.abs(lx), Math.abs(lz));
      colors[i * 4] = r;
      colors[i * 4 + 1] = g;
      colors[i * 4 + 2] = b;
      colors[i * 4 + 3] = smoothstep(0, TERRAIN_PATCH_FADE_M, edge);
    }
  }
  const indices = new Uint32Array((grid - 1) * (grid - 1) * 6);
  let o = 0;
  for (let iz = 0; iz < grid - 1; iz++) {
    for (let ix = 0; ix < grid - 1; ix++) {
      const a = iz * grid + ix;
      const b = a + 1;
      const c = a + grid;
      const d = c + 1;
      indices[o++] = a; indices[o++] = c; indices[o++] = b;
      indices[o++] = b; indices[o++] = c; indices[o++] = d;
    }
  }
  return {
    centerX, centerZ, grid, positions, colors, indices,
    triangleCount: indices.length / 3,
  };
}

// ---------------------------------------------------------- prop scatter

export const PROP_KINDS = ['pine', 'broadleaf', 'rock', 'bush', 'turbine'] as const;
export type PropKind = (typeof PROP_KINDS)[number];
/** Named nodes inside scene-terrain-props.gltf, one per prop kind. */
export const PROP_NODE_NAMES: Record<PropKind, string> = {
  pine: 'prop_pine',
  broadleaf: 'prop_broadleaf',
  rock: 'prop_rock',
  bush: 'prop_bush',
  turbine: 'prop_turbine',
};
/** Hard cap on scattered prop instances per patch. */
export const MAX_PROP_INSTANCES = 2_500;
/** Props only scatter inside this radius of the patch centre. */
export const PROP_SCATTER_RADIUS_M = 4_500;
const PROP_CELL_M = 90;

export interface PropPlacement {
  kind: PropKind;
  /** World coordinates; y is the visual terrain height. */
  x: number; y: number; z: number;
  yaw: number;
  scale: number;
}

/** Per-biome prop table: [kind, probability] pairs, land biomes only. */
const PROP_TABLE: Partial<Record<Biome, readonly (readonly [PropKind, number])[]>> = {
  forest: [['pine', 0.34], ['broadleaf', 0.22], ['bush', 0.14], ['rock', 0.04]],
  plain: [['broadleaf', 0.10], ['bush', 0.10], ['pine', 0.05], ['turbine', 0.012], ['rock', 0.03]],
  desert: [['rock', 0.08], ['bush', 0.05]],
  ridge: [['rock', 0.16], ['pine', 0.07], ['bush', 0.04]],
  shore: [['rock', 0.07], ['bush', 0.06], ['broadleaf', 0.03]],
  snow: [['rock', 0.06]],
};
const PROP_MAX_SLOPE: Record<PropKind, number> = {
  pine: 0.55, broadleaf: 0.5, rock: 0.95, bush: 0.7, turbine: 0.22,
};

/**
 * Deterministic prop scatter around a patch centre.  Placement is a
 * pure function of world cell coordinates (hash-seeded jitter, kind,
 * yaw and scale), so rebuilding the patch never reshuffles the forest.
 * Land biomes only; airport zones (with margin), carrier vicinity,
 * water and over-steep ground are excluded.  When candidates exceed
 * the cap the lowest hash values win, which keeps the subset stable
 * and evenly spread.  Pure.
 */
export function scatterTerrainProps(
  centerX: number, centerZ: number, maxInstances = MAX_PROP_INSTANCES,
): PropPlacement[] {
  const radius = PROP_SCATTER_RADIUS_M;
  const minCellX = Math.floor((centerX - radius) / PROP_CELL_M);
  const maxCellX = Math.floor((centerX + radius) / PROP_CELL_M);
  const minCellZ = Math.floor((centerZ - radius) / PROP_CELL_M);
  const maxCellZ = Math.floor((centerZ + radius) / PROP_CELL_M);
  const candidates: { hash: number; placement: PropPlacement }[] = [];
  for (let cz = minCellZ; cz <= maxCellZ; cz++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      const hash = terrainHash(cx * 1.37 + 11.1, cz * 1.91 - 7.3);
      // Cheap pre-filter: no biome places props above this density.
      if (hash > 0.78) continue;
      const jx = terrainHash(cx * 2.11 - 3.7, cz * 1.53 + 19.9);
      const jz = terrainHash(cx * 1.71 + 27.3, cz * 2.29 - 13.1);
      const x = (cx + 0.15 + jx * 0.7) * PROP_CELL_M;
      const z = (cz + 0.15 + jz * 0.7) * PROP_CELL_M;
      if (Math.hypot(x - centerX, z - centerZ) > radius) continue;
      if (inAirportZone(x, z, 160)) continue;
      if (CARRIERS.some((c) => Math.hypot(x - c.cx, z - c.cz) < 800)) continue;
      const sample = sampleTerrain(x, z);
      const table = PROP_TABLE[sample.biome];
      if (!table) continue; // water
      let pick = hash;
      let kind: PropKind | null = null;
      for (const [candidate, probability] of table) {
        if (pick < probability) { kind = candidate; break; }
        pick -= probability;
      }
      if (!kind) continue;
      const e = 28;
      const slope = Math.hypot(
        terrainPatchHeight(x + e, z) - terrainPatchHeight(x - e, z),
        terrainPatchHeight(x, z + e) - terrainPatchHeight(x, z - e),
      ) / (2 * e);
      if (slope > PROP_MAX_SLOPE[kind]) continue;
      const yawHash = terrainHash(cx * 3.17 + 5.9, cz * 2.71 + 31.7);
      const scaleHash = terrainHash(cx * 2.53 - 17.9, cz * 3.31 + 3.3);
      candidates.push({
        hash,
        placement: {
          kind,
          x,
          y: terrainPatchHeight(x, z),
          z,
          yaw: yawHash * Math.PI * 2,
          scale: kind === 'turbine' ? 0.9 + scaleHash * 0.25 : 0.75 + scaleHash * 0.7,
        },
      });
    }
  }
  candidates.sort((a, b) => a.hash - b.hash);
  return candidates.slice(0, Math.max(0, maxInstances)).map((c) => c.placement);
}

// ------------------------------------------------------------ ground sites

/** Ground-target visual state published with the traffic event. */
export interface GroundSiteVisual {
  id: string;
  position: readonly number[];
  alive: boolean;
}

/**
 * Visual base height for a ground site: the contact position is the
 * judgement point (usually y=0) and never moves; the model is only
 * lifted onto the visual terrain when the ground there is higher, so
 * it does not sink into a hillside.  Pure.
 */
export function groundSiteVisualY(position: readonly number[]): number {
  return Math.max(position[1] ?? 0, terrainPatchHeight(position[0], position[2]));
}

// ------------------------------------------------------------- scene layer

export type SceneModelId =
  | 'scene-airport' | 'scene-carrier' | 'scene-ground-site' | 'scene-terrain-props';
export type SceneTemplateState = 'loading' | 'ready' | 'failed';

export interface WorldSceneStats {
  templates: Record<SceneModelId, SceneTemplateState>;
  visibleSites: number;
  visibleGroundSites: number;
  propInstances: number;
  patchCenter: { x: number; z: number } | null;
  patchTriangles: number;
}

export interface WorldSceneOptions {
  /** Loader override for tests; defaults to the manifest glTF loader. */
  loadTemplate?: (id: SceneModelId) => Promise<THREE.Group>;
}

interface SiteInstance {
  root: THREE.Group;
  anchor: [number, number, number];
  yaw: number;
  visible: boolean;
  filled: boolean;
}

const SCENE_IDS: readonly SceneModelId[] = [
  'scene-airport', 'scene-carrier', 'scene-ground-site', 'scene-terrain-props',
];

/**
 * Owns the D5 overlay content.  Construct once with the AircraftView
 * scene, call update() every frame with the player snapshot and the
 * latest ground-site visuals.  Templates load async; until (or unless)
 * they arrive the shader block scenery underneath is the fallback and
 * this layer draws only the terrain patch.
 */
export class WorldScene {
  readonly root = new THREE.Group();
  private readonly templateState = new Map<SceneModelId, SceneTemplateState>();
  private readonly templates = new Map<SceneModelId, THREE.Group>();
  private readonly airports: SiteInstance[] = [];
  private readonly carriers: SiteInstance[] = [];
  private readonly groundSites = new Map<string, SiteInstance & { alive: boolean }>();
  private readonly patchGroup = new THREE.Group();
  private patchMesh: THREE.Mesh | null = null;
  private patchCenter: { x: number; z: number } | null = null;
  private patchTriangles = 0;
  private readonly sampleCache: TerrainSampleCache = new Map();
  private propMeshes: THREE.InstancedMesh[] = [];
  private propPlacements: PropPlacement[] = [];
  private propCenterKey = '';
  private disposed = false;
  private readonly loadTemplate: (id: SceneModelId) => Promise<THREE.Group>;
  private loadStarted = false;

  constructor(scene: THREE.Scene, options: WorldSceneOptions = {}) {
    this.root.name = 'world-scene';
    this.patchGroup.name = 'terrain-patch';
    this.root.add(this.patchGroup);
    scene.add(this.root);
    for (const runway of RUNWAYS) {
      this.airports.push(this.makeSite(
        `airport:${runway.id}`, [runway.cx, 0, runway.cz], airportMirrorYaw(runway.cx)));
    }
    for (const carrier of CARRIERS) {
      this.carriers.push(this.makeSite(
        `carrier:${carrier.id}`, [carrier.cx, 0, carrier.cz], 0));
    }
    this.loadTemplate = options.loadTemplate ?? ((id: SceneModelId) => {
      const entry = realisticModelFor('scene', id);
      if (!entry) return Promise.reject(new Error(`scene model not in manifest: ${id}`));
      return loadSceneTemplate(entry);
    });
    for (const id of SCENE_IDS) this.templateState.set(id, 'loading');
  }

  /** Start fetching templates on first use, not at construction. */
  private ensureLoading(): void {
    if (this.loadStarted) return;
    this.loadStarted = true;
    for (const id of SCENE_IDS) {
      this.loadTemplate(id).then((template) => {
        if (this.disposed) return;
        this.templates.set(id, template);
        this.templateState.set(id, 'ready');
        if (id === 'scene-airport') for (const s of this.airports) this.fillSite(s, template);
        if (id === 'scene-carrier') for (const s of this.carriers) this.fillSite(s, template);
        if (id === 'scene-ground-site') {
          for (const s of this.groundSites.values()) this.fillSite(s, template);
        }
        if (id === 'scene-terrain-props') this.rebuildProps(true);
      }).catch((error: unknown) => {
        // Fallback is the shader block scenery; never blank, never throw.
        this.templateState.set(id, 'failed');
        console.warn(`[WorldScene] ${id} 載入失敗，保留 shader 方塊場景：${
          error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  /**
   * Per-frame placement.  player is the flight snapshot (world position
   * + body->world orientation quaternion); groundSites is the latest
   * published ground-target list (may be empty).
   */
  update(
    player: { position: readonly number[]; orientation: readonly number[] },
    groundSites: readonly GroundSiteVisual[] = [],
  ): void {
    if (this.disposed) return;
    this.ensureLoading();
    const [px, , pz] = player.position;
    for (const site of this.airports) this.placeSite(site, player, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M);
    for (const site of this.carriers) this.placeSite(site, player, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M);
    this.syncGroundSites(groundSites);
    for (const site of this.groundSites.values()) {
      if (!site.alive) {
        site.visible = false;
        site.root.visible = false;
        continue;
      }
      this.placeSite(site, player, SCENE_GROUND_NEAR_M, SCENE_GROUND_FAR_M);
    }
    const next = nextPatchCenter(px, pz, this.patchCenter);
    if (next) this.rebuildPatch(next.x, next.z);
    if (this.patchCenter) {
      const { position, quaternion } = overlayTransform(
        [this.patchCenter.x, 0, this.patchCenter.z], player.position, player.orientation);
      this.patchGroup.position.copy(position);
      this.patchGroup.quaternion.copy(quaternion);
      this.patchGroup.visible = true;
    }
  }

  stats(): WorldSceneStats {
    const templates = {} as Record<SceneModelId, SceneTemplateState>;
    for (const id of SCENE_IDS) templates[id] = this.templateState.get(id) ?? 'loading';
    return {
      templates,
      visibleSites: [...this.airports, ...this.carriers]
        .filter((s) => s.root.visible && s.filled).length,
      visibleGroundSites: [...this.groundSites.values()]
        .filter((s) => s.root.visible && s.filled && s.alive).length,
      propInstances: this.propMeshes.length ? this.propPlacements.length : 0,
      patchCenter: this.patchCenter ? { ...this.patchCenter } : null,
      patchTriangles: this.patchTriangles,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.root.removeFromParent();
    if (this.patchMesh) {
      this.patchMesh.geometry.dispose();
      (this.patchMesh.material as THREE.Material).dispose();
      this.patchMesh = null;
    }
    this.clearProps();
    // Site clones share template buffers (userData.shared): dropping the
    // references is enough; the cached templates own the GPU resources.
    this.sampleCache.clear();
  }

  private makeSite(name: string, anchor: [number, number, number], yaw: number): SiteInstance {
    const root = new THREE.Group();
    root.name = `world-scene:${name}`;
    root.visible = false;
    this.root.add(root);
    return { root, anchor, yaw, visible: false, filled: false };
  }

  private fillSite(site: SiteInstance, template: THREE.Group): void {
    if (site.filled) return;
    site.root.add(cloneRealisticShared(template));
    site.filled = true;
  }

  private placeSite(
    site: SiteInstance,
    player: { position: readonly number[]; orientation: readonly number[] },
    nearM: number, farM: number,
  ): void {
    const distance = Math.hypot(
      site.anchor[0] - player.position[0],
      site.anchor[1] - player.position[1],
      site.anchor[2] - player.position[2],
    );
    site.visible = sceneLodVisible(distance, site.visible, nearM, farM);
    site.root.visible = site.visible && site.filled;
    if (!site.visible) return;
    const { position, quaternion } = overlayTransform(
      site.anchor, player.position, player.orientation, site.yaw);
    site.root.position.copy(position);
    site.root.quaternion.copy(quaternion);
  }

  private syncGroundSites(groundSites: readonly GroundSiteVisual[]): void {
    const seen = new Set<string>();
    for (const site of groundSites) {
      seen.add(site.id);
      let instance = this.groundSites.get(site.id);
      if (!instance) {
        instance = {
          ...this.makeSite(`ground:${site.id}`, [0, 0, 0], 0),
          alive: site.alive,
        };
        this.groundSites.set(site.id, instance);
        const template = this.templates.get('scene-ground-site');
        if (template) this.fillSite(instance, template);
      }
      instance.alive = site.alive;
      instance.anchor = [
        site.position[0],
        groundSiteVisualY(site.position),
        site.position[2],
      ];
    }
    for (const [id, instance] of this.groundSites) {
      if (!seen.has(id)) {
        instance.root.removeFromParent();
        this.groundSites.delete(id);
      }
    }
  }

  private rebuildPatch(centerX: number, centerZ: number): void {
    if (this.sampleCache.size > 90_000) this.sampleCache.clear();
    const data = buildTerrainPatchData(centerX, centerZ, this.sampleCache);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 4));
    geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geometry.computeVertexNormals();
    if (!this.patchMesh) {
      const material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        transparent: true,
        roughness: 1,
        metalness: 0,
        // Bias the patch back so set-piece surfaces (runway, deck) win
        // the depth test where they lie on the flattened terrain; the
        // overlay near plane (0.01 m for the cockpit) leaves little
        // depth precision at kilometre ranges.
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      });
      this.patchMesh = new THREE.Mesh(geometry, material);
      this.patchMesh.name = 'terrain-patch-mesh';
      // Draw before other transparents (canopy glass, smoke); opaque
      // cockpit/traffic already wrote depth, so occlusion still works.
      this.patchMesh.renderOrder = -10;
      this.patchMesh.frustumCulled = false;
      this.patchGroup.add(this.patchMesh);
    } else {
      this.patchMesh.geometry.dispose();
      this.patchMesh.geometry = geometry;
    }
    this.patchCenter = { x: centerX, z: centerZ };
    this.patchTriangles = data.triangleCount;
    this.rebuildProps(false);
  }

  private clearProps(): void {
    for (const mesh of this.propMeshes) {
      mesh.removeFromParent();
      mesh.dispose();
      // Geometry/material are per-kind clones of template parts, owned here.
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.propMeshes = [];
  }

  /**
   * (Re)build instanced props for the current patch centre.  Skips
   * silently until the prop kit template arrives; placements are
   * deterministic per centre, so a rebuild only happens on snap.
   */
  private rebuildProps(force: boolean): void {
    const template = this.templates.get('scene-terrain-props');
    if (!template || !this.patchCenter) return;
    const key = `${this.patchCenter.x},${this.patchCenter.z}`;
    if (!force && key === this.propCenterKey) return;
    this.propCenterKey = key;
    this.propPlacements = scatterTerrainProps(this.patchCenter.x, this.patchCenter.z);
    this.clearProps();
    const byKind = new Map<PropKind, PropPlacement[]>();
    for (const placement of this.propPlacements) {
      const list = byKind.get(placement.kind) ?? [];
      list.push(placement);
      byKind.set(placement.kind, list);
    }
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const axisY = new THREE.Vector3(0, 1, 0);
    for (const kind of PROP_KINDS) {
      const placements = byKind.get(kind);
      if (!placements?.length) continue;
      const node = template.getObjectByName(PROP_NODE_NAMES[kind]);
      if (!node) continue; // missing node: skip that kind, never throw
      node.updateWorldMatrix(true, true);
      const nodeInverse = new THREE.Matrix4().copy(node.matrixWorld).invert();
      node.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        // Bake the part's transform relative to the prop node into a
        // cloned geometry; instances then place whole props.
        const geometry = mesh.geometry.clone();
        mesh.updateWorldMatrix(true, false);
        geometry.applyMatrix4(new THREE.Matrix4()
          .multiplyMatrices(nodeInverse, mesh.matrixWorld));
        const material = Array.isArray(mesh.material)
          ? mesh.material[0].clone()
          : mesh.material.clone();
        const instanced = new THREE.InstancedMesh(geometry, material, placements.length);
        instanced.name = `terrain-props:${kind}`;
        instanced.frustumCulled = false;
        placements.forEach((placement, i) => {
          quaternion.setFromAxisAngle(axisY, placement.yaw);
          matrix.compose(
            new THREE.Vector3(
              placement.x - this.patchCenter!.x,
              placement.y,
              placement.z - this.patchCenter!.z,
            ),
            quaternion,
            new THREE.Vector3(placement.scale, placement.scale, placement.scale),
          );
          instanced.setMatrixAt(i, matrix);
        });
        instanced.instanceMatrix.needsUpdate = true;
        this.patchGroup.add(instanced);
        this.propMeshes.push(instanced);
      });
    }
  }
}

// Re-exported for tests/callers that anchor-check against sites.ts.
export type { Carrier, Runway };
