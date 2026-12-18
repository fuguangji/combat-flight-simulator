import { describe, expect, it } from 'vitest';
import weaponCatalog from '../src/combat/weapons.json';
import {
  decoyKindFor, getMissileDefinition, isTrainingMissile, launchRequirement,
  MAX_GAME_MISSILE_SPEED, MISSILE_CATALOG,
} from '../src/combat/missileCatalog';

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
  'sableclaw07',
  'skyreaver91',
  'glasswing14',
  'seawraith28',
  'driftwing40',
  'skylark00',
];

describe('sixteen-item equipment catalog', () => {
  it('preserves the original ten entries, then the six batch-B additions', () => {
    expect(weaponCatalog.map((item) => item.id)).toEqual(expectedIds);
    expect(new Set(weaponCatalog.map((item) => item.id)).size).toBe(16);
  });

  it('contains the game presentation fields required by loadout and HUD', () => {
    expect(weaponCatalog).toHaveLength(16);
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

describe('missile spec table', () => {
  it('every missile carries guidance, range, warhead and seeker data', () => {
    for (const item of weaponCatalog) {
      const w = item as typeof item & Record<string, unknown>;
      expect(typeof w.guidance, item.id).toBe('string');
      expect(typeof w.seeker, item.id).toBe('string');
      expect(w.massKg as number, item.id).toBeGreaterThan(0);
      // Only the inert trainer may have a zero warhead.
      expect(w.warheadKg as number, item.id).toBeGreaterThanOrEqual(0);
      expect((w.warheadKg as number) === 0, item.id).toBe(item.id === 'skylark00');
      expect(w.maxRangeKm as number, item.id).toBeGreaterThan(w.minRangeKm as number);
      expect(w.maxMach as number, item.id).toBeGreaterThan(0);
      expect(w.maxG as number, item.id).toBeGreaterThan(0);
      expect(w.lengthM as number, item.id).toBeGreaterThan(0);
      expect(w.diameterMm as number, item.id).toBeGreaterThan(0);
      expect(w.countermeasureResistance as number, item.id).toBeGreaterThanOrEqual(0);
      expect(w.countermeasureResistance as number, item.id).toBeLessThanOrEqual(1);
    }
  });

  it('spec table and flight catalog agree field by field for all 16', () => {
    expect(Object.keys(MISSILE_CATALOG)).toEqual(expectedIds);
    for (const item of weaponCatalog) {
      const def = getMissileDefinition(item.id);
      expect(def.massKg, item.id).toBe(item.massKg);
      expect(def.warheadKg, item.id).toBe(item.warheadKg);
      expect(def.seeker, item.id).toBe(item.seeker);
      expect(def.profile, item.id).toBe(item.profile);
      expect(def.maxG, item.id).toBe(item.maxG);
      expect(def.seekerFovDeg, item.id).toBe(item.seekerFovDeg);
      expect(def.countermeasureResistance, item.id).toBe(item.countermeasureResistance);
      expect(def.minRangeM, item.id).toBe(item.minRangeKm * 100);
      expect(def.maxRangeM, item.id).toBe(item.maxRangeKm * 100);
      expect(def.model.length, item.id).toBe(item.lengthM);
      expect(def.model.radius, item.id).toBeCloseTo(item.diameterMm / 2000, 2);
    }
  });

  it('every missile declares a launch requirement and a decoy correspondence', () => {
    const requirements = new Set<string>();
    for (const id of expectedIds) {
      const def = getMissileDefinition(id);
      requirements.add(launchRequirement(def));
      // Decoy correspondence follows the seeker type (defense.ts consumes
      // countermeasureResistance + seekerModel.eccm on top of this).
      const expected = {
        infrared: 'flare', radar: 'chaff', dual: 'both',
        laser: null, 'gps-ins': null, 'anti-radiation': null,
      }[def.seeker];
      expect(decoyKindFor(def.seeker), id).toBe(expected);
    }
    expect(requirements.size).toBeGreaterThanOrEqual(6);
    expect(launchRequirement(getMissileDefinition('sableclaw07'))).toBe('lock-after-launch');
    expect(launchRequirement(getMissileDefinition('skyreaver91'))).toBe('lock-or-datalink');
    expect(launchRequirement(getMissileDefinition('glasswing14'))).toBe('snapshot-lock');
    expect(launchRequirement(getMissileDefinition('seawraith28'))).toBe('coordinate');
    expect(launchRequirement(getMissileDefinition('driftwing40'))).toBe('coordinate');
    expect(launchRequirement(getMissileDefinition('skylark00'))).toBe('lock-before-launch');
    expect(isTrainingMissile('skylark00')).toBe(true);
    expect(expectedIds.filter(isTrainingMissile)).toEqual(['skylark00']);
    expect(getMissileDefinition('skylark00').damage).toBe(0);
  });
});

describe('batch-B balance guardrails', () => {
  it('no missile exceeds the game speed / g / range caps', () => {
    for (const item of weaponCatalog) {
      const def = getMissileDefinition(item.id);
      expect(def.maxSpeed, item.id).toBeLessThanOrEqual(MAX_GAME_MISSILE_SPEED);
      expect(def.maxG, item.id).toBeLessThanOrEqual(55);
      expect(item.maxRangeKm, item.id).toBeLessThanOrEqual(450);
      expect(def.flightTime, item.id).toBeGreaterThan(0);
    }
  });

  it('each new missile trades blows with its closest old counterpart', () => {
    // [new, old counterpart]: the new missile must win somewhere and lose
    // somewhere across range / speed / g / warhead / decoy resistance /
    // mass (lighter is better) — no across-the-board domination.
    const pairs: Array<[string, string]> = [
      ['sableclaw07', 'stellarine17'],
      ['skyreaver91', 'emberwing54'],
      ['glasswing14', 'emberfall09'],
      ['seawraith28', 'maelstrom33'],
      ['driftwing40', 'anvilfall20'],
      ['skylark00', 'thornsting05'],
    ];
    const dims = (id: string): number[] => {
      const def = getMissileDefinition(id);
      return [
        def.maxRangeM, def.maxSpeed, def.maxG, def.warheadKg,
        def.countermeasureResistance, -def.massKg,
      ];
    };
    for (const [next, old] of pairs) {
      const a = dims(next);
      const b = dims(old);
      expect(a.some((v, i) => v > b[i]), `${next} should beat ${old} somewhere`).toBe(true);
      expect(a.some((v, i) => v < b[i]), `${next} should lose to ${old} somewhere`).toBe(true);
    }
  });
});
