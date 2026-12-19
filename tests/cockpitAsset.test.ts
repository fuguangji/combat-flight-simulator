import { describe, expect, it } from 'vitest';
import {
  COCKPIT_NODE_NAMES, STICK_MAX_PITCH_RAD, STICK_MAX_ROLL_RAD,
  THROTTLE_TRAVEL_RAD, isProceduralCockpitMesh, stickRotation,
  throttleRotation,
} from '../src/cockpit/cockpitAsset';
import { realisticModelFor } from '../src/models/manifest';

describe('cockpit asset contract (D7)', () => {
  it('manifest carries the single lazy cockpit entry', () => {
    const entry = realisticModelFor('cockpit', 'cockpit');
    expect(entry).toEqual({
      kind: 'cockpit', id: 'cockpit', path: 'models/cockpit.gltf',
      displayLength: 2.8, maxBytes: 350_000, maxTriangles: 14_000,
    });
  });

  it('expected nodes are cockpit_* and include both hinge pivots', () => {
    expect(COCKPIT_NODE_NAMES).toContain('cockpit_stick');
    expect(COCKPIT_NODE_NAMES).toContain('cockpit_throttle');
    for (const name of COCKPIT_NODE_NAMES) {
      expect(name).toMatch(/^cockpit_[a-z_]+$/);
      // Blender nodes must never be mistaken for procedural parts.
      expect(isProceduralCockpitMesh(name)).toBe(false);
    }
    expect(new Set(COCKPIT_NODE_NAMES).size).toBe(COCKPIT_NODE_NAMES.length);
  });

  it('procedural cockpit parts match, airframe parts do not', () => {
    expect(isProceduralCockpitMesh('cockpit-floor')).toBe(true);
    expect(isProceduralCockpitMesh('cockpit-panel-body:mesh')).toBe(true);
    expect(isProceduralCockpitMesh('cockpit-control-stick:mesh')).toBe(true);
    expect(isProceduralCockpitMesh('component-cockpit-seat-base:mesh')).toBe(true);
    expect(isProceduralCockpitMesh('fuselage:mesh')).toBe(false);
    expect(isProceduralCockpitMesh('wing-left:mesh')).toBe(false);
    expect(isProceduralCockpitMesh('cockpit_stick')).toBe(false);
    expect(isProceduralCockpitMesh('')).toBe(false);
  });
});

describe('stick / throttle pivot rotations (D7, glTF local axes)', () => {
  // Local axes: X right / Y up / Z backward; grip above pivot at +Y.
  it('pull tips the grip toward the pilot (+Z): positive X rotation', () => {
    expect(stickRotation(1, 0).x).toBeCloseTo(STICK_MAX_PITCH_RAD);
    expect(stickRotation(-1, 0).x).toBeCloseTo(-STICK_MAX_PITCH_RAD);
    expect(stickRotation(0, 0)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('roll right tips the grip toward +X: negative Z rotation', () => {
    expect(stickRotation(0, 1).z).toBeCloseTo(-STICK_MAX_ROLL_RAD);
    expect(stickRotation(0, -1).z).toBeCloseTo(STICK_MAX_ROLL_RAD);
    expect(stickRotation(0.5, -0.5).x).toBeCloseTo(STICK_MAX_PITCH_RAD / 2);
    expect(stickRotation(0.5, -0.5).z).toBeCloseTo(STICK_MAX_ROLL_RAD / 2);
  });

  it('throttle 0 is aft (+X rotation), 1 is full forward, 0.5 centred', () => {
    expect(throttleRotation(0).x).toBeCloseTo(THROTTLE_TRAVEL_RAD / 2);
    expect(throttleRotation(1).x).toBeCloseTo(-THROTTLE_TRAVEL_RAD / 2);
    expect(throttleRotation(0.5)).toEqual({ x: 0, y: 0, z: 0 });
    expect(throttleRotation(0.25).x).toBeGreaterThan(0);
    expect(throttleRotation(0.75).x).toBeLessThan(0);
  });

  it('inputs clamp and non-finite values neutralise', () => {
    expect(stickRotation(5, -5).x).toBeCloseTo(STICK_MAX_PITCH_RAD);
    expect(stickRotation(5, -5).z).toBeCloseTo(STICK_MAX_ROLL_RAD);
    const neutral = stickRotation(Number.NaN, Number.POSITIVE_INFINITY);
    expect(neutral.x).toBe(0);
    expect(neutral.z).toBeCloseTo(0);
    expect(throttleRotation(-2).x).toBeCloseTo(THROTTLE_TRAVEL_RAD / 2);
    expect(throttleRotation(3).x).toBeCloseTo(-THROTTLE_TRAVEL_RAD / 2);
    expect(throttleRotation(Number.NaN).x).toBeCloseTo(THROTTLE_TRAVEL_RAD / 2);
  });
});
