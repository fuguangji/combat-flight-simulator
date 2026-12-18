import { describe, expect, it } from 'vitest';
import { AIRCRAFT_TRAITS, hasHelmetSight, helmetSightFor } from '../src/aircraft/traits';
import { getCannonDefinition } from '../src/combat/cannonCatalog';
import {
  angleBetweenDeg, helmetDispersionMrad, leadPointFor, lookDirectionBody,
  solveHelmetCannon, type HelmetCannonInput,
} from '../src/combat/helmetCannon';
import type { Vec3 } from '../src/core/math';

const deg = (d: number): number => (d * Math.PI) / 180;
/** Direction `d` degrees right of the nose (body frame x ahead, z right). */
const offNose = (d: number): Vec3 => [Math.cos(deg(d)), 0, Math.sin(deg(d))];

const baseInput = (partial: Partial<HelmetCannonInput> = {}): HelmetCannonInput => ({
  noseDirection: [1, 0, 0],
  lookDirection: offNose(20),
  shooterPosition: [0, 1000, 0],
  shooterVelocity: [200, 0, 0],
  muzzleVelocityMps: 1036,
  sight: helmetSightFor('accipiter-16'),
  baseDispersionMrad: 5,
  ...partial,
});

describe('helmet-sight support matrix', () => {
  it('equips 7 of the 16 airframes, 25-40 degrees, tagged 頭盔瞄準', () => {
    const supported = Object.entries(AIRCRAFT_TRAITS)
      .filter(([, t]) => t.helmetSight)
      .map(([key]) => key)
      .sort();
    expect(supported).toEqual([
      'accipiter-16', 'aquila-22', 'crotalus-21', 'pelagia-9',
      'sirocco-8', 'umbra-35', 'vespa-18',
    ]);
    for (const key of supported) {
      const sight = helmetSightFor(key)!;
      expect(sight.maxOffBoresightDeg, key).toBeGreaterThanOrEqual(20);
      expect(sight.maxOffBoresightDeg, key).toBeLessThanOrEqual(40);
      expect(sight.slewRateDegPerSec, key).toBeGreaterThan(0);
      expect(AIRCRAFT_TRAITS[key].tags, key).toContain('頭盔瞄準');
      expect(hasHelmetSight(key), key).toBe(true);
    }
    // DAS airframe gets the widest envelope; carrier fits the narrowest.
    expect(helmetSightFor('umbra-35')!.maxOffBoresightDeg).toBe(40);
    expect(helmetSightFor('vespa-18')!.maxOffBoresightDeg).toBe(25);
    expect(helmetSightFor('pelagia-9')!.maxOffBoresightDeg).toBe(25);
  });

  it('leaves strike / recon / heavy airframes unsupported', () => {
    for (const key of [
      'acantha-15', 'borealis-7', 'bastion-99', 'revenant-3', 'brontide-97',
      'foehn-4', 'pallas-s', 'noctua-12', 'helios-keep-37',
    ]) {
      expect(helmetSightFor(key), key).toBeUndefined();
      expect(hasHelmetSight(key), key).toBe(false);
      expect(AIRCRAFT_TRAITS[key].tags, key).not.toContain('頭盔瞄準');
    }
    expect(helmetSightFor('no-such-aircraft')).toBeUndefined();
  });
});

describe('envelope behaviour', () => {
  it('sight-only: aim follows the look direction inside the envelope', () => {
    const sol = solveHelmetCannon(baseInput());
    expect(sol.supported).toBe(true);
    expect(sol.inEnvelope).toBe(true);
    expect(sol.reason).toBe('sight-only');
    expect(sol.offBoresightDeg).toBeCloseTo(20, 6);
    expect(angleBetweenDeg(sol.aimDirection, offNose(20))).toBeLessThan(1e-6);
    expect(sol.leadPoint).toBeUndefined();
  });

  it('exactly at the limit is inside; just beyond falls back to the nose', () => {
    const max = helmetSightFor('accipiter-16')!.maxOffBoresightDeg; // 30
    const atLimit = solveHelmetCannon(baseInput({ lookDirection: offNose(max) }));
    expect(atLimit.inEnvelope).toBe(true);
    expect(angleBetweenDeg(atLimit.aimDirection, offNose(max))).toBeLessThan(1e-6);

    const beyond = solveHelmetCannon(baseInput({ lookDirection: offNose(max + 0.5) }));
    expect(beyond.inEnvelope).toBe(false);
    expect(beyond.reason).toBe('outside-envelope');
    expect(angleBetweenDeg(beyond.aimDirection, [1, 0, 0])).toBeLessThan(1e-9);
    // Uncorrected shot keeps the cannon's plain dispersion.
    expect(beyond.dispersionMrad).toBe(5);
  });

  it('unsupported airframe never deflects, even looking at the target', () => {
    const sol = solveHelmetCannon(baseInput({
      sight: helmetSightFor('bastion-99'),
      targetPosition: [800, 1000, 300],
      targetVelocity: [0, 0, 0],
    }));
    expect(sol.supported).toBe(false);
    expect(sol.reason).toBe('unsupported');
    expect(sol.maxOffBoresightDeg).toBe(0);
    expect(angleBetweenDeg(sol.aimDirection, [1, 0, 0])).toBeLessThan(1e-9);
    expect(sol.dispersionMrad).toBe(5);
  });

  it('looking away from a locked target does not auto-aim the gun', () => {
    const sol = solveHelmetCannon(baseInput({
      lookDirection: offNose(45), // gaze outside the 30-degree envelope
      targetPosition: [800, 1000, 100], // target itself well inside
      targetVelocity: [0, 0, 0],
    }));
    expect(sol.inEnvelope).toBe(false);
    expect(sol.reason).toBe('outside-envelope');
    expect(angleBetweenDeg(sol.aimDirection, [1, 0, 0])).toBeLessThan(1e-9);
    expect(sol.leadPoint).toBeDefined(); // still reported for the HUD diamond
  });

  it('a lead point beyond the limit is unreachable even with the gaze inside', () => {
    // Target crossing fast to the right: gaze on it at 25 degrees, but the
    // lead point sits beyond the 30-degree deflection limit.
    const target: Vec3 = [600, 1000, 600 * Math.tan(deg(25))];
    const sol = solveHelmetCannon(baseInput({
      lookDirection: offNose(25),
      targetPosition: target,
      targetVelocity: [0, 0, 320],
    }));
    expect(sol.offBoresightDeg).toBeLessThanOrEqual(30);
    expect(sol.desiredOffBoresightDeg).toBeGreaterThan(30);
    expect(sol.inEnvelope).toBe(false);
    expect(angleBetweenDeg(sol.aimDirection, [1, 0, 0])).toBeLessThan(1e-9);
  });

  it('degenerate input falls back safely', () => {
    const sol = solveHelmetCannon(baseInput({ lookDirection: [0, 0, 0] }));
    expect(sol.reason).toBe('invalid-input');
    expect(sol.inEnvelope).toBe(false);
    expect(angleBetweenDeg(sol.aimDirection, [1, 0, 0])).toBeLessThan(1e-9);
    expect(solveHelmetCannon(baseInput({ muzzleVelocityMps: 0 })).reason).toBe('invalid-input');
  });
});

describe('lead computation', () => {
  it('aims at the intercept point of a crossing target (projectile sim hits)', () => {
    const shooter: Vec3 = [0, 1000, 0];
    const shooterVel: Vec3 = [200, 0, 0];
    const target: Vec3 = [900, 1000, 250];
    const targetVel: Vec3 = [-60, 0, 140];
    const muzzle = getCannonDefinition('accipiter-16').muzzleVelocityMps;
    const look: Vec3 = [target[0] - shooter[0], 0, target[2] - shooter[2]];
    const sol = solveHelmetCannon(baseInput({
      lookDirection: look,
      shooterPosition: shooter,
      shooterVelocity: shooterVel,
      targetPosition: target,
      targetVelocity: targetVel,
      muzzleVelocityMps: muzzle,
    }));
    expect(sol.reason).toBe('ok');
    expect(sol.inEnvelope).toBe(true);
    expect(sol.rangeM).toBeCloseTo(Math.hypot(900, 250), 3);
    expect(sol.timeOfFlightSec).toBeGreaterThan(0.5);
    expect(sol.timeOfFlightSec).toBeLessThan(1.5);

    // Simulate the bullet exactly like the sim does (gravity, no drag term
    // is small) and check it passes through the target at time of flight.
    const t = sol.timeOfFlightSec!;
    const bullet: Vec3 = [
      shooter[0] + (shooterVel[0] + sol.aimDirection[0] * muzzle) * t,
      shooter[1] + (shooterVel[1] + sol.aimDirection[1] * muzzle) * t - 0.5 * 9.81 * t * t,
      shooter[2] + (shooterVel[2] + sol.aimDirection[2] * muzzle) * t,
    ];
    const targetAtT: Vec3 = [
      target[0] + targetVel[0] * t,
      target[1] + targetVel[1] * t,
      target[2] + targetVel[2] * t,
    ];
    const miss = Math.hypot(
      bullet[0] - targetAtT[0], bullet[1] - targetAtT[1], bullet[2] - targetAtT[2],
    );
    expect(miss).toBeLessThan(2); // metres; contact radius in the sim is 18
    // Lead point is ahead of the target's current position, along its motion.
    expect(sol.leadPoint![2]).toBeGreaterThan(target[2]);
    expect(sol.leadPoint).toEqual(targetAtT.map((c) => expect.closeTo(c, 6)));
  });

  it('stationary target: lead point is the target, aim raised for drop', () => {
    const lead = leadPointFor({
      shooterPosition: [0, 1000, 0],
      targetPosition: [1000, 1000, 0],
      muzzleVelocityMps: 1000,
    })!;
    expect(lead.leadPoint).toEqual([1000, 1000, 0]);
    expect(lead.aimPoint[1]).toBeGreaterThan(1000);
    expect(lead.timeOfFlightSec).toBeCloseTo(1, 2);
    const noGravity = leadPointFor({
      shooterPosition: [0, 1000, 0],
      targetPosition: [1000, 1000, 0],
      muzzleVelocityMps: 1000,
      gravityMps2: 0,
    })!;
    expect(noGravity.aimPoint).toEqual([1000, 1000, 0]);
    expect(noGravity.timeOfFlightSec).toBeCloseTo(1, 9);
  });

  it('look direction conversion matches the camera convention', () => {
    expect(lookDirectionBody(0, 0)).toEqual([1, 0, 0]);
    const right = lookDirectionBody(deg(90), 0);
    expect(right[0]).toBeCloseTo(0, 9);
    expect(right[2]).toBeCloseTo(1, 9); // yaw + = look right (z right)
    const up = lookDirectionBody(0, deg(90));
    expect(up[1]).toBeCloseTo(1, 9); // pitch + = look up
    expect(angleBetweenDeg([1, 0, 0], lookDirectionBody(deg(20), deg(10))))
      .toBeCloseTo(Math.acos(Math.cos(deg(20)) * Math.cos(deg(10))) * 180 / Math.PI, 6);
  });
});

describe('dispersion model', () => {
  const disp = (off: number, range: number, extra = 0): number => helmetDispersionMrad({
    baseDispersionMrad: 5,
    offBoresightDeg: off,
    maxOffBoresightDeg: 30,
    rangeM: range,
    extraDispersionMrad: extra,
  });

  it('grows monotonically with off-boresight angle', () => {
    const values = [0, 10, 20, 30].map((off) => disp(off, 800));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThan(values[i - 1]);
    expect(values[0]).toBeCloseTo(5, 9); // on-nose at reference range = base
    expect(values[3] / values[0]).toBeGreaterThan(2.5); // limit shot scatters hard
  });

  it('angular cone decays with range, bounded both ways', () => {
    const values = [200, 400, 800, 1600, 3200].map((r) => disp(15, r));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeLessThan(values[i - 1]);
    expect(disp(15, 50)).toBe(disp(15, 200)); // close-in floor
    expect(disp(15, 20000)).toBeGreaterThan(0); // never collapses to zero
    expect(disp(15, 20000) / disp(15, 800)).toBeCloseTo(0.65, 6);
  });

  it('sight quality factor and AI extra dispersion apply', () => {
    const umbra = solveHelmetCannon(baseInput({
      sight: helmetSightFor('umbra-35'), // dispersionFactor 0.8
      lookDirection: offNose(0),
      rangeM: 800,
    }));
    expect(umbra.dispersionMrad).toBeCloseTo(5 * 0.8, 9);
    const ai = solveHelmetCannon(baseInput({
      lookDirection: offNose(0),
      rangeM: 800,
      ai: { extraDispersionMrad: 3 },
    }));
    expect(ai.dispersionMrad).toBeCloseTo(5 + 3, 9);
  });
});

describe('slew limiting and AI limits', () => {
  it('aim slews toward a new look direction at the sight rate', () => {
    // Accipiter sight: 90 deg/s. From the nose, 0.1 s buys 9 degrees.
    const sol = solveHelmetCannon(baseInput({
      previousAimDirection: [1, 0, 0],
      dtSeconds: 0.1,
    }));
    expect(sol.slewLimited).toBe(true);
    expect(sol.reason).toBe('slew-limited');
    expect(sol.inEnvelope).toBe(true);
    expect(angleBetweenDeg([1, 0, 0], sol.aimDirection)).toBeCloseTo(9, 6);
    expect(angleBetweenDeg(sol.desiredDirection, offNose(20))).toBeLessThan(1e-6);

    // Enough time: aim settles on the desired direction.
    const settled = solveHelmetCannon(baseInput({
      previousAimDirection: [1, 0, 0],
      dtSeconds: 1,
    }));
    expect(settled.slewLimited).toBe(false);
    expect(angleBetweenDeg(settled.aimDirection, offNose(20))).toBeLessThan(1e-6);

    // No previous aim fed back: no slew limiting (stateless default).
    const snap = solveHelmetCannon(baseInput());
    expect(snap.slewLimited).toBe(false);
    expect(angleBetweenDeg(snap.aimDirection, offNose(20))).toBeLessThan(1e-6);
  });

  it('AI slew cap overrides a faster sight (reaction limit)', () => {
    const sol = solveHelmetCannon(baseInput({
      sight: helmetSightFor('umbra-35'), // 120 deg/s hardware
      lookDirection: offNose(30),
      previousAimDirection: [1, 0, 0],
      dtSeconds: 0.25,
      ai: { maxSlewRateDegPerSec: 40, extraDispersionMrad: 2 },
    }));
    expect(sol.slewLimited).toBe(true);
    expect(angleBetweenDeg([1, 0, 0], sol.aimDirection)).toBeCloseTo(10, 6); // 40 * 0.25
    const player = solveHelmetCannon(baseInput({
      sight: helmetSightFor('umbra-35'),
      lookDirection: offNose(30),
      previousAimDirection: [1, 0, 0],
      dtSeconds: 0.25,
    }));
    expect(player.slewLimited).toBe(false); // 120 * 0.25 = 30 degrees: settled
    // At the same deflection the AI's extra dispersion makes its cone wider
    // (while still slewing, its smaller deflection scatters less instead).
    const aiSettled = solveHelmetCannon(baseInput({
      sight: helmetSightFor('umbra-35'),
      lookDirection: offNose(30),
      ai: { extraDispersionMrad: 2 },
    }));
    expect(aiSettled.dispersionMrad).toBeCloseTo(player.dispersionMrad + 2, 9);
  });
});
