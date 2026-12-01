import * as THREE from 'three';
import type { AircraftVisualComponent } from '../aircraft/builder/modularAircraft';

type Axis = 'x' | 'y' | 'z';
type Channel = 'spin' | 'pulse' | 'vibration';
export interface MissileVisualPreviewControls { spin?: number; pulse?: number; vibration?: number; }

/** Cosmetic-only animation preview for the missile appearance editor. */
export class MissileVisualController {
  private readonly bindings: Array<{
    node: THREE.Object3D;
    axis: Axis;
    channel: Channel;
    min: number;
    max: number;
    baseRotation: number;
    baseScale: number;
  }> = [];
  private controls: Required<MissileVisualPreviewControls> = { spin: 0, pulse: 0, vibration: 0 };
  private elapsed = 0;

  constructor(root: THREE.Object3D, components: AircraftVisualComponent[]) {
    const nodes = new Map<string, THREE.Object3D>();
    root.traverse((node) => {
      const id = node.userData.componentId;
      if (typeof id === 'string') nodes.set(id, node);
    });
    for (const component of components) {
      const spec = component.visualAnimation;
      const node = nodes.get(component.id);
      if (!spec || !node) continue;
      this.bindings.push({
        node, axis: spec.axis, channel: spec.channel,
        min: spec.min ?? (spec.channel === 'spin' ? -4 : 0),
        max: spec.max ?? (spec.channel === 'spin' ? 4 : spec.channel === 'pulse' ? 0.08 : 0.025),
        baseRotation: node.rotation[spec.axis],
        baseScale: node.scale[spec.axis],
      });
    }
  }

  setControls(input: MissileVisualPreviewControls): void {
    for (const channel of ['spin', 'pulse', 'vibration'] as const) {
      const value = input[channel];
      if (typeof value === 'number' && Number.isFinite(value)) this.controls[channel] = THREE.MathUtils.clamp(value, channel === 'spin' ? -1 : 0, 1);
    }
  }

  update(deltaSeconds: number): void {
    this.elapsed += Math.max(0, Math.min(deltaSeconds, 0.1));
    for (const binding of this.bindings) {
      const value = this.controls[binding.channel];
      if (binding.channel === 'spin') {
        const speed = THREE.MathUtils.lerp(binding.min, binding.max, (value + 1) * 0.5);
        binding.node.rotation[binding.axis] = binding.baseRotation + this.elapsed * speed;
      } else if (binding.channel === 'pulse') {
        binding.node.scale[binding.axis] = binding.baseScale * (1 + Math.sin(this.elapsed * 4) * binding.max * value);
      } else {
        binding.node.rotation[binding.axis] = binding.baseRotation + Math.sin(this.elapsed * 24) * binding.max * value;
      }
    }
  }

  reset(): void {
    this.elapsed = 0;
    this.controls = { spin: 0, pulse: 0, vibration: 0 };
    for (const binding of this.bindings) {
      binding.node.rotation[binding.axis] = binding.baseRotation;
      binding.node.scale[binding.axis] = binding.baseScale;
    }
  }
}
