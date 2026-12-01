import * as THREE from 'three';

interface DetachedPart {
  object: THREE.Object3D;
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  materials: Array<{ material: THREE.Material; opacity: number }>;
}

const DETACH_TOKENS = ['wing', 'fin', 'tail', 'canopy', 'nose', 'engine', 'rear-fairing', 'stabilizer'];
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const smoothstep = (a: number, b: number, value: number): number => {
  const t = clamp01((value - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * A cockpit-view aircraft breakup effect. It only clones and animates authored
 * visual components; it never changes the flight model, collision state or controls.
 */
export class AircraftCrashEffect {
  private readonly detached: DetachedPart[] = [];
  private readonly sparksGeometry = new THREE.BufferGeometry();
  private readonly smokeGeometry = new THREE.BufferGeometry();
  private readonly sparksMaterial = new THREE.PointsMaterial({
    color: 0xffbd72, size: 3.8, transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
  });
  private readonly smokeMaterial = new THREE.PointsMaterial({
    color: 0x555b60, size: 15, transparent: true, opacity: 0,
    depthWrite: false, sizeAttenuation: true,
  });
  private readonly sparks: THREE.Points;
  private readonly smoke: THREE.Points;
  private readonly flash: THREE.Mesh;
  private readonly sparkPositions: Float32Array;
  private readonly sparkVelocities: THREE.Vector3[] = [];
  private readonly smokePositions: Float32Array;
  private readonly smokeVelocities: THREE.Vector3[] = [];
  private elapsed = 0;
  private active = false;
  private readonly originals: THREE.Object3D[] = [];

  constructor(private readonly scene: THREE.Object3D, private readonly aircraft: THREE.Object3D) {
    const sparkCount = 48;
    const smokeCount = 36;
    this.sparkPositions = new Float32Array(sparkCount * 3);
    this.smokePositions = new Float32Array(smokeCount * 3);
    this.sparksGeometry.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.smokeGeometry.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    this.sparks = new THREE.Points(this.sparksGeometry, this.sparksMaterial);
    this.smoke = new THREE.Points(this.smokeGeometry, this.smokeMaterial);
    this.sparks.name = 'aircraft-crash-sparks';
    this.smoke.name = 'aircraft-crash-smoke';
    this.scene.add(this.sparks, this.smoke);

    this.flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffa34a, transparent: true, opacity: 0, depthWrite: false }),
    );
    this.flash.name = 'aircraft-crash-flash';
    this.scene.add(this.flash);
  }

  trigger(): void {
    if (this.active) return;
    this.reset();
    this.active = true;
    this.elapsed = 0;
    this.aircraft.updateMatrixWorld(true);
    const crashOrigin = this.aircraft.getWorldPosition(new THREE.Vector3());

    const candidates: THREE.Object3D[] = [];
    this.aircraft.traverse((node) => {
      const id = node.userData.componentId;
      if (typeof id !== 'string' || !DETACH_TOKENS.some((token) => id.toLowerCase().includes(token))) return;
      if (!candidates.some((parent) => {
        let ancestor = node.parent;
        while (ancestor) {
          if (ancestor === parent) return true;
          ancestor = ancestor.parent;
        }
        return false;
      })) candidates.push(node);
    });

    for (const original of candidates) {
      const fragment = original.clone(true);
      fragment.name = original.name ? `${original.name}:crash-fragment` : 'aircraft-crash-fragment';
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      original.matrixWorld.decompose(position, quaternion, scale);
      fragment.position.copy(position);
      fragment.quaternion.copy(quaternion);
      fragment.scale.copy(scale);
      fragment.matrixAutoUpdate = true;

      const materials: DetachedPart['materials'] = [];
      fragment.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (!mesh.isMesh) return;
        const cloneMaterial = (material: THREE.Material): THREE.Material => {
          const copy = material.clone();
          const transparent = copy as THREE.Material & { opacity?: number; transparent?: boolean; depthWrite?: boolean };
          const opacity = typeof transparent.opacity === 'number' ? transparent.opacity : 1;
          transparent.transparent = true;
          transparent.depthWrite = false;
          materials.push({ material: copy, opacity });
          return copy;
        };
        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map(cloneMaterial)
          : cloneMaterial(mesh.material);
      });

      const direction = position.clone().normalize();
      if (direction.lengthSq() < 1e-5) direction.set(Math.random() - 0.5, 0.2, Math.random() - 0.5);
      direction.add(new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5)).normalize();
      this.scene.add(fragment);
      this.detached.push({
        object: fragment,
        velocity: direction.multiplyScalar(5 + Math.random() * 9),
        angularVelocity: new THREE.Vector3(
          (Math.random() - 0.5) * 3.2,
          (Math.random() - 0.5) * 3.2,
          (Math.random() - 0.5) * 3.2,
        ),
        materials,
      });
      original.visible = false;
      this.originals.push(original);
    }

    for (let i = 0; i < this.sparkVelocities.length; i++) this.sparkVelocities[i].set(0, 0, 0);
    for (let i = 0; i < this.smokeVelocities.length; i++) this.smokeVelocities[i].set(0, 0, 0);
    for (let i = 0; i < this.sparkPositions.length / 3; i++) {
      const offset = i * 3;
      this.sparkPositions[offset] = crashOrigin.x;
      this.sparkPositions[offset + 1] = crashOrigin.y;
      this.sparkPositions[offset + 2] = crashOrigin.z;
    }
    for (let i = 0; i < this.smokePositions.length / 3; i++) {
      const offset = i * 3;
      this.smokePositions[offset] = crashOrigin.x;
      this.smokePositions[offset + 1] = crashOrigin.y;
      this.smokePositions[offset + 2] = crashOrigin.z;
    }

    for (let i = 0; i < this.sparkPositions.length / 3; i++) {
      const direction = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize();
      this.sparkVelocities.push(direction.multiplyScalar(8 + Math.random() * 18));
    }
    for (let i = 0; i < this.smokePositions.length / 3; i++) {
      this.smokeVelocities.push(new THREE.Vector3(
        (Math.random() - 0.5) * 1.8,
        1.5 + Math.random() * 2.8,
        (Math.random() - 0.5) * 1.8,
      ));
    }
    this.flash.position.copy(crashOrigin);
    this.flash.scale.setScalar(1);
    this.flash.visible = true;
    this.sparks.visible = true;
    this.smoke.visible = true;
    this.sparksMaterial.opacity = 1;
    this.smokeMaterial.opacity = 0.72;
  }

  update(deltaSeconds: number): void {
    if (!this.active) return;
    const dt = Math.max(0, Math.min(deltaSeconds, 0.1));
    this.elapsed += dt;
    const t = this.elapsed;

    for (const part of this.detached) {
      part.velocity.y -= 3.8 * dt;
      part.object.position.addScaledVector(part.velocity, dt);
      part.object.rotation.x += part.angularVelocity.x * dt;
      part.object.rotation.y += part.angularVelocity.y * dt;
      part.object.rotation.z += part.angularVelocity.z * dt;
      const fade = 1 - smoothstep(1.25, 4.4, t);
      for (const entry of part.materials) {
        const material = entry.material as THREE.Material & { opacity?: number };
        if (typeof material.opacity === 'number') material.opacity = entry.opacity * fade;
      }
    }

    for (let i = 0; i < this.sparkVelocities.length; i++) {
      const velocity = this.sparkVelocities[i];
      velocity.y -= 8 * dt;
      const offset = i * 3;
      this.sparkPositions[offset] += velocity.x * dt;
      this.sparkPositions[offset + 1] += velocity.y * dt;
      this.sparkPositions[offset + 2] += velocity.z * dt;
    }
    for (let i = 0; i < this.smokeVelocities.length; i++) {
      const velocity = this.smokeVelocities[i];
      const offset = i * 3;
      this.smokePositions[offset] += velocity.x * dt;
      this.smokePositions[offset + 1] += velocity.y * dt;
      this.smokePositions[offset + 2] += velocity.z * dt;
    }
    (this.sparksGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.smokeGeometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.sparksMaterial.opacity = 1 - smoothstep(0.18, 1.25, t);
    this.smokeMaterial.opacity = 0.72 * (1 - smoothstep(1.2, 4.8, t));

    const flashMaterial = this.flash.material as THREE.MeshBasicMaterial;
    this.flash.scale.setScalar(1 + t * 8);
    flashMaterial.opacity = 0.82 * (1 - smoothstep(0.02, 0.42, t));
    if (t > 5) this.finish();
  }

  reset(): void {
    for (const original of this.originals) original.visible = true;
    this.originals.length = 0;
    this.finish();
  }

  private finish(): void {
    this.sparkVelocities.length = 0;
    this.smokeVelocities.length = 0;
    for (const part of this.detached) {
      this.scene.remove(part.object);
      for (const entry of part.materials) entry.material.dispose();
    }
    this.detached.length = 0;
    this.active = false;
    this.elapsed = 0;
    this.sparks.visible = false;
    this.smoke.visible = false;
    this.flash.visible = false;
    this.sparksMaterial.opacity = 0;
    this.smokeMaterial.opacity = 0;
    (this.flash.material as THREE.MeshBasicMaterial).opacity = 0;
  }

  dispose(): void {
    this.reset();
    this.scene.remove(this.sparks, this.smoke, this.flash);
    this.sparksGeometry.dispose();
    this.smokeGeometry.dispose();
    this.sparksMaterial.dispose();
    this.smokeMaterial.dispose();
    this.flash.geometry.dispose();
    (this.flash.material as THREE.Material).dispose();
  }
}
