import * as THREE from 'three';
import type { CameraState } from '../rendering/Renderer';
import { getMissileDefinition } from './missileCatalog';
import { realisticModelFor } from '../models/manifest';
import { cloneRealisticShared, loadRealisticTemplate, loadSceneTemplate } from '../models/realisticModel';
import type { CombatBullet, CombatDecoy, CombatImpact, CombatMissile } from './simulation';
import {
  EFFECTS_QUALITY_PRESETS, ParticlePool, decoyVisualParameters,
  explosionParameters, loadEffectsQuality, missileSmokeParameters,
  type EffectsQuality,
} from '../rendering/effectsModel';

interface ImpactVisualProfile {
  rings: number;
  rays: number;
  particles: number;
  flattened?: boolean;
  arc?: boolean;
  beam?: boolean;
}

interface MissileVisual {
  body: THREE.Group;
  /** D6 motor plume cone at the exhaust anchor. */
  plume: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  smokeAccumulator: number;
  launchBurstDone: boolean;
  trail: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  /** Procedural stand-in / far-LOD body. */
  procedural: THREE.Group;
  /** D4 Blender glTF body (shared template), once loaded. */
  realistic: THREE.Group | null;
  /**
   * Nozzle-exit anchor in body space (+Z forward): the D6 plume/trail
   * interface.  Positioned from the catalog length so it is valid before
   * and after the glTF swap.
   */
  exhaustAnchor: THREE.Group;
  lodRealistic: boolean;
  disposed: boolean;
}

/** Distance LOD for launched-missile bodies, with hysteresis. */
export const MISSILE_LOD_NEAR_M = 2_600;
export const MISSILE_LOD_FAR_M = 3_400;

export function missileLodRealistic(distanceM: number, current: boolean): boolean {
  if (distanceM < MISSILE_LOD_NEAR_M) return true;
  if (distanceM > MISSILE_LOD_FAR_M) return false;
  return current;
}

/** Exhaust anchor offset behind the missile centre (body +Z forward). */
export function exhaustAnchorZ(profileLength: number): number {
  return -profileLength / 2 - 0.15;
}

interface BulletVisual {
  body: THREE.Group;
  tracer: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  core: THREE.Mesh;
  flash: THREE.Mesh<THREE.ConeGeometry, THREE.MeshBasicMaterial>;
  firstSeenAt: number;
}

interface DecoyVisual {
  root: THREE.Group;
  flareCore: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null;
  chaffCloud: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | null;
}

interface ImpactVisual {
  root: THREE.Group;
  shell: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  rings: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>[];
  rays: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  particles: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  beam: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial> | null;
  /** D6 Blender explosion clone (fireball/shockwave/smoke/debris nodes). */
  fx: THREE.Group | null;
  disposed: boolean;
}

const IMPACT_PROFILES: Record<string, ImpactVisualProfile> = {
  'PULSE BURST': { rings: 2, rays: 8, particles: 12 },
  'COMET TRAIL': { rings: 1, rays: 5, particles: 18 },
  'EMBER ARC': { rings: 3, rays: 10, particles: 24, arc: true },
  'TIDAL RING': { rings: 2, rays: 0, particles: 12, flattened: true },
  'SPARK DART': { rings: 0, rays: 12, particles: 10 },
  'STATIC WAVE': { rings: 3, rays: 0, particles: 18 },
  'SKY LANCE': { rings: 1, rays: 6, particles: 10, beam: true },
  'FROST TRACE': { rings: 2, rays: 6, particles: 20 },
  'IMPACT HALO': { rings: 2, rays: 4, particles: 16, flattened: true },
  'EMBERWING WAKE': { rings: 1, rays: 16, particles: 32 },
  'CANNON BURST': { rings: 0, rays: 8, particles: 8 },
  'AIRCRAFT EXPLOSION': { rings: 2, rays: 12, particles: 28 },
};

const MISSILE_BODY = new THREE.CylinderGeometry(0.7, 1, 0.62, 8);
const MISSILE_NOSE = new THREE.ConeGeometry(0.7, 0.55, 8);
const MISSILE_FIN = new THREE.BoxGeometry(1.05, 0.08, 0.42);
const BULLET_BODY = new THREE.CylinderGeometry(0.045, 0.065, 0.48, 6);
const BULLET_CORE = new THREE.SphereGeometry(0.07, 8, 6);
const IMPACT_SHELL = new THREE.SphereGeometry(1, 16, 12);
const UNIT_Z = new THREE.Vector3(0, 0, 1);

function colorValue(color: string): THREE.Color {
  return new THREE.Color(color);
}

function disposeMaterial(material: THREE.Material | THREE.Material[]): void {
  if (Array.isArray(material)) material.forEach((item) => item.dispose());
  else material.dispose();
}

export class CombatProjectileScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(70, 1, 0.08, 100_000);
  private readonly canvas: HTMLCanvasElement;
  private readonly missiles = new Map<number, MissileVisual>();
  private readonly bullets = new Map<number, BulletVisual>();
  private readonly impacts = new Map<CombatImpact, ImpactVisual>();
  private readonly decoys = new Map<number, DecoyVisual>();
  private quality: EffectsQuality = loadEffectsQuality();
  /** D6 shared smoke/debris particle pool (one draw call). */
  private smokePool = new ParticlePool(EFFECTS_QUALITY_PRESETS[this.quality].particleBudget, { gravity: 2.2, drag: 0.35 });
  private readonly smokePoints: THREE.Points;
  private readonly smokeGeometry = new THREE.BufferGeometry();
  private lastRenderAt = 0;
  private readonly onQuality = (event: Event): void => {
    const quality = (event as CustomEvent<{ quality?: EffectsQuality }>).detail?.quality;
    if (quality && quality !== this.quality) {
      this.quality = quality;
      this.smokePool = new ParticlePool(
        EFFECTS_QUALITY_PRESETS[quality].particleBudget, { gravity: 2.2, drag: 0.35 },
      );
      this.rebuildSmokeGeometry();
    }
  };
  private width = 1;
  private height = 1;

  constructor(host: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    Object.assign(this.canvas.style, {
      position: 'fixed',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: '3',
      display: 'none',
    });
    host.appendChild(this.canvas);
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: false,
      powerPreference: 'low-power',
      premultipliedAlpha: false,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.8));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2);
    keyLight.position.set(-1, 2, 1);
    this.scene.add(keyLight);
    this.smokePoints = new THREE.Points(this.smokeGeometry, new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0xcfd4d6) } },
      vertexShader: `
        attribute float aAlpha; attribute float aSize; varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aSize * 320.0 / max(1.0, -mv.z), 1.0, 64.0);
        }`,
      fragmentShader: `
        uniform vec3 uColor; varying float vAlpha;
        void main() {
          float r = length(gl_PointCoord - vec2(0.5));
          float a = (1.0 - smoothstep(0.15, 0.5, r)) * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor, a);
        }`,
      transparent: true, depthWrite: false,
    }));
    this.smokePoints.frustumCulled = false;
    this.scene.add(this.smokePoints);
    this.rebuildSmokeGeometry();
    window.addEventListener('cfs:effects-quality', this.onQuality);
    this.resize();
    window.addEventListener('resize', this.resize);
    window.addEventListener('beforeunload', this.dispose, { once: true });
  }

  private rebuildSmokeGeometry(): void {
    const capacity = this.smokePool.positions.length / 3;
    this.smokeGeometry.setAttribute('position',
      new THREE.BufferAttribute(new Float32Array(capacity * 3), 3));
    this.smokeGeometry.setAttribute('aAlpha',
      new THREE.BufferAttribute(new Float32Array(capacity), 1));
    this.smokeGeometry.setAttribute('aSize',
      new THREE.BufferAttribute(new Float32Array(capacity), 1));
    this.smokeGeometry.setDrawRange(0, 0);
  }

  render(
    camera: CameraState | null,
    missiles: readonly CombatMissile[],
    bullets: readonly CombatBullet[],
    impacts: readonly CombatImpact[],
    visible: boolean,
    decoys: readonly CombatDecoy[] = [],
  ): void {
    this.canvas.style.display = visible ? 'block' : 'none';
    const now = performance.now();
    const dt = this.lastRenderAt ? Math.min(0.05, (now - this.lastRenderAt) / 1000) : 0.016;
    this.lastRenderAt = now;
    this.syncMissiles(missiles);
    this.syncBullets(bullets);
    this.syncImpacts(impacts);
    this.syncDecoys(decoys);
    if (!visible || !camera) return;

    this.camera.position.set(...camera.position);
    this.camera.up.set(...camera.up);
    this.camera.lookAt(
      camera.position[0] + camera.forward[0],
      camera.position[1] + camera.forward[1],
      camera.position[2] + camera.forward[2],
    );
    this.camera.fov = THREE.MathUtils.radToDeg(camera.fovY);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();

    for (const missile of missiles) this.updateMissile(missile, this.missiles.get(missile.id)!, camera.position, dt);
    for (const bullet of bullets) this.updateBullet(bullet, this.bullets.get(bullet.id)!);
    for (const impact of impacts) this.updateImpact(impact, this.impacts.get(impact)!);
    for (const decoy of decoys) this.updateDecoy(decoy, this.decoys.get(decoy.id)!, dt);
    this.updateSmokePool(dt);
    this.renderer.render(this.scene, this.camera);
  }

  dispose = (): void => {
    window.removeEventListener('resize', this.resize);
    for (const visual of this.missiles.values()) this.removeMissile(visual);
    for (const visual of this.bullets.values()) this.removeBullet(visual);
    for (const visual of this.impacts.values()) this.removeImpact(visual);
    this.missiles.clear();
    this.bullets.clear();
    this.impacts.clear();
    for (const visual of this.decoys.values()) this.removeDecoy(visual);
    this.decoys.clear();
    window.removeEventListener('cfs:effects-quality', this.onQuality);
    this.renderer.dispose();
    this.canvas.remove();
  };

  private syncMissiles(missiles: readonly CombatMissile[]): void {
    const active = new Set(missiles.map((missile) => missile.id));
    for (const [id, visual] of this.missiles) {
      if (active.has(id)) continue;
      this.removeMissile(visual);
      this.missiles.delete(id);
    }
    for (const missile of missiles) {
      if (!this.missiles.has(missile.id)) this.missiles.set(missile.id, this.createMissile(missile));
    }
  }

  private syncBullets(bullets: readonly CombatBullet[]): void {
    const active = new Set(bullets.map((bullet) => bullet.id));
    for (const [id, visual] of this.bullets) {
      if (active.has(id)) continue;
      this.removeBullet(visual);
      this.bullets.delete(id);
    }
    for (const bullet of bullets) {
      if (!this.bullets.has(bullet.id)) this.bullets.set(bullet.id, this.createBullet());
    }
  }

  private syncImpacts(impacts: readonly CombatImpact[]): void {
    const active = new Set(impacts);
    for (const [impact, visual] of this.impacts) {
      if (active.has(impact)) continue;
      this.removeImpact(visual);
      this.impacts.delete(impact);
    }
    for (const impact of impacts) {
      if (!this.impacts.has(impact)) this.impacts.set(impact, this.createImpact(impact));
    }
  }

  private syncDecoys(decoys: readonly CombatDecoy[]): void {
    const active = new Set(decoys.map((decoy) => decoy.id));
    for (const [id, visual] of this.decoys) {
      if (active.has(id)) continue;
      this.removeDecoy(visual);
      this.decoys.delete(id);
    }
    for (const decoy of decoys) {
      if (!this.decoys.has(decoy.id)) this.decoys.set(decoy.id, this.createDecoy(decoy));
    }
  }

  private createDecoy(decoy: CombatDecoy): DecoyVisual {
    const root = new THREE.Group();
    let flareCore: DecoyVisual['flareCore'] = null;
    let chaffCloud: DecoyVisual['chaffCloud'] = null;
    if (decoy.kind === 'flare') {
      flareCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.55, 10, 8),
        new THREE.MeshBasicMaterial({
          color: 0xffc98a, transparent: true, opacity: 1,
          blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
        }),
      );
      root.add(flareCore);
    } else {
      const count = EFFECTS_QUALITY_PRESETS[this.quality].decoyParticles;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = (Math.sin(i * 12.9898) * 43758.5453) % 1;
        positions[i * 3 + 1] = (Math.sin(i * 78.233) * 12543.123) % 1;
        positions[i * 3 + 2] = (Math.sin(i * 37.719) * 9876.543) % 1;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      chaffCloud = new THREE.Points(geometry, new THREE.PointsMaterial({
        color: 0xd7e6ee, size: 0.32, transparent: true, opacity: 0.5,
        depthWrite: false, sizeAttenuation: true,
      }));
      chaffCloud.frustumCulled = false;
      root.add(chaffCloud);
    }
    this.scene.add(root);
    return { root, flareCore, chaffCloud };
  }

  private updateDecoy(decoy: CombatDecoy, visual: DecoyVisual, dt: number): void {
    const params = decoyVisualParameters(decoy.kind, decoy.age, decoy.life);
    visual.root.position.set(...decoy.position);
    if (visual.flareCore) {
      visual.flareCore.scale.setScalar(Math.max(0.01, params.size * params.brightness));
      visual.flareCore.material.opacity = Math.min(1, params.opacity * params.brightness);
      // Burning flare sheds a short spark/smoke trail into the pool.
      if (params.brightness > 0.2 && Math.random() < dt * 30) {
        this.smokePool.spawn({
          position: decoy.position,
          velocity: [decoy.velocity[0] * 0.3, decoy.velocity[1] * 0.3 + 1, decoy.velocity[2] * 0.3],
          life: 0.7, size: 0.8, growth: 1.6, gravityScale: 0.15, alpha: 0.35,
        });
      }
    }
    if (visual.chaffCloud) {
      const spread = 1 + params.spread * 9;
      visual.chaffCloud.scale.set(spread, spread * 0.55, spread);
      visual.chaffCloud.material.opacity = params.opacity;
      visual.chaffCloud.rotation.y += dt * 0.4;
    }
  }

  private removeDecoy(visual: DecoyVisual): void {
    this.scene.remove(visual.root);
    visual.root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh && !(object instanceof THREE.Points)) return;
      mesh.geometry.dispose();
      disposeMaterial(mesh.material);
    });
  }

  private updateSmokePool(dt: number): void {
    this.smokePool.update(dt);
    const position = this.smokeGeometry.getAttribute('position') as THREE.BufferAttribute;
    const alpha = this.smokeGeometry.getAttribute('aAlpha') as THREE.BufferAttribute;
    const size = this.smokeGeometry.getAttribute('aSize') as THREE.BufferAttribute;
    (position.array as Float32Array).set(this.smokePool.positions);
    (alpha.array as Float32Array).set(this.smokePool.alphas);
    (size.array as Float32Array).set(this.smokePool.sizes);
    position.needsUpdate = true;
    alpha.needsUpdate = true;
    size.needsUpdate = true;
    this.smokeGeometry.setDrawRange(0, this.smokePool.positions.length / 3);
  }

  private createMissile(missile: CombatMissile): MissileVisual {
    const profile = getMissileDefinition(missile.equipmentId).model;
    const root = new THREE.Group();
    const color = colorValue(missile.color);
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: 0xd8e2e8,
      metalness: 0.72,
      roughness: 0.28,
      emissive: color,
      emissiveIntensity: 0.22,
    });
    const accentMaterial = new THREE.MeshStandardMaterial({
      color,
      metalness: 0.35,
      roughness: 0.35,
      emissive: color,
      emissiveIntensity: 0.8,
    });
    const darkMaterial = new THREE.MeshStandardMaterial({ color: 0x20262c, metalness: 0.55, roughness: 0.45 });
    const unitScale = profile.radius;
    const procedural = new THREE.Group();
    procedural.name = 'missile-procedural';
    root.add(procedural);
    const body = new THREE.Mesh(MISSILE_BODY, bodyMaterial);
    body.rotation.x = Math.PI / 2;
    body.scale.set(unitScale, profile.length / 0.62, unitScale);
    procedural.add(body);

    const nose = new THREE.Mesh(MISSILE_NOSE, accentMaterial);
    nose.rotation.x = Math.PI / 2;
    nose.position.z = profile.length * 0.52;
    nose.scale.set(unitScale, 0.5, unitScale);
    procedural.add(nose);

    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.8, 0.2, 8), darkMaterial);
    nozzle.rotation.x = Math.PI / 2;
    nozzle.position.z = -profile.length * 0.48;
    nozzle.scale.set(unitScale, 0.6, unitScale);
    procedural.add(nozzle);

    for (let i = 0; i < profile.fins; i++) {
      const fin = new THREE.Mesh(MISSILE_FIN, accentMaterial);
      fin.position.set(unitScale * 0.65, 0, -profile.length * 0.34);
      fin.scale.set(unitScale, unitScale * 0.2, profile.length * 0.12);
      fin.rotation.z = (Math.PI * 2 * i) / profile.fins;
      procedural.add(fin);
    }

    const trailMaterial = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: missile.effect === 'COMET TRAIL' || missile.effect === 'EMBERWING WAKE' ? 0.8 : 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const trail = new THREE.Line(new THREE.BufferGeometry(), trailMaterial);
    trail.frustumCulled = false;
    // D6 plume interface: anchor at the nozzle exit, valid for both bodies.
    const exhaustAnchor = new THREE.Group();
    exhaustAnchor.name = 'missile-exhaust-anchor';
    exhaustAnchor.position.z = exhaustAnchorZ(profile.length);
    root.add(exhaustAnchor);
    this.scene.add(root, trail);
    const plume = new THREE.Mesh(
      new THREE.ConeGeometry(1, 1, 14, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffa04d, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide, toneMapped: false,
      }),
    );
    plume.name = 'missile-motor-plume';
    plume.rotation.x = -Math.PI / 2; // cone tip aft (-Z body)
    plume.frustumCulled = false;
    exhaustAnchor.add(plume);
    const visual: MissileVisual = {
      body: root, plume, smokeAccumulator: 0, launchBurstDone: false,
      trail, procedural, realistic: null, exhaustAnchor,
      lodRealistic: true, disposed: false,
    };
    // D4: swap in the Blender glTF body when it arrives (shared template
    // buffers across every missile of this type); the procedural body
    // remains the far-LOD / load-failure fallback, so a broken asset can
    // never blank a launched missile.
    const entry = realisticModelFor('missile', missile.equipmentId);
    if (entry) {
      loadRealisticTemplate(entry)
        .then((template) => {
          if (visual.disposed) return;
          const realistic = cloneRealisticShared(template);
          // Template is body-frame +X forward at display length; the
          // projectile body frame is +Z forward at catalog length.
          realistic.rotation.y = -Math.PI / 2;
          realistic.scale.setScalar(profile.length / entry.displayLength);
          realistic.visible = visual.lodRealistic;
          visual.realistic = realistic;
          visual.procedural.visible = !visual.lodRealistic;
          root.add(realistic);
        })
        .catch((error: unknown) => {
          console.warn(`[ProjectileScene] ${missile.equipmentId} glTF 載入失敗，保留程序模型：${
            error instanceof Error ? error.message : String(error)}`);
        });
    }
    return visual;
  }

  private createBullet(): BulletVisual {
    const root = new THREE.Group();
    const material = new THREE.MeshBasicMaterial({
      color: 0xffe7a3,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    const body = new THREE.Mesh(BULLET_BODY, material);
    body.rotation.x = Math.PI / 2;
    root.add(body);
    const core = new THREE.Mesh(BULLET_CORE, material);
    core.position.z = 0.2;
    root.add(core);
    const flash = new THREE.Mesh(
      new THREE.ConeGeometry(0.32, 1.5, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffd9a0, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
        side: THREE.DoubleSide, toneMapped: false,
      }),
    );
    flash.rotation.x = Math.PI / 2; // tip forward (+Z body)
    flash.position.z = 0.6;
    flash.frustumCulled = false;
    root.add(flash);
    const tracer = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({
        color: 0xffd17e,
        transparent: true,
        opacity: 0.56,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    tracer.frustumCulled = false;
    this.scene.add(root, tracer);
    return { body: root, tracer, core, flash, firstSeenAt: performance.now() };
  }

  private createImpact(impact: CombatImpact): ImpactVisual {
    const profile = IMPACT_PROFILES[impact.effect] ?? IMPACT_PROFILES['AIRCRAFT EXPLOSION'];
    const color = colorValue(impact.color);
    const root = new THREE.Group();
    const shellMaterial = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const shell = new THREE.Mesh(IMPACT_SHELL, shellMaterial);
    root.add(shell);

    const rings: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>[] = [];
    for (let i = 0; i < profile.rings; i++) {
      const geometry = new THREE.TorusGeometry(1, 0.035, 6, 40, profile.arc ? Math.PI * 1.45 : Math.PI * 2);
      const material = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const ring = new THREE.Mesh(geometry, material);
      if (profile.flattened) ring.rotation.x = Math.PI / 2;
      else ring.rotation.set(i * 0.71, i * 0.93, i * 0.38);
      rings.push(ring);
      root.add(ring);
    }

    const rayPositions: THREE.Vector3[] = [];
    for (let i = 0; i < profile.rays; i++) {
      const angle = (i / profile.rays) * Math.PI * 2;
      const elevation = Math.sin(i * 2.399) * 0.72;
      const planar = Math.sqrt(1 - elevation * elevation);
      rayPositions.push(
        new THREE.Vector3(Math.cos(angle) * planar * 0.22, elevation * 0.22, Math.sin(angle) * planar * 0.22),
        new THREE.Vector3(Math.cos(angle) * planar, elevation, Math.sin(angle) * planar),
      );
    }
    const rayMaterial = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const rays = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(rayPositions), rayMaterial);
    root.add(rays);

    const particlePositions: THREE.Vector3[] = [];
    for (let i = 0; i < profile.particles; i++) {
      const y = 1 - (i / Math.max(1, profile.particles - 1)) * 2;
      const planar = Math.sqrt(1 - y * y);
      const angle = i * 2.399963229728653;
      particlePositions.push(new THREE.Vector3(Math.cos(angle) * planar, y, Math.sin(angle) * planar));
    }
    const particleMaterial = new THREE.PointsMaterial({
      color,
      size: 2.2,
      sizeAttenuation: true,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    const particles = new THREE.Points(new THREE.BufferGeometry().setFromPoints(particlePositions), particleMaterial);
    root.add(particles);

    let beam: ImpactVisual['beam'] = null;
    if (profile.beam) {
      const beamMaterial = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      });
      beam = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.5, 1, 8), beamMaterial);
      root.add(beam);
    }

    this.scene.add(root);
    const visual: ImpactVisual = { root, shell, rings, rays, particles, beam, fx: null, disposed: false };
    // D6: Blender explosion (fireball/shockwave/smoke/debris) swaps in
    // over the procedural shell/rings when it loads.
    const fxEntry = realisticModelFor('fx', 'fx-explosion');
    if (fxEntry) {
      loadSceneTemplate(fxEntry)
        .then((template) => {
          if (visual.disposed) return;
          const fx = cloneRealisticShared(template);
          fx.traverse((object) => {
            const mesh = object as THREE.Mesh;
            if (!mesh.isMesh) return;
            const adjust = (source: THREE.Material): THREE.Material => {
              const material = (source as THREE.MeshStandardMaterial).clone();
              material.transparent = true;
              material.depthWrite = false;
              if (object.name !== 'smoke_puff' && object.name !== 'debris') {
                material.blending = THREE.AdditiveBlending;
                material.toneMapped = false;
              }
              return material;
            };
            mesh.material = Array.isArray(mesh.material)
              ? mesh.material.map(adjust) : adjust(mesh.material);
            mesh.frustumCulled = false;
          });
          visual.fx = fx;
          root.add(fx);
        })
        .catch(() => { /* procedural impact remains */ });
    }
    // Smoke column + debris burst into the shared pool (quality-capped).
    const preset = EFFECTS_QUALITY_PRESETS[this.quality];
    const smokeCount = Math.round(preset.explosionParticles * 0.5);
    for (let i = 0; i < smokeCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = impact.radius * (0.25 + Math.random() * 0.7);
      this.smokePool.spawn({
        position: impact.position,
        velocity: [Math.cos(angle) * speed, impact.radius * (0.35 + Math.random() * 0.8), Math.sin(angle) * speed],
        life: 2.2 + Math.random() * 2.4, size: impact.radius * 0.22,
        growth: impact.radius * 0.3, gravityScale: -0.12, alpha: 0.42,
      });
    }
    for (let i = 0; i < preset.debrisParticles; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = impact.radius * (0.8 + Math.random() * 1.6);
      this.smokePool.spawn({
        position: impact.position,
        velocity: [Math.cos(angle) * speed, impact.radius * (0.5 + Math.random()), Math.sin(angle) * speed],
        life: 0.9 + Math.random(), size: impact.radius * 0.05,
        growth: 0, gravityScale: 1, alpha: 0.85,
      });
    }
    return visual;
  }

  private updateMissile(
    missile: CombatMissile, visual: MissileVisual,
    cameraPosition: readonly [number, number, number],
    dt: number,
  ): void {
    visual.body.position.set(...missile.position);
    if (visual.realistic) {
      const distance = Math.hypot(
        missile.position[0] - cameraPosition[0],
        missile.position[1] - cameraPosition[1],
        missile.position[2] - cameraPosition[2],
      );
      visual.lodRealistic = missileLodRealistic(distance, visual.lodRealistic);
      visual.realistic.visible = visual.lodRealistic;
      visual.procedural.visible = !visual.lodRealistic;
    }
    const direction = new THREE.Vector3(...missile.velocity).normalize();
    visual.body.quaternion.setFromUnitVectors(UNIT_Z, direction.lengthSq() > 0 ? direction : UNIT_Z);
    visual.trail.geometry.setFromPoints(missile.trail.map((point) => new THREE.Vector3(...point)));
    visual.trail.visible = missile.trail.length > 1;
    // D6 motor plume + smoke trail by thrust phase (glide = clean).
    const definition = getMissileDefinition(missile.equipmentId);
    const smoke = missileSmokeParameters(definition, missile.age);
    const profile = definition.model;
    const plumeLength = profile.length * 0.85 * smoke.plumeLength;
    visual.plume.visible = smoke.plumeOpacity > 0.01;
    visual.plume.scale.set(profile.radius * 1.15, Math.max(0.01, plumeLength), profile.radius * 1.15);
    visual.plume.position.z = -plumeLength / 2;
    visual.plume.material.opacity = smoke.plumeOpacity * 0.75;
    visual.trail.material.opacity = smoke.phase === 'coast' || smoke.phase === 'glide' ? 0.16 : 0.52;
    const preset = EFFECTS_QUALITY_PRESETS[this.quality];
    const rate = Math.min(smoke.smokeRate, preset.smokePerMissile * 2);
    visual.smokeAccumulator += rate * dt;
    if (!visual.launchBurstDone && missile.age < 0.35 && smoke.smokeRate > 0) {
      visual.launchBurstDone = true;
      visual.smokeAccumulator += 18; // launch smoke burst
    }
    const speed = Math.hypot(...missile.velocity) || 1;
    const back: [number, number, number] = [
      missile.position[0] - (missile.velocity[0] / speed) * profile.length * 0.55,
      missile.position[1] - (missile.velocity[1] / speed) * profile.length * 0.55,
      missile.position[2] - (missile.velocity[2] / speed) * profile.length * 0.55,
    ];
    while (visual.smokeAccumulator >= 1) {
      visual.smokeAccumulator -= 1;
      this.smokePool.spawn({
        position: back,
        velocity: [
          missile.velocity[0] * 0.18 + (Math.random() - 0.5) * 4,
          missile.velocity[1] * 0.18 + 1.2,
          missile.velocity[2] * 0.18 + (Math.random() - 0.5) * 4,
        ],
        life: 1.6 + Math.random() * 1.6,
        size: profile.radius * 2.2, growth: profile.radius * 2.6,
        gravityScale: 0.02, alpha: smoke.phase === 'boost' ? 0.5 : 0.34,
      });
    }
  }

  private updateBullet(bullet: CombatBullet, visual: BulletVisual): void {
    visual.body.position.set(...bullet.position);
    const direction = new THREE.Vector3(...bullet.velocity).normalize();
    visual.body.quaternion.setFromUnitVectors(UNIT_Z, direction.lengthSq() > 0 ? direction : UNIT_Z);
    visual.tracer.geometry.setFromPoints([
      new THREE.Vector3(...bullet.previousPosition),
      new THREE.Vector3(...bullet.position),
    ]);
    const preset = EFFECTS_QUALITY_PRESETS[this.quality];
    visual.core.scale.setScalar(1 + preset.tracerGlow * 1.6);
    visual.tracer.material.opacity = 0.3 + preset.tracerGlow * 0.45;
    // Muzzle flash for the first ~45 ms of a round's life.
    const flashAge = (performance.now() - visual.firstSeenAt) / 1000;
    visual.flash.visible = flashAge < 0.045 && preset.tracerGlow > 0;
    visual.flash.material.opacity = visual.flash.visible ? (1 - flashAge / 0.045) * 0.9 : 0;
    visual.flash.scale.setScalar(1 + flashAge * 14);
  }

  private updateImpact(impact: CombatImpact, visual: ImpactVisual): void {
    const progress = THREE.MathUtils.clamp(impact.age / impact.life, 0, 1);
    const expansion = 0.12 + progress * 1.25;
    const fade = (1 - progress) ** 1.25;
    const radius = impact.radius;
    visual.root.position.set(...impact.position);

    visual.shell.scale.setScalar(radius * expansion);
    visual.shell.material.opacity = fade * 0.72;
    visual.rings.forEach((ring, i) => {
      const ringScale = radius * (0.22 + progress * (1.05 + i * 0.28));
      ring.scale.setScalar(ringScale);
      ring.rotation.y += 0.012 * (i + 1);
      ring.material.opacity = fade * 0.9;
    });
    visual.rays.scale.setScalar(radius * (0.18 + progress * 1.25));
    visual.rays.material.opacity = fade;
    visual.particles.scale.setScalar(radius * (0.25 + progress * 2.1));
    visual.particles.material.opacity = fade;
    if (visual.fx) {
      const fx = explosionParameters(progress, radius);
      visual.shell.visible = false;
      visual.fx.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const materials = (Array.isArray(mesh.material)
          ? mesh.material : [mesh.material]) as THREE.MeshStandardMaterial[];
        const setOpacity = (value: number): void => {
          for (const material of materials) material.opacity = value;
        };
        if (object.name === 'fireball') {
          object.scale.setScalar(Math.max(0.01, fx.fireballScale));
          setOpacity(fx.fireballOpacity);
        } else if (object.name === 'shockwave') {
          // Authored ring lies in the glTF XZ (horizontal) plane, r<=1.92.
          const ring = fx.shockwaveScale / 1.92;
          object.scale.set(ring, 1, ring);
          setOpacity(fx.shockwaveOpacity);
        } else if (object.name === 'smoke_puff') {
          object.scale.setScalar(Math.max(0.01, fx.smokeScale));
          setOpacity(fx.smokeOpacity * 0.8);
        } else if (object.name === 'debris') {
          object.scale.setScalar(Math.max(0.01, fx.debrisScale));
          setOpacity(fx.debrisOpacity);
        }
      });
    }
    if (visual.beam) {
      const height = radius * (0.4 + (1 - progress) * 1.8);
      visual.beam.scale.set(radius * 0.18, height, radius * 0.18);
      visual.beam.position.y = height * 0.5;
      visual.beam.material.opacity = fade * 0.78;
    }
  }

  private removeMissile(visual: MissileVisual): void {
    visual.disposed = true;
    this.scene.remove(visual.body, visual.trail);
    visual.body.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      // Shared glTF template buffers belong to the model cache.
      if (object.userData.shared) return;
      disposeMaterial(object.material);
      if (object.geometry !== MISSILE_BODY && object.geometry !== MISSILE_NOSE && object.geometry !== MISSILE_FIN) {
        object.geometry.dispose();
      }
    });
    visual.trail.geometry.dispose();
    visual.trail.material.dispose();
  }

  private removeBullet(visual: BulletVisual): void {
    this.scene.remove(visual.body, visual.tracer);
    visual.body.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      disposeMaterial(object.material);
    });
    visual.tracer.geometry.dispose();
    visual.tracer.material.dispose();
  }

  private removeImpact(visual: ImpactVisual): void {
    visual.disposed = true;
    this.scene.remove(visual.root);
    visual.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) && !(object instanceof THREE.Points) && !(object instanceof THREE.LineSegments)) return;
      disposeMaterial(object.material);
      if (object.geometry !== IMPACT_SHELL) object.geometry.dispose();
    });
  }

  private resize = (): void => {
    this.width = Math.max(1, Math.round(window.innerWidth));
    this.height = Math.max(1, Math.round(window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer.setSize(Math.round(this.width * dpr), Math.round(this.height * dpr), false);
  };
}
