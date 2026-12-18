import { describe, expect, it } from 'vitest';
import type { AircraftSnapshot } from '../src/physics/stateLayout';
import { collectAiTrafficVisuals, createAiCrashVisual } from '../src/combat/aiAircraftVisuals';

const snapshot: AircraftSnapshot = {
  time: 12,
  position: [120, 3400, -560],
  orientation: [0, 0, 0, 1],
  velocity: [180, 0, -20],
  angularVelocity: [0, 0, 0],
  crashed: false,
  airspeed: 181,
  altitude: 3400,
  mach: 0.54,
  alpha: 0.03,
  beta: 0,
  loadFactor: 1,
  throttle: 0.72,
  dynamicPressure: 9000,
  stallWarning: false,
  crashKind: 0,
  crashTime: 0,
  impactTime: 99,
  warnMask: 0,
  warnLevel: 0,
  warnPrimary: -1,
  fuel: 800,
  power: 0.72,
  afterburner: false,
  gLimiting: false,
  thrust: 42000,
  gAvailable: 8,
  elevator: 0.1,
  landed: false,
  landingKind: 0,
  landingSink: 0, overspeedRatio: 0, structuralStress: 0, structuralDamage: 0, buffet: 0, thrustFactor: 1, controlFactor: 1,
};

describe('AI aircraft visual lifecycle', () => {
  it('keeps live entities and turns the last snapshot into a crash visual', () => {
    const live = [{ id: 'AI-01', aircraftKey: 'accipiter-16', snapshot }];
    const wreck = createAiCrashVisual('AI-02', 'aquila-22', snapshot, 5200);

    const visuals = collectAiTrafficVisuals(live, [wreck], 1000);
    expect(visuals.map((item) => item.id)).toEqual(['AI-01', 'AI-02']);
    expect(visuals[1].snapshot.crashed).toBe(true);
    expect(visuals[1].snapshot.position).toEqual(snapshot.position);
  });

  it('removes wreck visuals only after their animation lifetime expires', () => {
    const wreck = createAiCrashVisual('AI-02', 'aquila-22', snapshot, 5200);
    expect(collectAiTrafficVisuals([], [wreck], 5199)).toHaveLength(1);
    expect(collectAiTrafficVisuals([], [wreck], 5200)).toHaveLength(0);
  });
});
