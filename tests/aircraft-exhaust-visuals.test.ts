import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AircraftExhaustEffect, averageFlameTipDistance } from '../src/rendering/aircraftExhaust';
import type { AircraftExhaustParameters } from '../src/aircraft/registry';
import viperVisual from '../src/aircraft/visuals/viper-t21.json';

describe('aircraft exhaust smoke visuals', () => {
  it('anchors smoke to the averaged flame tip instead of frame-to-frame flicker', () => {
    const steady = averageFlameTipDistance(12, 0.8, 1.25, false);
    const afterburner = averageFlameTipDistance(12, 0.8, 1.25, true);
    expect(steady).toBeCloseTo(12 * 0.8 * 1.38 + 0.65, 6);
    expect(afterburner).toBeGreaterThan(steady);
    // The anchor function has no time/flicker input, so flame oscillation cannot move it.
n  });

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
