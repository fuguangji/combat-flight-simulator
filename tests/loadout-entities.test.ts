import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AircraftEquipmentEntities } from '../src/aircraft/loadoutEntities';
import { aircraftRegistry } from '../src/aircraft/registry';
import type { AircraftSnapshot } from '../src/physics/stateLayout';

const snapshot = (position: [number, number, number], orientation: [number, number, number, number]): AircraftSnapshot => ({
  time: 1,
  position,
  orientation,
  velocity: [0, 0, 0],
  angularVelocity: [0, 0, 0],
  crashed: false,
  airspeed: 100,
  altitude: position[1],
  mach: 0.3,
  alpha: 0,
  beta: 0,
  loadFactor: 1,
  throttle: 0.5,
  dynamicPressure: 0,
  stallWarning: false,
  crashKind: 0,
  crashTime: 0,
  impactTime: 99,
  warnMask: 0,
  warnLevel: 0,
  warnPrimary: -1,
  fuel: 100,
  power: 0.5,
  afterburner: false,
  gLimiting: false,
  thrust: 0,
  gAvailable: 1,
  elevator: 0,
  landed: false,
  landingKind: 0,
  landingSink: 0, overspeedRatio: 0, structuralStress: 0, structuralDamage: 0, buffet: 0, thrustFactor: 1, controlFactor: 1,
});

describe('aircraft equipment world entities', () => {
  it('creates independent decorative emitters and configured stores with world-space collision proxies', () => {
    const definition = aircraftRegistry.default;
    const aircraftRoot = new THREE.Group();
    aircraftRoot.add(new THREE.Mesh(new THREE.BoxGeometry(16, 3, 12), new THREE.MeshBasicMaterial()));
    const entities = new AircraftEquipmentEntities(aircraftRoot);
    const mount = definition.loadout.wing.enabled ? 'wing' : 'pod';
    entities.setLoadout(definition, { id: 'stellarine17', color: '#ffc56b' }, mount, 1);

    const world = entities.getWorldEntities(snapshot([100, 200, 300], [0, 0, 0, 1]));
    expect(world.filter((entity) => entity.kind === 'decorative-emitter')).toHaveLength(2);
    expect(world.every((entity) => entity.position.every(Number.isFinite) && entity.radius > 0)).toBe(true);
    expect(world.some((entity) => entity.kind === 'fictional-store')).toBe(definition.loadout[mount].enabled);

    const target = world[0]!;
    expect(entities.intersectsWorldSphere(target.position, 0.01, snapshot([100, 200, 300], [0, 0, 0, 1]))).toContainEqual(target);
    entities.dispose();
  });

  it('rotates equipment world positions with the aircraft attitude', () => {
    const definition = aircraftRegistry.default;
    const aircraftRoot = new THREE.Group();
    aircraftRoot.add(new THREE.Mesh(new THREE.BoxGeometry(16, 3, 12), new THREE.MeshBasicMaterial()));
    const entities = new AircraftEquipmentEntities(aircraftRoot);
    entities.setLoadout(definition, { id: 'stellarine17', color: '#ffc56b' }, 'wing', 1);

    const level = entities.getWorldEntities(snapshot([0, 0, 0], [0, 0, 0, 1]));
    const turned = entities.getWorldEntities(snapshot([0, 0, 0], [0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)]));
    expect(turned[0]!.position).not.toEqual(level[0]!.position);
    entities.dispose();
  });
});
