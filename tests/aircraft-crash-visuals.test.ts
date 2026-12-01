import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AircraftCrashEffect } from '../src/rendering/aircraftCrash';

describe('aircraft crash visuals', () => {
  it('detaches authored exterior components and restores them on reset', () => {
    const scene = new THREE.Scene();
    const aircraft = new THREE.Group();
    aircraft.position.set(120, 3400, -560);
    const wing = new THREE.Group();
    wing.name = 'wing-fragment';
    wing.userData.componentId = 'component-left-wing';
    wing.add(new THREE.Mesh(new THREE.BoxGeometry(2, 0.2, 1), new THREE.MeshBasicMaterial()));
    aircraft.add(wing);
    scene.add(aircraft);

    const effect = new AircraftCrashEffect(scene, aircraft);
    effect.trigger();

    expect(wing.visible).toBe(false);
    expect(scene.getObjectByName('wing-fragment:crash-fragment')).toBeDefined();
    expect(scene.getObjectByName('aircraft-crash-sparks')).toBeDefined();
    const sparkPositions = scene.getObjectByName('aircraft-crash-sparks') as THREE.Points;
    expect((sparkPositions.geometry.getAttribute('position') as THREE.BufferAttribute).getX(0)).toBeCloseTo(120);
    expect((sparkPositions.geometry.getAttribute('position') as THREE.BufferAttribute).getY(0)).toBeCloseTo(3400);

    effect.update(0.25);
    effect.reset();
    expect(wing.visible).toBe(true);
    expect(scene.getObjectByName('wing-fragment:crash-fragment')).toBeUndefined();
    effect.dispose();
  });
});
