import { describe, expect, it } from 'vitest';
import {
  buildEncyclopediaEntries, compareEntries, filterEntries, launchFlow,
  podCarrierAircraftKeys,
  missileEnvelope, normalizeValue, radarPoint, seekerSector, stationDiagram,
  type EncyclopediaEntry,
} from '../src/encyclopedia/data';
import {
  barsSvg, chartDataTable, envelopeSvg, launchFlowSvg, radarChartSvg,
  seekerSvg, stationSvg,
} from '../src/encyclopedia/charts';
import { aircraftRegistry } from '../src/aircraft/registry';
import { getAircraftTraits, helmetSightFor } from '../src/aircraft/traits';
import { POD_CATALOG } from '../src/aircraft/pods';
import { stationsFor, storeStationProblem } from '../src/aircraft/loadoutSelection';
import { MISSILE_CATALOG, decoyKindFor, launchRequirement } from '../src/combat/missileCatalog';
import { CANNON_CATALOG } from '../src/combat/cannonCatalog';
import weaponCatalog from '../src/combat/weapons.json';

const entries = buildEncyclopediaEntries();
const byKind = (kind: EncyclopediaEntry['kind']): EncyclopediaEntry[] =>
  entries.filter((entry) => entry.kind === kind);
const byId = (id: string): EncyclopediaEntry => {
  const entry = entries.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`missing entry ${id}`);
  return entry;
};

const synthetic = (
  id: string, name: string, radar: [string, number][], color = '#7de7ff',
): EncyclopediaEntry => ({
  kind: 'aircraft',
  id,
  name,
  subtitle: '',
  role: '',
  color,
  searchText: `${id} ${name}`.toLowerCase(),
  badges: [{ id: 'b', label: '標籤', icon: '◆' }],
  keyStats: [{ label: '極速', value: 'Mach 2' }],
  radar: radar.map(([axisId, normalized]) => ({
    id: axisId, label: axisId, value: normalized, display: `${normalized}`, normalized,
  })),
  bars: [{
    id: 'speed', label: '極速', value: 2, display: 'Mach 2', normalized: 0.5, higherBetter: true,
  }],
  sort: { speed: 2, range: 100, mass: 1000 },
  filterTags: [],
  description: '',
  specs: [{ label: '極速', value: 'Mach 2' }],
});

describe('encyclopedia entries', () => {
  it('builds 16 aircraft + 16 missiles + 5 pods + 16 cannons with unique ids', () => {
    expect(entries).toHaveLength(53);
    expect(byKind('aircraft')).toHaveLength(16);
    expect(byKind('missile')).toHaveLength(16);
    expect(byKind('pod')).toHaveLength(5);
    expect(byKind('cannon')).toHaveLength(16);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(53);
    // Source order is preserved: registry order, weapons.json order, pod catalogue.
    expect(byKind('aircraft').map((entry) => entry.id))
      .toEqual(aircraftRegistry.list().map((definition) => definition.key));
    expect(byKind('missile').map((entry) => entry.id))
      .toEqual(weaponCatalog.map((weapon) => weapon.id));
    expect(byKind('pod').map((entry) => entry.id)).toEqual(Object.keys(POD_CATALOG));
    expect(byKind('cannon').map((entry) => entry.id))
      .toEqual(aircraftRegistry.list().map((definition) => `cannon:${definition.key}`));
  });

  it('gives every entry radar/bars/badges/keyStats/specs within bounds', () => {
    const radarLengths = { aircraft: 7, missile: 6, pod: 5, cannon: 6 } as const;
    for (const entry of entries) {
      expect(entry.radar, entry.id).toHaveLength(radarLengths[entry.kind]);
      expect(entry.bars.length, entry.id).toBeGreaterThanOrEqual(5);
      expect(entry.bars.length, entry.id).toBeLessThanOrEqual(7);
      expect(entry.badges.length, entry.id).toBeGreaterThan(0);
      expect(entry.keyStats, entry.id).toHaveLength(2);
      expect(entry.specs.length, entry.id).toBeGreaterThan(5);
      expect(entry.filterTags.length, entry.id).toBeGreaterThan(0);
      expect(entry.name.length, entry.id).toBeGreaterThan(0);
      expect(entry.description.length, entry.id).toBeGreaterThan(0);
      expect(entry.color, entry.id).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(entry.searchText, entry.id).toBe(entry.searchText.toLowerCase());
      for (const axis of [...entry.radar, ...entry.bars]) {
        expect(axis.normalized, `${entry.id}:${axis.id}`).toBeGreaterThanOrEqual(0);
        expect(axis.normalized, `${entry.id}:${axis.id}`).toBeLessThanOrEqual(1);
        expect(axis.display.length, `${entry.id}:${axis.id}`).toBeGreaterThan(0);
      }
      // Geometric badge icons only, no emoji.
      for (const badge of entry.badges) {
        expect(badge.icon, entry.id).toMatch(/^[◆▲●⬢✦◎◐⬣◇⬟★△○]$/);
      }
    }
  });

  it('derives helmet-sight (7) and stealth (2) badges from traits', () => {
    const aircraft = byKind('aircraft');
    const helmet = aircraft.filter((entry) =>
      entry.badges.some((badge) => badge.id === 'helmet-sight'));
    expect(helmet).toHaveLength(7);
    expect(helmet.map((entry) => entry.id).sort()).toEqual(
      aircraftRegistry.list()
        .filter((definition) => helmetSightFor(definition.key))
        .map((definition) => definition.key)
        .sort(),
    );
    for (const entry of helmet) {
      const badge = entry.badges.find((candidate) => candidate.id === 'helmet-sight');
      expect(badge?.label).toContain(`${helmetSightFor(entry.id)?.maxOffBoresightDeg}°`);
      expect(entry.filterTags).toContain('頭盔瞄準');
    }
    const stealth = aircraft.filter((entry) =>
      entry.badges.some((badge) => badge.id === 'stealth'));
    expect(stealth.map((entry) => entry.id).sort()).toEqual(['aquila-22', 'umbra-35']);
    // Stealth airframes top the (inverted, log-scaled) stealth axis.
    for (const entry of stealth) {
      const axis = entry.radar.find((candidate) => candidate.id === 'stealth');
      expect(axis?.normalized, entry.id).toBeGreaterThan(0.9);
    }
  });

  it('reads missile numbers from the catalogue, not a copy', () => {
    for (const weapon of weaponCatalog) {
      const entry = byId(weapon.id);
      const definition = MISSILE_CATALOG[weapon.id];
      expect(entry.name).toBe(weapon.name);
      expect(entry.color).toBe(weapon.color);
      expect(entry.sort.mass).toBe(definition.massKg);
      expect(entry.sort.speed).toBe(weapon.maxMach);
      const antiJam = entry.radar.find((axis) => axis.id === 'anti-jam');
      expect(antiJam?.value).toBeCloseTo(Math.min(
        1, definition.countermeasureResistance + definition.seekerModel.eccm,
      ));
      expect(antiJam?.normalized).toBeCloseTo(antiJam?.value ?? -1);
    }
    const training = byId('skylark00');
    expect(training.badges.some((badge) => badge.id === 'training')).toBe(true);
    expect(training.radar.find((axis) => axis.id === 'warhead')?.value).toBe(0);
    expect(training.radar.find((axis) => axis.id === 'warhead')?.normalized).toBe(0);
  });

  it('computes pod compatibility through the station rules', () => {
    for (const pod of Object.values(POD_CATALOG)) {
      const expected = aircraftRegistry.list().filter((definition) =>
        stationsFor(definition)
          .some((station) => storeStationProblem(definition, station, pod.id) === null)).length;
      const entry = byId(pod.id);
      expect(entry.radar.find((axis) => axis.id === 'compatibility')?.value, pod.id)
        .toBe(expected);
      expect(expected, pod.id).toBeGreaterThan(0);
      expect(entry.sort.mass).toBe(pod.massKg + pod.effects.fuelKg);
      expect(entry.sort.speed).toBe(0);
    }
    // The lightest pod wins the inverted lightweight axis.
    const lightest = [...byKind('pod')].sort((a, b) => a.sort.mass - b.sort.mass)[0];
    expect(lightest.radar.find((axis) => axis.id === 'lightweight')?.normalized).toBe(1);
  });

  it('names cannon entries after airframe + gun and sorts mass by caliber', () => {
    for (const definition of aircraftRegistry.list()) {
      const entry = byId(`cannon:${definition.key}`);
      const cannon = CANNON_CATALOG[definition.key];
      expect(entry.name).toContain(definition.displayName);
      expect(entry.name).toContain(cannon.name);
      expect(entry.sort.mass).toBe(cannon.caliberMm);
      expect(entry.sort.speed).toBe(cannon.muzzleVelocityMps);
      expect(entry.sort.range).toBe(cannon.muzzleVelocityMps * cannon.projectileLifeSeconds);
      const helmetBadge = entry.badges.some((badge) => badge.id === 'helmet-cannon');
      expect(helmetBadge, definition.key).toBe(Boolean(helmetSightFor(definition.key)));
    }
  });
});

describe('normalizeValue / radarPoint', () => {
  it('clamps, inverts and handles degenerate ranges', () => {
    expect(normalizeValue(5, 0, 10)).toBe(0.5);
    expect(normalizeValue(-5, 0, 10)).toBe(0);
    expect(normalizeValue(15, 0, 10)).toBe(1);
    expect(normalizeValue(2.5, 0, 10, true)).toBe(0.75);
    expect(normalizeValue(7, 7, 7)).toBe(0.5);
    expect(normalizeValue(Number.NaN, 0, 10)).toBe(0.5);
  });

  it('places axis 0 at the top and proceeds clockwise', () => {
    expect(radarPoint(100, 100, 50, 0, 4, 1)).toEqual([100, 50]);
    const [rightX, rightY] = radarPoint(100, 100, 50, 1, 4, 1);
    expect(rightX).toBeCloseTo(150);
    expect(rightY).toBeCloseTo(100);
    const [bottomX, bottomY] = radarPoint(100, 100, 50, 2, 4, 0.5);
    expect(bottomX).toBeCloseTo(100);
    expect(bottomY).toBeCloseTo(125);
    // Out-of-range values clamp onto the rim / centre.
    const [rimX, rimY] = radarPoint(0, 0, 10, 0, 4, 2);
    expect(rimX).toBeCloseTo(0);
    expect(rimY).toBeCloseTo(-10);
    expect(radarPoint(0, 0, 10, 0, 4, -1)).toEqual([0, 0]);
  });
});

describe('filterEntries', () => {
  it('filters by kind, Chinese/English query and tag', () => {
    expect(filterEntries(entries, { kind: 'missile' })).toHaveLength(16);
    expect(filterEntries(entries, { kind: 'all' })).toHaveLength(53);
    expect(filterEntries(entries, { query: '暗影' }).map((entry) => entry.id))
      .toContain('umbra-35');
    expect(filterEntries(entries, { query: 'STELLARINE' }).map((entry) => entry.id))
      .toContain('stellarine17');
    expect(filterEntries(entries, { query: '不存在的裝備xyz' })).toHaveLength(0);
    const stealth = filterEntries(entries, { kind: 'aircraft', tag: '匿蹤' });
    expect(stealth.map((entry) => entry.id).sort()).toEqual(['aquila-22', 'umbra-35']);
    expect(filterEntries(entries, { kind: 'aircraft', tag: '頭盔瞄準' })).toHaveLength(7);
    expect(filterEntries(entries, { kind: 'missile', tag: '掠海彈道' })
      .map((entry) => entry.id).sort()).toEqual(['maelstrom33', 'seawraith28']);
  });

  it('sorts by speed/range descending and mass both ways, stably', () => {
    const aircraft = filterEntries(entries, { kind: 'aircraft', sort: 'speed' });
    expect(aircraft[0].id).toBe('pallas-s');
    for (let i = 1; i < aircraft.length; i++) {
      expect(aircraft[i - 1].sort.speed).toBeGreaterThanOrEqual(aircraft[i].sort.speed);
    }
    const missilesByRange = filterEntries(entries, { kind: 'missile', sort: 'range' });
    expect(missilesByRange[0].id).toBe('astraea01');
    const massAsc = filterEntries(entries, { kind: 'missile', sort: 'mass-asc' });
    const massDesc = filterEntries(entries, { kind: 'missile', sort: 'mass-desc' });
    expect(massAsc[0].id).toBe('glasswing14');
    expect(massDesc[0].id).toBe('astraea01');
    // Name sort is alphabetical with id as the tiebreak.
    const named = filterEntries(
      [synthetic('z-id', 'Beta', []), synthetic('a-id', 'Alpha', []),
        synthetic('b-id', 'Alpha', [])],
      { sort: 'name' },
    );
    expect(named.map((entry) => entry.id)).toEqual(['a-id', 'b-id', 'z-id']);
    // No sort keeps catalogue order; input is not mutated.
    const input = byKind('pod');
    const copy = [...input];
    expect(filterEntries(input, {})).toEqual(copy);
    filterEntries(input, { sort: 'mass-desc' });
    expect(input).toEqual(copy);
  });
});

describe('filterEntries regressions (health check)', () => {
  it('multi-keyword search ANDs whitespace tokens instead of one substring', () => {
    // Neither entry contains the literal string 「匿蹤 戰機」 in order.
    const both = filterEntries(entries, { query: '匿蹤 戰機' });
    expect(both.map((entry) => entry.id).sort())
      .toEqual(['aquila-22', 'cannon:aquila-22', 'cannon:umbra-35', 'umbra-35']);
    // Token order and extra spacing do not matter; every token must match.
    expect(filterEntries(entries, { query: '  戰機   匿蹤 ' }).map((e) => e.id).sort())
      .toEqual(both.map((entry) => entry.id).sort());
    expect(filterEntries(entries, { query: '匿蹤 飛彈' })).toHaveLength(0);
    expect(filterEntries(entries, { query: '   ' })).toHaveLength(53);
  });

  it('mixed-kind numeric sorts group by kind instead of mixing units', () => {
    // Cannon speed is muzzle m/s (~1000), aircraft/missile speed is Mach
    // (~2): a raw global sort would put every cannon first.
    const bySpeed = filterEntries(entries, { kind: 'all', sort: 'speed' });
    expect(bySpeed).toHaveLength(53);
    const kindRuns = bySpeed.map((entry) => entry.kind)
      .filter((kind, i, all) => i === 0 || kind !== all[i - 1]);
    expect(kindRuns).toEqual(['aircraft', 'missile', 'pod', 'cannon']);
    for (const kind of ['aircraft', 'missile', 'pod', 'cannon'] as const) {
      const group = bySpeed.filter((entry) => entry.kind === kind);
      for (let i = 1; i < group.length; i++) {
        expect(group[i - 1].sort.speed).toBeGreaterThanOrEqual(group[i].sort.speed);
      }
    }
    // Mass: cannon caliber mm must not interleave with kg entries either.
    const byMass = filterEntries(entries, { kind: 'all', sort: 'mass-asc' });
    expect(byMass[byMass.length - 1].kind).toBe('cannon');
    const firstCannon = byMass.findIndex((entry) => entry.kind === 'cannon');
    expect(byMass.slice(firstCannon).every((entry) => entry.kind === 'cannon')).toBe(true);
    // Name sort stays global (no units involved).
    const byName = filterEntries(entries, { kind: 'all', sort: 'name' });
    expect(new Set(byName.slice(0, 10).map((entry) => entry.kind)).size).toBeGreaterThan(1);
  });

  it('pod carriers come from mount rules, not the empty whitelist', () => {
    // targeting-pod compatibleKeys is [] yet only 12/16 airframes can carry
    // it; the detail page must not claim 通用.
    expect(POD_CATALOG['targeting-pod'].compatibleKeys).toEqual([]);
    const carriers = podCarrierAircraftKeys('targeting-pod');
    expect(carriers).toHaveLength(12);
    expect(aircraftRegistry.list()).toHaveLength(16);
    const entry = byId('targeting-pod');
    const spec = entry.specs.find((row) => row.label === '相容機型');
    expect(spec?.value.startsWith('12 型：')).toBe(true);
    for (const pod of Object.values(POD_CATALOG)) {
      expect(podCarrierAircraftKeys(pod.id).length).toBeGreaterThan(0);
      expect(podCarrierAircraftKeys(pod.id).length).toBeLessThanOrEqual(16);
    }
  });
});

describe('compareEntries', () => {
  it('reports ties for identical entries and winners per axis', () => {
    const pallas = byId('pallas-s');
    expect(compareEntries(pallas, pallas).every((row) => row.winner === 'tie')).toBe(true);
    const rows = compareEntries(pallas, byId('brontide-97'));
    expect(rows).toHaveLength(7);
    expect(rows.find((row) => row.axisId === 'speed')?.winner).toBe('a');
    expect(rows.find((row) => row.axisId === 'durability')?.winner).toBe('b');
    // Gaps under 0.02 normalized are ties; larger gaps decide.
    const a = synthetic('a', 'A', [['x', 0.51], ['y', 0.9]]);
    const b = synthetic('b', 'B', [['x', 0.5], ['y', 0.2]]);
    const syntheticRows = compareEntries(a, b);
    expect(syntheticRows.find((row) => row.axisId === 'x')?.winner).toBe('tie');
    expect(syntheticRows.find((row) => row.axisId === 'y')?.winner).toBe('a');
    expect(compareEntries(b, a).find((row) => row.axisId === 'y')?.winner).toBe('b');
  });
});

describe('missile envelope / seeker / launch flow', () => {
  it('shapes each trajectory profile characteristically', () => {
    const shapes = new Map<string, ReturnType<typeof missileEnvelope>>();
    for (const weapon of weaponCatalog) {
      const envelope = missileEnvelope(weapon.id);
      expect(envelope.points.length, weapon.id).toBeGreaterThanOrEqual(9);
      expect(envelope.points[0].x).toBe(0);
      expect(envelope.points[envelope.points.length - 1].x).toBe(1);
      for (const point of envelope.points) {
        expect(point.y, weapon.id).toBeGreaterThanOrEqual(0);
        expect(point.y, weapon.id).toBeLessThanOrEqual(1);
      }
      const definition = MISSILE_CATALOG[weapon.id];
      expect(envelope.profile).toBe(definition.profile);
      expect(envelope.maxRangeKm).toBe(definition.maxRangeM / 100);
      expect(envelope.minRangeKm).toBe(definition.minRangeM / 100);
      if (!shapes.has(envelope.profile)) shapes.set(envelope.profile, envelope);
    }
    expect([...shapes.keys()].sort())
      .toEqual(['direct', 'glide', 'loft', 'sea-skim', 'top-attack']);
    const maxY = (profile: string): number =>
      Math.max(...(shapes.get(profile)?.points.map((point) => point.y) ?? []));
    expect(maxY('direct')).toBeLessThan(0.5);
    expect(maxY('loft')).toBeGreaterThan(0.8);
    const seaSkim = shapes.get('sea-skim');
    expect(Math.max(...(seaSkim?.points.map((point) => point.y) ?? []))).toBeLessThan(0.25);
    // Terminal pop-up: the end sits above the mid-course skim height.
    expect(seaSkim?.points[seaSkim.points.length - 1].y)
      .toBeGreaterThan(seaSkim?.points[6].y ?? 1);
    const topAttack = shapes.get('top-attack');
    const cruise = topAttack?.points.find((point) => point.x >= 0.66)?.y ?? 0;
    const impact = topAttack?.points[topAttack.points.length - 1].y ?? 1;
    expect(cruise).toBeGreaterThan(0.8);
    expect(cruise - impact).toBeGreaterThan(0.6);
    const glide = shapes.get('glide');
    expect(glide?.points[0].y).toBeGreaterThan(0.85);
    expect(glide?.points[glide.points.length - 1].y).toBeLessThan(0.15);
    const glideYs = glide?.points.map((point) => point.y) ?? [];
    for (let i = 1; i < glideYs.length; i++) {
      expect(glideYs[i]).toBeLessThan(glideYs[i - 1]);
    }
    expect(() => missileEnvelope('no-such-missile')).toThrow();
  });

  it('matches seeker sector data to the catalogue', () => {
    for (const weapon of weaponCatalog) {
      const definition = MISSILE_CATALOG[weapon.id];
      const sector = seekerSector(weapon.id);
      expect(sector.fovDeg, weapon.id).toBe(definition.seekerFovDeg);
      expect(sector.offBoresightDeg, weapon.id)
        .toBe(definition.seekerModel.launchOffBoresightDeg);
      expect(sector.requirement, weapon.id).toBe(launchRequirement(definition));
      expect(sector.requirementLabel.length, weapon.id).toBeGreaterThan(0);
      expect(sector.decoyLabel.length, weapon.id).toBeGreaterThan(0);
      expect(decoyKindFor(definition.seeker) === null, weapon.id)
        .toBe(sector.decoyLabel === '誘餌無效');
    }
    expect(seekerSector('sableclaw07').offBoresightDeg).toBe(110);
    expect(seekerSector('emberfall09').requirement).toBe('designation');
    // Legacy aliases resolve.
    expect(seekerSector('nova17').fovDeg).toBe(seekerSector('stellarine17').fovDeg);
  });

  it('builds a labelled launch flow per missile', () => {
    for (const weapon of weaponCatalog) {
      const flow = launchFlow(weapon.id);
      expect(flow.length, weapon.id).toBeGreaterThanOrEqual(4);
      for (const step of flow) {
        expect(step.label.length, weapon.id).toBeGreaterThan(0);
        expect(step.icon.length, weapon.id).toBeGreaterThan(0);
      }
    }
    expect(launchFlow('emberfall09')[0].label).toContain('照射');
    expect(launchFlow('skylark00').at(-1)?.label).toContain('無戰鬥部');
  });
});

describe('stationDiagram', () => {
  it('lays out every airframe inside 0..100 without overlaps', () => {
    for (const definition of aircraftRegistry.list()) {
      const diagram = stationDiagram(definition.key);
      expect(diagram.stations.length, definition.key)
        .toBe(stationsFor(definition).length);
      const seen = new Set<string>();
      for (const station of diagram.stations) {
        expect(station.x, definition.key).toBeGreaterThanOrEqual(0);
        expect(station.x, definition.key).toBeLessThanOrEqual(100);
        expect(station.y, definition.key).toBeGreaterThanOrEqual(0);
        expect(station.y, definition.key).toBeLessThanOrEqual(100);
        const key = `${station.x},${station.y}`;
        expect(seen.has(key), `${definition.key} ${key}`).toBe(false);
        seen.add(key);
      }
      for (let i = 0; i < diagram.stations.length; i++) {
        for (let j = i + 1; j < diagram.stations.length; j++) {
          const a = diagram.stations[i];
          const b = diagram.stations[j];
          expect(Math.hypot(a.x - b.x, a.y - b.y), definition.key)
            .toBeGreaterThanOrEqual(8);
        }
      }
      expect(diagram.compatiblePodIds.length, definition.key).toBeGreaterThan(0);
      expect(diagram.compatibleMissileCount, definition.key).toBeGreaterThan(0);
      const stealth = getAircraftTraits(definition.key).stealth;
      expect(diagram.beastMode, definition.key).toBe(stealth);
      if (stealth) {
        expect(diagram.internalBay, definition.key).toBeGreaterThan(0);
        expect(diagram.stations.some((station) => station.kind === 'internal'))
          .toBe(true);
      } else {
        expect(diagram.internalBay, definition.key).toBe(0);
      }
    }
    expect(stationDiagram('umbra-35').internalBay).toBe(4);
    expect(stationDiagram('aquila-22').internalBay).toBe(6);
    expect(() => stationDiagram('no-such-aircraft')).toThrow();
  });
});

describe('charts', () => {
  it('renders an accessible radar with a dashed, named comparison series', () => {
    const entry = byId('umbra-35');
    const compare = byId('aquila-22');
    const svg = radarChartSvg(entry, compare);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label=');
    expect(svg).toContain(entry.name);
    expect(svg).toContain(compare.name);
    expect(svg).toContain('stroke-dasharray');
    expect(svg).toContain('width="100%"');
    for (const axis of entry.radar) {
      expect(svg).toContain(axis.label);
      expect(svg).toContain(axis.display);
    }
    expect(radarChartSvg(entry)).not.toContain('stroke-dasharray');
  });

  it('renders bars with values and a star for the comparison winner', () => {
    const svg = barsSvg(byId('pallas-s'), byId('brontide-97'));
    expect(svg).toContain('aria-label=');
    expect(svg).toContain('★');
    expect(svg).toContain('越小越好');
    expect(svg).toContain('stroke-dasharray');
    expect(barsSvg(byId('pallas-s'))).not.toContain('★');
  });

  it('renders envelope, seeker, station and launch-flow charts', () => {
    const envelope = envelopeSvg('bolide88', '#7de7ff');
    expect(envelope).toContain('aria-label=');
    expect(envelope).toContain('高拋彈道');
    expect(envelope).toContain('160 km');
    expect(envelope).toContain('目標');
    const seeker = seekerSvg('sableclaw07', '#ff8fb3');
    expect(seeker).toContain('±110°');
    expect(seeker).toContain('機首方向');
    expect(seeker).toContain('stroke-dasharray');
    const stations = stationSvg('umbra-35', '#5aa8ff');
    expect(stations).toContain('Beast Mode');
    expect(stations).toContain('內彈艙');
    expect(stations).toContain('aria-label=');
    expect(stationSvg('crotalus-21', '#65b8ff')).not.toContain('Beast Mode');
    const flow = launchFlowSvg('bolide88', '#7de7ff');
    expect(flow).toContain('aria-label=');
    expect(flow).toContain('發射離架');
    expect(flow).not.toContain('foreignObject');
  });

  it('escapes text and rejects injected colours', () => {
    const evil = synthetic('evil', '<script>alert(1)</script>', [['x', 0.5]],
      'red" onload="alert(1)');
    for (const svg of [radarChartSvg(evil), barsSvg(evil), chartDataTable(evil)]) {
      expect(svg).not.toContain('<script>');
      expect(svg).not.toContain('onload=');
      expect(svg).toContain('&lt;script&gt;');
    }
    expect(envelopeSvg('bolide88', 'x" onload="y')).not.toContain('onload=');
    expect(stationSvg('umbra-35', 'x" onload="y')).not.toContain('onload=');
  });

  it('provides a screen-reader data table', () => {
    const entry = byId('stellarine17');
    const table = chartDataTable(entry, byId('sableclaw07'));
    expect(table).toContain('<table class="enc-sr-table">');
    expect(table).toContain(entry.name);
    for (const axis of entry.radar) expect(table).toContain(axis.display);
    expect(chartDataTable(entry)).toContain('enc-sr-table');
  });
});
