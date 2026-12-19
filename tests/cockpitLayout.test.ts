import { describe, expect, it } from 'vitest';
import { aircraftRegistry } from '../src/aircraft/registry';
import { boxGap, boxTop, interactiveBoxes, layoutFor, screenYAt } from '../src/cockpit/layout';
import { FLIGHT_SWITCHES, STYLE_HEIGHT, SWITCH_BANK, switchDesignFor, switchTopY } from '../src/cockpit/switchDesign';

describe('cockpit layout envelope (2026-12-18 rework)', () => {
  it('keeps every interactive element below the sightline on all 16 aircraft', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const layout = layoutFor(aircraft.key);
      const top = switchTopY(switchDesignFor(aircraft.key).style);
      for (const box of interactiveBoxes(layout, FLIGHT_SWITCHES.length, top)) {
        expect(screenYAt(box.center[0], boxTop(box)), aircraft.key).toBeGreaterThanOrEqual(0.68);
      }
      // Panel top stays clear of the -10 degree pitch ladder.
      expect(screenYAt(layout.panel.center[0], boxTop(layout.panel)), aircraft.key)
        .toBeGreaterThanOrEqual(0.63);
      // Centre column stays low.
      for (const knob of layout.knobs) {
        expect(knob.center[1] + knob.radius, aircraft.key).toBeLessThanOrEqual(0.65);
      }
    }
  });

  it('keeps neighbouring elements from overlapping', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const layout = layoutFor(aircraft.key);
      const top = switchTopY(switchDesignFor(aircraft.key).style);
      const boxes = interactiveBoxes(layout, FLIGHT_SWITCHES.length, top);
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          expect(boxGap(boxes[i], boxes[j]), `${aircraft.key} ${i}/${j}`).toBeGreaterThanOrEqual(0.02);
        }
      }
    }
  });

  it('keeps the switch bank below the MFD housings and inside the panel', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const design = switchDesignFor(aircraft.key);
      expect(design.pitch, aircraft.key).toBeGreaterThanOrEqual(0.17);
      const outer = ((FLIGHT_SWITCHES.length - 1) / 2) * design.pitch + SWITCH_BANK.plateWidth / 2;
      expect(outer, aircraft.key).toBeLessThanOrEqual(SWITCH_BANK.panelHalfWidth);
      for (const style of Object.keys(STYLE_HEIGHT) as Array<keyof typeof STYLE_HEIGHT>) {
        expect(switchTopY(style), `${aircraft.key} ${style}`)
          .toBeLessThanOrEqual(SWITCH_BANK.mfdBottomY - SWITCH_BANK.clearance);
      }
    }
  });

  it('mirrors the MFDs and applies variant dial counts', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const layout = layoutFor(aircraft.key);
      expect(layout.mfdLeft.center[2]).toBeCloseTo(-layout.mfdRight.center[2]);
      expect(layout.dials.length).toBeLessThanOrEqual(3);
      expect(layout.knobs).toHaveLength(3);
    }
  });
});

describe('physical control consoles (2026-12-18 實體化)', () => {
  it('side consoles stay below the sightline and clear of the throttle travel', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const layout = layoutFor(aircraft.key);
      for (const consoleBox of [layout.consoleLeft, layout.consoleRight]) {
        expect(screenYAt(consoleBox.center[0], boxTop(consoleBox)), aircraft.key)
          .toBeGreaterThanOrEqual(0.68);
      }
      // Throttle plate sits on the right console, inside its footprint.
      expect(Math.abs(layout.throttle.center[2] - layout.consoleRight.center[2]))
        .toBeLessThan(layout.consoleRight.size[2] / 2);
      expect(boxTop(layout.consoleRight)).toBeLessThanOrEqual(layout.throttle.center[1]);
    }
  });
});

describe('MFD glass size (readability round 2)', () => {
  it('glass fills the bezel inner frame on all 16 aircraft, top edge below sightline', () => {
    for (const aircraft of aircraftRegistry.list()) {
      const layout = layoutFor(aircraft.key);
      // Housing/bezel inner frame is 0.42 x 0.30 m; glass stays inside it.
      expect(layout.mfdGlass.width, aircraft.key).toBeGreaterThanOrEqual(0.36);
      expect(layout.mfdGlass.width, aircraft.key).toBeLessThanOrEqual(0.42);
      expect(layout.mfdGlass.height, aircraft.key).toBeGreaterThanOrEqual(0.28);
      expect(layout.mfdGlass.height, aircraft.key).toBeLessThanOrEqual(0.30);
      for (const mfd of [layout.mfdLeft, layout.mfdRight]) {
        const topY = mfd.center[1] + layout.mfdGlass.height / 2;
        expect(screenYAt(layout.mfdGlass.x, topY), aircraft.key)
          .toBeGreaterThanOrEqual(0.68);
      }
    }
  });
});
