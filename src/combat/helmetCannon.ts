import type { HelmetSightTraits } from '../aircraft/traits';
import type { Vec3 } from '../core/math';

/**
 * Helmet-mounted sight (HMD/HMCS) cannon correction — pure logic, no state.
 *
 * A helmet-sight airframe (see `helmetSight` in aircraft/traits.ts) may
 * deflect its cannon off the nose toward where the pilot is looking, or —
 * with a locked target — toward the target's lead (intercept) point, as long
 * as both the look direction and the desired aim stay inside the sight's
 * off-boresight envelope. Outside the envelope, or on an unsupported
 * airframe, the gun falls back to the nose exactly as before.
 *
 * The correction is never perfect: dispersion grows with off-boresight angle
 * (a heavily deflected gun / snap shot scatters), the angular cone tightens
 * again with range (bounded, so linear spread grows sub-linearly and a
 * long-range helmet shot is not pure luck), and the aim can only slew toward
 * a new look direction at a finite rate. AI shooters get extra limits
 * (slower slew = reaction time, extra dispersion = poorer tracking) through
 * the same entry point, so player and AI share one mechanism.
 *
 * All directions / positions are world-frame unless a helper says otherwise.
 * Body frame convention (shared with cockpit/camera.ts): x ahead, y up,
 * z right.
 */

/** Window event the HUD listens to for the live helmet-sight picture. */
export const HELMET_SIGHT_EVENT = 'cfs:helmet-sight';

/**
 * Detail payload for {@link HELMET_SIGHT_EVENT}. The HUD can already derive
 * the basic symbol from the `look` angles + `helmetSightFor(def.key)`, so
 * publishing this event is optional enrichment: it adds the actual fire
 * solution (lead point, slew-lagged aim, dispersion) that only the combat
 * layer knows. Publish it per frame (or whenever it changes) from wherever
 * the look direction and lock target are both known.
 */
export interface HelmetSightEventDetail {
  /** Airframe key the picture belongs to; HUD ignores a mismatched key. */
  aircraftKey?: string;
  supported: boolean;
  inEnvelope: boolean;
  /** Look direction off the nose, degrees. */
  offBoresightDeg: number;
  /** Envelope limit, degrees (null / absent when unsupported). */
  maxOffBoresightDeg?: number | null;
  /** Effective dispersion of the corrected shot, milliradians. */
  dispersionMrad?: number;
  /** True when a locked target is feeding the lead computation. */
  hasTarget?: boolean;
  /** Lead-point direction in body frame (x ahead, y up, z right), for the HUD diamond. */
  leadDirectionBody?: Vec3 | null;
  /** Actual (possibly slew-lagged) aim direction in body frame, for the HUD aim pip. */
  aimDirectionBody?: Vec3 | null;
  reason?: HelmetCannonReason;
  /** performance.now() at publish time; HUD drops pictures older than ~300 ms. */
  atMs?: number;
}

export type HelmetCannonReason =
  /** Corrected aim on the lead point / look point, inside the envelope. */
  | 'ok'
  /** No locked target: aim follows the look direction only. */
  | 'sight-only'
  /** Aim is still slewing toward the desired direction (rate limit hit). */
  | 'slew-limited'
  /** Look or desired aim beyond the off-boresight limit: gun stays on the nose. */
  | 'outside-envelope'
  /** Airframe has no helmet sight: gun stays on the nose. */
  | 'unsupported'
  /** Degenerate input (zero / non-finite direction, bad muzzle velocity). */
  | 'invalid-input';

/** Extra limits for AI shooters: reaction / tracking quality, not hardware. */
export interface HelmetAiLimits {
  /** Cap on aim slew, deg/s (combined with the sight's own rate by min). */
  maxSlewRateDegPerSec?: number;
  /** Flat extra dispersion added to every helmet-aimed shot, milliradians. */
  extraDispersionMrad?: number;
}

export interface HelmetCannonInput {
  /** Nose (boresight) direction, world frame. Need not be normalised. */
  noseDirection: Vec3;
  /** Pilot look direction, world frame. Need not be normalised. */
  lookDirection: Vec3;
  shooterPosition: Vec3;
  /** Shooter velocity, m/s (projectiles inherit it). Default stationary. */
  shooterVelocity?: Vec3;
  /** Locked target position; omit / null for sight-only aiming. */
  targetPosition?: Vec3 | null;
  /** Locked target velocity, m/s. Default stationary. */
  targetVelocity?: Vec3;
  /** Cannon muzzle velocity, m/s (cannonCatalog `muzzleVelocityMps`). */
  muzzleVelocityMps: number;
  /** Helmet-sight fit (`helmetSightFor(key)`); undefined / null = unsupported. */
  sight?: HelmetSightTraits | null;
  /** Cannon base dispersion, mrad (cannonCatalog `dispersionMrad`). Default 4. */
  baseDispersionMrad?: number;
  /**
   * Range used for the dispersion range factor when there is no target
   * (sight-only). With a target the real range always wins. Default 800 m.
   */
  rangeM?: number;
  /**
   * Previous frame's / shot's aim direction. When given together with
   * `dtSeconds`, the aim slews toward the desired direction at the effective
   * slew rate instead of snapping to it.
   */
  previousAimDirection?: Vec3 | null;
  /** Seconds since `previousAimDirection` was valid. */
  dtSeconds?: number;
  /** AI reaction / accuracy limits; omit for the player. */
  ai?: HelmetAiLimits;
  /**
   * Gravity for drop compensation, m/s^2. Default 9.81, matching the bullet
   * sim; pass 0 to aim straight at the lead point.
   */
  gravityMps2?: number;
}

export interface HelmetCannonSolution {
  supported: boolean;
  /** Look and desired aim both inside the off-boresight envelope. */
  inEnvelope: boolean;
  /** Look direction off the nose, degrees. */
  offBoresightDeg: number;
  /** Desired aim (lead point / look point) off the nose, degrees. */
  desiredOffBoresightDeg: number;
  /** Envelope limit, degrees (0 when unsupported). */
  maxOffBoresightDeg: number;
  /** Unit direction the gun actually fires along (nose when uncorrected). */
  aimDirection: Vec3;
  /** Unit direction the sight wants (lead point / look), before slew limiting. */
  desiredDirection: Vec3;
  /** Effective dispersion cone half-angle for this shot, milliradians. */
  dispersionMrad: number;
  /** Intercept point the aim was computed against (target given only). */
  leadPoint?: Vec3;
  /** Estimated projectile time of flight to the lead point, seconds. */
  timeOfFlightSec?: number;
  /** Shooter-to-target range, metres (target given only). */
  rangeM?: number;
  /** True when the slew rate kept the aim short of the desired direction. */
  slewLimited: boolean;
  reason: HelmetCannonReason;
}

const DEG = 180 / Math.PI;
const EPS_DEG = 1e-6;

const isFiniteVec = (v: Vec3 | null | undefined): v is Vec3 =>
  !!v && v.every((c) => Number.isFinite(c));

function normalize(v: Vec3): Vec3 | null {
  if (!isFiniteVec(v)) return null;
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-9)) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Angle between two directions, degrees in [0, 180]. NaN-safe: returns 180. */
export function angleBetweenDeg(a: Vec3, b: Vec3): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 180;
  const c = Math.min(1, Math.max(-1, dot(na, nb)));
  return Math.acos(c) * DEG;
}

/**
 * Pilot look direction in body frame from free-look angles (ui/look.ts:
 * yaw + = look right, pitch + = look up). Matches cockpit/camera.ts
 * `applyLook`: forward = [cosYaw*cosPitch, sinPitch, sinYaw*cosPitch].
 * Rotate by the aircraft orientation quaternion for the world direction.
 */
export function lookDirectionBody(yawRad: number, pitchRad: number): Vec3 {
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cp = Math.cos(pitchRad);
  const sp = Math.sin(pitchRad);
  return [cy * cp, sp, sy * cp];
}

/**
 * Dispersion of a helmet-aimed shot, milliradians.
 *
 * - Grows quadratically with the fraction of the envelope used: a shot at
 *   the off-boresight limit scatters ~2.8x the on-nose cone.
 * - The angular cone decays with range (reference 800 m, bounded to
 *   0.65x..1.6x): close-in snap shots are the wildest, and at long range the
 *   linear spread grows sub-linearly instead of making hits pure luck.
 * - `dispersionFactor` is the sight fit's quality multiplier; AI extra
 *   dispersion is added flat on top.
 */
export function helmetDispersionMrad(args: {
  baseDispersionMrad: number;
  offBoresightDeg: number;
  maxOffBoresightDeg: number;
  rangeM: number;
  dispersionFactor?: number;
  extraDispersionMrad?: number;
}): number {
  const base = Math.max(0, args.baseDispersionMrad);
  const frac = args.maxOffBoresightDeg > 0
    ? Math.min(1, Math.max(0, args.offBoresightDeg / args.maxOffBoresightDeg))
    : 0;
  const offFactor = 1 + 1.8 * frac * frac;
  const range = Number.isFinite(args.rangeM) && args.rangeM > 0 ? args.rangeM : 800;
  const rangeFactor = Math.min(1.6, Math.max(0.65, Math.sqrt(800 / Math.max(200, range))));
  const quality = args.dispersionFactor !== undefined && Number.isFinite(args.dispersionFactor)
    ? Math.max(0.1, args.dispersionFactor)
    : 1;
  const extra = Math.max(0, args.extraDispersionMrad ?? 0);
  return base * quality * offFactor * rangeFactor + extra;
}

/** Rotate unit `from` toward unit `to` by at most `maxDeg` (slerp). */
function slewToward(from: Vec3, to: Vec3, maxDeg: number): { direction: Vec3; limited: boolean } {
  const angleDeg = angleBetweenDeg(from, to);
  if (angleDeg <= maxDeg + EPS_DEG || angleDeg < 1e-9) return { direction: to, limited: false };
  if (!(maxDeg > 0)) return { direction: from, limited: true };
  const angle = angleDeg / DEG;
  const t = maxDeg / angleDeg;
  const sin = Math.sin(angle);
  if (Math.abs(sin) < 1e-9) return { direction: from, limited: true };
  const a = Math.sin((1 - t) * angle) / sin;
  const b = Math.sin(t * angle) / sin;
  const blended: Vec3 = [
    a * from[0] + b * to[0],
    a * from[1] + b * to[1],
    a * from[2] + b * to[2],
  ];
  return { direction: normalize(blended) ?? from, limited: true };
}

/**
 * Lead (intercept) point for a constant-velocity target, by iterating the
 * projectile time of flight: guess t from the current range, move the target
 * to t, recompute t from where the projectile (shooter velocity + muzzle
 * velocity along the aim) must actually go, repeat. Converges in a few
 * iterations for any target slower than the muzzle velocity. Gravity drop
 * is compensated by raising the aim point by 1/2 g t^2 (the returned
 * `leadPoint` stays the true intercept point; `aimPoint` is where the gun
 * actually points). Bullet drag is not modelled.
 */
export function leadPointFor(args: {
  shooterPosition: Vec3;
  shooterVelocity?: Vec3;
  targetPosition: Vec3;
  targetVelocity?: Vec3;
  muzzleVelocityMps: number;
  iterations?: number;
  /** Gravity for drop compensation, m/s^2. Default 9.81; 0 disables. */
  gravityMps2?: number;
}): { leadPoint: Vec3; aimPoint: Vec3; timeOfFlightSec: number; rangeM: number } | null {
  const { shooterPosition: s, targetPosition: p } = args;
  if (!isFiniteVec(s) || !isFiniteVec(p) || !(args.muzzleVelocityMps > 0)) return null;
  const vs: Vec3 = isFiniteVec(args.shooterVelocity) ? args.shooterVelocity : [0, 0, 0];
  const vt: Vec3 = isFiniteVec(args.targetVelocity) ? args.targetVelocity : [0, 0, 0];
  const gravity = args.gravityMps2 !== undefined && Number.isFinite(args.gravityMps2)
    ? Math.max(0, args.gravityMps2)
    : 9.81;
  const rangeM = Math.hypot(p[0] - s[0], p[1] - s[1], p[2] - s[2]);
  let t = rangeM / args.muzzleVelocityMps;
  const iterations = Math.max(1, Math.min(16, args.iterations ?? 6));
  for (let i = 0; i < iterations; i++) {
    // Where the muzzle-velocity part of the projectile must reach by time t:
    // lead point minus the distance the shooter's own velocity contributes.
    const dx = p[0] + vt[0] * t - s[0] - vs[0] * t;
    const dy = p[1] + vt[1] * t - s[1] - vs[1] * t + 0.5 * gravity * t * t;
    const dz = p[2] + vt[2] * t - s[2] - vs[2] * t;
    const next = Math.hypot(dx, dy, dz) / args.muzzleVelocityMps;
    if (!Number.isFinite(next)) return null;
    if (Math.abs(next - t) < 1e-6) { t = next; break; }
    t = next;
  }
  const leadPoint: Vec3 = [p[0] + vt[0] * t, p[1] + vt[1] * t, p[2] + vt[2] * t];
  return {
    leadPoint,
    aimPoint: [leadPoint[0], leadPoint[1] + 0.5 * gravity * t * t, leadPoint[2]],
    timeOfFlightSec: t,
    rangeM,
  };
}

/**
 * Solve one helmet-aimed cannon shot. Stateless: slew limiting only applies
 * when the caller feeds back `previousAimDirection` + `dtSeconds`.
 */
export function solveHelmetCannon(input: HelmetCannonInput): HelmetCannonSolution {
  const baseDispersion = input.baseDispersionMrad !== undefined
    && Number.isFinite(input.baseDispersionMrad)
    ? Math.max(0, input.baseDispersionMrad)
    : 4;
  const nose = normalize(input.noseDirection);
  const look = normalize(input.lookDirection);
  const sight = input.sight ?? undefined;
  const maxOff = sight && Number.isFinite(sight.maxOffBoresightDeg)
    ? Math.max(0, sight.maxOffBoresightDeg)
    : 0;
  const supported = !!sight && maxOff > 0;

  if (!nose || !look || !(input.muzzleVelocityMps > 0) || !isFiniteVec(input.shooterPosition)) {
    const fallback: Vec3 = nose ?? [1, 0, 0];
    return {
      supported,
      inEnvelope: false,
      offBoresightDeg: nose && look ? angleBetweenDeg(nose, look) : 180,
      desiredOffBoresightDeg: nose && look ? angleBetweenDeg(nose, look) : 180,
      maxOffBoresightDeg: maxOff,
      aimDirection: fallback,
      desiredDirection: look ?? fallback,
      dispersionMrad: baseDispersion,
      slewLimited: false,
      reason: 'invalid-input',
    };
  }

  const offBoresightDeg = angleBetweenDeg(nose, look);

  // Desired aim: lead point with a locked target, else the look direction
  // itself (sight-only has no range to solve own-velocity drift against;
  // the pilot walks the tracers onto the target).
  let desired = look;
  let leadPoint: Vec3 | undefined;
  let timeOfFlightSec: number | undefined;
  let rangeM: number | undefined;
  if (isFiniteVec(input.targetPosition)) {
    const lead = leadPointFor({
      shooterPosition: input.shooterPosition,
      shooterVelocity: input.shooterVelocity,
      targetPosition: input.targetPosition,
      targetVelocity: input.targetVelocity,
      muzzleVelocityMps: input.muzzleVelocityMps,
      gravityMps2: input.gravityMps2,
    });
    if (lead) {
      leadPoint = lead.leadPoint;
      timeOfFlightSec = lead.timeOfFlightSec;
      rangeM = lead.rangeM;
      // The projectile inherits the shooter's velocity, so the gun itself
      // must point along (aim point - shooter - shooterVelocity * t), which
      // is not the same as pointing at the aim point when moving.
      const vs: Vec3 = isFiniteVec(input.shooterVelocity) ? input.shooterVelocity : [0, 0, 0];
      desired = normalize([
        lead.aimPoint[0] - input.shooterPosition[0] - vs[0] * lead.timeOfFlightSec,
        lead.aimPoint[1] - input.shooterPosition[1] - vs[1] * lead.timeOfFlightSec,
        lead.aimPoint[2] - input.shooterPosition[2] - vs[2] * lead.timeOfFlightSec,
      ]) ?? look;
    }
  }
  const desiredOffBoresightDeg = angleBetweenDeg(nose, desired);
  const hasTarget = leadPoint !== undefined;

  if (!supported) {
    return {
      supported: false,
      inEnvelope: false,
      offBoresightDeg,
      desiredOffBoresightDeg,
      maxOffBoresightDeg: 0,
      aimDirection: nose,
      desiredDirection: desired,
      dispersionMrad: baseDispersion,
      leadPoint,
      timeOfFlightSec,
      rangeM,
      slewLimited: false,
      reason: 'unsupported',
    };
  }

  // Both the pilot's gaze and the gun's desired deflection must fit the
  // envelope: looking away from a locked target does not auto-aim the gun,
  // and a lead point beyond the limit cannot be reached by looking harder.
  const inEnvelope = offBoresightDeg <= maxOff + EPS_DEG
    && desiredOffBoresightDeg <= maxOff + EPS_DEG;
  if (!inEnvelope) {
    return {
      supported: true,
      inEnvelope: false,
      offBoresightDeg,
      desiredOffBoresightDeg,
      maxOffBoresightDeg: maxOff,
      aimDirection: nose,
      desiredDirection: desired,
      dispersionMrad: baseDispersion,
      leadPoint,
      timeOfFlightSec,
      rangeM,
      slewLimited: false,
      reason: 'outside-envelope',
    };
  }

  // Slew limiting: the corrected aim swings at a finite rate. The sight's
  // hardware rate and an AI shooter's reaction cap combine by min.
  let aim = desired;
  let slewLimited = false;
  const previous = normalize(input.previousAimDirection ?? [0, 0, 0]);
  if (previous && input.dtSeconds !== undefined && Number.isFinite(input.dtSeconds)) {
    const rates = [sight.slewRateDegPerSec, input.ai?.maxSlewRateDegPerSec]
      .filter((r): r is number => r !== undefined && Number.isFinite(r) && r > 0);
    if (rates.length > 0) {
      const maxStepDeg = Math.min(...rates) * Math.max(0, input.dtSeconds);
      const stepped = slewToward(previous, desired, maxStepDeg);
      aim = stepped.direction;
      slewLimited = stepped.limited;
    }
  }

  const dispersionMrad = helmetDispersionMrad({
    baseDispersionMrad: baseDispersion,
    // Scatter follows how far the gun is actually deflected, not the gaze.
    offBoresightDeg: angleBetweenDeg(nose, aim),
    maxOffBoresightDeg: maxOff,
    rangeM: rangeM ?? input.rangeM ?? 800,
    dispersionFactor: sight.dispersionFactor,
    extraDispersionMrad: input.ai?.extraDispersionMrad,
  });

  return {
    supported: true,
    inEnvelope: true,
    offBoresightDeg,
    desiredOffBoresightDeg,
    maxOffBoresightDeg: maxOff,
    aimDirection: aim,
    desiredDirection: desired,
    dispersionMrad,
    leadPoint,
    timeOfFlightSec,
    rangeM,
    slewLimited,
    reason: slewLimited ? 'slew-limited' : hasTarget ? 'ok' : 'sight-only',
  };
}
