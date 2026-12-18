import { describe, expect, it } from 'vitest';
import { buildWeaponModel, buildWeaponVisualConfig, parseSavedMissileVisualAsset, WEAPON_MODEL_IDS } from '../src/encyclopedia/weaponModels';
import stellarine17Appearance from '../src/encyclopedia/weapon-visuals/nova17.json';
import weaponCatalog from '../src/combat/weapons.json';
import { createModularAircraft } from '../src/aircraft/builder/modularAircraft';

describe('shared missile appearance library', () => {
  it('accepts the editor-exported missile visual envelope and rejects mismatched asset IDs', () => {
    const asset = {
      kind: 'missile-visual',
      version: 1,
      id: 'test-visual',
      visual: {
        version: 2,
        name: 'Test visual',
        components: [{ id: 'missile-root', name: '外觀主體' }],
        parts: [{ id: 'shell', componentId: 'missile-root', shape: 'box' }],
      },
    };
    expect(parseSavedMissileVisualAsset('test-visual', asset).parts).toHaveLength(1);
    expect(() => parseSavedMissileVisualAsset('stellarine17', asset)).toThrow(/ID/);
  });

  it('exposes editable visual geometry for every encyclopedia model', () => {
    expect(WEAPON_MODEL_IDS).toHaveLength(16);
    // Encyclopedia lists every catalog missile, in catalog order.
    expect([...WEAPON_MODEL_IDS]).toEqual(weaponCatalog.map(({ id }) => id));
    for (const id of WEAPON_MODEL_IDS) {
      const config = buildWeaponVisualConfig(id, '#8fd8ff', id);
      expect(config.version).toBe(id === 'stellarine17' ? 3 : 2);
      if (id === 'stellarine17') expect(config.exhaust?.nozzles).toEqual(stellarine17Appearance.exhaust.nozzles);
      expect(config.parts.length).toBeGreaterThan(0);
      expect(config.parts.every((part) => part.shape === 'mesh')).toBe(true);
      if (id === 'stellarine17') {
        expect(config.parts.some((part) => /exhaust-(flame|core|halo)/.test(part.name ?? ''))).toBe(false);
        expect(config.exhaust?.haloColor).toBe(stellarine17Appearance.exhaust.haloColor);
        expect(config.exhaust?.coreLengthRatio).toBe(stellarine17Appearance.exhaust.coreLengthRatio);
        expect(config.exhaust?.coreWidthRatio).toBe(stellarine17Appearance.exhaust.coreWidthRatio);
        expect(config.exhaust?.opacity).toBe(stellarine17Appearance.exhaust.opacity);
        expect(config.exhaust?.pulseRate).toBe(stellarine17Appearance.exhaust.pulse.rate);
        expect(config.exhaust?.pulseAmplitude).toBe(stellarine17Appearance.exhaust.pulse.amplitude);
      }
      const model = createModularAircraft(config);
      let meshCount = 0;
      model.traverse((object) => { if ((object as import('three').Mesh).isMesh) meshCount++; });
      expect(meshCount).toBe(config.parts.length);
      model.traverse((object) => {
        const mesh = object as import('three').Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
        else mesh.material.dispose();
      });
    }
  });
});

describe('Stellarine-17 integrated visual exhaust', () => {
  it('keeps the tail flame in the same appearance asset and model', () => {
    expect(stellarine17Appearance.visualOnly).toBe(true);
    expect(stellarine17Appearance.exhaust.enabled).toBe(true);
    const model = buildWeaponModel('stellarine17', '#ffc56b');
    const tags: string[] = [];
    model.traverse((object) => { if (object.userData.part) tags.push(String(object.userData.part)); });
    expect(tags).toContain('exhaust-flame');
    expect(tags).toContain('exhaust-core');
    expect(tags).toContain('exhaust-halo');
  });
});
