import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AircraftExhaustEffect, averageFlameTipDistance } from '../src/rendering/aircraftExhaust';
import type { AircraftExhaustParameters } from '../src/aircraft/registry';
import type { AircraftSnapshot } from '../src/physics/stateLayout';
import viperVisual from '../src/aircraft/visuals/viper-t21.json';

describe('aircraft exhaust smoke visuals', () => {
  it('anchors smoke to the averaged flame tip instead of frame-to-frame flicker', () => {
    const steady = averageFlameTipDistance(12, 0.8, 1.25, false);
    const afterburner = averageFlameTipDistance(12, 0.8, 1.25, true);
    expect(steady).toBeCloseTo(12 * 0.8 * 1.38 + 0.65, 6);
    expect(afterburner).toBeGreaterThan(steady);
    // The anchor function has no time/flicker input, so flame oscillation cannot move it.
  });

  it('creates real shadowless point lights at each nozzle and scales them with engine power', () => {
    const parent = new THREE.Group();
    const parameters = {
      ...viperVisual.exhaust,
      nozzles: [[-3, 0.2, -0.4], [-3, 0.2, 0.4]],
      lightIntensity: 5,
      lightRange: 32,
      lightDecay: 2,
    } as unknown as AircraftExhaustParameters;
    const effect = new AircraftExhaustEffect(parent, parameters);
    const group = parent.getObjectByName('aircraft-exhaust-effects');
    const lights = group?.children.filter((child): child is THREE.PointLight => (child as THREE.PointLight).isPointLight) ?? [];
    expect(lights).toHaveLength(2);
    expect(lights[0].position.toArray()).toEqual([-3, 0.2, -0.4]);
    expect(lights[0].distance).toBe(32);
    expect(lights[0].decay).toBe(2);
    expect(lights[0].castShadow).toBe(false);
    effect.update({ crashed: false, landed: false, power: 0.9, afterburner: false } as AircraftSnapshot, 1 / 60);
    expect(lights[0].visible).toBe(true);
    expect(lights[0].intensity).toBeGreaterThan(0);
    effect.update({ crashed: false, landed: false, power: 0, afterburner: false } as AircraftSnapshot, 1 / 60);
    expect(lights[0].visible).toBe(false);
    effect.dispose();
  });

  it('keeps a dense, long-lived smoke trail outside the flame cone', () => {
    const parent = new THREE.Group();
    const effect = new AircraftExhaustEffect(parent, viperVisual.exhaust as unknown as AircraftExhaustParameters);
    const smoke = parent.getObjectByName('aircraft-exhaust-effects')?.getObjectByName('aircraft-exhaust-smoke') as THREE.Points;
    expect(smoke).toBeDefined();
    expect(smoke.geometry.getAttribute('position').count).toBe(128);
    expect(smoke.geometry.getAttribute('aAge').count).toBe(128);
    expect(viperVisual.exhaust.smokeColor).toBe('#555B60');
    expect(viperVisual.exhaust.smokeLifetimeSeconds).toBeGreaterThan(8);
    effect.dispose();
  });
});
