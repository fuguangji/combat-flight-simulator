import * as THREE from 'three';
import type { AircraftDefinition } from './registry';
import { buildWeaponModel } from '../encyclopedia/weaponModels';

export type LoadoutMount = 'wing' | 'pod';

/**
 * Cosmetic-only loadout renderer for the hangar preview.
 * Socket coordinates are generated from the fictional display model bounds, not real aircraft stations.
 */
export function applyLoadoutPreview(
  aircraftRoot: THREE.Group,
  definition: AircraftDefinition,
  equipment: { id: string; color: string },
  mount: LoadoutMount,
  requestedCount: number,
): number {
  const previous = aircraftRoot.getObjectByName('fictional-loadout-preview');
  if (previous) {
    previous.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
        else mesh.material.dispose();
      }
    });
    aircraftRoot.remove(previous);
  }

  const rule = definition.loadout[mount];
  if (!rule.enabled) return 0;
  const count = Math.max(0, Math.min(rule.slotLimit, Math.floor(requestedCount)));
  if (count === 0) return 0;

  const bounds = new THREE.Box3().setFromObject(aircraftRoot);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const span = Math.max(size.z, 1);
  const group = new THREE.Group();
  group.name = 'fictional-loadout-preview';

  for (let i = 0; i < count; i++) {
    const model = buildWeaponModel(equipment.id, equipment.color);
    model.name = 'fictional-equipment-display';
    model.scale.setScalar(Math.max(0.055, Math.min(0.2, span * 0.018)));
    if (mount === 'wing') {
      const side = i % 2 === 0 ? -1 : 1;
      const rank = Math.floor(i / 2);
      model.position.set(
        center.x + (rank - Math.max(0, Math.ceil(count / 2) - 1) / 2) * size.x * 0.11,
        bounds.min.y - size.y * 0.025,
        center.z + side * span * (0.34 + rank * 0.045),
      );
    } else {
      const side = i % 2 === 0 ? -1 : 1;
      const rank = Math.floor(i / 2);
      model.position.set(
        center.x - size.x * 0.12 - rank * size.x * 0.12,
        bounds.min.y - size.y * 0.12,
        center.z + side * span * 0.12,
      );
    }
    group.add(model);
  }
  aircraftRoot.add(group);
  return count;
}

/** Game-only, dimensionless modifiers; deliberately not fed into the WASM flight equations. */
export function getArcadeLoadoutPenalty(definition: AircraftDefinition, count: number): { acceleration: number; handling: number } {
  const cfg = definition.loadout.gameplay;
  const scale = Math.max(0, Math.min(count, 20));
  return {
    acceleration: Math.min(cfg.maxPenalty, scale * cfg.accelerationPenaltyPerUnit),
    handling: Math.min(cfg.maxPenalty, scale * cfg.handlingPenaltyPerUnit),
  };
}
