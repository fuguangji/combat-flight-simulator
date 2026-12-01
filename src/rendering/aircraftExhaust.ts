import * as THREE from 'three';
import type { AircraftExhaustParameters } from '../aircraft/registry';
import type { AircraftSnapshot } from '../physics/stateLayout';

type Nozzle = AircraftExhaustParameters['nozzles'][number];
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Lightweight, data-driven exhaust. Geometry is allocated once; only transforms and a fixed smoke buffer update per frame. */
export class AircraftExhaustEffect {
  private readonly group = new THREE.Group();
  private readonly coneGeometry = new THREE.ConeGeometry(1, 1, 10, 1, false);
  private readonly outerMaterial: THREE.MeshBasicMaterial;
  private readonly coreMaterial: THREE.MeshBasicMaterial;
  private readonly smokeGeometry = new THREE.BufferGeometry();
  private readonly smokeMaterial: THREE.PointsMaterial;
  private readonly flames: Array<{ outer: THREE.Mesh; core: THREE.Mesh }> = [];
  private readonly smokePositions: Float32Array;
  private readonly smokeNozzles: Nozzle[];
  private elapsed = 0;

  constructor(parent: THREE.Object3D, private readonly parameters: AircraftExhaustParameters) {
    this.group.name = 'aircraft-exhaust-effects';
    this.outerMaterial = new THREE.MeshBasicMaterial({
      color: parameters.flameColor, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    });
    this.coreMaterial = new THREE.MeshBasicMaterial({
      color: parameters.coreColor, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    });
    this.smokeMaterial = new THREE.PointsMaterial({
      color: parameters.smokeColor, size: 0.24 + parameters.smokeDensity * 0.18,
      sizeAttenuation: true, transparent: true, opacity: 0, depthWrite: false, toneMapped: false,
    });

    for (const nozzle of parameters.nozzles) {
      const mount = new THREE.Group();
      mount.position.set(...nozzle);
      mount.name = 'exhaust-nozzle';
      this.group.add(mount);
      const outer = new THREE.Mesh(this.coneGeometry, this.outerMaterial);
      outer.rotation.z = Math.PI / 2;
      outer.frustumCulled = false;
      mount.add(outer);
      const core = new THREE.Mesh(this.coneGeometry, this.coreMaterial);
      core.rotation.z = Math.PI / 2;
      core.frustumCulled = false;
      mount.add(core);
      this.flames.push({ outer, core });
    }

    const particlesPerNozzle = 8;
    this.smokeNozzles = parameters.nozzles.flatMap((nozzle) => Array.from({ length: particlesPerNozzle }, () => nozzle));
    this.smokePositions = new Float32Array(this.smokeNozzles.length * 3);
    this.smokeGeometry.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    const smoke = new THREE.Points(this.smokeGeometry, this.smokeMaterial);
    smoke.name = 'exhaust-smoke';
    smoke.frustumCulled = false;
    this.group.add(smoke);
    parent.add(this.group);
  }

  update(snapshot: AircraftSnapshot, deltaSeconds: number): void {
    this.elapsed += clamp(deltaSeconds, 0, 0.1);
    const active = !snapshot.crashed && !snapshot.landed;
    const power = active ? clamp(snapshot.power, 0, 1) : 0;
    const threshold = this.parameters.powerThreshold;
    const intensity = smoothstep(threshold, Math.min(1, threshold + 0.48), power);
    const afterburner = active && snapshot.afterburner && power > 0.72;
    const lengthFactor = 0.34 + power * 0.66;
    const afterburnerFactor = afterburner ? this.parameters.afterburnerMultiplier : 1;

    for (const flame of this.flames) {
      const length = this.parameters.length * lengthFactor * afterburnerFactor;
      const width = this.parameters.width * (0.7 + power * 0.3) * (afterburner ? 1.08 : 1);
      flame.outer.position.x = -length * 0.5;
      flame.outer.scale.set(width, length, width);
      flame.core.position.x = -length * 0.34;
      flame.core.scale.set(width * 0.43, length * 0.68, width * 0.43);
    }
    this.outerMaterial.opacity = intensity * (afterburner ? 0.86 : 0.48);
    this.coreMaterial.opacity = intensity * (afterburner ? 0.96 : 0.58);

    const smokeIntensity = this.parameters.smokeDensity * smoothstep(0.32, 0.86, power) * (afterburner ? 1.12 : 1);
    this.smokeMaterial.opacity = clamp(smokeIntensity * 0.48, 0, 0.48);
    const particlesPerNozzle = 8;
    for (let i = 0; i < this.smokeNozzles.length; i++) {
      const nozzle = this.smokeNozzles[i];
      const localIndex = i % particlesPerNozzle;
      const age = (this.elapsed * 0.62 + localIndex / particlesPerNozzle) % 1;
      const spread = age * (0.035 + this.parameters.smokeDensity * 0.16);
      const offset = i * 3;
      this.smokePositions[offset] = nozzle[0] - 0.18 - age * (0.9 + power * 1.15);
      this.smokePositions[offset + 1] = nozzle[1] + Math.sin(this.elapsed * 1.7 + i * 1.83) * spread;
      this.smokePositions[offset + 2] = nozzle[2] + Math.cos(this.elapsed * 1.43 + i * 2.11) * spread;
    }
    (this.smokeGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.group.visible = active && power > 0.025 && (intensity > 0.01 || smokeIntensity > 0.01);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.coneGeometry.dispose();
    this.smokeGeometry.dispose();
    this.outerMaterial.dispose();
    this.coreMaterial.dispose();
    this.smokeMaterial.dispose();
  }
}
