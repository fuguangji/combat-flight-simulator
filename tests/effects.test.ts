import { describe, expect, it } from 'vitest';
import {
  clearEffectsQuality,
  contrailParameters,
  decoyVisualParameters,
  defaultEffectsQuality,
  EFFECTS_QUALITY_KEY,
  EFFECTS_QUALITY_ORDER,
  EFFECTS_QUALITY_PRESETS,
  explosionParameters,
  isEffectsQuality,
  loadEffectsQuality,
  missileSmokeParameters,
  parseEffectsQuality,
  PARTICLE_POOL_MAX_CAPACITY,
  ParticlePool,
  plumeParameters,
  resolveEffectsQuality,
  saveEffectsQuality,
  storedEffectsQuality,
  type EffectsQualityStorage,
} from '../src/rendering/effectsModel';

const fakeStorage = (initial: Record<string, string> = {}): EffectsQualityStorage & { data: Map<string, string> } => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
};

describe('effects quality presets', () => {
  it('every field grows monotonically low -> medium -> high', () => {
    const [low, medium, high] = EFFECTS_QUALITY_ORDER.map((q) => EFFECTS_QUALITY_PRESETS[q]);
    for (const key of Object.keys(low) as (keyof typeof low)[]) {
      expect(medium[key], key).toBeGreaterThan(low[key]);
      expect(high[key], key).toBeGreaterThan(medium[key]);
    }
  });

  it('low is phone-sized: small budget, no tracer glow, pixel ratio 1', () => {
    const low = EFFECTS_QUALITY_PRESETS.low;
    expect(low.particleBudget).toBeLessThanOrEqual(2000);
    expect(low.tracerGlow).toBe(0);
    expect(low.pixelRatioCap).toBe(1);
    expect(low.plumeLayers).toBeLessThan(EFFECTS_QUALITY_PRESETS.high.plumeLayers);
    expect(EFFECTS_QUALITY_PRESETS.high.pixelRatioCap).toBeLessThanOrEqual(2);
  });
});

describe('effects quality resolution and persistence', () => {
  it('explicit tiers always win, even on mobile-like devices', () => {
    expect(resolveEffectsQuality('high', true)).toBe('high');
    expect(resolveEffectsQuality('low', false)).toBe('low');
    expect(resolveEffectsQuality('medium', true)).toBe('medium');
  });

  it('auto / missing / invalid resolves to low on mobile, medium elsewhere', () => {
    for (const setting of ['auto', null, undefined, '', 'ultra'] as const) {
      expect(resolveEffectsQuality(setting, true)).toBe('low');
      expect(resolveEffectsQuality(setting, false)).toBe('medium');
    }
  });

  it('parses plain, JSON-quoted and object forms; rejects junk and auto', () => {
    expect(parseEffectsQuality('low')).toBe('low');
    expect(parseEffectsQuality('"high"')).toBe('high');
    expect(parseEffectsQuality({ quality: 'medium' })).toBe('medium');
    expect(parseEffectsQuality('auto')).toBeNull();
    expect(parseEffectsQuality('{not json')).toBeNull();
    expect(parseEffectsQuality(42)).toBeNull();
    expect(parseEffectsQuality(null)).toBeNull();
    expect(isEffectsQuality('high')).toBe(true);
    expect(isEffectsQuality('auto')).toBe(false);
  });

  it('round-trips through save/load under the documented key', () => {
    const storage = fakeStorage();
    expect(EFFECTS_QUALITY_KEY).toBe('cfs:effects-quality');
    expect(saveEffectsQuality('high', storage)).toBe('high');
    expect(storage.data.get(EFFECTS_QUALITY_KEY)).toBe('high');
    expect(loadEffectsQuality(storage)).toBe('high');
    saveEffectsQuality('low', storage);
    expect(loadEffectsQuality(storage)).toBe('low');
  });

  it('defaults to medium with no window, no storage, or corrupt storage', () => {
    // vitest runs in node: no window / localStorage here.
    expect(loadEffectsQuality()).toBe('medium');
    expect(loadEffectsQuality(null)).toBe('medium');
    expect(loadEffectsQuality(fakeStorage())).toBe('medium');
    expect(loadEffectsQuality(fakeStorage({ [EFFECTS_QUALITY_KEY]: 'garbage' }))).toBe('medium');
    expect(defaultEffectsQuality()).toBe('medium');
  });

  it('survives a throwing storage and invalid saves', () => {
    const broken: EffectsQualityStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(loadEffectsQuality(broken)).toBe('medium');
    expect(() => saveEffectsQuality('low', broken)).not.toThrow();
    const storage = fakeStorage();
    expect(saveEffectsQuality('ultra' as never, storage)).toBe('medium');
    expect(loadEffectsQuality(storage)).toBe('medium');
  });

  it('stored/clear report the explicit tier (auto = null) and never throw', () => {
    const storage = fakeStorage();
    expect(storedEffectsQuality(storage)).toBeNull();
    saveEffectsQuality('high', storage);
    expect(storedEffectsQuality(storage)).toBe('high');
    clearEffectsQuality(storage);
    expect(storedEffectsQuality(storage)).toBeNull();
    expect(storage.data.has(EFFECTS_QUALITY_KEY)).toBe(false);
    expect(storedEffectsQuality(fakeStorage({ [EFFECTS_QUALITY_KEY]: 'garbage' }))).toBeNull();
    const broken: EffectsQualityStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    // Regression: main.ts touched window.localStorage directly here, so a
    // privacy-mode throw broke the settings page wiring.
    expect(storedEffectsQuality(broken)).toBeNull();
    expect(() => clearEffectsQuality(broken)).not.toThrow();
    expect(storedEffectsQuality(null)).toBeNull();
    expect(() => clearEffectsQuality(null)).not.toThrow();
  });

  it('estimates the first-run tier from cores / pixel ratio / mobile hints', () => {
    expect(defaultEffectsQuality({ isMobileLike: true, hardwareConcurrency: 16 })).toBe('low');
    expect(defaultEffectsQuality({ hardwareConcurrency: 4 })).toBe('low');
    expect(defaultEffectsQuality({ hardwareConcurrency: 2, devicePixelRatio: 1 })).toBe('low');
    expect(defaultEffectsQuality({ hardwareConcurrency: 8, devicePixelRatio: 1 })).toBe('high');
    expect(defaultEffectsQuality({ hardwareConcurrency: 16, devicePixelRatio: 2 })).toBe('high');
    expect(defaultEffectsQuality({ hardwareConcurrency: 6, devicePixelRatio: 1 })).toBe('medium');
    expect(defaultEffectsQuality({ hardwareConcurrency: 8, devicePixelRatio: 3 })).toBe('low');
    expect(defaultEffectsQuality({})).toBe('medium');
  });
});

describe('plumeParameters', () => {
  const base = { power: 1, afterburner: false, altitudeM: 0, mach: 0.8, throttle: 1 };

  it('collapses toward zero as power drops, whatever the throttle says', () => {
    const idle = plumeParameters({ ...base, power: 0, throttle: 1, afterburner: true });
    expect(idle.lengthFactor).toBe(0);
    expect(idle.widthFactor).toBe(0);
    expect(idle.opacity).toBe(0);
    expect(idle.machDiscCount).toBe(0);
    const low = plumeParameters({ ...base, power: 0.1 });
    const high = plumeParameters(base);
    expect(low.lengthFactor).toBeLessThan(high.lengthFactor * 0.25);
  });

  it('only the afterburner makes Mach discs, and more power/Mach makes more', () => {
    expect(plumeParameters(base).machDiscCount).toBe(0);
    expect(plumeParameters(base).machDiscSpacingFactor).toBe(0);
    const burner = plumeParameters({ ...base, afterburner: true });
    expect(burner.machDiscCount).toBeGreaterThanOrEqual(3);
    expect(burner.lengthFactor).toBeGreaterThan(plumeParameters(base).lengthFactor);
    const slow = plumeParameters({ ...base, afterburner: true, mach: 0.2 });
    const fast = plumeParameters({ ...base, afterburner: true, mach: 2 });
    expect(fast.machDiscSpacingFactor).toBeGreaterThan(slow.machDiscSpacingFactor);
    expect(fast.machDiscCount).toBeGreaterThanOrEqual(slow.machDiscCount);
    // Lit but barely spooled: no discs yet.
    expect(plumeParameters({ ...base, afterburner: true, power: 0.4 }).machDiscCount).toBe(0);
  });

  it('high altitude stretches, widens, blues and thins the plume', () => {
    const sea = plumeParameters({ ...base, afterburner: true, altitudeM: 0 });
    const high = plumeParameters({ ...base, afterburner: true, altitudeM: 12000 });
    expect(high.lengthFactor).toBeGreaterThan(sea.lengthFactor);
    expect(high.widthFactor).toBeGreaterThan(sea.widthFactor);
    expect(high.coreColorMix).toBeGreaterThan(sea.coreColorMix);
    expect(high.opacity).toBeLessThan(sea.opacity);
    expect(sea.coreColorMix).toBeGreaterThan(0.3); // burner already blue-ish
    expect(plumeParameters(base).coreColorMix).toBeLessThan(sea.coreColorMix);
  });

  it('is monotonic in power and throttle, and every output stays bounded', () => {
    let previous = -1;
    for (const power of [0, 0.25, 0.5, 0.75, 1]) {
      const { lengthFactor } = plumeParameters({ ...base, power, throttle: power });
      expect(lengthFactor).toBeGreaterThan(previous);
      previous = lengthFactor;
    }
    expect(plumeParameters({ ...base, throttle: 1 }).lengthFactor)
      .toBeGreaterThan(plumeParameters({ ...base, throttle: 0 }).lengthFactor);

    for (const input of [
      { power: 5, afterburner: true, altitudeM: 99999, mach: 9, throttle: 3 },
      { power: Number.NaN, afterburner: true, altitudeM: Number.NaN, mach: Number.NaN, throttle: Number.NaN },
      { power: -1, afterburner: false, altitudeM: -500, mach: -2, throttle: -1 },
      { power: Infinity, afterburner: true, altitudeM: Infinity, mach: Infinity, throttle: Infinity },
    ]) {
      const p = plumeParameters(input);
      for (const value of Object.values(p)) expect(Number.isFinite(value)).toBe(true);
      expect(p.lengthFactor).toBeGreaterThanOrEqual(0);
      expect(p.lengthFactor).toBeLessThanOrEqual(3.2);
      expect(p.widthFactor).toBeLessThanOrEqual(2.2);
      expect(p.machDiscCount).toBeGreaterThanOrEqual(0);
      expect(p.machDiscCount).toBeLessThanOrEqual(10);
      expect(Number.isInteger(p.machDiscCount)).toBe(true);
      expect(p.coreColorMix).toBeGreaterThanOrEqual(0);
      expect(p.coreColorMix).toBeLessThanOrEqual(1);
      expect(p.opacity).toBeGreaterThanOrEqual(0);
      expect(p.opacity).toBeLessThanOrEqual(1);
      expect(p.turbulence).toBeGreaterThanOrEqual(0);
      expect(p.turbulence).toBeLessThanOrEqual(1);
    }
  });
});

describe('missileSmokeParameters', () => {
  const powered = { burnTime: 2, sustainTime: 5, boostAcceleration: 300, sustainAcceleration: 50 };

  it('walks boost -> sustain -> coast with boost the smokiest', () => {
    const boost = missileSmokeParameters(powered, 1);
    const sustain = missileSmokeParameters(powered, 4);
    const coast = missileSmokeParameters(powered, 30);
    expect(boost.phase).toBe('boost');
    expect(sustain.phase).toBe('sustain');
    expect(coast.phase).toBe('coast');
    expect(boost.smokeRate).toBeGreaterThan(sustain.smokeRate);
    expect(sustain.smokeRate).toBeGreaterThan(0);
    expect(coast.smokeRate).toBe(0);
    expect(coast.plumeLength).toBe(0);
    expect(coast.plumeOpacity).toBe(0);
    expect(boost.plumeLength).toBeGreaterThan(sustain.plumeLength);
    expect(boost.plumeOpacity).toBeGreaterThan(sustain.plumeOpacity);
  });

  it('phase boundaries match the simulation propulsion split', () => {
    expect(missileSmokeParameters(powered, 0).phase).toBe('boost');
    expect(missileSmokeParameters(powered, 2).phase).toBe('boost');
    expect(missileSmokeParameters(powered, 2.01).phase).toBe('sustain');
    expect(missileSmokeParameters(powered, 7).phase).toBe('sustain');
    expect(missileSmokeParameters(powered, 7.01).phase).toBe('coast');
    // No sustainer: boost straight to coast.
    const boostOnly = { ...powered, sustainTime: 0, sustainAcceleration: 0 };
    expect(missileSmokeParameters(boostOnly, 2.01).phase).toBe('coast');
  });

  it('a glide weapon (burnTime 0) never smokes at any age', () => {
    const glide = { burnTime: 0, sustainTime: 0, boostAcceleration: 0, sustainAcceleration: 0 };
    for (const age of [0, 0.5, 5, 60]) {
      const p = missileSmokeParameters(glide, age);
      expect(p.phase).toBe('glide');
      expect(p.smokeRate).toBe(0);
      expect(p.plumeLength).toBe(0);
      expect(p.plumeOpacity).toBe(0);
    }
  });

  it('harder motors smoke more; junk input stays finite and bounded', () => {
    const weak = missileSmokeParameters({ ...powered, boostAcceleration: 100 }, 1);
    const strong = missileSmokeParameters({ ...powered, boostAcceleration: 420 }, 1);
    expect(strong.smokeRate).toBeGreaterThan(weak.smokeRate);
    expect(strong.plumeOpacity).toBeLessThanOrEqual(1);
    const junk = missileSmokeParameters(
      { burnTime: Number.NaN, sustainTime: -1, boostAcceleration: Number.NaN, sustainAcceleration: Infinity },
      Number.NaN,
    );
    expect(junk.phase).toBe('glide');
    for (const value of [junk.smokeRate, junk.plumeLength, junk.plumeOpacity]) {
      expect(Number.isFinite(value)).toBe(true);
    }
  });
});

describe('ParticlePool', () => {
  it('enforces the capacity ceiling and never exceeds it alive', () => {
    expect(new ParticlePool(PARTICLE_POOL_MAX_CAPACITY * 10).capacity).toBe(PARTICLE_POOL_MAX_CAPACITY);
    expect(new ParticlePool(3.9).capacity).toBe(3);
    expect(new ParticlePool(0).capacity).toBe(0);
    const pool = new ParticlePool(4, { gravity: 0 });
    for (let n = 0; n < 25; n++) {
      pool.spawn({ position: [n, 0, 0], life: 100 });
      expect(pool.aliveCount).toBeLessThanOrEqual(4);
    }
    expect(pool.aliveCount).toBe(4);
    expect(pool.totalSpawned).toBe(25);
  });

  it('overwrites the oldest particle first when full', () => {
    const pool = new ParticlePool(3, { gravity: 0 });
    const slots = [0, 1, 2].map((n) => pool.spawn({ position: [n, 0, 0], life: 100 }));
    expect(slots).toEqual([0, 1, 2]);
    const reused = pool.spawn({ position: [99, 0, 0], life: 100 });
    expect(reused).toBe(0); // oldest slot
    expect(pool.positions[0]).toBe(99);
    expect(pool.positions[3]).toBe(1);
    expect(pool.aliveCount).toBe(3);
    expect(pool.spawn({ position: [100, 0, 0], life: 100 })).toBe(1);
    expect(pool.positions[3]).toBe(100);
  });

  it('integrates position, gravity and drag; ages out and fades alpha', () => {
    const pool = new ParticlePool(8);
    const falling = pool.spawn({ position: [0, 100, 0], velocity: [10, 0, 0], life: 2, alpha: 0.8 });
    pool.update(0.5);
    expect(pool.positions[falling * 3]).toBeCloseTo(5);
    expect(pool.positions[falling * 3 + 1]).toBeLessThan(100); // gravity pulled it down
    expect(pool.velocities[falling * 3 + 1]).toBeCloseTo(-9.81 * 0.5);
    expect(pool.alphas[falling]).toBeCloseTo(0.8 * 0.75);
    expect(pool.isAlive(falling)).toBe(true);
    pool.update(1.5);
    expect(pool.isAlive(falling)).toBe(false);
    expect(pool.alphas[falling]).toBe(0);
    expect(pool.aliveCount).toBe(0);

    const dragged = new ParticlePool(2, { gravity: 0 });
    const slot = dragged.spawn({ position: [0, 0, 0], velocity: [100, 0, 0], life: 10, drag: 2 });
    dragged.update(0.5);
    expect(dragged.velocities[slot * 3]).toBeCloseTo(100 * Math.exp(-1));
    expect(dragged.positions[slot * 3]).toBeLessThan(50);
    // gravityScale 0 floats; negative rises (hot smoke).
    const buoyant = new ParticlePool(2);
    const b = buoyant.spawn({ position: [0, 0, 0], life: 10, gravityScale: -0.5 });
    buoyant.update(1);
    expect(buoyant.positions[b * 3 + 1]).toBeGreaterThan(0);
  });

  it('grows size over life and clear() resets everything', () => {
    const pool = new ParticlePool(4, { gravity: 0 });
    const slot = pool.spawn({ position: [0, 0, 0], life: 4, size: 1, growth: 2 });
    pool.update(1);
    expect(pool.sizes[slot]).toBeCloseTo(3);
    pool.clear();
    expect(pool.aliveCount).toBe(0);
    expect(pool.totalSpawned).toBe(0);
    expect(pool.alphas[slot]).toBe(0);
    expect(pool.spawn({ position: [7, 0, 0], life: 1 })).toBe(0); // cursor reset
  });

  it('rejects dead-on-arrival spawns and ignores junk dt', () => {
    const pool = new ParticlePool(2, { gravity: 0 });
    expect(pool.spawn({ position: [0, 0, 0], life: 0 })).toBe(-1);
    expect(pool.spawn({ position: [0, 0, 0], life: Number.NaN })).toBe(-1);
    expect(new ParticlePool(0).spawn({ position: [0, 0, 0], life: 1 })).toBe(-1);
    const slot = pool.spawn({ position: [0, 0, 0], velocity: [1, 0, 0], life: 5 });
    for (const dt of [0, -1, Number.NaN, Infinity]) pool.update(dt);
    expect(pool.positions[slot * 3]).toBe(0);
    expect(pool.aliveCount).toBe(1);
  });
});

describe('explosionParameters', () => {
  it('fireball swells then shrinks while the shockwave only expands', () => {
    const start = explosionParameters(0, 10);
    const peak = explosionParameters(0.25, 10);
    const end = explosionParameters(1, 10);
    expect(peak.fireballScale).toBeGreaterThan(start.fireballScale);
    expect(peak.fireballScale).toBeGreaterThan(end.fireballScale);
    expect(end.fireballOpacity).toBe(0);
    expect(start.fireballOpacity).toBe(1);

    let previousShock = -1;
    let previousDebris = -1;
    for (let step = 0; step <= 10; step++) {
      const p = explosionParameters(step / 10, 10);
      expect(p.shockwaveScale).toBeGreaterThanOrEqual(previousShock);
      expect(p.debrisScale).toBeGreaterThanOrEqual(previousDebris);
      expect(p.shockwaveScale).toBeGreaterThan(p.debrisScale);
      previousShock = p.shockwaveScale;
      previousDebris = p.debrisScale;
    }
    expect(end.shockwaveScale).toBeCloseTo(30);
  });

  it('smoke takes over the back half as the fireball fades', () => {
    const early = explosionParameters(0.1, 10);
    const late = explosionParameters(0.7, 10);
    const end = explosionParameters(1, 10);
    expect(late.smokeOpacity).toBeGreaterThan(early.smokeOpacity);
    expect(late.smokeOpacity).toBeGreaterThan(late.fireballOpacity);
    expect(end.smokeScale).toBeGreaterThan(early.smokeScale);
    expect(end.smokeOpacity).toBeGreaterThan(0); // lingering smoke
    expect(end.smokeOpacity).toBeLessThan(late.smokeOpacity); // but thinning
  });

  it('scales with radius and clamps progress / junk input', () => {
    expect(explosionParameters(0.5, 20).fireballScale)
      .toBeCloseTo(explosionParameters(0.5, 10).fireballScale * 2);
    expect(explosionParameters(-1, 10)).toEqual(explosionParameters(0, 10));
    expect(explosionParameters(2, 10)).toEqual(explosionParameters(1, 10));
    const junk = explosionParameters(Number.NaN, Number.NaN);
    for (const value of Object.values(junk)) expect(Number.isFinite(value)).toBe(true);
    expect(explosionParameters(0.5, -10).fireballScale).toBe(0);
    for (let step = 0; step <= 10; step++) {
      const p = explosionParameters(step / 10, 10);
      for (const opacity of [p.fireballOpacity, p.shockwaveOpacity, p.smokeOpacity, p.debrisOpacity]) {
        expect(opacity).toBeGreaterThanOrEqual(0);
        expect(opacity).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('decoyVisualParameters', () => {
  it('a flare burns brightest at dispensing and dies down monotonically', () => {
    const fresh = decoyVisualParameters('flare', 0, 4);
    const mid = decoyVisualParameters('flare', 2, 4);
    const spent = decoyVisualParameters('flare', 4, 4);
    expect(fresh.brightness).toBeGreaterThan(1); // additive glow headroom
    expect(fresh.brightness).toBeGreaterThan(mid.brightness);
    expect(mid.brightness).toBeGreaterThan(0);
    expect(spent.brightness).toBe(0);
    expect(spent.opacity).toBe(0);
    expect(fresh.size).toBeGreaterThan(mid.size);
    expect(fresh.spread).toBeLessThan(0.2); // tight point of light
  });

  it('chaff billows out, glints mid-life, and stays dimmer than a flare', () => {
    const fresh = decoyVisualParameters('chaff', 0, 6);
    const mid = decoyVisualParameters('chaff', 3, 6);
    const end = decoyVisualParameters('chaff', 6, 6);
    expect(mid.size).toBeGreaterThan(fresh.size);
    expect(mid.spread).toBeGreaterThan(fresh.spread);
    expect(mid.brightness).toBeGreaterThan(fresh.brightness);
    expect(mid.brightness).toBeLessThan(decoyVisualParameters('flare', 0, 4).brightness);
    expect(mid.opacity).toBeGreaterThan(0);
    expect(mid.opacity).toBeLessThan(decoyVisualParameters('flare', 0, 4).opacity);
    expect(end.opacity).toBe(0);
    expect(end.brightness).toBe(0);
    expect(end.spread).toBe(1);
  });

  it('handles expired, negative-age and junk life inputs', () => {
    expect(decoyVisualParameters('flare', 99, 4).opacity).toBe(0);
    expect(decoyVisualParameters('flare', -1, 4)).toEqual(decoyVisualParameters('flare', 0, 4));
    expect(decoyVisualParameters('chaff', 1, 0)).toEqual({ brightness: 0, size: 0, spread: 0, opacity: 0 });
    const junk = decoyVisualParameters('flare', Number.NaN, Number.NaN);
    for (const value of Object.values(junk)) expect(Number.isFinite(value)).toBe(true);
  });
});

describe('contrailParameters', () => {
  it('wingtip vortices need g-load, speed and humidity', () => {
    const cruise = contrailParameters({ altitudeM: 3000, mach: 0.8, loadFactor: 1, humidityProxy: 1 });
    const pulling = contrailParameters({ altitudeM: 3000, mach: 0.8, loadFactor: 6, humidityProxy: 1 });
    expect(cruise.wingtipVortex).toBe(0);
    expect(pulling.wingtipVortex).toBe(1);
    const dry = contrailParameters({ altitudeM: 3000, mach: 0.8, loadFactor: 6, humidityProxy: 0 });
    expect(dry.wingtipVortex).toBeLessThan(pulling.wingtipVortex);
    const slow = contrailParameters({ altitudeM: 3000, mach: 0.2, loadFactor: 6, humidityProxy: 1 });
    expect(slow.wingtipVortex).toBe(0);
    // Negative g sheds vortices too.
    expect(contrailParameters({ altitudeM: 3000, mach: 0.8, loadFactor: -5, humidityProxy: 1 }).wingtipVortex)
      .toBeGreaterThan(0.9);
  });

  it('contrails need altitude and speed; low and slow leaves none', () => {
    const low = contrailParameters({ altitudeM: 1000, mach: 0.9, loadFactor: 1 });
    const high = contrailParameters({ altitudeM: 12000, mach: 0.9, loadFactor: 1 });
    const highSlow = contrailParameters({ altitudeM: 12000, mach: 0.4, loadFactor: 1 });
    expect(low.contrail).toBe(0);
    expect(high.contrail).toBeGreaterThan(0.6);
    expect(highSlow.contrail).toBe(0);
    const humid = contrailParameters({ altitudeM: 12000, mach: 0.9, loadFactor: 1, humidityProxy: 1 });
    const dry = contrailParameters({ altitudeM: 12000, mach: 0.9, loadFactor: 1, humidityProxy: 0 });
    expect(humid.contrail).toBe(1);
    expect(dry.contrail).toBeLessThan(humid.contrail);
    // Monotonic in altitude through the condensation band.
    let previous = -1;
    for (const altitudeM of [6000, 8000, 9000, 10000, 12000]) {
      const { contrail } = contrailParameters({ altitudeM, mach: 0.9, loadFactor: 1 });
      expect(contrail).toBeGreaterThanOrEqual(previous);
      previous = contrail;
    }
  });

  it('every output stays in 0..1 for junk input', () => {
    for (const input of [
      { altitudeM: 99999, mach: 9, loadFactor: 99, humidityProxy: 5 },
      { altitudeM: Number.NaN, mach: Number.NaN, loadFactor: Number.NaN, humidityProxy: Number.NaN },
      { altitudeM: -100, mach: -1, loadFactor: 0, humidityProxy: -1 },
    ]) {
      const p = contrailParameters(input);
      for (const value of Object.values(p)) {
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });
});
