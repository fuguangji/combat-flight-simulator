import { describe, expect, it } from 'vitest';
import { CARRIER, SITE_MARKERS } from '../src/world/sites';
import {
  calculateLandingGuidance,
  createLandingApproach,
  landingAdvice,
} from '../src/navigation/landingGuidance';

const alpha = SITE_MARKERS.find((site) => site.id === 'alpha')!;
const carrier = SITE_MARKERS.find((site) => site.id === 'carrier')!;

describe('landing guidance', () => {
  it('creates reciprocal airport approaches from either side of the runway', () => {
    const north = createLandingApproach(alpha, [alpha.x, 1200, alpha.z - 20_000], 0);
    expect(north.course).toBeCloseTo(Math.PI);
    expect(north.thresholdZ).toBe(alpha.z - 1200);
    expect(north.entryZ).toBe(north.thresholdZ - 10_000);

    const south = createLandingApproach(alpha, [alpha.x, 1200, alpha.z + 20_000], 0);
    expect(south.course).toBeCloseTo(0);
    expect(south.thresholdZ).toBe(alpha.z + 1200);
    expect(south.entryZ).toBe(south.thresholdZ + 10_000);
  });

  it('accounts for carrier deck height and gives LOC, glide, heading and sink-rate cues', () => {
    const approach = createLandingApproach(carrier, [CARRIER.cx, 1500, CARRIER.cz - 12_000], 0);
    // Glide path aims 110 m past the carrier threshold (touchdown zone).
    const altitude = approach.surfaceHeight + (5000 + 110) * Math.tan(3 * Math.PI / 180) + 40;
    const state = {
      position: [CARRIER.cx + 100, altitude, approach.thresholdZ - 5000] as [number, number, number],
      heading: approach.course + 0.1,
      altitude,
      speed: 80,
      verticalSpeed: -4,
    };
    const guidance = calculateLandingGuidance(approach, state);

    expect(approach.surfaceHeight).toBe(CARRIER.deckY);
    expect(guidance.phase).toBe('FINAL');
    expect(guidance.lateralError).toBeCloseTo(-100);
    expect(guidance.glideError).toBeCloseTo(40);
    expect(guidance.headingError).toBeCloseTo(-0.1);
    expect(guidance.targetSinkRate).toBeCloseTo(-80 * Math.sin(3 * Math.PI / 180));
    expect(landingAdvice(guidance)).toContain('CORRECT RIGHT');
    expect(landingAdvice({ ...guidance, lateralError: 0 })).toContain('ABOVE GLIDE PATH');
  });

  it('an aircraft exactly on the autoland glide path is stable at decision height', () => {
    // Regression: autoland aims 300 m (airport) / 110 m (carrier) past the
    // threshold; the ILS needles must judge that same path, or a perfect
    // autoland reads ~2 dots high at DH and goes around on itself.
    for (const [site, aim, dh] of [[alpha, 300, 60], [carrier, 110, 45]] as const) {
      const approach = createLandingApproach(site, [site.x, 1500, site.z - 12_000], 0);
      const distanceAlong = dh / Math.tan(3 * Math.PI / 180) - aim;
      const altitude = approach.surfaceHeight + dh;
      const guidance = calculateLandingGuidance(approach, {
        position: [approach.thresholdX, altitude, approach.thresholdZ - distanceAlong],
        heading: approach.course,
        altitude,
        speed: 80,
        verticalSpeed: -80 * Math.sin(3 * Math.PI / 180),
      });
      expect(guidance.glideError).toBeCloseTo(0, 6);
      expect(Math.abs(guidance.ils.gsDots)).toBeLessThan(0.01);
      expect(guidance.ils.stable).toBe(true);
      expect(guidance.ils.goAroundReasons).toEqual([]);
    }
  });
});
