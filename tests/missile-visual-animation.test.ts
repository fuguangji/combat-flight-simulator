import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MissileVisualController } from '../src/editor/missileVisualAnimation';
import type { AircraftVisualComponent } from '../src/aircraft/builder/modularAircraft';

describe('missile appearance-only animation preview', () => {
  it('keeps the spin preview still at the neutral slider position', () => {
    const root = new THREE.Group();
    const body = new THREE.Group();
    body.userData.componentId = 'body';
    root.add(body);
    const components: AircraftVisualComponent[] = [{ id: 'body', name: '外觀主體', visualAnimation: { channel: 'spin', axis: 'x', min: -4, max: 4 } }];
    const controller = new MissileVisualController(root, components);
    controller.setControls({ spin: 0 });
    controller.update(0.1);
    expect(body.rotation.x).toBeCloseTo(0);
  });

  it('applies cosmetic pulse to the selected component scale only', () => {
    const root = new THREE.Group();
    const shell = new THREE.Group();
    shell.userData.componentId = 'shell';
    root.add(shell);
    const components: AircraftVisualComponent[] = [{ id: 'shell', name: '外殼', visualAnimation: { channel: 'pulse', axis: 'y', min: 0, max: 0.1 } }];
    const controller = new MissileVisualController(root, components);
    controller.setControls({ pulse: 1 });
    controller.update(0.1);
    expect(shell.scale.y).not.toBe(1);
    expect(shell.scale.x).toBe(1);
  });
});
