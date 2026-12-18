import { describe, expect, it } from 'vitest';
import weaponCatalog from '../src/combat/weapons.json';

const expectedIds = [
  'stellarine17',
  'bolide88',
  'emberfall09',
  'maelstrom33',
  'thornsting05',
  'stormlance66',
  'astraea01',
  'rimefang12',
  'anvilfall20',
  'emberwing54',
];

describe('original ten-item equipment catalog', () => {
  it('preserves all ten original entries in their intended order', () => {
    expect(weaponCatalog.map((item) => item.id)).toEqual(expectedIds);
    expect(new Set(weaponCatalog.map((item) => item.id)).size).toBe(10);
  });

  it('contains the game presentation fields required by loadout and HUD', () => {
    expect(weaponCatalog).toHaveLength(10);
    for (const item of weaponCatalog) {
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.category.length).toBeGreaterThan(0);
      expect(item.role.length).toBeGreaterThan(0);
      expect(item.description.length).toBeGreaterThan(0);
      expect(item.color).toMatch(/^#[0-9a-f]{6}$/i);
      expect(item.capacity).toBeGreaterThan(0);
      expect(item.cooldown).toBeGreaterThan(0);
      expect(item.life).toBeGreaterThan(0);
    }
  });
});

describe('2026-12-18 missile spec table', () => {
  it('every missile carries guidance, range, warhead and seeker data', () => {
    for (const item of weaponCatalog) {
      const w = item as typeof item & Record<string, unknown>;
      expect(typeof w.guidance, item.id).toBe('string');
      expect(typeof w.seeker, item.id).toBe('string');
      expect(w.massKg as number, item.id).toBeGreaterThan(0);
      expect(w.warheadKg as number, item.id).toBeGreaterThan(0);
      expect(w.maxRangeKm as number, item.id).toBeGreaterThan(w.minRangeKm as number);
      expect(w.maxMach as number, item.id).toBeGreaterThan(0);
      expect(w.maxG as number, item.id).toBeGreaterThan(0);
      expect(w.lengthM as number, item.id).toBeGreaterThan(0);
      expect(w.diameterMm as number, item.id).toBeGreaterThan(0);
      expect(w.countermeasureResistance as number, item.id).toBeGreaterThanOrEqual(0);
      expect(w.countermeasureResistance as number, item.id).toBeLessThanOrEqual(1);
    }
  });
});
