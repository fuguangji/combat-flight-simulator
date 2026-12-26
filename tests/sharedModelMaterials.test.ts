import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  cloneSharedMaterials, disposeModelResources, hasSharedResources,
} from '../src/models/realisticModel';
import { instantiate, KitBuilder } from '../src/encyclopedia/modelKit';

/**
 * Regression (health check): the encyclopedia detail viewer only checked
 * `model.userData.shared` on the ROOT. A realistic placeholder root is not
 * flagged shared — its procedural kit child is — so the wireframe toggle
 * mutated kit-shared materials (polluting other entries and flight stores)
 * and disposeModel disposed the kit geometry/materials.
 */
describe('shared kit materials under a placeholder root', () => {
  const buildPlaceholder = (): {
    placeholder: THREE.Group;
    kitMaterial: THREE.MeshStandardMaterial;
    kitGeometry: THREE.BufferGeometry;
    ownedMaterial: THREE.MeshStandardMaterial;
    ownedGeometry: THREE.BufferGeometry;
  } => {
    const kit = new KitBuilder();
    const kitMaterial = new THREE.MeshStandardMaterial({ color: 0x8899aa });
    const kitGeometry = new THREE.BoxGeometry(1, 1, 1);
    kit.parts.push({ geo: kitGeometry, mat: kitMaterial });
    const procedural = instantiate(kit); // group flagged userData.shared
    const placeholder = new THREE.Group(); // root NOT flagged, like withRealisticModel
    placeholder.add(procedural);
    const ownedMaterial = new THREE.MeshStandardMaterial({ color: 0x112233 });
    const ownedGeometry = new THREE.SphereGeometry(0.5);
    placeholder.add(new THREE.Mesh(ownedGeometry, ownedMaterial));
    return { placeholder, kitMaterial, kitGeometry, ownedMaterial, ownedGeometry };
  };

  it('detects shared resources in a subtree, not just on the root', () => {
    const { placeholder } = buildPlaceholder();
    expect(placeholder.userData.shared).toBeUndefined();
    expect(hasSharedResources(placeholder)).toBe(true);
    expect(hasSharedResources(new THREE.Group())).toBe(false);
  });

  it('cloneSharedMaterials clones only shared-subtree materials, once', () => {
    const { placeholder, kitMaterial, ownedMaterial } = buildPlaceholder();
    const sink: THREE.Material[] = [];
    expect(cloneSharedMaterials(placeholder, sink)).toBe(1);
    expect(sink).toHaveLength(1);
    expect(sink[0]).not.toBe(kitMaterial);

    // The kit mesh now uses the clone; mutating it (wireframe) is safe.
    const kitMesh = placeholder.children[0].children[0] as THREE.Mesh;
    expect(kitMesh.material).toBe(sink[0]);
    (kitMesh.material as THREE.MeshStandardMaterial).wireframe = true;
    expect(kitMaterial.wireframe).toBe(false);

    // Owned (non-shared) materials are untouched, and a second call
    // (e.g. after an async realistic swap re-applies wireframe) is a no-op.
    const ownedMesh = placeholder.children[1] as THREE.Mesh;
    expect(ownedMesh.material).toBe(ownedMaterial);
    expect(cloneSharedMaterials(placeholder, sink)).toBe(0);
    expect(sink).toHaveLength(1);
  });

  it('disposeModelResources skips shared subtrees but disposes owned ones', () => {
    const { placeholder, kitMaterial, kitGeometry, ownedMaterial, ownedGeometry } =
      buildPlaceholder();
    const kitMatDispose = vi.spyOn(kitMaterial, 'dispose');
    const kitGeoDispose = vi.spyOn(kitGeometry, 'dispose');
    const ownedMatDispose = vi.spyOn(ownedMaterial, 'dispose');
    const ownedGeoDispose = vi.spyOn(ownedGeometry, 'dispose');
    disposeModelResources(placeholder);
    expect(kitMatDispose).not.toHaveBeenCalled();
    expect(kitGeoDispose).not.toHaveBeenCalled();
    expect(ownedMatDispose).toHaveBeenCalledTimes(1);
    expect(ownedGeoDispose).toHaveBeenCalledTimes(1);
  });
});
