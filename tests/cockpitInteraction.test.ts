import { describe, expect, it } from 'vitest';
import { aircraftRegistry } from '../src/aircraft/registry';
import { COCKPIT_CONTROLS, COCKPIT_CONTROL_IDS } from '../src/cockpit/controls';
import {
  aimNdc, CROSSHAIR_NDC, isDrag, isTap, knobDragValue, knobStep,
  ndcFromClient, pickNearestHit, shouldSuppressClick,
} from '../src/cockpit/interaction';
import { boxGap, controlPlacements, layoutFor, proxyBoxes, screenYAt } from '../src/cockpit/layout';
import { switchDesignFor } from '../src/cockpit/switchDesign';

describe('cockpit control catalogue', () => {
  it('covers every required physical function with id/labels/action', () => {
    const required = [
      'AUTO', 'GEAR', 'CANOPY', 'WAYPOINT', 'AIRFIELD', 'APPROACH',
      'RADAR', 'RNG', 'SENS', 'AP-ALT', 'AP-HDG', 'AP-THR',
      'WPN', 'LOCK', 'FIRE', 'GUN', 'CHAFF', 'FLARE', 'TGT',
      'MFD-MAP', 'MFD-POD', 'MFD-RADAR', 'MFD-FLIGHT', 'PAGE',
      'NAV', 'ILS', 'GA',
    ];
    for (const id of required) expect(COCKPIT_CONTROL_IDS, id).toContain(id);
    expect(new Set(COCKPIT_CONTROL_IDS).size).toBe(COCKPIT_CONTROL_IDS.length);
    for (const control of COCKPIT_CONTROLS) {
      expect(control.en.length, control.id).toBeGreaterThan(0);
      expect(control.zh.length, control.id).toBeGreaterThan(0);
      expect(control.action.length, control.id).toBeGreaterThan(0);
      expect(['switch', 'knob', 'mfd-beep']).toContain(control.sound);
    }
    // Short labels the pilot asked for are what is printed on the hardware.
    const en = Object.fromEntries(COCKPIT_CONTROLS.map((c) => [c.id, c.en]));
    expect(en.WAYPOINT).toBe('WPT');
    expect(en.AIRFIELD).toBe('FIELD');
    expect(en.APPROACH).toBe('APP');
    expect(en.GA).toBe('G/A');
  });

  it('every catalogue entry has exactly one layout placement on all aircraft', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const placements = controlPlacements(layoutFor(aircraft.key), switchDesignFor(aircraft.key).pitch);
      expect(placements.map((p) => p.id).sort(), aircraft.key)
        .toEqual([...COCKPIT_CONTROL_IDS].sort());
    }
  });
});

describe('hit proxies', () => {
  it('are noticeably larger than the visible mesh and meet a size floor', () => {
    for (const aircraft of aircraftRegistry.list()) {
      for (const p of controlPlacements(layoutFor(aircraft.key), switchDesignFor(aircraft.key).pitch)) {
        // Face dimensions (the two axes the pilot aims at) are >= 5 cm…
        const face = p.orientation === 'console' || p.orientation === 'throttle'
          ? [p.proxySize[0], p.proxySize[2]]
          : [p.proxySize[1], p.proxySize[2]];
        expect(Math.min(...face), `${aircraft.key} ${p.id}`).toBeGreaterThanOrEqual(0.05);
        // …and the proxy volume dwarfs the visible mesh.
        const proxyVol = p.proxySize[0] * p.proxySize[1] * p.proxySize[2];
        const visibleVol = p.visibleSize[0] * p.visibleSize[1] * p.visibleSize[2];
        expect(proxyVol, `${aircraft.key} ${p.id}`).toBeGreaterThan(visibleVol * 1.8);
      }
    }
  });

  it('never overlap each other or the MFD glass, on any aircraft', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const boxes = proxyBoxes(layoutFor(aircraft.key), switchDesignFor(aircraft.key).pitch);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          expect(boxGap(boxes[i], boxes[j]), `${aircraft.key} ${boxes[i].id}/${boxes[j].id}`)
            .toBeGreaterThan(0);
        }
      }
    }
  });

  it('stay below the sightline keep-out and out of the centre column top', () => {
    for (const aircraft of aircraftRegistry.list()) {
      for (const p of controlPlacements(layoutFor(aircraft.key), switchDesignFor(aircraft.key).pitch)) {
        const top = p.center[1] + p.proxySize[1] / 2;
        expect(screenYAt(p.center[0], top), `${aircraft.key} ${p.id}`).toBeGreaterThanOrEqual(0.68);
        if (Math.abs(p.center[2]) < 0.2) {
          expect(top, `${aircraft.key} ${p.id}`).toBeLessThanOrEqual(0.65);
        }
      }
    }
  });
});

describe('aiming maths', () => {
  const rect = { left: 100, top: 50, width: 800, height: 600 };

  it('maps client pixels to NDC', () => {
    expect(ndcFromClient(500, 350, rect)).toEqual({ x: 0, y: 0 });
    expect(ndcFromClient(100, 50, rect)).toEqual({ x: -1, y: 1 });
    expect(ndcFromClient(900, 650, rect)).toEqual({ x: 1, y: -1 });
    expect(ndcFromClient(0, 0, { ...rect, width: 0 })).toBeNull();
  });

  it('aims at the crosshair while pointer-locked, never at frozen client coords', () => {
    // Locked: wherever the (frozen) client coords claim to be, aim is centre.
    expect(aimNdc(true, 123, 456, rect)).toEqual(CROSSHAIR_NDC);
    expect(aimNdc(true, 0, 0, rect)).toEqual({ x: 0, y: 0 });
    // Unlocked: aim follows the pointer.
    expect(aimNdc(false, 500, 350, rect)).toEqual({ x: 0, y: 0 });
    expect(aimNdc(false, 700, 200, rect)).toEqual({ x: 0.5, y: 0.5 });
  });

  it('picks the nearest hit', () => {
    const hits = [{ distance: 2, id: 'far' }, { distance: 0.5, id: 'near' }, { distance: 1, id: 'mid' }];
    expect(pickNearestHit(hits)?.id).toBe('near');
    expect(pickNearestHit([])).toBeNull();
    expect(pickNearestHit([{ distance: Number.NaN }])).toBeNull();
  });

  it('suppresses only the click that follows a cockpit activation', () => {
    expect(shouldSuppressClick(1000, 1100)).toBe(true);
    expect(shouldSuppressClick(1000, 2000)).toBe(false);
    expect(shouldSuppressClick(0, 100)).toBe(false);
  });
});

describe('tap vs drag', () => {
  it('touch: short and still is a tap, travel or time makes it a look-drag', () => {
    expect(isTap({ dx: 3, dy: 4, dtMs: 120, pointerType: 'touch' })).toBe(true);
    expect(isTap({ dx: 40, dy: 0, dtMs: 120, pointerType: 'touch' })).toBe(false);
    expect(isTap({ dx: 0, dy: 0, dtMs: 900, pointerType: 'touch' })).toBe(false);
    expect(isDrag(13, 0)).toBe(true);
    expect(isDrag(5, 5)).toBe(false);
  });

  it('mouse clicks tolerate small drift', () => {
    expect(isTap({ dx: 5, dy: 0, dtMs: 200, pointerType: 'mouse' })).toBe(true);
    expect(isTap({ dx: 30, dy: 0, dtMs: 200, pointerType: 'mouse' })).toBe(false);
  });
});

describe('knob detents', () => {
  it('steps clamp, heading wraps', () => {
    expect(knobStep(20, 1, 2, 80, 2)).toBe(22);
    expect(knobStep(80, 1, 2, 80, 2)).toBe(80);
    expect(knobStep(355, 1, 0, 359, 5, true)).toBe(0);
    expect(knobStep(0, -1, 0, 359, 5, true)).toBe(355);
  });

  it('vertical drag snaps to detents (up = increase)', () => {
    expect(knobDragValue(20, 300, 300, 2, 80, 2)).toBe(20);
    expect(knobDragValue(20, 300, 190, 2, 80, 2)).toBeGreaterThan(20);
    expect(knobDragValue(20, 300, 410, 2, 80, 2)).toBeLessThan(20);
    expect(knobDragValue(20, 300, -1000, 2, 80, 2)).toBe(80);
  });
});
