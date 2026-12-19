import { describe, expect, it } from 'vitest';
import { PHYSICS_KEYS, aircraftRegistry } from '../src/aircraft/registry';
import { resolveAircraftEffects } from '../src/aircraft/pods';
import { sanitizePhysicsParams } from '../src/physics/PhysicsClient';
import { isGameKeyEvent } from '../src/ui/input';

/**
 * Regression coverage for the 2026-12-19 real-device report:
 *  1. AI init rejected by WASM for supercruise airframes.
 *  2. Ctrl+Shift+R / typing in setup fields triggering game shortcuts.
 * (Runway spawn plane + idle-thrust brake are covered by the Rust test
 * `parked_on_runway_at_idle_throttle_does_not_creep` and by main.ts
 * pinning runway starts to y=0.)
 */

const idx = (key: string): number => PHYSICS_KEYS.indexOf(key);

/** The relational/range checks in wasm AircraftParams::from_slice. */
function wasmRejection(params: readonly number[]): string | null {
  if (params.length < PHYSICS_KEYS.length + 3) return 'wrong length';
  if ((params.length - PHYSICS_KEYS.length) % 3 !== 0) return 'hull not triples';
  if (params.some((v) => !Number.isFinite(v))) return 'non-finite';
  const positive = [
    'empty_mass', 'fuel_capacity', 'inertia_x', 'inertia_y', 'inertia_z',
    'wing_area', 'span', 'chord', 'max_thrust_sl', 'ab_thrust_sl',
    'spool_up', 'spool_down', 'cl_alpha', 'alpha_stall', 'actuator_tau',
    'g_limit_pos', 'max_q', 'max_mach', 'start_speed', 'hull_radius',
  ];
  for (const key of positive) if (!(params[idx(key)] > 0)) return `${key} <= 0`;
  if (params[idx('alpha_stall')] > 1) return 'alpha_stall > 1';
  if (params[idx('g_limit_neg')] >= 0) return 'g_limit_neg >= 0';
  if (params[idx('ab_thrust_sl')] < params[idx('max_thrust_sl')]) return 'ab < military thrust';
  if (params[idx('inertia_x')] * params[idx('inertia_y')] <= params[idx('ixy')] ** 2) {
    return 'inertia not positive definite';
  }
  const startThrottle = params[idx('start_throttle')];
  if (startThrottle < 0 || startThrottle > 1) return 'start_throttle out of 0..1';
  return null;
}

describe('AI aircraft parameters vs WASM validation', () => {
  it('every airframe with trait overrides passes after sanitizing', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const raw = aircraft.toPhysicsArray(
        resolveAircraftEffects(aircraft.key).physicsOverrides);
      const sanitized = sanitizePhysicsParams(raw);
      expect(wasmRejection(sanitized), aircraft.key).toBeNull();
      // Sanitizing never weakens military thrust (supercruise intent kept).
      expect(sanitized[idx('max_thrust_sl')]).toBe(raw[idx('max_thrust_sl')]);
      expect(sanitized[idx('ab_thrust_sl')])
        .toBeGreaterThanOrEqual(sanitized[idx('max_thrust_sl')]);
    }
  });

  it('supercruise boost really did push military thrust past AB (root cause)', () => {
    // aquila-22 (supercruise Mach 1.82) and sirocco-8 (1.5): milThrustFactor
    // 1.38 / 1.30 against an AB/military ratio of ~1.28 in the JSON.
    for (const key of ['aquila-22', 'sirocco-8']) {
      const aircraft = aircraftRegistry.find(key);
      expect(aircraft, key).toBeTruthy();
      const raw = aircraft!.toPhysicsArray(
        resolveAircraftEffects(key).physicsOverrides);
      expect(wasmRejection(Array.from(raw)), key).toBe('ab < military thrust');
      expect(wasmRejection(sanitizePhysicsParams(raw)), key).toBeNull();
    }
  });

  it('sanitize clamps range violations and leaves the input untouched', () => {
    const base = Array.from(aircraftRegistry.default.toPhysicsArray());
    const broken = [...base];
    broken[idx('ab_thrust_sl')] = broken[idx('max_thrust_sl')] - 1;
    broken[idx('alpha_stall')] = 1.4;
    broken[idx('g_limit_neg')] = 0;
    broken[idx('start_throttle')] = 1.7;
    const fixed = sanitizePhysicsParams(broken);
    expect(wasmRejection(fixed)).toBeNull();
    expect(broken[idx('alpha_stall')]).toBe(1.4); // copy, not in-place
  });
});

describe('isGameKeyEvent guard', () => {
  it('browser/OS chords never drive the game (Ctrl+Shift+R reload)', () => {
    expect(isGameKeyEvent({ ctrlKey: true })).toBe(false);
    expect(isGameKeyEvent({ metaKey: true })).toBe(false);
    expect(isGameKeyEvent({ altKey: true })).toBe(false);
    expect(isGameKeyEvent({ ctrlKey: true, target: { tagName: 'BODY' } })).toBe(false);
  });

  it('typing in form fields never drives the game (setup inputs/selects)', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
      expect(isGameKeyEvent({ target: { tagName } }), tagName).toBe(false);
    }
    expect(isGameKeyEvent({ target: { tagName: 'DIV', isContentEditable: true } })).toBe(false);
  });

  it('plain and Shift keys on the page still work (Shift cannon, ? help)', () => {
    expect(isGameKeyEvent({})).toBe(true);
    expect(isGameKeyEvent({ target: { tagName: 'BODY' } })).toBe(true);
    expect(isGameKeyEvent({ target: { tagName: 'BUTTON' } })).toBe(true);
    expect(isGameKeyEvent({ target: null })).toBe(true);
  });
});
