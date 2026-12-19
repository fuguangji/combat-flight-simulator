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
import { RealisticFlightModel, calibrateNozzles } from '../models/flightModel';
import { realisticModelFor } from '../models/manifest';
import { cloneRealisticShared, loadBodyTemplate } from '../models/realisticModel';
import { isProceduralCockpitMesh, stickRotation, throttleRotation } from './cockpitAsset';
import { WorldScene, type GroundSiteVisual } from '../world/worldScene';
import {
  EFFECTS_QUALITY_PRESETS, contrailParameters, loadEffectsQuality,
} from '../rendering/effectsModel';
import {
  DISPLAY_SETTINGS_EVENT, cockpitEmissiveChannel, cockpitLightRig, cockpitMaterialLiftApplies,
  displaySettingsFromEvent, liftCockpitChannel, loadDisplaySettings,
  type DisplaySettings,
} from './displaySettings';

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
  private readonly trafficModels = new Map<string, { root: THREE.Group; controller: AircraftModelController; flightModel: RealisticFlightModel; exhaust: AircraftExhaustEffect | null; crash: AircraftCrashEffect; crashAge: number | null }>();
  private trafficSnapshots: Array<{ id: string; aircraftKey: string; snapshot: AircraftSnapshot; visualControls?: { gear?: number; flaps?: number } }> = [];
  private groundSiteVisuals: GroundSiteVisual[] = [];
  /** D5 set pieces + terrain patch in the same overlay scene. */
  private readonly worldScene: WorldScene;
  private readonly retiredTrafficIds = new Set<string>();
  private playerSnapshot: AircraftSnapshot | null = null;
  private model: THREE.Group | null = null;
  private flightModel: RealisticFlightModel | null = null;
  private playerDefinition: AircraftDefinition | null = null;
  private lastStores: readonly { id: string; color: string; stationKind: string }[] | null = null;
  private lastLoadout: { equipment: { id: string; color: string }; mount: RuntimeMount; count: number } | null = null;
  private damageFraction = 1;
  private damageSmoke: THREE.Points | null = null;
  private damageFire: THREE.Points | null = null;
  private contrailPoints: THREE.Points | null = null;
  private contrailAge = 0;
  private controller: AircraftModelController | null = null;
  private playerExhaust: AircraftExhaustEffect | null = null;
  private crashEffect: AircraftCrashEffect | null = null;
  private crashActive = false;
  private equipmentEntities: AircraftEquipmentEntities | null = null;
  private cockpitControlGroups: THREE.Group[] = [];
  /** D7 Blender cockpit clone (shared buffers; never dispose geometry). */
  private cockpitAsset: THREE.Group | null = null;
  private cockpitStick: THREE.Object3D | null = null;
  private cockpitThrottle: THREE.Object3D | null = null;
  /** Bumped on every model swap so a late cockpit load cannot re-attach. */
  private cockpitLoadToken = 0;
  /** Latest stick input from setControls, for the cockpit_stick pivot. */
  private lastStick = { pitch: 0, roll: 0 };
  private readonly mfd = new CockpitMfd();
  /** 座艙顯示設定（亮度/字級）；變更經 DISPLAY_SETTINGS_EVENT 即時套用。 */
  private displaySettings: DisplaySettings = loadDisplaySettings();
  private readonly hemisphereLight = new THREE.HemisphereLight(0xdcefe5, 0x2a3530, 1.7);
  /** 座艙內底光：面板朝向飛行員、外部方向光吃不到，靠它保底（日夜一致）。 */
  private readonly cockpitAmbient = new THREE.AmbientLight(0xfff2e0, 0);
  /** 飛行員頭部上方補光（場景座標：相機在原點看 -Z，面板約在 z=-0.75）。 */
  private readonly cockpitLight = new THREE.PointLight(0xffe8c8, 0, 7, 1.8);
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
    // 根因：座艙材質 base color 線性值僅約 0.012–0.04、金屬度 0.4–0.6 且無
    // 環境貼圖，外部方向光照不到朝向飛行員的面板，ACES 再壓暗 → 近乎全黑。
    // 修法：座艙內 ambient + 頭部上方 point 補光 + 材質提亮/背光 + 曝光微調，
    // 強度全由 displaySettings.cockpitBrightness 控制（見 applyDisplaySettings）。
    this.scene.add(this.hemisphereLight);
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(5, 8, 6);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x8bcdb2, 0.75);
    fill.position.set(-5, 2, -6);
    this.scene.add(fill);
    this.scene.add(this.cockpitAmbient);
    // 略偏右上，避免 HUD 玻璃正中央出現鏡面亮斑；距離上限 7 m 只照座艙。
    this.cockpitLight.position.set(0.12, 0.42, 0.32);
    this.scene.add(this.cockpitLight);
    this.applyDisplaySettings(this.displaySettings);
    this.scene.add(this.trafficRoot);
    this.worldScene = new WorldScene(this.scene);
    this.camera.position.set(0, 0, 0);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(host);
    window.addEventListener('cfs:touch-mode', this.syncMfdVisibility);
    window.addEventListener('cfs:flight-snapshot', this.onFlightSnapshot as EventListener);
    window.addEventListener('cfs:aircraft-traffic-visuals', this.onTrafficVisuals as EventListener);
    window.addEventListener('cfs:player-damage', this.onPlayerDamage as EventListener);
    window.addEventListener(DISPLAY_SETTINGS_EVENT, this.onDisplaySettings);
  }

  private onDisplaySettings = (event: Event): void => {
    this.applyDisplaySettings(displaySettingsFromEvent(event) ?? loadDisplaySettings());
  };

  /** 套用座艙亮度：曝光、補光強度與已載入座艙材質的提亮/背光。 */
  private applyDisplaySettings(settings: DisplaySettings): void {
    this.displaySettings = settings;
    const rig = cockpitLightRig(settings.cockpitBrightness);
    this.renderer.toneMappingExposure = rig.exposure;
    this.hemisphereLight.intensity = rig.hemisphere;
    this.cockpitAmbient.intensity = rig.ambient;
    this.cockpitLight.intensity = rig.point;
    if (this.cockpitAsset) this.liftCockpitMaterials(this.cockpitAsset);
  }

  /**
   * 提亮 Blender 座艙材質：base color 軟提亮、加背光 emissive、壓低金屬度
   * （無環境貼圖時金屬面近乎全黑）。材質與快取 template 共享，原始值存
   * userData 只存一次，每次套用都從原始值重算，不累積。透明件（HUD 玻璃）
   * 與已有強 emissive 的燈號件保留原貌，只疊加封頂的背光底。
   */
  private liftCockpitMaterials(root: THREE.Group): void {
    const rig = cockpitLightRig(this.displaySettings.cockpitBrightness);
    const seen = new Set<THREE.Material>();
    root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        if (seen.has(material)) continue;
        seen.add(material);
        const std = material as THREE.MeshStandardMaterial;
        if (!std.isMeshStandardMaterial || std.transparent) continue;
        const orig = (std.userData.cfsDisplayOrig ??= {
          color: std.color.clone(),
          emissive: std.emissive.clone(),
          emissiveIntensity: std.emissiveIntensity,
          metalness: std.metalness,
        }) as { color: THREE.Color; emissive: THREE.Color; emissiveIntensity: number; metalness: number };
        // 淺色件（鋼件/標牌/後視鏡面）不提亮、不加背光：錄影中它們被
        // 洗成空白白塊；只壓金屬度讓它吃得到一點補光即可。
        if (!cockpitMaterialLiftApplies(orig.color.r, orig.color.g, orig.color.b)) {
          std.color.copy(orig.color);
          std.emissive.copy(orig.emissive);
          std.emissiveIntensity = orig.emissiveIntensity;
          std.metalness = orig.metalness * rig.metalnessScale;
          std.needsUpdate = true;
          continue;
        }
        std.color.setRGB(
          liftCockpitChannel(orig.color.r, rig.colorLift),
          liftCockpitChannel(orig.color.g, rig.colorLift),
          liftCockpitChannel(orig.color.b, rig.colorLift),
        );
        // 有貼圖的面板（panel_tex）背光減量，避免平坦 emissive 洗掉貼圖對比。
        const backlight = std.map ? { ...rig, emissiveCap: rig.emissiveCap * 0.4 } : rig;
        std.emissive.setRGB(
          orig.emissive.r + cockpitEmissiveChannel(std.color.r, backlight),
          orig.emissive.g + cockpitEmissiveChannel(std.color.g, backlight),
          orig.emissive.b + cockpitEmissiveChannel(std.color.b, backlight),
        );
        std.emissiveIntensity = orig.emissiveIntensity;
        std.metalness = orig.metalness * rig.metalnessScale;
        std.needsUpdate = true;
      }
    });
  }

  setAircraft(definition: AircraftDefinition): void {
    this.disposeModel();
    this.mfd.setAircraft(definition);
    const loaded = loadAircraftVisual(definition.key, definition.id);
    this.playerDefinition = definition;
    this.damageFraction = 1;
    // Body-frame root: flight model (procedural -> glTF swap) plus the
    // physical cockpit controls / MFD / equipment, which must not move
    // when the airframe swaps.
    this.model = new THREE.Group();
    const proceduralBounds = new THREE.Box3().setFromObject(loaded.model);
    const exhaustParams = loaded.config.version === 3 && loaded.config.exhaust
      ? loaded.config.exhaust
      : definition.exhaust;
    this.flightModel = new RealisticFlightModel(definition.key, loaded.model, {
      hideInterior: true,
      onSwap: (bounds) => {
        // Re-seat plume and stores on the glTF airframe.
        this.playerExhaust?.setNozzles(calibrateNozzles(
          exhaustParams.nozzles,
          { min: proceduralBounds.min.toArray(), max: proceduralBounds.max.toArray() },
          { min: bounds.min.toArray(), max: bounds.max.toArray() },
        ));
        if (this.lastStores) this.setStores(definition, this.lastStores);
        else if (this.lastLoadout) {
          this.setLoadout(definition, this.lastLoadout.equipment, this.lastLoadout.mount, this.lastLoadout.count);
        }
      },
    });
    this.model.add(this.flightModel.root);
    this.playerExhaust = new AircraftExhaustEffect(this.model, exhaustParams);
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
        // Procedural canopy fallback (before the airframe glTF swaps in):
        // hide the glass outright from the pilot's eye — even a faint
        // layer projects a visible translucent wedge over the panel/MFDs
        // (錄影 still_70 右半). The physical cockpit frame stays.
        if (mesh.name.toLowerCase().includes('canopy') && material.transparent) {
          mesh.visible = false;
        }
      }
    });
    this.scene.add(this.model);
    this.crashEffect = new AircraftCrashEffect(this.scene, this.model);
    this.crashActive = false;
    this.attachCockpitControls();
    this.attachMfd();
    this.attachCockpitAsset(loaded.model);
    this.controller = new AircraftModelController(loaded.model, loaded.config.components);
    this.equipmentEntities = new AircraftEquipmentEntities(this.flightModel.root);
    this.attachDamageSmoke();
    this.camera.fov = definition.fovY * 180 / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  /** Configure real scene entities attached to the selected aircraft model. */
  setLoadout(definition: AircraftDefinition, equipment: { id: string; color: string }, mount: RuntimeMount, count: number): void {
    this.lastLoadout = { equipment, mount, count };
    this.lastStores = null;
    if (!this.model || !this.equipmentEntities) return;
    this.equipmentEntities.setLoadout(definition, equipment, mount, count);
  }

  /** Per-station stores from the loadout selection (Phase B). */
  setStores(definition: AircraftDefinition, stores: readonly { id: string; color: string; stationKind: string }[]): void {
    this.lastStores = stores;
    if (!this.model || !this.equipmentEntities) return;
    this.equipmentEntities.setStores(definition, stores);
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

  private setRayFromNdc(ndc: { x: number; y: number }): boolean {
    if (!this.model) return false;
    this.cockpitPointer.set(ndc.x, ndc.y);
    this.camera.updateMatrixWorld(true);
    this.cockpitRaycaster.setFromCamera(this.cockpitPointer, this.camera);
    return true;
  }

  private ndcFromClient(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = this.host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * 2 - 1,
      y: -((clientY - rect.top) / rect.height) * 2 + 1,
    };
  }

  /** Handle taps on the left/right MFD glass (NDC aim; {0,0} = crosshair). */
  handleMfdAt(ndc: { x: number; y: number }): boolean {
    if (!this.setRayFromNdc(ndc)) return false;
    return this.mfd.handlePointer(this.cockpitRaycaster);
  }

  /** Handle taps on the left/right MFD glass and their integrated soft keys. */
  handleMfdPointer(clientX: number, clientY: number): boolean {
    const ndc = this.ndcFromClient(clientX, clientY);
    return ndc ? this.handleMfdAt(ndc) : false;
  }

  /** Label of the MFD glass under an NDC aim point, for the crosshair tag. */
  describeMfdAt(ndc: { x: number; y: number }): string | null {
    if (!this.setRayFromNdc(ndc)) return null;
    return this.mfd.describeHit(this.cockpitRaycaster);
  }

  /**
   * Return the control whose hit proxy is under an NDC aim point.
   * Only the enlarged invisible proxies are raycast — never the visible
   * meshes or the surrounding cockpit structure — so a control can neither
   * be occluded by the panel nor missed because its lever is thin.
   * Nearest proxy wins. Pass {0,0} while Pointer Lock is engaged.
   */
  pickCockpitControlAt(ndc: { x: number; y: number }): unknown | null {
    if (!this.cockpitControlGroups.length || !this.setRayFromNdc(ndc)) return null;
    const proxies: THREE.Object3D[] = [];
    for (const group of this.cockpitControlGroups) {
      group.traverse((object) => {
        if (object.userData.hitProxy) proxies.push(object);
      });
    }
    const hit = this.cockpitRaycaster.intersectObjects(proxies, false)[0];
    return hit?.object.userData.control ?? null;
  }

  /** Return the control attached to the cockpit mesh under a screen pointer. */
  pickCockpitControl(clientX: number, clientY: number): unknown | null {
    const ndc = this.ndcFromClient(clientX, clientY);
    return ndc ? this.pickCockpitControlAt(ndc) : null;
  }

  private onFlightSnapshot = (event: CustomEvent<{ snapshot?: AircraftSnapshot }>): void => {
    if (event.detail?.snapshot) this.playerSnapshot = event.detail.snapshot;
  };

  private onTrafficVisuals = (event: CustomEvent<{ traffic?: Array<{ id: string; aircraftKey: string; snapshot: AircraftSnapshot; visualControls?: { gear?: number; flaps?: number } }>; groundSites?: GroundSiteVisual[] }>): void => {
    this.trafficSnapshots = event.detail?.traffic ?? [];
    this.groundSiteVisuals = event.detail?.groundSites ?? [];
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
        const proceduralBounds = new THREE.Box3().setFromObject(loaded.model);
        const flightModel = new RealisticFlightModel(definition.key, loaded.model, {
          onSwap: (bounds) => {
            visual?.exhaust?.setNozzles(calibrateNozzles(
              definition.exhaust.nozzles,
              { min: proceduralBounds.min.toArray(), max: proceduralBounds.max.toArray() },
              { min: bounds.min.toArray(), max: bounds.max.toArray() },
            ));
          },
        });
        root.add(flightModel.root);
        this.trafficRoot.add(root);
        visual = {
          root,
          flightModel,
          controller: new AircraftModelController(loaded.model, loaded.config.components),
          // AircraftDefinition always carries the validated legacy exhaust fallback,
          // so every AI airframe gets an engine plume even without a V3 visual file.
          exhaust: new AircraftExhaustEffect(
            root,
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
        visual.flightModel.setControls({
          pitch: state.elevator,
          gear: traffic.visualControls?.gear ?? 1,
          sweep: definition.key === 'foehn-4'
            ? THREE.MathUtils.clamp((state.airspeed - 170) / 230, 0, 1) : 0,
        });
        visual.flightModel.setDistance(relativePosition.length());
        visual.flightModel.update(deltaSeconds);
        visual.exhaust?.update(state, deltaSeconds);
      }
    }

    for (const [id, visual] of this.trafficModels) {
      if (!present.has(id)) this.disposeTrafficModel(id, visual);
    }
  }

  private disposeTrafficModel(id: string, visual: { root: THREE.Group; controller: AircraftModelController; flightModel: RealisticFlightModel; exhaust: AircraftExhaustEffect | null; crash: AircraftCrashEffect; crashAge: number | null }): void {
    visual.exhaust?.dispose();
    visual.crash.dispose();
    visual.flightModel.dispose();
    this.trafficRoot.remove(visual.root);
    visual.root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.shared) return;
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

  /**
   * D7: async-swap the Blender physical cockpit in.  The asset is true
   * body scale with the origin on the body origin, so the shared clone
   * joins this.model at the same level as the physical buttons/MFD and
   * nothing moves; only then are the procedural cockpit-* parts hidden.
   * The template is cached, so aircraft swaps after the first load
   * re-attach without refetching.  Any failure keeps the procedural
   * cockpit — never a blank one.
   */
  private attachCockpitAsset(proceduralModel: THREE.Group): void {
    const entry = realisticModelFor('cockpit', 'cockpit');
    const modelRoot = this.model;
    if (!entry || !modelRoot) return;
    const token = ++this.cockpitLoadToken;
    loadBodyTemplate(entry)
      .then((template) => {
        if (this.disposed || token !== this.cockpitLoadToken || this.model !== modelRoot) return;
        const clone = cloneRealisticShared(template);
        clone.name = 'cockpit-asset';
        // HUD combiner glass: authored alpha 0.16 with depthWrite on.
        // It sits directly ahead of the glareshield/centre panel, so cap
        // it faint and depth-free — it must never tint or depth-block
        // the instruments behind it.  Idempotent on the shared material.
        clone.traverse((object) => {
          if (object.name !== 'cockpit_hud_glass') return;
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const material of materials) {
            material.transparent = true;
            material.opacity = Math.min(material.opacity, 0.05);
            material.depthWrite = false;
            material.needsUpdate = true;
          }
        });
        proceduralModel.traverse((object) => {
          if (isProceduralCockpitMesh(object.name)) object.visible = false;
        });
        modelRoot.add(clone);
        this.cockpitAsset = clone;
        this.liftCockpitMaterials(clone);
        this.syncRuntimeThrottleVisibility();
        this.cockpitStick = clone.getObjectByName('cockpit_stick') ?? null;
        this.cockpitThrottle = clone.getObjectByName('cockpit_throttle') ?? null;
        this.applyCockpitAssetControls();
      })
      .catch((error: unknown) => {
        console.warn(`[CockpitAsset] cockpit 載入失敗，保留程序座艙：${
          error instanceof Error ? error.message : String(error)}`);
      });
  }

  /** Drive the cockpit_stick / cockpit_throttle pivots (glTF local axes). */
  private applyCockpitAssetControls(): void {
    if (!this.cockpitAsset) return; // procedural cockpit still showing
    if (this.cockpitStick) {
      const r = stickRotation(this.lastStick.pitch, this.lastStick.roll);
      this.cockpitStick.rotation.set(r.x, r.y, r.z);
    }
    if (this.cockpitThrottle) {
      const r = throttleRotation(this.playerSnapshot?.throttle ?? 0);
      this.cockpitThrottle.rotation.set(r.x, r.y, r.z);
    }
  }

  /**
   * The Blender cockpit carries its own throttle lever; hide the runtime
   * lever's visible assembly (group 'cockpit-throttle-lever') while the
   * asset shows so the two grips do not interpenetrate.  The hit proxy
   * and highlight frame are wrapper siblings, so dragging still works.
   */
  private syncRuntimeThrottleVisibility(): void {
    const showRuntime = !this.cockpitAsset;
    for (const group of this.cockpitControlGroups) {
      group.traverse((object) => {
        if (object.name === 'cockpit-throttle-lever') object.visible = showRuntime;
      });
    }
  }

  private attachCockpitControls(): void {
    if (!this.model) return;
    this.syncRuntimeThrottleVisibility();
    // Layout coordinates are absolute body-frame metres (src/cockpit/layout.ts);
    // attach to the model root so no component rotation can shift the controls.
    for (const group of this.cockpitControlGroups) {
      group.removeFromParent();
      this.model.add(group);
    }
    this.model.updateMatrixWorld(true);
  }

  setControls(input: { pitch?: number; roll?: number; yaw?: number; gear?: number; flaps?: number; canopy?: number }): void {
    if (typeof input.pitch === 'number' && Number.isFinite(input.pitch)) this.lastStick.pitch = input.pitch;
    if (typeof input.roll === 'number' && Number.isFinite(input.roll)) this.lastStick.roll = input.roll;
    this.applyCockpitAssetControls();
    this.controller?.setControls(input);
    this.flightModel?.setControls(input);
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
    if (this.flightModel && this.playerSnapshot) {
      const snap = this.playerSnapshot;
      this.flightModel.setControls({
        sweep: this.playerDefinition?.key === 'foehn-4'
          ? THREE.MathUtils.clamp((snap.airspeed - 170) / 230, 0, 1) : 0,
        fold: (this.playerDefinition?.key === 'pelagia-9' || this.playerDefinition?.key === 'vespa-18')
          && snap.landed && snap.airspeed < 3 ? 1 : 0,
      });
    }
    this.flightModel?.update(deltaSeconds);
    // Throttle lever follows the snapshot every frame (stick input is
    // stored by setControls); both pivots are cheap rotation sets.
    this.applyCockpitAssetControls();
    this.updateDamageSmoke(deltaSeconds);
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
    if (this.playerSnapshot) {
      this.worldScene.update(this.playerSnapshot, this.groundSiteVisuals);
    }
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
    window.removeEventListener('cfs:player-damage', this.onPlayerDamage as EventListener);
    window.removeEventListener(DISPLAY_SETTINGS_EVENT, this.onDisplaySettings);
    for (const [id, visual] of [...this.trafficModels]) this.disposeTrafficModel(id, visual);
    this.worldScene.dispose();
    this.canvas.remove();
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private onPlayerDamage = (event: CustomEvent<{ fraction?: number }>): void => {
    if (typeof event.detail?.fraction === 'number') {
      this.damageFraction = THREE.MathUtils.clamp(event.detail.fraction, 0, 1);
    }
  };

  /** Battle-damage smoke/fire trail (Batch A state, now visible). */
  private attachDamageSmoke(): void {
    if (!this.model) return;
    const count = 90;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) positions.set([-1 - i * 0.14, 0.45, 0], i * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color: 0x2b2b2b, size: 0.55, transparent: true, opacity: 0,
      depthWrite: false, sizeAttenuation: true,
    });
    this.damageSmoke = new THREE.Points(geometry, material);
    this.damageSmoke.name = 'damage-smoke';
    this.damageSmoke.frustumCulled = false;
    this.damageSmoke.visible = false;
    this.model.add(this.damageSmoke);
    // D6: additive fire particles inside the smoke when critical.
    const fireCount = 46;
    const firePositions = new Float32Array(fireCount * 3);
    for (let i = 0; i < fireCount; i++) firePositions.set([-0.9 - i * 0.09, 0.42, 0], i * 3);
    const fireGeometry = new THREE.BufferGeometry();
    fireGeometry.setAttribute('position', new THREE.BufferAttribute(firePositions, 3));
    this.damageFire = new THREE.Points(fireGeometry, new THREE.PointsMaterial({
      color: 0xff8a3c, size: 0.42, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    }));
    this.damageFire.name = 'damage-fire';
    this.damageFire.frustumCulled = false;
    this.damageFire.visible = false;
    this.model.add(this.damageFire);
    // D6: wingtip vortex / condensation trails (two point streams).
    const trailCount = 160;
    const trailPositions = new Float32Array(trailCount * 3);
    for (let i = 0; i < trailCount; i++) {
      const side = i % 2 === 0 ? -4.3 : 4.3;
      trailPositions.set([-0.6 - Math.floor(i / 2) * 0.35, 0.15, side], i * 3);
    }
    const trailGeometry = new THREE.BufferGeometry();
    trailGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
    this.contrailPoints = new THREE.Points(trailGeometry, new THREE.PointsMaterial({
      color: 0xeaf4ff, size: 0.34, transparent: true, opacity: 0,
      depthWrite: false, sizeAttenuation: true,
    }));
    this.contrailPoints.name = 'wingtip-contrail';
    this.contrailPoints.frustumCulled = false;
    this.contrailPoints.visible = false;
    this.model.add(this.contrailPoints);
  }

  private updateDamageSmoke(deltaSeconds: number): void {
    this.updateContrail(deltaSeconds);
    const smoke = this.damageSmoke;
    if (!smoke) return;
    const fraction = this.damageFraction;
    const active = fraction < 0.5 && !(this.playerSnapshot?.crashed);
    smoke.visible = active;
    if (this.damageFire) {
      const fireActive = active && fraction < 0.25;
      this.damageFire.visible = fireActive;
      if (fireActive) {
        const fireMaterial = this.damageFire.material as THREE.PointsMaterial;
        fireMaterial.opacity = 0.55 + Math.sin(performance.now() * 0.03) * 0.18;
        const fireAttr = this.damageFire.geometry.getAttribute('position') as THREE.BufferAttribute;
        const fireArray = fireAttr.array as Float32Array;
        const fireDrift = Math.max(2, (this.playerSnapshot?.airspeed ?? 60) * 0.55) * deltaSeconds;
        for (let i = 0; i < fireAttr.count; i++) {
          fireArray[i * 3] -= fireDrift;
          fireArray[i * 3 + 1] += deltaSeconds * 0.8;
          if (fireArray[i * 3] < -5.5) {
            fireArray[i * 3] = -0.8 - Math.random() * 0.5;
            fireArray[i * 3 + 1] = 0.35 + Math.random() * 0.2;
            fireArray[i * 3 + 2] = (Math.random() - 0.5) * 0.45;
          }
        }
        fireAttr.needsUpdate = true;
      }
    }
    if (!active) return;
    const material = smoke.material as THREE.PointsMaterial;
    // Medium damage: grey smoke; critical: darker with fire tint.
    material.color.setHex(fraction < 0.25 ? 0x59301c : 0x2b2b2b);
    material.opacity = fraction < 0.25 ? 0.55 : 0.38;
    material.size = fraction < 0.25 ? 0.8 : 0.55;
    const attribute = smoke.geometry.getAttribute('position') as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    const drift = Math.max(2, (this.playerSnapshot?.airspeed ?? 60) * 0.55) * deltaSeconds;
    for (let i = 0; i < attribute.count; i++) {
      array[i * 3] -= drift;
      array[i * 3 + 1] += deltaSeconds * 0.35;
      if (array[i * 3] < -14) {
        array[i * 3] = -0.8 - Math.random() * 0.6;
        array[i * 3 + 1] = 0.4 + Math.random() * 0.25;
        array[i * 3 + 2] = (Math.random() - 0.5) * 0.5;
      }
    }
    attribute.needsUpdate = true;
  }

  /** D6 wingtip vortex (high-G) + condensation trail (high altitude). */
  private updateContrail(deltaSeconds: number): void {
    const points = this.contrailPoints;
    const snap = this.playerSnapshot;
    if (!points || !snap || snap.crashed) return;
    const preset = EFFECTS_QUALITY_PRESETS[loadEffectsQuality()];
    const params = contrailParameters({
      altitudeM: snap.altitude, mach: snap.mach, loadFactor: snap.loadFactor,
    });
    const strength = Math.max(params.wingtipVortex, params.contrail) * preset.contrail;
    points.visible = strength > 0.04 && !snap.landed;
    if (!points.visible) return;
    const material = points.material as THREE.PointsMaterial;
    material.opacity = strength * 0.5;
    material.size = 0.26 + strength * 0.3;
    this.contrailAge += deltaSeconds;
    const attribute = points.geometry.getAttribute('position') as THREE.BufferAttribute;
    const array = attribute.array as Float32Array;
    const drift = Math.max(6, snap.airspeed * 0.9) * deltaSeconds;
    for (let i = 0; i < attribute.count; i++) {
      array[i * 3] -= drift;
      array[i * 3 + 1] += deltaSeconds * (params.contrail > params.wingtipVortex ? 0.12 : -0.25);
      if (array[i * 3] < -30) {
        array[i * 3] = -0.6;
        array[i * 3 + 1] = 0.15 + (Math.random() - 0.5) * 0.12;
        array[i * 3 + 2] = (i % 2 === 0 ? -4.3 : 4.3) + (Math.random() - 0.5) * 0.15;
      }
    }
    attribute.needsUpdate = true;
  }

  private disposeModel(): void {
    // Invalidate any in-flight cockpit load and drop the shared clone's
    // references; its geometry/materials belong to the cached template
    // (meshes flagged userData.shared, skipped by the traverse below).
    this.cockpitLoadToken += 1;
    this.cockpitAsset = null;
    this.syncRuntimeThrottleVisibility();
    this.cockpitStick = null;
    this.cockpitThrottle = null;
    if (!this.model) return;
    this.scene.remove(this.model);
    this.flightModel?.dispose();
    this.flightModel = null;
    this.playerExhaust?.dispose();
    this.equipmentEntities?.dispose();
    this.equipmentEntities = null;
    this.playerExhaust = null;
    this.model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.cockpitMfd || mesh.userData.shared) return;
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
      else mesh.material.dispose();
    });
    this.model = null;
    this.controller = null;
    this.damageSmoke = null;
    this.damageFire = null;
    this.contrailPoints = null;
  }
}
