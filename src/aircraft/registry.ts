import type { Vec3 } from '../core/math';
import { degToRad } from '../core/math';
import physicsKeys from './physics-keys.json';
import { resolveAircraftKey } from './aliases';
import type { AircraftVisualInput } from './builder/modularAircraft';

/**
 * Aircraft are data: one JSON file per type in `./data/`. Adding an aircraft means dropping a new
 * file there (unique `id` and `key`); the registry picks it up, the menu lists it, and the physics
 * worker receives its parameters as a flat array (see `AircraftDefinition.toPhysicsArray`).
 *
 * The scalar physics keys and their order live in `physics-keys.json` and are mirrored by
 * `PARAM_NAMES` in wasm/physics-engine/src/aircraft.rs (a Rust test keeps both in sync).
 */
export const PHYSICS_KEYS: readonly string[] = physicsKeys;
export const MAX_HULL_POINTS = 32;

export interface AircraftExhaustParameters {
  /** Engine exits in aircraft body coordinates (+X forward, +Y up, +Z right), metres. */
  nozzles: Vec3[];
  flameColor: string;
  coreColor: string;
  smokeColor: string;
  length: number;
  width: number;
  afterburnerMultiplier: number;
  /** Visual-only smoke plume controls; all optional for legacy aircraft JSON. */
  smokeDensity: number;
  smokeOpacity?: number;
  smokeSize?: number;
  smokeLifetimeSeconds?: number;
  smokeSpread?: number;
  smokeDriftDistance?: number;
  /** Optional stylized flame details shared by aircraft and fictional equipment previews. */
  haloColor?: string;
  coreLengthRatio?: number;
  coreWidthRatio?: number;
  opacity?: number;
  pulseRate?: number;
  pulseAmplitude?: number;
  /** Appearance-only flame cross-section radius in metres. */
  flameRadius?: number;
  /** Procedural flame-edge distortion strength, 0–1. */
  flameTurbulence?: number;
  /** Real scene-light controls; point lights never cast shadows. */
  lightIntensity?: number;
  lightRange?: number;
  lightDecay?: number;
  powerThreshold: number;
}

/** Shape of one aircraft JSON file. Physics thrust values are N; specs.thrustKN is display-only kN. */
export interface AircraftMountRule {
  enabled: boolean;
  slotLimit: number;
  /** Fictional game capacity units; never kilograms or a physical payload rating. */
  capacity: number;
}

export interface AircraftLoadoutConfig {
  wing: AircraftMountRule;
  pod: AircraftMountRule;
  gameplay: { accelerationPenaltyPerUnit: number; handlingPenaltyPerUnit: number; maxPenalty: number };
}

export interface AircraftJson {
  id: number;
  key: string;
  displayName: string;
  description: string;
  cockpit: { eyeOffset: [number, number, number]; fovDeg: number; podCamera?: { offset: [number, number, number]; fovDeg: number } };
  physics: Record<string, number | number[][]>;
  /** Legacy exhaust source retained for old aircraft records; new authoring stores this under visual.exhaust. */
  effects: { exhaust: AircraftExhaustParameters };
  /** Optional canonical visual model; editor and runtime consume this same field. */
  visual?: AircraftVisualInput;
  role?: string;
  features?: string;
  loadout?: AircraftLoadoutConfig;
  /** Legacy keys accepted for saved selections / URL parameters after the 2026-12-18 rename. */
  aliases?: string[];
  specs?: AircraftSpecs;
}

/** Specification-table figures (2026-12-18). Burn rates drive physics tsfc; see README. */
export interface AircraftSpecs {
  emptyMassKg: number; mtowKg: number; payloadKg: number; fuelKg: number;
  /** Internal fuel volume; omitted where the spec table gives a special fuel without litres. */
  fuelLiters?: number;
  cruiseBurnKgMin: number; boostBurnKgMin: number;
  supercruiseBurnKgMin?: number; supercruiseMach?: number;
  maxMach: number; gPositive: number; gNegative: number; thrustKN: number;
  ceilingM: number; rangeKm: number; combatRadiusKm?: number;
  countermeasures?: { chaff: number; flare: number };
}

export { AIRCRAFT_KEY_ALIASES } from './aliases';

/**
 * Runtime adjustments to the JSON physics scalars, produced by the trait and
 * pod layers (see ./traits.ts and ./pods.ts) and consumed by
 * `AircraftDefinition.toPhysicsArray`. All fields optional; factors multiply,
 * deltas add.
 */
export interface PhysicsOverrides {
  /** Added to empty_mass (pod / drop-tank structure), kg. */
  massKgDelta?: number;
  /** Added to fuel_capacity (drop tank), kg. */
  fuelKgDelta?: number;
  /** Added to cd0 (pod parasite drag). */
  cd0Delta?: number;
  /** Multiplies cd_wave (supercruise / swept-wing wave-drag relief). */
  cdWaveFactor?: number;
  /** Multiplies induced_k (variable-sweep induced-drag change). */
  inducedKFactor?: number;
  /** Multiplies cl_alpha (variable-sweep lift-slope change). */
  clAlphaFactor?: number;
  /** Multiplies max_thrust_sl, military power only (supercruise). */
  milThrustFactor?: number;
  /** Added to alpha_stall, rad (thrust-vectoring high-alpha tolerance). */
  alphaStallDeltaRad?: number;
}

/** Merge override sets: deltas add, factors multiply. */
export function mergePhysicsOverrides(...sets: readonly PhysicsOverrides[]): PhysicsOverrides {
  const out: PhysicsOverrides = {};
  const add = (key: 'massKgDelta' | 'fuelKgDelta' | 'cd0Delta' | 'alphaStallDeltaRad', value?: number): void => {
    if (value) out[key] = (out[key] ?? 0) + value;
  };
  const multiply = (key: 'cdWaveFactor' | 'inducedKFactor' | 'clAlphaFactor' | 'milThrustFactor', value?: number): void => {
    if (value) out[key] = (out[key] ?? 1) * value;
  };
  for (const set of sets) {
    add('massKgDelta', set.massKgDelta);
    add('fuelKgDelta', set.fuelKgDelta);
    add('cd0Delta', set.cd0Delta);
    add('alphaStallDeltaRad', set.alphaStallDeltaRad);
    multiply('cdWaveFactor', set.cdWaveFactor);
    multiply('inducedKFactor', set.inducedKFactor);
    multiply('clAlphaFactor', set.clAlphaFactor);
    multiply('milThrustFactor', set.milThrustFactor);
  }
  return out;
}

export class AircraftDataError extends Error {
  constructor(
    readonly source: string,
    readonly problems: string[],
  ) {
    super(`Invalid aircraft data (${source}):\n - ${problems.join('\n - ')}`);
    this.name = 'AircraftDataError';
  }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Render / cockpit-side view of an aircraft plus its flight-dynamics parameters. */
export class AircraftDefinition {
  readonly id: number;
  readonly key: string;
  readonly displayName: string;
  readonly description: string;
  readonly role: string;
  readonly features: string;
  readonly visual?: AircraftVisualInput;
  readonly loadout: AircraftLoadoutConfig;
  readonly specs: AircraftSpecs;
  readonly aliases: readonly string[];
  /** Pilot eye position in the body frame (x forward, y up, z right), metres from the CG. */
  readonly eyeOffset: Vec3;
  /** Vertical field of view of the cockpit camera, radians. */
  readonly fovY: number;
  /** Fixed body-mounted downward observation camera, in body-frame metres. */
  readonly podCamera: { offset: Vec3; fovY: number };
  /** Equals `start_throttle` in the physics block (used to re-sync input on reset). */
  readonly startThrottle: number;
  readonly startAltitude: number; // m
  readonly startSpeed: number; // m/s
  readonly startAlpha: number; // rad
  readonly fuelCapacity: number; // kg
  readonly gLimit: number;
  readonly maxMach: number;
  readonly hasAfterburner: boolean;
  readonly exhaust: AircraftExhaustParameters;
  /** Raw physics block (read-only use: derived figures such as stall speed). */
  readonly physics: Readonly<Record<string, number | number[][]>>;
  private readonly scalars: readonly number[];
  private readonly hull: readonly number[];

  private constructor(json: AircraftJson) {
    const p = json.physics;
    this.id = json.id;
    this.key = json.key;
    this.displayName = json.displayName;
    this.description = json.description;
    this.role = json.role ?? '多用途航空器';
    this.features = json.features ?? '';
    this.visual = json.visual;
    this.loadout = json.loadout ?? {
      wing: { enabled: true, slotLimit: 2, capacity: 4 },
      pod: { enabled: false, slotLimit: 0, capacity: 0 },
      gameplay: { accelerationPenaltyPerUnit: 0.006, handlingPenaltyPerUnit: 0.004, maxPenalty: 0.12 },
    };
    const visualExhaust = json.visual?.version === 3 ? json.visual.exhaust : undefined;
    const exhaust = visualExhaust ?? json.effects.exhaust;
    this.exhaust = {
      ...exhaust,
      nozzles: exhaust.nozzles.map((point) => [...point] as Vec3),
    };
    this.aliases = json.aliases ?? [];
    this.specs = json.specs ?? { emptyMassKg: p.empty_mass as number, mtowKg: p.empty_mass as number, payloadKg: 0, fuelKg: p.fuel_capacity as number, cruiseBurnKgMin: 0, boostBurnKgMin: 0, maxMach: p.max_mach as number, gPositive: p.g_limit_pos as number, gNegative: p.g_limit_neg as number, thrustKN: (p.max_thrust_sl as number) / 1000, ceilingM: 0, rangeKm: 0 };
    this.eyeOffset = [...json.cockpit.eyeOffset];
    this.fovY = degToRad(json.cockpit.fovDeg);
    this.podCamera = { offset: [...(json.cockpit.podCamera?.offset ?? [0, -0.45, 0])], fovY: degToRad(json.cockpit.podCamera?.fovDeg ?? 58) };
    this.physics = p;
    this.scalars = PHYSICS_KEYS.map((k) => p[k] as number);
    this.hull = (p.hull as number[][]).flat();
    const get = (k: string): number => p[k] as number;
    this.startThrottle = get('start_throttle');
    this.startAltitude = get('start_altitude');
    this.startSpeed = get('start_speed');
    this.startAlpha = get('start_alpha');
    this.fuelCapacity = get('fuel_capacity');
    this.gLimit = get('g_limit_pos');
    this.maxMach = get('max_mach');
    this.hasAfterburner = get('ab_thrust_sl') > get('max_thrust_sl') * 1.001;
  }

  /** Validate untrusted JSON; throws `AircraftDataError` listing every problem found. */
  static fromJson(raw: unknown, source = 'aircraft json'): AircraftDefinition {
    const problems: string[] = [];
    const o = (raw ?? {}) as Partial<AircraftJson>;
    if (typeof raw !== 'object' || raw === null) throw new AircraftDataError(source, ['not an object']);
    if (!Number.isInteger(o.id) || (o.id as number) < 0) problems.push('id must be a non-negative integer');
    if (typeof o.key !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(o.key)) problems.push('key must be kebab-case text');
    if (typeof o.displayName !== 'string' || o.displayName.length === 0) problems.push('displayName is required');
    if (typeof o.description !== 'string') problems.push('description must be text');
    const loadout = o.loadout;
    if (loadout) {
      for (const mount of ['wing', 'pod'] as const) {
        const rule = loadout[mount];
        if (!rule || typeof rule.enabled !== 'boolean' || !Number.isInteger(rule.slotLimit) || rule.slotLimit < 0 || rule.slotLimit > 12 || !isNum(rule.capacity) || rule.capacity < 0 || rule.capacity > 30) problems.push('loadout.' + mount + ' must define enabled, slotLimit 0..12 and capacity 0..30');
        if (rule && !rule.enabled && (rule.slotLimit !== 0 || rule.capacity !== 0)) problems.push('loadout.' + mount + ' disabled mounts must have zero limits');
      }
      const g = loadout.gameplay;
      if (!g || !isNum(g.accelerationPenaltyPerUnit) || g.accelerationPenaltyPerUnit < 0 || g.accelerationPenaltyPerUnit > 0.03 || !isNum(g.handlingPenaltyPerUnit) || g.handlingPenaltyPerUnit < 0 || g.handlingPenaltyPerUnit > 0.03 || !isNum(g.maxPenalty) || g.maxPenalty < 0 || g.maxPenalty > 0.2) problems.push('loadout.gameplay values are outside safe arcade tuning bounds');
    }
    const c = o.cockpit;
    if (!c || !Array.isArray(c.eyeOffset) || c.eyeOffset.length !== 3 || !c.eyeOffset.every(isNum)) {
      problems.push('cockpit.eyeOffset must be [x, y, z]');
    }
    if (!c || !isNum(c.fovDeg) || c.fovDeg < 30 || c.fovDeg > 120) problems.push('cockpit.fovDeg must be 30..120');
    if (c?.podCamera && (!Array.isArray(c.podCamera.offset) || c.podCamera.offset.length !== 3 || !c.podCamera.offset.every(isNum) || !isNum(c.podCamera.fovDeg) || c.podCamera.fovDeg < 25 || c.podCamera.fovDeg > 100)) problems.push('cockpit.podCamera must contain offset [x,y,z] and fovDeg 25..100');
    const exhaust = o.effects?.exhaust;
    if (!exhaust || !Array.isArray(exhaust.nozzles) || exhaust.nozzles.length < 1 || exhaust.nozzles.length > 8 ||
        !exhaust.nozzles.every((point) => Array.isArray(point) && point.length === 3 && point.every(isNum))) {
      problems.push('effects.exhaust.nozzles must contain 1..8 body-frame [x, y, z] points');
    }
    const isColor = (value: unknown): boolean => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
    if (exhaust) {
      if (!isColor(exhaust.flameColor)) problems.push('effects.exhaust.flameColor must be a #RRGGBB color');
      if (!isColor(exhaust.coreColor)) problems.push('effects.exhaust.coreColor must be a #RRGGBB color');
      if (!isColor(exhaust.smokeColor)) problems.push('effects.exhaust.smokeColor must be a #RRGGBB color');
      if (!isNum(exhaust.length) || exhaust.length < 0.2 || exhaust.length > 5) problems.push('effects.exhaust.length must be 0.2..5');
      if (!isNum(exhaust.width) || exhaust.width < 0.05 || exhaust.width > 1.2) problems.push('effects.exhaust.width must be 0.05..1.2');
      if (!isNum(exhaust.afterburnerMultiplier) || exhaust.afterburnerMultiplier < 1 || exhaust.afterburnerMultiplier > 4) problems.push('effects.exhaust.afterburnerMultiplier must be 1..4');
      if (!isNum(exhaust.smokeDensity) || exhaust.smokeDensity < 0 || exhaust.smokeDensity > 1) problems.push('effects.exhaust.smokeDensity must be 0..1');
      if (!isNum(exhaust.powerThreshold) || exhaust.powerThreshold < 0 || exhaust.powerThreshold > 0.9) problems.push('effects.exhaust.powerThreshold must be 0..0.9');
    }
    if (o.aliases !== undefined && (!Array.isArray(o.aliases) || !o.aliases.every((a) => typeof a === 'string'))) {
      problems.push('aliases must be an array of strings');
    }
    if (o.specs) {
      const s = o.specs;
      for (const k of ['emptyMassKg','mtowKg','payloadKg','fuelKg','cruiseBurnKgMin','boostBurnKgMin','maxMach','gPositive','gNegative','thrustKN','ceilingM','rangeKm'] as const) {
        if (!isNum(s[k])) problems.push(`specs.${k} must be a finite number`);
      }
      if (isNum(s.mtowKg) && isNum(s.emptyMassKg) && s.mtowKg < s.emptyMassKg) problems.push('specs.mtowKg must be >= emptyMassKg');
      if (s.countermeasures && (!Number.isInteger(s.countermeasures.chaff) || s.countermeasures.chaff < 0 || !Number.isInteger(s.countermeasures.flare) || s.countermeasures.flare < 0)) {
        problems.push('specs.countermeasures must hold non-negative integer chaff/flare counts');
      }
    }
    const p = o.physics;
    if (!p || typeof p !== 'object') {
      problems.push('physics block missing');
    } else {
      for (const k of PHYSICS_KEYS) if (!isNum(p[k])) problems.push(`physics.${k} must be a finite number`);
      const known = new Set([...PHYSICS_KEYS, 'hull']);
      for (const k of Object.keys(p)) if (!known.has(k)) problems.push(`physics.${k} is not a known parameter`);
      const h = p.hull;
      const okHull =
        Array.isArray(h) && h.length >= 1 && h.length <= MAX_HULL_POINTS &&
        h.every((pt) => Array.isArray(pt) && pt.length === 3 && pt.every(isNum));
      if (!okHull) problems.push(`physics.hull must be 1..${MAX_HULL_POINTS} points of [x, y, z]`);
    }
    if (problems.length > 0) throw new AircraftDataError(source, problems);
    return new AircraftDefinition(o as AircraftJson);
  }

  /**
   * Flat array for the WASM `sim_param_alloc` / `sim_aircraft_commit` pair.
   * Optional overrides fold trait / pod effects (supercruise thrust, thrust
   * vectoring alpha tolerance, drop-tank fuel, pod drag and mass) into the
   * same scalar layout; omitted fields keep the JSON values untouched.
   */
  toPhysicsArray(overrides: PhysicsOverrides = {}): Float64Array {
    const scalars = [...this.scalars];
    const adjust = (key: string, fn: (value: number) => number): void => {
      const index = PHYSICS_KEYS.indexOf(key);
      if (index >= 0) scalars[index] = fn(scalars[index]);
    };
    if (overrides.massKgDelta) adjust('empty_mass', (v) => v + overrides.massKgDelta!);
    if (overrides.fuelKgDelta) adjust('fuel_capacity', (v) => v + overrides.fuelKgDelta!);
    if (overrides.cd0Delta) adjust('cd0', (v) => Math.max(0.004, v + overrides.cd0Delta!));
    if (overrides.cdWaveFactor) adjust('cd_wave', (v) => v * overrides.cdWaveFactor!);
    if (overrides.inducedKFactor) adjust('induced_k', (v) => v * overrides.inducedKFactor!);
    if (overrides.clAlphaFactor) adjust('cl_alpha', (v) => v * overrides.clAlphaFactor!);
    if (overrides.milThrustFactor) adjust('max_thrust_sl', (v) => v * overrides.milThrustFactor!);
    if (overrides.alphaStallDeltaRad) {
      adjust('alpha_stall', (v) => Math.min(0.95, v + overrides.alphaStallDeltaRad!));
    }
    return Float64Array.from([...scalars, ...this.hull]);
  }
}

export class AircraftRegistry {
  private readonly byId = new Map<number, AircraftDefinition>();
  private readonly byKey = new Map<string, AircraftDefinition>();

  register(def: AircraftDefinition): this {
    if (this.byId.has(def.id)) throw new Error(`Duplicate aircraft id ${def.id} (${def.key})`);
    if (this.byKey.has(def.key)) throw new Error(`Duplicate aircraft key ${def.key}`);
    this.byId.set(def.id, def);
    this.byKey.set(def.key, def);
    return this;
  }

  get(id: number): AircraftDefinition {
    const def = this.byId.get(id);
    if (!def) throw new Error(`Unknown aircraft id ${id}`);
    return def;
  }

  find(key: string): AircraftDefinition | undefined {
    return this.byKey.get(resolveAircraftKey(key));
  }

  /** All aircraft sorted by id. */
  list(): AircraftDefinition[] {
    return [...this.byId.values()].sort((a, b) => a.id - b.id);
  }

  /** The aircraft selected when nothing else is chosen: the lowest id. */
  get default(): AircraftDefinition {
    const first = this.list()[0];
    if (!first) throw new Error('No aircraft registered');
    return first;
  }

  /** Build a registry from `{ path: parsed json }` (the shape `import.meta.glob(..., { eager: true })` returns). */
  static fromModules(modules: Record<string, unknown>): AircraftRegistry {
    const reg = new AircraftRegistry();
    for (const [path, json] of Object.entries(modules)) reg.register(AircraftDefinition.fromJson(json, path));
    return reg;
  }
}

export const aircraftRegistry = AircraftRegistry.fromModules(
  import.meta.glob('./data/*.json', { eager: true, import: 'default' }),
);

export const AIRCRAFT: readonly AircraftDefinition[] = aircraftRegistry.list();

export function getAircraft(id: number): AircraftDefinition {
  return aircraftRegistry.get(id);
}
