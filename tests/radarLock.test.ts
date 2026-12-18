import { describe, expect, it } from 'vitest';
import {
  LOCK_QUALITY_THRESHOLD, closureRate, evaluateLock, isLockOptionalMode,
  stepLockQuality, type LockInput,
} from '../src/combat/radarLock';

const base: LockInput = {
  hasSelection: true, alive: true, friendly: false, lockRequested: true,
  rangeM: 6000, radarRangeM: 20_000, offBoresightDeg: 10, closureMps: 200,
  kind: 'air', equipmentMatches: true,
};

describe('lock quality', () => {
  it('builds to established in about a second of good geometry', () => {
    let q = 0;
    for (let i = 0; i < 30; i++) q = stepLockQuality(q, base, 1 / 30);
    expect(q).toBeGreaterThanOrEqual(LOCK_QUALITY_THRESHOLD);
    expect(evaluateLock(base, q).phase).toBe('locked');
    expect(evaluateLock(base, q).established).toBe(true);
  });

  it('does not build out of range or out of basket, and decays', () => {
    expect(stepLockQuality(0.5, { ...base, rangeM: 30_000 }, 0.1)).toBeLessThan(0.5);
    expect(stepLockQuality(0.5, { ...base, offBoresightDeg: 120 }, 0.1)).toBeLessThan(0.5);
    expect(stepLockQuality(0.5, { ...base, lockRequested: false }, 0.1)).toBe(0);
  });

  it('phases walk search → selected → acquiring → locked → lost', () => {
    expect(evaluateLock({ ...base, hasSelection: false }, 0).phase).toBe('search');
    expect(evaluateLock({ ...base, lockRequested: false }, 0).phase).toBe('selected');
    expect(evaluateLock(base, 0.4).phase).toBe('acquiring');
    expect(evaluateLock(base, 0.95).phase).toBe('locked');
    expect(evaluateLock({ ...base, alive: false }, 0.95).phase).toBe('lost');
  });

  it('advice explains range, basket, friendly and equipment mismatch', () => {
    expect(evaluateLock({ ...base, rangeM: 30_000 }, 0).advice).toContain('超出雷達範圍');
    expect(evaluateLock({ ...base, offBoresightDeg: 100 }, 0.2).advice).toContain('離軸');
    expect(evaluateLock({ ...base, friendly: true }, 0.95).advice).toContain('友軍');
    expect(evaluateLock({ ...base, equipmentMatches: false }, 0.95).advice).toContain('切換');
  });

  it('time to intercept from closure, null when opening', () => {
    expect(evaluateLock(base, 0.95).timeToInterceptSec).toBeCloseTo(30);
    expect(evaluateLock({ ...base, closureMps: -50 }, 0.95).timeToInterceptSec).toBeNull();
  });
});

describe('closureRate', () => {
  it('head-on closing is positive, tail chase slower', () => {
    expect(closureRate([0, 0, 0], [0, 0, -200], [0, 0, -6000], [0, 0, 200])).toBeCloseTo(400);
    expect(closureRate([0, 0, 0], [0, 0, -250], [0, 0, -6000], [0, 0, -200])).toBeCloseTo(50);
    expect(closureRate([0, 0, 0], [0, 0, 0], [0, 0, -6000], [0, 0, -200])).toBeCloseTo(-200);
  });
});

describe('isLockOptionalMode', () => {
  it('preserves per-missile LOBL/LOAL differences', () => {
    expect(isLockOptionalMode('ir-imaging-loal', false)).toBe(true);
    expect(isLockOptionalMode('ir-lobl', false)).toBe(false);
    expect(isLockOptionalMode('semi-active-laser', false)).toBe(false);
    expect(isLockOptionalMode('datalink-dual', false)).toBe(false);
    expect(isLockOptionalMode('datalink-dual', true)).toBe(true);
    expect(isLockOptionalMode('active-radar', false)).toBe(false);
  });
});
