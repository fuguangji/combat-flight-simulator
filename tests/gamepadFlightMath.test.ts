import { describe, expect, it, vi } from 'vitest';
import {
  GAMEPAD_BUTTONS, GamepadPoller, applyDeadzone, mapGamepadAxes, type GamepadAction,
} from '../src/ui/gamepad';
import {
  answerWithin, approachSpeedMps, fuelEnduranceMin, fuelRangeKm, glideHeightM,
  glideHeightApproxM, glideSinkMps, kmhToMs, ktToMs, missileGameRangeM,
  missileTimeOfFlightSec, msToKmh, msToKt, stallSpeedFactor, timeToCoverSec,
  turnLoadFactor, turnRadiusM, turnRateDegPerSec,
} from '../src/ui/flightMath';

describe('gamepad mapping', () => {
  it('deadzone swallows drift and rescales the rest', () => {
    expect(applyDeadzone(0.1)).toBe(0);
    expect(applyDeadzone(1)).toBe(1);
    expect(applyDeadzone(-1)).toBe(-1);
  });
  it('sticks map to pitch/roll/yaw/throttle with pull-back = nose up', () => {
    const axes = mapGamepadAxes([0.5, 1, -0.5, -1]);
    expect(axes.roll).toBeGreaterThan(0);
    expect(axes.pitch).toBeCloseTo(1);
    expect(axes.yaw).toBeLessThan(0);
    expect(axes.throttleDelta).toBeGreaterThan(0);
  });
  it('standard buttons cover fire/lock/countermeasures/pause', () => {
    expect(GAMEPAD_BUTTONS[0]).toBe('fire');
    expect(GAMEPAD_BUTTONS[3]).toBe('lock');
    expect(GAMEPAD_BUTTONS[4]).toBe('chaff');
    expect(GAMEPAD_BUTTONS[5]).toBe('flare');
    expect(GAMEPAD_BUTTONS[9]).toBe('pause');
  });

  it('disconnect while the cannon button is held synthesises its release', () => {
    const events: [GamepadAction, boolean][] = [];
    const poller = new GamepadPoller({
      onAxes: () => undefined,
      onAction: (action, pressed) => events.push([action, pressed]),
    });
    const buttons = Array.from({ length: 12 }, (_, i) => ({
      pressed: i === 2, touched: i === 2, value: i === 2 ? 1 : 0,
    }));
    const pad = { id: 'pad-1', connected: true, axes: [0, 0, 0, 0], buttons };
    vi.stubGlobal('navigator', { getGamepads: () => [pad] });
    try {
      poller.pollOnce(0.016);
      expect(events).toEqual([['cannon', true]]);
      // Cable pulled mid-hold, then reconnected with nothing pressed: the
      // consumer must see the release, or its held-state sticks and the
      // cannon resumes firing by itself.
      vi.stubGlobal('navigator', { getGamepads: () => [] });
      poller.pollOnce(0.016);
      expect(events).toEqual([['cannon', true], ['cannon', false]]);
      vi.stubGlobal('navigator', {
        getGamepads: () => [{ ...pad, buttons: buttons.map(() => ({ pressed: false, touched: false, value: 0 })) }],
      });
      poller.pollOnce(0.016);
      expect(events).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('flight math (tutorial calculations)', () => {
  it('unit conversions round-trip', () => {
    expect(msToKt(100)).toBeCloseTo(194.4, 0);
    expect(ktToMs(194)).toBeCloseTo(99.8, 0);
    expect(msToKmh(250)).toBe(900);
    expect(kmhToMs(360)).toBe(100);
  });
  it('distance / time / closure', () => {
    expect(timeToCoverSec(18_000, 250)).toBe(72);
    expect(timeToCoverSec(6000, 200)).toBe(30);
    expect(timeToCoverSec(1000, 0)).toBe(Infinity);
  });
  it('fuel endurance and range', () => {
    expect(fuelEnduranceMin(3000, 60)).toBe(50);
    expect(fuelRangeKm(3000, 60, 250)).toBe(750);
  });
  it('3 degree glide: height, 1:19 approximation, sink', () => {
    expect(glideHeightM(5000)).toBeCloseTo(262, 0);
    expect(glideHeightApproxM(5000)).toBeCloseTo(262, 0);
    expect(glideSinkMps(80)).toBeCloseTo(4.19, 1);
  });
  it('approach speed and stall in a turn', () => {
    expect(approachSpeedMps(70)).toBeCloseTo(82.6);
    expect(approachSpeedMps(100)).toBe(94);
    expect(stallSpeedFactor(20_000, 10_000)).toBeCloseTo(Math.SQRT2);
  });
  it('turn load factor, radius, rate', () => {
    expect(turnLoadFactor(60)).toBeCloseTo(2);
    expect(turnLoadFactor(0)).toBe(1);
    expect(turnRadiusM(200, 45)).toBeCloseTo(4077, -1);
    expect(turnRateDegPerSec(200, 45)).toBeGreaterThan(2);
  });
  it('missile spec range scales 1 km = 100 m in game', () => {
    expect(missileGameRangeM(110)).toBe(11_000);
    expect(missileTimeOfFlightSec(missileGameRangeM(110), 800)).toBeCloseTo(13.75);
  });
  it('quiz answers accept a tolerance band', () => {
    expect(answerWithin(100, 100)).toBe(true);
    expect(answerWithin(105, 100)).toBe(true);
    expect(answerWithin(120, 100)).toBe(false);
    expect(answerWithin(Number.NaN, 100)).toBe(false);
  });
});
