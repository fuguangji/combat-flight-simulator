/// Physics worker: owns the WASM instance and the fixed 30 Hz clock.
/// Posts one snapshot (Float64Array buffer, transferred) per physics step.
import { MAX_STEPS_PER_TICK, MAX_TICK_SECONDS, PHYSICS_DT, WASM_API_VERSION } from '../src/core/config';
import { FixedStepper } from '../src/core/fixedStep';
import { buildTestScene } from '../src/rendering/scene';
import { CARRIERS, RUNWAYS } from '../src/world/sites';
import type { PhysicsInitialState, WorkerIn, WorkerOut } from '../src/physics/PhysicsClient';

interface PhysicsExports {
  memory: WebAssembly.Memory;
  sim_api_version(): number;
  sim_param_alloc(len: number): number;
  sim_aircraft_commit(len: number): number;
  sim_set_initial_state(
    px: number, py: number, pz: number,
    vx: number, vy: number, vz: number,
    qx: number, qy: number, qz: number, qw: number,
  ): number;
  sim_set_ground_roll(groundLevel: number): number;
  sim_reset(): void;
  sim_set_controls(throttle: number, pitch: number, roll: number, yaw: number): void;
  sim_set_canopy(open: number): void;
  /** API v8 damage channel; optional so an older cached binary degrades instead of crashing. */
  sim_set_damage?(thrustFactor: number, controlFactor: number, gLimitFactor: number, fuelLeakKgS: number): void;
  /** API v9 store channel (drop-tank jettison). */
  sim_set_stores?(massDeltaKg: number, cd0Delta: number, fuelDropKg: number): void;
  sim_step(dt: number): void;
  sim_snapshot(): number;
  sim_snapshot_len(): number;
  sim_sites_alloc(floats: number): number;
  sim_sites_commit(runwayCount: number, carrierCount: number): number;
  sim_scene_alloc(floats: number): number;
  sim_scene_commit(count: number): number;
}

const ctx = self as unknown as {
  postMessage(message: WorkerOut, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<WorkerIn>) => void) | null;
};

let wasm: PhysicsExports | null = null;
let paused = false;
let lastTick = 0;
type Pulse = { axis: 1 | 2 | 3; value: number; remaining: number };
let baseControls: [number, number, number, number] = [0, 0, 0, 0];
const pendingPulses: Pulse[] = [];
const activePulses = new Map<1 | 2 | 3, Pulse>();

function applyControls(): void {
  if (!wasm) return;
  const controls: [number, number, number, number] = [...baseControls];
  for (const [axis, pulse] of activePulses) controls[axis] = pulse.value;
  wasm.sim_set_controls(...controls);
}

/** Integrate a fixed outer step while splitting exactly at scripted input-pulse boundaries. */
function stepWithPulses(dt: number): void {
  if (!wasm) return;
  for (const pulse of pendingPulses.splice(0)) activePulses.set(pulse.axis, pulse);
  let remaining = dt;
  while (remaining > 1e-9) {
    applyControls();
    let segment = remaining;
    for (const pulse of activePulses.values()) segment = Math.min(segment, pulse.remaining);
    if (segment <= 1e-9) {
      for (const [axis, pulse] of activePulses) if (pulse.remaining <= 1e-9) activePulses.delete(axis);
      continue;
    }
    wasm.sim_step(segment);
    remaining -= segment;
    for (const [axis, pulse] of activePulses) {
      pulse.remaining -= segment;
      if (pulse.remaining <= 1e-9) activePulses.delete(axis);
    }
  }
  applyControls();
}
const stepper = new FixedStepper(PHYSICS_DT, MAX_STEPS_PER_TICK, MAX_TICK_SECONDS);

/**
 * Upload the same obstacle field the renderers draw (buildTestScene is deterministic), so every
 * visible building is solid. Must run before the first snapshot.
 */
function uploadScene(exports: PhysicsExports): void {
  const siteValues = [
    ...RUNWAYS.flatMap((r) => [r.cx, r.cz, r.halfWid, r.halfLen]),
    ...CARRIERS.flatMap((c) => [c.cx, c.cz, c.halfLen, c.halfWid, c.deckY, c.islandX, c.islandZ, c.islandHalf, c.islandH]),
  ];
  const sitePtr = exports.sim_sites_alloc(siteValues.length);
  new Float64Array(exports.memory.buffer, sitePtr, siteValues.length).set(siteValues);
  if (exports.sim_sites_commit(RUNWAYS.length, CARRIERS.length) !== 1) throw new Error('Physics engine rejected generated landing sites');
  const scene = buildTestScene();
  const floats = scene.collisionCount * 4; // render-only parts (the carrier) stay out of the box world
  const ptr = exports.sim_scene_alloc(floats);
  // Re-create the view after the call: the allocation may have grown linear memory.
  new Float32Array(exports.memory.buffer, ptr, floats).set(scene.instances.subarray(0, floats));
  const accepted = exports.sim_scene_commit(scene.collisionCount);
  if (accepted !== scene.collisionCount) throw new Error(`Collision world accepted ${accepted} of ${scene.collisionCount} buildings`);
}

/** Install an aircraft from its flat parameter array; the collision scene is kept. */
function defineAircraft(exports: PhysicsExports, params: ArrayLike<number>): void {
  const ptr = exports.sim_param_alloc(params.length);
  // Re-create the view after the call: the allocation may have grown linear memory.
  new Float64Array(exports.memory.buffer, ptr, params.length).set(params);
  if (exports.sim_aircraft_commit(params.length) !== 1) throw new Error('The physics engine rejected the aircraft parameters');
}

function postSnapshot(): void {
  if (!wasm) return;
  const ptr = wasm.sim_snapshot();
  const len = wasm.sim_snapshot_len();
  // Re-create the view every time: linear memory may have been re-allocated.
  const copy = new Float64Array(wasm.memory.buffer, ptr, len).slice();
  ctx.postMessage({ type: 'snapshot', data: copy.buffer }, [copy.buffer]);
}

function tick(): void {
  const now = performance.now();
  const elapsed = (now - lastTick) / 1000;
  lastTick = now;
  if (!wasm || paused) return;
  stepper.advance(elapsed, () => {
    stepWithPulses(PHYSICS_DT);
    postSnapshot();
  });
}

async function init(wasmUrl: string, params: ArrayLike<number>, initialState?: PhysicsInitialState, groundLevel?: number): Promise<void> {
  // The public WASM filename is stable across deployments. Version the URL and bypass
  // the browser cache so a cached binary cannot outlive the TypeScript/WASM API contract.
  const versionedWasmUrl = new URL(wasmUrl);
  versionedWasmUrl.searchParams.set('api', String(WASM_API_VERSION));
  const response = await fetch(versionedWasmUrl, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not load ${versionedWasmUrl.href} (HTTP ${response.status})`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const exports = instance.exports as unknown as PhysicsExports;
  if (exports.sim_api_version() !== WASM_API_VERSION) {
    throw new Error(`WASM API version ${exports.sim_api_version()} != expected ${WASM_API_VERSION}`);
  }
  uploadScene(exports); // the scene first: defining the aircraft keeps it
  defineAircraft(exports, params);
  if (initialState && exports.sim_set_initial_state(
    ...initialState.position,
    ...initialState.velocity,
    ...initialState.orientation,
  ) !== 1) {
    throw new Error('Physics engine rejected the initial aircraft state');
  }
  if (groundLevel !== undefined && exports.sim_set_ground_roll(groundLevel) !== 1) {
    throw new Error('Physics engine rejected the runway ground-roll state');
  }
  wasm = exports;
  lastTick = performance.now();
  postSnapshot();
  ctx.postMessage({ type: 'ready', apiVersion: exports.sim_api_version() });
  // A short poll keeps timing error well below one 33 ms step.
  setInterval(tick, 5);
}

ctx.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'init':
      init(m.wasmUrl, m.params, m.initialState, m.groundLevel).catch((err: unknown) =>
        ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) }),
      );
      break;
    case 'aircraft':
      if (wasm) {
        try {
          defineAircraft(wasm, m.params);
          stepper.reset();
          postSnapshot();
        } catch (err) {
          ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        }
      }
      break;
    case 'controls':
      baseControls = [...m.c];
      applyControls();
      break;
    case 'pulse':
      if (wasm) pendingPulses.push({ axis: m.axis, value: m.value, remaining: m.durationMs / 1000 });
      break;
    case 'canopy':
      wasm?.sim_set_canopy(m.open ? 1 : 0);
      break;
    case 'damage':
      wasm?.sim_set_damage?.(m.thrustFactor, m.controlFactor, m.gLimitFactor, m.fuelLeakKgS);
      break;
    case 'stores':
      wasm?.sim_set_stores?.(m.massDeltaKg, m.cd0Delta, m.fuelDropKg);
      break;
    case 'reset':
      if (wasm) {
        pendingPulses.length = 0;
        activePulses.clear();
        baseControls = [0, 0, 0, 0];
        wasm.sim_reset();
        if (m.initialState && wasm.sim_set_initial_state(
          ...m.initialState.position,
          ...m.initialState.velocity,
          ...m.initialState.orientation,
        ) !== 1) {
          ctx.postMessage({ type: 'error', message: 'Physics engine rejected the reset aircraft state' });
          break;
        }
        if (m.groundLevel !== undefined && wasm.sim_set_ground_roll(m.groundLevel) !== 1) {
          ctx.postMessage({ type: 'error', message: 'Physics engine rejected the reset runway state' });
          break;
        }
      }
      stepper.reset();
      postSnapshot();
      break;
    case 'pause':
      paused = true;
      break;
    case 'resume':
      paused = false;
      lastTick = performance.now();
      stepper.reset();
      postSnapshot();
      break;
  }
};
