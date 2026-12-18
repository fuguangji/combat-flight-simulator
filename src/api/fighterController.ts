import { aircraftRegistry, type AircraftDefinition } from '../aircraft/registry';
import { resolveAircraftEffects } from '../aircraft/pods';
import { PHYSICS_DT, PHYSICS_HZ } from '../core/config';
import type { Quat, Vec3 } from '../core/math';
import { PhysicsClient, type ControlInput } from '../physics/PhysicsClient';
import type { AircraftSnapshot } from '../physics/stateLayout';
import { getFollowWaypoint } from '../flight/followGuidance';

export type FighterDriveCommand = 'pull' | 'push' | 'rollLeft' | 'rollRight' | 'yawLeft' | 'yawRight';
/** Visual-only aircraft model controls; these do not alter flight physics. */
export type FighterToggleCommand = 'gear' | 'flaps';
export type FighterConditionCallback = (info: Readonly<FighterInfo>) => void;
export interface FighterSpawnOptions {
  id: string;
  pos: Vec3;
  /** Heading clockwise from north, in radians. Defaults to north (0). */
  headingRad?: number;
  /** Initial true airspeed in m/s. Defaults to the aircraft's configured start speed. */
  speed?: number;
}
export type FighterErrorCode =
  | 'DUPLICATE_ID' | 'UNKNOWN_AIRCRAFT' | 'LIMIT_EXCEEDED'
  | 'INVALID_POS' | 'LOAD_LIMIT' | 'INVALID_OPTIONS' | 'WORKER_START_FAILED' | 'TIMEOUT' | 'SIMULATION_PAUSED';

export class FighterControllerError extends Error {
  constructor(readonly code: FighterErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'FighterControllerError';
  }
}

export interface WeatherInfo {
  /** Wind vector in world coordinates, m/s. */
  readonly wind: Vec3;
  /** Turbulence intensity, normalized 0..1. */
  readonly turbulence: number;
  /** Horizontal visibility, metres. */
  readonly visibility: number;
}

export type GameMode = 'loading' | 'menu' | 'flying' | 'paused' | 'crashed';
export type FighterCondition =
  | { speedAbove: number }
  | { speedBelow: number }
  | { altitudeAbove: number }
  | { altitudeBelow: number }
  | { crashed: boolean }
  | { landed: boolean }
  | ((info: Readonly<FighterInfo>) => boolean);

export interface WaitUntilOptions {
  /** Wall-clock timeout; rejects with TIMEOUT. Defaults to 30 seconds. */
  timeoutMs?: number;
}

export interface FighterDriveStep {
  command: FighterDriveCommand;
  durationMs: number;
  /** Additional simulation time to leave between this pulse and the next. */
  gapMs?: number;
}
export interface FighterInfo extends AircraftSnapshot {
  readonly id: string;
  readonly aircraftKey: string;
  /** Total velocity magnitude, m/s. */
  readonly speed: number;
  /** Total velocity magnitude, km/h. */
  readonly speedKmh: number;
}
export interface RadarContact {
  readonly id: string;
  readonly aircraftKey: string;
  readonly source: 'scenario' | 'external';
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly distance: number;
  readonly distanceKm: number;
  readonly speed: number;
}
export interface GameInfo {
  readonly mode: GameMode;
  readonly paused: boolean;
  /** Elapsed simulation time since the current flight began, seconds. */
  readonly timeSeconds: number;
  readonly timeMs: number;
  /** Reserved stable weather shape; null until a weather simulation is connected. */
  readonly weather: Readonly<WeatherInfo> | null;
  readonly weatherAvailable: boolean;
}
type TrafficVisual = {
  id: string;
  aircraftKey: string;
  snapshot: AircraftSnapshot;
  visualControls: { gear: number; flaps: number };
};
type RadarState = { rangeMeters: number; contacts: Array<Omit<RadarContact, 'source' | 'distance' | 'distanceKm' | 'speed'>> };

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const copyVec = (v: Vec3): Vec3 => [v[0], v[1], v[2]];
const copySnapshot = (s: AircraftSnapshot): AircraftSnapshot => ({
  ...s, position: copyVec(s.position), velocity: copyVec(s.velocity),
  orientation: [...s.orientation] as Quat, angularVelocity: copyVec(s.angularVelocity),
});
const magnitude = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);

/**
 * Read-only telemetry and script-controlled aircraft sharing the simulator's WASM flight model.
 * This API deliberately exposes flight inputs and telemetry only; it has no weapon controls.
 */
export class FighterController {
  readonly version = '1.2.0';
  readonly units = Object.freeze({
    position: 'm', velocity: 'm/s', speed: 'm/s', speedKmh: 'km/h',
    altitude: 'm', angle: 'rad', time: 'ms', throttle: '%',
  } as const);
  readonly constants = Object.freeze({
    PHYSICS_HZ,
    PHYSICS_DT,
    MAX_EXTERNAL_AIRCRAFT: 8,
    MAX_CONTROL_PULSE_MS: 1000,
  } as const);

  private readonly entities = new Map<string, {
    definition: AircraftDefinition;
    physics: PhysicsClient;
    snapshot: AircraftSnapshot | null;
    throttle: number;
    controls: Pick<ControlInput, 'pitch' | 'roll' | 'yaw'>;
    visualControls: { gear: number; flaps: number };
    paused: boolean;
  }>();
  private playerSnapshot: AircraftSnapshot | null = null;
  private radarState: RadarState = { rangeMeters: 0, contacts: [] };
  private callbacks = new Set<(dtSeconds: number) => void>();
  private frameHandle = 0;
  private lastFrame = 0;
  private readonly wasmUrl = new URL(`${import.meta.env.BASE_URL}wasm/physics_engine.wasm`, location.href).href;

  constructor() {
    window.addEventListener('cfs:flight-snapshot', this.onPlayerSnapshot as EventListener);
    window.addEventListener('cfs:radar-state', this.onRadarState as EventListener);
    this.ensureLoop();
  }

  /** Latest player aircraft telemetry, or null before the first flight snapshot. */
  get playerInfo(): Readonly<AircraftSnapshot & { speed: number; speedKmh: number }> | null {
    if (!this.playerSnapshot) return null;
    const s = copySnapshot(this.playerSnapshot);
    const speed = magnitude(s.velocity);
    return Object.freeze({ ...s, speed, speedKmh: speed * 3.6 });
  }

  /** Current game mode and elapsed simulation clock. Weather remains null until a weather model exists. */
  get gameInfo(): Readonly<GameInfo> {
    const mode = document.body.dataset.mode ?? 'loading';
    const timeSeconds = this.playerSnapshot?.time ?? 0;
    return Object.freeze({
      mode: (['loading', 'menu', 'flying', 'paused', 'crashed'].includes(mode) ? mode : 'loading') as GameMode,
      paused: mode !== 'flying', timeSeconds, timeMs: timeSeconds * 1000,
      weather: null, weatherAvailable: false,
    });
  }

  /** Air contacts currently inside the configured radar detection range. Returns fresh read-only data. */
  get radar(): readonly Readonly<RadarContact>[] {
    const player = this.playerSnapshot;
    if (!player || this.radarState.rangeMeters <= 0) return Object.freeze([]);
    const result = new Map<string, RadarContact>();
    for (const contact of this.radarState.contacts) {
      const distance = Math.hypot(
        contact.position[0] - player.position[0],
        contact.position[1] - player.position[1],
        contact.position[2] - player.position[2],
      );
      result.set(contact.id, Object.freeze({
        ...contact, source: 'scenario', position: copyVec(contact.position), velocity: copyVec(contact.velocity),
        distance, distanceKm: distance / 1000, speed: magnitude(contact.velocity),
      }));
    }
    for (const [id, entity] of this.entities) {
      const s = entity.snapshot;
      if (!s || s.crashed) continue;
      const distance = Math.hypot(
        s.position[0] - player.position[0], s.position[1] - player.position[1], s.position[2] - player.position[2],
      );
      if (distance > this.radarState.rangeMeters) continue;
      const item: RadarContact = Object.freeze({
        id, aircraftKey: entity.definition.key, source: 'external',
        position: copyVec(s.position), velocity: copyVec(s.velocity),
        distance, distanceKm: distance / 1000, speed: magnitude(s.velocity),
      });
      result.set(id, item);
    }
    return Object.freeze([...result.values()]);
  }

  /** Spawn a new aircraft with an independent PhysicsClient/WASM worker. */
  async addNew(aircraftNameOrKey: string, options: FighterSpawnOptions): Promise<Readonly<FighterInfo>> {
    if (!options?.id?.trim()) throw new FighterControllerError('INVALID_OPTIONS', 'addNew requires a non-empty id');
    if (this.entities.has(options.id)) throw new FighterControllerError('DUPLICATE_ID', `Aircraft id already exists: ${options.id}`);
    if (this.entities.size >= this.constants.MAX_EXTERNAL_AIRCRAFT) throw new FighterControllerError('LIMIT_EXCEEDED', 'External aircraft limit reached');
    if (!Array.isArray(options.pos) || options.pos.length !== 3 || !options.pos.every(Number.isFinite)) {
      throw new FighterControllerError('INVALID_POS', 'pos must be a finite [x, y, z] world position in metres');
    }
    if (typeof aircraftNameOrKey !== 'string' || !aircraftNameOrKey.trim()) {
      throw new FighterControllerError('UNKNOWN_AIRCRAFT', 'Aircraft name or key must be a non-empty string');
    }
    const normalizedName = aircraftNameOrKey.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const definition = aircraftRegistry.find(aircraftNameOrKey) ??
      aircraftRegistry.list().find((item) =>
        item.displayName.toLowerCase() === aircraftNameOrKey.toLowerCase() ||
        item.key.replace(/[^a-z0-9]/gi, '').toLowerCase() === normalizedName ||
        item.displayName.replace(/[^a-z0-9]/gi, '').toLowerCase() === normalizedName,
      );
    if (!definition) throw new FighterControllerError('UNKNOWN_AIRCRAFT', `Unknown aircraft: ${aircraftNameOrKey}`);

    const heading = Number.isFinite(options.headingRad) ? options.headingRad! : 0;
    const speed = Number.isFinite(options.speed) ? Math.max(0, options.speed!) : definition.startSpeed;
    const yaw = heading + Math.PI / 2;
    const orientation: Quat = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    const velocity: Vec3 = [Math.sin(heading) * speed, 0, -Math.cos(heading) * speed];
    const physics = new PhysicsClient();
    const entry = {
      definition, physics, snapshot: null as AircraftSnapshot | null,
      throttle: definition.startThrottle, controls: { pitch: 0, roll: 0, yaw: 0 },
      visualControls: { gear: 0, flaps: 0 }, paused: false,
    };
    this.entities.set(options.id, entry);
    try {
      await physics.start(this.wasmUrl, definition.toPhysicsArray(resolveAircraftEffects(definition.key).physicsOverrides), {
        initialState: { position: copyVec(options.pos), velocity, orientation },
      });
      physics.setControls({ throttle: entry.throttle, ...entry.controls });
      const first = physics.sample(performance.now());
      if (first) entry.snapshot = first;
      this.ensureLoop();
      const info = this.info(options.id);
      if (!info) throw new FighterControllerError('WORKER_START_FAILED', 'Aircraft initialized but no initial telemetry was available');
      return info;
    } catch (error) {
      this.entities.delete(options.id);
      physics.dispose();
      if (error instanceof FighterControllerError) throw error;
      throw new FighterControllerError('WORKER_START_FAILED', 'The aircraft physics worker failed to initialize', { cause: error });
    }
  }

  /** Set persistent engine throttle. Input is a percentage from 0 to 100. */
  setThrottle(id: string, percent: number): boolean {
    const entity = this.entities.get(id);
    if (!entity || !Number.isFinite(percent)) return false;
    entity.throttle = clamp(percent, 0, 100) / 100;
    entity.physics.setControls({ throttle: entity.throttle, ...entity.controls });
    return true;
  }

  /** Set persistent manual pitch/roll/yaw inputs in the range -1..1. Omitted axes are unchanged. */
  setControls(id: string, input: Partial<Pick<ControlInput, 'pitch' | 'roll' | 'yaw'>>): boolean {
    const entity = this.entities.get(id);
    if (!entity) return false;
    for (const axis of ['pitch', 'roll', 'yaw'] as const) {
      const value = input[axis];
      if (value !== undefined && Number.isFinite(value)) entity.controls[axis] = clamp(value, -1, 1);
    }
    entity.physics.setControls({ throttle: entity.throttle, ...entity.controls });
    return true;
  }

  /**
   * Toggle visual landing gear or flap animation for an external aircraft.
   * This is model animation only; it does not change the WASM flight model.
   */
  toggle(id: string, command: FighterToggleCommand): boolean {
    const entity = this.entities.get(id);
    if (!entity || entity.snapshot?.crashed || entity.snapshot?.landed) return false;
    if (command === 'gear') {
      entity.visualControls.gear = entity.visualControls.gear > 0.5 ? 0 : 1;
    } else if (command === 'flaps') {
      entity.visualControls.flaps = entity.visualControls.flaps >= 0.75
        ? 0
        : entity.visualControls.flaps < 0.25 ? 0.5 : 1;
    } else {
      return false;
    }
    this.publishExternalTraffic();
    return true;
  }

  /** Return the IDs of all registered external aircraft. */
  list(): readonly string[] { return Object.freeze([...this.entities.keys()]); }

  /**
   * Apply a short player-like control pulse. Duration is simulation milliseconds and is split
   * inside the physics worker, including sub-step boundaries; it is not a wall-clock timeout.
   */
  drive(id: string, command: FighterDriveCommand, durationMs: number): boolean {
    const entity = this.entities.get(id);
    if (!entity || !Number.isFinite(durationMs) || durationMs <= 0) return false;
    const axes: Record<FighterDriveCommand, { axis: 'pitch' | 'roll' | 'yaw'; value: number }> = {
      pull: { axis: 'pitch', value: 1 }, push: { axis: 'pitch', value: -1 },
      rollLeft: { axis: 'roll', value: -1 }, rollRight: { axis: 'roll', value: 1 },
      yawLeft: { axis: 'yaw', value: -1 }, yawRight: { axis: 'yaw', value: 1 },
    };
    const input = axes[command];
    if (!input) return false;
    entity.physics.pulseControl(input.axis, input.value, clamp(durationMs, 1, this.constants.MAX_CONTROL_PULSE_MS));
    return true;
  }

  /**
   * Wait until a telemetry condition becomes true. Conditions are evaluated on animation
   * updates; timeout uses wall-clock time so a paused simulation cannot leave a script hanging.
   */
  waitUntil(
    id: string,
    condition: FighterCondition,
    options?: WaitUntilOptions,
  ): Promise<Readonly<FighterInfo>>;
  waitUntil(
    id: string,
    condition: FighterCondition,
    callback: FighterConditionCallback,
  ): () => void;
  waitUntil(
    id: string,
    condition: FighterCondition,
    optionsOrCallback: WaitUntilOptions | FighterConditionCallback = {},
  ): Promise<Readonly<FighterInfo>> | (() => void) {
    if (!this.entities.has(id)) {
      const error = new FighterControllerError('INVALID_OPTIONS', `Unknown aircraft id: ${id}`);
      if (typeof optionsOrCallback === 'function') throw error;
      return Promise.reject(error);
    }
    if (condition == null) {
      const error = new FighterControllerError('INVALID_OPTIONS', 'waitUntil requires a condition');
      if (typeof optionsOrCallback === 'function') throw error;
      return Promise.reject(error);
    }

    // Callback mode is persistent and edge-triggered: one call when the condition changes
    // from false to true, then it re-arms after the condition becomes false again.
    if (typeof optionsOrCallback === 'function') {
      const callback = optionsOrCallback;
      let wasMatched = false;
      let unsubscribe = (): void => {};
      unsubscribe = this.onUpdate(() => {
        const info = this.info(id);
        if (!info) {
          if (!this.entities.has(id)) unsubscribe();
          return;
        }
        try {
          const matched = this.matchesCondition(info, condition);
          const shouldFire = matched && !wasMatched;
          wasMatched = matched;
          if (shouldFire) callback(info);
        } catch (error) {
          console.error('fighterController waitUntil callback watcher failed', error);
        }
      });
      return unsubscribe;
    }

    const timeoutMs = Number.isFinite(optionsOrCallback.timeoutMs)
      ? Math.max(1, optionsOrCallback.timeoutMs!)
      : 30_000;
    return new Promise((resolve, reject) => {
      let settled = false;
      let unsubscribe = (): void => {};
      const finish = (error?: Error, info?: Readonly<FighterInfo>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        if (error) reject(error);
        else resolve(info!);
      };
      const timer = setTimeout(
        () => finish(new FighterControllerError('TIMEOUT', `waitUntil timed out for aircraft: ${id}`)),
        timeoutMs,
      );
      unsubscribe = this.onUpdate(() => {
        const info = this.info(id);
        if (!info) {
          if (!this.entities.has(id)) finish(new FighterControllerError('INVALID_OPTIONS', `Aircraft was removed while waiting: ${id}`));
          return;
        }
        try {
          if (this.matchesCondition(info, condition)) finish(undefined, info);
        } catch (error) {
          finish(error instanceof Error ? error : new FighterControllerError('INVALID_OPTIONS', String(error)));
        }
      });
    });
  }

  private matchesCondition(info: Readonly<FighterInfo>, condition: FighterCondition): boolean {
    if (typeof condition === 'function') return condition(info);
    if ('speedAbove' in condition) return info.speed > condition.speedAbove;
    if ('speedBelow' in condition) return info.speed < condition.speedBelow;
    if ('altitudeAbove' in condition) return info.altitude > condition.altitudeAbove;
    if ('altitudeBelow' in condition) return info.altitude < condition.altitudeBelow;
    if ('crashed' in condition) return info.crashed === condition.crashed;
    if ('landed' in condition) return info.landed === condition.landed;
    throw new FighterControllerError('INVALID_OPTIONS', 'Unsupported waitUntil condition');
  }

  /**
   * Run a sequence of short control pulses. Timing is measured in simulation time, so
   * the sequence naturally pauses with the aircraft simulation. Rejects if the aircraft
   * disappears or the simulation enters a non-flying mode before the sequence completes.
   */
  async driveSequence(id: string, steps: readonly FighterDriveStep[]): Promise<Readonly<FighterInfo>> {
    if (!this.entities.has(id)) throw new FighterControllerError('INVALID_OPTIONS', `Unknown aircraft id: ${id}`);
    if (!Array.isArray(steps) || steps.some((step) =>
      !step || !['pull', 'push', 'rollLeft', 'rollRight', 'yawLeft', 'yawRight'].includes(step.command) ||
      !Number.isFinite(step.durationMs) || step.durationMs < 1 || step.durationMs > this.constants.MAX_CONTROL_PULSE_MS ||
      (step.gapMs !== undefined && (!Number.isFinite(step.gapMs) || step.gapMs < 0))
    )) throw new FighterControllerError('INVALID_OPTIONS', 'driveSequence received an invalid step');
    for (const step of steps) {
      if (!this.exist(id)) throw new FighterControllerError('INVALID_OPTIONS', `Aircraft was removed: ${id}`);
      if (this.gameInfo.paused) throw new FighterControllerError('SIMULATION_PAUSED', 'driveSequence requires the flying game mode');
      const start = this.info(id)?.time ?? 0;
      if (!this.drive(id, step.command, step.durationMs)) {
        throw new FighterControllerError('INVALID_OPTIONS', `Could not schedule command for aircraft: ${id}`);
      }
      const waitSeconds = (step.durationMs + (step.gapMs ?? 0)) / 1000;
      await this.waitForSimulationTime(id, start + waitSeconds);
    }
    const result = this.info(id);
    if (!result) throw new FighterControllerError('INVALID_OPTIONS', `No telemetry available for aircraft: ${id}`);
    return result;
  }

  /** Calculate a non-engagement formation station behind the player or another external aircraft. */
  formationWaypoint(
    targetId: string | 'player',
    options: { trailingDistance?: number; altitudeOffset?: number } = {},
  ): Vec3 | null {
    const target = targetId === 'player' ? this.playerInfo : this.info(targetId);
    if (!target) return null;
    const fallbackHeading = 0;
    const trailingDistance = Number.isFinite(options.trailingDistance) ? Math.max(25, options.trailingDistance!) : 200;
    const altitudeOffset = Number.isFinite(options.altitudeOffset) ? options.altitudeOffset! : 0;
    const point = getFollowWaypoint(
      target.position, target.velocity, fallbackHeading, trailingDistance, altitudeOffset,
    );
    return copyVec(point);
  }

  /** True while a registered external aircraft has not crashed or landed. */
  exist(id: string): boolean {
    const entity = this.entities.get(id);
    return !!entity && !!entity.snapshot && !entity.snapshot.crashed && !entity.snapshot.landed;
  }

  /** Read a fresh, immutable telemetry snapshot for an external aircraft. */
  info(id: string): Readonly<FighterInfo> | null {
    const entity = this.entities.get(id);
    if (!entity?.snapshot) return null;
    const s = copySnapshot(entity.snapshot);
    const speed = magnitude(s.velocity);
    return Object.freeze({ ...s, id, aircraftKey: entity.definition.key, speed, speedKmh: speed * 3.6 });
  }

  /** Remove and dispose an external aircraft and its physics worker. */
  remove(id: string): boolean {
    const entity = this.entities.get(id);
    if (!entity) return false;
    entity.physics.dispose();
    this.entities.delete(id);
    this.publishExternalTraffic();
    return true;
  }

  /** Register a callback invoked once per animation frame while the API is active. Returns unsubscribe. */
  onUpdate(callback: (dtSeconds: number) => void): () => void {
    this.callbacks.add(callback);
    this.ensureLoop();
    return () => this.callbacks.delete(callback);
  }

  dispose(): void {
    cancelAnimationFrame(this.frameHandle);
    for (const entity of this.entities.values()) entity.physics.dispose();
    this.entities.clear();
    this.callbacks.clear();
    window.removeEventListener('cfs:flight-snapshot', this.onPlayerSnapshot as EventListener);
    window.removeEventListener('cfs:radar-state', this.onRadarState as EventListener);
    this.publishExternalTraffic();
  }

  private onPlayerSnapshot = (event: CustomEvent<{ snapshot?: AircraftSnapshot }>): void => {
    if (event.detail?.snapshot) this.playerSnapshot = copySnapshot(event.detail.snapshot);
  };

  private onRadarState = (event: CustomEvent<RadarState>): void => {
    if (event.detail && Number.isFinite(event.detail.rangeMeters)) this.radarState = event.detail;
  };

  private ensureLoop(): void {
    if (!this.frameHandle) {
      this.lastFrame = performance.now();
      this.frameHandle = requestAnimationFrame(this.frame);
    }
  }

  private frame = (now: number): void => {
    this.frameHandle = 0;
    const dt = this.lastFrame ? Math.max(0, Math.min((now - this.lastFrame) / 1000, 0.1)) : 0;
    this.lastFrame = now;
    const flying = document.body.dataset.mode === 'flying';
    for (const entity of this.entities.values()) {
      if (flying && entity.paused) { entity.physics.resume(); entity.paused = false; }
      else if (!flying && !entity.paused) { entity.physics.pause(); entity.paused = true; }
      const snapshot = entity.physics.sample(now);
      if (snapshot) entity.snapshot = copySnapshot(snapshot);
    }
    this.publishExternalTraffic();
    for (const callback of [...this.callbacks]) {
      try { callback(dt); } catch (error) { console.error('fighterController onUpdate callback failed', error); }
    }
    this.frameHandle = requestAnimationFrame(this.frame);
  };

  private waitForSimulationTime(id: string, targetTime: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let unsubscribe = (): void => {};
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new FighterControllerError('TIMEOUT', `Simulation time wait timed out for aircraft: ${id}`));
      }, 120_000);
      unsubscribe = this.onUpdate(() => {
        const info = this.info(id);
        if (this.gameInfo.paused) {
          clearTimeout(timeout);
          unsubscribe();
          reject(new FighterControllerError('SIMULATION_PAUSED', 'driveSequence was interrupted because the simulation is not flying'));
        } else if (!info) {
          clearTimeout(timeout);
          unsubscribe();
          reject(new FighterControllerError('INVALID_OPTIONS', `Aircraft unavailable during sequence: ${id}`));
        } else if (info.time >= targetTime) {
          clearTimeout(timeout);
          unsubscribe();
          resolve();
        }
      });
    });
  }

  private publishExternalTraffic(): void {
    const traffic: TrafficVisual[] = [...this.entities.entries()].flatMap(([id, entity]) =>
      entity.snapshot ? [{
        id, aircraftKey: entity.definition.key, snapshot: copySnapshot(entity.snapshot),
        visualControls: { ...entity.visualControls },
      }] : [],
    );
    window.dispatchEvent(new CustomEvent('cfs:external-aircraft-traffic', { detail: { traffic } }));
  }
}

declare global {
  interface Window { fighterController?: FighterController; }
}

export const fighterController = new FighterController();
if (!window.fighterController) window.fighterController = fighterController;
