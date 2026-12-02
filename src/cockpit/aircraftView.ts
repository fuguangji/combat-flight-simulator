import * as THREE from 'three';
import { aircraftRegistry, type AircraftDefinition } from '../aircraft/registry';
import type { AircraftSnapshot } from '../physics/stateLayout';
import { loadAircraftVisual } from '../aircraft/builder/visualRepository';
import { AircraftModelController } from '../aircraft/builder/aircraftAnimation';
import { CockpitMfd } from './mfd';
import { AircraftExhaustEffect } from '../rendering/aircraftExhaust';
import { AircraftCrashEffect } from '../rendering/aircraftCrash';
import { AircraftEquipmentEntities, type RuntimeMount, type WorldEquipmentEntity } from '../aircraft/loadoutEntities';
import type { Vec3 } from '../core/math';
import type { Renderer } from '../rendering/Renderer';

/**
 * Renders the editor-authored aircraft hierarchy around the pilot's actual eye point.
 * The game world remains on the primary renderer; this transparent Three.js pass draws
 * the nearby airframe/cockpit geometry in the same body coordinate system.
 *
 * Body axes: +X forward, +Y up, +Z right.
 * Three.js camera axes: -Z forward, +Y up, +X right.
 */
export class AircraftView {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(60, 1, 0.01, 250_000);
  private readonly trafficRoot = new THREE.Group();
  private readonly trafficModels = new Map<string, { root: THREE.Group; controller: AircraftModelController; exhaust: AircraftExhaustEffect | null; crash: AircraftCrashEffect; crashAge: number | null }>();
  private trafficSnapshots: Array<{ id: string; aircraftKey: string; snapshot: AircraftSnapshot; visualControls?: { gear?: number; flaps?: number } }> = [];
  private readonly retiredTrafficIds = new Set<string>();
  private playerSnapshot: AircraftSnapshot | null = null;
  private model: THREE.Group | null = null;
  private controller: AircraftModelController | null = null;
  private playerExhaust: AircraftExhaustEffect | null = null;
  private crashEffect: AircraftCrashEffect | null = null;
  private crashActive = false;
  private equipmentEntities: AircraftEquipmentEntities | null = null;
  private cockpitControlGroups: THREE.Group[] = [];
  private readonly mfd = new CockpitMfd();
  private readonly cockpitRaycaster = new THREE.Raycaster();
  private readonly cockpitPointer = new THREE.Vector2();
  private disposed = false;

  constructor(private readonly host: HTMLElement, worldRenderer?: Renderer) {
    if (worldRenderer) this.mfd.setWorldRenderer(worldRenderer);
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'aircraft-view-canvas';
    Object.assign(this.canvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      zIndex: '1',
      pointerEvents: 'none',
    });
    host.append(this.canvas);
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: false,
      depth: true,
      powerPreference: 'low-power',
      premultipliedAlpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.scene.add(new THREE.HemisphereLight(0xdcefe5, 0x18201d, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(5, 8, 6);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x8bcdb2, 0.75);
    fill.position.set(-5, 2, -6);
    this.scene.add(fill);
    this.scene.add(this.trafficRoot);
    this.camera.position.set(0, 0, 0);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(host);
    window.addEventListener('cfs:touch-mode', this.syncMfdVisibility);
    window.addEventListener('cfs:flight-snapshot', this.onFlightSnapshot as EventListener);
    window.addEventListener('cfs:aircraft-traffic-visuals', this.onTrafficVisuals as EventListener);
  }

  setAircraft(definition: AircraftDefinition): void {
    this.disposeModel();
    this.mfd.setAircraft(definition);
    const loaded = loadAircraftVisual(definition.key, definition.id);
    this.model = loaded.model;
    this.playerExhaust = loaded.config.version === 3 && loaded.config.exhaust
      ? new AircraftExhaustEffect(this.model, loaded.config.exhaust)
      : null;
    this.model.name = `${definition.key}:runtime-airframe`;
    // Convert body-frame (forward, up, right) into Three.js (right, up, backward).
    this.model.scale.setScalar(1); // eyeOffset and geometry now share the exact aircraft metre scale.
    this.model.rotation.set(0, Math.PI / 2, 0);
    this.model.position.set(-definition.eyeOffset[2], -definition.eyeOffset[1], definition.eyeOffset[0]);
    this.model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (mesh.name.toLowerCase().includes('canopy') || mesh.geometry.type === 'ExtrudeGeometry') {
          material.side = THREE.DoubleSide;
          material.needsUpdate = true;
        }
      }
    });
    this.scene.add(this.model);
    this.crashEffect = new AircraftCrashEffect(this.scene, this.model);
    this.crashActive = false;
    this.attachCockpitControls();
    this.attachMfd();
    this.controller = new AircraftModelController(this.model, loaded.config.components);
    this.equipmentEntities = new AircraftEquipmentEntities(this.model);
    this.camera.fov = definition.fovY * 180 / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  /** Configure real scene entities attached to the selected aircraft model. */
  setLoadout(definition: AircraftDefinition, equipment: { id: string; color: string }, mount: RuntimeMount, count: number): void {
    if (!this.model || !this.equipmentEntities) return;
    this.equipmentEntities.setLoadout(definition, equipment, mount, count);
  }

  /** Equipment positions in the simulation's world coordinate system. */
  getWorldEquipmentEntities(): WorldEquipmentEntity[] {
    return this.playerSnapshot && this.equipmentEntities
      ? this.equipmentEntities.getWorldEntities(this.playerSnapshot)
      : [];
  }

  /** Generic collision query against equipment proxy spheres in world coordinates. */
  intersectsEquipmentWorldSphere(center: Vec3, radius: number): WorldEquipmentEntity[] {
    return this.playerSnapshot && this.equipmentEntities
      ? this.equipmentEntities.intersectsWorldSphere(center, radius, this.playerSnapshot)
      : [];
  }

  /** Generic ray query against equipment proxy spheres in world coordinates. */
  raycastEquipmentWorld(origin: Vec3, direction: Vec3, maxDistance = Infinity): WorldEquipmentEntity | null {
    return this.playerSnapshot && this.equipmentEntities
      ? this.equipmentEntities.raycastWorld(origin, direction, this.playerSnapshot, maxDistance)
      : null;
  }

  /** Attach interactive control meshes to aircraft-specific cockpit components. */
  setCockpitControls(groups: THREE.Group[]): void {
    this.cockpitControlGroups = groups;
    this.attachCockpitControls();
  }

  isPodScreenAt(clientX: number, clientY: number): boolean {
    if (!this.model) return false;
    const rect = this.host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    this.cockpitPointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.camera.updateMatrixWorld(true);
    this.cockpitRaycaster.setFromCamera(this.cockpitPointer, this.camera);
    return this.mfd.isPodScreen(this.cockpitRaycaster);
  }

  adjustPodZoom(scale: number): void { this.mfd.adjustPodZoom(scale); }

  /** Handle taps on the left/right MFD glass and their integrated soft keys. */
  handleMfdPointer(clientX: number, clientY: number): boolean {
    if (!this.model) return false;
    const rect = this.host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    this.cockpitPointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.camera.updateMatrixWorld(true);
    this.cockpitRaycaster.setFromCamera(this.cockpitPointer, this.camera);
    return this.mfd.handlePointer(this.cockpitRaycaster);
  }

  /** Return the control attached to the cockpit mesh under a screen pointer. */
  pickCockpitControl(clientX: number, clientY: number): unknown | null {
    if (!this.model || !this.cockpitControlGroups.length) return null;
    const rect = this.host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.cockpitPointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.camera.updateMatrixWorld(true);
    this.cockpitRaycaster.setFromCamera(this.cockpitPointer, this.camera);
    const targets = this.cockpitControlGroups.flatMap((group) => group.children);
    const hit = this.cockpitRaycaster.intersectObjects(targets, true)[0];
    return hit?.object.userData.control ?? null;
  }

  private onFlightSnapshot = (event: CustomEvent<{ snapshot?: AircraftSnapshot }>): void => {
    if (event.detail?.snapshot) this.playerSnapshot = event.detail.snapshot;
  };

  private onTrafficVisuals = (event: CustomEvent<{ traffic?: Array<{ id: string; aircraftKey: string; snapshot: AircraftSnapshot; visualControls?: { gear?: number; flaps?: number } }> }>): void => {
    this.trafficSnapshots = event.detail?.traffic ?? [];
  };

  private updateTrafficModels(deltaSeconds: number): void {
    const player = this.playerSnapshot;
    if (!player) return;
    const present = new Set<string>();
    const liveIds = new Set(this.trafficSnapshots.map((traffic) => traffic.id));
    for (const id of this.retiredTrafficIds) if (!liveIds.has(id)) this.retiredTrafficIds.delete(id);
    const playerRotation = new THREE.Quaternion(...player.orientation).normalize();
    const worldToBody = playerRotation.clone().invert();
    const bodyToThree = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const playerPosition = new THREE.Vector3(...player.position);

    for (const traffic of this.trafficSnapshots) {
      if (this.retiredTrafficIds.has(traffic.id)) continue;
      const definition = aircraftRegistry.find(traffic.aircraftKey);
      if (!definition) continue;
      present.add(traffic.id);
      let visual = this.trafficModels.get(traffic.id);
      if (!visual || visual.root.userData.aircraftKey !== traffic.aircraftKey) {
        if (visual) this.disposeTrafficModel(traffic.id, visual);
        const loaded = loadAircraftVisual(definition.key, definition.id);
        const root = new THREE.Group();
        root.name = `traffic-aircraft:${traffic.id}`;
        root.userData.aircraftKey = definition.key;
        root.add(loaded.model);
        this.trafficRoot.add(root);
        visual = {
          root,
          controller: new AircraftModelController(loaded.model, loaded.config.components),
          // AircraftDefinition always carries the validated legacy exhaust fallback,
          // so every AI airframe gets an engine plume even without a V3 visual file.
          exhaust: new AircraftExhaustEffect(
            loaded.model,
            loaded.config.version === 3 && loaded.config.exhaust ? loaded.config.exhaust : definition.exhaust,
            // AI fighters idle at partial throttle; keep the plume clearly visible without extra scene lights.
            { minPower: 0.62, pointLight: false },
          ),
          crash: new AircraftCrashEffect(this.trafficRoot, root),
          crashAge: null,
        };
        this.trafficModels.set(traffic.id, visual);
      }

      const state = traffic.snapshot;
      const relativePosition = new THREE.Vector3(...state.position)
        .sub(playerPosition)
        .applyQuaternion(worldToBody)
        .applyQuaternion(bodyToThree);
      const relativeRotation = worldToBody.clone().multiply(new THREE.Quaternion(...state.orientation).normalize());
      visual.root.position.copy(relativePosition);
      visual.root.quaternion.copy(bodyToThree).multiply(relativeRotation);
      // Keep every live AI airframe in the world; camera frustum clipping handles visibility.
      // Do not despawn or hide aircraft merely because they are beyond the radar's range.
      if (state.crashed) {
        if (visual.crashAge === null) {
          visual.crashAge = 0;
          visual.crash.trigger();
        } else {
          visual.crashAge += deltaSeconds;
        }
        visual.exhaust?.update(state, deltaSeconds);
        visual.crash.update(deltaSeconds);
        if (visual.crashAge > 5.1) {
          this.disposeTrafficModel(traffic.id, visual);
          this.retiredTrafficIds.add(traffic.id);
          present.delete(traffic.id);
        }
      } else {
        if (visual.crashAge !== null) {
          visual.crash.reset();
          visual.crashAge = null;
        }
        visual.controller.setControls({
          pitch: state.elevator,
          gear: traffic.visualControls?.gear ?? 0,
          flaps: traffic.visualControls?.flaps ?? 0,
        });
        visual.controller.update(deltaSeconds);
        visual.exhaust?.update(state, deltaSeconds);
      }
    }

    for (const [id, visual] of this.trafficModels) {
      if (!present.has(id)) this.disposeTrafficModel(id, visual);
    }
  }

  private disposeTrafficModel(id: string, visual: { root: THREE.Group; controller: AircraftModelController; exhaust: AircraftExhaustEffect | null; crash: AircraftCrashEffect; crashAge: number | null }): void {
    visual.exhaust?.dispose();
    visual.crash.dispose();
    this.trafficRoot.remove(visual.root);
    visual.root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
      else mesh.material.dispose();
    });
    this.trafficModels.delete(id);
  }

  private syncMfdVisibility = (): void => {
    // MFDs are physical cockpit screens on desktop and mobile alike.
    this.mfd.group.visible = true;
  };

  private attachMfd(): void {
    if (!this.model) return;
    // MFD planes are positioned in the shared aircraft body frame over the existing display housings.
    this.model.add(this.mfd.group);
    this.syncMfdVisibility();
    this.model.updateMatrixWorld(true);
  }

  private attachCockpitControls(): void {
    if (!this.model) return;
    const components = new Map<string, THREE.Object3D>();
    this.model.traverse((object) => {
      const id = object.userData.componentId;
      if (typeof id === 'string') components.set(id, object);
    });
    const findAnchor = (preferred: string[]): THREE.Object3D => {
      for (const id of preferred) {
        const exact = components.get(id);
        if (exact) return exact;
      }
      const entries = [...components.entries()];
      const fuzzy = entries.find(([id]) => preferred.some((candidate) => id.toLowerCase().includes(candidate.toLowerCase())));
      if (fuzzy) return fuzzy[1];
      const interior = components.get('cockpit-interior') ?? components.get('component-cockpit-interior');
      return interior ?? this.model!;
    };

    const anchors: Record<string, { ids: string[]; position: [number, number, number] }> = {
      dashboard: { ids: ['instrument-panel', 'component-cockpit-panel-body', 'component-instrument-panel'], position: [-0.115, -0.15, 0] },
      left: { ids: ['left-console', 'component-cockpit-console-left', 'cockpit-console-left'], position: [0, 0.08, 0] },
      right: { ids: ['right-console', 'component-cockpit-console-right', 'cockpit-console-right'], position: [0, 0.08, 0] },
    };
    for (const group of this.cockpitControlGroups) {
      const key = String(group.userData.cockpitAnchor ?? 'dashboard');
      const anchor = anchors[key] ?? anchors.dashboard;
      group.removeFromParent();
      group.position.set(...anchor.position);
      findAnchor(anchor.ids).add(group);
    }
    this.model.updateMatrixWorld(true);
  }

  setControls(input: { pitch?: number; roll?: number; yaw?: number; gear?: number; flaps?: number; canopy?: number }): void {
    this.controller?.setControls(input);
  }

  render(yaw: number, pitch: number, width: number, height: number, deltaSeconds: number, fovY?: number): void {
    if (this.disposed || !this.model) return;
    if (this.canvas.width !== Math.max(1, Math.floor(width * this.renderer.getPixelRatio())) ||
        this.canvas.height !== Math.max(1, Math.floor(height * this.renderer.getPixelRatio()))) this.resize();
    // Free-look is deliberately unbounded: 360°, 720°, and looking directly behind all work.
    this.camera.position.set(0, 0, 0);
    if (fovY && Number.isFinite(fovY) && fovY > 0.05 && fovY < Math.PI) {
      const nextFov = fovY * 180 / Math.PI;
      if (Math.abs(this.camera.fov - nextFov) > 1e-4) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    }
    this.camera.rotation.order = 'YXZ';
    this.camera.rotation.set(pitch, -yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld(true);
    this.controller?.update(deltaSeconds);
    if (this.playerSnapshot) {
      this.playerExhaust?.update(this.playerSnapshot, deltaSeconds);
      if (this.playerSnapshot.crashed && !this.crashActive) {
        this.crashEffect?.trigger();
        this.crashActive = true;
      } else if (!this.playerSnapshot.crashed && this.crashActive) {
        this.crashEffect?.reset();
        this.crashActive = false;
      }
    }
    this.crashEffect?.update(deltaSeconds);
    this.updateTrafficModels(deltaSeconds);
    this.renderer.render(this.scene, this.camera);
  }

  setVisible(visible: boolean): void {
    this.canvas.style.display = visible ? 'block' : 'none';
  }

  dispose(): void {
    this.disposed = true;
    this.disposeModel();
    this.renderer.dispose();
    this.mfd.dispose();
    window.removeEventListener('cfs:touch-mode', this.syncMfdVisibility);
    window.removeEventListener('cfs:flight-snapshot', this.onFlightSnapshot as EventListener);
    window.removeEventListener('cfs:aircraft-traffic-visuals', this.onTrafficVisuals as EventListener);
    for (const [id, visual] of [...this.trafficModels]) this.disposeTrafficModel(id, visual);
    this.canvas.remove();
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private disposeModel(): void {
    if (!this.model) return;
    this.scene.remove(this.model);
    this.playerExhaust?.dispose();
    this.equipmentEntities?.dispose();
    this.equipmentEntities = null;
    this.playerExhaust = null;
    this.model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.cockpitMfd) return;
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
      else mesh.material.dispose();
    });
    this.model = null;
    this.controller = null;
  }
}
