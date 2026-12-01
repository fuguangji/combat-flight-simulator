import { describe, expect, it } from 'vitest';
import { buildWeaponVisualConfig, WEAPON_MODEL_IDS } from '../src/encyclopedia/weaponModels';
import { createModularAircraft } from '../src/aircraft/builder/modularAircraft';

describe('shared missile appearance library', () => {
  it('exposes editable visual geometry for every encyclopedia model', () => {
    expect(WEAPON_MODEL_IDS).toHaveLength(10);
    for (const id of WEAPON_MODEL_IDS) {
      const config = buildWeaponVisualConfig(id, '#8fd8ff', id);
      expect(config.version).toBe(2);
      expect(config.parts.length).toBeGreaterThan(0);
      expect(config.parts.every((part) => part.shape === 'mesh')).toBe(true);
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
