/**
 * Pure effects model (batch D6): quality tiers, exhaust plume / missile smoke /
 * explosion / decoy / contrail parameter mappings, and a fixed-capacity particle
 * pool. No THREE (or DOM rendering) dependency — the renderer reads these numbers
 * and drives meshes / point buffers from them, so every mapping is unit-testable
 * in node.
 *
 * Coordinator integration sketch:
 *   const quality = loadEffectsQuality();               // persisted or auto-estimated
 *   const preset = EFFECTS_QUALITY_PRESETS[quality];    // budgets for this frame
 *   const plume = plumeParameters({ power, afterburner, altitudeM, mach, throttle });
 *   const smoke = missileSmokeParameters(definition, missile.age);
 *   pool.spawn({ position, velocity, life, size, growth, drag, alpha });
 *   pool.update(dt); // then copy pool.positions / sizes / alphas into a BufferGeometry
 *
 * Conventions: every numeric output is finite and clamped to its documented range,
 * even for NaN / Infinity / out-of-range inputs (bad input degrades to the nearest
 * sane value instead of poisoning a buffer). "Factor" outputs are multipliers on a
 * renderer-chosen base size; opacities / mixes / intensities are 0..1 unless noted.
 */

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

const finiteOr = (value: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, finiteOr(value, min)));

const clamp01 = (value: number): number => clamp(value, 0, 1);

/** Smooth 0..1 ramp between edge0 and edge1 (edge1 <= edge0 acts as a step). */
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  if (edge1 <= edge0) return finiteOr(value, edge0) >= edge1 ? 1 : 0;
  const t = clamp01((finiteOr(value, edge0) - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

// ---------------------------------------------------------------------------
// 1. Effects quality tiers
// ---------------------------------------------------------------------------

export type EffectsQuality = 'low' | 'medium' | 'high';

/** What a settings UI stores: an explicit tier, or 'auto' to estimate per device. */
export type EffectsQualitySetting = EffectsQuality | 'auto';

export const EFFECTS_QUALITY_ORDER: readonly EffectsQuality[] = ['low', 'medium', 'high'];

export const EFFECTS_QUALITY_KEY = 'cfs:effects-quality';

export interface EffectsQualityPreset {
  /** Hard cap on simultaneously alive effect particles (all emitters combined). */
  particleBudget: number;
  /** Smoke particles kept per missile trail. */
  smokePerMissile: number;
  /** Particles spawned by one explosion. */
  explosionParticles: number;
  /** Debris particles spawned by one explosion. */
  debrisParticles: number;
  /** Particles per chaff/flare decoy cloud. */
  decoyParticles: number;
  /** Nested exhaust-plume shells per nozzle. */
  plumeLayers: number;
  /** Maximum Mach discs drawn in one afterburner plume. */
  machDiscs: number;
  /** Cannon tracer glow intensity, 0 (plain tracer) .. 1 (full glow sprite). */
  tracerGlow: number;
  /** Contrail / wingtip-vortex intensity scale, 0..1. */
  contrail: number;
  /** Upper bound for renderer pixel ratio at this tier. */
  pixelRatioCap: number;
}

/**
 * Every field grows monotonically low -> medium -> high. `low` is sized for a
 * phone: ~1.2k particles total, 2 plume shells, no tracer glow, pixel ratio 1.
 */
export const EFFECTS_QUALITY_PRESETS = {
  low: {
    particleBudget: 1200,
    smokePerMissile: 24,
    explosionParticles: 60,
    debrisParticles: 20,
    decoyParticles: 16,
    plumeLayers: 2,
    machDiscs: 3,
    tracerGlow: 0,
    contrail: 0.3,
    pixelRatioCap: 1,
  },
  medium: {
    particleBudget: 4000,
    smokePerMissile: 64,
    explosionParticles: 160,
    debrisParticles: 60,
    decoyParticles: 40,
    plumeLayers: 3,
    machDiscs: 6,
    tracerGlow: 0.6,
    contrail: 0.7,
    pixelRatioCap: 1.5,
  },
  high: {
    particleBudget: 10000,
    smokePerMissile: 128,
    explosionParticles: 320,
    debrisParticles: 140,
    decoyParticles: 80,
    plumeLayers: 4,
    machDiscs: 10,
    tracerGlow: 1,
    contrail: 1,
    pixelRatioCap: 2,
  },
} as const satisfies Record<EffectsQuality, EffectsQualityPreset>;

export const isEffectsQuality = (value: unknown): value is EffectsQuality =>
  value === 'low' || value === 'medium' || value === 'high';

/**
 * Parse a persisted / UI value into a tier. Accepts the plain string written by
 * saveEffectsQuality ('low'), a JSON-quoted string ('"low"'), or an object with a
 * `quality` field; anything else (including 'auto') returns null.
 */
export function parseEffectsQuality(raw: unknown): EffectsQuality | null {
  if (isEffectsQuality(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (isEffectsQuality(trimmed)) return trimmed;
    try {
      return parseEffectsQuality(JSON.parse(trimmed) as unknown);
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && raw !== null && 'quality' in raw) {
    return parseEffectsQuality((raw as { quality: unknown }).quality);
  }
  return null;
}

/**
 * Pure resolution of a setting to the tier actually used. An explicit tier always
 * wins (the user may force 'high' on a phone); 'auto' / missing / invalid values
 * fall back to 'low' on mobile-like devices and the safe 'medium' elsewhere.
 */
export function resolveEffectsQuality(
  setting: EffectsQualitySetting | string | null | undefined,
  isMobileLike: boolean,
): EffectsQuality {
  const explicit = parseEffectsQuality(setting);
  if (explicit) return explicit;
  return isMobileLike ? 'low' : 'medium';
}

export interface EffectsQualityHints {
  hardwareConcurrency?: number;
  devicePixelRatio?: number;
  isMobileLike?: boolean;
}

/**
 * Coarse first-run estimate from device hints. With no hints it reads
 * navigator.hardwareConcurrency / window.devicePixelRatio in a browser and
 * returns 'medium' anywhere else (node, workers without window); never throws.
 * Mobile-like devices and <= 4 cores get 'low'; >= 8 cores at a modest pixel
 * ratio get 'high'; everything else 'medium'.
 */
export function defaultEffectsQuality(hints?: EffectsQualityHints): EffectsQuality {
  let cores = hints?.hardwareConcurrency;
  let dpr = hints?.devicePixelRatio;
  let mobile = hints?.isMobileLike;
  if (hints === undefined) {
    if (typeof window === 'undefined') return 'medium';
    try {
      cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined;
      dpr = window.devicePixelRatio;
      mobile =
        typeof window.matchMedia === 'function'
        && window.matchMedia('(pointer: coarse)').matches
        && Math.min(window.screen?.width ?? Infinity, window.screen?.height ?? Infinity) < 900;
    } catch {
      return 'medium';
    }
  }
  if (mobile) return 'low';
  const coreCount = typeof cores === 'number' && Number.isFinite(cores) ? cores : undefined;
  const pixelRatio = typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (coreCount !== undefined && coreCount <= 4) return 'low';
  // A very dense display multiplies fill cost; only a many-core machine shrugs it off.
  if (pixelRatio >= 2.75 && (coreCount === undefined || coreCount < 12)) return 'low';
  if (coreCount !== undefined && coreCount >= 8 && pixelRatio < 2.5) return 'high';
  return 'medium';
}

/** Minimal storage shape so tests / non-browser callers can inject a fake. */
export interface EffectsQualityStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const defaultStorage = (): EffectsQualityStorage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // privacy mode etc.
  }
};

/**
 * Load the persisted tier ('cfs:effects-quality'); when nothing valid is stored,
 * fall back to the device estimate. Without a window (node / SSR) and without an
 * injected storage this returns 'medium'. Never throws.
 */
export function loadEffectsQuality(
  storage: EffectsQualityStorage | null | undefined = undefined,
): EffectsQuality {
  const store = storage === undefined ? defaultStorage() : storage;
  if (store) {
    try {
      const stored = parseEffectsQuality(store.getItem(EFFECTS_QUALITY_KEY));
      if (stored) return stored;
    } catch {
      // fall through to the estimate
    }
  }
  if (typeof window === 'undefined') return 'medium';
  return defaultEffectsQuality();
}

/**
 * Persist a tier as the plain string ('low' | 'medium' | 'high') under
 * 'cfs:effects-quality' and return the tier actually stored. Invalid runtime
 * values degrade to 'medium'; storage failures are swallowed. Never throws.
 */
export function saveEffectsQuality(
  quality: EffectsQuality,
  storage: EffectsQualityStorage | null | undefined = undefined,
): EffectsQuality {
  const resolved: EffectsQuality = isEffectsQuality(quality) ? quality : 'medium';
  const store = storage === undefined ? defaultStorage() : storage;
  if (store) {
    try {
      store.setItem(EFFECTS_QUALITY_KEY, resolved);
    } catch {
      // persistence is best-effort
    }
  }
  return resolved;
}

/**
 * The explicitly persisted tier, or null when unset/invalid ('auto').
 * Unlike loadEffectsQuality this never substitutes the device estimate, so
 * a settings select can show 'auto' faithfully. Never throws.
 */
export function storedEffectsQuality(
  storage: EffectsQualityStorage | null | undefined = undefined,
): EffectsQuality | null {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return null;
  try {
    return parseEffectsQuality(store.getItem(EFFECTS_QUALITY_KEY));
  } catch {
    return null;
  }
}

/** Forget the persisted tier (back to 'auto'). Never throws. */
export function clearEffectsQuality(
  storage: EffectsQualityStorage | null | undefined = undefined,
): void {
  const store = storage === undefined ? defaultStorage() : storage;
  try {
    store?.removeItem?.(EFFECTS_QUALITY_KEY);
  } catch {
    // persistence is best-effort
  }
}

// ---------------------------------------------------------------------------
// 2. Engine exhaust plume
// ---------------------------------------------------------------------------

export interface PlumeInput {
  /** Spooled engine power, 0..1. The plume collapses toward invisible as it -> 0. */
  power: number;
  /** Afterburner lit. Only then do Mach discs appear. */
  afterburner: boolean;
  /** Altitude in metres; thin air stretches, widens and blues the plume. */
  altitudeM?: number;
  /** Flight Mach number; widens Mach-disc spacing. */
  mach?: number;
  /** Commanded throttle 0..1 (defaults to power); spools the plume up/down a little. */
  throttle?: number;
}

export interface PlumeParameters {
  /** Plume length multiplier on the renderer's base length, 0..3.2. */
  lengthFactor: number;
  /** Plume width multiplier on the nozzle diameter, 0..2.2. */
  widthFactor: number;
  /** Mach discs to draw, integer 0..10 (0 unless the afterburner is lit). */
  machDiscCount: number;
  /** Spacing multiplier between discs, 0 when there are none, else ~0.6..1.8. */
  machDiscSpacingFactor: number;
  /** Core colour mix, 0 = orange, 1 = blue-white. */
  coreColorMix: number;
  /** Core opacity, 0..1 (thinner at altitude). */
  opacity: number;
  /** Flicker / noise amount for the renderer, 0..1. */
  turbulence: number;
}

export function plumeParameters(input: PlumeInput): PlumeParameters {
  const power = clamp01(input?.power ?? 0);
  const throttle = clamp01(input?.throttle ?? power);
  const afterburner = input?.afterburner === true;
  const altitudeNorm = smoothstep(0, 12000, clamp(input?.altitudeM ?? 0, 0, 20000));
  const mach = clamp(input?.mach ?? 0, 0, 3);

  // Power dominates; throttle only trims, so a spooled-down engine (power ~0)
  // has essentially no plume whatever the lever says.
  const effective = power * (0.55 + 0.45 * throttle);
  const burnerBoost = afterburner ? smoothstep(0.5, 0.85, power) : 0;

  const lengthFactor = clamp(
    effective * (0.9 + 1.1 * burnerBoost) * (1 + 0.35 * altitudeNorm) * (1 + 0.08 * mach),
    0,
    3.2,
  );
  const widthFactor = clamp(
    effective * (0.75 + 0.25 * burnerBoost) * (1 + 0.6 * altitudeNorm),
    0,
    2.2,
  );

  // Mach discs need a lit, well-spooled afterburner; count grows with power/Mach.
  const machDiscCount = afterburner && power > 0.55
    ? Math.round(clamp(2 + 5 * burnerBoost + 2 * clamp01(mach / 2), 1, 10))
    : 0;
  const machDiscSpacingFactor = machDiscCount > 0
    ? clamp(0.6 + 0.45 * mach + 0.25 * altitudeNorm, 0.6, 1.8)
    : 0;

  const coreColorMix = clamp01(
    0.12 + 0.45 * burnerBoost + 0.35 * altitudeNorm + 0.08 * clamp01(mach / 2),
  );
  const opacity = clamp01(
    effective * (0.6 + 0.4 * burnerBoost) * (1 - 0.35 * altitudeNorm),
  );
  const turbulence = clamp01(
    effective * (0.25 + 0.45 * burnerBoost + 0.2 * clamp01(mach / 2) + 0.15 * altitudeNorm),
  );

  return {
    lengthFactor,
    widthFactor,
    machDiscCount,
    machDiscSpacingFactor,
    coreColorMix,
    opacity,
    turbulence,
  };
}

// ---------------------------------------------------------------------------
// 3. Missile motor smoke
// ---------------------------------------------------------------------------

export type MissileSmokePhase = 'boost' | 'sustain' | 'coast' | 'glide';

export interface MissileSmokeDefinition {
  /** Boost motor burn time, seconds. 0 = unpowered glide weapon (never smokes). */
  burnTime: number;
  /** Sustainer burn time after boost, seconds. */
  sustainTime: number;
  /** Boost acceleration, m/s^2 — harder boost, denser smoke. */
  boostAcceleration: number;
  /** Sustainer acceleration, m/s^2. */
  sustainAcceleration: number;
}

export interface MissileSmokeParameters {
  phase: MissileSmokePhase;
  /** Smoke particles to emit per second (before quality scaling); 0 = no smoke. */
  smokeRate: number;
  /** Motor plume length multiplier; 0 when the motor is not burning. */
  plumeLength: number;
  /** Motor plume opacity, 0..1. */
  plumeOpacity: number;
}

/**
 * Phase boundaries mirror the simulation's propulsion (age <= burnTime is boost,
 * then sustain, then drag-only coast). A glide weapon (burnTime 0) is 'glide'
 * for its whole flight and never smokes; coast is smokeless too.
 */
export function missileSmokeParameters(
  definition: MissileSmokeDefinition,
  age: number,
): MissileSmokeParameters {
  const burnTime = Math.max(0, finiteOr(definition?.burnTime ?? 0, 0));
  const sustainTime = Math.max(0, finiteOr(definition?.sustainTime ?? 0, 0));
  const t = Math.max(0, finiteOr(age, 0));

  if (burnTime <= 0) {
    return { phase: 'glide', smokeRate: 0, plumeLength: 0, plumeOpacity: 0 };
  }
  if (t <= burnTime) {
    const intensity = clamp01((definition?.boostAcceleration ?? 0) / 400);
    return {
      phase: 'boost',
      smokeRate: 60 + 40 * intensity,
      plumeLength: 2.2 + 1.0 * intensity,
      plumeOpacity: 0.8 + 0.15 * intensity,
    };
  }
  if (t <= burnTime + sustainTime) {
    const intensity = clamp01((definition?.sustainAcceleration ?? 0) / 80);
    return {
      phase: 'sustain',
      smokeRate: 18 + 22 * intensity,
      plumeLength: 1.2 + 0.6 * intensity,
      plumeOpacity: 0.45 + 0.2 * intensity,
    };
  }
  return { phase: 'coast', smokeRate: 0, plumeLength: 0, plumeOpacity: 0 };
}

// ---------------------------------------------------------------------------
// 4. Fixed-capacity particle pool
// ---------------------------------------------------------------------------

/** Absolute ceiling for one pool, whatever capacity was requested. */
export const PARTICLE_POOL_MAX_CAPACITY = 20000;

export interface ParticleSpawn {
  position: readonly [number, number, number];
  velocity?: readonly [number, number, number];
  /** Lifetime in seconds; <= 0 (or non-finite) spawns nothing. */
  life: number;
  /** Initial size (renderer units). Default 1. */
  size?: number;
  /** Size growth per second (smoke expansion). Default 0. */
  growth?: number;
  /** Gravity multiplier for this particle. Default 1; 0 = floats, negative = rises. */
  gravityScale?: number;
  /** Exponential velocity damping per second. Default: the pool's drag. */
  drag?: number;
  /** Peak alpha, 0..1, faded linearly to 0 over the life. Default 1. */
  alpha?: number;
}

export interface ParticlePoolOptions {
  /** Gravity in m/s^2 pulling -Y. Default 9.81; 0 disables it. */
  gravity?: number;
  /** Default exponential velocity damping per second. Default 0. */
  drag?: number;
}

/**
 * Structure-of-arrays particle pool with a hard capacity: spawning into a full
 * pool overwrites the oldest particle (ring cursor), so aliveCount can never
 * exceed capacity and update() allocates nothing. The renderer copies
 * positions / sizes / alphas (dead slots have alpha 0) into its buffers.
 */
export class ParticlePool {
  readonly capacity: number;
  readonly positions: Float32Array;
  readonly velocities: Float32Array;
  readonly ages: Float32Array;
  readonly lifetimes: Float32Array;
  /** Current size per slot (base size + growth * age). */
  readonly sizes: Float32Array;
  /** Current alpha per slot; 0 for dead slots. */
  readonly alphas: Float32Array;
  readonly alive: Uint8Array;

  private readonly baseSizes: Float32Array;
  private readonly growthRates: Float32Array;
  private readonly gravityScales: Float32Array;
  private readonly drags: Float32Array;
  private readonly baseAlphas: Float32Array;
  private readonly gravity: number;
  private readonly defaultDrag: number;
  private cursor = 0;
  private aliveTotal = 0;
  private spawnedTotal = 0;

  constructor(capacity = 1024, options: ParticlePoolOptions = {}) {
    this.capacity = clamp(Math.floor(finiteOr(capacity, 0)), 0, PARTICLE_POOL_MAX_CAPACITY);
    this.positions = new Float32Array(this.capacity * 3);
    this.velocities = new Float32Array(this.capacity * 3);
    this.ages = new Float32Array(this.capacity);
    this.lifetimes = new Float32Array(this.capacity);
    this.sizes = new Float32Array(this.capacity);
    this.alphas = new Float32Array(this.capacity);
    this.alive = new Uint8Array(this.capacity);
    this.baseSizes = new Float32Array(this.capacity);
    this.growthRates = new Float32Array(this.capacity);
    this.gravityScales = new Float32Array(this.capacity);
    this.drags = new Float32Array(this.capacity);
    this.baseAlphas = new Float32Array(this.capacity);
    this.gravity = finiteOr(options.gravity ?? 9.81, 9.81);
    this.defaultDrag = Math.max(0, finiteOr(options.drag ?? 0, 0));
  }

  get aliveCount(): number {
    return this.aliveTotal;
  }

  /** Total successful spawns since construction / clear (diagnostics + tests). */
  get totalSpawned(): number {
    return this.spawnedTotal;
  }

  isAlive(index: number): boolean {
    return index >= 0 && index < this.capacity && this.alive[index] === 1;
  }

  /**
   * Spawn one particle, overwriting the oldest slot when the pool is full.
   * Returns the slot index, or -1 when capacity is 0 or life is not positive.
   */
  spawn(init: ParticleSpawn): number {
    if (this.capacity === 0 || !init) return -1;
    const life = finiteOr(init.life, 0);
    if (life <= 0) return -1;
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    if (this.alive[i] === 0) this.aliveTotal += 1;
    this.alive[i] = 1;
    this.spawnedTotal += 1;

    const p = init.position ?? [0, 0, 0];
    const v = init.velocity ?? [0, 0, 0];
    this.positions[i * 3] = finiteOr(p[0], 0);
    this.positions[i * 3 + 1] = finiteOr(p[1], 0);
    this.positions[i * 3 + 2] = finiteOr(p[2], 0);
    this.velocities[i * 3] = finiteOr(v[0], 0);
    this.velocities[i * 3 + 1] = finiteOr(v[1], 0);
    this.velocities[i * 3 + 2] = finiteOr(v[2], 0);
    this.ages[i] = 0;
    this.lifetimes[i] = life;
    this.baseSizes[i] = Math.max(0, finiteOr(init.size ?? 1, 1));
    this.sizes[i] = this.baseSizes[i];
    this.growthRates[i] = finiteOr(init.growth ?? 0, 0);
    this.gravityScales[i] = finiteOr(init.gravityScale ?? 1, 1);
    this.drags[i] = Math.max(0, finiteOr(init.drag ?? this.defaultDrag, this.defaultDrag));
    this.baseAlphas[i] = clamp01(init.alpha ?? 1);
    this.alphas[i] = this.baseAlphas[i];
    return i;
  }

  /**
   * Advance every alive particle by dt seconds (ageing, gravity, exponential
   * drag, semi-implicit Euler position). Non-positive / non-finite dt is a
   * no-op. Returns the alive count after the step.
   */
  update(dt: number): number {
    if (!Number.isFinite(dt) || dt <= 0 || this.aliveTotal === 0) return this.aliveTotal;
    for (let i = 0; i < this.capacity; i++) {
      if (this.alive[i] === 0) continue;
      const age = this.ages[i] + dt;
      this.ages[i] = age;
      if (age >= this.lifetimes[i]) {
        this.alive[i] = 0;
        this.alphas[i] = 0;
        this.aliveTotal -= 1;
        continue;
      }
      const dragFactor = Math.exp(-this.drags[i] * dt);
      const vx = this.velocities[i * 3] * dragFactor;
      const vy = (this.velocities[i * 3 + 1] - this.gravity * this.gravityScales[i] * dt) * dragFactor;
      const vz = this.velocities[i * 3 + 2] * dragFactor;
      this.velocities[i * 3] = vx;
      this.velocities[i * 3 + 1] = vy;
      this.velocities[i * 3 + 2] = vz;
      this.positions[i * 3] += vx * dt;
      this.positions[i * 3 + 1] += vy * dt;
      this.positions[i * 3 + 2] += vz * dt;
      this.sizes[i] = Math.max(0, this.baseSizes[i] + this.growthRates[i] * age);
      this.alphas[i] = this.baseAlphas[i] * (1 - age / this.lifetimes[i]);
    }
    return this.aliveTotal;
  }

  /** Kill every particle and reset the overwrite cursor. Capacity is unchanged. */
  clear(): void {
    this.alive.fill(0);
    this.alphas.fill(0);
    this.ages.fill(0);
    this.aliveTotal = 0;
    this.spawnedTotal = 0;
    this.cursor = 0;
  }
}

// ---------------------------------------------------------------------------
// 5. Explosion staging
// ---------------------------------------------------------------------------

export interface ExplosionParameters {
  /** Fireball radius in world units: swells fast, peaks ~1/4 in, then shrinks. */
  fireballScale: number;
  /** Shockwave ring radius in world units: expands monotonically. */
  shockwaveScale: number;
  /** Smoke cloud radius in world units: grows late and keeps growing. */
  smokeScale: number;
  /** Debris shell radius in world units: expands monotonically, inside the shockwave. */
  debrisScale: number;
  fireballOpacity: number;
  shockwaveOpacity: number;
  smokeOpacity: number;
  debrisOpacity: number;
}

/**
 * Stage an explosion by progress 0..1 at the given blast radius (world units;
 * all scales are proportional to it). Fireball first, shockwave racing ahead,
 * smoke taking over the back half as the fireball fades out.
 */
export function explosionParameters(progress: number, radius: number): ExplosionParameters {
  const p = clamp01(progress);
  const r = Math.max(0, finiteOr(radius, 0));
  const easeOut = 1 - (1 - p) * (1 - p);

  const fireballScale = r
    * (0.15 + 1.35 * smoothstep(0, 0.25, p))
    * (1 - 0.7 * smoothstep(0.25, 1, p));
  const shockwaveScale = r * (0.3 + 2.7 * easeOut);
  const smokeScale = r * (0.4 + 1.8 * smoothstep(0.12, 1, p));
  const debrisScale = r * (0.2 + 2.2 * easeOut);

  const fireballOpacity = 1 - smoothstep(0.35, 1, p);
  const shockwaveOpacity = 0.7 * (1 - smoothstep(0.2, 0.9, p));
  // Smoke rises as the fireball dies, lingers, then thins — still present at p=1.
  const smokeOpacity = 0.8 * smoothstep(0.08, 0.55, p) * (1 - 0.45 * smoothstep(0.8, 1, p));
  const debrisOpacity = 0.9 * (1 - smoothstep(0.5, 1, p));

  return {
    fireballScale,
    shockwaveScale,
    smokeScale,
    debrisScale,
    fireballOpacity: clamp01(fireballOpacity),
    shockwaveOpacity: clamp01(shockwaveOpacity),
    smokeOpacity: clamp01(smokeOpacity),
    debrisOpacity: clamp01(debrisOpacity),
  };
}

// ---------------------------------------------------------------------------
// 6. Decoys and contrails
// ---------------------------------------------------------------------------

export type DecoyKind = 'chaff' | 'flare';

export interface DecoyVisualParameters {
  /**
   * Emissive brightness. Flares start well above 1 (additive glow) and burn
   * down; chaff is a dim glint that peaks mid-life as the cloud spreads.
   */
  brightness: number;
  /** Sprite / cloud size multiplier. */
  size: number;
  /** Cloud spread, 0..1 (chaff billows out; a flare stays a tight point). */
  spread: number;
  opacity: number;
}

/**
 * Visual staging for one decoy by age / life in seconds. Past its life a decoy
 * is invisible (brightness and opacity 0) with size/spread at their final values.
 */
export function decoyVisualParameters(
  kind: DecoyKind,
  age: number,
  life: number,
): DecoyVisualParameters {
  const lifeSeconds = finiteOr(life, 0);
  if (lifeSeconds <= 0) return { brightness: 0, size: 0, spread: 0, opacity: 0 };
  const t = clamp01(Math.max(0, finiteOr(age, 0)) / lifeSeconds);
  const expired = finiteOr(age, 0) >= lifeSeconds;

  if (kind === 'flare') {
    const burn = 1 - t;
    return {
      brightness: expired ? 0 : 2.6 * Math.pow(burn, 1.5),
      size: lerp(1.2, 0.6, t),
      spread: lerp(0.08, 0.35, t),
      opacity: expired ? 0 : 0.95 * Math.pow(burn, 0.7),
    };
  }
  // Chaff: a slowly billowing, dimly glinting cloud.
  return {
    brightness: expired ? 0 : 0.15 + 0.45 * Math.sin(Math.PI * t),
    size: lerp(0.6, 2.2, smoothstep(0, 1, t)),
    spread: smoothstep(0, 0.85, t),
    opacity: expired ? 0 : 0.55 * Math.sin(Math.PI * clamp01(t * 1.08)),
  };
}

export interface ContrailInput {
  altitudeM: number;
  mach: number;
  /** Load factor in g (sign ignored); hard manoeuvring sheds wingtip vortices. */
  loadFactor: number;
  /** Ambient humidity proxy 0..1. Default 0.65. */
  humidityProxy?: number;
}

export interface ContrailParameters {
  /** Wingtip-vortex visibility, 0..1 (high-g, humid, transonic-ish). */
  wingtipVortex: number;
  /** Engine condensation trail strength, 0..1 (high, fast, humid). */
  contrail: number;
}

export function contrailParameters(input: ContrailInput): ContrailParameters {
  const altitudeM = clamp(input?.altitudeM ?? 0, 0, 20000);
  const mach = clamp(input?.mach ?? 0, 0, 3);
  const load = Math.abs(finiteOr(input?.loadFactor ?? 1, 1));
  const humidity = clamp01(input?.humidityProxy ?? 0.65);

  const wingtipVortex = clamp01(
    smoothstep(1.8, 4.5, load)
    * smoothstep(0.25, 0.75, mach)
    * (0.35 + 0.65 * humidity),
  );
  const contrail = clamp01(
    smoothstep(7000, 11000, altitudeM)
    * smoothstep(0.55, 0.85, mach)
    * (0.25 + 0.75 * humidity),
  );
  return { wingtipVortex, contrail };
}
