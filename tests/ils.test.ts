import { describe, expect, it } from 'vitest';
import { assessAutoland, evaluateIls, ilsDots, type IlsInput } from '../src/navigation/ils';
import { calculateLandingGuidance, createLandingApproach } from '../src/navigation/landingGuidance';
import { SITE_MARKERS } from '../src/world/sites';

const base: IlsInput = {
  distanceAlong: 5000, lateralError: 0, glideError: 0, headingError: 0,
  speed: 82, verticalSpeed: -4.3, heightAboveSurface: 262,
  phase: 'FINAL', siteKind: 'airport', approachSpeed: 82, speedLimit: 95,
};

describe('ILS dots', () => {
  it('centred on course and glide path is zero dots', () => {
    const d = ilsDots(0, 0, 5000);
    expect(d.locDots).toBe(0);
    expect(d.gsDots).toBe(0);
  });

  it('signs: right of centreline positive LOC, above glide positive G/S, clamped at 2', () => {
    expect(ilsDots(200, 100, 5000).locDots).toBeGreaterThan(0);
    expect(ilsDots(-200, -100, 5000).locDots).toBeLessThan(0);
    expect(ilsDots(0, 100, 5000).gsDots).toBeGreaterThan(0);
    expect(ilsDots(100_000, 100_000, 5000).locDots).toBe(2);
    expect(ilsDots(100_000, 100_000, 5000).gsDots).toBe(2);
  });

  it('angular deviation grows as distance closes for the same offset', () => {
    expect(Math.abs(ilsDots(100, 0, 1000).locDots))
      .toBeGreaterThan(Math.abs(ilsDots(100, 0, 8000).locDots));
  });
});

describe('evaluateIls', () => {
  it('a centred, on-speed approach is captured and stable', () => {
    const ils = evaluateIls(base);
    expect(ils.captured).toBe(true);
    expect(ils.stable).toBe(true);
    expect(ils.phase).toBe('stable');
    expect(ils.goAroundReasons).toEqual([]);
  });

  it('far off course is intercept with a correction toward the needle', () => {
    const ils = evaluateIls({ ...base, lateralError: 900 });
    expect(ils.captured).toBe(false);
    expect(ils.phase).toBe('intercept');
    expect(ils.advice).toContain('向左');
  });

  it('unstable below decision height demands a go-around', () => {
    const ils = evaluateIls({
      ...base, distanceAlong: 900, heightAboveSurface: 50, lateralError: 160, speed: 110,
    });
    expect(ils.belowDecisionHeight).toBe(true);
    expect(ils.goAroundReasons.length).toBeGreaterThan(0);
    expect(ils.advice).toContain('GO AROUND');
  });

  it('low altitude far from the runway is not judged at decision height', () => {
    const ils = evaluateIls({ ...base, distanceAlong: 9000, heightAboveSurface: 40, phase: 'FINAL' });
    expect(ils.belowDecisionHeight).toBe(false);
  });

  it('carrier decision height is lower than airport', () => {
    expect(evaluateIls({ ...base, siteKind: 'carrier' }).decisionHeightM)
      .toBeLessThan(evaluateIls(base).decisionHeightM);
  });

  it('guidance carries the same ILS state the HUD draws', () => {
    const alpha = SITE_MARKERS.find((s) => s.id === 'alpha')!;
    const approach = createLandingApproach(alpha, [alpha.x, 800, alpha.z + 9000], 0);
    const g = calculateLandingGuidance(approach, {
      position: [alpha.x + 120, approach.surfaceHeight + 262, approach.thresholdZ + 5000],
      heading: approach.course, altitude: approach.surfaceHeight + 262, speed: 82, verticalSpeed: -4.3,
    });
    expect(g.ils.locDots).toBeGreaterThan(0);
    expect(g.heightAboveSurface).toBeCloseTo(262);
  });
});

describe('assessAutoland', () => {
  const ok = {
    hasGuidance: true, ils: evaluateIls(base), distanceAlong: 5000,
    lateralError: 0, glideError: 0, speed: 82,
    stallSpeed: 70, maxStallSpeed: 80, approachSpeed: 82,
  };
  it('arms when every condition is met', () => {
    expect(assessAutoland(ok)).toEqual({ armed: true, blockers: [] });
  });
  it('explains each blocker in plain language', () => {
    expect(assessAutoland({ ...ok, hasGuidance: false, ils: null }).blockers[0]).toContain('信標');
    expect(assessAutoland({ ...ok, stallSpeed: 95 }).blockers.join()).toContain('太重');
    expect(assessAutoland({ ...ok, distanceAlong: 20_000 }).blockers.join()).toContain('太遠');
    expect(assessAutoland({ ...ok, lateralError: 4000 }).blockers.join()).toContain('中線');
    expect(assessAutoland({ ...ok, speed: 220 }).blockers.join()).toContain('速度太高');
    expect(assessAutoland({ ...ok, glideError: 1500 }).blockers.join()).toContain('下滑道');
  });
});
