import { describe, expect, it } from 'vitest';
import { getFollowWaypoint } from '../src/flight/followGuidance';

describe('non-engagement follow waypoint', () => {
  it('keeps a fixed trailing offset behind the target direction', () => {
    expect(getFollowWaypoint([1000, 2000, 3000], [100, 0, 0], 0)).toEqual([300, 2100, 3000]);
  });

  it('uses current heading when the target is stationary', () => {
    const point = getFollowWaypoint([0, 1000, 0], [0, 0, 0], 0);
    expect(point[0]).toBeCloseTo(0);
    expect(point[1]).toBe(1100);
    expect(point[2]).toBe(700);
  });
});
