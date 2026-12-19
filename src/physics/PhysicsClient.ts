import { INTERP_DELAY_MS, MAX_EXTRAPOLATION_MS } from '../core/config';
import type { Quat, Vec3 } from '../core/math';
import { SnapshotBuffer } from './snapshotBuffer';
import { decodeSnapshot, type AircraftSnapshot } from './stateLayout';

export interface PhysicsInitialState {
  position: Vec3;
  velocity: Vec3;
  orientation: Quat;
}

export type ControlAxis = 'pitch' | 'roll' | 'yaw';

export interface ControlInput {
  throttle: number; // 0..1
  pitch: number; // -1..1, +1 = stick back (nose up)
  roll: number; // -1..1, +1 = right
  yaw: number; // -1..1, +1 = right rudder
}

/**
 * External (battle-damage) multipliers fed into the physics core. All factors are 0..1
 * (1 = undamaged); the core multiplies them with its own overspeed/stress effects.
 * `fuelLeakKgS` is an additional fuel drain in kg/s. Reset restores the defaults
 * (1, 1, 1, 0) inside the core, so re-apply after a reset if damage should persist.
 */
export interface PhysicsDamageInput {
  thrustFactor: number;
  controlFactor: number;
  gLimitFactor: number;
  fuelLeakKgS: number;
}

export type WorkerIn =
  | { type: 'init'; wasmUrl: string; params: number[]; initialState?: PhysicsInitialState; groundLevel?: number }
  | { type: 'aircraft'; params: number[] }
  | { type: 'controls'; c: [number, number, number, number] }
  | { type: 'pulse'; axis: 1 | 2 | 3; value: number; durationMs: number }
  | { type: 'canopy'; open: boolean }
  | { type: 'damage'; thrustFactor: number; controlFactor: number; gLimitFactor: number; fuelLeakKgS: number }
  | { type: 'stores'; massDeltaKg: number; cd0Delta: number; fuelDropKg: number }
  | { type: 'reset'; initialState?: PhysicsInitialState; groundLevel?: number }
  | { type: 'pause' }
  | { type: 'resume' };

export type WorkerOut =
  | { type: 'ready'; apiVersion: number }
  | { type: 'snapshot'; data: ArrayBuffer }
  | { type: 'error'; message: string };

/**
 * Indices into the flat parameter array (src/aircraft/physics-keys.json,
 * mirrored by PARAM_NAMES in wasm/physics-engine/src/aircraft.rs).
 */
const PARAM_INDEX = {
  maxThrustSl: 9,
  abThrustSl: 10,
  alphaStall: 17,
  gLimitNeg: 39,
  startThrottle: 45,
} as const;
const PARAM_SCALAR_COUNT = 47;

/**
 * Clamp the relational / range constraints the WASM core validates in
 * `AircraftParams::from_slice`, which trait/pod overrides can break even
 * when the base JSON is valid. The known case: supercruise airframes get
 * `milThrustFactor` up to ~1.38 (aquila-22, sirocco-8), pushing military
 * thrust past the JSON afterburner thrust, so the core rejected the whole
 * aircraft ("physics engine rejected the aircraft parameters") and every
 * AI entity using that airframe failed to initialise. Raising the AB
 * figure to at least the (boosted) military figure keeps the supercruise
 * intent — dry thrust really is that strong — and AB is never weaker
 * than military power. Returns a copy; the caller's array is untouched.
 */
export function sanitizePhysicsParams(params: ArrayLike<number>): number[] {
  const out = Array.from(params);
  if (out.length < PARAM_SCALAR_COUNT) return out;
  const mil = out[PARAM_INDEX.maxThrustSl];
  if (Number.isFinite(mil) && mil > 0 && out[PARAM_INDEX.abThrustSl] < mil) {
    out[PARAM_INDEX.abThrustSl] = mil;
  }
  const alphaStall = out[PARAM_INDEX.alphaStall];
  if (Number.isFinite(alphaStall)) {
    out[PARAM_INDEX.alphaStall] = Math.min(0.95, Math.max(0.05, alphaStall));
  }
  if (out[PARAM_INDEX.gLimitNeg] >= 0) out[PARAM_INDEX.gLimitNeg] = -3;
  const startThrottle = out[PARAM_INDEX.startThrottle];
  if (Number.isFinite(startThrottle)) {
    out[PARAM_INDEX.startThrottle] = Math.min(1, Math.max(0, startThrottle));
  }
  return out;
}

/** Main-thread handle to the physics worker. Owns the interpolation buffer. */
export class PhysicsClient {
  private readonly worker: Worker;
  private readonly buffer = new SnapshotBuffer(INTERP_DELAY_MS, { smooth: true, maxExtrapolationMs: MAX_EXTRAPOLATION_MS });
  private rateWindowStart = performance.now();
  private rateCount = 0;
  /** Snapshots per second actually received (should read ~30). */
  measuredHz = 0;
  lastError: string | null = null;

  constructor() {
    this.worker = new Worker(new URL('../../workers/physics.worker.ts', import.meta.url), { type: 'module' });
  }

  start(
    wasmUrl: string,
    params: ArrayLike<number>,
    options: { timeoutMs?: number; initialState?: PhysicsInitialState; groundLevel?: number } = {},
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Physics worker timed out during startup')), options.timeoutMs ?? 10_000);
      this.worker.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(`Physics worker crashed: ${e.message}`));
      };
      this.worker.onmessage = (e: MessageEvent<WorkerOut>) => {
        const m = e.data;
        if (m.type === 'ready') {
          clearTimeout(timer);
          this.worker.onmessage = (ev: MessageEvent<WorkerOut>) => this.onMessage(ev.data);
          resolve();
        } else if (m.type === 'error') {
          clearTimeout(timer);
          reject(new Error(m.message));
        } else {
          this.onMessage(m); // initial snapshot is posted just before 'ready'
        }
      };
      this.post({ type: 'init', wasmUrl, params: sanitizePhysicsParams(params), initialState: options.initialState, groundLevel: options.groundLevel });
    });
  }

  private onMessage(m: WorkerOut): void {
    if (m.type === 'snapshot') {
      const now = performance.now();
      this.buffer.push(decodeSnapshot(new Float64Array(m.data)), now);
      this.rateCount++;
      if (now - this.rateWindowStart >= 1000) {
        this.measuredHz = (this.rateCount * 1000) / (now - this.rateWindowStart);
        this.rateCount = 0;
        this.rateWindowStart = now;
      }
    } else if (m.type === 'error') {
      this.lastError = m.message;
    }
  }

  private post(m: WorkerIn): void {
    this.worker.postMessage(m);
  }

  /** Switch to another aircraft (flat parameter array); the simulation restarts from its start state. */
  setAircraft(params: ArrayLike<number>): void {
    this.buffer.clear();
    this.post({ type: 'aircraft', params: sanitizePhysicsParams(params) });
  }

  setControls(c: ControlInput): void {
    this.post({ type: 'controls', c: [c.throttle, c.pitch, c.roll, c.yaw] });
  }

  /** Schedule a timed control-axis pulse inside the physics worker's simulation clock. */
  pulseControl(axis: ControlAxis, value: number, durationMs: number): void {
    const index = axis === 'pitch' ? 1 : axis === 'roll' ? 2 : 3;
    this.post({ type: 'pulse', axis: index, value: Math.max(-1, Math.min(1, value)), durationMs: Math.max(1, durationMs) });
  }

  /** Canopy state is an aircraft-system input, not a pilot control axis. */
  setCanopy(open: boolean): void {
    this.post({ type: 'canopy', open });
  }

  /** In-flight external-store change (drop-tank jettison): signed mass/cd0
   *  deltas plus the fuel that left with the store. No sim reset. */
  setStores(massDeltaKg: number, cd0Delta: number, fuelDropKg: number): void {
    this.post({ type: 'stores', massDeltaKg, cd0Delta, fuelDropKg });
  }

  /**
   * Feed external damage multipliers into the physics core (see PhysicsDamageInput).
   * Accepts either one object or the four values positionally, mirroring `sim_set_damage`.
   */
  setDamage(damage: PhysicsDamageInput): void;
  setDamage(thrustFactor: number, controlFactor: number, gLimitFactor: number, fuelLeakKgS: number): void;
  setDamage(
    damageOrThrustFactor: PhysicsDamageInput | number,
    controlFactor?: number,
    gLimitFactor?: number,
    fuelLeakKgS?: number,
  ): void {
    const d: PhysicsDamageInput =
      typeof damageOrThrustFactor === 'number'
        ? {
            thrustFactor: damageOrThrustFactor,
            controlFactor: controlFactor ?? 1,
            gLimitFactor: gLimitFactor ?? 1,
            fuelLeakKgS: fuelLeakKgS ?? 0,
          }
        : damageOrThrustFactor;
    this.post({
      type: 'damage',
      thrustFactor: d.thrustFactor,
      controlFactor: d.controlFactor,
      gLimitFactor: d.gLimitFactor,
      fuelLeakKgS: d.fuelLeakKgS,
    });
  }

  reset(options: { initialState?: PhysicsInitialState; groundLevel?: number } = {}): void {
    this.buffer.clear();
    this.post({ type: 'reset', initialState: options.initialState, groundLevel: options.groundLevel });
  }

  pause(): void {
    this.post({ type: 'pause' });
  }

  resume(): void {
    this.buffer.clear(); // wall clock jumped while paused; re-estimate the clock offset
    this.post({ type: 'resume' });
  }

  /** Interpolated state for rendering at wall-clock time `nowMs` (performance.now()). */
  sample(nowMs: number): AircraftSnapshot | null {
    return this.buffer.sample(nowMs);
  }

  dispose(): void {
    this.worker.terminate();
  }
}
