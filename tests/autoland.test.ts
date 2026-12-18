import { describe, expect, it } from 'vitest';
import {
  APPROACH_SPEED_CAP,
  approachSpeed,
  autolandAvailable,
  autolandCommand,
  createAutolandState,
  stallSpeed,
  type AutolandInput,
} from '../src/navigation/autoland';
import { aircraftRegistry } from '../src/aircraft/registry';

const base: AutolandInput = {
  distanceAlong: 9000, lateralError: 0, course: 0, height: 500, verticalSpeed: -4.3, airspeed: 85, beta: 0,
  pitch: 0.1, roll: 0, heading: 0, rates: [0, 0, 0], approachSpeed: 85, aimDistance: 300, dt: 1 / 30,
};

describe('autoland control law', () => {
  // Numbers produced by the Rust reference (wasm/physics-engine/tests/autoland.rs `golden_values`).
  const golden = [
    { in: { distanceAlong: 9000, lateralError: 300, height: 1500, verticalSpeed: -4, airspeed: 82.097503007, beta: 0.001461458, pitch: 0, roll: 0.03, heading: 0.05, rates: [0.01, -0.02, 0.03] as const, approachSpeed: 85 },
      out: { throttle: 0.516680379, pitch: -0.304632204, roll: -0.85, yaw: -0.002053645 } },
    { in: { distanceAlong: 3000, lateralError: -120, height: 300, verticalSpeed: -4, airspeed: 90.088845036, beta: -0.002219108, pitch: 0, roll: -0.05, heading: 0.02, rates: [0.01, -0.02, 0.03] as const, approachSpeed: 85 },
      out: { throttle: 0.19542843, pitch: -0.335005189, roll: 0.85, yaw: 0.007147769 } },
    { in: { distanceAlong: 200, lateralError: 10, height: 12, verticalSpeed: -4, airspeed: 80.099937578, beta: 0, pitch: 0, roll: 0, heading: -0.1, rates: [0.01, -0.02, 0.03] as const, approachSpeed: 85 },
      out: { throttle: 0.436182509, pitch: 0.191967445, roll: 0.2078, yaw: 0.0016 } },
  ];
  it('matches the Rust reference implementation', () => {
    for (const c of golden) {
      const cmd = autolandCommand(createAutolandState(), { ...base, ...c.in, rates: c.in.rates });
      expect(cmd.throttle).toBeCloseTo(c.out.throttle, 6);
      expect(cmd.pitch).toBeCloseTo(c.out.pitch, 6);
      expect(cmd.roll).toBeCloseTo(c.out.roll, 6);
      expect(cmd.yaw).toBeCloseTo(c.out.yaw, 6);
    }
  });
  it('steers back toward the centreline and pitches up when below the glide slope', () => {
    const right = autolandCommand(createAutolandState(), { ...base, lateralError: 200 });
    const left = autolandCommand(createAutolandState(), { ...base, lateralError: -200 });
    expect(right.roll).toBeLessThan(0);
    expect(left.roll).toBeGreaterThan(0);
    const low = autolandCommand(createAutolandState(), { ...base, height: 100, distanceAlong: 4000, verticalSpeed: -4.3 });
    const high = autolandCommand(createAutolandState(), { ...base, height: 400, distanceAlong: 4000, verticalSpeed: -4.3 });
    expect(low.pitch).toBeGreaterThan(high.pitch);
  });
  it('cuts the throttle just above the surface and stays within control limits', () => {
    const cmd = autolandCommand(createAutolandState(), { ...base, height: 1, distanceAlong: -200 });
    expect(cmd.throttle).toBe(0);
    const wild = autolandCommand(createAutolandState(), { ...base, lateralError: 1e6, verticalSpeed: -500 });
    for (const v of [wild.pitch, wild.roll, wild.yaw]) expect(Math.abs(v)).toBeLessThanOrEqual(0.85);
    expect(wild.throttle).toBeGreaterThanOrEqual(0);
    expect(wild.throttle).toBeLessThanOrEqual(1);
  });
});

describe('autoland availability', () => {
  it('computes stall and approach speed from the aircraft physics', () => {
    const def = aircraftRegistry.find('accipiter-16')!;
    const vs = stallSpeed(def.physics, 0.25 * Number(def.physics.fuel_capacity));
    expect(vs).toBeGreaterThan(60);
    expect(vs).toBeLessThan(80);
    expect(approachSpeed(vs)).toBeCloseTo(vs * 1.18, 6);
    expect(approachSpeed(200)).toBe(APPROACH_SPEED_CAP);
  });
  it('locks the heaviest aircraft and keeps light ones available', () => {
    const heavy = aircraftRegistry.find('noctua-12')!;
    expect(autolandAvailable(stallSpeed(heavy.physics, Number(heavy.physics.fuel_capacity)))).toBe(false);
    expect(autolandAvailable(stallSpeed(heavy.physics, 0.25 * Number(heavy.physics.fuel_capacity)))).toBe(false);
    const light = aircraftRegistry.find('accipiter-16')!;
    expect(autolandAvailable(stallSpeed(light.physics, 0.5 * Number(light.physics.fuel_capacity)))).toBe(true);
  });
});
