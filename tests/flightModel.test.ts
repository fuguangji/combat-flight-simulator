import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  FIRST_PERSON_CANOPY_OPACITY, RealisticFlightModel, animNodeRotations,
  calibrateNozzles, firstPersonCanopyOpacity, lodForDistance,
  storeStationPosition,
} from '../src/models/flightModel';

function procedural(): THREE.Group {
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(8, 1.6, 7), new THREE.MeshStandardMaterial());
  group.add(mesh);
  return group;
}

/** Fake glTF template: body-frame group with the anim_* hinge nodes. */
function template(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'realistic-test';
  const fuselage = new THREE.Mesh(new THREE.BoxGeometry(8.8, 1.8, 7.4), new THREE.MeshStandardMaterial());
  fuselage.name = 'fuselage';
  root.add(fuselage);
  for (const name of [
    'anim_canopy', 'anim_gear_nose', 'anim_gear_main_l', 'anim_gear_main_r',
    'anim_aileron_l', 'anim_aileron_r', 'anim_stab_l', 'anim_stab_r',
    'anim_rudder_l', 'anim_rudder_r', 'seat_base', 'instrument_panel',
  ]) {
    const node = name === 'anim_canopy'
      ? new THREE.Mesh(new THREE.BoxGeometry(2, 0.6, 0.8), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.52 }))
      : new THREE.Object3D();
    node.name = name;
    root.add(node);
  }
  return root;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('anim node rotation mapping (D3)', () => {
  it('gear down is neutral, retracted swings back/up', () => {
    expect(animNodeRotations({ gear: 1 }).anim_gear_nose.x).toBe(0);
    expect(animNodeRotations({ gear: 0 }).anim_gear_main_l.x).toBeLessThan(-1.4);
    expect(animNodeRotations({ gear: 0.5 }).anim_gear_main_r.x).toBeCloseTo(-0.725);
  });

  it('canopy opens upward, controls deflect differentially', () => {
    const r = animNodeRotations({ canopy: 1, roll: 1, pitch: 1, yaw: -1 });
    expect(r.anim_canopy.x).toBeGreaterThan(0.6);
    expect(r.anim_aileron_l.x).toBeGreaterThan(0);
    expect(r.anim_aileron_r.x).toBeLessThan(0);
    expect(r.anim_stab_l.x).toBe(r.anim_stab_r.x);
    expect(r.anim_rudder_l.y).toBeLessThan(0);
  });

  it('sweep tips go backward, fold tips go up, inputs clamped (D7 signs)', () => {
    // glTF local X right / Y up / Z backward: right tip +X, left tip -X.
    // Sweep=1 -> tips +Z needs sweep_r.y<0, sweep_l.y>0; fold=1 -> tips
    // +Y needs fold_r.z>0, fold_l.z<0.
    const r = animNodeRotations({ sweep: 2, fold: 1, pitch: 1 });
    expect(r.anim_wing_sweep_r.y).toBeCloseTo(-0.65);
    expect(r.anim_wing_sweep_l.y).toBeCloseTo(0.65);
    expect(r.anim_wing_fold_r.z).toBeGreaterThan(1.8);
    expect(r.anim_wing_fold_l.z).toBeLessThan(-1.8);
    expect(r.anim_nozzle_l.x).toBeGreaterThan(0);
    expect(animNodeRotations({ pitch: Number.NaN }).anim_stab_l.x).toBe(0);
  });
});

describe('LOD hysteresis (D3)', () => {
  it('switches far to procedural and back near, without flicker band', () => {
    expect(lodForDistance(500, 'procedural')).toBe('realistic');
    expect(lodForDistance(1200, 'realistic')).toBe('realistic');
    expect(lodForDistance(1200, 'procedural')).toBe('procedural');
    expect(lodForDistance(2000, 'realistic')).toBe('procedural');
    expect(lodForDistance(Number.NaN, 'realistic')).toBe('realistic');
  });
});

describe('station / nozzle calibration (D3)', () => {
  const bounds = { min: [-4.4, -0.9, -3.7], max: [4.4, 0.9, 3.7] };

  it('wing stations are symmetric, under the wing, inside the span', () => {
    const left = storeStationPosition(bounds, 'wing', 0, 4);
    const right = storeStationPosition(bounds, 'wing', 1, 4);
    expect(left[2]).toBeCloseTo(-right[2]);
    expect(left[1]).toBeLessThan(bounds.min[1]);
    expect(Math.abs(left[2])).toBeLessThan(3.7);
    const outer = storeStationPosition(bounds, 'wing', 2, 4);
    expect(Math.abs(outer[2])).toBeGreaterThan(Math.abs(left[2]));
  });

  it('pod stations sit on the belly centreline area', () => {
    const pod = storeStationPosition(bounds, 'pod', 0, 1);
    expect(pod[1]).toBeLessThan(bounds.min[1] - 0.1);
    expect(Math.abs(pod[2])).toBeLessThan(1.2);
  });

  it('nozzles map affinely between procedural and realistic bounds', () => {
    const mapped = calibrateNozzles(
      [[-3.17, -0.02, -0.48], [-3.17, -0.02, 0.48]],
      { min: [-3.5, -0.8, -3.2], max: [3.5, 0.8, 3.2] },
      bounds,
    );
    expect(mapped[0][0]).toBeLessThan(-3.9); // glued near the glTF tail
    expect(mapped[0][2]).toBeCloseTo(-mapped[1][2]);
    expect(Math.abs(mapped[0][1])).toBeLessThan(0.1);
    // Degenerate bounds keep the original point.
    expect(calibrateNozzles([[1, 2, 3]], { min: [0, 0, 0], max: [0, 0, 0] }, bounds)[0])
      .toEqual([1, 2, 3]);
  });
});

describe('RealisticFlightModel swap (D3)', () => {
  it('shows procedural immediately, swaps to glTF, drives anim nodes', async () => {
    const proc = procedural();
    const onSwap = vi.fn();
    const model = new RealisticFlightModel('crotalus-21', proc, {
      loadTemplate: async () => template(),
      onSwap,
    });
    expect(model.loaded).toBe(false);
    expect(proc.visible).toBe(true);
    await flush();
    expect(model.loaded).toBe(true);
    expect(proc.visible).toBe(false); // near LOD: realistic showing
    expect(onSwap).toHaveBeenCalledOnce();
    const bounds = onSwap.mock.calls[0][0] as THREE.Box3;
    expect(bounds.max.x - bounds.min.x).toBeCloseTo(8.8, 1);

    model.setControls({ gear: 0, canopy: 1, roll: 1 });
    for (let i = 0; i < 30; i++) model.update(1 / 30);
    const gear = model.root.getObjectByName('anim_gear_nose')!;
    const canopy = model.root.getObjectByName('anim_canopy')!;
    expect(gear.rotation.x).toBeLessThan(-1.4);
    expect(canopy.rotation.x).toBeGreaterThan(0.55);
    model.dispose();
  });

  it('far LOD falls back to procedural and returns near', async () => {
    const proc = procedural();
    const model = new RealisticFlightModel('umbra-35', proc, {
      loadTemplate: async () => template(),
    });
    await flush();
    model.setDistance(3000);
    expect(model.currentLod).toBe('procedural');
    expect(proc.visible).toBe(true);
    model.setDistance(1200); // hysteresis band: stays procedural
    expect(model.currentLod).toBe('procedural');
    model.setDistance(400);
    expect(model.currentLod).toBe('realistic');
    expect(proc.visible).toBe(false);
    model.dispose();
  });

  it('load failure keeps the procedural model (never blank)', async () => {
    const proc = procedural();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const model = new RealisticFlightModel('aquila-22', proc, {
      loadTemplate: async () => { throw new Error('404'); },
    });
    await flush();
    expect(model.loaded).toBe(false);
    expect(model.loadError).toContain('404');
    expect(proc.visible).toBe(true);
    expect(model.currentLod).toBe('procedural');
    warn.mockRestore();
    model.dispose();
  });

  it('shared clone: same geometry buffers, flagged shared, dispose-safe', async () => {
    const shared = template();
    const a = new RealisticFlightModel('vespa-18', procedural(), { loadTemplate: async () => shared });
    const b = new RealisticFlightModel('vespa-18', procedural(), { loadTemplate: async () => shared });
    await flush();
    const meshA = a.root.getObjectByName('fuselage') as THREE.Mesh;
    const meshB = b.root.getObjectByName('fuselage') as THREE.Mesh;
    expect(meshA.geometry).toBe(meshB.geometry); // one upload for the type
    expect(meshA.userData.shared).toBe(true);
    const disposeSpy = vi.spyOn(meshA.geometry, 'dispose');
    a.dispose();
    expect(disposeSpy).not.toHaveBeenCalled(); // template buffers survive
    b.dispose();
  });

  it('player hideInterior hides seat/panel and unblocks canopy glass', async () => {
    const model = new RealisticFlightModel('pelagia-9', procedural(), {
      loadTemplate: async () => template(),
      hideInterior: true,
    });
    await flush();
    expect(model.root.getObjectByName('seat_base')!.visible).toBe(false);
    expect(model.root.getObjectByName('instrument_panel')!.visible).toBe(false);
    const canopy = model.root.getObjectByName('anim_canopy') as THREE.Mesh;
    const material = canopy.material as THREE.MeshStandardMaterial;
    expect(material.depthWrite).toBe(false);
    // The bubble projects over the panel/MFDs from the eye point; the
    // authored 0.52 alpha (doubled by DoubleSide) buried the centre
    // instruments, so first-person keeps one faint FrontSide layer.
    expect(material.opacity).toBeLessThanOrEqual(FIRST_PERSON_CANOPY_OPACITY);
    expect(material.opacity).toBeLessThan(0.1);
    expect(material.side).toBe(THREE.FrontSide);
    model.dispose();
  });

  it('stats report the showing model mesh/triangle counts', async () => {
    const model = new RealisticFlightModel('foehn-4', procedural(), {
      loadTemplate: async () => template(),
    });
    expect(model.stats().meshes).toBe(1); // procedural box
    await flush();
    const stats = model.stats();
    expect(stats.meshes).toBeGreaterThanOrEqual(2);
    expect(stats.triangles).toBeGreaterThan(12);
    model.dispose();
  });
});

describe('first-person canopy opacity cap', () => {
  it('caps the authored 0.52 glTF alpha to a faint single layer', () => {
    expect(firstPersonCanopyOpacity(0.52)).toBe(FIRST_PERSON_CANOPY_OPACITY);
    expect(FIRST_PERSON_CANOPY_OPACITY).toBeLessThan(0.1);
    expect(firstPersonCanopyOpacity(0.03)).toBe(0.03); // already faint: keep
    expect(firstPersonCanopyOpacity(1)).toBe(FIRST_PERSON_CANOPY_OPACITY);
    expect(firstPersonCanopyOpacity(Number.NaN)).toBe(FIRST_PERSON_CANOPY_OPACITY);
  });

  it('external/AI view (no hideInterior) keeps the authored tint untouched', async () => {
    const model = new RealisticFlightModel('aquila-22', procedural(), {
      loadTemplate: async () => template(),
    });
    await flush();
    const canopy = model.root.getObjectByName('anim_canopy') as THREE.Mesh;
    const material = canopy.material as THREE.MeshStandardMaterial;
    expect(material.opacity).toBe(0.52);
    model.dispose();
  });
});
