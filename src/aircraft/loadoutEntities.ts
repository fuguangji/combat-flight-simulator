import * as THREE from 'three';
import type { AircraftDefinition } from './registry';
import type { AircraftSnapshot } from '../physics/stateLayout';
import { buildWeaponModel } from '../encyclopedia/weaponModels';
import type { Vec3 } from '../core/math';

export type RuntimeMount = 'wing' | 'pod';
export type RuntimeEntityKind = 'fictional-store' | 'decorative-emitter';

export interface WorldEquipmentEntity {
  id: string;
  kind: RuntimeEntityKind;
  position: Vec3;
  radius: number;
}

/**
 * Real scene objects parented to the aircraft model, with independent world-space
 * query/collision proxies. All attachment positions are generic game-art sockets.
 * The emitter models are decorative and have no firing or damage behavior.
 */
export class AircraftEquipmentEntities {
  private readonly root = new THREE.Group();
  private readonly entries: Array<{ id: string; kind: RuntimeEntityKind; localPosition: THREE.Vector3; radius: number }> = [];

  constructor(private readonly aircraftRoot: THREE.Group) {
    this.root.name = 'runtime-aircraft-equipment-entities';
    aircraftRoot.add(this.root);
  }

  setLoadout(
    definition: AircraftDefinition,
    equipment: { id: string; color: string },
    mount: RuntimeMount,
    requestedCount: number,
  ): void {
    this.clear();
    // Exclude our own entity group while measuring the airframe.
    this.root.removeFromParent();
    this.aircraftRoot.updateMatrixWorld(true);
    const worldBounds = new THREE.Box3().setFromObject(this.aircraftRoot);
    const inverse = this.aircraftRoot.matrixWorld.clone().invert();
    const localBounds = new THREE.Box3();
    for (const x of [worldBounds.min.x, worldBounds.max.x]) {
      for (const y of [worldBounds.min.y, worldBounds.max.y]) {
        for (const z of [worldBounds.min.z, worldBounds.max.z]) {
          localBounds.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(inverse));
        }
      }
    }
    this.aircraftRoot.add(this.root);
    const size = localBounds.getSize(new THREE.Vector3());
    const center = localBounds.getCenter(new THREE.Vector3());
    const span = Math.max(size.z, 1);

    // Fixed, non-functional science-fiction emitter housings; no trigger or firing logic.
    const emitterLength = Math.max(0.18, size.x * 0.055);
    const emitterRadius = Math.max(0.035, span * 0.009);
    for (let side = -1; side <= 1; side += 2) {
      const emitter = this.buildDecorativeEmitter(emitterLength, emitterRadius);
      const position = new THREE.Vector3(
        localBounds.max.x - size.x * 0.23,
        center.y - size.y * 0.13,
        center.z + side * span * 0.025,
      );
      emitter.position.copy(position);
      this.root.add(emitter);
      this.entries.push({
        id: side < 0 ? 'decorative-emitter-left' : 'decorative-emitter-right',
        kind: 'decorative-emitter',
        localPosition: position.clone(),
        radius: Math.max(emitterLength * 0.65, emitterRadius * 2.5),
      });
    }

    const rule = definition.loadout[mount];
    if (!rule.enabled) return;
    const count = Math.max(0, Math.min(rule.slotLimit, rule.capacity, Math.floor(requestedCount)));
    const scale = Math.max(0.055, Math.min(0.2, span * 0.018));
    for (let i = 0; i < count; i++) {
      const model = buildWeaponModel(equipment.id, equipment.color);
      model.name = `runtime-fictional-store-${i + 1}`;
      model.scale.setScalar(scale);
      const side = i % 2 === 0 ? -1 : 1;
      const rank = Math.floor(i / 2);
      const position = mount === 'wing'
        ? new THREE.Vector3(
            center.x + (rank - Math.max(0, Math.ceil(count / 2) - 1) / 2) * size.x * 0.11,
            localBounds.min.y - size.y * 0.025,
            center.z + side * span * (0.34 + rank * 0.045),
          )
        : new THREE.Vector3(
            center.x - size.x * 0.12 - rank * size.x * 0.12,
            localBounds.min.y - size.y * 0.12,
            center.z + side * span * 0.12,
          );
      model.position.copy(position);
      this.root.add(model);
      this.entries.push({
        id: `fictional-store-${i + 1}`,
        kind: 'fictional-store',
        localPosition: position.clone(),
        radius: Math.max(0.12, 3.6 * scale),
      });
    }
  }

  /**
   * Per-station stores from the Phase B loadout selection: each entry is one
   * carried missile/pod. Internal-bay stores are not drawn (bay doors shut);
   * wing and pod stores get generic sockets along the span / belly.
   */
  setStores(
    definition: AircraftDefinition,
    stores: readonly { id: string; color: string; stationKind: string }[],
  ): void {
    const external = stores.filter((store) => store.stationKind !== 'internal');
    // Reuse the single-type path for bounds/emitters by seeding an empty
    // loadout, then add the actual store models into the same root.
    this.setLoadout(definition, { id: external[0]?.id ?? 'stellarine17', color: external[0]?.color ?? '#ffc56b' }, 'wing', 0);
    if (external.length === 0) return;
    this.root.removeFromParent();
    this.aircraftRoot.updateMatrixWorld(true);
    const worldBounds = new THREE.Box3().setFromObject(this.aircraftRoot);
    const inverse = this.aircraftRoot.matrixWorld.clone().invert();
    const localBounds = new THREE.Box3();
    for (const x of [worldBounds.min.x, worldBounds.max.x]) {
      for (const y of [worldBounds.min.y, worldBounds.max.y]) {
        for (const z of [worldBounds.min.z, worldBounds.max.z]) {
          localBounds.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(inverse));
        }
      }
    }
    this.aircraftRoot.add(this.root);
    const size = localBounds.getSize(new THREE.Vector3());
    const center = localBounds.getCenter(new THREE.Vector3());
    const span = Math.max(size.z, 1);
    const scale = Math.max(0.055, Math.min(0.2, span * 0.018));
    const wingStores = external.filter((store) => store.stationKind.startsWith('wing'));
    const podStores = external.filter((store) => store.stationKind === 'pod');
    const place = (store: { id: string; color: string }, position: THREE.Vector3, index: number): void => {
      const model = buildWeaponModel(store.id, store.color);
      model.name = `runtime-store-${store.id}-${index + 1}`;
      model.scale.setScalar(scale);
      model.position.copy(position);
      this.root.add(model);
      this.entries.push({
        id: `store-${store.id}-${index + 1}`,
        kind: 'fictional-store',
        localPosition: position.clone(),
        radius: Math.max(0.12, 3.6 * scale),
      });
    };
    wingStores.forEach((store, i) => {
      const side = i % 2 === 0 ? -1 : 1;
      const rank = Math.floor(i / 2);
      place(store, new THREE.Vector3(
        center.x + (rank - Math.max(0, Math.ceil(wingStores.length / 2) - 1) / 2) * size.x * 0.11,
        localBounds.min.y - size.y * 0.025,
        center.z + side * span * (0.34 + rank * 0.045),
      ), i);
    });
    podStores.forEach((store, i) => {
      const side = i % 2 === 0 ? -1 : 1;
      const rank = Math.floor(i / 2);
      place(store, new THREE.Vector3(
        center.x - size.x * 0.12 - rank * size.x * 0.12,
        localBounds.min.y - size.y * 0.12,
        center.z + side * span * 0.12,
      ), wingStores.length + i);
    });
  }

  /** Actual world coordinates derived from the live aircraft physics snapshot. */
  getWorldEntities(snapshot: AircraftSnapshot): WorldEquipmentEntity[] {
    const position = new THREE.Vector3(...snapshot.position);
    const orientation = new THREE.Quaternion(...snapshot.orientation).normalize();
    return this.entries.map((entry) => {
      const world = entry.localPosition.clone().applyQuaternion(orientation).add(position);
      return {
        id: entry.id,
        kind: entry.kind,
        position: [world.x, world.y, world.z],
        radius: entry.radius,
      };
    });
  }

  /** Generic sphere collision query in world coordinates (not weapon hit/damage logic). */
  intersectsWorldSphere(center: Vec3, radius: number, snapshot: AircraftSnapshot): WorldEquipmentEntity[] {
    const query = new THREE.Vector3(...center);
    return this.getWorldEntities(snapshot).filter((entity) =>
      query.distanceTo(new THREE.Vector3(...entity.position)) <= Math.max(0, radius) + entity.radius,
    );
  }

  /** Generic world-space ray query; returns the nearest equipment/emitter proxy hit. */
  raycastWorld(origin: Vec3, direction: Vec3, snapshot: AircraftSnapshot, maxDistance = Infinity): WorldEquipmentEntity | null {
    const ray = new THREE.Ray(new THREE.Vector3(...origin), new THREE.Vector3(...direction).normalize());
    let nearest: WorldEquipmentEntity | null = null;
    let nearestDistance = maxDistance;
    for (const entity of this.getWorldEntities(snapshot)) {
      const hit = ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(...entity.position), entity.radius), new THREE.Vector3());
      if (!hit) continue;
      const distance = ray.origin.distanceTo(hit);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = entity;
      }
    }
    return nearest;
  }

  dispose(): void {
    this.clear();
    this.root.removeFromParent();
  }

  private clear(): void {
    for (const child of [...this.root.children]) {
      child.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
        else mesh.material.dispose();
      });
    }
    this.root.clear();
    this.entries.length = 0;
  }

  private buildDecorativeEmitter(length: number, radius: number): THREE.Group {
    const group = new THREE.Group();
    group.name = 'non-functional-decorative-emitter';
    const housing = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 1.35, radius * 1.6, length, 10),
      new THREE.MeshStandardMaterial({ color: 0x34464b, metalness: 0.72, roughness: 0.34 }),
    );
    housing.rotation.z = Math.PI / 2;
    group.add(housing);
    const tip = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 0.7, radius * 0.9, Math.max(0.06, length * 0.18), 10),
      new THREE.MeshStandardMaterial({ color: 0x7de7d2, emissive: 0x1b796d, emissiveIntensity: 0.65, metalness: 0.3, roughness: 0.25 }),
    );
    tip.rotation.z = Math.PI / 2;
    tip.position.x = length * 0.52;
    group.add(tip);
    return group;
  }
}
