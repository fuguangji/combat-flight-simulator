import type { Vec3 } from '../../core/math';
import type { MissileDefinition } from '../missileCatalog';

/**
 * Per-missile seeker / guidance state machines (Phase A).
 *
 * This is the logic layer that makes the sixteen missiles genuinely different:
 * lock-on-before/after-launch IR, inertial+datalink midcourse with active
 * terminal, semi-active laser designation, passive anti-radiation with GPS
 * memory, pure GPS/INS coordinate strike, hypersonic glide, third-party
 * datalink, sea-skim dual-mode and SARH-then-active. `stepSeeker` is a pure
 * function so every mode is unit-testable without the full simulation; the
 * combat sim feeds it the live environment each step and flies toward the
 * aim point it returns.
 */

export type GuidancePhase =
  | 'searching' // LOAL seeker has not acquired yet
  | 'midcourse' // inertial / datalink / SARH cruise toward the predicted point
  | 'terminal' // own seeker is tracking the target
  | 'memory' // guiding to remembered / predicted coordinates
  | 'designation-lost' // laser spot gone: ballistic until redesignated
  | 'coordinate' // GPS/INS strike on fixed coordinates, no seeker
  | 'ballistic'; // lock lost for good, flying straight

export type AimSource = 'target' | 'datalink' | 'memory' | 'coordinate' | 'none';

export interface SeekerState {
  phase: GuidancePhase;
  /** Seeker has acquired / is tracking (IR modes). */
  acquired: boolean;
  /** 0..1 track quality; decays when the track is degraded. */
  lockQuality: number;
  /** Last known target / emitter position, or the strike coordinate. */
  memoryPosition: Vec3 | null;
  memoryVelocity: Vec3;
  /** Seconds since memoryPosition was last refreshed by a live track. */
  memoryAgeSeconds: number;
  /** Seconds the laser designation (or IR track) has been interrupted. */
  lostSeconds: number;
}

export interface SeekerEnvironment {
  rangeM: number;
  offBoresightDeg: number;
  targetPosition: Vec3;
  targetVelocity: Vec3;
  /** Target IR heat signature 0..~1.6 (see heatSignature). */
  targetHeat: number;
  /** Target radar is emitting (anti-radiation homing). */
  radarEmitting: boolean;
  /** Laser designator is on the target (Emberfall-9). */
  laserDesignated: boolean;
  /** Shooter radar is illuminating the target (Emberwing-54 SARH cruise). */
  illumination: boolean;
  /** A datalink track (shooter or third party) is available. */
  datalinkAvailable: boolean;
  dt: number;
}

export interface SeekerStepResult {
  state: SeekerState;
  /** Guidance commands should be applied this step. */
  guiding: boolean;
  aimSource: AimSource;
  aimPosition: Vec3;
  aimVelocity: Vec3;
  /** A matching decoy can seduce the seeker in this phase. */
  susceptibleToDecoy: boolean;
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const addScaled = (a: Vec3, b: Vec3, s: number): Vec3 => [
  a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s,
];

/**
 * IR heat signature of an aircraft: idle airframe glow plus throttle, with
 * afterburner roughly tripling the plume. Ground sites sit near 0.25.
 */
export function heatSignature(input: {
  throttle: number;
  afterburner: boolean;
  speedMps?: number;
}): number {
  const throttle = Math.max(0, Math.min(1, input.throttle));
  const skin = Math.min(0.25, Math.max(0, (input.speedMps ?? 0) - 250) / 1600);
  return 0.18 + 0.55 * throttle + (input.afterburner ? 0.85 : 0) + skin;
}

/** IR acquisition range for this missile against a heat signature. */
export function irLockRangeM(
  definition: MissileDefinition,
  targetHeat: number,
  sensorFactor = 1,
): number {
  const base = definition.seekerModel.irAcquisitionRangeM;
  if (base <= 0) return 0;
  return base * (0.35 + 0.65 * Math.min(1.6, Math.max(0, targetHeat))) * sensorFactor;
}

export type LaunchLockRejection =
  | 'no-lock' | 'off-boresight' | 'ir-range' | 'no-emission' | 'no-designation';

export interface LaunchLockCheck {
  ok: boolean;
  reason: LaunchLockRejection | null;
}

/**
 * Launch-time lock conditions, per guidance mode. This is where Thornsting-5
 * (lock before launch, narrow basket, heat-limited range) and Stellarine-17
 * (LOAL, 90 deg basket) actually diverge, and where Rimefang-12 may launch
 * on a third-party datalink track without the shooter's own lock.
 */
export function checkLaunchLock(
  definition: MissileDefinition,
  input: {
    lockEstablished: boolean;
    offBoresightDeg: number;
    rangeM: number;
    targetHeat: number;
    radarEmitting: boolean;
    datalinkAvailable: boolean;
    sensorFactor?: number;
  },
): LaunchLockCheck {
  const model = definition.seekerModel;
  if (input.offBoresightDeg > model.launchOffBoresightDeg) {
    return { ok: false, reason: 'off-boresight' };
  }
  switch (model.mode) {
    case 'ir-lobl':
      if (!input.lockEstablished) return { ok: false, reason: 'no-lock' };
      if (input.rangeM > irLockRangeM(definition, input.targetHeat, input.sensorFactor)) {
        return { ok: false, reason: 'ir-range' };
      }
      return { ok: true, reason: null };
    case 'ir-imaging-loal':
    case 'ir-helmet-loal':
      // No lock needed: the seeker acquires after launch inside its basket.
      return { ok: true, reason: null };
    case 'training-ir':
      if (!input.lockEstablished) return { ok: false, reason: 'no-lock' };
      if (input.rangeM > irLockRangeM(definition, input.targetHeat, input.sensorFactor)) {
        return { ok: false, reason: 'ir-range' };
      }
      return { ok: true, reason: null };
    case 'ir-scene-match':
      // The seeker needs a pre-launch scene snapshot of the target.
      if (!input.lockEstablished) return { ok: false, reason: 'no-lock' };
      return { ok: true, reason: null };
    case 'dual-pulse-active':
      // Very-long-range shot: own lock or a datalink track to start from.
      if (!input.lockEstablished && !input.datalinkAvailable) {
        return { ok: false, reason: 'no-lock' };
      }
      return { ok: true, reason: null };
    case 'semi-active-laser':
      if (!input.lockEstablished) return { ok: false, reason: 'no-designation' };
      return { ok: true, reason: null };
    case 'passive-radiation':
      if (!input.radarEmitting) return { ok: false, reason: 'no-emission' };
      return { ok: true, reason: null };
    case 'datalink-dual':
      if (!input.lockEstablished && !input.datalinkAvailable) {
        return { ok: false, reason: 'no-lock' };
      }
      return { ok: true, reason: null };
    default:
      return { ok: true, reason: null };
  }
}

/** Initial seeker state at launch. `aimPoint` is the strike coordinate. */
export function initialSeekerState(
  definition: MissileDefinition,
  input: { lockEstablished: boolean; aimPoint: Vec3; targetVelocity?: Vec3 },
): SeekerState {
  const model = definition.seekerModel;
  const base: SeekerState = {
    phase: 'midcourse',
    acquired: false,
    lockQuality: 0,
    memoryPosition: [...input.aimPoint],
    memoryVelocity: input.targetVelocity ? [...input.targetVelocity] : [0, 0, 0],
    memoryAgeSeconds: 0,
    lostSeconds: 0,
  };
  switch (model.mode) {
    case 'ir-imaging-loal':
    case 'ir-helmet-loal':
      return {
        ...base,
        phase: input.lockEstablished ? 'terminal' : 'searching',
        acquired: input.lockEstablished,
        lockQuality: input.lockEstablished ? 1 : 0,
      };
    case 'ir-lobl':
    case 'training-ir':
    case 'semi-active-laser':
      return { ...base, phase: 'terminal', acquired: true, lockQuality: 1 };
    case 'ir-scene-match':
      // Snapshot taken: GPS flies it to the scene, the seeker wakes up late.
      return { ...base, phase: 'coordinate', acquired: true, lockQuality: 0.8 };
    case 'gps-ins-glide':
    case 'glide-laser-terminal':
      return { ...base, phase: 'coordinate', lockQuality: 1 };
    case 'passive-radiation':
      return { ...base, phase: 'terminal', acquired: true, lockQuality: 1 };
    default:
      return { ...base, phase: 'midcourse', lockQuality: 0.8 };
  }
}

const result = (
  state: SeekerState,
  guiding: boolean,
  aimSource: AimSource,
  aimPosition: Vec3,
  aimVelocity: Vec3,
  susceptibleToDecoy = false,
): SeekerStepResult => ({ state, guiding, aimSource, aimPosition, aimVelocity, susceptibleToDecoy });

/** Advance the seeker state machine one step. Pure: inputs are not mutated. */
export function stepSeeker(
  definition: MissileDefinition,
  previous: SeekerState,
  env: SeekerEnvironment,
): SeekerStepResult {
  const model = definition.seekerModel;
  const state: SeekerState = {
    ...previous,
    memoryPosition: previous.memoryPosition ? [...previous.memoryPosition] : null,
    memoryVelocity: [...previous.memoryVelocity],
    memoryAgeSeconds: previous.memoryAgeSeconds + env.dt,
  };
  const inFov = env.offBoresightDeg <= definition.seekerFovDeg;
  const refreshMemory = (): void => {
    state.memoryPosition = [...env.targetPosition];
    state.memoryVelocity = [...env.targetVelocity];
    state.memoryAgeSeconds = 0;
  };
  const predictedAim = (): Vec3 => state.memoryPosition
    ? addScaled(state.memoryPosition, state.memoryVelocity, state.memoryAgeSeconds)
    : env.targetPosition;

  switch (model.mode) {
    case 'ir-imaging-loal': {
      // Imaging seeker: acquires after launch inside a wide basket, and can
      // reacquire after a break because it tracks the airframe image.
      const canSee = inFov && env.rangeM <= irLockRangeM(definition, env.targetHeat)
        && env.targetHeat >= 0.15;
      if (canSee) {
        state.acquired = true;
        state.phase = 'terminal';
        state.lockQuality = clamp01(state.lockQuality + env.dt * 3);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity, true);
      }
      state.lostSeconds += env.dt;
      state.lockQuality = clamp01(state.lockQuality - env.dt * 0.8);
      if (state.lockQuality <= 0) state.acquired = false;
      state.phase = 'searching';
      return result(state, false, 'none', predictedAim(), state.memoryVelocity);
    }
    case 'ir-lobl': {
      // Dual-colour seeker locked before launch; a sustained break (target
      // leaves the narrower FOV or goes cold) loses the missile for good.
      const canSee = inFov && env.targetHeat >= 0.12;
      if (canSee && state.phase !== 'ballistic') {
        state.phase = 'terminal';
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity, true);
      }
      state.lostSeconds += env.dt;
      state.lockQuality = clamp01(state.lockQuality - env.dt * 1.6);
      if (state.lostSeconds > 0.6) {
        state.phase = 'ballistic';
        state.acquired = false;
        return result(state, false, 'none', predictedAim(), state.memoryVelocity);
      }
      return result(state, false, 'memory', predictedAim(), state.memoryVelocity);
    }
    case 'semi-active-laser': {
      // The missile rides the reflected laser spot: designation must be
      // continuous (short grace for momentary masking), then it is lost
      // until the designator paints the target again inside the FOV.
      if (env.laserDesignated && inFov) {
        state.phase = 'terminal';
        state.acquired = true;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 3);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity);
      }
      state.lostSeconds += env.dt;
      state.lockQuality = clamp01(state.lockQuality - env.dt * 1.2);
      if (state.lostSeconds <= 0.4) {
        return result(state, true, 'memory', predictedAim(), state.memoryVelocity);
      }
      state.phase = 'designation-lost';
      state.acquired = false;
      return result(state, false, 'none', predictedAim(), state.memoryVelocity);
    }
    case 'passive-radiation': {
      // Homes on the emission itself; if the radar shuts down, GPS memory
      // flies it to the emitter's last coordinates.
      if (env.radarEmitting && inFov) {
        state.phase = 'terminal';
        state.acquired = true;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity);
      }
      state.phase = 'memory';
      state.lockQuality = clamp01(state.lockQuality - env.dt * 0.15);
      const aim = state.memoryPosition ?? env.targetPosition;
      return result(state, true, 'memory', [...aim], [0, 0, 0]);
    }
    case 'gps-ins-glide': {
      // Pure coordinate strike: no seeker, decoys and target motion are
      // irrelevant; the aim point never moves after launch.
      state.phase = 'coordinate';
      const aim = state.memoryPosition ?? env.targetPosition;
      return result(state, true, 'coordinate', [...aim], [0, 0, 0]);
    }
    case 'hypersonic-glide': {
      // Coordinate glide at altitude, then a terminal seeker (scene-match /
      // mmW) takes over inside terminal range.
      if (env.rangeM <= model.terminalRangeM && inFov) {
        state.phase = 'terminal';
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity);
      }
      state.phase = 'coordinate';
      const aim = state.memoryPosition ?? env.targetPosition;
      return result(state, true, 'coordinate', [...aim], [0, 0, 0]);
    }
    case 'sea-skim-dual': {
      // GPS/INS cruise to the ship's coordinates (datalink refreshes them),
      // dual radar/IR seeker only in the terminal sea-skim phase.
      if (env.rangeM <= model.terminalRangeM) {
        state.phase = 'terminal';
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        refreshMemory();
        return result(state, inFov, 'target', env.targetPosition, env.targetVelocity, true);
      }
      state.phase = 'midcourse';
      if (env.datalinkAvailable) refreshMemory();
      return result(
        state, true, env.datalinkAvailable ? 'datalink' : 'memory',
        predictedAim(), state.memoryVelocity,
      );
    }
    case 'active-radar':
    case 'datalink-dual': {
      // Inertial midcourse corrected by datalink (Bolide-88 from the shooter,
      // Rimefang-12 possibly from a wingman: A shoots, B guides). Inside
      // terminal range the own seeker goes active: fire-and-forget, and
      // only then can chaff seduce it.
      if (env.rangeM <= model.terminalRangeM) {
        state.phase = 'terminal';
        state.acquired = true;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        if (inFov) refreshMemory();
        return result(
          state, inFov, inFov ? 'target' : 'memory',
          inFov ? env.targetPosition : predictedAim(),
          inFov ? env.targetVelocity : state.memoryVelocity,
          true,
        );
      }
      state.phase = 'midcourse';
      if (env.datalinkAvailable) {
        refreshMemory();
        state.lockQuality = clamp01(state.lockQuality + env.dt);
        return result(state, true, 'datalink', env.targetPosition, env.targetVelocity);
      }
      state.lockQuality = clamp01(state.lockQuality - env.dt * 0.25);
      return result(state, true, 'memory', predictedAim(), state.memoryVelocity);
    }
    case 'semi-active-then-active': {
      // SARH cruise: without shooter illumination the missile coasts on its
      // inertial prediction; the active seeker only saves it in terminal.
      if (env.rangeM <= model.terminalRangeM) {
        state.phase = 'terminal';
        state.acquired = true;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        if (inFov) refreshMemory();
        return result(
          state, inFov, inFov ? 'target' : 'memory',
          inFov ? env.targetPosition : predictedAim(),
          inFov ? env.targetVelocity : state.memoryVelocity,
          true,
        );
      }
      state.phase = 'midcourse';
      if (env.illumination) {
        refreshMemory();
        state.lockQuality = clamp01(state.lockQuality + env.dt);
        return result(state, true, 'target', env.targetPosition, env.targetVelocity);
      }
      state.lockQuality = clamp01(state.lockQuality - env.dt * 0.4);
      return result(state, true, 'memory', predictedAim(), state.memoryVelocity);
    }
    case 'ir-helmet-loal': {
      // Helmet-cued LOAL: unlike Stellarine-17 (which flies straight while
      // searching), the cue point is handed over at launch, so the missile
      // turns toward the predicted target area during the search and only
      // needs the seeker to confirm. That is what makes the 110 deg basket
      // usable; the price is a shorter acquisition range.
      const canSee = inFov && env.rangeM <= irLockRangeM(definition, env.targetHeat)
        && env.targetHeat >= 0.2;
      if (canSee) {
        state.acquired = true;
        state.phase = 'terminal';
        state.lockQuality = clamp01(state.lockQuality + env.dt * 3.5);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity, true);
      }
      state.lostSeconds += env.dt;
      state.lockQuality = clamp01(state.lockQuality - env.dt * 0.8);
      if (state.lockQuality <= 0) state.acquired = false;
      state.phase = 'searching';
      return result(state, true, 'memory', predictedAim(), state.memoryVelocity);
    }
    case 'training-ir': {
      // Inert trainer: tracks like a simple IR seeker and is deliberately
      // easy to decoy, but a break only sends it back to searching — it
      // reacquires so the lesson can continue (Thornsting-5 is lost for
      // good in the same situation).
      const canSee = inFov && env.targetHeat >= 0.12;
      if (canSee) {
        state.acquired = true;
        state.phase = 'terminal';
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity, true);
      }
      state.lostSeconds += env.dt;
      state.lockQuality = clamp01(state.lockQuality - env.dt * 1.2);
      if (state.lockQuality <= 0) state.acquired = false;
      state.phase = 'searching';
      return result(state, false, 'none', predictedAim(), state.memoryVelocity);
    }
    case 'ir-scene-match': {
      // GPS midcourse to the snapshot scene (decoy-immune), then the IR
      // imager matches the stored scene in the terminal phase. A hot decoy
      // or a cold / masked scene drops it to memory guidance instead of
      // losing it outright.
      if (env.rangeM > model.terminalRangeM) {
        state.phase = 'coordinate';
        const aim = state.memoryPosition ?? env.targetPosition;
        return result(state, true, 'coordinate', [...aim], [0, 0, 0]);
      }
      const canSee = inFov && env.targetHeat >= 0.08;
      if (canSee) {
        state.phase = 'terminal';
        state.acquired = true;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2.5);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity, true);
      }
      state.lostSeconds += env.dt;
      state.lockQuality = clamp01(state.lockQuality - env.dt);
      state.phase = 'memory';
      return result(state, true, 'memory', predictedAim(), state.memoryVelocity);
    }
    case 'dual-pulse-active': {
      // Datalink-corrected lofted midcourse; the second pulse fires as the
      // active seeker takes over. The seeker basket is narrow (42 deg), so
      // a stale midcourse picture leaves it guiding on memory in the
      // terminal phase until the target re-enters the basket.
      if (env.rangeM <= model.terminalRangeM) {
        state.phase = 'terminal';
        state.acquired = inFov;
        state.lockQuality = clamp01(state.lockQuality + env.dt * (inFov ? 2 : -0.5));
        if (inFov) refreshMemory();
        return result(
          state, true, inFov ? 'target' : 'memory',
          inFov ? env.targetPosition : predictedAim(),
          inFov ? env.targetVelocity : state.memoryVelocity,
          inFov,
        );
      }
      state.phase = 'midcourse';
      if (env.datalinkAvailable) {
        refreshMemory();
        state.lockQuality = clamp01(state.lockQuality + env.dt);
        return result(state, true, 'datalink', env.targetPosition, env.targetVelocity);
      }
      state.lockQuality = clamp01(state.lockQuality - env.dt * 0.35);
      return result(state, true, 'memory', predictedAim(), state.memoryVelocity);
    }
    case 'sea-skim-popup': {
      // Quiet GPS/INS cruise on datalink-refreshed ship coordinates; the
      // low-power dual seeker only wakes inside terminal range (slow lock
      // build-up is the stealth trade), then the guidance law pops it up
      // for the deck dive.
      if (env.rangeM <= model.terminalRangeM) {
        state.phase = 'terminal';
        state.acquired = inFov;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 1.2);
        if (inFov) refreshMemory();
        return result(
          state, true, inFov ? 'target' : 'memory',
          inFov ? env.targetPosition : predictedAim(),
          inFov ? env.targetVelocity : state.memoryVelocity,
          true,
        );
      }
      state.phase = 'midcourse';
      if (env.datalinkAvailable) refreshMemory();
      return result(
        state, true, env.datalinkAvailable ? 'datalink' : 'memory',
        predictedAim(), state.memoryVelocity,
      );
    }
    case 'glide-laser-terminal': {
      // Coordinate glide by default; a laser spot inside terminal range
      // upgrades it to a moving-target weapon, and losing the spot simply
      // falls back to the strike coordinate (no designation-lost state).
      if (env.rangeM <= model.terminalRangeM && env.laserDesignated && inFov) {
        state.phase = 'terminal';
        state.acquired = true;
        state.lockQuality = clamp01(state.lockQuality + env.dt * 2.5);
        state.lostSeconds = 0;
        refreshMemory();
        return result(state, true, 'target', env.targetPosition, env.targetVelocity);
      }
      state.phase = 'coordinate';
      state.acquired = false;
      const aim = state.memoryPosition ?? env.targetPosition;
      return result(state, true, 'coordinate', [...aim], [0, 0, 0]);
    }
    default:
      return result(state, inFov, 'target', env.targetPosition, env.targetVelocity, true);
  }
}

/**
 * Effective probability that this seeker rejects a matching decoy, after
 * ECCM, target heat (a hot, afterburning airframe is harder for a flare to
 * outshine for an imaging seeker) and the target's EW break-lock bonus.
 */
export function effectiveDecoyResistance(
  definition: MissileDefinition,
  input: { targetHeat: number; breakLockBonus: number },
): number {
  const model = definition.seekerModel;
  let resistance = definition.countermeasureResistance + model.eccm * 0.5;
  if (definition.seeker === 'infrared' || definition.seeker === 'dual') {
    resistance += (Math.min(1.6, input.targetHeat) - 0.5) * 0.18;
  }
  if (definition.seeker === 'radar' || definition.seeker === 'dual') {
    resistance -= input.breakLockBonus;
  }
  return Math.max(0.02, Math.min(0.98, resistance));
}
