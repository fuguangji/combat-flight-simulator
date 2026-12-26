import { aircraftRegistry, type AircraftDefinition } from '../aircraft/registry';
import { getAircraftTraits, helmetSightFor, ownRadarRangeFactor } from '../aircraft/traits';
import { POD_CATALOG, type PodDefinition, type PodKind } from '../aircraft/pods';
import {
  INTERNAL_BAY_SLOTS, STORE_CATALOG, stationsFor, storeStationProblem,
} from '../aircraft/loadoutSelection';
import {
  MISSILE_CATALOG, RANGE_SCALE_M_PER_KM, decoyKindFor, launchRequirement,
  resolveWeaponId, type LaunchRequirement, type MissileDefinition,
  type SeekerType, type TrajectoryProfile,
} from '../combat/missileCatalog';
import { CANNON_CATALOG, cannonVolleyDamage } from '../combat/cannonCatalog';
import weaponCatalog from '../combat/weapons.json';

/**
 * Encyclopedia data layer (batch C): every name and number below is read from
 * the real definitions — aircraft registry + traits, POD_CATALOG,
 * MISSILE_CATALOG merged with weapons.json, CANNON_CATALOG and the loadout
 * station rules. Only labels, icons and chart-shape constants live here, so
 * the encyclopedia cannot drift from the game data.
 *
 * Normalization convention: `radar[].normalized` is a performance score
 * (outer = better, so lower-is-better axes are inverted and wide-range axes
 * are log-scaled), while `bars[].normalized` is magnitude (longer = larger
 * raw value) with `higherBetter` saying which direction wins.
 */

export type EncyclopediaKind = 'aircraft' | 'missile' | 'pod' | 'cannon';

export interface Badge { id: string; label: string; icon: string }

export interface RadarAxis {
  id: string; label: string; value: number; display: string; normalized: number;
}

export interface BarDatum {
  id: string; label: string; value: number; display: string;
  normalized: number; higherBetter: boolean;
}

export interface EncyclopediaEntry {
  kind: EncyclopediaKind; id: string; name: string; subtitle: string; role: string;
  color: string; searchText: string; badges: Badge[];
  keyStats: { label: string; value: string }[];
  radar: RadarAxis[]; bars: BarDatum[];
  sort: { speed: number; range: number; mass: number };
  filterTags: string[]; description: string;
  specs: { label: string; value: string }[];
}

export type EncyclopediaSort = 'name' | 'speed' | 'range' | 'mass-asc' | 'mass-desc';

export interface CompareRow {
  axisId: string; label: string; aDisplay: string; bDisplay: string;
  aNormalized: number; bNormalized: number; winner: 'a' | 'b' | 'tie';
}

export interface EnvelopePoint { x: number; y: number }

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** Min-max normalization clamped to 0..1; a degenerate range yields 0.5. */
export function normalizeValue(value: number, min: number, max: number, invert = false): number {
  if (!Number.isFinite(value) || !Number.isFinite(min) || !Number.isFinite(max)) return 0.5;
  if (max === min) return 0.5;
  const t = clamp01((value - min) / (max - min));
  return invert ? 1 - t : t;
}

/** Radar polygon vertex: axis 0 points up, axes proceed clockwise. */
export function radarPoint(
  cx: number, cy: number, r: number, index: number, count: number, value: number,
): [number, number] {
  const angle = -Math.PI / 2 + (index / Math.max(1, count)) * Math.PI * 2;
  const radius = r * clamp01(value);
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

const fmt = (value: number, digits = 2): string => {
  const fixed = value.toFixed(digits);
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
};
const grouped = (value: number): string => Math.round(value).toLocaleString('en-US');
const kg = (value: number): string => `${grouped(value)} kg`;
const km = (value: number): string => `${fmt(value, 1)} km`;
const pct = (value: number): string => `${Math.round(value * 100)}%`;
const mach = (value: number): string => `Mach ${fmt(value)}`;

const firstSentence = (text: string, maxLength = 90): string => {
  const head = text.split('。')[0]?.trim() ?? text.trim();
  const sentence = head ? `${head}。` : '';
  return sentence.length > maxLength ? `${sentence.slice(0, maxLength - 1)}…` : sentence;
};

const dedupe = (values: readonly string[]): string[] => [...new Set(values.filter(Boolean))];

type Transform = 'linear' | 'log' | 'log1p' | 'invert' | 'log-invert' | 'fixed';

interface RadarSpec extends Omit<RadarAxis, 'normalized'> { transform?: Transform }
interface BarSpec extends Omit<BarDatum, 'normalized'> { transform?: Transform }
interface RawEntry extends Omit<EncyclopediaEntry, 'radar' | 'bars' | 'searchText'> {
  radar: RadarSpec[];
  bars: BarSpec[];
}

const transformed = (value: number, transform: Transform = 'linear'): number => {
  switch (transform) {
    case 'log': return Math.log(Math.max(value, 1e-9));
    case 'log1p': return Math.log1p(Math.max(0, value));
    case 'invert': return -value;
    case 'log-invert': return -Math.log(Math.max(value, 1e-9));
    default: return value;
  }
};

/**
 * Fill in `normalized` per kind + axis id (min-max over the transformed
 * values). `fixed` axes already live on an absolute 0..1 scale (anti-jam
 * probability, pod active mode) and keep their value instead of being
 * stretched by the peer group.
 */
function finalizeEntries(raw: RawEntry[]): EncyclopediaEntry[] {
  const ranges = new Map<string, { min: number; max: number }>();
  const rangeKey = (kind: EncyclopediaKind, group: string, id: string): string =>
    `${kind}:${group}:${id}`;
  for (const entry of raw) {
    for (const [group, specs] of [['radar', entry.radar], ['bars', entry.bars]] as const) {
      for (const spec of specs) {
        if (spec.transform === 'fixed') continue;
        const key = rangeKey(entry.kind, group, spec.id);
        const value = transformed(spec.value, spec.transform);
        const range = ranges.get(key);
        if (range) {
          range.min = Math.min(range.min, value);
          range.max = Math.max(range.max, value);
        } else {
          ranges.set(key, { min: value, max: value });
        }
      }
    }
  }
  const normalizeSpec = <T extends RadarSpec | BarSpec>(
    kind: EncyclopediaKind, group: string, spec: T,
  ): Omit<T, 'transform'> & { normalized: number } => {
    const { transform, ...rest } = spec;
    const range = ranges.get(rangeKey(kind, group, spec.id));
    const normalized = transform === 'fixed' || !range
      ? clamp01(spec.value)
      : normalizeValue(transformed(spec.value, transform), range.min, range.max);
    return { ...rest, normalized };
  };
  return raw.map((entry) => {
    const radar = entry.radar.map((spec) => normalizeSpec(entry.kind, 'radar', spec));
    const bars = entry.bars.map((spec) => normalizeSpec(entry.kind, 'bars', spec));
    const searchText = [
      entry.name, entry.id, entry.kind, entry.subtitle, entry.role, entry.description,
      ...entry.badges.map((badge) => badge.label),
      ...entry.filterTags,
      ...entry.keyStats.flatMap((stat) => [stat.label, stat.value]),
      ...entry.specs.flatMap((spec) => [spec.label, spec.value]),
    ].join(' ').toLowerCase();
    return { ...entry, radar, bars, searchText };
  });
}

// ---------------------------------------------------------------------------
// Shared label maps (presentation only; the underlying values stay in the
// catalogues)
// ---------------------------------------------------------------------------

const SEEKER_LABELS: Record<SeekerType, string> = {
  infrared: '紅外尋標',
  radar: '雷達尋標',
  laser: '雷射尋標',
  'gps-ins': 'GPS/INS 導引',
  'anti-radiation': '反輻射尋標',
  dual: '雙模尋標',
};

const PROFILE_LABELS: Record<TrajectoryProfile, string> = {
  direct: '直接彈道',
  loft: '高拋彈道',
  'sea-skim': '掠海彈道',
  'top-attack': '攻頂彈道',
  glide: '滑翔彈道',
};

const REQUIREMENT_LABELS: Record<LaunchRequirement, string> = {
  'lock-before-launch': '發射前鎖定',
  'lock-after-launch': '發射後鎖定（LOAL）',
  'snapshot-lock': '發射前景觀快照',
  designation: '雷射照射',
  emission: '目標雷達輻射',
  'lock-or-datalink': '鎖定或數據鏈',
  coordinate: '座標攻擊',
};

const POD_KIND_LABELS: Record<PodKind, string> = {
  ew: '電子干擾',
  targeting: '標定照射',
  recon: '偵照感測',
  tank: '外掛燃油',
  datalink: '數據鏈共享',
};

const missileDefinition = (id: string): MissileDefinition => {
  const definition = MISSILE_CATALOG[resolveWeaponId(id)];
  if (!definition) throw new Error(`未知飛彈 ${id}`);
  return definition;
};

const missileRangeKm = (definition: MissileDefinition): { min: number; max: number } => ({
  min: definition.minRangeM / RANGE_SCALE_M_PER_KM,
  max: definition.maxRangeM / RANGE_SCALE_M_PER_KM,
});

// ---------------------------------------------------------------------------
// Aircraft
// ---------------------------------------------------------------------------

function aircraftBadges(definition: AircraftDefinition): Badge[] {
  const traits = getAircraftTraits(definition.key);
  const specs = definition.specs;
  const badges: Badge[] = [];
  const add = (id: string, label: string, icon: string): void => {
    if (!badges.some((badge) => badge.id === id)) badges.push({ id, label, icon });
  };
  if (traits.stealth) add('stealth', '匿蹤', '◆');
  const helmet = helmetSightFor(definition.key);
  if (helmet) add('helmet-sight', `頭盔瞄準 ${fmt(helmet.maxOffBoresightDeg, 0)}°`, '◎');
  if (traits.carrier) add('carrier', '艦載', '⬢');
  if (traits.builtInEw > 0) add('built-in-ew', '內建電戰', '✦');
  if (traits.dasSensor) add('das', 'DAS 全景感測', '◐');
  const supercruise = traits.supercruiseMach ?? specs.supercruiseMach;
  if (supercruise) add('supercruise', `超巡 Mach ${fmt(supercruise)}`, '▲');
  if (traits.thrustVectoring) add('thrust-vectoring', '向量推力', '⬣');
  if (traits.variableSweep) add('variable-sweep', '可變後掠翼', '◇');
  if (traits.armor.hitPoints >= 11) add('heavy-armor', '重裝甲', '⬟');
  if (specs.maxMach >= 5) add('hypersonic', '極音速', '★');
  if (traits.thermal.ceilingM >= 23000) add('high-altitude', '高空', '△');
  if ((specs.combatRadiusKm ?? specs.rangeKm) >= 1500) add('long-range', '長航程', '○');
  if (badges.length === 0) add('role', definition.role, '●');
  return badges;
}

function aircraftEntries(): RawEntry[] {
  return aircraftRegistry.list().map((definition) => {
    const traits = getAircraftTraits(definition.key);
    const specs = definition.specs;
    const helmet = helmetSightFor(definition.key);
    const rangeKm = specs.combatRadiusKm ?? specs.rangeKm;
    const sensorFactor = ownRadarRangeFactor(traits);
    const effectiveHp = traits.armor.hitPoints / (1 - traits.armor.damageResistance);
    const badges = aircraftBadges(definition);
    const stations = stationsFor(definition);
    const internalBay = stations.filter((station) => station.kind === 'internal').length;
    const cannon = CANNON_CATALOG[definition.key];
    const supercruise = traits.supercruiseMach ?? specs.supercruiseMach;

    const specRows: { label: string; value: string }[] = [
      { label: '定位', value: definition.role },
      { label: '特徵', value: definition.features || '—' },
      { label: '空重', value: kg(specs.emptyMassKg) },
      { label: '最大起飛重量', value: kg(specs.mtowKg) },
      { label: '淨負載', value: kg(specs.payloadKg) },
      {
        label: '內載燃油',
        value: specs.fuelLiters ? `${kg(specs.fuelKg)}（${grouped(specs.fuelLiters)} L）` : kg(specs.fuelKg),
      },
      { label: '極速', value: mach(specs.maxMach) },
      { label: '過載限制', value: `+${fmt(specs.gPositive, 1)} G / ${fmt(specs.gNegative, 1)} G` },
      { label: '推力', value: `${fmt(specs.thrustKN, 0)} kN` },
      { label: '升限', value: `${grouped(specs.ceilingM)} m` },
      { label: '航程', value: km(specs.rangeKm) },
    ];
    if (specs.combatRadiusKm) specRows.push({ label: '作戰半徑', value: km(specs.combatRadiusKm) });
    if (supercruise) specRows.push({ label: '超音速巡航', value: mach(supercruise) });
    specRows.push(
      { label: '雷達截面積 RCS', value: `${fmt(traits.rcsM2)} m²` },
      { label: '感測倍率', value: `×${fmt(sensorFactor)}${traits.dasSensor ? '（含 DAS 加成）' : ''}` },
      {
        label: '裝甲',
        value: `HP ${fmt(traits.armor.hitPoints, 0)} · 傷害抗性 ${pct(traits.armor.damageResistance)}`,
      },
      {
        label: '熱限制',
        value: `警告 ${mach(traits.thermal.heatWarningMach)} · 極限 ${mach(traits.thermal.thermalLimitMach)}`,
      },
    );
    if (traits.builtInEw > 0) {
      specRows.push({ label: '內建電戰強度', value: fmt(traits.builtInEw) });
    }
    if (helmet) {
      specRows.push({
        label: '頭盔瞄準',
        value: `離軸 ${fmt(helmet.maxOffBoresightDeg, 0)}°`
          + (helmet.slewRateDegPerSec ? ` · 迴轉 ${fmt(helmet.slewRateDegPerSec, 0)}°/s` : ''),
      });
    }
    if (traits.carrier) {
      specRows.push({ label: '艦載能力', value: traits.tailhook ? '艦載機 · 具尾鉤' : '艦載機' });
    }
    if (traits.variableSweep) {
      specRows.push({
        label: '可變後掠翼',
        value: `${fmt(traits.variableSweep.minDeg, 0)}°–${fmt(traits.variableSweep.maxDeg, 0)}°`,
      });
    }
    if (traits.thrustVectoring) {
      specRows.push({
        label: '向量推力',
        value: `失速迎角容忍 +${fmt(traits.thrustVectoring.alphaToleranceDeg, 0)}°`,
      });
    }
    if (specs.countermeasures) {
      specRows.push({
        label: '反制配給',
        value: `干擾絲 ${specs.countermeasures.chaff} · 熱焰彈 ${specs.countermeasures.flare}`,
      });
    }
    specRows.push(
      { label: '裝備掛點', value: `${stations.length} 個${internalBay ? `（內彈艙 ${internalBay}）` : ''}` },
      { label: '固定機炮', value: cannon ? cannon.name : '—' },
      { label: '特徵標籤', value: traits.tags.join('、') || '—' },
      { label: '完整說明', value: definition.description },
    );

    return {
      kind: 'aircraft',
      id: definition.key,
      name: definition.displayName,
      subtitle: definition.features || definition.role,
      role: definition.role,
      color: definition.exhaust.flameColor,
      badges,
      keyStats: [
        { label: '極速', value: mach(specs.maxMach) },
        { label: specs.combatRadiusKm ? '作戰半徑' : '航程', value: km(rangeKm) },
      ],
      radar: [
        { id: 'speed', label: '速度', value: specs.maxMach, display: mach(specs.maxMach) },
        { id: 'maneuver', label: '機動', value: specs.gPositive, display: `+${fmt(specs.gPositive, 1)} G` },
        { id: 'range', label: '航程', value: rangeKm, display: km(rangeKm), transform: 'log' },
        { id: 'sensor', label: '感測', value: sensorFactor, display: `×${fmt(sensorFactor)}` },
        {
          id: 'stealth', label: '匿蹤', value: traits.rcsM2,
          display: `${fmt(traits.rcsM2)} m²`, transform: 'log-invert',
        },
        { id: 'firepower', label: '火力', value: specs.payloadKg, display: kg(specs.payloadKg) },
        {
          id: 'durability', label: '耐久', value: effectiveHp,
          display: `HP ${fmt(traits.armor.hitPoints, 0)}·抗性${pct(traits.armor.damageResistance)}`,
        },
      ],
      bars: [
        { id: 'speed', label: '極速', value: specs.maxMach, display: mach(specs.maxMach), higherBetter: true },
        { id: 'maneuver', label: '最大過載', value: specs.gPositive, display: `+${fmt(specs.gPositive, 1)} G`, higherBetter: true },
        { id: 'range', label: specs.combatRadiusKm ? '作戰半徑' : '航程', value: rangeKm, display: km(rangeKm), higherBetter: true },
        { id: 'payload', label: '淨負載', value: specs.payloadKg, display: kg(specs.payloadKg), higherBetter: true },
        { id: 'ceiling', label: '升限', value: specs.ceilingM, display: `${grouped(specs.ceilingM)} m`, higherBetter: true },
        { id: 'thrust', label: '推力', value: specs.thrustKN, display: `${fmt(specs.thrustKN, 0)} kN`, higherBetter: true },
        { id: 'mtow', label: '最大起飛重量', value: specs.mtowKg, display: kg(specs.mtowKg), higherBetter: false },
      ],
      sort: { speed: specs.maxMach, range: rangeKm, mass: specs.mtowKg },
      filterTags: dedupe([
        '戰機', definition.role, ...badges.map((badge) => badge.label),
        ...(helmet ? ['頭盔瞄準'] : []), ...traits.tags,
      ]),
      description: firstSentence(definition.description),
      specs: specRows,
    };
  });
}

// ---------------------------------------------------------------------------
// Missiles
// ---------------------------------------------------------------------------

function missileEntries(): RawEntry[] {
  return weaponCatalog.map((weapon) => {
    const definition = missileDefinition(weapon.id);
    const seeker = definition.seekerModel;
    const range = missileRangeKm(definition);
    const antiJam = Math.min(1, definition.countermeasureResistance + seeker.eccm);
    const requirement = launchRequirement(definition);
    const categoryShort = weapon.category.split('/')[0]?.trim() ?? weapon.category;

    const badges: Badge[] = [
      { id: `seeker-${definition.seeker}`, label: SEEKER_LABELS[definition.seeker], icon: '◎' },
      { id: `profile-${definition.profile}`, label: PROFILE_LABELS[definition.profile], icon: '▲' },
      { id: 'category', label: categoryShort, icon: '◆' },
    ];
    if (seeker.training) badges.push({ id: 'training', label: '訓練彈', icon: '○' });
    if (seeker.lockAfterLaunch) badges.push({ id: 'loal', label: '發射後鎖定', icon: '◐' });
    if (seeker.datalinkCapable) badges.push({ id: 'datalink', label: '數據鏈', icon: '⬢' });
    if (seeker.requiresDesignation) badges.push({ id: 'designation', label: '需雷射照射', icon: '✦' });
    if (seeker.requiresIllumination) badges.push({ id: 'illumination', label: '需雷達照射', icon: '◇' });

    const decoy = decoyKindFor(definition.seeker);
    const specRows: { label: string; value: string }[] = [
      { label: '類別', value: weapon.category },
      { label: '定位', value: weapon.role },
      { label: '導引方式', value: weapon.guidance },
      { label: '尋標頭', value: SEEKER_LABELS[definition.seeker] },
      { label: '彈道剖面', value: PROFILE_LABELS[definition.profile] },
      { label: '發射條件', value: REQUIREMENT_LABELS[requirement] },
      {
        label: '有效誘餌',
        value: decoy === 'chaff' ? '干擾絲'
          : decoy === 'flare' ? '熱焰彈'
            : decoy === 'both' ? '干擾絲＋熱焰彈' : '誘餌無效',
      },
      { label: '射程', value: `${km(range.min)} – ${km(range.max)}` },
      { label: '極速', value: `${mach(weapon.maxMach)}（遊戲內 ${grouped(definition.maxSpeed)} m/s）` },
      { label: '最大過載', value: `${fmt(definition.maxG, 0)} G` },
      { label: '發射離軸角', value: `±${fmt(seeker.launchOffBoresightDeg, 0)}°` },
      { label: '尋標視角', value: `±${fmt(definition.seekerFovDeg, 0)}°` },
      {
        label: '抗干擾',
        value: `${pct(definition.countermeasureResistance)}`
          + (seeker.eccm ? ` + ECCM ${pct(seeker.eccm)}` : ''),
      },
      { label: '質量', value: kg(definition.massKg) },
      { label: '彈頭', value: `${fmt(definition.warheadKg, 1)} kg · ${weapon.warheadType}` },
      { label: '命中傷害', value: seeker.training ? '無（訓練彈）' : `${definition.damage} HP` },
      { label: '尺寸', value: `長 ${fmt(weapon.lengthM)} m · 直徑 ${fmt(weapon.diameterMm, 0)} mm` },
      {
        label: '動力',
        value: definition.burnTime > 0
          ? `助推 ${fmt(definition.burnTime, 1)} s`
            + (definition.sustainTime > 0 ? ` + 續航 ${fmt(definition.sustainTime, 0)} s` : '')
          : '無動力滑翔',
      },
      { label: '飛行時間上限', value: `${fmt(definition.flightTime, 0)} s` },
    ];
    if (seeker.terminalRangeM > 0) {
      specRows.push({ label: '末端接管距離', value: `遊戲內 ${grouped(seeker.terminalRangeM)} m` });
    }
    if (seeker.irAcquisitionRangeM > 0) {
      specRows.push({ label: '紅外擷取距離', value: `遊戲內 ${grouped(seeker.irAcquisitionRangeM)} m` });
    }
    specRows.push(
      { label: '發射冷卻', value: `${fmt(weapon.cooldown)} s` },
      { label: '視覺效果', value: weapon.effect },
      { label: '完整說明', value: weapon.description },
    );

    return {
      kind: 'missile',
      id: weapon.id,
      name: weapon.name,
      subtitle: weapon.category,
      role: weapon.role,
      color: weapon.color,
      badges,
      keyStats: [
        { label: '射程', value: km(range.max) },
        { label: '極速', value: mach(weapon.maxMach) },
      ],
      radar: [
        { id: 'range', label: '射程', value: range.max, display: km(range.max), transform: 'log' },
        { id: 'maneuver', label: '機動', value: definition.maxG, display: `${fmt(definition.maxG, 0)} G` },
        { id: 'anti-jam', label: '抗干擾', value: antiJam, display: pct(antiJam), transform: 'fixed' },
        {
          id: 'warhead', label: '彈頭', value: definition.warheadKg,
          display: seeker.training ? '無彈頭' : `${fmt(definition.warheadKg, 1)} kg`,
          transform: 'log1p',
        },
        { id: 'speed', label: '速度', value: weapon.maxMach, display: mach(weapon.maxMach) },
        {
          id: 'off-boresight', label: '離軸', value: seeker.launchOffBoresightDeg,
          display: `±${fmt(seeker.launchOffBoresightDeg, 0)}°`,
        },
      ],
      bars: [
        { id: 'range', label: '最大射程', value: range.max, display: km(range.max), higherBetter: true, transform: 'log1p' },
        { id: 'speed', label: '極速', value: weapon.maxMach, display: mach(weapon.maxMach), higherBetter: true },
        { id: 'maneuver', label: '最大過載', value: definition.maxG, display: `${fmt(definition.maxG, 0)} G`, higherBetter: true },
        { id: 'warhead', label: '彈頭質量', value: definition.warheadKg, display: `${fmt(definition.warheadKg, 1)} kg`, higherBetter: true, transform: 'log1p' },
        { id: 'mass', label: '質量', value: definition.massKg, display: kg(definition.massKg), higherBetter: false, transform: 'log1p' },
        { id: 'off-boresight', label: '發射離軸角', value: seeker.launchOffBoresightDeg, display: `±${fmt(seeker.launchOffBoresightDeg, 0)}°`, higherBetter: true },
        { id: 'anti-jam', label: '抗干擾', value: antiJam, display: pct(antiJam), higherBetter: true },
      ],
      sort: { speed: weapon.maxMach, range: range.max, mass: definition.massKg },
      filterTags: dedupe([
        '飛彈', weapon.category, categoryShort, weapon.role,
        SEEKER_LABELS[definition.seeker], definition.seeker,
        PROFILE_LABELS[definition.profile], definition.profile,
        REQUIREMENT_LABELS[requirement],
        ...badges.map((badge) => badge.label),
      ]),
      description: firstSentence(weapon.description),
      specs: specRows,
    };
  });
}

// ---------------------------------------------------------------------------
// Pods
// ---------------------------------------------------------------------------

/**
 * Aircraft keys that can legally carry this pod on at least one station.
 * This is the ground truth for compatibility display: a pod's
 * `compatibleKeys: []` only means "no whitelist", while mount rules still
 * exclude airframes without a suitable station (targeting pod: 12/16).
 */
export function podCarrierAircraftKeys(podId: string): string[] {
  return aircraftRegistry.list()
    .filter((definition) => stationsFor(definition)
      .some((station) => storeStationProblem(definition, station, podId) === null))
    .map((definition) => definition.key);
}

/** Aircraft that can legally carry this pod on at least one station. */
function podCarrierNames(pod: PodDefinition): string[] {
  const keys = new Set(podCarrierAircraftKeys(pod.id));
  return aircraftRegistry.list()
    .filter((definition) => keys.has(definition.key))
    .map((definition) => definition.displayName);
}

/**
 * Comparable main-effect magnitude per pod kind, on a roughly 0..1 scale:
 * jamming strength, lock/radar range gain, fuel as a fraction of the largest
 * tank in the catalogue, datalink sharing gain.
 */
function podEffect(pod: PodDefinition): { score: number; display: string } {
  const effects = pod.effects;
  switch (pod.kind) {
    case 'ew':
      return { score: effects.ewStrength, display: `干擾強度 ${fmt(effects.ewStrength)}` };
    case 'targeting':
      return {
        score: effects.groundLockRangeFactor - 1,
        display: `對地鎖定 ×${fmt(effects.groundLockRangeFactor)}`,
      };
    case 'recon':
      return {
        score: effects.radarRangeFactor - 1,
        display: `雷達感測 ×${fmt(effects.radarRangeFactor)}`,
      };
    case 'tank': {
      const maxFuel = Math.max(...Object.values(POD_CATALOG).map((p) => p.effects.fuelKg), 1);
      return { score: effects.fuelKg / maxFuel, display: `燃油 +${kg(effects.fuelKg)}` };
    }
    case 'datalink':
      return {
        score: effects.datalinkLockShareFactor - 1,
        display: `鎖定共享 ×${fmt(effects.datalinkLockShareFactor)}`,
      };
  }
}

const POD_KIND_ICONS: Record<PodKind, string> = {
  ew: '✦', targeting: '◎', recon: '◐', tank: '⬢', datalink: '◆',
};

function podEntries(): RawEntry[] {
  return Object.values(POD_CATALOG).map((pod) => {
    const effect = podEffect(pod);
    const carriers = podCarrierNames(pod);
    const totalMass = pod.massKg + pod.effects.fuelKg;
    const mountLabels = pod.mountTypes.map((mount) => (mount === 'pod' ? '莢艙掛點' : '翼下掛載'));
    const badges: Badge[] = [
      { id: `pod-${pod.kind}`, label: POD_KIND_LABELS[pod.kind], icon: POD_KIND_ICONS[pod.kind] },
      ...mountLabels.map((label, index) => ({
        id: `mount-${pod.mountTypes[index]}`, label, icon: '●',
      })),
    ];
    if (pod.activeSummary) badges.push({ id: 'active-mode', label: '主動模式', icon: '▲' });

    const specRows: { label: string; value: string }[] = [
      { label: '類型', value: POD_KIND_LABELS[pod.kind] },
      { label: '主效果', value: effect.display },
      { label: '掛載方式', value: mountLabels.join('、') },
      { label: '結構質量', value: kg(pod.massKg) },
    ];
    if (pod.effects.fuelKg > 0) specRows.push({ label: '燃油', value: kg(pod.effects.fuelKg) });
    specRows.push(
      { label: '總質量', value: kg(totalMass) },
      { label: '寄生阻力', value: `Δcd0 ${fmt(pod.dragCd0, 4)}` },
      { label: '容量單位', value: `${pod.capacityUnits}` },
      { label: '相容機型', value: `${carriers.length} 型：${carriers.join('、')}` },
    );
    const effects = pod.effects;
    if (effects.ewStrength > 0) specRows.push({ label: '干擾強度', value: fmt(effects.ewStrength) });
    if (effects.radarRangeFactor !== 1) {
      specRows.push({ label: '雷達感測倍率', value: `×${fmt(effects.radarRangeFactor)}` });
    }
    if (effects.groundLockRangeFactor !== 1) {
      specRows.push({ label: '對地鎖定倍率', value: `×${fmt(effects.groundLockRangeFactor)}` });
    }
    if (effects.groundAccuracyFactor !== 1) {
      specRows.push({ label: '對地精度倍率', value: `×${fmt(effects.groundAccuracyFactor)}` });
    }
    if (effects.datalinkLockShareFactor !== 1) {
      specRows.push({ label: '鎖定共享倍率', value: `×${fmt(effects.datalinkLockShareFactor)}` });
    }
    if (effects.midcourseUpdateFactor !== 1) {
      specRows.push({ label: '中段更新倍率', value: `×${fmt(effects.midcourseUpdateFactor)}` });
    }
    specRows.push(
      { label: '輻射暴露因子', value: fmt(effects.exposureFactor) },
      { label: '主動功能', value: pod.activeSummary },
      { label: '完整說明', value: pod.description },
    );

    return {
      kind: 'pod',
      id: pod.id,
      name: pod.name,
      subtitle: POD_KIND_LABELS[pod.kind],
      role: POD_KIND_LABELS[pod.kind],
      color: STORE_CATALOG[pod.id]?.color ?? '#9fc5ab',
      badges,
      keyStats: [
        { label: '主效果', value: effect.display },
        { label: '總質量', value: kg(totalMass) },
      ],
      radar: [
        { id: 'effect', label: '效果強度', value: effect.score, display: effect.display },
        {
          id: 'lightweight', label: '輕量', value: totalMass,
          display: kg(totalMass), transform: 'invert',
        },
        {
          id: 'low-drag', label: '低阻', value: pod.dragCd0,
          display: `Δcd0 ${fmt(pod.dragCd0, 4)}`, transform: 'invert',
        },
        {
          id: 'compatibility', label: '相容機型', value: carriers.length,
          display: `${carriers.length} 型`,
        },
        {
          id: 'active', label: '主動功能', value: pod.activeSummary ? 1 : 0,
          display: pod.activeSummary ? '有主動模式' : '無', transform: 'fixed',
        },
      ],
      bars: [
        { id: 'effect', label: '效果強度', value: effect.score, display: effect.display, higherBetter: true },
        { id: 'mass', label: '總質量', value: totalMass, display: kg(totalMass), higherBetter: false },
        { id: 'drag', label: '寄生阻力', value: pod.dragCd0, display: `Δcd0 ${fmt(pod.dragCd0, 4)}`, higherBetter: false },
        { id: 'capacity', label: '容量單位', value: pod.capacityUnits, display: `${pod.capacityUnits}`, higherBetter: false },
        { id: 'compatibility', label: '相容機型數', value: carriers.length, display: `${carriers.length} 型`, higherBetter: true },
        { id: 'exposure', label: '輻射暴露因子', value: effects.exposureFactor, display: fmt(effects.exposureFactor), higherBetter: false },
      ],
      sort: {
        speed: 0,
        range: pod.effects.fuelKg > 0 ? pod.effects.fuelKg : effect.score,
        mass: totalMass,
      },
      filterTags: dedupe([
        '莢艙', POD_KIND_LABELS[pod.kind], pod.kind, ...mountLabels,
        ...badges.map((badge) => badge.label),
      ]),
      description: firstSentence(pod.description),
      specs: specRows,
    };
  });
}

// ---------------------------------------------------------------------------
// Cannons (one entry per airframe fit)
// ---------------------------------------------------------------------------

function cannonEntries(): RawEntry[] {
  return aircraftRegistry.list().map((definition) => {
    const cannon = CANNON_CATALOG[definition.key];
    if (!cannon) throw new Error(`機型 ${definition.key} 缺少機炮定義`);
    const helmet = helmetSightFor(definition.key);
    const volley = cannonVolleyDamage(cannon);
    const estimatedRangeM = cannon.muzzleVelocityMps * cannon.projectileLifeSeconds;

    const badges: Badge[] = [
      { id: 'caliber', label: `${fmt(cannon.caliberMm, 0)} mm`, icon: '◆' },
      { id: 'barrels', label: `${cannon.barrels} 管`, icon: '●' },
    ];
    if (cannon.name.includes('旋轉')) badges.push({ id: 'rotary', label: '旋轉機炮', icon: '◐' });
    if (helmet) {
      badges.push({
        id: 'helmet-cannon',
        label: `頭盔瞄準支援 ${fmt(helmet.maxOffBoresightDeg, 0)}°`,
        icon: '◎',
      });
    }

    return {
      kind: 'cannon',
      id: `cannon:${definition.key}`,
      name: `${definition.displayName} · ${cannon.name}`,
      subtitle: `${definition.role}固定武裝`,
      role: '機炮',
      color: definition.exhaust.flameColor,
      badges,
      keyStats: [
        { label: '射速', value: `${grouped(cannon.rateOfFireRpm)} 發/分` },
        { label: '彈藥', value: `${grouped(cannon.ammoCapacity)} 發` },
      ],
      radar: [
        {
          id: 'rate', label: '射速', value: cannon.rateOfFireRpm,
          display: `${grouped(cannon.rateOfFireRpm)} 發/分`,
        },
        { id: 'caliber', label: '口徑', value: cannon.caliberMm, display: `${fmt(cannon.caliberMm, 0)} mm` },
        { id: 'ammo', label: '彈藥', value: cannon.ammoCapacity, display: `${grouped(cannon.ammoCapacity)} 發` },
        {
          id: 'muzzle', label: '初速', value: cannon.muzzleVelocityMps,
          display: `${grouped(cannon.muzzleVelocityMps)} m/s`,
        },
        { id: 'volley', label: '齊射傷害', value: volley, display: `${fmt(volley, 1)} HP` },
        {
          id: 'accuracy', label: '精度', value: cannon.dispersionMrad,
          display: `散布 ${fmt(cannon.dispersionMrad, 0)} mrad`, transform: 'invert',
        },
      ],
      bars: [
        { id: 'rate', label: '射速', value: cannon.rateOfFireRpm, display: `${grouped(cannon.rateOfFireRpm)} 發/分`, higherBetter: true },
        { id: 'caliber', label: '口徑', value: cannon.caliberMm, display: `${fmt(cannon.caliberMm, 0)} mm`, higherBetter: true },
        { id: 'ammo', label: '彈藥量', value: cannon.ammoCapacity, display: `${grouped(cannon.ammoCapacity)} 發`, higherBetter: true },
        { id: 'muzzle', label: '初速', value: cannon.muzzleVelocityMps, display: `${grouped(cannon.muzzleVelocityMps)} m/s`, higherBetter: true },
        { id: 'volley', label: '齊射傷害', value: volley, display: `${fmt(volley, 1)} HP`, higherBetter: true },
        { id: 'damage', label: '單發傷害', value: cannon.damagePerHit, display: `${fmt(cannon.damagePerHit, 1)} HP`, higherBetter: true },
        { id: 'dispersion', label: '散布', value: cannon.dispersionMrad, display: `${fmt(cannon.dispersionMrad, 0)} mrad`, higherBetter: false },
      ],
      // mass carries caliber purely as a sort key; displays always say mm.
      sort: { speed: cannon.muzzleVelocityMps, range: estimatedRangeM, mass: cannon.caliberMm },
      filterTags: dedupe([
        '機炮', definition.displayName, definition.key, cannon.name,
        `${fmt(cannon.caliberMm, 0)} mm`, `${cannon.barrels} 管`,
        ...(helmet ? ['頭盔瞄準', '頭盔瞄準支援'] : []),
        ...badges.map((badge) => badge.label),
      ]),
      description: `${definition.displayName}的固定武裝：${cannon.name}，`
        + `射速 ${grouped(cannon.rateOfFireRpm)} 發/分，備彈 ${grouped(cannon.ammoCapacity)} 發`
        + `${helmet ? `，支援頭盔瞄準離軸 ${fmt(helmet.maxOffBoresightDeg, 0)}°` : ''}。`,
      specs: [
        { label: '搭載機型', value: definition.displayName },
        { label: '機炮名稱', value: cannon.name },
        { label: '口徑', value: `${fmt(cannon.caliberMm, 0)} mm` },
        { label: '管數', value: `${cannon.barrels}` },
        { label: '射速', value: `${grouped(cannon.rateOfFireRpm)} 發/分` },
        { label: '每扣扳機彈數', value: `${cannon.roundsPerTrigger}` },
        { label: '彈藥量', value: `${grouped(cannon.ammoCapacity)} 發` },
        { label: '初速', value: `${grouped(cannon.muzzleVelocityMps)} m/s` },
        { label: '散布', value: `${fmt(cannon.dispersionMrad, 0)} mrad` },
        { label: '單發傷害', value: `${fmt(cannon.damagePerHit, 1)} HP` },
        { label: '齊射傷害', value: `${fmt(volley, 1)} HP` },
        { label: '彈丸壽命', value: `${fmt(cannon.projectileLifeSeconds, 1)} s` },
        { label: '估算射程', value: `${grouped(estimatedRangeM)} m（初速×壽命）` },
        {
          label: '頭盔瞄準支援',
          value: helmet ? `支援，離軸 ${fmt(helmet.maxOffBoresightDeg, 0)}°` : '不支援',
        },
      ],
    };
  });
}

/** All 53 encyclopedia entries: 16 aircraft, 16 missiles, 5 pods, 16 cannons. */
export function buildEncyclopediaEntries(): EncyclopediaEntry[] {
  return finalizeEntries([
    ...aircraftEntries(),
    ...missileEntries(),
    ...podEntries(),
    ...cannonEntries(),
  ]);
}

// ---------------------------------------------------------------------------
// Filtering / sorting / comparison
// ---------------------------------------------------------------------------

export function filterEntries(
  entries: readonly EncyclopediaEntry[],
  opts: {
    kind?: EncyclopediaKind | 'all';
    query?: string;
    tag?: string;
    sort?: EncyclopediaSort;
  },
): EncyclopediaEntry[] {
  // Multi-keyword search: whitespace splits the query into tokens and every
  // token must match (AND), so 「匿蹤 戰機」 narrows instead of requiring the
  // literal two-word string to appear in searchText.
  const tokens = (opts.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const tag = opts.tag?.trim().toLowerCase() ?? '';
  const filtered = entries.filter((entry) => {
    if (opts.kind && opts.kind !== 'all' && entry.kind !== opts.kind) return false;
    if (!tokens.every((token) => entry.searchText.includes(token))) return false;
    if (tag && !entry.filterTags.some((candidate) => candidate.toLowerCase() === tag)) return false;
    return true;
  });
  if (!opts.sort) return filtered;
  const sort = opts.sort;
  // The numeric sort keys are NOT unit-compatible across kinds: speed is
  // Mach for aircraft/missiles but muzzle m/s for cannons (pods: 0), range
  // is km for aircraft/missiles but metres for cannons and fuel-kg / effect
  // score for pods, mass is kg except cannon caliber mm. Comparing those
  // raw numbers in the 全部 wall would rank every cannon above every
  // aircraft by "speed". So a mixed-kind result groups by kind (tab order)
  // and sorts within each group; name sorting is unit-free and stays global.
  const KIND_ORDER: Record<EncyclopediaKind, number> = {
    aircraft: 0, missile: 1, pod: 2, cannon: 3,
  };
  const mixedKinds = new Set(filtered.map((entry) => entry.kind)).size > 1;
  const groupByKind = mixedKinds && sort !== 'name';
  return filtered
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      if (groupByKind) {
        const groupOrder = KIND_ORDER[a.entry.kind] - KIND_ORDER[b.entry.kind];
        if (groupOrder) return groupOrder;
      }
      let order = 0;
      switch (sort) {
        case 'name':
          order = a.entry.name.localeCompare(b.entry.name, 'zh-Hant')
            || a.entry.id.localeCompare(b.entry.id);
          break;
        case 'speed': order = b.entry.sort.speed - a.entry.sort.speed; break;
        case 'range': order = b.entry.sort.range - a.entry.sort.range; break;
        case 'mass-asc': order = a.entry.sort.mass - b.entry.sort.mass; break;
        case 'mass-desc': order = b.entry.sort.mass - a.entry.sort.mass; break;
      }
      return order || a.index - b.index;
    })
    .map(({ entry }) => entry);
}

/** Align two entries by radar axis id; normalized gaps under 0.02 are ties. */
export function compareEntries(a: EncyclopediaEntry, b: EncyclopediaEntry): CompareRow[] {
  const bById = new Map(b.radar.map((axis) => [axis.id, axis]));
  const seen = new Set<string>();
  const rows: CompareRow[] = [];
  const push = (
    axisId: string, label: string,
    aAxis: RadarAxis | undefined, bAxis: RadarAxis | undefined,
  ): void => {
    const aNormalized = aAxis?.normalized ?? 0;
    const bNormalized = bAxis?.normalized ?? 0;
    const diff = aNormalized - bNormalized;
    rows.push({
      axisId,
      label,
      aDisplay: aAxis?.display ?? '—',
      bDisplay: bAxis?.display ?? '—',
      aNormalized,
      bNormalized,
      winner: Math.abs(diff) < 0.02 ? 'tie' : diff > 0 ? 'a' : 'b',
    });
  };
  for (const axis of a.radar) {
    seen.add(axis.id);
    push(axis.id, axis.label, axis, bById.get(axis.id));
  }
  for (const axis of b.radar) {
    if (!seen.has(axis.id)) push(axis.id, axis.label, undefined, axis);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Missile envelope / seeker / launch flow
// ---------------------------------------------------------------------------

const smoothstep = (from: number, to: number, x: number): number => {
  const t = clamp01((x - from) / (to - from));
  return t * t * (3 - 2 * t);
};

/** Stylized trajectory height (0..1) at normalized distance x, per profile. */
function envelopeHeight(profile: TrajectoryProfile, x: number): number {
  switch (profile) {
    case 'direct':
      return 0.12 + 0.26 * Math.sin(Math.PI * x);
    case 'loft':
      return 0.1 + 0.8 * Math.sin(Math.PI * Math.pow(x, 0.92));
    case 'sea-skim':
      // Hugs the sea the whole way, with a slight terminal pop-up.
      return 0.07 + 0.025 * Math.sin(Math.PI * 2 * x) + 0.09 * smoothstep(0.85, 1, x);
    case 'top-attack': {
      const cruise = 0.1 + 0.8 * smoothstep(0, 0.5, x);
      const dive = smoothstep(0.82, 1, x);
      return cruise * (1 - dive) + 0.05 * dive;
    }
    case 'glide':
      return 0.08 + 0.84 * Math.pow(1 - x, 1.3);
  }
}

export function missileEnvelope(id: string): {
  profile: string; label: string;
  minRangeKm: number; maxRangeKm: number; points: EnvelopePoint[];
} {
  const definition = missileDefinition(id);
  const range = missileRangeKm(definition);
  const pointCount = 13;
  const points = Array.from({ length: pointCount }, (_, index) => {
    const x = index / (pointCount - 1);
    return { x, y: clamp01(envelopeHeight(definition.profile, x)) };
  });
  return {
    profile: definition.profile,
    label: PROFILE_LABELS[definition.profile],
    minRangeKm: range.min,
    maxRangeKm: range.max,
    points,
  };
}

export function seekerSector(id: string): {
  fovDeg: number; offBoresightDeg: number;
  requirement: string; requirementLabel: string; decoyLabel: string;
} {
  const definition = missileDefinition(id);
  const requirement = launchRequirement(definition);
  const decoy = decoyKindFor(definition.seeker);
  return {
    fovDeg: definition.seekerFovDeg,
    offBoresightDeg: definition.seekerModel.launchOffBoresightDeg,
    requirement,
    requirementLabel: REQUIREMENT_LABELS[requirement],
    decoyLabel: decoy === 'chaff' ? '干擾絲可誘騙'
      : decoy === 'flare' ? '熱焰彈可誘騙'
        : decoy === 'both' ? '干擾絲／熱焰彈皆可誘騙' : '誘餌無效',
  };
}

export function launchFlow(id: string): { icon: string; label: string }[] {
  const definition = missileDefinition(id);
  const seeker = definition.seekerModel;
  const requirement = launchRequirement(definition);
  const preparation: Record<LaunchRequirement, string> = {
    'lock-before-launch': '尋標頭鎖定目標',
    'lock-after-launch': '頭盔／雷達提示方向',
    'snapshot-lock': '拍攝目標景觀快照',
    designation: '雷射照射目標',
    emission: '偵測目標雷達輻射',
    'lock-or-datalink': '取得鎖定或數據鏈航跡',
    coordinate: '輸入攻擊座標',
  };
  let midcourse: string;
  if (seeker.requiresDesignation) midcourse = '持續雷射照射';
  else if (seeker.requiresIllumination) midcourse = '半主動雷達照射巡航';
  else if (seeker.datalinkCapable) midcourse = '數據鏈中段更新';
  else if (seeker.lockAfterLaunch) midcourse = '尋標頭搜索擷取';
  else if (definition.seeker === 'gps-ins' || definition.profile === 'glide') {
    midcourse = 'GPS/INS 中段導引';
  } else if (definition.seeker === 'anti-radiation') midcourse = '被動追蹤輻射源';
  else midcourse = '中段飛行';
  return [
    { icon: '◎', label: preparation[requirement] },
    { icon: '▲', label: '發射離架' },
    { icon: '⬢', label: midcourse },
    {
      icon: '◆',
      label: seeker.training ? '訓練尋標追蹤' : `${SEEKER_LABELS[definition.seeker]}末端導引`,
    },
    { icon: '✦', label: seeker.training ? '命中判定（無戰鬥部）' : '命中目標' },
  ];
}

// ---------------------------------------------------------------------------
// Station diagram geometry
// ---------------------------------------------------------------------------

export function stationDiagram(aircraftKey: string): {
  stations: {
    id: string; label: string; kind: string;
    x: number; y: number; maxMassKg: number; acceptsPods: boolean;
  }[];
  beastMode: boolean; internalBay: number;
  compatiblePodIds: string[]; compatibleMissileCount: number;
} {
  const definition = aircraftRegistry.find(aircraftKey);
  if (!definition) throw new Error(`未知機型 ${aircraftKey}`);
  const rawStations = stationsFor(definition);
  const internal = rawStations.filter((station) => station.kind === 'internal');
  const pods = rawStations.filter((station) => station.kind === 'pod');
  const wingSeen = new Map<string, number>();

  const stations = rawStations.map((station) => {
    let x = 50;
    let y = 50;
    if (station.kind === 'internal') {
      const index = internal.indexOf(station);
      x = 50;
      y = 51 + (index - (internal.length - 1) / 2) * 10;
    } else if (station.kind === 'pod') {
      const index = pods.indexOf(station);
      x = 50 + (index - (pods.length - 1) / 2) * 16;
      y = 88;
    } else {
      // Wing stations sweep back as they move outboard; nose is up (small y).
      const side = station.label.includes('左') ? -1 : station.label.includes('右') ? 1
        : (wingSeen.size % 2 === 0 ? -1 : 1);
      const offset = station.kind === 'wing-outer' ? 40
        : station.kind === 'wing-mid' ? 28 : 16;
      const key = `${station.kind}:${side}`;
      const repeat = wingSeen.get(key) ?? 0;
      wingSeen.set(key, repeat + 1);
      x = 50 + side * offset;
      y = (station.kind === 'wing-outer' ? 62 : station.kind === 'wing-mid' ? 58 : 54)
        + repeat * 8;
    }
    return {
      id: station.id,
      label: station.label,
      kind: station.kind,
      x,
      y,
      maxMassKg: station.maxMassKg,
      acceptsPods: station.acceptsPods,
    };
  });

  const fitsSomewhere = (storeId: string): boolean => rawStations
    .some((station) => storeStationProblem(definition, station, storeId) === null);

  return {
    stations,
    beastMode: getAircraftTraits(definition.key).stealth,
    internalBay: INTERNAL_BAY_SLOTS[definition.key] ?? internal.length,
    compatiblePodIds: Object.keys(POD_CATALOG).filter(fitsSomewhere),
    compatibleMissileCount: weaponCatalog.filter((weapon) => fitsSomewhere(weapon.id)).length,
  };
}
