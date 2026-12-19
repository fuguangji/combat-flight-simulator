import * as THREE from 'three';
import type { AircraftExhaustParameters } from '../aircraft/registry';
import type { AircraftSnapshot } from '../physics/stateLayout';
import {
  EFFECTS_QUALITY_PRESETS, loadEffectsQuality, plumeParameters,
  type EffectsQuality,
} from './effectsModel';
import { realisticModelFor } from '../models/manifest';
import { cloneRealisticShared, loadSceneTemplate } from '../models/realisticModel';

type Nozzle = AircraftExhaustParameters['nozzles'][number];

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const OUTER_FLAME_LENGTH_SCALE = 1.38;

/** Average flame-tip offset, intentionally independent of per-frame flame flicker. */
export const averageFlameTipDistance = (
  configuredLength: number,
  lengthFactor: number,
  afterburnerMultiplier: number,
  afterburner: boolean,
): number => configuredLength * lengthFactor * (afterburner ? afterburnerMultiplier : 1) * OUTER_FLAME_LENGTH_SCALE + 0.65;

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * Purely visual colour presets for aircraft exhaust rendering.
 * These are display colours, not chemical or combustion specifications.
 */
export const EXHAUST_COLOR_PRESETS = {
  amber: { flameColor: '#ff7b32', coreColor: '#fff1c2', smokeColor: '#77736f' },
  copperArc: { flameColor: '#36d8b0', coreColor: '#d5fff1', smokeColor: '#637d78' },
  ionBlue: { flameColor: '#398dff', coreColor: '#d9f3ff', smokeColor: '#657b91' },
  whiteHot: { flameColor: '#fff0c2', coreColor: '#ffffff', smokeColor: '#8b8580' },
} as const;

/** Rendering-only knobs; AI traffic uses a power floor (always a visible plume) and no scene light. */
export interface AircraftExhaustOptions {
  /** Minimum effective engine power used for the flame shape, 0..1. */
  minPower?: number;
  /** false skips the per-aircraft point light (many AI aircraft would add many scene lights). */
  pointLight?: boolean;
}

export type ExhaustColorPreset = keyof typeof EXHAUST_COLOR_PRESETS;

interface FlameLayer {
  mesh: THREE.InstancedMesh;
  lengthScale: number;
  widthScale: number;
  opacity: number;
}

/**
 * Lightweight, data-driven aircraft-engine exhaust.
 * Four instanced flame shells share one cone geometry; smoke uses one fixed-size
 * point buffer. Per-frame work updates instance matrices and the existing buffer only.
 * The wider, low-opacity outer shell gives the plume a fuller silhouette without
 * allocating per-particle meshes or increasing draw calls per nozzle.
 */
export class AircraftExhaustEffect {
  private readonly group = new THREE.Group();
  private readonly coneGeometry = new THREE.ConeGeometry(1, 1, 16, 1, false);
  private readonly coneBasePositions: Float32Array;
  private readonly outerMaterial: THREE.MeshBasicMaterial;
  private readonly middleMaterial: THREE.MeshBasicMaterial;
  private readonly coreMaterial: THREE.MeshBasicMaterial;
  private readonly haloMaterial: THREE.MeshBasicMaterial;
  private readonly light: THREE.PointLight;
  private readonly smokeGeometry = new THREE.BufferGeometry();
  private readonly smokeMaterial: THREE.ShaderMaterial;
  private readonly layers: FlameLayer[];
  private readonly smokePositions: Float32Array;
  private readonly smokeAges: Float32Array;
  private readonly smokeNozzles: Nozzle[];
  private readonly particlesPerNozzle = 64;
  private readonly smokeLifetime: number;
  private readonly smokeSpread: number;
  private readonly smokeDrift: number;
  private readonly dummy = new THREE.Object3D();
  private elapsed = 0;
  /** D6: effects quality tier (particle/layer budget), live-updated. */
  private quality: EffectsQuality = loadEffectsQuality();
  /** D6 Blender plume clones, one per nozzle, once fx-plume loads. */
  private fxPlumes: THREE.Group[] = [];
  private fxMaterials: THREE.MeshStandardMaterial[] = [];
  private disposed = false;
  private readonly onQuality = (event: Event): void => {
    const quality = (event as CustomEvent<{ quality?: EffectsQuality }>).detail?.quality;
    if (quality) this.quality = quality;
  };

  constructor(
    parent: THREE.Object3D,
    private readonly parameters: AircraftExhaustParameters,
    private readonly options: AircraftExhaustOptions = {},
  ) {
    this.group.name = 'aircraft-exhaust-effects';
    this.coneBasePositions = new Float32Array(this.coneGeometry.getAttribute('position').array as Float32Array);

    const flame = new THREE.Color(parameters.flameColor);
    const core = new THREE.Color(parameters.coreColor);
    const middle = flame.clone().lerp(core, 0.42);
    const halo = parameters.haloColor ? new THREE.Color(parameters.haloColor) : flame.clone().lerp(new THREE.Color(0xffffff), 0.2);

    const shared = {
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    } as const;
    this.haloMaterial = new THREE.MeshBasicMaterial({ ...shared, color: halo, opacity: 0 });
    this.outerMaterial = new THREE.MeshBasicMaterial({ ...shared, color: flame, opacity: 0 });
    this.middleMaterial = new THREE.MeshBasicMaterial({ ...shared, color: middle, opacity: 0 });
    this.coreMaterial = new THREE.MeshBasicMaterial({ ...shared, color: core, opacity: 0 });

    // One shared, shadowless point light per exhaust keeps the scene-light count
    // bounded even when many AI aircraft are visible at once.
    const lightPosition = parameters.nozzles.reduce(
      (sum, nozzle) => [sum[0] + nozzle[0], sum[1] + nozzle[1], sum[2] + nozzle[2]] as [number, number, number],
      [0, 0, 0] as [number, number, number],
    ).map((value) => value / parameters.nozzles.length);
    this.light = new THREE.PointLight(
      halo,
      parameters.lightIntensity ?? 3.5,
      parameters.lightRange ?? 24,
      parameters.lightDecay ?? 2,
    );
    this.light.name = 'aircraft-exhaust-light';
    this.light.position.set(lightPosition[0], lightPosition[1], lightPosition[2]);
    this.light.castShadow = false;
    this.light.visible = false;
    this.group.add(this.light);

    const makeLayer = (material: THREE.MeshBasicMaterial, lengthScale: number, widthScale: number, opacity: number): FlameLayer => {
      const mesh = new THREE.InstancedMesh(this.coneGeometry, material, parameters.nozzles.length);
      mesh.name = 'aircraft-engine-flame-layer';
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(mesh);
      return { mesh, lengthScale, widthScale, opacity };
    };

    const flameOpacity = clamp(parameters.opacity ?? 1, 0, 1);
    this.layers = [
      makeLayer(this.haloMaterial, 1.38, 1.42, 0.12 * flameOpacity),
      makeLayer(this.outerMaterial, 1.16, 1.18, 0.34 * flameOpacity),
      makeLayer(this.middleMaterial, 0.88, 0.76, 0.54 * flameOpacity),
      makeLayer(this.coreMaterial, parameters.coreLengthRatio ?? 0.57, parameters.coreWidthRatio ?? 0.34, 0.82 * flameOpacity),
    ];

    this.smokeLifetime = Math.max(3, parameters.smokeLifetimeSeconds ?? 9);
    this.smokeSpread = Math.max(0.1, parameters.smokeSpread ?? 1.8);
    this.smokeDrift = Math.max(2, parameters.smokeDriftDistance ?? 15);
    this.smokeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(parameters.smokeColor) },
        uOpacity: { value: 0 },
        uSize: { value: parameters.smokeSize ?? 24 },
      },
      vertexShader: `
        uniform float uSize;
        attribute float aAge;
        varying float vAge;
        void main() {
          vAge = aAge;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          gl_PointSize = clamp(uSize * (0.72 + aAge * 1.25) / max(0.8, -mvPosition.z * 0.035), 2.0, 48.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAge;
        void main() {
          float radius = length(gl_PointCoord - vec2(0.5));
          float softEdge = 1.0 - smoothstep(0.18, 0.5, radius);
          float fade = 1.0 - smoothstep(0.42, 1.0, vAge);
          float alpha = softEdge * fade * uOpacity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
    });

    // Dense, persistent but bounded particle pool; fixed allocation keeps frame cost predictable.
    this.smokeNozzles = parameters.nozzles.flatMap((nozzle) =>
      Array.from({ length: this.particlesPerNozzle }, () => nozzle),
    );
    this.smokePositions = new Float32Array(this.smokeNozzles.length * 3);
    this.smokeAges = new Float32Array(this.smokeNozzles.length);
    this.smokeGeometry.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    this.smokeGeometry.setAttribute('aAge', new THREE.BufferAttribute(this.smokeAges, 1));
    const smoke = new THREE.Points(this.smokeGeometry, this.smokeMaterial);
    smoke.name = 'aircraft-exhaust-smoke';
    smoke.frustumCulled = false;
    this.group.add(smoke);

    parent.add(this.group);
    if (typeof window !== 'undefined') {
      window.addEventListener('cfs:effects-quality', this.onQuality);
    }
    this.loadBlenderPlume();
  }

  /**
   * D6: swap the outer cone shells for the Blender-authored plume
   * (layered shells + mach discs, scripts/blender/effects_builders.py).
   * The procedural cones stay as the load-failure fallback and keep
   * providing the middle/core layers either way.
   */
  private loadBlenderPlume(): void {
    const entry = realisticModelFor('fx', 'fx-plume');
    if (!entry) return;
    loadSceneTemplate(entry)
      .then((template) => {
        if (this.disposed) return;
        for (let i = 0; i < this.parameters.nozzles.length; i++) {
          const clone = cloneRealisticShared(template);
          // Authored glTF: origin at nozzle exit, plume extends +Z;
          // body frame is +X forward, so rotate the plume aft (-X).
          clone.rotation.y = -Math.PI / 2;
          clone.traverse((object) => {
            const mesh = object as THREE.Mesh;
            if (!mesh.isMesh) return;
            // Keep the authored gradient texture/emissive, just make it
            // additive and runtime-faded (clone: template is shared).
            const material = (mesh.material as THREE.MeshStandardMaterial).clone();
            material.transparent = true;
            material.opacity = 0;
            material.blending = THREE.AdditiveBlending;
            material.depthWrite = false;
            material.side = THREE.DoubleSide;
            material.toneMapped = false;
            mesh.material = material;
            mesh.frustumCulled = false;
            this.fxMaterials.push(material);
          });
          clone.visible = false;
          this.group.add(clone);
          this.fxPlumes.push(clone);
        }
      })
      .catch(() => { /* procedural cones remain */ });
  }

  /**
   * Re-seat the plume after the airframe model swaps (procedural -> glTF):
   * same nozzle count, new body-frame positions.
   */
  setNozzles(nozzles: readonly (readonly [number, number, number])[]): void {
    if (nozzles.length !== this.parameters.nozzles.length) return;
    const next = nozzles.map((n) => [n[0], n[1], n[2]] as [number, number, number]);
    (this.parameters as { nozzles: [number, number, number][] }).nozzles = next;
    for (let i = 0; i < this.smokeNozzles.length; i++) {
      this.smokeNozzles[i] = next[Math.floor(i / this.particlesPerNozzle)];
    }
    const centre = next.reduce(
      (sum, n) => [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]] as [number, number, number],
      [0, 0, 0] as [number, number, number],
    ).map((value) => value / next.length);
    this.light.position.set(centre[0], centre[1], centre[2]);
  }

  update(snapshot: AircraftSnapshot, deltaSeconds: number): void {
    this.elapsed += clamp(deltaSeconds, 0, 0.1);
    const active = !snapshot.crashed && !snapshot.landed;
    const power = active ? clamp(Math.max(snapshot.power, this.options.minPower ?? 0), 0, 1) : 0;
    const threshold = this.parameters.powerThreshold;
    const intensity = smoothstep(threshold, Math.min(1, threshold + 0.48), power);
    const afterburner = active && snapshot.afterburner && power > 0.72;
    const plume = plumeParameters({
      power, afterburner,
      altitudeM: snapshot.altitude, mach: snapshot.mach, throttle: snapshot.throttle,
    });
    const preset = EFFECTS_QUALITY_PRESETS[this.quality];
    const lengthFactor = (0.34 + power * 0.66) * (0.72 + plume.lengthFactor * 0.28);
    const afterburnerFactor = afterburner ? this.parameters.afterburnerMultiplier : 1;
    const flicker = 1 + Math.sin(this.elapsed * 31) * 0.035 + Math.sin(this.elapsed * 17.3 + 1.7) * 0.022;
    const pulse = 1 - (this.parameters.pulseAmplitude ?? 0.04) + Math.sin(this.elapsed * (this.parameters.pulseRate ?? 12.5)) * (this.parameters.pulseAmplitude ?? 0.04);
    const baseLength = this.parameters.length * lengthFactor * afterburnerFactor * flicker;
    // Smoke starts at the time-averaged outer flame tip, not the flickering tip.
    const averageSmokeStart = averageFlameTipDistance(
      this.parameters.length, lengthFactor, this.parameters.afterburnerMultiplier, afterburner,
    );
    const configuredRadius = this.parameters.flameRadius ?? this.parameters.width / 2;
    const baseWidth = configuredRadius * 2 * (0.7 + power * 0.3) * (afterburner ? 1.08 : 1) * pulse
      * (0.8 + plume.widthFactor * 0.2);

    // Deform the small shared cone mesh in-place so the flame edge remains animated
    // on both WebGL and WebGPU renderers without custom renderer-specific shader hooks.
    const flamePositions = this.coneGeometry.getAttribute('position') as THREE.BufferAttribute;
    const flamePositionArray = flamePositions.array as Float32Array;
    const turbulence = clamp(this.parameters.flameTurbulence ?? 0.18, 0, 1);
    for (let i = 0; i < this.coneBasePositions.length; i += 3) {
      const x = this.coneBasePositions[i];
      const y = this.coneBasePositions[i + 1];
      const z = this.coneBasePositions[i + 2];
      const flameAxis = y + 0.5;
      const waveA = Math.sin(flameAxis * 21 - this.elapsed * 8.7 + x * 8);
      const waveB = Math.cos(flameAxis * 13 + this.elapsed * 6.1 + z * 10);
      const distortion = (waveA * 0.62 + waveB * 0.38) * turbulence;
      flamePositionArray[i] = x * (1 + distortion * 0.2) + Math.sin(flameAxis * 16 - this.elapsed * 7) * turbulence * 0.025;
      flamePositionArray[i + 1] = y;
      flamePositionArray[i + 2] = z * (1 + distortion * 0.2) + Math.cos(flameAxis * 18 - this.elapsed * 6.4) * turbulence * 0.025;
    }
    flamePositions.needsUpdate = true;

    const lightFlicker = 0.9 + Math.sin(this.elapsed * 29.0) * 0.055 + Math.sin(this.elapsed * 13.7 + 0.8) * 0.045;
    this.light.intensity = (this.parameters.lightIntensity ?? 3.5) * intensity * lightFlicker * (afterburner ? 1.25 : 1);
    this.light.visible = this.options.pointLight !== false && active && power > 0.025 && this.light.intensity > 0.01;

    for (const layer of this.layers) {
      for (let i = 0; i < this.parameters.nozzles.length; i++) {
        const nozzle = this.parameters.nozzles[i];
        const phase = this.elapsed * 19 + i * 1.37;
        const localFlicker = 1 + Math.sin(phase) * 0.025;
        const length = baseLength * layer.lengthScale * localFlicker;
        const width = baseWidth * layer.widthScale * (1 + Math.sin(phase * 0.73) * 0.018);

        this.dummy.position.set(nozzle[0] - length * 0.5, nozzle[1], nozzle[2]);
        this.dummy.rotation.set(0, 0, Math.PI / 2);
        this.dummy.scale.set(width, length, width);
        this.dummy.updateMatrix();
        layer.mesh.setMatrixAt(i, this.dummy.matrix);
      }
      layer.mesh.instanceMatrix.needsUpdate = true;
      (layer.mesh.material as THREE.MeshBasicMaterial).opacity =
        intensity * layer.opacity * (afterburner ? 1.18 : 1) * (0.55 + plume.opacity * 0.45);
    }
    // Quality tier caps how many cone shells draw (halo drops first);
    // once the Blender plume arrives it replaces halo+outer entirely.
    const fxActive = this.fxPlumes.length > 0;
    this.layers.forEach((layer, index) => {
      const fromOuter = this.layers.length - 1 - index;
      layer.mesh.visible = fromOuter < preset.plumeLayers && !(fxActive && index < 2);
    });
    // Core colour shifts orange -> blue-white with altitude/afterburner.
    this.coreMaterial.color.copy(new THREE.Color(this.parameters.coreColor))
      .lerp(new THREE.Color(0xbfe3ff), plume.coreColorMix * 0.65);
    // Drive the Blender plume clones: scale to the same length/width as
    // the cones, show only as many mach discs as the plume state calls
    // for (afterburner only), spacing stretches with Mach via length.
    if (fxActive) {
      const discsWanted = Math.min(plume.machDiscCount, preset.machDiscs);
      this.fxPlumes.forEach((clone, i) => {
        const nozzle = this.parameters.nozzles[i];
        if (!nozzle) { clone.visible = false; return; }
        clone.visible = intensity > 0.01;
        clone.position.set(nozzle[0], nozzle[1], nozzle[2]);
        // Authored plume: 4.6 m long, 0.45 m max radius, extends +Z
        // locally; scale is pre-rotation, so Z is length, X/Y width.
        const length = baseLength * 1.16;
        const widthScale = baseWidth * 0.95;
        clone.scale.set(widthScale, widthScale, length / 4.6);
        let discIndex = 0;
        clone.traverse((object) => {
          if (object.name.startsWith('mach_disc_')) {
            discIndex += 1;
            object.visible = discIndex <= discsWanted;
          }
        });
      });
      for (const material of this.fxMaterials) {
        material.opacity = intensity * 0.5 * (0.55 + plume.opacity * 0.45);
      }
    }

    const smokeEnabled = (this.parameters.smokeOpacity ?? 0.78) > 0 && this.parameters.smokeDensity > 0;
    const smokeIntensity = smokeEnabled
      ? this.parameters.smokeDensity * smoothstep(0.18, 0.72, power) * (afterburner ? 1.12 : 1)
      : 0;
    this.smokeMaterial.uniforms.uOpacity.value = clamp(smokeIntensity * (this.parameters.smokeOpacity ?? 0.78), 0, 0.78);
    for (let i = 0; i < this.smokeNozzles.length; i++) {
      const nozzle = this.smokeNozzles[i];
      const localIndex = i % this.particlesPerNozzle;
      const age = ((this.elapsed / this.smokeLifetime) + localIndex / this.particlesPerNozzle) % 1;
      const spread = age * this.smokeSpread * (0.55 + this.parameters.smokeDensity * 0.7);
      const offset = i * 3;
      this.smokeAges[i] = age;
      // Start beyond the flame tip, not inside the bright flame cone.
      this.smokePositions[offset] = nozzle[0] - averageSmokeStart - age * this.smokeDrift;
      this.smokePositions[offset + 1] = nozzle[1] + Math.sin(this.elapsed * 0.7 + i * 1.83) * spread;
      this.smokePositions[offset + 2] = nozzle[2] + Math.cos(this.elapsed * 0.63 + i * 2.11) * spread;
    }
    this.smokeGeometry.setDrawRange(
      0, Math.floor(this.smokeNozzles.length * (this.quality === 'low' ? 0.35 : this.quality === 'medium' ? 0.7 : 1)),
    );
    (this.smokeGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.smokeGeometry.getAttribute('aAge') as THREE.BufferAttribute).needsUpdate = true;
    this.group.visible = active && power > 0.025 && (intensity > 0.01 || smokeIntensity > 0.01);
  }

  dispose(): void {
    this.disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('cfs:effects-quality', this.onQuality);
    }
    for (const material of this.fxMaterials) material.dispose();
    this.group.removeFromParent();
    this.coneGeometry.dispose();
    this.smokeGeometry.dispose();
    this.haloMaterial.dispose();
    this.outerMaterial.dispose();
    this.middleMaterial.dispose();
    this.coreMaterial.dispose();
    this.smokeMaterial.dispose();
    this.light.removeFromParent();
  }
}
