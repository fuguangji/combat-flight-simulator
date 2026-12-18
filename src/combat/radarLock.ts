/**
 * Radar target lock state machine — the single source of truth shared by the
 * combat layer (launch conditions), the HUD/MFD readouts and the tutorial
 * checkpoints. Pure functions: the arcade layer feeds live geometry in and
 * reads phase/quality out; nothing here touches the DOM or the simulation.
 *
 * Phases: search (no selection) → selected → acquiring (lock requested,
 * quality building) → locked (quality high enough to launch / designate).
 * Quality decays when the target leaves radar range or the seeker basket, so
 * a lock can degrade back to acquiring and be lost — the pilot sees why.
 */
export type LockPhase = 'search' | 'selected' | 'acquiring' | 'locked' | 'lost';

/** Quality at/above which the lock counts as established. */
export const LOCK_QUALITY_THRESHOLD = 0.85;
/** Seconds of good geometry to build a full-quality lock. */
export const LOCK_BUILD_SECONDS = 1.1;
/** Off-boresight angle beyond which quality cannot build (deg). */
export const LOCK_BASKET_DEG = 70;

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

export interface LockInput {
  hasSelection: boolean;
  alive: boolean;
  friendly: boolean;
  /** Pilot has requested lock (focus toggle on). */
  lockRequested: boolean;
  rangeM: number;
  /** Effective radar/lock range for this contact (stealth/pod adjusted). */
  radarRangeM: number;
  offBoresightDeg: number;
  /** Positive = closing. */
  closureMps: number;
  kind: 'air' | 'ground';
  /** Current equipment category matches the target kind. */
  equipmentMatches: boolean;
}

export interface LockState {
  phase: LockPhase;
  /** 0..1 track quality. */
  quality: number;
  /** Lock established (phase === 'locked'); launch/designation may use it. */
  established: boolean;
  inRange: boolean;
  inBasket: boolean;
  rangeM: number;
  closureMps: number;
  /** Seconds to merge at current closure; null when opening / stationary. */
  timeToInterceptSec: number | null;
  /** Why the lock is not established / what to do next (zh-Hant). */
  advice: string;
}

/** Advance lock quality by dt given current geometry. */
export function stepLockQuality(quality: number, input: LockInput, dt: number): number {
  const step = Math.max(0, Math.min(dt, 0.25));
  if (!input.hasSelection || !input.alive || !input.lockRequested) return 0;
  const inRange = input.rangeM <= input.radarRangeM;
  const inBasket = input.offBoresightDeg <= LOCK_BASKET_DEG;
  if (inRange && inBasket) {
    // Closer and more centred = faster, steadier track.
    const rangeFactor = 1 - 0.45 * Math.min(1, input.rangeM / Math.max(1, input.radarRangeM));
    const basketFactor = 1 - 0.5 * (input.offBoresightDeg / LOCK_BASKET_DEG);
    return clamp01(quality + (step / LOCK_BUILD_SECONDS) * rangeFactor * basketFactor * 1.6);
  }
  // Degrade: out of range decays fast, out of basket more slowly.
  const decay = inRange ? 0.55 : 1.4;
  return clamp01(quality - step * decay);
}

export function evaluateLock(input: LockInput, quality: number): LockState {
  const q = clamp01(quality);
  const inRange = input.hasSelection && input.rangeM <= input.radarRangeM;
  const inBasket = input.offBoresightDeg <= LOCK_BASKET_DEG;
  const established = input.lockRequested && input.alive && inRange && q >= LOCK_QUALITY_THRESHOLD;
  let phase: LockPhase;
  if (!input.hasSelection) phase = 'search';
  else if (!input.alive) phase = 'lost';
  else if (established) phase = 'locked';
  else if (input.lockRequested) phase = q > 0.05 || inRange ? 'acquiring' : 'lost';
  else phase = 'selected';

  let advice: string;
  if (!input.hasSelection) advice = '搜尋中：用 Tab 或點接觸點選取目標';
  else if (!input.alive) advice = '目標已摧毀，選取下一個接觸點';
  else if (input.friendly) advice = '友軍接觸點：可追蹤，不可發射';
  else if (!inRange) advice = `超出雷達範圍（${(input.rangeM / 1000).toFixed(1)} / ${(input.radarRangeM / 1000).toFixed(1)} km），接近或加大雷達範圍`;
  else if (!input.lockRequested) advice = '已選取：按「鎖定」建立追蹤';
  else if (!inBasket) advice = `目標離軸 ${Math.round(input.offBoresightDeg)}°，轉向目標讓它進入 ${LOCK_BASKET_DEG}° 籃內`;
  else if (!established) advice = `鎖定中…品質 ${Math.round(q * 100)}%，保持目標在前方`;
  else if (!input.equipmentMatches) advice = input.kind === 'air'
    ? '已鎖定空中目標：目前彈種為對地，請按 Q 切換或改選地面目標'
    : '已鎖定地面目標：目前彈種為對空，請按 Q 切換或改選空中目標';
  else advice = '已鎖定 LOCK：可發射（仍受射程與逐彈種條件限制）';

  return {
    phase,
    quality: q,
    established,
    inRange,
    inBasket,
    rangeM: input.rangeM,
    closureMps: input.closureMps,
    timeToInterceptSec: input.closureMps > 1 ? input.rangeM / input.closureMps : null,
    advice,
  };
}

/** Closure rate (m/s, positive closing) from relative position/velocity. */
export function closureRate(
  ownPos: readonly number[], ownVel: readonly number[],
  targetPos: readonly number[], targetVel: readonly number[],
): number {
  const rx = targetPos[0] - ownPos[0];
  const ry = targetPos[1] - ownPos[1];
  const rz = targetPos[2] - ownPos[2];
  const range = Math.hypot(rx, ry, rz);
  if (range < 1) return 0;
  const rvx = targetVel[0] - ownVel[0];
  const rvy = targetVel[1] - ownVel[1];
  const rvz = targetVel[2] - ownVel[2];
  return -(rx * rvx + ry * rvy + rz * rvz) / range;
}

/** Guidance modes that may launch without the shooter's own established lock. */
export function isLockOptionalMode(mode: string, wingmanAvailable: boolean): boolean {
  return mode === 'ir-imaging-loal' || mode === 'gps-ins-glide'
    || mode === 'hypersonic-glide' || mode === 'sea-skim-dual'
    || mode === 'passive-radiation' || mode === 'ir-helmet-loal'
    || mode === 'sea-skim-popup' || mode === 'glide-laser-terminal'
    || ((mode === 'datalink-dual' || mode === 'dual-pulse-active') && wingmanAvailable);
}
