import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REALISTIC_MODELS, REALISTIC_TOTAL_MAX_BYTES, realisticModelFor,
} from '../src/models/manifest';
import { aircraftRegistry } from '../src/aircraft/registry';
import { POD_CATALOG } from '../src/aircraft/pods';
import { CANNON_CATALOG } from '../src/combat/cannonCatalog';
import { buildCarriedStoreModel } from '../src/aircraft/loadoutEntities';
import {
  exhaustAnchorZ, missileLodRealistic,
  MISSILE_LOD_FAR_M, MISSILE_LOD_NEAR_M,
} from '../src/combat/projectileScene';
import weaponCatalog from '../src/combat/weapons.json';

interface GltfDoc {
  asset: { version: string };
  buffers?: { uri?: string; byteLength: number }[];
  images?: { uri?: string }[];
  nodes?: { name?: string }[];
  meshes?: { primitives: { indices?: number }[] }[];
  accessors?: { count: number }[];
  materials?: { name?: string }[];
}

const publicDir = join(process.cwd(), 'public');

function loadGltf(path: string): GltfDoc {
  return JSON.parse(readFileSync(join(publicDir, path), 'utf8')) as GltfDoc;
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

describe('realistic model manifest (batch D1–D7)', () => {
  it('covers all 16 aircraft and every store, with unique ids', () => {
    const keys = REALISTIC_MODELS.map((e) => `${e.kind}:${e.id}`);
    expect(new Set(keys).size).toBe(keys.length);
    // D2: every registered airframe has a Blender model.
    const aircraftIds = REALISTIC_MODELS.filter((e) => e.kind === 'aircraft')
      .map((e) => e.id).sort();
    expect(aircraftIds).toEqual(aircraftRegistry.list().map((a) => a.key).sort());
    // D4: all 16 missiles, all 5 pods, all 16 per-airframe cannons.
    const missileIds = REALISTIC_MODELS.filter((e) => e.kind === 'missile')
      .map((e) => e.id).sort();
    expect(missileIds).toEqual(
      (weaponCatalog as { id: string }[]).map((w) => w.id).sort());
    const podIds = REALISTIC_MODELS.filter((e) => e.kind === 'pod')
      .map((e) => e.id).sort();
    expect(podIds).toEqual(Object.keys(POD_CATALOG).sort());
    const cannonIds = REALISTIC_MODELS.filter((e) => e.kind === 'cannon')
      .map((e) => e.id).sort();
    expect(cannonIds).toEqual(Object.keys(CANNON_CATALOG).sort());
    // D5: + 4 scene set pieces (airport/carrier/ground-site/props).
    expect(REALISTIC_MODELS.filter((e) => e.kind === 'scene')).toHaveLength(4);
    expect(REALISTIC_MODELS.filter((e) => e.kind === 'fx')).toHaveLength(2);
    // D7: + 1 physical cockpit asset.
    expect(REALISTIC_MODELS.filter((e) => e.kind === 'cockpit')).toHaveLength(1);
    expect(REALISTIC_MODELS).toHaveLength(60);
    expect(realisticModelFor('missile', 'emberfall09')).toBeDefined();
    expect(realisticModelFor('pod', 'ew-pod')).toBeDefined();
    expect(realisticModelFor('cannon', 'brontide-97')?.path)
      .toBe('models/cannon-brontide-97.gltf');
  });

  it('per-type trait structure is present (not recolours)', () => {
    const nodesOf = (id: string) =>
      new Set((loadGltf(`models/${id}.gltf`).nodes ?? []).map((n) => n.name));
    const expectNode = (id: string, node: string) =>
      expect(nodesOf(id).has(node), `${id} missing ${node}`).toBe(true);
    expectNode('pelagia-9', 'arrestor_hook');       // carrier
    expectNode('pelagia-9', 'fold_hinge_r');        // folding wing
    expectNode('vespa-18', 'arrestor_hook');
    expectNode('foehn-4', 'sweep_pivot_r');         // variable sweep
    expectNode('foehn-4', 'wing_glove_r');
    expectNode('brontide-97', 'gun_housing');       // rotary cannon
    expectNode('brontide-97', 'nacelle_r');         // twin nacelles
    expectNode('helios-keep-37', 'turret_dorsal');  // fortress turrets
    expectNode('revenant-3', 'ew_blister_r');       // built-in EW
    expectNode('revenant-3', 'canopy_rear');        // tandem
    expectNode('aquila-22', 'bay_door_r');          // stealth bay
    expectNode('acantha-15', 'intake_ventral');     // blended strike
    expectNode('sirocco-8', 'canard_r');            // canard-delta
    expectNode('accipiter-16', 'intake_chin');      // single-engine chin
    expectNode('pallas-s', 'intake_wedge');         // hypersonic wedge
    expectNode('noctua-12', 'sensor_strip_r');      // recon sensors
  });

  it('every manifest id exists in its game registry', () => {
    const aircraftKeys = new Set(aircraftRegistry.list().map((a) => a.key));
    const weaponIds = new Set((weaponCatalog as { id: string }[]).map((w) => w.id));
    for (const entry of REALISTIC_MODELS) {
      if (entry.kind === 'aircraft') expect(aircraftKeys.has(entry.id), entry.id).toBe(true);
      if (entry.kind === 'missile') expect(weaponIds.has(entry.id), entry.id).toBe(true);
      if (entry.kind === 'pod') expect(POD_CATALOG[entry.id], entry.id).toBeDefined();
      if (entry.kind === 'cannon') expect(CANNON_CATALOG[entry.id], entry.id).toBeDefined();
    }
  });

  it('asset files exist, are self-contained text glTF, and fit budgets', () => {
    let total = 0;
    for (const entry of REALISTIC_MODELS) {
      const file = join(publicDir, entry.path);
      expect(existsSync(file), entry.path).toBe(true);
      const bytes = statSync(file).size;
      total += bytes;
      expect(bytes, entry.id).toBeLessThanOrEqual(entry.maxBytes);
      const doc = loadGltf(entry.path);
      expect(doc.asset.version).toBe('2.0');
      // No external references: buffers/images must be embedded data URIs so
      // the asset works on GitHub Pages and travels as UTF-8 text.
      for (const item of [...(doc.buffers ?? []), ...(doc.images ?? [])]) {
        expect(item.uri?.startsWith('data:'), `${entry.id} external uri`).toBe(true);
      }
      expect(triangleCount(doc), entry.id).toBeLessThanOrEqual(entry.maxTriangles);
      // Scene pieces get their own checks in tests/worldScene.test.ts;
      // the detail floors below are for aircraft/stores.
      if (entry.kind !== 'scene') {
        expect(triangleCount(doc), entry.id).toBeGreaterThan(500);
        expect((doc.materials ?? []).length, entry.id).toBeGreaterThanOrEqual(4);
      }
    }
    expect(total).toBeLessThanOrEqual(REALISTIC_TOTAL_MAX_BYTES);
  });

  it('all aircraft keep named animated parts with hinge pivots', () => {
    for (const entry of REALISTIC_MODELS.filter((e) => e.kind === 'aircraft')) {
      const names = new Set((loadGltf(entry.path).nodes ?? []).map((n) => n.name));
      for (const part of [
        'anim_canopy', 'anim_gear_nose', 'anim_gear_main_l', 'anim_gear_main_r',
        'anim_aileron_l', 'anim_aileron_r', 'anim_stab_l', 'anim_stab_r',
        'anim_rudder_l', 'anim_rudder_r', 'fuselage',
      ]) {
        expect(names.has(part), `${entry.id} missing ${part}`).toBe(true);
      }
    }
  });

  it('D7 anim hinge nodes and cockpit pivots exist', () => {
    const nodesOf = (path: string) =>
      new Set((loadGltf(path).nodes ?? []).map((n) => n.name));
    const expectNodes = (path: string, nodes: string[]) => {
      const names = nodesOf(path);
      for (const node of nodes) {
        expect(names.has(node), `${path} missing ${node}`).toBe(true);
      }
    };
    // Variable-sweep / folding-wing / thrust-vectoring hinges driven by
    // animNodeRotations in src/models/flightModel.ts.
    expectNodes('models/foehn-4.gltf', ['anim_wing_sweep_l', 'anim_wing_sweep_r']);
    expectNodes('models/pelagia-9.gltf', ['anim_wing_fold_l', 'anim_wing_fold_r']);
    expectNodes('models/vespa-18.gltf', ['anim_wing_fold_l', 'anim_wing_fold_r']);
    expectNodes('models/aquila-22.gltf', ['anim_nozzle_l', 'anim_nozzle_r']);
    expectNodes('models/pallas-s.gltf', ['anim_nozzle_l', 'anim_nozzle_r']);
    // Physical cockpit: stick/throttle hinge pivots (cockpit_* nodes).
    expectNodes('models/cockpit.gltf', ['cockpit_stick', 'cockpit_throttle']);
    const cockpitNames = [...nodesOf('models/cockpit.gltf')];
    expect(cockpitNames.some((n) => n?.startsWith('cockpit_'))).toBe(true);
  });

  it('stores have seeker/sensor detail parts', () => {
    const stellarine = new Set((loadGltf('models/stellarine17.gltf').nodes ?? []).map((n) => n.name));
    expect(stellarine.has('seeker_dome')).toBe(true);
    const pod = new Set((loadGltf('models/targeting-pod.gltf').nodes ?? []).map((n) => n.name));
    expect(pod.has('gimbal_ball')).toBe(true);
    expect(pod.has('sensor_lens')).toBe(true);
  });

  it('D4 missiles carry per-guidance features and exhaust anchors', () => {
    const nodesOf = (path: string) =>
      new Set((loadGltf(path).nodes ?? []).map((n) => n.name));
    const expectNode = (id: string, node: string) =>
      expect(nodesOf(`models/${id}.gltf`).has(node), `${id} missing ${node}`).toBe(true);
    // Every missile exposes the D6 plume interface + suspension detail.
    for (const entry of REALISTIC_MODELS.filter((e) => e.kind === 'missile')) {
      const names = nodesOf(entry.path);
      expect(names.has('exhaust_anchor'), entry.id).toBe(true);
      expect(names.has('raceway'), entry.id).toBe(true);
      expect([...names].some((n) => n?.startsWith('lug')), entry.id).toBe(true);
    }
    expectNode('emberfall09', 'seeker_window');   // laser window
    expectNode('maelstrom33', 'duct_ring');       // ducted-fan cruise tail
    expectNode('maelstrom33', 'intake_r');        // side intakes
    expectNode('stormlance66', 'rf_antenna_0');   // passive RF seeker
    expectNode('stormlance66', 'blade_top_0');    // antenna blades
    expectNode('astraea01', 'imager_strip_r');    // scene matching
    expectNode('rimefang12', 'twin_body_l');      // twin bodies
    expectNode('rimefang12', 'twin_bridge');
    expectNode('anvilfall20', 'gps_patch');       // GPS glide bomb
    expectNode('anvilfall20', 'tail_cone');       // unpowered
    expectNode('emberwing54', 'radome');          // active radar
    expectNode('emberwing54', 'nozzle_2');        // triple nozzle
    expectNode('sableclaw07', 'tvc_vane_0');      // thrust vectoring
    expectNode('seawraith28', 'intake_ventral');  // sea-skimmer intake
    expectNode('driftwing40', 'seeker_window');   // laser terminal
    expectNode('glasswing14', 'gps_patch');
  });

  it('D4 pods and cannons carry their signature parts', () => {
    const nodesOf = (path: string) =>
      new Set((loadGltf(path).nodes ?? []).map((n) => n.name));
    const expectNode = (path: string, node: string) =>
      expect(nodesOf(path).has(node), `${path} missing ${node}`).toBe(true);
    expectNode('models/ew-pod.gltf', 'array_panel_r');
    expectNode('models/ew-pod.gltf', 'radome_face');
    expectNode('models/recon-pod.gltf', 'window_strip_r');
    expectNode('models/recon-pod.gltf', 'dorsal_dome');
    expectNode('models/drop-tank.gltf', 'filler_cap');
    expectNode('models/datalink-pod.gltf', 'radome_hump');
    for (const entry of REALISTIC_MODELS.filter((e) => e.kind === 'pod')) {
      expect(nodesOf(entry.path).has('pylon_anchor'), entry.id).toBe(true);
    }
    // Barrel count in the model matches the cannon catalog.
    for (const entry of REALISTIC_MODELS.filter((e) => e.kind === 'cannon')) {
      const names = [...nodesOf(entry.path)];
      const barrels = names.filter((n) => /^barrel_\d+$/.test(n ?? '')).length;
      expect(barrels, entry.id).toBe(CANNON_CATALOG[entry.id].barrels);
      expect(names).toContain('receiver');
      expect(names).toContain('muzzle_anchor');
      expect(names).toContain('muzzle_brake_0');
    }
    expectNode('models/cannon-brontide-97.gltf', 'ammo_drum');
    expectNode('models/cannon-brontide-97.gltf', 'support_ring_0');
    expectNode('models/cannon-helios-keep-37.gltf', 'cross_brace');
    expectNode('models/cannon-crotalus-21.gltf', 'ammo_box');
    expectNode('models/cannon-crotalus-21.gltf', 'barrel_shroud');
  });

  it('carried stores wrap procedural models in realistic placeholders', () => {
    const missile = buildCarriedStoreModel('emberfall09', '#ffc56b');
    expect(missile.userData.realisticModelId).toBe('emberfall09');
    expect(missile.children.length).toBeGreaterThan(0);
    const pod = buildCarriedStoreModel('ew-pod', '#ffc56b');
    expect(pod.userData.realisticModelId).toBe('ew-pod');
    expect(pod.children.length).toBeGreaterThan(0);
  });

  it('launched-missile LOD hysteresis and exhaust anchor offset', () => {
    expect(missileLodRealistic(MISSILE_LOD_NEAR_M - 1, false)).toBe(true);
    expect(missileLodRealistic(MISSILE_LOD_FAR_M + 1, true)).toBe(false);
    const mid = (MISSILE_LOD_NEAR_M + MISSILE_LOD_FAR_M) / 2;
    expect(missileLodRealistic(mid, true)).toBe(true);
    expect(missileLodRealistic(mid, false)).toBe(false);
    expect(exhaustAnchorZ(4)).toBeCloseTo(-2.15);
  });
});
