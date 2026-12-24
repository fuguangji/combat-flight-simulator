/**
 * ILS-style approach state derived from landing guidance — one shared model
 * for the HUD needles, the MFD, the navigation panel, autoland eligibility
 * and the tutorial checkpoints, so every display speaks the same language.
 *
 * Deviation is expressed in "dots" like a real ILS: the localizer full-scale
 * deflection is 2.5° (1.25° per dot), the glideslope 0.7° (0.35° per dot).
 * Positive locDots = aircraft is right of centreline (fly left);
 * positive gsDots = aircraft is above the glide path (descend).
 */
export const LOC_DOT_DEG = 1.25;
export const GS_DOT_DEG = 0.35;
export const ILS_MAX_DOTS = 2;
/** Decision height above the landing surface (m): below this, an unstable
 * approach must go around instead of continuing blind. */
export const DECISION_HEIGHT_AIRPORT_M = 60;
export const DECISION_HEIGHT_CARRIER_M = 45;
/** Where past the threshold the 3° glide path aims (touchdown zone, m).
 *  Shared by landingGuidance (ILS needles / stability / go-around) and the
 *  autoland control law: if the two used different origins, an autoland
 *  flying its own path perfectly would read ~2 dots high at decision
 *  height and go around on itself. */
export const RUNWAY_AIM_DISTANCE = 300;
export const CARRIER_AIM_DISTANCE = 110;
export function glideAimDistance(siteKind: 'airport' | 'carrier'): number {
  return siteKind === 'carrier' ? CARRIER_AIM_DISTANCE : RUNWAY_AIM_DISTANCE;
}

const DEG = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type IlsPhase = 'search' | 'intercept' | 'captured' | 'stable' | 'decision' | 'missed';

export interface IlsInput {
  /** Metres before threshold along the approach (negative = past it). */
  distanceAlong: number;
  /** Metres right of centreline. */
  lateralError: number;
  /** Metres above the 3° glide path (negative = below). */
  glideError: number;
  headingError: number;
  speed: number;
  verticalSpeed: number;
  /** Height above the landing surface, m. */
  heightAboveSurface: number;
  /** Guidance phase from landingGuidance. */
  phase: 'INTERCEPT' | 'FINAL' | 'OVER THRESHOLD' | 'MISSED';
  siteKind: 'airport' | 'carrier';
  /** Planned approach speed (m/s) when known; stability is judged against it. */
  approachSpeed?: number;
  /** Touchdown speed limit (m/s), LANDING.maxSpeed (carrier-adjusted by caller). */
  speedLimit: number;
}

export interface IlsState {
  locDots: number;
  gsDots: number;
  locAngleDeg: number;
  gsAngleDeg: number;
  phase: IlsPhase;
  /** Both needles within 1.5 dots and closing on the final. */
  captured: boolean;
  /** Stabilised-approach criteria all met. */
  stable: boolean;
  decisionHeightM: number;
  belowDecisionHeight: boolean;
  /** Reasons to go around right now (empty = continue). */
  goAroundReasons: string[];
  /** Short correction advice in Traditional Chinese. */
  advice: string;
}

export function ilsDots(lateralError: number, glideError: number, distanceAlong: number): {
  locDots: number; gsDots: number; locAngleDeg: number; gsAngleDeg: number;
} {
  // Angular deviation; near/past the threshold the geometry saturates, so the
  // reference distance is floored to keep the needles meaningful in the flare.
  const ref = Math.max(distanceAlong, 350);
  const locAngleDeg = Math.atan2(lateralError, ref) / DEG;
  const gsAngleDeg = Math.atan2(glideError, ref) / DEG;
  return {
    locAngleDeg,
    gsAngleDeg,
    locDots: clamp(locAngleDeg / LOC_DOT_DEG, -ILS_MAX_DOTS, ILS_MAX_DOTS),
    gsDots: clamp(gsAngleDeg / GS_DOT_DEG, -ILS_MAX_DOTS, ILS_MAX_DOTS),
  };
}

export function evaluateIls(input: IlsInput): IlsState {
  const { locDots, gsDots, locAngleDeg, gsAngleDeg } = ilsDots(
    input.lateralError, input.glideError, input.distanceAlong);
  const decisionHeightM = input.siteKind === 'carrier'
    ? DECISION_HEIGHT_CARRIER_M : DECISION_HEIGHT_AIRPORT_M;
  // The decision point sits ~1.1 km out on a 3° path; only judge it near there,
  // not while still far away at low altitude.
  const belowDecisionHeight = input.heightAboveSurface <= decisionHeightM
    && input.distanceAlong <= 2500 && input.distanceAlong > -1500;
  const speedTarget = input.approachSpeed ?? input.speedLimit;
  const speedOk = input.speed <= speedTarget * 1.18 + 4 && input.speed >= speedTarget * 0.72;
  const sinkOk = input.verticalSpeed >= -Math.max(5.5, input.speed * Math.sin(3 * DEG) * 1.7);
  const headingOk = Math.abs(input.headingError) <= 10 * DEG;
  const captured = input.phase !== 'MISSED'
    && Math.abs(locDots) <= 1.5 && Math.abs(gsDots) <= 1.5
    && input.distanceAlong <= 10_500;
  const stable = captured
    && Math.abs(locDots) <= 1 && Math.abs(gsDots) <= 1
    && speedOk && sinkOk && headingOk
    && input.distanceAlong > -400;

  const goAroundReasons: string[] = [];
  if (input.phase === 'MISSED') goAroundReasons.push('已飛越進場終點（MISSED）');
  if (belowDecisionHeight && !stable && input.distanceAlong > 0) {
    goAroundReasons.push('決斷高度以下仍未穩定進場');
  }
  if (input.distanceAlong < 4000 && input.heightAboveSurface < 150 && input.verticalSpeed < -7) {
    goAroundReasons.push('低高度下沉率過大');
  }
  if (input.distanceAlong > 0 && input.distanceAlong < 2000 && input.speed > input.speedLimit * 1.15) {
    goAroundReasons.push('短五邊速度過高');
  }
  if (input.distanceAlong > 0 && input.distanceAlong < 1500 && Math.abs(input.lateralError) > 180) {
    goAroundReasons.push('短五邊偏離中線過多');
  }

  const phase: IlsPhase = input.phase === 'MISSED' ? 'missed'
    : belowDecisionHeight && input.distanceAlong > -400 ? 'decision'
    : stable ? 'stable'
    : captured ? 'captured'
    : 'intercept';

  let advice: string;
  if (goAroundReasons.length > 0) advice = `重飛 GO AROUND：${goAroundReasons[0]}`;
  else if (Math.abs(locDots) > 1) advice = locDots > 0 ? '定位道偏右，向左修正回中線' : '定位道偏左，向右修正回中線';
  else if (gsDots > 1) advice = '高於下滑道，略收油門增加下降';
  else if (gsDots < -1) advice = '低於下滑道，加油門或拉平爬回';
  else if (!speedOk) advice = input.speed > speedTarget ? '速度偏高，收油門減速' : '速度偏低，加油門防失速';
  else if (!headingOk) advice = input.headingError > 0 ? '向右轉對正進場航向' : '向左轉對正進場航向';
  else if (stable) advice = belowDecisionHeight ? '決斷高度：穩定，繼續落地' : '穩定進場，保持中線與下滑道';
  else advice = '攔截中：對正航向，追定位道與下滑道針';

  return {
    locDots, gsDots, locAngleDeg, gsAngleDeg, phase, captured, stable,
    decisionHeightM, belowDecisionHeight, goAroundReasons, advice,
  };
}

export interface AutolandEligibility {
  /** Guidance selected and every condition met: AUTO will engage autoland. */
  armed: boolean;
  /** Human-readable blockers (empty when armed). */
  blockers: string[];
}

/**
 * Whether autoland may engage right now. Shared by main.ts (the actual
 * decision), the HUD/MFD status line and the tutorial, so the pilot is told
 * exactly the same reason everywhere.
 */
export function assessAutoland(input: {
  hasGuidance: boolean;
  ils: IlsState | null;
  distanceAlong: number;
  lateralError: number;
  glideError: number;
  speed: number;
  /** Stall speed vs the autoland weight limit. */
  stallSpeed: number;
  maxStallSpeed: number;
  approachSpeed: number;
}): AutolandEligibility {
  const blockers: string[] = [];
  if (!input.hasGuidance || !input.ils) {
    blockers.push('尚未選取降落信標（先在雷達選機場／航艦）');
    return { armed: false, blockers };
  }
  if (input.ils.phase === 'missed') blockers.push('進場已錯過（MISSED），請重飛後重新攔截');
  if (!Number.isFinite(input.stallSpeed) || input.stallSpeed > input.maxStallSpeed) {
    blockers.push(`太重：失速速度 ${Math.round(input.stallSpeed)} m/s 超過上限 ${input.maxStallSpeed}，先燒油或改手動降落`);
  }
  if (input.distanceAlong > 15_000) blockers.push(`距離跑道太遠（${(input.distanceAlong / 1000).toFixed(1)} km），先飛近到 15 km 內`);
  if (input.distanceAlong < -400) blockers.push('已飛越跑道頭，請重飛重新進場');
  if (Math.abs(input.lateralError) > 2600) blockers.push(`偏離中線太遠（${Math.round(Math.abs(input.lateralError))} m），先攔截定位道`);
  if (input.glideError > 1000) blockers.push(`高於下滑道太多（+${Math.round(input.glideError)} m），先下降接近下滑道`);
  if (input.glideError < -700) blockers.push(`低於下滑道太多（${Math.round(input.glideError)} m），先爬升接近下滑道`);
  if (input.speed > Math.max(165, input.approachSpeed * 1.9)) {
    blockers.push(`速度太高（${Math.round(input.speed * 1.943844)} KT），先減速到進場速度附近`);
  }
  return { armed: blockers.length === 0, blockers };
}
