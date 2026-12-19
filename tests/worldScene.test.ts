import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  CARRIERS, LANDING, RUNWAYS, airportBuildings, inAirportZone,
} from '../src/world/sites';
import { SEA_LEVEL, sampleTerrain } from '../src/terrain/procedural';
import {
  DECISION_HEIGHT_AIRPORT_M, DECISION_HEIGHT_CARRIER_M,
} from '../src/navigation/ils';
import {
  REALISTIC_MODELS, REALISTIC_TOTAL_MAX_BYTES, realisticModelFor,
} from '../src/models/manifest';
import {
  MAX_PROP_INSTANCES, PROP_KINDS, PROP_NODE_NAMES,
  SCENE_GROUND_FAR_M, SCENE_GROUND_NEAR_M, SCENE_SITE_FAR_M, SCENE_SITE_NEAR_M,
  TERRAIN_PATCH_STEP_M, WorldScene,
  airportBuildingSide, airportMirrorYaw, buildTerrainPatchData,
  groundSiteVisualY, nextPatchCenter, overlayTransform,
  scatterTerrainProps, sceneLodVisible, terrainPatchHeight,
  type SceneModelId,
} from '../src/world/worldScene';

const publicDir = join(process.cwd(), 'public');

interface GltfDoc {
  asset: { version: string };
  buffers?: { uri?: string }[];
  images?: { uri?: string }[];
  nodes?: { name?: string }[];
  meshes?: { primitives: { indices?: number }[] }[];
  accessors?: { count: number }[];
}

function triangleCount(doc: GltfDoc): number {
  let tris = 0;
  for (const mesh of doc.meshes ?? []) {
    for (const prim of mesh.primitives) {
      if (prim.indices !== undefined) {
        tris += Math.floor((doc.accessors?.[prim.indices]?.count ?? 0) / 3);
      }
    }
  }
  return tris;
}

describe('D5 world scene: judgement anchors unchanged', () => {
  it('runway/carrier dimensions, deck and island anchors are frozen', () => {
    for (const r of RUNWAYS) {
      expect(r.halfLen, r.id).toBe(1200);
      expect(r.halfWid, r.id).toBe(34);
    }
    for (const c of CARRIERS) {
      expect(c.halfLen, c.id).toBe(190);
      expect(c.halfWid, c.id).toBe(42);
      expect(c.deckY, c.id).toBe(24);
      expect(c.islandX, c.id).toBe(50);
      expect(c.islandZ, c.id).toBe(-58);
      expect(c.islandHalf, c.id).toBe(8);
      expect(c.islandH, c.id).toBe(48);
    }
  });

  it('landing limits and ILS decision heights are frozen', () => {
    expect(LANDING).toEqual({
      maxSink: 5, maxRollDeg: 10, minPitchDeg: -3,
      maxPitchDeg: 18, maxSpeed: 95, maxHeadingDeg: 25,
    });
    expect(DECISION_HEIGHT_AIRPORT_M).toBe(60);
    expect(DECISION_HEIGHT_CARRIER_M).toBe(45);
  });
});

describe('D5 world scene: manifest scene assets', () => {
  it('registers four scene pieces with the D5 budgets', () => {
    const scene = REALISTIC_MODELS.filter((e) => e.kind === 'scene');
    expect(scene.map((e) => e.id).sort()).toEqual([
      'scene-airport', 'scene-carrier', 'scene-ground-site', 'scene-terrain-props',
    ]);
    const budget = (id: string) => {
      const entry = realisticModelFor('scene', id)!;
      return [entry.path, entry.maxBytes, entry.maxTriangles];
    };
    expect(budget('scene-airport')).toEqual(['models/scene-airport.gltf', 600_000, 28_000]);
    expect(budget('scene-carrier')).toEqual(['models/scene-carrier.gltf', 600_000, 28_000]);
    expect(budget('scene-ground-site')).toEqual(['models/scene-ground-site.gltf', 350_000, 14_000]);
    expect(budget('scene-terrain-props')).toEqual(['models/scene-terrain-props.gltf', 350_000, 14_000]);
    // Raised for the four lazy, near-LOD-only scene pieces, then again
    // in D7 for the lazy-loaded cockpit asset (see manifest).
    expect(REALISTIC_TOTAL_MAX_BYTES).toBe(11_900_000);
  });

  it('scene asset files exist, are self-contained and fit budgets', () => {
    for (const entry of REALISTIC_MODELS.filter((e) => e.kind === 'scene')) {
      const file = join(publicDir, entry.path);
      expect(existsSync(file), `missing D5 scene asset: ${entry.path}`).toBe(true);
      expect(statSync(file).size, entry.id).toBeLessThanOrEqual(entry.maxBytes);
      const doc = JSON.parse(readFileSync(file, 'utf8')) as GltfDoc;
      expect(doc.asset.version, entry.id).toBe('2.0');
      for (const item of [...(doc.buffers ?? []), ...(doc.images ?? [])]) {
        expect(item.uri?.startsWith('data:'), `${entry.id} external uri`).toBe(true);
      }
      const tris = triangleCount(doc);
      expect(tris, entry.id).toBeGreaterThan(0);
      expect(tris, entry.id).toBeLessThanOrEqual(entry.maxTriangles);
    }
  });

  it('terrain props kit carries the five named prop nodes', () => {
    const entry = realisticModelFor('scene', 'scene-terrain-props')!;
    const file = join(publicDir, entry.path);
    expect(existsSync(file), `missing D5 scene asset: ${entry.path}`).toBe(true);
    const doc = JSON.parse(readFileSync(file, 'utf8')) as GltfDoc;
    const names = new Set((doc.nodes ?? []).map((n) => n.name));
    for (const kind of PROP_KINDS) {
      expect(names.has(PROP_NODE_NAMES[kind]), PROP_NODE_NAMES[kind]).toBe(true);
    }
  });
});

describe('D5 world scene: LOD hysteresis and airport side', () => {
  it('site LOD shows inside 16 km and hides beyond 18 km', () => {
    expect(SCENE_SITE_NEAR_M).toBe(16_000);
    expect(SCENE_SITE_FAR_M).toBe(18_000);
    expect(sceneLodVisible(15_999, false, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M)).toBe(true);
    expect(sceneLodVisible(17_000, false, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M)).toBe(false);
    expect(sceneLodVisible(17_000, true, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M)).toBe(true);
    expect(sceneLodVisible(18_001, true, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M)).toBe(false);
    expect(sceneLodVisible(Number.NaN, true, SCENE_SITE_NEAR_M, SCENE_SITE_FAR_M)).toBe(true);
  });

  it('ground-site LOD shows inside 12 km and hides beyond 14 km', () => {
    expect(SCENE_GROUND_NEAR_M).toBe(12_000);
    expect(SCENE_GROUND_FAR_M).toBe(14_000);
    expect(sceneLodVisible(11_999, false, SCENE_GROUND_NEAR_M, SCENE_GROUND_FAR_M)).toBe(true);
    expect(sceneLodVisible(13_000, false, SCENE_GROUND_NEAR_M, SCENE_GROUND_FAR_M)).toBe(false);
    expect(sceneLodVisible(13_000, true, SCENE_GROUND_NEAR_M, SCENE_GROUND_FAR_M)).toBe(true);
    expect(sceneLodVisible(14_001, true, SCENE_GROUND_NEAR_M, SCENE_GROUND_FAR_M)).toBe(false);
  });

  it('building side mirrors the sites.ts shader-block rule', () => {
    expect(airportBuildingSide(-5000)).toBe(1);
    expect(airportBuildingSide(5000)).toBe(-1);
    expect(airportBuildingSide(0)).toBe(-1);
    expect(airportMirrorYaw(-5000)).toBe(0);
    expect(airportMirrorYaw(5000)).toBe(Math.PI);
    // The glTF buildings (+X authored, mirrored by yaw) must land on the
    // same side as the shader blocks for every generated runway.
    const blocks = airportBuildings();
    for (const r of RUNWAYS) {
      const mine = blocks.filter(([, z]) => Math.abs(z - r.cz) < r.halfLen + 1);
      expect(mine.length, r.id).toBeGreaterThan(0);
      for (const [x] of mine) {
        expect(Math.sign(x - r.cx), r.id).toBe(airportBuildingSide(r.cx));
      }
      // Model +X after mirror yaw points at the building side.
      expect(Math.cos(airportMirrorYaw(r.cx)), r.id).toBe(airportBuildingSide(r.cx));
    }
  });
});

describe('D5 world scene: overlay transform matches traffic', () => {
  const identity = [0, 0, 0, 1];

  it('identity player orientation: east is ahead, south is right', () => {
    const east = overlayTransform([100, 0, 0], [0, 0, 0], identity);
    expect(east.position.x).toBeCloseTo(0);
    expect(east.position.y).toBeCloseTo(0);
    expect(east.position.z).toBeCloseTo(-100);
    const south = overlayTransform([0, 0, 100], [0, 0, 0], identity);
    expect(south.position.x).toBeCloseTo(100);
    expect(south.position.z).toBeCloseTo(0);
    const up = overlayTransform([0, 50, 0], [0, 0, 0], identity);
    expect(up.position.y).toBeCloseTo(50);
  });

  it('player facing north: model axes align with three.js axes', () => {
    // Body +X (forward) -> world -Z (north) is rotY(+90 deg).
    const north = [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)];
    const ahead = overlayTransform([0, 0, -100], [0, 0, 0], north);
    expect(ahead.position.x).toBeCloseTo(0);
    expect(ahead.position.z).toBeCloseTo(-100);
    const right = overlayTransform([100, 0, 0], [0, 0, 0], north);
    expect(right.position.x).toBeCloseTo(100);
    expect(right.position.z).toBeCloseTo(0);
    // Identity overlay quaternion: authored +X east stays screen-right,
    // authored +Z (runway south end) stays behind the northbound pilot.
    const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(ahead.quaternion);
    const zAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(ahead.quaternion);
    expect(xAxis.x).toBeCloseTo(1);
    expect(zAxis.z).toBeCloseTo(1);
  });

  it('airport mirror yaw flips the authored +X building side', () => {
    const mirrored = overlayTransform([0, 0, 0], [0, 0, 0], identity, Math.PI);
    const plain = overlayTransform([0, 0, 0], [0, 0, 0], identity, 0);
    const mx = new THREE.Vector3(1, 0, 0).applyQuaternion(mirrored.quaternion);
    const px = new THREE.Vector3(1, 0, 0).applyQuaternion(plain.quaternion);
    expect(mx.x).toBeCloseTo(-px.x);
    expect(mx.z).toBeCloseTo(-px.z);
  });
});

describe('D5 world scene: terrain patch', () => {
  it('patch heights equal sampleTerrain outside flatten/water areas', () => {
    const r = RUNWAYS[0];
    const data = buildTerrainPatchData(r.cx, r.cz);
    expect(data.grid).toBe(161);
    expect(data.triangleCount).toBe(51_200);
    const half = 6000;
    let checked = 0;
    for (let iz = 0; iz < data.grid; iz += 5) {
      for (let ix = 0; ix < data.grid; ix += 5) {
        const i = iz * data.grid + ix;
        const wx = r.cx - half + ix * TERRAIN_PATCH_STEP_M;
        const wz = r.cz - half + iz * TERRAIN_PATCH_STEP_M;
        const sample = sampleTerrain(wx, wz);
        const nearSite = RUNWAYS.some((q) =>
          Math.abs(wx - q.cx) < 1300 && Math.abs(wz - q.cz) < q.halfLen + 1200)
          || CARRIERS.some((q) =>
            Math.abs(wx - q.cx) < 1100 && Math.abs(wz - q.cz) < q.halfLen + 1100);
        const y = data.positions[i * 3 + 1];
        if (sample.biome === 'water' && !nearSite) {
          expect(y).toBe(SEA_LEVEL);
          checked++;
        } else if (!nearSite && sample.height >= SEA_LEVEL) {
          expect(y).toBeCloseTo(sample.height, 4);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it('airport surroundings flatten to the runway plane y=0', () => {
    for (const r of RUNWAYS) {
      expect(terrainPatchHeight(r.cx, r.cz), r.id).toBe(0);
      expect(terrainPatchHeight(r.cx - r.halfWid, r.cz - r.halfLen), r.id).toBe(0);
      expect(terrainPatchHeight(r.cx + r.halfWid, r.cz + r.halfLen), r.id).toBe(0);
      // Building strip side is flat too.
      expect(terrainPatchHeight(r.cx + airportBuildingSide(r.cx) * 190, r.cz), r.id).toBe(0);
    }
  });

  it('carrier surroundings flatten to sea level', () => {
    for (const c of CARRIERS) {
      expect(terrainPatchHeight(c.cx, c.cz), c.id).toBe(SEA_LEVEL);
      expect(terrainPatchHeight(c.cx + c.islandX, c.cz + c.islandZ), c.id).toBe(SEA_LEVEL);
      expect(terrainPatchHeight(c.cx - c.halfWid, c.cz + c.halfLen), c.id).toBe(SEA_LEVEL);
    }
  });

  it('edge alpha fades to zero, centre is opaque', () => {
    const data = buildTerrainPatchData(0, 0);
    const alphaAt = (ix: number, iz: number) =>
      data.colors[(iz * data.grid + ix) * 4 + 3];
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(data.grid - 1, data.grid - 1)).toBe(0);
    expect(alphaAt(80, 80)).toBe(1);
  });

  it('patch centre snaps only after moving past the threshold', () => {
    expect(nextPatchCenter(123, -456, null)).toEqual({ x: 150, z: -450 });
    expect(nextPatchCenter(100, 100, { x: 0, z: 0 })).toBeNull();
    expect(nextPatchCenter(399, 0, { x: 0, z: 0 })).toBeNull();
    const moved = nextPatchCenter(1000, 40, { x: 0, z: 0 })!;
    expect(moved.x % TERRAIN_PATCH_STEP_M).toBe(0);
    expect(moved.z % TERRAIN_PATCH_STEP_M).toBe(0);
    expect(moved).toEqual({ x: 975, z: 75 });
  });
});

describe('D5 world scene: prop scatter', () => {
  it('is deterministic for the same centre', () => {
    const a = scatterTerrainProps(RUNWAYS[0].cx, RUNWAYS[0].cz);
    const b = scatterTerrainProps(RUNWAYS[0].cx, RUNWAYS[0].cz);
    expect(a.length).toBeGreaterThan(100);
    expect(b).toEqual(a);
  });

  it('respects the instance cap in dense forest', () => {
    const props = scatterTerrainProps(-24_000, 24_000);
    expect(props.length).toBeLessThanOrEqual(MAX_PROP_INSTANCES);
    expect(props.length).toBeGreaterThan(1000);
  });

  it('avoids airport zones, water and steep ground; sits on terrain', () => {
    const props = scatterTerrainProps(RUNWAYS[0].cx, RUNWAYS[0].cz);
    for (const p of props) {
      expect(PROP_KINDS).toContain(p.kind);
      expect(inAirportZone(p.x, p.z, 160)).toBe(false);
      expect(sampleTerrain(p.x, p.z).biome).not.toBe('water');
      expect(p.y).toBeCloseTo(terrainPatchHeight(p.x, p.z), 6);
      const e = 28;
      const slope = Math.hypot(
        terrainPatchHeight(p.x + e, p.z) - terrainPatchHeight(p.x - e, p.z),
        terrainPatchHeight(p.x, p.z + e) - terrainPatchHeight(p.x, p.z - e),
      ) / (2 * e);
      expect(slope).toBeLessThanOrEqual(0.95);
    }
  });

  it('ground site visual height lifts onto terrain, never below判定 y', () => {
    const r = RUNWAYS[0];
    expect(groundSiteVisualY([r.cx, 0, r.cz])).toBe(0);
    expect(groundSiteVisualY([0, 0, 0])).toBe(0); // water: stays at判定 y
    expect(groundSiteVisualY([0, 500, 0])).toBe(500);
  });
});

function fakeTemplate(id: SceneModelId): THREE.Group {
  const group = new THREE.Group();
  group.name = `fake-${id}`;
  if (id === 'scene-terrain-props') {
    for (const kind of PROP_KINDS) {
      const node = new THREE.Group();
      node.name = PROP_NODE_NAMES[kind];
      node.add(new THREE.Mesh(
        new THREE.BoxGeometry(2, 6, 2),
        new THREE.MeshStandardMaterial({ color: 0x336633 }),
      ));
      group.add(node);
    }
  } else {
    group.add(new THREE.Mesh(
      new THREE.BoxGeometry(10, 5, 10),
      new THREE.MeshStandardMaterial({ color: 0x888888 }),
    ));
  }
  return group;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('D5 world scene: layer behaviour and fallback', () => {
  it('load failure keeps shader fallback: no throw, nothing visible', async () => {
    const scene = new THREE.Scene();
    const world = new WorldScene(scene, {
      loadTemplate: () => Promise.reject(new Error('missing asset')),
    });
    const r = RUNWAYS[0];
    const frame = () => world.update(
      { position: [r.cx, 300, r.cz], orientation: [0, 0, 0, 1] },
      [{ id: 'SITE-01', position: [r.cx + 500, 0, r.cz], alive: true }],
    );
    expect(frame).not.toThrow(); // first update kicks off the lazy load
    await tick();
    expect(frame).not.toThrow();
    const stats = world.stats();
    expect(Object.values(stats.templates)).toEqual(['failed', 'failed', 'failed', 'failed']);
    expect(stats.visibleSites).toBe(0);
    expect(stats.visibleGroundSites).toBe(0);
    expect(stats.propInstances).toBe(0);
    // Terrain patch still builds without any glTF.
    expect(stats.patchTriangles).toBe(51_200);
    world.dispose();
  });

  it('loaded templates show near sites, hide far, hide dead ground sites', async () => {
    const scene = new THREE.Scene();
    const world = new WorldScene(scene, {
      loadTemplate: (id) => Promise.resolve(fakeTemplate(id)),
    });
    const r = RUNWAYS[0];
    const player = { position: [r.cx, 300, r.cz - 3000], orientation: [0, 0, 0, 1] };
    world.update(player, []); // first update kicks off the lazy load
    await tick();
    world.update(player, [
      { id: 'SITE-01', position: [r.cx + 800, 0, r.cz - 2000], alive: true },
      { id: 'SITE-02', position: [r.cx + 900, 0, r.cz - 2000], alive: false },
    ]);
    let stats = world.stats();
    expect(Object.values(stats.templates)).toEqual(['ready', 'ready', 'ready', 'ready']);
    expect(stats.visibleSites).toBeGreaterThanOrEqual(1);
    expect(stats.visibleGroundSites).toBe(1); // dead one hidden
    expect(stats.propInstances).toBeGreaterThan(0);
    expect(stats.propInstances).toBeLessThanOrEqual(MAX_PROP_INSTANCES);

    // Far from every site: LOD hides the set pieces again.
    const far = { position: [90_000, 4000, 90_000], orientation: [0, 0, 0, 1] };
    for (const site of [...RUNWAYS, ...CARRIERS]) {
      expect(Math.hypot(site.cx - far.position[0], site.cz - far.position[2]))
        .toBeGreaterThan(SCENE_SITE_FAR_M);
    }
    world.update(far, []);
    stats = world.stats();
    expect(stats.visibleSites).toBe(0);
    expect(stats.visibleGroundSites).toBe(0);
    world.dispose();
  });
});
