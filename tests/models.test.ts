import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REALISTIC_MODELS, REALISTIC_TOTAL_MAX_BYTES, realisticModelFor,
} from '../src/models/manifest';
import { aircraftRegistry } from '../src/aircraft/registry';
import { POD_CATALOG } from '../src/aircraft/pods';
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

describe('realistic model manifest (batch D1 + D2)', () => {
  it('covers all 16 aircraft plus the D1 stores, with unique ids', () => {
    const keys = REALISTIC_MODELS.map((e) => `${e.kind}:${e.id}`);
    expect(new Set(keys).size).toBe(keys.length);
    // D2: every registered airframe has a Blender model.
    const aircraftIds = REALISTIC_MODELS.filter((e) => e.kind === 'aircraft')
      .map((e) => e.id).sort();
    expect(aircraftIds).toEqual(aircraftRegistry.list().map((a) => a.key).sort());
    expect(REALISTIC_MODELS.filter((e) => e.kind === 'missile')).toHaveLength(2);
    expect(REALISTIC_MODELS.filter((e) => e.kind === 'pod')).toHaveLength(1);
    // Unlisted stores keep their procedural fallback until D4.
    expect(realisticModelFor('missile', 'emberfall09')).toBeUndefined();
    expect(realisticModelFor('pod', 'ew-pod')).toBeUndefined();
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
      expect(triangleCount(doc), entry.id).toBeGreaterThan(500);
      expect((doc.materials ?? []).length, entry.id).toBeGreaterThanOrEqual(4);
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

  it('stores have seeker/sensor detail parts', () => {
    const stellarine = new Set((loadGltf('models/stellarine17.gltf').nodes ?? []).map((n) => n.name));
    expect(stellarine.has('seeker_dome')).toBe(true);
    const pod = new Set((loadGltf('models/targeting-pod.gltf').nodes ?? []).map((n) => n.name));
    expect(pod.has('gimbal_ball')).toBe(true);
    expect(pod.has('sensor_lens')).toBe(true);
  });
});
