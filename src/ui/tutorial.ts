import type { AircraftSnapshot } from '../physics/stateLayout';
import { attitudeFromQuat } from '../cockpit/camera';
import { radToDeg } from '../core/math';
import type { LockState } from '../combat/radarLock';
import type { IlsState } from '../navigation/ils';
import {
  answerWithin, approachSpeedMps, fuelEnduranceMin, fuelRangeKm, glideHeightM,
  glideSinkMps, missileGameRangeM, msToKt, timeToCoverSec, turnLoadFactor, turnRadiusM,
} from './flightMath';

/** Warning bits in the warning mask (see physics/warnings.ts). */
const WARN_PULL_UP_BIT = 0;
const WARN_STALL_BIT = 1;
const WARN_AOA_BIT = 7;

/** One-shot things the pilot can do outside the flight model; reported by main.ts. */
export type TutorialEvent =
  | 'look' | 'recenter' | 'waypoint' | 'contact' | 'focus' | 'fire' | 'landing-site'
  | 'gear' | 'canopy' | 'countermeasure' | 'weapon-cycle' | 'cannon' | 'mfd'
  | 'gamepad' | 'autoland-engaged' | 'go-around' | 'pause';
/** Switches that are either on or off right now. */
export type TutorialFlag = 'map' | 'nav' | 'radar' | 'autopilot' | 'landingGuide' | 'gearDown' | 'autoland';

/**
 * Physical cockpit controls the tutorial can highlight and require the pilot
 * to actually press. These ids are the tutorial's canonical spelling; the
 * cockpit line may spell some of them differently (see
 * COCKPIT_CONTROL_ALIASES / normalizeCockpitControlId).
 */
export const COCKPIT_CONTROL_IDS = [
  'AUTO', 'GEAR', 'CANOPY', 'WPT', 'FIELD', 'APP', 'RADAR', 'RNG', 'SENS',
  'AP-ALT', 'AP-HDG', 'AP-THR', 'WPN', 'LOCK', 'FIRE', 'GUN', 'CHAFF', 'FLARE',
  'TGT', 'MFD', 'NAV', 'ILS', 'GO-AROUND',
  'JAM', 'SCAN', 'LINK', 'LASER', 'ZOOM', 'JETTISON', 'HMD',
] as const;
export type CockpitControlId = (typeof COCKPIT_CONTROL_IDS)[number];

/** Canonical tutorial id → spellings used by the existing cockpit switches. */
export const COCKPIT_CONTROL_ALIASES: Readonly<Record<CockpitControlId, readonly string[]>> = {
  AUTO: ['AUTO', 'AUTOPILOT'],
  GEAR: ['GEAR'],
  CANOPY: ['CANOPY'],
  WPT: ['WPT', 'WAYPOINT'],
  FIELD: ['FIELD', 'AIRFIELD'],
  APP: ['APP', 'APPROACH'],
  RADAR: ['RADAR'],
  RNG: ['RNG', 'RADAR-RANGE', 'RANGE'],
  SENS: ['SENS', 'RADAR-SENS', 'SENSITIVITY'],
  'AP-ALT': ['AP-ALT', 'AP ALT', 'AP_ALT'],
  'AP-HDG': ['AP-HDG', 'AP HDG', 'AP_HDG'],
  'AP-THR': ['AP-THR', 'AP THR', 'AP_THR'],
  WPN: ['WPN', 'WEAPON', 'STORE'],
  LOCK: ['LOCK'],
  FIRE: ['FIRE', 'MISSILE'],
  GUN: ['GUN', 'CANNON'],
  CHAFF: ['CHAFF'],
  FLARE: ['FLARE'],
  TGT: ['TGT', 'TARGET'],
  MFD: ['MFD', 'PAGE', 'MFD-MAP', 'MFD-POD', 'MFD-RADAR', 'MFD-FLIGHT', 'MFD-STORES', 'MFD-ILS', 'MFD-SYS'],
  NAV: ['NAV', 'MAP'],
  ILS: ['ILS'],
  'GO-AROUND': ['GO-AROUND', 'GO AROUND', 'GO_AROUND', 'GOAROUND', 'GA', 'G/A'],
  JAM: ['JAM', 'EW', 'JAMMER'],
  SCAN: ['SCAN', 'RECON'],
  LINK: ['LINK', 'DATALINK'],
  LASER: ['LASER', 'DESIGNATOR'],
  ZOOM: ['ZOOM', 'POD-ZOOM'],
  JETTISON: ['JETTISON', 'JETT', 'DROP-TANK'],
  HMD: ['HMD', 'HELMET', 'HMCS'],
};

/**
 * Canonical tutorial id → id in the cockpit control catalogue
 * (src/cockpit/controls.ts), for highlight requests. Only the entries that
 * differ from the canonical spelling are non-identity.
 */
export const COCKPIT_CONTROL_COCKPIT_ID: Readonly<Record<CockpitControlId, string>> = {
  AUTO: 'AUTO', GEAR: 'GEAR', CANOPY: 'CANOPY', WPT: 'WAYPOINT', FIELD: 'AIRFIELD',
  APP: 'APPROACH', RADAR: 'RADAR', RNG: 'RNG', SENS: 'SENS',
  'AP-ALT': 'AP-ALT', 'AP-HDG': 'AP-HDG', 'AP-THR': 'AP-THR', WPN: 'WPN',
  LOCK: 'LOCK', FIRE: 'FIRE', GUN: 'GUN', CHAFF: 'CHAFF', FLARE: 'FLARE',
  TGT: 'TGT', MFD: 'PAGE', NAV: 'NAV', ILS: 'ILS', 'GO-AROUND': 'GA',
  JAM: 'JAM', SCAN: 'SCAN', LINK: 'LINK', LASER: 'LASER', ZOOM: 'ZOOM',
  JETTISON: 'JETTISON', HMD: 'HMD',
};

/** Map any cockpit spelling (WAYPOINT, "AP ALT", go_around…) to the canonical id. */
export function normalizeCockpitControlId(raw: string): CockpitControlId | null {
  const wanted = raw.trim().toUpperCase();
  for (const id of COCKPIT_CONTROL_IDS) {
    if (COCKPIT_CONTROL_ALIASES[id].some((alias) => alias.toUpperCase() === wanted)) return id;
  }
  return null;
}

export interface TutorialContext {
  s: AircraftSnapshot;
  /** Events that happened since the current step began. */
  seen: ReadonlySet<TutorialEvent>;
  flags: ReadonlySet<TutorialFlag>;
  waypoint: { x: number; z: number } | null;
  /** Live radar lock state (same object the HUD/launch logic uses). */
  lock: LockState | null;
  /** Live ILS state (same object the HUD needles use). */
  ils: IlsState | null;
  /** Why autoland cannot engage right now (empty = armed). */
  autolandBlockers: readonly string[];
  /** Physical cockpit controls pressed since the current step began. */
  controls: ReadonlySet<CockpitControlId>;
}

export type TutorialQuizTopic =
  | 'units' | 'closure' | 'fuel' | 'mtow' | 'glide' | 'approach'
  | 'turn' | 'turn-radius' | 'missile-range' | 'missile-time' | 'radar-range';

export interface TutorialQuiz {
  question: string;
  /** Multiple-choice options; omit for a numeric answer. */
  choices?: readonly string[];
  /** Index into choices, or the expected numeric value. */
  answer: number;
  unit?: string;
  /** Relative tolerance for numeric answers. */
  tolerance?: number;
  explain: string;
  /** Topic for randomised variants (absent for fixed judgement questions). */
  topic?: TutorialQuizTopic;
  /** Parameters the question was generated from (answer is derived by formula). */
  params?: Readonly<Record<string, number>>;
  /** The formula, in words/symbols. */
  formula?: string;
  /** Step-by-step worked calculation, shown in feedback after answering. */
  workedExample?: readonly string[];
}

export type TutorialCalculator = 'units' | 'fuel' | 'glide' | 'turn' | 'missile';

export interface TutorialStep {
  id: string;
  title: string;
  hint: string;
  /** Replaces `hint` on touch devices. */
  touchHint?: string;
  /** Replaces `hint` when a gamepad is connected. */
  gamepadHint?: string;
  /**
   * `read` pages wait for "next"; `quiz` pages wait for a correct answer;
   * the autopilot keeps the aircraft safe during both.
   */
  kind?: 'action' | 'read' | 'quiz';
  /** Bullet lines shown under the hint (mostly for `read` pages). */
  body?: readonly string[];
  /** Touch-device variant of `body`. */
  touchBody?: readonly string[];
  quiz?: TutorialQuiz;
  /** When set, the Tutorial regenerates this quiz per seed/attempt. */
  quizTopic?: TutorialQuizTopic;
  /** Interactive calculator shown with this step. */
  calculator?: TutorialCalculator;
  /** Needs a keyboard (hidden on touch devices). */
  keyboardOnly?: boolean;
  /** Only shown when a gamepad is connected at chapter start. */
  gamepadOnly?: boolean;
  /** Skipped for aircraft without an afterburner. */
  needsAfterburner?: boolean;
  // ---- structured lesson fields (every built-in step provides all of them) ----
  /** What this step teaches / asks the pilot to achieve. */
  objective?: string;
  /** Why it matters in real flying in this game. */
  why?: string;
  /** Ordered procedure lines. */
  procedure?: readonly string[];
  /** The exact success standard the judge uses. */
  success?: string;
  /** Common mistakes and how to fix them. */
  mistakes?: readonly string[];
  /** Physical cockpit control to highlight for this step, if any. */
  highlightControl?: CockpitControlId | null;
  /** Seconds the condition must hold continuously (mirrors `hold`). */
  holdSeconds?: number;
  /** True while the condition holds; the step completes after it has held for `hold` seconds. */
  test: (c: TutorialContext) => boolean;
  hold: number;
  /** Live correction hint while the step is not yet satisfied. */
  correction?: (c: TutorialContext) => string | null;
}

export type TutorialChapterId =
  | 'cockpit-tour' | 'preflight-takeoff' | 'climb-cruise' | 'basic-maneuvers'
  | 'stall-recovery' | 'navigation' | 'radar-lock' | 'weapons'
  | 'countermeasures' | 'approach-ils' | 'landing-taxi' | 'mission-practice'
  | 'flight-math';

/** Chapter ids from the previous five-chapter course (saved progress). */
export type LegacyTutorialChapterId = 'controls' | 'setup' | 'sensors' | 'math' | 'knowledge';

export interface TutorialChapter {
  id: TutorialChapterId;
  title: string;
  en: string;
  summary: string;
  /** Old chapter ids whose saved completion should count toward this lesson. */
  legacyIds: readonly LegacyTutorialChapterId[];
  steps: readonly TutorialStep[];
}

/** Old chapter id → new lessons that replace it (first entry is the primary). */
export const LEGACY_TUTORIAL_CHAPTER_MAP: Readonly<Record<LegacyTutorialChapterId, readonly TutorialChapterId[]>> = {
  controls: ['cockpit-tour', 'preflight-takeoff', 'climb-cruise', 'basic-maneuvers'],
  setup: ['navigation', 'mission-practice', 'preflight-takeoff'],
  sensors: ['radar-lock', 'weapons', 'countermeasures', 'approach-ils'],
  math: ['flight-math'],
  knowledge: ['stall-recovery', 'landing-taxi', 'basic-maneuvers'],
};

const isLegacyId = (id: string): id is LegacyTutorialChapterId =>
  Object.prototype.hasOwnProperty.call(LEGACY_TUTORIAL_CHAPTER_MAP, id);

/** Primary new lesson for a saved chapter id (identity for current ids). */
export function migrateTutorialChapterId(saved: string): TutorialChapterId | null {
  if (isLegacyId(saved)) return LEGACY_TUTORIAL_CHAPTER_MAP[saved][0];
  return TUTORIAL_CHAPTERS.some((c) => c.id === saved) ? (saved as TutorialChapterId) : null;
}

/**
 * Expand a saved `cfs.tutorial.done` list: legacy ids credit every lesson
 * that replaced them, current ids pass through, unknown ids are dropped.
 */
export function migrateTutorialDoneIds(saved: readonly string[]): TutorialChapterId[] {
  const out = new Set<TutorialChapterId>();
  for (const id of saved) {
    if (isLegacyId(id)) for (const next of LEGACY_TUTORIAL_CHAPTER_MAP[id]) out.add(next);
    else {
      const migrated = migrateTutorialChapterId(id);
      if (migrated) out.add(migrated);
    }
  }
  return TUTORIAL_CHAPTERS.map((c) => c.id).filter((id) => out.has(id));
}

export interface TutorialProgressSave {
  chapter: string;
  index: number;
  done: boolean;
  /** Step id at save time; preferred over `index` when resuming because
   *  the step list varies with device (touch/gamepad) and afterburner. */
  stepId?: string;
}

/**
 * Migrate a saved `cfs.tutorial.progress` object. Step indices do not carry
 * over between courses, so a migrated legacy position restarts its primary
 * replacement lesson; current ids pass through unchanged.
 */
export function migrateTutorialProgress(
  saved: TutorialProgressSave | null | undefined,
): (TutorialProgressSave & { chapter: TutorialChapterId; migratedFrom?: string }) | null {
  if (!saved || typeof saved.chapter !== 'string') return null;
  const chapter = migrateTutorialChapterId(saved.chapter);
  if (!chapter) return null;
  if (chapter === saved.chapter) {
    return {
      chapter,
      index: typeof saved.index === 'number' && Number.isFinite(saved.index) ? saved.index : 0,
      done: Boolean(saved.done),
      ...(typeof saved.stepId === 'string' ? { stepId: saved.stepId } : {}),
    };
  }
  return { chapter, index: 0, done: false, migratedFrom: saved.chapter };
}

const attitude = (s: AircraftSnapshot) => {
  const a = attitudeFromQuat(s.orientation);
  return { pitch: radToDeg(a.pitch), roll: radToDeg(a.roll), heading: a.heading };
};

const never = (): boolean => false;
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const kt = (ms: number): number => Math.round(msToKt(ms));

/** Bearing (rad) from the aircraft to the waypoint, same convention as the navigation map. */
export function bearingTo(from: { x: number; z: number }, to: { x: number; z: number }): number {
  return Math.atan2(to.x - from.x, -(to.z - from.z));
}

const lockCorrection = (c: TutorialContext): string | null => c.lock?.advice ?? null;
const ilsCorrection = (c: TutorialContext): string | null => c.ils?.advice ?? null;

/** Compact step builder: guarantees the structured fields and hold mirror. */
interface StepSpec extends Omit<TutorialStep, 'hold' | 'hint' | 'objective' | 'why' | 'procedure' | 'success' | 'mistakes' | 'highlightControl' | 'holdSeconds' | 'test'> {
  objective: string;
  why: string;
  procedure: readonly string[];
  success: string;
  mistakes: readonly string[];
  hint?: string;
  highlightControl?: CockpitControlId | null;
  holdSeconds: number;
  test?: (c: TutorialContext) => boolean;
}

function step(spec: StepSpec): TutorialStep {
  const kind = spec.kind ?? 'action';
  return {
    ...spec,
    kind,
    hint: spec.hint ?? spec.objective,
    body: spec.body ?? (kind === 'read' ? spec.procedure : undefined),
    highlightControl: spec.highlightControl ?? null,
    hold: spec.holdSeconds,
    test: spec.test ?? never,
  };
}

/** Shared "get airborne to a safe training altitude" gate for later lessons. */
const airborneGate = (id = 'airborne-gate'): TutorialStep => step({
  id,
  title: '檢查點：起飛到訓練高度',
  objective: '起飛並爬升到高度 1200 m 以上、速度 75 m/s（約 146 KT）以上，穩定維持 3 秒。',
  why: '每一課都從跑道開始；先建立安全高度與速度，後面的機動、感測器與進場練習才有改出空間。',
  procedure: [
    '確認 GEAR 放下、CANOPY 關閉、油門怠速、無紅色警告。',
    '推油門到 85% 以上沿跑道加速，約 110 KT 輕拉桿離地。',
    '保持爬升，離地後收 GEAR，爬到 1200 m 以上再改平加速。',
  ],
  success: '高度 ≥1200 m 且空速 ≥75 m/s，連續維持 3 秒（中斷會重置計時）。',
  mistakes: ['拉桿太早太猛：迎角警告、速度掉下來，先加速再拉。', '離地立刻大坡度轉彎：低速大坡度容易失速，先直線爬升。'],
  touchHint: '右側油門滑桿推到 85% 以上加速，約 110 KT 按住 ▼ 輕拉離地，爬到 1200 m 以上穩定 3 秒。',
  gamepadHint: '右搖桿上推加油門，約 110 KT 左搖桿後拉離地，爬到 1200 m 以上穩定 3 秒。',
  holdSeconds: 3,
  test: ({ s }) => s.altitude >= 1200 && s.airspeed >= 75 && !s.landed,
  correction: ({ s }) => (s.altitude < 1200
    ? `目前高度 ${Math.round(s.altitude)} m、速度 ${kt(s.airspeed)} KT：先爬升到 1200 m 以上`
    : `高度夠了，把速度加速到 146 KT 以上（目前 ${kt(s.airspeed)} KT）並保持穩定`),
});

// ---------------------------------------------------------------------------------------------
// Randomised flight-math quizzes: parameters vary with seed/attempt, the
// answer is always computed from the same formulas the game uses.
// ---------------------------------------------------------------------------------------------
function hashSeed(seed: number, attempt: number, topic: string): number {
  let h = (seed * 2654435761 + attempt * 40503) >>> 0;
  for (const ch of topic) h = ((h ^ ch.charCodeAt(0)) * 16777619) >>> 0;
  return h;
}

/** Deterministic pick that always moves when `attempt` changes. */
function pick<T>(values: readonly T[], seed: number, attempt: number, topic: string, salt: number): T {
  return values[(hashSeed(seed + salt * 97, attempt, topic) + attempt) % values.length];
}

const fmt = (n: number, digits = 0): string => n.toFixed(digits);

/**
 * Generate one numeric practice question. Same (topic, seed, attempt) always
 * gives the same question; changing seed or attempt changes the parameters.
 * `params` + `formula` + `workedExample` let the UI show the full working.
 */
export function generateTutorialQuiz(topic: TutorialQuizTopic, seed = 1, attempt = 0): TutorialQuiz {
  const p = <T,>(values: readonly T[], salt: number): T => pick(values, seed, attempt, topic, salt);
  switch (topic) {
    case 'units': {
      const speedKt = p([97, 126, 155, 175, 194, 233, 291, 349], 1);
      const answer = speedKt / 1.943844;
      return {
        topic, params: { speedKt }, unit: 'm/s', tolerance: 0.06, answer,
        question: `HUD 顯示 ${speedKt} KT，約等於多少 m/s？`,
        formula: 'm/s ＝ KT ÷ 1.944',
        workedExample: [`${speedKt} ÷ 1.944 ≈ ${fmt(answer, 1)} m/s`, `檢查：${fmt(answer, 1)} m/s × 1.944 ≈ ${speedKt} KT`],
        explain: `${speedKt}÷1.944≈${fmt(answer, 0)} m/s。接地速度上限 95 m/s≈185 KT。`,
      };
    }
    case 'closure': {
      const distanceKm = p([4, 6, 9, 12, 15, 18, 24], 1);
      const closureMps = p([120, 150, 180, 200, 240, 250, 300], 2);
      const answer = timeToCoverSec(distanceKm * 1000, closureMps);
      return {
        topic, params: { distanceKm, closureMps }, unit: '秒', tolerance: 0.08, answer,
        question: `目標距離 ${distanceKm} km、接近率 +${closureMps} m/s，約幾秒後交會？`,
        formula: '時間 ＝ 距離 ÷ 接近率',
        workedExample: [`距離先換公尺：${distanceKm} km ＝ ${distanceKm * 1000} m`, `${distanceKm * 1000} ÷ ${closureMps} ＝ ${fmt(answer, 1)} 秒`],
        explain: `${distanceKm * 1000}÷${closureMps}＝${fmt(answer, 0)} 秒。接近率為負代表正在遠離，不會交會。`,
      };
    }
    case 'fuel': {
      const fuelKg = p([1800, 2400, 3000, 3600, 4200, 5000], 1);
      const burnKgPerMin = p([40, 50, 60, 75, 90, 100], 2);
      const speedMps = p([200, 220, 250, 280], 3);
      const answer = fuelEnduranceMin(fuelKg, burnKgPerMin);
      const rangeKm = fuelRangeKm(fuelKg, burnKgPerMin, speedMps);
      return {
        topic, params: { fuelKg, burnKgPerMin, speedMps }, unit: '分鐘', tolerance: 0.06, answer,
        question: `燃油 ${fuelKg} kg、巡航油耗 ${burnKgPerMin} kg/min，可飛約幾分鐘？（若以 ${speedMps} m/s 巡航，航程另計）`,
        formula: '續航（分）＝ 燃油 ÷ 油耗；航程（km）＝ 續航×60×速度÷1000',
        workedExample: [
          `${fuelKg} ÷ ${burnKgPerMin} ＝ ${fmt(answer, 1)} 分鐘`,
          `航程 ≈ ${fmt(answer, 1)}×60×${speedMps}÷1000 ≈ ${fmt(rangeKm, 0)} km（未扣爬升與備油）`,
        ],
        explain: `${fuelKg}÷${burnKgPerMin}＝${fmt(answer, 0)} 分鐘；以 ${speedMps} m/s 約 ${fmt(rangeKm, 0)} km，實務要留返場油。`,
      };
    }
    case 'mtow': {
      const emptyKg = p([8200, 9000, 9800, 11000], 1);
      const fuelKg = p([3000, 4000, 4500, 5200], 2);
      const storesKg = p([1800, 2500, 3200, 4000], 3);
      const total = emptyKg + fuelKg + storesKg;
      const over = p([300, 500, 800, 1200], 4);
      const mtowKg = total - over;
      return {
        topic, params: { emptyKg, fuelKg, storesKg, mtowKg }, unit: 'kg', tolerance: 0.05, answer: over,
        question: `空重 ${emptyKg} kg＋燃油 ${fuelKg} kg＋掛載 ${storesKg} kg，MTOW ${mtowKg} kg，超重多少 kg？`,
        formula: '總重 ＝ 空重＋燃油＋掛載；超重 ＝ 總重 − MTOW',
        workedExample: [
          `總重 ＝ ${emptyKg}＋${fuelKg}＋${storesKg} ＝ ${total} kg`,
          `超重 ＝ ${total} − ${mtowKg} ＝ ${over} kg`,
        ],
        explain: `總重 ${total} kg，超重 ${over} kg 無法起飛：卸重彈、少帶燃油或換輕莢艙。超重也拉高失速與進場速度。`,
      };
    }
    case 'glide': {
      const distanceM = p([1900, 2850, 3800, 4750, 5700, 7600, 9500], 1);
      const answer = glideHeightM(distanceM);
      return {
        topic, params: { distanceM }, unit: 'm', tolerance: 0.1, answer,
        question: `距跑道頭 ${distanceM} m，在 3° 下滑道上高度約多少 m？`,
        formula: '高度 ≈ 距離 × tan3° ≈ 距離 ÷ 19',
        workedExample: [
          `tan3° ≈ 0.0524`,
          `${distanceM} × 0.0524 ≈ ${fmt(answer, 0)} m（心算 ${distanceM}÷19 ≈ ${fmt(distanceM / 19, 0)} m）`,
          `下降率 ≈ 速度×sin3°，進場 80 m/s 時約 ${fmt(glideSinkMps(80), 1)} m/s`,
        ],
        explain: `${distanceM}×tan3°≈${fmt(answer, 0)} m。比這高要下降、比這低要爬回下滑道。`,
      };
    }
    case 'approach': {
      const stallMps = p([52, 58, 64, 70, 76], 1);
      const approachMps = approachSpeedMps(stallMps);
      const answer = msToKt(approachMps);
      return {
        topic, params: { stallMps }, unit: 'KT', tolerance: 0.07, answer,
        question: `某機型當下失速速度 ${stallMps} m/s，盲降進場速度約多少 KT？`,
        formula: '進場速度 ＝ min(94, 失速×1.18) m/s，再 ×1.944 換 KT',
        workedExample: [
          `${stallMps} × 1.18 ＝ ${fmt(stallMps * 1.18, 1)} m/s（上限 94）`,
          `${fmt(approachMps, 1)} × 1.944 ≈ ${fmt(answer, 0)} KT`,
        ],
        explain: `${stallMps}×1.18＝${fmt(approachMps, 1)} m/s≈${fmt(answer, 0)} KT。失速 >80 m/s（太重）盲降會鎖定。`,
      };
    }
    case 'turn': {
      const bankDeg = p([30, 45, 60, 70, 75], 1);
      const answer = turnLoadFactor(bankDeg);
      return {
        topic, params: { bankDeg }, unit: 'G', tolerance: 0.08, answer,
        question: `水平轉彎坡度 ${bankDeg}°，過載約多少 G？`,
        formula: 'G ＝ 1 ÷ cos（坡度）',
        workedExample: [
          `cos${bankDeg}° ≈ ${fmt(Math.cos((bankDeg * Math.PI) / 180), 3)}`,
          `1 ÷ ${fmt(Math.cos((bankDeg * Math.PI) / 180), 3)} ≈ ${fmt(answer, 2)} G`,
          `此時失速速度約變成平飛的 √${fmt(answer, 2)} ≈ ${fmt(Math.sqrt(answer), 2)} 倍`,
        ],
        explain: `1/cos${bankDeg}°≈${fmt(answer, 2)} G；坡度越大，失速速度上升越明顯。`,
      };
    }
    case 'turn-radius': {
      const speedMps = p([150, 180, 200, 240, 280], 1);
      const bankDeg = p([30, 45, 60], 2);
      const answer = turnRadiusM(speedMps, bankDeg);
      return {
        topic, params: { speedMps, bankDeg }, unit: 'm', tolerance: 0.1, answer,
        question: `速度 ${speedMps} m/s、坡度 ${bankDeg}° 水平轉彎，轉彎半徑約多少 m？`,
        formula: 'r ＝ v² ÷ (g × tan 坡度)，g≈9.81',
        workedExample: [
          `v² ＝ ${speedMps}² ＝ ${speedMps * speedMps}`,
          `g×tan${bankDeg}° ≈ 9.81×${fmt(Math.tan((bankDeg * Math.PI) / 180), 2)} ≈ ${fmt(9.81 * Math.tan((bankDeg * Math.PI) / 180), 1)}`,
          `r ≈ ${speedMps * speedMps} ÷ ${fmt(9.81 * Math.tan((bankDeg * Math.PI) / 180), 1)} ≈ ${fmt(answer, 0)} m`,
        ],
        explain: `半徑約 ${fmt(answer, 0)} m。速度加倍半徑變 4 倍，高速再大坡度也轉不小。`,
      };
    }
    case 'missile-range': {
      const specKm = p([40, 55, 70, 90, 110, 130, 160, 200], 1);
      const answer = missileGameRangeM(specKm) / 1000;
      return {
        topic, params: { specKm }, unit: 'km', tolerance: 0.06, answer,
        question: `規格最大射程 ${specKm} km 的飛彈，遊戲內最大射程約多少 km？`,
        formula: '遊戲射程 ＝ 規格 km × 100 m（1 km＝100 m 縮放）',
        workedExample: [`${specKm} × 100 ＝ ${specKm * 100} m`, `${specKm * 100} m ＝ ${fmt(answer, 1)} km`],
        explain: `${specKm}×100 m＝${fmt(answer, 1)} km。最小射程同樣縮放，太近也會拒射。`,
      };
    }
    case 'missile-time': {
      const rangeKm = p([3, 5, 8, 10, 12, 16], 1);
      const avgSpeedMps = p([500, 650, 800, 950, 1100], 2);
      const answer = timeToCoverSec(rangeKm * 1000, avgSpeedMps);
      return {
        topic, params: { rangeKm, avgSpeedMps }, unit: '秒', tolerance: 0.08, answer,
        question: `飛彈要飛 ${rangeKm} km、平均速度 ${avgSpeedMps} m/s，飛行時間約幾秒？`,
        formula: '飛行時間 ＝ 距離 ÷ 平均速度',
        workedExample: [`${rangeKm} km ＝ ${rangeKm * 1000} m`, `${rangeKm * 1000} ÷ ${avgSpeedMps} ≈ ${fmt(answer, 1)} 秒`],
        explain: `約 ${fmt(answer, 1)} 秒——這段時間目標可以機動、施放反制，末端能量也會衰減。`,
      };
    }
    case 'radar-range': {
      const rangeKm = p([20, 30, 40, 60, 80], 1);
      const sensitivity = p([0.2, 0.4, 0.5, 0.7, 0.9, 1], 2);
      const factor = p([0.7, 0.85, 1, 1.15, 1.5], 3);
      const answer = rangeKm * (0.65 + sensitivity * 0.7) * factor;
      return {
        topic, params: { rangeKm, sensitivity, factor }, unit: 'km', tolerance: 0.08, answer,
        question: `雷達範圍設定 ${rangeKm} km、靈敏度 ${Math.round(sensitivity * 100)}%、機型／莢艙係數 ${factor}，有效雷達距離約多少 km？`,
        formula: '有效距離 ＝ 範圍 × (0.65＋靈敏度×0.7) × 係數',
        workedExample: [
          `0.65＋${sensitivity}×0.7 ＝ ${fmt(0.65 + sensitivity * 0.7, 3)}`,
          `${rangeKm} × ${fmt(0.65 + sensitivity * 0.7, 3)} × ${factor} ≈ ${fmt(answer, 1)} km`,
        ],
        explain: `有效距離約 ${fmt(answer, 1)} km。匿蹤／電戰目標的可鎖距離還會被壓縮。`,
      };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Lesson 1: cockpit familiarisation — every physical control, pressed for real
// ---------------------------------------------------------------------------------------------
const INTERACTION_BODY: readonly string[] = [
  '飛行中沒有懸浮面板：所有開關、旋鈕、MFD 都是座艙裡的實體控件，HUD 只顯示資訊。',
  '滑鼠鎖定（Pointer Lock）時：移動滑鼠環顧，中央準星對準實體按鈕後按 E 或點滑鼠左鍵操作；滾輪是光學縮放，C 或中鍵視角回正。',
  '未鎖定游標時：游標 hover 到實體按鈕上會高亮，直接點擊即可；點畫面空白處重新鎖定滑鼠環顧。',
  '觸控：點按（tap）實體按鈕操作；單指拖曳是環顧、雙指捏合是縮放——點按與拖曳環顧要分清楚，按住拖動不會觸發按鈕。左下四方向鈕與右側油門滑桿是觸控飛行軸。',
  '鍵盤快捷鍵與實體按鈕並列、效果相同：T 一鍵鎖定、Space 一鍵發射（自動選彈）、Q 切換彈種、` 機炮/飛彈模式、左 Shift 機炮、X 干擾絲、Z 熱焰彈、L 放大 MFD、? 按鍵說明、V 左 MFD 地圖頁、M 左 MFD 莢艙頁、B 右 MFD 雷達頁、1–7 切 MFD 頁（1 地圖 2 莢艙 3 雷達 4 飛行 5 武器 6 ILS 7 系統）、Esc/P 暫停、R 重新開始、N 略過教學步驟。舊鍵 F/Tab/G 仍可用。',
  '手把（標準映射）：左搖桿俯仰／滾轉、右搖桿方向舵與油門、A 發射、B 換彈、X 機炮、Y 鎖定、LB/RB 反制、L3 切目標、R3 自動駕駛、Back 視角回正、Start 暫停。',
  '音量在暫停選單的設定頁調整：主音量、引擎、音效、警告四個音量與靜音開關；飛行中不要為了調音量分心，先暫停。',
];

interface ControlLesson {
  id: CockpitControlId;
  name: string;
  objective: string;
  why: string;
  procedure: readonly string[];
  success: string;
  mistakes: readonly string[];
}

const CONTROL_LESSONS: readonly ControlLesson[] = [
  { id: 'MFD', name: 'MFD 多功能顯示器', objective: '點 MFD 螢幕切換一頁（左屏地圖／莢艙相機、右屏雷達／飛行資料）。', why: 'MFD 是飛行中查地圖、雷達、莢艙畫面與飛行資料的實體螢幕，取代舊式懸浮面板。', procedure: ['準星對準 MFD 螢幕或游標 hover 後點擊（觸控點按）。', '確認頁面切換；飛行中 1–7 也能切頁（1 地圖 2 莢艙 3 雷達 4 飛行 5 武器 6 ILS 7 系統），但本步要真的點 MFD。'], success: '真的按下 MFD 控件一次。', mistakes: ['拖曳環顧時滑過螢幕不會觸發，要點按。'] },
  { id: 'NAV', name: 'NAV 導航', objective: '按 NAV 切換導航／地圖顯示（左 MFD 切到地圖頁，讀座標、航向、航點距離）。', why: '導航資料讓你知道自己在哪、往哪飛、離航點多遠，是不迷路的基本功。', procedure: ['按下 NAV 實體按鈕（本步要真的按實體按鈕；飛行中鍵盤 V 也能把左 MFD 切到地圖頁）。', '讀一次座標、航向與航點距離。'], success: '真的按下 NAV 一次。', mistakes: ['按鍵盤 M 以為開地圖：M 是左 MFD 莢艙頁，地圖頁是 V 或 1。'] },
  { id: 'RADAR', name: 'RADAR 雷達開關', objective: '按 RADAR 開啟／關閉雷達顯示。', why: '雷達是發現接觸點、選目標與鎖定的入口；關閉時看不到威脅。', procedure: ['按下 RADAR 實體開關（本步要真的按實體開關；飛行中鍵盤 B 只切右 MFD 雷達頁、不開雷達電源）。', '確認右 MFD 出現雷達頁與距離圈。'], success: '真的按下 RADAR 一次。', mistakes: ['雷達沒開就找目標：先確認 RADAR 與 MFD 雷達頁。'] },
  { id: 'RNG', name: 'RNG 雷達範圍旋鈕', objective: '轉動 RNG 調整雷達範圍（2–80 km）一格。', why: '範圍決定雷達看多遠；太小看不到遠處威脅，太大近距離接觸點擠在一起。', procedure: ['準星對準 RNG 旋鈕按 E／點擊步進（觸控點按）。', '觀察雷達距離圈變化。'], success: '真的操作 RNG 一次。', mistakes: ['只調範圍不看靈敏度：有效距離兩者一起算（見計算課）。'] },
  { id: 'SENS', name: 'SENS 雷達靈敏度旋鈕', objective: '轉動 SENS 調整雷達靈敏度（10–100%）一格。', why: '靈敏度直接放大有效雷達距離，匿蹤／電戰目標更需要高靈敏度。', procedure: ['操作 SENS 旋鈕一格。', '記住公式：有效距離＝範圍×(0.65＋靈敏度×0.7)×係數。'], success: '真的操作 SENS 一次。', mistakes: ['靈敏度拉滿就以為鎖得到：還要目標在 70° 籃內。'] },
  { id: 'WPT', name: 'WPT 下一航點', objective: '按 WPT 切換到下一航點。', why: '航點是任務與返場的路標，虛線與距離都指向它。', procedure: ['按下 WPT 開關。', '在地圖／導航資料確認新航點位置。'], success: '真的按下 WPT 一次。', mistakes: ['按了 WPT 卻沒轉向：航點只給方向，飛機要自己轉過去。'] },
  { id: 'FIELD', name: 'FIELD 機場／航艦信標', objective: '按 FIELD 循環選取機場／航艦降落信標。', why: '選了信標才有進場導引與 ILS；返場第一步就是選對 FIELD。', procedure: ['按下 FIELD。', '確認信標名稱與距離，敵方信標有威脅標示不要選。'], success: '真的按下 FIELD 一次。', mistakes: ['選到敵方機場：看清信標歸屬再進場。'] },
  { id: 'APP', name: 'APP 降落引導', objective: '按 APP 開啟／關閉降落引導（進場線與 ILS）。', why: 'APP 啟用後 HUD 才出現 ILS 針盤，盲降也以此為前提。', procedure: ['按下 APP 開關。', '確認進場導引狀態變化。'], success: '真的按下 APP 一次。', mistakes: ['只按 APP 沒選 FIELD：沒有信標就沒有進場線。'] },
  { id: 'ILS', name: 'ILS 盲降指示', objective: '按 ILS 確認盲降針盤顯示（定位道 LOC／下滑道 G/S）。', why: '兩根針是雲霧中落地的全部語言：針偏哪邊，往哪邊飛去追針。', procedure: ['按下 ILS 控件。', '找到 HUD 針盤：垂直針左右偏、水平針高低偏，每格 1 dot。'], success: '真的按下 ILS 一次。', mistakes: ['把針當飛機位置：針是偏差，追針方向與偏差相反要想清楚。'] },
  { id: 'AUTO', name: 'AUTO 自動駕駛', objective: '扳 AUTO 開關一次，認識它的三種模式。', why: 'AUTO 無導引時保持高度航向、有降落導引時是盲降、有空中目標時是編隊跟隨；動桿暫時接管，5 秒無輸入恢復。', procedure: ['扳下 AUTO 實體開關（本步要真的扳實體開關；飛行中手把 R3 也能切換）。', '確認模式顯示；再扳一次可解除（本步按一次即可）。'], success: '真的按下 AUTO 一次。', mistakes: ['以為 AUTO 永遠是盲降：模式取決於當下導引與目標。'] },
  { id: 'AP-ALT', name: 'AP-ALT 自動駕駛高度旋鈕', objective: '轉 AP-ALT 步進調整自動駕駛目標高度（500 m 一格）。', why: '巡航高度由這個旋鈕決定，爬升／下降剖面先想好再轉。', procedure: ['操作 AP-ALT 一格。', '讀出新目標高度。'], success: '真的操作 AP-ALT 一次。', mistakes: ['轉完沒開 AUTO：旋鈕只設目標，AUTO 才執行。'] },
  { id: 'AP-HDG', name: 'AP-HDG 自動駕駛航向旋鈕', objective: '轉 AP-HDG 步進調整目標航向（30° 一格）。', why: '航向保持讓你專心看雷達與 MFD，不必一直扶桿。', procedure: ['操作 AP-HDG 一格。', '對照航向帶確認目標航向。'], success: '真的操作 AP-HDG 一次。', mistakes: ['把航向與航點方位搞混：一個是機頭方向，一個是目標方向。'] },
  { id: 'AP-THR', name: 'AP-THR 自動駕駛油門旋鈕', objective: '轉 AP-THR 調整自動駕駛巡航油門。', why: '巡航油門決定速度與油耗，太高浪費燃油、太低掉高度。', procedure: ['操作 AP-THR 一格。', '觀察油門目標變化。'], success: '真的操作 AP-THR 一次。', mistakes: ['巡航開後燃器：油耗數倍，航程縮到幾分之一。'] },
  { id: 'GEAR', name: 'GEAR 起落架', objective: '扳 GEAR 認識起落架收放（地面訓練請確認後再扳，必要時按 N 略過）。', why: '起飛後收起減阻、降落前務必放下；忘記放下是經典事故。', procedure: ['確認目前在地面訓練狀態。', '扳 GEAR 一次並看指示變化；盲降會自動放下。'], success: '真的按下 GEAR 一次（或按 N 略過本步）。', mistakes: ['進場才想起起落架：把 GEAR 放進進場檢查表。'] },
  { id: 'CANOPY', name: 'CANOPY 座艙罩', objective: '扳 CANOPY 認識座艙罩開關（空中開啟需長按確認、阻力大增）。', why: '座艙罩未關不能安全起飛；空中開啟會大幅增加阻力與噪音。', procedure: ['扳 CANOPY 一次並確認狀態。', '起飛前檢查表要包含 CANOPY 關閉。'], success: '真的按下 CANOPY 一次。', mistakes: ['起飛前沒確認座艙罩：列入檢查表逐項唸。'] },
  { id: 'WPN', name: 'WPN 武器切換', objective: '按 WPN 切換已掛載彈種。', why: '空對空與空對地彈種不能混用，發射前先確認目前彈種與存量。', procedure: ['按下 WPN 實體按鈕（本步要真的按實體按鈕；飛行中鍵盤 Q 也能切彈）。', '讀出目前彈種名稱與剩餘數量。'], success: '真的按下 WPN 一次。', mistakes: ['鎖了空中目標卻掛對地彈：先看類別再鎖定。'] },
  { id: 'TGT', name: 'TGT 目標切換', objective: '按 TGT 循環選取接觸點。', why: '選取是鎖定的前一步；藍＝空中、橘＝地面、綠＝友軍不可發射。', procedure: ['按下 TGT 實體按鈕（本步要真的按實體按鈕；飛行中鍵盤 Tab 也能循環選取）。', '確認被選取的接觸點顏色與距離。'], success: '真的按下 TGT 一次。', mistakes: ['選到友軍還想發射：綠色接觸點只能追蹤。'] },
  { id: 'LOCK', name: 'LOCK 鎖定', objective: '按 LOCK 開始建立鎖定（品質 0–100%，≥85% 為 LOCKED）。', why: '鎖定要時間與幾何：目標在雷達範圍內、離軸 70° 內品質才上升。', procedure: ['先選取目標，再按下 LOCK。', '聽鎖定嗶聲：建立中慢嗶、完成轉為穩定音。'], success: '真的按下 LOCK 一次。', mistakes: ['按了 LOCK 就轉頭離開：離軸過大品質衰減甚至遺失。'] },
  { id: 'FIRE', name: 'FIRE 發射', objective: '認識 FIRE 位置（地面訓練確認前方淨空後按實體 FIRE，或按 N 略過；飛行中鍵盤 Space／F 發射，但本步要真的按實體按鈕）。', why: '發射受鎖定、類別、射程包絡與逐彈種條件限制，被拒射會顯示原因。', procedure: ['確認前方淨空與目前彈種。', '按下 FIRE 一次；正式飛行先鎖定再發射。'], success: '真的按下 FIRE 一次（或按 N 略過本步）。', mistakes: ['沒鎖定就亂射：多數彈種需要先鎖定，LOAL/GPS 例外也要看條件。'] },
  { id: 'GUN', name: 'GUN 機炮', objective: '認識 GUN 位置（按住射擊；飛行中按住左 Shift／G，地面訓練確認淨空或按 N 略過，本步要真的按實體按鈕）。', why: '機炮型式／射速／彈藥依機型，砲彈受初速與重力，需要提前量。', procedure: ['確認前方淨空。', '短按 GUN 一次認識位置。'], success: '真的按下 GUN 一次（或按 N 略過本步）。', mistakes: ['瞄著目標本體打：移動目標要打提前量位置。'] },
  { id: 'CHAFF', name: 'CHAFF 干擾絲', objective: '按 CHAFF 施放干擾絲（反雷達／雙模導引）。', why: '來襲雷達彈靠干擾絲＋機動脫鎖；存量與冷卻要管理。', procedure: ['按下 CHAFF 實體按鈕一次（本步要真的按實體按鈕；飛行中鍵盤 X 也能施放）。', '確認存量減少與冷卻指示。'], success: '真的按下 CHAFF 一次。', mistakes: ['對紅外線彈放干擾絲：看來襲警告提示的種類。'] },
  { id: 'FLARE', name: 'FLARE 熱焰彈', objective: '按 FLARE 施放熱焰彈（反紅外線／雙模導引）。', why: '紅外線彈追熱源，熱焰彈＋收油門＋機動才能甩掉。', procedure: ['按下 FLARE 實體按鈕一次（本步要真的按實體按鈕；飛行中鍵盤 Z 也能施放）。', '確認存量與冷卻。'], success: '真的按下 FLARE 一次。', mistakes: ['開著後燃器放熱焰彈：自己的熱源比熱焰彈還亮。'] },
  { id: 'GO-AROUND', name: 'GO-AROUND 重飛', objective: '認識 GO-AROUND 位置：決斷高度未穩定就按它重飛。', why: '重飛是標準處置不是失敗；硬落地才是事故。系統判定重飛時也會自動解除盲降。', procedure: ['找到 GO-AROUND 按鈕並按一次認識位置。', '記住口訣：加油門、拉起爬升、重新攔截。'], success: '真的按下 GO-AROUND 一次。', mistakes: ['決斷高度以下未穩定還硬降：立刻重飛。'] },
  { id: 'JAM', name: 'JAM 電戰干擾', objective: '按 JAM 循環電戰莢艙模式（待命→低功率→高功率）。', why: '主動干擾讓敵雷達更難鎖你、雷達彈更易脫鎖；代價是耗電、發熱，開太久過熱強制冷卻，而且輻射會引來反輻射彈。', procedure: ['確認裝備頁掛了電戰莢艙。', '按 JAM 實體按鈕一次切到低功率，看 MFD SYS 的莢艙熱量與電力（飛行中鍵盤 J 也能切換，但本步要真的按實體按鈕）。'], success: '真的按下 JAM 一次。', mistakes: ['沒掛電戰莢艙就按：按鈕會回報無此莢艙，先回裝備頁選配。', '高功率一直開：過熱冷卻期間完全沒干擾。'] },
  { id: 'SCAN', name: 'SCAN 偵照掃描', objective: '按 SCAN 切換偵照莢艙被動／主動掃描。', why: '主動掃描探測更遠、接觸分類更細，但自己也更顯眼、耗電更高。', procedure: ['確認掛了偵照莢艙。', '按 SCAN 實體按鈕切到主動，觀察雷達接觸標籤變細（飛行中鍵盤 U 也能切換，但本步要真的按實體按鈕）。'], success: '真的按下 SCAN 一次。', mistakes: ['匿蹤突防時開主動掃描：等於舉手說我在這裡。'] },
  { id: 'LINK', name: 'LINK 資料鏈', objective: '按 LINK 切換資料鏈莢艙待命／主動共享。', why: '資料鏈讓僚機共享鎖定、中段更新更準，天掠91號等遠程彈靠它無鎖發射。', procedure: ['確認掛了資料鏈莢艙。', '按 LINK 實體按鈕切到主動共享（飛行中鍵盤 I 也能切換，但本步要真的按實體按鈕）。'], success: '真的按下 LINK 一次。', mistakes: ['沒有僚機時開資料鏈：共享沒對象，只剩暴露風險。'] },
  { id: 'LASER', name: 'LASER 雷射照射', objective: '按 LASER 開關標定莢艙雷射照射。', why: '地獄火09號與飄翼40號末端靠照射打移動目標；照射中斷飛彈就失去引導。', procedure: ['先選地面目標並在 POD 頁確認鎖定。', '按 LASER 實體按鈕開啟照射，POD 頁出現紅框與照射狀態（飛行中鍵盤 K 也能開關，但本步要真的按實體按鈕）。'], success: '真的按下 LASER 一次。', mistakes: ['沒鎖定地面目標就開雷射：系統會擋下並說明原因。', '照射中大角度機動：萬向節超限會中斷。'] },
  { id: 'ZOOM', name: 'ZOOM 莢艙變焦', objective: '按 ZOOM 循環標定莢艙相機倍率 ×1/2/4/8/16。', why: '倍率越高看得越遠越細、鎖定距離越長，但視野越窄、越難找目標。', procedure: ['切到左 MFD POD 頁。', '按 ZOOM 一次，確認倍率與畫面變化。'], success: '真的按下 ZOOM 一次。', mistakes: ['最高倍率找目標：先低倍率找到再放大。'] },
  { id: 'JETTISON', name: 'JETT 拋棄副油箱', objective: '認識 JETT 位置：拋棄副油箱減重減阻（飛行中鍵盤 Y，地面訓練按 N 略過；本步要真的按實體按鈕）。', why: '格鬥前拋掉副油箱機動立刻變好；但燃油一起丟掉、不可回收，返場油量要先算。', procedure: ['確認副油箱剩餘燃油與返場需求。', '正式飛行按 JETT 一次拋棄；本步可按 N 略過。'], success: '真的按下 JETTISON 一次（或按 N 略過本步）。', mistakes: ['油還很多就拋：等副油箱先燒完再拋最划算。'] },
  { id: 'HMD', name: 'HMD 頭盔瞄準', objective: '按 HMD 開關頭盔自瞄機炮（支援機型才有）。', why: '支援機型轉頭看目標、機炮自動修正到視線前置點；超出離軸包線 HUD 變紅並退回機首方向。', procedure: ['確認本機型支援（圖鑑有「頭盔瞄準」標籤）。', '按 HMD 實體按鈕開啟，轉頭看 HUD 頭盔圓圈與離軸角讀數（飛行中鍵盤 H 也能開關，但本步要真的按實體按鈕）。'], success: '真的按下 HMD 一次。', mistakes: ['不支援機型轉頭開炮：砲彈仍往機首飛，先看 HUD 有無 NO HMD。'] },
];

const COCKPIT_TOUR: readonly TutorialStep[] = [
  step({
    id: 'overview', kind: 'read', title: '操作總覽：實體座艙與所有設備',
    objective: '先搞懂新互動模型：準星＋E／點擊、游標 hover 點擊、觸控點按、鍵盤與手把並列。',
    why: '飛行中沒有懸浮面板可點；不知道怎麼操作實體按鈕，後面每一課都會卡住。',
    procedure: INTERACTION_BODY,
    success: '讀完並按「下一頁」或 Enter。',
    mistakes: ['想去點舊式懸浮面板：改用實體按鈕、MFD 與暫停選單。', '觸控拖曳環顧時以為按了按鈕：點按才觸發。'],
    holdSeconds: 0,
  }),
  step({
    id: 'hud-read', kind: 'read', title: '讀懂 HUD 與警告音',
    objective: '認識 HUD 讀數位置與五種關鍵警告音：鎖定嗶聲、ILS、決斷高度、來襲、失速。',
    why: '眼睛看外面、耳朵聽警告；音量在暫停選單設定頁先調好（主／引擎／音效／警告／靜音）。',
    procedure: [
      '左尺空速 KT（下 M 馬赫）、右尺高度 FT（下 VS ft/min）、上方航向帶、中央俯仰梯與飛行路徑標記。',
      '左下 THR 油門、G 過載、AOA 迎角、FUEL 燃油；鎖定與 ILS 指示在中央上方，與 MFD 同步。',
      '鎖定音：建立中慢嗶、品質完成轉穩定長音；遺失時音調中斷——聽到就檢查幾何。',
      'ILS／決斷高度音：接近決斷高度（機場 60 m、航艦 45 m）有提示音，未穩定要重飛。',
      '來襲警告音急促並提示反制種類（X 干擾絲／Z 熱焰彈）；失速是連續音，立刻鬆桿低頭換速度；PULL UP 是快速音，立刻拉桿。',
      '警告音量太小先暫停（Esc/P）到設定頁調警告音量，不要在飛行中找設定。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['把警告音量靜音：失速與來襲就只剩眼睛，來不及。'],
    holdSeconds: 0,
  }),
  ...CONTROL_LESSONS.map((c) => step({
    id: `control-${c.id.toLowerCase()}`,
    title: `實體按鈕導覽：${c.name}`,
    objective: c.objective,
    why: c.why,
    procedure: c.procedure,
    success: c.success,
    mistakes: c.mistakes,
    hint: `${c.objective}（準星對準高亮的 ${c.id} 按 E／點擊；未鎖定游標 hover 點擊；觸控點按。按錯會提示。）`,
    touchHint: `${c.objective}（直接點按高亮的 ${c.id}；拖曳是環顧不會觸發。）`,
    highlightControl: c.id,
    holdSeconds: 0,
    test: ({ controls }) => controls.has(c.id),
    correction: ({ controls }) => (controls.size > 0 && !controls.has(c.id)
      ? `這一步要按 ${c.id}，準星對準高亮按鈕再按 E／點擊（觸控點按）`
      : null),
  })),
  step({
    id: 'look', title: '環顧與縮放',
    objective: '環顧四周並縮放一次，確認視角只轉頭不改變操控軸。',
    why: '看不到的威脅最危險；環顧是格鬥與進場的基本功。',
    procedure: ['點畫面鎖定滑鼠，移動環顧；滾輪縮放。', '觸控單指拖曳環顧、雙指捏合縮放。'],
    success: '完成一次環顧輸入。',
    mistakes: ['環顧時拉桿方向搞混：操控軸永遠以機首為準。'],
    touchHint: '單指拖曳畫面環顧，雙指捏合縮放；放開保持方向。',
    holdSeconds: 0,
    test: ({ seen }) => seen.has('look'),
  }),
  step({
    id: 'recenter', title: '視角回正',
    objective: '讓視線回到機首方向。',
    why: '環顧後回正才能正確判讀 HUD 與俯仰梯。',
    procedure: ['按 C 或滑鼠中鍵回正（觸控點 ⌖、手把 Back/Share）。'],
    success: '完成一次視角回正。',
    mistakes: ['偏著頭判讀坡度：先回正再看地平線。'],
    touchHint: '點右上角 ⌖ 讓視線回到機首方向。',
    gamepadHint: '按 Back/Share 視角回正。',
    holdSeconds: 0,
    test: ({ seen }) => seen.has('recenter'),
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 2: start-up checks, taxi and take-off
// ---------------------------------------------------------------------------------------------
const PREFLIGHT_TAKEOFF: readonly TutorialStep[] = [
  step({
    id: 'checklist-read', kind: 'read', title: '起飛前檢查表（唸出來）',
    objective: '逐項唸檢查表：座艙罩、起落架、燃油、警告、彈種、航點、信標、音量。',
    why: '檢查表把「忘記」變成不可能；多數起飛事故都是漏了一項。',
    procedure: [
      'CANOPY 關閉、GEAR 放下、油門怠速、無紅色警告。',
      'FUEL 足夠本趟＋返場備油；WPN 彈種與任務類別相符；CHAFF/FLARE 存量足夠。',
      'WPT 航點與 FIELD 信標選好；RADAR/RNG/SENS 設好；MFD 頁面正確。',
      '音量：暫停選單設定頁確認主／引擎／音效／警告音量與靜音狀態，警告音要聽得見。',
      '襟翼與煞車在本遊戲沒有獨立操控：接地後自動滑行減速，進場靠油門與俯仰控制速度。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['跳過檢查表直接推油門：漏項會在空中加倍奉還。'],
    holdSeconds: 0,
  }),
  step({
    id: 'check-gear-canopy', title: '檢查點：起落架放下',
    objective: '確認 GEAR 處於放下狀態，穩定維持 2 秒。',
    why: '地面收起落架或帶著收起狀態起飛都會出事。',
    procedure: ['看 GEAR 指示為放下。', '若被上一課扳動，扳回放下。'],
    success: 'gearDown 狀態成立連續 2 秒。',
    mistakes: ['只看按鈕位置不看指示：以指示為準。'],
    highlightControl: 'GEAR', holdSeconds: 2,
    test: ({ flags }) => flags.has('gearDown'),
    correction: () => '起落架未放下：扳 GEAR 到放下並確認指示',
  }),
  step({
    id: 'check-idle', title: '檢查點：油門怠速',
    objective: '把油門收到 15% 以下，穩定維持 2 秒。',
    why: '滑行前先確認油門在怠速，避免飛機自己往前衝。',
    procedure: ['按住 S 收油門（觸控滑桿拉到底、座艙油門桿可拖曳）。', '看 THR 指示 ≤15%。'],
    success: '油門 ≤15% 連續 2 秒。',
    mistakes: ['油門沒收乾淨就鬆煞車概念：本遊戲接地自動減速，但滑行靠油門控制。'],
    touchHint: '把右側滑桿拉到 15% 以下，穩定 2 秒。',
    holdSeconds: 2,
    test: ({ s }) => s.throttle <= 0.15,
    correction: ({ s }) => `目前油門 ${Math.round(s.throttle * 100)}%，收到 15% 以下`,
  }),
  step({
    id: 'check-warnings-fuel', title: '檢查點：無警告且燃油足夠',
    objective: '確認無警告（warnMask=0）且燃油 >500 kg，穩定維持 3 秒。',
    why: '帶著警告起飛等於把問題帶上天；燃油不足連返場都做不到。',
    procedure: ['掃視 HUD 警告區與 FUEL 讀數。', '有警告先處理，不要推油門。'],
    success: '無警告且燃油 >500 kg 連續 3 秒。',
    mistakes: ['忽略黃色警告：黃色是「儘早處理」，不是「可以不管」。'],
    holdSeconds: 3,
    test: ({ s }) => s.warnMask === 0 && s.fuel > 500,
    correction: ({ s }) => (s.fuel <= 500 ? `燃油只剩 ${Math.round(s.fuel)} kg，回裝備頁補油` : '有警告未清除，先處理再起飛'),
  }),
  step({
    id: 'check-mfd', title: '檢查點：MFD 頁面確認',
    objective: '切一次 MFD 頁，確認地圖／雷達頁可用。',
    why: '起飛後沒空找頁面；先確認 MFD 操作順手。',
    procedure: ['點 MFD 或按 1/3 切頁。', '確認左屏地圖、右屏雷達。'],
    success: '收到 MFD 切頁事件。',
    mistakes: ['起飛後才發現 MFD 停在莢艙相機頁。'],
    highlightControl: 'MFD', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('mfd') || controls.has('MFD'),
  }),
  step({
    id: 'taxi', title: '滑行：低速移動',
    objective: '推一點油門滑行，速度保持 5–18 m/s（約 10–35 KT）穩定 3 秒。',
    why: '滑行速度太快轉彎會衝出跑道；先學會用油門控制地面速度。',
    procedure: ['油門推到約 30–40% 開始移動。', '速度接近 18 m/s 就收油門，方向舵 A/D 修方向。'],
    success: '空速介於 5–18 m/s 連續 3 秒。',
    mistakes: ['油門推太多：地面加速很快，提早收。', '用滾轉轉向：地面轉向靠方向舵。'],
    touchHint: '滑桿推到約 35% 滑行，速度保持 10–35 KT 穩定 3 秒。',
    holdSeconds: 3,
    test: ({ s }) => s.airspeed >= 5 && s.airspeed <= 18,
    correction: ({ s }) => (s.airspeed < 5 ? `速度 ${kt(s.airspeed)} KT 太慢，加一點油門` : `速度 ${kt(s.airspeed)} KT 太快，收油門`),
  }),
  step({
    id: 'line-up', title: '對正跑道',
    objective: '減速到 20 m/s 以下、機翼水平，穩定 2 秒，準備起飛滾行。',
    why: '對正中心線再加速，起飛滾行才不會偏出跑道。',
    procedure: ['收油門減速，方向舵對正跑道方向。', '最後掃一次檢查表：CANOPY、GEAR、警告、油量。'],
    success: '速度 ≤20 m/s 且 |坡度| <6° 連續 2 秒。',
    mistakes: ['還在轉彎就推滿油門：先對正再加速。'],
    holdSeconds: 2,
    test: ({ s }) => s.airspeed <= 20 && Math.abs(attitude(s).roll) < 6,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，先減速對正再起飛`,
  }),
  step({
    id: 'takeoff-roll', title: '起飛滾行',
    objective: '推油門到 85% 以上加速，速度超過 55 m/s（約 107 KT）維持 2 秒。',
    why: '達到抬輪速度才有足夠升力；太早拉桿只會拖著機尾跑。',
    procedure: ['油門推到 85% 以上（W 或拖座艙油門桿）。', '方向舵保持中心線，盯速度尺。'],
    success: '空速 ≥55 m/s 連續 2 秒。',
    mistakes: ['邊加速邊拉桿：迎角大、阻力大，反而加速慢。'],
    touchHint: '滑桿推到 85% 以上加速到約 110 KT，維持 2 秒。',
    gamepadHint: '右搖桿上推加油門加速到約 110 KT。',
    holdSeconds: 2,
    test: ({ s }) => s.airspeed >= 55 && s.throttle >= 0.8,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT、油門 ${Math.round(s.throttle * 100)}%：推到 85% 以上加速`,
  }),
  step({
    id: 'rotate', title: '抬輪離地',
    objective: '輕拉桿離地，爬升率 >1 m/s 且速度 >55 m/s，穩定 3 秒。',
    why: '抬輪要溫和：拉太猛迎角警告、速度掉、可能失速。',
    procedure: ['約 110 KT 按 ↓ 輕拉（觸控 ▼、手把左搖桿後拉）。', '保持爬升姿態，不要急著轉彎。'],
    success: '垂直速度 >1 m/s 且空速 >55 m/s 連續 3 秒。',
    mistakes: ['拉太猛：AOA 警告就鬆一點桿。', '離地立刻收油門：先爬到安全高度。'],
    touchHint: '按住 ▼ 輕拉離地，保持爬升 3 秒。',
    holdSeconds: 3,
    test: ({ s }) => s.airspeed > 55 && s.velocity[1] > 1,
    correction: ({ s }) => (s.airspeed <= 55 ? `速度 ${kt(s.airspeed)} KT 不夠，先加速` : '速度夠了，輕拉桿離地，不要拉太猛'),
  }),
  step({
    id: 'gear-up', title: '收起落架',
    objective: '離地後扳 GEAR 收起起落架。',
    why: '起落架阻力大，收起後加速與爬升都變好。',
    procedure: ['確認正爬升率。', '扳 GEAR 收起，看指示。'],
    success: '收到 GEAR 操作且起落架收起狀態成立。',
    mistakes: ['還沒離地就收架：先確認爬升。'],
    highlightControl: 'GEAR', holdSeconds: 0,
    test: ({ seen, flags }) => seen.has('gear') && !flags.has('gearDown'),
    correction: () => '正爬升後扳 GEAR 收起起落架',
  }),
  step({
    id: 'climb-out', title: '爬升到安全高度',
    objective: '爬升到 1000 m 以上並保持速度 >70 m/s，穩定 3 秒。',
    why: '安全高度給你處理任何狀況的空間，也避開地形警告。',
    procedure: ['保持爬升姿態與油門。', '到 1000 m 後準備改平加速。'],
    success: '高度 ≥1000 m 且空速 ≥70 m/s 連續 3 秒。',
    mistakes: ['低空急轉彎：先爬高再機動。'],
    holdSeconds: 3,
    test: ({ s }) => s.altitude >= 1000 && s.airspeed >= 70,
    correction: ({ s }) => `目前高度 ${Math.round(s.altitude)} m、${kt(s.airspeed)} KT：繼續爬升加速`,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 3: climb and cruise
// ---------------------------------------------------------------------------------------------
const CLIMB_CRUISE: readonly TutorialStep[] = [
  airborneGate(),
  step({
    id: 'pitch-climb', title: '俯仰：建立爬升姿態',
    objective: '拉桿讓機頭抬高到地平線上方 8–15°，穩定維持 3 秒。',
    why: '姿態決定爬升率與速度交換；盯俯仰梯不要盯感覺。',
    procedure: ['按 ↓ 拉桿到俯仰梯 10 附近。', '油門配合，速度不要掉到失速附近。'],
    success: '俯仰介於 8–15° 連續 3 秒。',
    mistakes: ['拉過頭速度狂掉：姿態到了就鬆桿保持。'],
    touchHint: '按住 ▼ 拉機頭到俯仰梯 10 附近，穩定 3 秒。',
    gamepadHint: '左搖桿後拉到俯仰梯 10 附近，穩定 3 秒。',
    holdSeconds: 3,
    test: ({ s }) => { const p = attitude(s).pitch; return p >= 8 && p <= 15; },
    correction: ({ s }) => `目前俯仰 ${Math.round(attitude(s).pitch)}°，目標 8–15°`,
  }),
  step({
    id: 'level-off', title: '改平巡航',
    objective: '推桿改平：俯仰 ±4°、坡度 ±6°，穩定維持 4 秒。',
    why: '改平是所有機動的起點與終點；不穩定的巡航耗油又迷航。',
    procedure: ['按 ↑ 推回地平線附近。', '小修正保持機翼水平。'],
    success: '|俯仰|<4° 且 |坡度|<6° 連續 4 秒。',
    mistakes: ['修正過大來回擺盪：小量多次。'],
    touchHint: '按 ▲ 把機頭壓回地平線附近，穩定 4 秒。',
    holdSeconds: 4,
    test: ({ s }) => { const a = attitude(s); return Math.abs(a.pitch) < 4 && Math.abs(a.roll) < 6; },
    correction: ({ s }) => { const a = attitude(s); return `俯仰 ${Math.round(a.pitch)}°、坡度 ${Math.round(a.roll)}°，目標都接近 0°`; },
  }),
  step({
    id: 'cruise-throttle', title: '巡航油門',
    objective: '油門設在 50–75%，速度保持 120 m/s 以上，穩定 4 秒。',
    why: '中等油門最省油；巡航速度與油耗的取捨是航程關鍵。',
    procedure: ['W/S 微調油門到 50–75%。', '看 THR 與速度尺穩定。'],
    success: '油門 50–75% 且空速 ≥120 m/s 連續 4 秒。',
    mistakes: ['巡航開後燃器：航程縮到幾分之一。'],
    touchHint: '滑桿設在 50–75%，速度保持約 233 KT 以上穩定 4 秒。',
    holdSeconds: 4,
    test: ({ s }) => s.throttle >= 0.5 && s.throttle <= 0.75 && s.airspeed >= 120,
    correction: ({ s }) => `油門 ${Math.round(s.throttle * 100)}%、${kt(s.airspeed)} KT：油門設 50–75%`,
  }),
  step({
    id: 'afterburner', title: '後燃器',
    objective: '油門推到底點燃後燃器，維持 3 秒後注意油耗。',
    why: '後燃器推力大增但燃油消耗數倍，只用在攔截、脫離與緊急爬升。',
    procedure: ['按住 W 推到底（觸控滑桿頂端紅區）。', '確認 HUD 出現 AB，盯 FUEL 下降速度。'],
    success: '後燃器點燃連續 3 秒。',
    mistakes: ['開著 AB 巡航：幾分鐘就沒油。'],
    touchHint: '滑桿推到最頂端紅區點燃後燃器，維持 3 秒。',
    needsAfterburner: true, holdSeconds: 3,
    test: ({ s }) => s.afterburner,
    correction: () => '油門推到底（100%）才會點燃後燃器',
  }),
  step({
    id: 'throttle-idle-descent', title: '收油門減速',
    objective: '收油門到 40% 以下，感受減速與機頭下沉，維持 3 秒。',
    why: '進場與編隊都要精確減速；收油門機頭會下沉要補桿。',
    procedure: ['按住 S 收油門到 40% 以下。', '拉桿保持高度，觀察速度下降。'],
    success: '油門 ≤40% 連續 3 秒。',
    mistakes: ['收油門不補桿：高度跟著掉。'],
    touchHint: '滑桿拉到 40% 以下，維持 3 秒。',
    holdSeconds: 3,
    test: ({ s }) => s.throttle <= 0.4,
    correction: ({ s }) => `目前油門 ${Math.round(s.throttle * 100)}%，收到 40% 以下`,
  }),
  step({
    id: 'autopilot-on', title: '接上自動駕駛',
    objective: '扳 AUTO 接上自動駕駛保持高度航向，維持 3 秒。',
    why: '巡航段交給 AUTO，你專心看雷達、MFD 與導航。',
    procedure: ['確認無降落導引（否則 AUTO 是盲降模式）。', '扳 AUTO，看模式顯示。'],
    success: '自動駕駛開啟連續 3 秒。',
    mistakes: ['有 APP 導引時扳 AUTO 以為是巡航：那是盲降。'],
    highlightControl: 'AUTO', holdSeconds: 3,
    test: ({ flags }) => flags.has('autopilot'),
    correction: () => '扳座艙 AUTO 開關（手把 R3）接上自動駕駛',
  }),
  step({
    id: 'ap-knobs', title: '調整 AP 旋鈕',
    objective: '依序操作 AP-ALT、AP-HDG、AP-THR 各一格（本步按任一旋鈕通過，建議三顆都轉）。',
    why: '目標高度／航向／油門都由實體旋鈕設定，沒有懸浮設定面板。',
    procedure: ['準星對準旋鈕按 E／點擊步進。', '讀出新目標值。'],
    success: '收到任一 AP 旋鈕操作。',
    mistakes: ['轉完沒確認 AUTO 模式：目標設了也要執行。'],
    highlightControl: 'AP-ALT', holdSeconds: 0,
    test: ({ controls }) => controls.has('AP-ALT') || controls.has('AP-HDG') || controls.has('AP-THR'),
  }),
  step({
    id: 'autopilot-off', title: '手動接管',
    objective: '解除自動駕駛回到手動，維持 2 秒。',
    why: '機動與進場最終都要手動；知道怎麼乾淨接管很重要。',
    procedure: ['再扳一次 AUTO 解除。', '或動桿暫時接管（5 秒無輸入自動恢復，所以正式解除要扳 AUTO）。'],
    success: '自動駕駛關閉連續 2 秒。',
    mistakes: ['動桿以為解除了：5 秒後 AUTO 會自己回來。'],
    highlightControl: 'AUTO', holdSeconds: 2,
    test: ({ flags }) => !flags.has('autopilot'),
    correction: () => '再扳一次 AUTO 完全解除',
  }),
  step({
    id: 'cruise-quiz', kind: 'quiz', title: '判讀：巡航取捨',
    objective: '判斷後燃器巡航的代價。',
    why: '油量管理決定你能不能打完還回得來。',
    procedure: ['想想後燃器油耗倍率與航程關係。'],
    success: '答對選擇題。',
    mistakes: ['只看速度不看油量。'],
    quiz: {
      question: '巡航全程開後燃器，最直接的後果是？',
      choices: ['航程大幅縮短，可能沒油返場', '雷達距離變遠', '失速速度下降', '鎖定品質上升'],
      answer: 0,
      explain: '後燃器油耗是巡航數倍，航程縮到幾分之一；只用在攔截與脫離。',
    },
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 4: basic manoeuvres
// ---------------------------------------------------------------------------------------------
const BASIC_MANEUVERS: readonly TutorialStep[] = [
  airborneGate(),
  step({
    id: 'roll-right', title: '右滾轉建立坡度',
    objective: '向右滾轉到坡度 30–60°，穩定維持 3 秒。',
    why: '轉彎靠坡度：坡度越大轉得越快、G 越高、失速速度也上升。',
    procedure: ['按 → 滾轉到約 45°。', '拉桿保持高度，不要讓機頭掉下去。'],
    success: '|坡度| 介於 30–60° 連續 3 秒。',
    mistakes: ['只滾不拉：機頭下沉變俯衝。'],
    touchHint: '按住 ▶ 滾轉到約 45°，配合 ▼ 拉桿，穩定 3 秒。',
    gamepadHint: '左搖桿右推滾轉到約 45°，穩定 3 秒。',
    holdSeconds: 3,
    test: ({ s }) => { const r = Math.abs(attitude(s).roll); return r >= 30 && r <= 60; },
    correction: ({ s }) => `目前坡度 ${Math.round(attitude(s).roll)}°，目標 30–60°`,
  }),
  step({
    id: 'coordinated-turn', title: '協調轉彎',
    objective: '保持坡度 25–50° 且過載 >1.1 G，穩定轉彎 4 秒。',
    why: '滾轉＋拉桿才是轉彎；G 讀數證明升力在轉向。',
    procedure: ['建立約 45° 坡度。', '拉桿讓 G 到約 1.4，保持高度。'],
    success: '坡度 25–50° 且 G>1.1 連續 4 秒。',
    mistakes: ['用方向舵硬轉：只會側滑不轉彎。'],
    holdSeconds: 4,
    test: ({ s }) => { const r = Math.abs(attitude(s).roll); return r >= 25 && r <= 50 && s.loadFactor > 1.1; },
    correction: ({ s }) => `坡度 ${Math.round(attitude(s).roll)}°、${s.loadFactor.toFixed(1)} G：滾轉後拉桿`,
  }),
  step({
    id: 'roll-left', title: '左滾轉換向',
    objective: '改到左坡度 30–60°，穩定維持 3 秒。',
    why: '左右換向是閃避與進場修正的基本動作。',
    procedure: ['按 ← 穿過水平到左坡度約 45°。', '拉桿保持高度。'],
    success: '|坡度| 介於 30–60° 連續 3 秒。',
    mistakes: ['換向時油門不變速度掉：適時補油門。'],
    touchHint: '按住 ◀ 滾轉到左坡度約 45°，穩定 3 秒。',
    holdSeconds: 3,
    test: ({ s }) => { const r = Math.abs(attitude(s).roll); return r >= 30 && r <= 60; },
    correction: ({ s }) => `目前坡度 ${Math.round(attitude(s).roll)}°，目標左坡度 30–60°`,
  }),
  step({
    id: 'unroll', title: '改正傾斜改平',
    objective: '把機翼改回水平（坡度 <6°、俯仰 ±5°），穩定 4 秒。',
    why: '每個機動都要能乾淨收尾回到平飛。',
    procedure: ['反向滾轉回水平。', '俯仰回到地平線附近。'],
    success: '|坡度|<6° 且 |俯仰|<5° 連續 4 秒。',
    mistakes: ['改過頭變反坡度：接近水平就鬆桿。'],
    touchHint: '用 ◀▶ 把機翼改回水平，穩定 4 秒。',
    holdSeconds: 4,
    test: ({ s }) => { const a = attitude(s); return Math.abs(a.roll) < 6 && Math.abs(a.pitch) < 5; },
    correction: ({ s }) => { const a = attitude(s); return `坡度 ${Math.round(a.roll)}°、俯仰 ${Math.round(a.pitch)}°，都修回接近 0°`; },
  }),
  step({
    id: 'climb-maneuver', title: '爬升機動',
    objective: '建立爬升率 >5 m/s，穩定維持 3 秒且速度 >80 m/s。',
    why: '高度是能量；爬升換高度、俯衝換速度。',
    procedure: ['拉桿抬頭並補油門。', '盯 VS 與速度，不要爬到失速。'],
    success: '垂直速度 >5 m/s 且空速 >80 m/s 連續 3 秒。',
    mistakes: ['只拉桿不加油門：速度掉光。'],
    holdSeconds: 3,
    test: ({ s }) => s.velocity[1] > 5 && s.airspeed > 80,
    correction: ({ s }) => `爬升率 ${s.velocity[1].toFixed(1)} m/s、${kt(s.airspeed)} KT：拉桿＋補油門`,
  }),
  step({
    id: 'descend-maneuver', title: '下降機動',
    objective: '建立下降率 <−5 m/s，穩定維持 3 秒且速度 <260 m/s。',
    why: '下降要控制速度，俯衝太快會超速與拉不起來。',
    procedure: ['推桿低頭並收一點油門。', '盯速度與高度，預留改出高度。'],
    success: '垂直速度 <−5 m/s 且空速 <260 m/s 連續 3 秒。',
    mistakes: ['俯衝不收油門：超速警告。'],
    holdSeconds: 3,
    test: ({ s }) => s.velocity[1] < -5 && s.airspeed < 260,
    correction: ({ s }) => `下降率 ${s.velocity[1].toFixed(1)} m/s：推桿低頭並收油門`,
  }),
  step({
    id: 'speed-slow', title: '速度控制：減速',
    objective: '減速到 90–120 m/s（約 175–233 KT），穩定維持 4 秒。',
    why: '進場與編隊都要精確速度；太快太慢都危險。',
    procedure: ['收油門並拉桿保持高度。', '速度進區間後微調油門穩定。'],
    success: '空速介於 90–120 m/s 連續 4 秒。',
    mistakes: ['收油門又低頭：速度降不下來。'],
    holdSeconds: 4,
    test: ({ s }) => s.airspeed >= 90 && s.airspeed <= 120,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，目標 175–233 KT`,
  }),
  step({
    id: 'speed-fast', title: '速度控制：加速',
    objective: '加速到 220 m/s（約 428 KT）以上，穩定維持 3 秒。',
    why: '攔截與脫離需要速度；加速時注意高度交換。',
    procedure: ['推油門，必要時後燃器。', '保持平飛不要爬升吃速度。'],
    success: '空速 ≥220 m/s 連續 3 秒。',
    mistakes: ['邊爬邊加速：兩頭落空。'],
    holdSeconds: 3,
    test: ({ s }) => s.airspeed >= 220,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，推油門加速到 428 KT 以上`,
  }),
  step({
    id: 'rudder', title: '方向舵修正側滑',
    objective: '按住 A 或 D 讓機頭左右擺動（偏航），維持 2 秒。',
    why: '方向舵修正側滑與地面轉向；空中轉彎主要靠滾轉＋拉桿。',
    procedure: ['按住 A 或 D。', '觀察機頭擺動與 beta 變化後放開。'],
    success: '側滑或偏航角速度達標連續 2 秒。',
    mistakes: ['用方向舵轉彎：只會側滑。觸控沒有方向舵，靠滾轉＋拉桿協調。'],
    gamepadHint: '右搖桿左右推方向舵，維持 2 秒。',
    keyboardOnly: true, holdSeconds: 2,
    test: ({ s }) => Math.abs(s.beta) > 0.02 || Math.abs(s.angularVelocity[1]) > 0.04,
    correction: () => '按住 A 或 D 讓機頭擺動',
  }),
  step({
    id: 'g-read', kind: 'read', title: '過載 G 與極限',
    objective: '認識 G 上限、LIM 飛控限制與速度交換。',
    why: '每架飛機 G 極限不同；拉越用力速度掉越快。',
    procedure: [
      'G 接近上限 HUD 轉黃紅；LIM 表示飛控正在限制拉桿。',
      '水平轉彎 G＝1/cos（坡度）：45° 約 1.41 G、60° 為 2 G。',
      '失速速度隨 √G 上升：2 G 時約 ×1.41，低速大坡度容易失速。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['低速大坡度硬拉：先加速或減坡度。'],
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 5: stall and recovery, warning drills
// ---------------------------------------------------------------------------------------------
const STALL_RECOVERY: readonly TutorialStep[] = [
  step({
    id: 'stall-read', kind: 'read', title: '速度、迎角與失速原理',
    objective: '搞懂 AOA、失速與改出順序：鬆桿、低頭換速度、加油門、再拉起。',
    why: '失速不是引擎停，是機翼失去升力；順序錯了會二次失速。',
    procedure: [
      'AOA 迎角越大升力越大，超過失速角就失速（STALL 連續警告音）；飛控在失速角前擋住拉桿並顯示黃色 AOA。',
      '失速速度∝√總重，也隨 √G 上升；掛滿彈藥或大坡度轉彎時失速來得更早。',
      '改出：鬆桿、低頭換速度、加油門，速度回來再溫和拉起。進場速度用失速×1.18 就是留裕度。',
      '超速 OVERSPEED 有實質懲罰：抖振、操縱變鈍、可用 G 下降、引擎喘振推力打折；HUD 顯示超限倍率與結構應力 STRESS，應力超過 55% 或大幅超限會累積不可逆結構損傷、吃掉機身完整度。回到限內應力緩慢恢復，損傷不會。立刻收油門、溫和拉起減速。',
      '機體受損分級（HUD HULL／MFD SYS）：輕損感測器變鈍，中損推力/操縱/雷達下降並開始漏油，重損武器故障率上升，危急時起落架與自動駕駛可能失效。AI 受損同樣變弱。評估返場，不要硬撐。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['失速還繼續拉桿：迎角更大、掉更快。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'slow-down', title: '減速接近失速區',
    objective: '在 1500 m 以上減速到 95 m/s 以下，穩定維持 3 秒。',
    why: '先有高度再練失速，改出才有空間。',
    procedure: ['爬到 1500 m 以上。', '收油門、拉桿保持高度讓速度掉下來。'],
    success: '高度 ≥1500 m 且空速 ≤95 m/s 連續 3 秒。',
    mistakes: ['低空練失速：改出高度不夠。'],
    holdSeconds: 3,
    test: ({ s }) => s.altitude >= 1500 && s.airspeed <= 95,
    correction: ({ s }) => `高度 ${Math.round(s.altitude)} m、${kt(s.airspeed)} KT：先爬高再減速到 185 KT 以下`,
  }),
  step({
    id: 'aoa', title: '實作：迎角警告',
    objective: '持續拉桿直到黃色 AOA 警告出現，維持 2 秒。',
    why: 'AOA 警告是失速前最後提醒，聽到慢速警告音就要鬆桿。',
    procedure: ['高度 >1000 m 時持續拉桿。', '看到黃色 AOA 後保持，不要再拉更猛。'],
    success: 'AOA 警告成立連續 2 秒。',
    mistakes: ['警告出現還猛拉：飛控擋住但速度繼續掉。'],
    touchHint: '高度 >1000 m 時按住 ▼，直到黃色 AOA 警告，維持 2 秒。',
    holdSeconds: 2,
    test: ({ s }) => s.altitude > 1000 && (s.warnMask & (1 << WARN_AOA_BIT)) !== 0,
    correction: ({ s }) => (s.altitude <= 1000 ? '先爬到 1000 m 以上再拉桿' : '繼續溫和拉桿並收油門，讓迎角上升'),
  }),
  step({
    id: 'stall-warning', title: '實作：失速警告',
    objective: '讓失速警告（STALL 連續音）出現，維持 2 秒後準備改出。',
    why: '親身聽過失速音，實戰才反應得快。',
    procedure: ['保持拉桿與低油門直到 STALL。', '記住聲音與抖振感覺。'],
    success: '失速警告成立連續 2 秒。',
    mistakes: ['一聽到警告就猛拉改出：先鬆桿。'],
    holdSeconds: 2,
    test: ({ s }) => s.stallWarning || (s.warnMask & (1 << WARN_STALL_BIT)) !== 0,
    correction: () => '保持迎角並收油門，速度再低一點就會失速警告',
  }),
  step({
    id: 'stall-recover', title: '實作：失速改出',
    objective: '鬆桿低頭換速度、加油門，回到速度 >110 m/s 且無失速警告，穩定 3 秒。',
    why: '改出順序是肌肉記憶：鬆桿→低頭→加油門→溫和拉起。',
    procedure: ['鬆桿推頭讓機頭下沉。', '推油門加速，速度回來再拉平。'],
    success: '空速 >110 m/s 且無失速警告連續 3 秒。',
    mistakes: ['速度沒回來就拉起：二次失速。'],
    holdSeconds: 3,
    test: ({ s }) => s.airspeed > 110 && !s.stallWarning && (s.warnMask & (1 << WARN_STALL_BIT)) === 0,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT：鬆桿低頭、加油門到 214 KT 以上`,
  }),
  step({
    id: 'terrain', title: '實作：地形警告 PULL UP',
    objective: '俯衝直到紅色 PULL UP（快速警告音），維持 2 秒。',
    why: 'PULL UP 代表照目前路徑連最大過載都快拉不起來，必須立刻反應。',
    procedure: ['保持俯衝（↑）朝地面。', '聽到快速音、看到 PULL UP 後準備拉桿。'],
    success: 'PULL UP 警告成立連續 2 秒。',
    mistakes: ['把 PULL UP 當一般警告拖延：它是最優先級。'],
    touchHint: '按住 ▲ 俯衝，直到紅色 PULL UP，維持 2 秒。',
    holdSeconds: 2,
    test: ({ s }) => (s.warnMask & (1 << WARN_PULL_UP_BIT)) !== 0,
    correction: () => '繼續俯衝接近地面，直到 PULL UP 出現（注意預留改出高度）',
  }),
  step({
    id: 'recover', title: '實作：警告改出',
    objective: '拉起讓所有警告消失並回到 1000 m 以上，穩定 3 秒。',
    why: '警告消失才是改出完成，不是拉桿那一瞬間。',
    procedure: ['拉桿爬升（↓），補油門。', '回到 1000 m 以上改平。'],
    success: '高度 >1000 m 且 warnMask=0 連續 3 秒。',
    mistakes: ['拉起後又俯衝：改平穩定再繼續。'],
    holdSeconds: 3,
    test: ({ s }) => s.altitude > 1000 && s.warnMask === 0,
    correction: ({ s }) => `高度 ${Math.round(s.altitude)} m：拉起爬升並清除警告`,
  }),
  step({
    id: 'warnings-read', kind: 'read', title: '警告系統總整理',
    objective: '分清紅／黃／綠警告與對應聲音。',
    why: '警告同時有聲音；顏色決定處理優先級。',
    procedure: [
      '紅色立刻處理：PULL UP、STALL、OVERSPEED、ENGINE FLAMEOUT、OVER G。',
      '黃色儘早處理：TERRAIN、SINK RATE、AOA、SPEED、BANK ANGLE、FUEL LOW。',
      '來襲導彈警告提示方向/距離/TTI/反制與時機窗；HULL 完整度與 STRESS 結構應力在 HUD 左下，子系統細節看 MFD SYS 頁。決斷高度提示音提醒重飛判斷。',
      '警告音量在暫停選單設定頁調整，不要靜音警告。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['只看顏色不聽聲音：眼睛忙時耳朵先報警。'],
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 6: navigation and waypoints
// ---------------------------------------------------------------------------------------------
const NAVIGATION: readonly TutorialStep[] = [
  step({
    id: 'nav-read', kind: 'read', title: '地圖、導航與空域',
    objective: '認識 MFD 地圖頁、NAV 資料、航點虛線與地形判讀。',
    why: '世界無邊際；不會導航就回不了家。',
    procedure: [
      '左 MFD 地圖頁（鍵盤 V 或 1，或 NAV 實體按鈕）：北上顯示海洋、河流、森林、山地、機場／航艦與航點虛線，▲ 是你；頁面下方有座標、航向與航點距離。注意 M 是左 MFD 莢艙頁、不是地圖。',
      'WPT 切下一航點、FIELD 循環機場／航艦信標；右 MFD 飛行頁（鍵盤 4）看高度、速度、燃油。',
      '地貌：海洋深藍、河流藍帶、岸邊沙灘、森林沙漠山地、高處覆雪；方塊建築實心，碰到墜毀。地面起伏只影響顏色，高度以 y=0 為準。',
      '用地圖色塊判地形，用航點與信標規劃路線；敵方機場／航艦有威脅標示。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['只看機頭方向不看地圖：航向≠航點方位。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'map-on', title: '開啟地圖頁',
    objective: '開啟地圖（按 NAV 實體按鈕，或鍵盤 V 把左 MFD 切到地圖頁），維持 2 秒。',
    why: '先確認自己與航點的相對位置。',
    procedure: ['按 NAV 實體按鈕或鍵盤 V（M 是莢艙頁、不是地圖）。', '找到 ▲ 與航點虛線。'],
    success: '地圖開啟連續 2 秒。',
    mistakes: ['地圖北上、機頭不一定朝北：先對照航向帶。', '按 M 以為開地圖：M 切的是左 MFD 莢艙頁。'],
    touchHint: '點按 NAV 實體按鈕開啟地圖，維持 2 秒（只點 MFD 玻璃切頁不會完成本步）。',
    highlightControl: 'NAV', holdSeconds: 2,
    test: ({ flags }) => flags.has('map') || flags.has('nav'),
    correction: () => '按 NAV 實體按鈕或鍵盤 V 開啟左 MFD 地圖頁（M 是莢艙頁）',
  }),
  step({
    id: 'nav-on', title: '開啟導航資料',
    objective: '按 NAV 開啟導航資料，維持 2 秒並讀出航點距離。',
    why: '距離與航向數字比感覺可靠。',
    procedure: ['維持 NAV／地圖頁開啟（上一步已開啟就不要再按，會關閉）。', '讀座標、航向、航點距離。'],
    success: '導航資料開啟連續 2 秒。',
    mistakes: ['只看距離不看方位：兩個都要。', '已開啟又按一次 NAV／V 把它關掉。'],
    highlightControl: 'NAV', holdSeconds: 2,
    test: ({ flags }) => flags.has('nav'),
    correction: () => '按 NAV 按鈕或鍵盤 V 開啟導航／地圖頁（已開啟就維持不要再按）',
  }),
  step({
    id: 'waypoint', title: '設定下一航點',
    objective: '按 WPT 切換到下一航點。',
    why: '航點是任務路線的骨架，逐點飛就不迷路。',
    procedure: ['按下 WPT 開關。', '確認地圖橘點與虛線更新。'],
    success: '收到航點切換事件。',
    mistakes: ['按了 WPT 沒確認新位置就轉向。'],
    highlightControl: 'WPT', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('waypoint') || controls.has('WPT'),
  }),
  step({
    id: 'steer', title: '飛向航點',
    objective: '轉向讓航向對準航點方位（誤差 15° 內），穩定維持 4 秒。',
    why: '對準方位才會縮短距離；偏航越久偏離越遠。',
    procedure: ['滾轉＋拉桿轉向，虛線在機頭正上方就是對準。', '改平保持航向，盯距離縮小。'],
    success: '航向誤差 <15° 連續 4 秒。',
    mistakes: ['轉過頭來回修正：接近方位就提早改平。'],
    holdSeconds: 4,
    test: ({ s, waypoint }) => {
      if (!waypoint) return false;
      const err = wrapPi(bearingTo({ x: s.position[0], z: s.position[2] }, waypoint) - attitude(s).heading);
      return Math.abs(err) < (15 * Math.PI) / 180;
    },
    correction: ({ s, waypoint }) => {
      if (!waypoint) return '先按 WPT 設定航點';
      const err = Math.round(radToDeg(wrapPi(bearingTo({ x: s.position[0], z: s.position[2] }, waypoint) - attitude(s).heading)));
      return `航點在${err > 0 ? '右' : '左'}方 ${Math.abs(err)}°，往${err > 0 ? '右' : '左'}轉對準`;
    },
  }),
  step({
    id: 'field-select', title: '選取機場／航艦信標',
    objective: '按 FIELD 循環選取一個友方機場或航艦信標。',
    why: '返場信標先選好，進場課才接得上。',
    procedure: ['按下 FIELD。', '確認信標歸屬與距離，不要選敵方。'],
    success: '收到信標選取或 FIELD 操作。',
    mistakes: ['選到敵方信標還飛過去。'],
    highlightControl: 'FIELD', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('landing-site') || controls.has('FIELD'),
  }),
  step({
    id: 'nav-quiz', kind: 'quiz', title: '練習：到航點時間',
    objective: '用距離÷速度估算到達時間。',
    why: '時間估算決定油量與任務節奏。',
    procedure: ['距離換公尺後除以地速。'],
    success: '答對隨機參數練習題（答錯會給完整算式並換一題）。',
    mistakes: ['公里直接除以 m/s 忘記換單位。'],
    quizTopic: 'closure', quiz: generateTutorialQuiz('closure'),
    holdSeconds: 0,
  }),
  step({
    id: 'panels-off', title: '收起不用頁面',
    objective: '關閉地圖與雷達指示回到乾淨視野，維持 2 秒。',
    why: '不用時收起指示，關鍵資訊都在 HUD 與 MFD。',
    procedure: ['地圖指示亮著才按 M 關閉、雷達指示亮著才按 B 關閉（已關閉的不要按，按了會重新開啟）。', '確認 HUD 仍可讀；MFD 頁面本身用 1–7 切換、不會「關閉」。'],
    success: '地圖與雷達指示皆關閉連續 2 秒。',
    mistakes: ['頁面擋住 ILS 針與警告。', '已關閉還按 M／B，反而重新開啟。'],
    holdSeconds: 2,
    test: ({ flags }) => !flags.has('map') && !flags.has('radar'),
    correction: ({ flags }) => {
      const lit = [flags.has('map') ? '地圖指示還亮著：按 M 關閉' : null,
        flags.has('radar') ? '雷達指示還亮著：按 B 關閉' : null].filter(Boolean);
      return lit.length > 0 ? lit.join('；') + '（已關閉的不要按）' : null;
    },
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 7: radar and lock
// ---------------------------------------------------------------------------------------------
const RADAR_LOCK: readonly TutorialStep[] = [
  step({
    id: 'radar-concepts', kind: 'read', title: '雷達鎖定原理',
    objective: '搞懂 SEARCH→SELECTED→ACQUIRING→LOCKED 狀態機與品質。',
    why: '鎖定不是按下去就完成；幾何不好品質衰減甚至遺失 LOST。',
    procedure: [
      '狀態：搜尋 SEARCH → 已選取 SELECTED → 鎖定中 ACQUIRING（品質 0–100%）→ 已鎖定 LOCKED（品質 ≥85%）。',
      '有效雷達距離＝RNG 範圍×(0.65＋SENS 靈敏度×0.7)×機型係數×偵照莢艙；匿蹤／電戰目標可鎖距離被壓縮，標定莢艙拉長對地鎖定。',
      'HUD 與 MFD 雷達頁同一份狀態：階段、品質條、距離 km、接近率 m/s（正＝接近）、交會時間。接近率太高很快飛過頭，提早轉向或減速。',
      '選取：TGT 或 Tab 循環（MFD 接觸點不能點選）；鎖定：T 一鍵鎖定、LOCK 按鈕或手把 Y。鎖定嗶聲建立中慢嗶、完成穩定音。友軍可追蹤不可發射。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['品質還沒到 85% 就發射：多數彈種會拒射。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'radar-on', title: '開啟雷達',
    objective: '按 RADAR 開啟雷達（右 MFD 雷達頁），維持 2 秒。',
    why: '先看見接觸點才能選目標。',
    procedure: ['按 RADAR 實體開關開啟雷達電源（鍵盤 B 只切右 MFD 雷達頁、不開電源）。', '確認距離圈與接觸點顏色。'],
    success: '雷達開啟連續 2 秒。',
    mistakes: ['雷達頁沒切過去以為沒目標。', '只按 B 切頁、RADAR 電源沒開，接觸點不會出現。'],
    touchHint: '點按 RADAR 實體開關開啟雷達，維持 2 秒（只點 MFD 玻璃切頁不會完成本步）。',
    highlightControl: 'RADAR', holdSeconds: 2,
    test: ({ flags }) => flags.has('radar'),
    correction: () => '按 RADAR 實體開關開啟雷達（B 只切雷達頁、不開電源）',
  }),
  step({
    id: 'radar-adjust', title: '調整 RNG／SENS',
    objective: '操作 RNG 或 SENS 旋鈕一格，確認有效距離變化。',
    why: '範圍與靈敏度一起決定看多遠，實戰要會調。',
    procedure: ['準星對準 RNG／SENS 按 E／點擊步進。', '觀察距離圈變化。'],
    success: '收到 RNG 或 SENS 操作。',
    mistakes: ['只調一個就以為夠遠：公式兩個都算。'],
    highlightControl: 'RNG', holdSeconds: 0,
    test: ({ controls }) => controls.has('RNG') || controls.has('SENS'),
  }),
  step({
    id: 'contact', title: '實作：選取目標',
    objective: '用 TGT 實體按鈕或鍵盤 Tab 循環選一個敵方目標。',
    why: '選取是鎖定前一步，選錯類別後面全錯。',
    procedure: ['按 TGT 循環（或鍵盤 Tab；MFD 玻璃上的接觸點不能點選）。', '確認藍＝空中、橘＝地面、綠＝友軍不選。'],
    success: '收到目標選取事件。',
    mistakes: ['選到友軍：綠色只能追蹤。'],
    touchHint: '點按 TGT 實體按鈕循環選取敵方目標（MFD 接觸點不能點選）。',
    gamepadHint: '按 L3 循環選取目標。',
    highlightControl: 'TGT', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('contact') || controls.has('TGT'),
    correction: lockCorrection,
  }),
  step({
    id: 'lock-acquiring', title: '實作：建立鎖定',
    objective: '按 LOCK 並保持目標在前方，讓品質開始上升，維持 2 秒。',
    why: '品質建立需要幾何：範圍內＋離軸 70° 內。',
    procedure: ['按下 LOCK。', '轉向目標，聽慢嗶聲看品質上升。'],
    success: '鎖定階段為 acquiring 或 locked 連續 2 秒。',
    mistakes: ['按了 LOCK 就大轉彎：離軸過大品質衰減。'],
    gamepadHint: '按 Y 鎖定，保持目標在前方 2 秒。',
    highlightControl: 'LOCK', holdSeconds: 2,
    test: ({ lock }) => lock?.phase === 'acquiring' || lock?.phase === 'locked',
    correction: lockCorrection,
  }),
  step({
    id: 'lock-established', title: '實作：鎖定完成',
    objective: '維持幾何直到品質 ≥85% 顯示 LOCKED，穩定 3 秒並讀出距離與接近率。',
    why: 'LOCKED 才是發射門票；距離與接近率決定發射時機。',
    procedure: ['保持目標在前方與範圍內。', '讀距離 km、接近率 m/s、交會時間。'],
    success: '鎖定階段 locked 連續 3 秒。',
    mistakes: ['接近率太高還直衝：會飛過頭遺失鎖定。'],
    highlightControl: 'LOCK', holdSeconds: 3,
    test: ({ lock }) => lock?.phase === 'locked' && lock.quality >= 0.85,
    correction: lockCorrection,
  }),
  step({
    id: 'lock-hold', title: '實作：保持鎖定機動',
    objective: '在保持 LOCKED 的同時小幅機動，穩定維持 4 秒。',
    why: '實戰目標會動；保持鎖定是持續修正不是定格。',
    procedure: ['小坡度修正航向跟住目標。', '品質掉下來就把機頭轉回目標。'],
    success: 'locked 且品質 ≥85% 連續 4 秒（中斷重置）。',
    mistakes: ['修正過大把目標甩出 70° 籃。'],
    holdSeconds: 4,
    test: ({ lock }) => lock?.phase === 'locked' && lock.quality >= 0.85,
    correction: lockCorrection,
  }),
  step({
    id: 'lock-readout-quiz', kind: 'quiz', title: '判讀鎖定資訊',
    objective: '用距離與接近率算交會時間。',
    why: '交會時間決定你還有幾秒做決定。',
    procedure: ['時間＝距離÷接近率。'],
    success: '答對隨機參數練習題。',
    mistakes: ['接近率為負還以為會交會。'],
    quizTopic: 'closure', quiz: generateTutorialQuiz('closure'),
    holdSeconds: 0,
  }),
  step({
    id: 'radar-range-quiz', kind: 'quiz', title: '練習：雷達有效距離',
    objective: '用 RNG／SENS 公式算有效雷達距離。',
    why: '知道自己看多遠，才知道何時該調旋鈕。',
    procedure: ['有效距離＝範圍×(0.65＋靈敏度×0.7)×係數。'],
    success: '答對隨機參數練習題。',
    mistakes: ['把設定範圍當有效距離。'],
    quizTopic: 'radar-range', quiz: generateTutorialQuiz('radar-range'),
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 8: weapons by missile type, scenario by scenario
// ---------------------------------------------------------------------------------------------
interface WeaponScenario { id: string; title: string; body: readonly string[] }
const WEAPON_SCENARIOS: readonly WeaponScenario[] = [
  { id: 'weapon-ir', title: '紅外線彈情境：Stellarine-17／Thornsting-5', body: [
    'Stellarine-17 影像紅外 LOAL：可先射後鎖、離軸 90°，適合近距離大角度格鬥；射前確認目標類別。',
    'Thornsting-5 雙色紅外 LOBL：必須先鎖定，受熱源距離限制；目標開後燃器時更遠可鎖，自己被追時先收油門再放 FLARE。',
    '情境判斷：目標在側方大角度→LOAL；目標正前方且熱源明顯→LOBL 先鎖再射。',
  ] },
  { id: 'weapon-bvr', title: '超視距情境：Bolide-88／Rimefang-12', body: [
    'Bolide-88 慣性＋數據鏈中段／主動雷達末端，射後不理；遠射程要預留接近率與高度優勢。',
    'Rimefang-12 第三方數據鏈：有僚機時可無自身鎖定發射；沒有僚機就老實自己鎖。',
    '情境判斷：距離遠、接近率高→提早發射並轉向保持數據鏈；接近率低→先加速接近再射。',
  ] },
  { id: 'weapon-sarh-laser', title: '持續照射情境：Emberwing-54／Emberfall-9', body: [
    'Emberwing-54 SARH 巡航需持續照射（保持鎖定）轉主動末端；中斷鎖定就浪費一枚彈。',
    'Emberfall-9 半主動雷射需持續照射，中斷就變彈道；發射後保持目標在前方直到命中。',
    '情境判斷：需要發射後立刻大機動脫離→不要選照射型；能穩定跟住目標→照射型精度好。',
  ] },
  { id: 'weapon-arm-sea', title: '反輻射／掠海情境：Stormlance-66／Maelstrom-33', body: [
    'Stormlance-66 反輻射：目標雷達須開機，關機後打記憶座標；對方關機就可能打空。',
    'Maelstrom-33 GPS 巡航＋掠海雙模：對艦／沿岸目標用掠海剖面，發射前確認目標類別。',
    '情境判斷：敵雷達站開機中→反輻射；艦船目標→掠海雙模並保持距離。',
  ] },
  { id: 'weapon-glide', title: '座標滑翔情境：Astraea-1／Anvilfall-20', body: [
    'Astraea-1 極音速滑翔座標＋末端尋標：遠距離打固定／半固定目標，飛行時間長。',
    'Anvilfall-20 純 GPS/INS 座標滑翔無尋標頭：目標移動就打空，只打固定站點。',
    '情境判斷：移動目標不要用純座標彈；固定站點先確認座標與最小射程。',
  ] },
  { id: 'weapon-helmet-bvr', title: '頭盔格鬥／遠程情境：Sableclaw-7 黑爪／Skyreaver-91 天掠', body: [
    'Sableclaw-7 黑爪07號大離軸格鬥紅外：頭盔提示 LOAL、離軸 110°、55G，轉頭看目標就能射；但射程短、抗熱焰弱，目標放 FLARE＋機動很容易甩掉。',
    'Skyreaver-91 天掠91號雙脈衝遠程：高拋滑翔＋第二脈衝，空空最遠、射後不理；最小射程大、尋標籃窄，需要自己鎖定或僚機／資料鏈莢艙共享。',
    '情境判斷：近距大角度→黑爪；遠距先手→天掠，但太近或無數據鏈就換別的彈。',
  ] },
  { id: 'weapon-precision-sea', title: '精確小彈／反艦情境：Glasswing-14 玻璃翼／Seawraith-28 海魅', body: [
    'Glasswing-14 玻璃翼14號 GPS＋紅外成像景觀匹配：發射前快照、射後不理，不必像地獄火持續照射；彈頭小、速度慢，打輕型固定／慢速目標。',
    'Seawraith-28 海魅28號次音速掠海反艦：3 m 掠海、末端躍升俯衝打甲板，射程長、抗干擾佳；但飛得慢，艦防反應時間長，要用齊射或電戰掩護。',
    '情境判斷：地面輕目標想射後脫離→玻璃翼；艦船→海魅並預留飛行時間。',
  ] },
  { id: 'weapon-glide-training', title: '滑翔炸彈／訓練彈情境：Driftwing-40 飄翼／Skylark-00 雲雀', body: [
    'Driftwing-40 飄翼40號輕型滑翔炸彈：無動力、GPS 座標為主，標定莢艙雷射照射末端可追移動目標，失照退回座標不墜毀；輕到可進內彈艙。',
    'Skylark-00 雲雀00號訓練彈：無戰鬥部、命中零傷害、抗干擾刻意做弱，專門練鎖定、發射與反制時機。',
    '情境判斷：高空遠距打地面→飄翼（先算滑翔距離）；練習反制→雲雀當靶彈。',
  ] },
  { id: 'weapon-gun', title: '機炮情境', body: [
    '支援頭盔瞄準的機型（圖鑑有標籤）：轉頭看目標，HUD 頭盔圓圈變綠代表在離軸包線內，機炮自動修正到前置點；變紅超出包線就退回機首方向。',
    '機炮型式／射速／彈藥依機型；按住 GUN（鍵盤 G、手把 X）射擊。',
    '砲彈受初速與重力：打移動目標要提前量，打遠目標要抬高瞄準補下墜。',
    '情境判斷：飛彈打完或距離太近→機炮；短點射省彈藥，長按只會過熱浪費。',
  ] },
];

const WEAPONS: readonly TutorialStep[] = [
  step({
    id: 'weapon-conditions', kind: 'read', title: '逐彈種發射條件總覽',
    objective: '先分清類別、射程包絡與鎖定需求，再逐情境學。',
    why: '鎖定完成只是門票，每種飛彈還有自己的條件；被拒射要看懂原因。',
    procedure: [
      '類別：空對空只能打空中、空對地／反艦打地面／海面；WPN（Q）切換彈種，確認存量。',
      '射程包絡：規格射程以 1 km＝100 m 縮放，有最小／最大射程，太近太遠都拒射並提示。',
      '鎖定需求分三類：先鎖再射（LOBL/SARH/雷射）、可先射後鎖（LOAL）、座標型（GPS/滑翔）。',
      '發射：FIRE 按鈕或鍵盤 F、手把 A；被拒射看提示修正距離／類別／鎖定。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['鎖得到就以為打得到：還要看包絡與彈種條件。'],
    holdSeconds: 0,
  }),
  ...WEAPON_SCENARIOS.map((w) => step({
    id: w.id, kind: 'read' as const, title: w.title,
    objective: `理解情境並能選對彈種：${w.title.split('：')[1] ?? w.title}`,
    why: '選錯彈種，鎖定再好也打不到；情境判斷比背規格重要。',
    procedure: w.body,
    success: '讀完並按「下一頁」。',
    mistakes: ['不看目標類別就發射：先確認空中／地面／海面。'],
    holdSeconds: 0,
  })),
  airborneGate(),
  step({
    id: 'weapon-cycle', title: '實作：切換彈種',
    objective: '按 WPN 切換一次彈種並讀出名稱與存量。',
    why: '發射前確認彈種是檢查表項目。',
    procedure: ['按下 WPN 或 Q。', '確認類別與目標相符。'],
    success: '收到彈種切換事件。',
    mistakes: ['切了沒看名稱就發射。'],
    highlightControl: 'WPN', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('weapon-cycle') || controls.has('WPN'),
  }),
  step({
    id: 'weapon-lock', title: '實作：發射前鎖定',
    objective: '選目標並建立 LOCKED，穩定維持 3 秒。',
    why: '多數彈種需要穩定鎖定；品質掉下來就不要射。',
    procedure: ['TGT 選目標、LOCK 建立鎖定。', '保持幾何到品質 ≥85%。'],
    success: 'locked 連續 3 秒。',
    mistakes: ['品質未滿就射：拒射或脫鎖。'],
    highlightControl: 'LOCK', holdSeconds: 3,
    test: ({ lock }) => lock?.phase === 'locked',
    correction: lockCorrection,
  }),
  step({
    id: 'fire', title: '實作：發射',
    objective: '條件相符時按 FIRE 發射；被拒射看原因修正。',
    why: '發射時機＝鎖定＋包絡＋類別三者同時成立。',
    procedure: ['確認距離在包絡內、類別相符。', '按 FIRE（Space／手把 A）發射。'],
    success: '收到發射事件。',
    mistakes: ['太近太遠都射：看包絡提示。'],
    touchHint: '點 FIRE 發射；被拒射時看原因修正。',
    gamepadHint: '按 A 發射；被拒射時看原因修正。',
    highlightControl: 'FIRE', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('fire') || controls.has('FIRE'),
    correction: lockCorrection,
  }),
  step({
    id: 'cannon', title: '實作：機炮短點射',
    objective: '按住 GUN 短點射一次，體會提前量。',
    why: '近距離飛彈不適用時機炮是最後手段。',
    procedure: ['瞄準目標前方提前量位置。', '短按 GUN（G）點射。'],
    success: '收到機炮射擊事件。',
    mistakes: ['長按掃射浪費彈藥。'],
    highlightControl: 'GUN', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('cannon') || controls.has('GUN'),
  }),
  step({
    id: 'helmet-gun', title: '實作：頭盔自瞄機炮',
    objective: '支援機型轉頭看目標，頭盔圓圈變綠後短點射；不支援機型認識 NO HMD 差異。',
    why: '頭盔瞄準把「看哪打哪」變成真機制，但離軸越大散布越大，不是全自動命中。',
    procedure: ['按 HMD 確認開啟（鍵盤 H）。', '轉頭對準目標，看離軸角與包線顏色。', '變綠後短按 GUN；變紅先把機頭轉回來。'],
    success: '收到機炮射擊事件。',
    mistakes: ['超出包線還開炮：砲彈往機首飛，白白浪費。', '以為看著就必中：散布與前置誤差仍在，短點射修正。'],
    highlightControl: 'HMD', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('cannon') || controls.has('HMD'),
  }),
  step({
    id: 'pod-modes', title: '實作：莢艙主動模式',
    objective: '操作一次莢艙主動模式（JAM／SCAN／LINK／LASER 任一），並在 MFD 看熱量與電力。',
    why: '莢艙不是裝上就全效：主動模式有耗電、發熱、暴露取捨，過熱會強制冷卻。',
    procedure: ['確認裝備頁掛了對應莢艙。', '按 JAM（J）或 SCAN（U）切到主動，看 MFD SYS 莢艙列。', '注意暴露提示：開干擾／掃描會引來反輻射威脅。'],
    success: '真的操作莢艙按鈕一次。',
    mistakes: ['沒掛莢艙就按：先回裝備頁選配。', '高功率不關：過熱冷卻期間完全失效。'],
    highlightControl: 'JAM', holdSeconds: 0,
    test: ({ controls }) => controls.has('JAM') || controls.has('SCAN')
      || controls.has('LINK') || controls.has('LASER'),
  }),
  step({
    id: 'missile-quiz', kind: 'quiz', title: '練習：飛彈射程與飛行時間',
    objective: '算遊戲射程縮放。',
    why: '射程與飛行時間決定發射時機與脫離路線。',
    procedure: ['規格 km×100 m＝遊戲射程。'],
    success: '答對隨機參數練習題。',
    mistakes: ['把規格射程當遊戲射程。'],
    calculator: 'missile', quizTopic: 'missile-range', quiz: generateTutorialQuiz('missile-range'),
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 9: countermeasures and defence
// ---------------------------------------------------------------------------------------------
const COUNTERMEASURES: readonly TutorialStep[] = [
  step({
    id: 'defence-read', kind: 'read', title: '來襲警告與防禦原理',
    objective: '分清雷達彈與紅外線彈的反制、機動與能量管理。',
    why: '反制選錯種類等於沒放；機動配合才脫得掉。',
    procedure: [
      'HUD 威脅列給資訊不給保證：幾點鐘方向、距離、TTI 撞擊倒數、建議反制與時機窗；雷達彈→CHAFF（X），紅外線彈→FLARE（Z），雙模彈要 X+Z 成對放，單放一種效果打折。',
      '時機窗在撞擊前約 1.3–3.5 秒最佳：太早放誘餌散掉、太晚尋標頭已咬死，兩者成功率都腰斬。HUD 顯示「太早 WAIT／時機窗 NOW／太晚 LATE」與估計誘偏率。',
      '單按鍵不夠：同時把威脅放到機身側方（beam，3/9 點鐘）並大 G 轉彎，誘偏率可翻倍；直飛只按鍵對現代彈只有約兩成機會。保持 250–320 m/s 能量最佳，太慢轉不動、超速也不加分。',
      '紅外線彈先收油門關後燃器降熱源；連續亂放收益遞減（3 秒內每多放一次效果打六六折）且耗存量。敵人會齊射第二枚不同角度補射，脫鎖後立刻換方向檢查新威脅。',
      '電戰莢艙讓敵雷達鎖定距離縮短、雷達彈易脫鎖；匿蹤機型更難被鎖，但外掛會破壞匿蹤。被命中看 HUD HULL 與 MFD SYS 子系統，評估是否中止任務返場。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['只按鍵不機動：現代彈誘偏率只剩約兩成。', '太早或太晚放：時機窗外成功率腰斬。', '開後燃器放熱焰彈：自己更亮。', '雙模彈只放一種。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'chaff', title: '實作：施放干擾絲',
    objective: '按 CHAFF 施放一次干擾絲。',
    why: '雷達彈來襲的第一反應要成肌肉記憶。',
    procedure: ['按下 CHAFF 或 X。', '同時開始轉向機動。'],
    success: '收到反制事件或 CHAFF 操作。',
    mistakes: ['對紅外線彈放干擾絲。'],
    touchHint: '點 CHAFF 施放干擾絲。',
    gamepadHint: 'LB 干擾絲。',
    highlightControl: 'CHAFF', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('countermeasure') || controls.has('CHAFF'),
  }),
  step({
    id: 'flare', title: '實作：施放熱焰彈',
    objective: '收油門後按 FLARE 施放一次熱焰彈。',
    why: '降熱源＋熱焰彈＋機動，紅外線彈才會咬錯目標。',
    procedure: ['先收油門（關後燃器）。', '按下 FLARE 或 Z 並轉向。'],
    success: '收到反制事件或 FLARE 操作。',
    mistakes: ['開著 AB 放熱焰彈。'],
    touchHint: '點 FLARE 施放熱焰彈。',
    gamepadHint: 'RB 熱焰彈。',
    highlightControl: 'FLARE', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('countermeasure') || controls.has('FLARE'),
  }),
  step({
    id: 'defensive-turn', title: '實作：防禦轉彎',
    objective: '建立坡度 45° 以上並保持速度 >120 m/s，穩定維持 3 秒。',
    why: '大坡度轉彎讓來襲彈耗能量；速度太低轉不動。',
    procedure: ['滾轉到 45° 以上拉桿。', '補油門保持速度。'],
    success: '|坡度|≥45° 且空速 >120 m/s 連續 3 秒。',
    mistakes: ['低速大坡度失速：先加速。'],
    holdSeconds: 3,
    test: ({ s }) => Math.abs(attitude(s).roll) >= 45 && s.airspeed > 120,
    correction: ({ s }) => `坡度 ${Math.round(attitude(s).roll)}°、${kt(s.airspeed)} KT：滾轉 45° 以上並保持速度`,
  }),
  step({
    id: 'defensive-escape', title: '實作：加速脫離',
    objective: '加速到 240 m/s（約 467 KT）以上並保持平飛，穩定維持 3 秒。',
    why: '脫離要速度與距離；直線加速前先完成機動與反制。',
    procedure: ['推油門（必要時後燃器）加速。', '保持平飛不要爬升吃速度，檢查後方威脅。'],
    success: '空速 ≥240 m/s 連續 3 秒。',
    mistakes: ['還沒脫鎖就直線逃跑被追上。'],
    holdSeconds: 3,
    test: ({ s }) => s.airspeed >= 240,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，推油門加速到 467 KT 以上`,
  }),
  step({
    id: 'notch-read', kind: 'read', title: '側向脫鎖與地形遮蔽',
    objective: '認識把威脅放到側方、利用地形與距離脫鎖的概念。',
    why: '反制是消耗品，幾何才是免費的防禦。',
    procedure: [
      '把發射者／來襲彈放到機身側方（beam），讓它追蹤角度變化最大。',
      '拉開距離讓飛彈末端能量不足；下降利用地形遮蔽雷達視線。',
      '脫鎖後立刻檢查油量、存量與新威脅，不要直線逃跑被第二枚追：敵人常在 3–7 秒後從另一角度補射第二枚（不同尋標頭），反制種類可能要換。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['直線加速逃跑：飛彈最喜歡直線目標。'],
    holdSeconds: 0,
  }),
  step({
    id: 'counter-quiz', kind: 'quiz', title: '判讀：選反制',
    objective: '依來襲種類選正確反制。',
    why: '選錯種類等於沒放。',
    procedure: ['想想警告提示與導引方式。'],
    success: '答對選擇題。',
    mistakes: ['不看警告種類亂按。'],
    quiz: {
      question: '來襲警告提示為紅外線導引飛彈，正確處置是？',
      choices: ['放 CHAFF 並開後燃器', '收油門、放 FLARE 並機動', '直線加速逃跑', '關雷達就好'],
      answer: 1,
      explain: '紅外線追熱源：收油門降熱源、FLARE 誘騙、機動耗能量。CHAFF 是反雷達。',
    },
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 10: approach, ILS/autoland and go-around
// ---------------------------------------------------------------------------------------------
const APPROACH_ILS: readonly TutorialStep[] = [
  step({
    id: 'ils-concepts', kind: 'read', title: '盲降 ILS 原理',
    objective: '搞懂 LOC/G/S 兩根針、階段與決斷高度。',
    why: '定位道＋下滑道就是盲降的全部語言，雲霧夜間靠它落地。',
    procedure: [
      '選 FIELD 信標＋APP 導引後 HUD 出現 ILS 針盤：垂直針定位道 LOC（左右偏）、水平針下滑道 G/S（高低偏），每格 1 dot、滿偏 2 dots。針偏哪邊，往哪邊飛去追針。',
      '階段：攔截 INTERCEPT → 捕獲 CAPTURED（兩針 1.5 dots 內）→ 穩定 STABLE（兩針 1 dot 內、速度／下沉／航向合格）→ 決斷高度 DECISION（機場離地 60 m、航艦 45 m，提示音）：穩定才落地，不穩定重飛。',
      '3° 下滑道：距跑道頭 D 公尺高度約 D×tan3°≈D/19；進場速度約失速×1.18（上限 94 m/s≈183 KT），接地限制速度 95 m/s、下沉 ≤5 m/s、坡度 ≤10°。',
      '重飛條件：飛越進場終點 MISSED、決斷高度以下未穩定、低高度下沉過大、短五邊太快或偏中線太多。重飛＝按 GO-AROUND、加油門拉起、重新攔截。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['追針方向搞反：針偏左就往左飛去追。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'landing-site', title: '實作：選取降落信標',
    objective: '用 FIELD 選機場或航艦信標，並按 APP 啟用進場導引。',
    why: '沒有信標＋導引就沒有 ILS 針盤。',
    procedure: ['按 FIELD 循環選友方信標。', '按 APP 開啟降落引導，看 ILS 針盤出現。'],
    success: '收到信標選取事件或 FIELD/APP 操作。',
    mistakes: ['只按 APP 沒選信標。'],
    highlightControl: 'FIELD', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('landing-site') || controls.has('FIELD') || controls.has('APP'),
  }),
  step({
    id: 'landing-guide-on', title: '實作：導引啟用確認',
    objective: '確認降落導引啟用狀態，維持 2 秒。',
    why: '導引啟用後 AUTO 才會變成盲降模式。',
    procedure: ['確認 APP 指示與 ILS 針盤。', '讀距離與決斷高度 DH。'],
    success: 'landingGuide 狀態成立連續 2 秒。',
    mistakes: ['導引沒啟用就扳 AUTO 以為是盲降。'],
    highlightControl: 'APP', holdSeconds: 2,
    test: ({ flags }) => flags.has('landingGuide'),
    correction: () => '選 FIELD 信標後按 APP 啟用降落引導',
  }),
  step({
    id: 'ils-intercept', title: '實作：攔截定位道／下滑道',
    objective: '飛向進場線，追 ILS 兩根針到 1.5 dots 內（CAPTURED），穩定 3 秒。',
    why: '攔截角度太陡會穿過中線來回擺；提早對正。',
    procedure: ['轉向進場航向，追 LOC 針回中線。', '油門／俯仰修 G/S 針，修正提示會告訴你往哪修。'],
    success: 'ILS captured 或 stable 連續 3 秒。',
    mistakes: ['修正過大穿過中線：小量多次。'],
    highlightControl: 'ILS', holdSeconds: 3,
    test: ({ ils }) => Boolean(ils?.captured || ils?.stable),
    correction: ilsCorrection,
  }),
  step({
    id: 'autoland-engage', title: '實作：啟用盲降',
    objective: '條件符合時扳 AUTO 啟用盲降；不符合看提示修正。',
    why: '盲降只靠 LOC/G/S 數字飛行，雲霧夜間可用；條件不符合會明確提示。',
    procedure: [
      '確認信標、導引、距離 ≤15 km、失速速度 ≤80 m/s（太重先耗油／拋掛）。',
      '扳 AUTO，盲降沿 LOC/G/S 進場並自動放起落架；離地約 24 m 拉平、接地前收油門。',
    ],
    success: '盲降啟用狀態或事件成立。',
    mistakes: ['太重硬開盲降：先燒油或拋棄外掛。'],
    highlightControl: 'AUTO', holdSeconds: 0,
    test: ({ flags, seen }) => flags.has('autoland') || seen.has('autoland-engaged'),
    correction: ({ autolandBlockers, ils }) => (autolandBlockers.length
      ? `盲降未就緒：${autolandBlockers[0]}`
      : ils?.advice ?? '選信標＋APP 後扳 AUTO 啟用盲降'),
  }),
  step({
    id: 'ils-stable', title: '實作：穩定進場',
    objective: '保持（或讓盲降保持）兩針 1 dot 內、速度與下沉合格，穩定維持 4 秒。',
    why: '穩定進場是落地品質的決定因素；不穩定就重飛。',
    procedure: ['小修正追針，不要大坡度。', '速度盯進場速度，下沉盯 VS。'],
    success: 'ILS stable 連續 4 秒（中斷重置）。',
    mistakes: ['短五邊大修正：寧可重飛重新攔截。'],
    highlightControl: 'ILS', holdSeconds: 4,
    test: ({ ils }) => Boolean(ils?.stable),
    correction: ilsCorrection,
  }),
  step({
    id: 'decision-quiz', kind: 'quiz', title: '決斷高度判斷',
    objective: '判斷決斷高度未穩定的處置。',
    why: '盲降也不是無條件落地。',
    procedure: ['想想決斷高度規則。'],
    success: '答對選擇題。',
    mistakes: ['覺得跑道長就硬降。'],
    quiz: {
      question: '到達決斷高度（機場離地 60 m）時定位道偏 1.8 dots、速度過高，正確處置是？',
      choices: ['繼續落地，跑道還很長', '重飛 GO AROUND，爬升重新進場', '關掉盲降改手動硬降', '收油門滑翔到跑道'],
      answer: 1,
      explain: '決斷高度以下未穩定就必須重飛；系統也會自動解除盲降並提示 GO AROUND。',
    },
    holdSeconds: 0,
  }),
  step({
    id: 'go-around', title: '實作：重飛',
    objective: '按 GO-AROUND 並加油門拉起爬升（或建立爬升率 >4 m/s）。',
    why: '重飛是標準處置；練過才敢在決斷高度果斷執行。',
    procedure: ['按 GO-AROUND。', '推油門、拉起爬升、收起落架（確認正爬升後）。', '重新攔截進場線。'],
    success: '收到重飛事件，或爬升率 >4 m/s。',
    mistakes: ['重飛還低頭找按鈕：先加油門拉起。'],
    highlightControl: 'GO-AROUND', holdSeconds: 0,
    test: ({ seen, controls, s }) => seen.has('go-around') || controls.has('GO-AROUND') || s.velocity[1] > 4,
    correction: () => '按 GO-AROUND、推油門拉起爬升',
  }),
  step({
    id: 'autoland-read', kind: 'read', title: '盲降限制與接管',
    objective: '知道系統邊界，才敢在雲霧裡用它。',
    why: '盲降有啟用條件與自動解除條件，接管方式要先懂。',
    procedure: [
      '啟用條件：已選信標、未錯過進場、失速 ≤80 m/s、距離 ≤15 km、偏中線 ≤2.6 km、高低偏不超過約 +1000/−700 m、速度不過高。不符合 HUD/MFD 寫明原因。',
      '航艦甲板短容錯小，決斷高度 45 m；機場 60 m。接地後仍需自行滑行減速。',
      '接管：動桿暫停修正（5 秒恢復），再扳 AUTO 完全解除；判定重飛時系統自動解除並爬升。手動進場永遠保留，判讀標準相同。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['以為盲降會自己滑行停好：接地後自己控制。'],
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 11: landing and taxi
// ---------------------------------------------------------------------------------------------
const LANDING_TAXI: readonly TutorialStep[] = [
  step({
    id: 'landing-read', kind: 'read', title: '降落基礎與接地限制',
    objective: '記住安全接地限制與機場／航艦差異。',
    why: '超過限制視為墜毀；航艦甲板短要更準。',
    procedure: [
      '安全接地：下沉 ≤5 m/s、坡度 ≤10°、速度 ≤約 185 KT、航向偏差 ≤25°、俯仰 −3°～18°。',
      '手動：選 FIELD 信標＋APP 追 ILS 針、進場速度失速×1.18、決斷高度未穩定重飛。盲降：條件符合扳 AUTO。',
      '接地後自動滑行減速；航艦有攔阻索滑行短，滑出甲板邊緣落海。GEAR 記得放下（盲降自動放）。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['忘記放起落架：進場檢查表逐項唸。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'approach-setup', title: '實作：進場設定',
    objective: '選信標並啟用導引，確認 ILS 針盤（FIELD＋APP）。',
    why: '進場設定越早完成，短五邊越從容。',
    procedure: ['FIELD 選信標、APP 開導引。', '確認距離、DH 與進場速度。'],
    success: '導引啟用或信標選取成立。',
    mistakes: ['短五邊才選信標。'],
    highlightControl: 'APP', holdSeconds: 0,
    test: ({ flags, seen }) => flags.has('landingGuide') || seen.has('landing-site'),
    correction: () => 'FIELD 選信標後按 APP 啟用導引',
  }),
  step({
    id: 'gear-down-check', title: '檢查點：起落架放下',
    objective: '放下 GEAR 並確認指示，穩定維持 2 秒。',
    why: '忘記放架是經典事故；盲降會自動放，手動要自己記。',
    procedure: ['扳 GEAR 放下。', '看指示確認。'],
    success: 'gearDown 成立連續 2 秒。',
    mistakes: ['只扳不看指示。'],
    highlightControl: 'GEAR', holdSeconds: 2,
    test: ({ flags }) => flags.has('gearDown'),
    correction: () => '扳 GEAR 放下起落架並確認指示',
  }),
  step({
    id: 'approach-speed', title: '實作：進場速度穩定',
    objective: '速度保持 65–95 m/s（約 126–185 KT），穩定維持 4 秒。',
    why: '太快接地超限、太慢失速；進場速度是失速×1.18。',
    procedure: ['油門與俯仰配合修速度。', '盯速度尺與 G/S 針。'],
    success: '空速介於 65–95 m/s 連續 4 秒。',
    mistakes: ['只用俯仰修速度把下滑道修掉：油門管速度、俯仰管路徑。'],
    holdSeconds: 4,
    test: ({ s }) => s.airspeed >= 65 && s.airspeed <= 95,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，目標 126–185 KT`,
  }),
  step({
    id: 'final-stable', title: '實作：五邊穩定',
    objective: 'ILS stable（兩針 1 dot 內）穩定維持 4 秒，或盲降保持穩定。',
    why: '五邊穩定才有資格落地；不穩定重飛。',
    procedure: ['小修正追針。', '決斷高度前確認穩定。'],
    success: 'ILS stable 連續 4 秒。',
    mistakes: ['決斷高度以下大修正。'],
    highlightControl: 'ILS', holdSeconds: 4,
    test: ({ ils }) => Boolean(ils?.stable),
    correction: ilsCorrection,
  }),
  step({
    id: 'touchdown', title: '實作：接地',
    objective: '在跑道／甲板安全接地（下沉、速度、坡度合格）。',
    why: '接地品質決定滑行與停機安全。',
    procedure: ['保持穩定進場到拉平。', '接地後保持方向、收油門。'],
    success: 'snapshot landed 成立。',
    mistakes: ['接地前推桿壓機頭：前輪先著地危險。'],
    holdSeconds: 0,
    test: ({ s }) => s.landed,
    correction: ({ ils }) => ils?.advice ?? '保持穩定進場，追 ILS 針到接地',
  }),
  step({
    id: 'rollout', title: '實作：落地滑行減速',
    objective: '接地後減速到 18 m/s 以下，穩定維持 3 秒。',
    why: '滑行速度太快會衝出跑道／甲板。',
    procedure: ['收油門，方向舵保持中心線。', '自動減速中不要急轉彎。'],
    success: 'landed 且空速 ≤18 m/s 連續 3 秒。',
    mistakes: ['高速急轉彎滑出跑道。'],
    holdSeconds: 3,
    test: ({ s }) => s.landed && s.airspeed <= 18,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，收油門減速`,
  }),
  step({
    id: 'full-stop', title: '實作：停穩',
    objective: '減速到 3 m/s 以下停穩，維持 3 秒。',
    why: '停穩才算完成一趟飛行。',
    procedure: ['油門怠速。', '確認速度接近 0。'],
    success: 'landed 且空速 ≤3 m/s 連續 3 秒。',
    mistakes: ['還在滑行就開座艙罩分心。'],
    holdSeconds: 3,
    test: ({ s }) => s.landed && s.airspeed <= 3,
    correction: ({ s }) => `目前 ${kt(s.airspeed)} KT，繼續減速停穩`,
  }),
  step({
    id: 'shutdown-canopy', title: '實作：開座艙罩',
    objective: '停穩後扳 CANOPY 開啟座艙罩，結束本課。',
    why: '關車程序的收尾；空中絕不要這樣做。',
    procedure: ['確認停穩與油門怠速。', '扳 CANOPY 開啟。'],
    success: '收到 CANOPY 操作或座艙罩事件。',
    mistakes: ['未停穩就開罩。'],
    highlightControl: 'CANOPY', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('canopy') || controls.has('CANOPY'),
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 12: mission practice (loadout, campaign flow, full sortie)
// ---------------------------------------------------------------------------------------------
const MISSION_PRACTICE: readonly TutorialStep[] = [
  step({
    id: 'loadout-read', kind: 'read', title: '裝備頁與莢艙',
    objective: '出擊前逐掛點選配，搞懂重量與莢艙取捨。',
    why: '帶錯裝備任務做不完；超重連起飛都不行。',
    procedure: [
      '主頁「裝備」逐掛點選配：每掛點重量上限與類別限制；總重不可超過 MTOW，淨負載與容量各有上限，超限無法起飛。',
      '掛越重：推重比下降、極速下降、失速速度上升（∝√重量）、機動變差——裝備頁即時顯示取捨。',
      '莢艙：電戰（敵鎖定距離縮短、雷達彈易脫鎖）、標定（對地鎖定 ×1.45、精度 ×1.35）、偵照（己方雷達 ×1.5）、副油箱（+1400 kg 燃油，代價重量阻力）。',
      '機炮彈藥、CHAFF/FLARE 存量也在裝備頁；選配依機型保存，自由飛行與任務都帶入。匿蹤機內彈艙，外掛破壞匿蹤受限；機庫看 traits（匿蹤、DAS、向量推力、可變後掠、艦載容忍）。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['轟炸任務只帶空對空彈：先看簡報建議。'],
    holdSeconds: 0,
  }),
  step({
    id: 'missions-read', kind: 'read', title: '任務戰役流程',
    objective: '認識《霧海航路》2 章 7 關的目標、簡報與結算。',
    why: '任務實作是把前面每一課串起來的一趟完整出擊。',
    procedure: [
      '目標三類：擊落指定敵機、轟炸地面站點、護送友機到會合點（末關混合）；有時限，墜毀／護送對象被擊落／超時判失敗。',
      '簡報可「以目前裝備出擊」或一鍵套用建議機型配裝；飛行中任務進度、最近目標距離與剩餘時間在 HUD/MFD。',
      '完成解鎖下一關並記錄最佳時間；友軍（綠色）不可發射，護送對象被鎖定時攔截發射者。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['不看簡報就出擊：先確認目標類別與建議裝備。'],
    holdSeconds: 0,
  }),
  airborneGate(),
  step({
    id: 'mission-steer', title: '實作：飛向任務航點',
    objective: '按 WPT 並對準航點方位（誤差 15° 內）穩定 4 秒。',
    why: '任務第一步是到達任務空域，不迷路、不浪費油。',
    procedure: ['WPT 設定航點。', '轉向對準虛線，改平保持。'],
    success: '航向誤差 <15° 連續 4 秒。',
    mistakes: ['直線衝不看油量與威脅。'],
    highlightControl: 'WPT', holdSeconds: 4,
    test: ({ s, waypoint }) => {
      if (!waypoint) return false;
      const err = wrapPi(bearingTo({ x: s.position[0], z: s.position[2] }, waypoint) - attitude(s).heading);
      return Math.abs(err) < (15 * Math.PI) / 180;
    },
    correction: () => '轉向對準航點虛線',
  }),
  step({
    id: 'mission-lock', title: '實作：鎖定任務目標',
    objective: '選敵方目標並建立 LOCKED，穩定維持 3 秒。',
    why: '任務目標類別要選對，友軍不可發射。',
    procedure: ['RADAR 開啟、TGT 選目標、LOCK 鎖定。', '保持幾何到品質 ≥85%。'],
    success: 'locked 連續 3 秒。',
    mistakes: ['鎖友軍或錯類別目標。'],
    highlightControl: 'LOCK', holdSeconds: 3,
    test: ({ lock }) => lock?.phase === 'locked',
    correction: lockCorrection,
  }),
  step({
    id: 'mission-fire', title: '實作：交戰發射',
    objective: '確認彈種與包絡後按 FIRE 發射。',
    why: '交戰決策＝類別＋包絡＋鎖定同時成立。',
    procedure: ['WPN 確認彈種。', 'FIRE 發射並觀察結果。'],
    success: '收到發射事件。',
    mistakes: ['被拒射還連按：先看原因。'],
    highlightControl: 'FIRE', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('fire') || controls.has('FIRE'),
    correction: lockCorrection,
  }),
  step({
    id: 'mission-defend', title: '實作：防禦反制',
    objective: '施放一次反制並機動，模擬來襲處置。',
    why: '打完不防禦是任務失敗常見原因。',
    procedure: ['依警告種類按 CHAFF 或 FLARE。', '同時轉向機動。'],
    success: '收到反制事件。',
    mistakes: ['發射後直線飛行被反擊。'],
    highlightControl: 'CHAFF', holdSeconds: 0,
    test: ({ seen, controls }) => seen.has('countermeasure') || controls.has('CHAFF') || controls.has('FLARE'),
  }),
  step({
    id: 'mission-return', title: '實作：返場攔截進場',
    objective: '選 FIELD 信標＋APP，攔截 ILS 到 CAPTURED 穩定 3 秒。',
    why: '任務完成一半在返場；油量與進場要一起算。',
    procedure: ['FIELD 選友方信標、APP 開導引。', '追 ILS 針到 1.5 dots 內。'],
    success: 'ILS captured/stable 連續 3 秒。',
    mistakes: ['油量見底才想返場。'],
    highlightControl: 'ILS', holdSeconds: 3,
    test: ({ ils }) => Boolean(ils?.captured || ils?.stable),
    correction: ilsCorrection,
  }),
  step({
    id: 'mission-debrief-read', kind: 'read', title: '任務講評怎麼看',
    objective: '認識完成講評：用時、錯誤、穩定度與評級。',
    why: '講評把「飛完了」變成「下次更好」；本教學每課結束也有評分。',
    procedure: [
      '看用時：太久通常是航線或決策猶豫。',
      '看錯誤次數：答錯、按錯按鈕、穩定中斷都算，逐項回想。',
      '看穩定度：檢查點中斷越少，基本功越扎實；評級 S/A/B/C/D 是綜合結果。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['只看有沒有完成不看講評。'],
    holdSeconds: 0,
  }),
];

// ---------------------------------------------------------------------------------------------
// Lesson 13: flight math — worked examples + randomised practice
// ---------------------------------------------------------------------------------------------
interface MathTopic {
  topic: TutorialQuizTopic;
  title: string;
  objective: string;
  why: string;
  worked: readonly string[];
  calculator?: TutorialCalculator;
}
const MATH_TOPICS: readonly MathTopic[] = [
  { topic: 'units', title: '單位換算', calculator: 'units',
    objective: '在 KT、m/s、km/h、FT 之間換算。',
    why: 'HUD 速度是節、高度是英尺，物理與雷達用公尺；換算錯判斷就錯。',
    worked: ['範例：100 m/s ×1.944 ＝ 194 KT；×3.6 ＝ 360 km/h。', '高度 1000 m ×3.281 ＝ 3281 FT；VS −1000 ft/min ÷197 ≈ −5.1 m/s。', '馬赫 M＝速度÷當地音速（高空約 295 m/s）；心算 KT≈m/s×2（略高估）。'] },
  { topic: 'closure', title: '距離、時間與接近率',
    objective: '用時間＝距離÷接近率估交會與到達。',
    why: '雷達接近率與航點距離都要換成「還有幾秒」做決定。',
    worked: ['範例：距離 6.0 km＝6000 m，接近率 +200 m/s。', '6000÷200＝30 秒交會。', '接近率為負＝遠離，不會交會；太高要提早轉向或減速。'] },
  { topic: 'fuel', title: '燃油與航程', calculator: 'fuel',
    objective: '算續航時間與航程，留返場油。',
    why: '油量決定任務半徑；後燃器油耗數倍。',
    worked: ['範例：燃油 3000 kg、油耗 60 kg/min。', '3000÷60＝50 分鐘；250 m/s 巡航航程≈50×60×250÷1000＝750 km。', '燃油 <25% 黃、<10% 紅；副油箱 +1400 kg 但重量阻力增加油耗。'] },
  { topic: 'mtow', title: '起飛重量 MTOW',
    objective: '算總重與超重，決定卸什麼。',
    why: '超重無法起飛，也拉高失速與進場速度。',
    worked: ['範例：空重 9000＋燃油 4000＋掛載 2500＝15500 kg。', 'MTOW 15000 kg → 超重 500 kg。', '卸重彈、少帶燃油或換輕莢艙；失速速度∝√總重。'] },
  { topic: 'glide', title: '3° 下滑道', calculator: 'glide',
    objective: '算下滑道高度與下降率。',
    why: '盲降與手動進場共用同一條下滑道。',
    worked: ['範例：距跑道頭 5000 m，高度≈5000×tan3°≈262 m（÷19 心算）。', '下降率≈速度×sin3°：80 m/s 時約 4.2 m/s（≈830 ft/min）。', '決斷高度 60 m 約在距跑道頭 60×19≈1.15 km。'] },
  { topic: 'approach', title: '進場速度',
    objective: '用失速×1.18 算進場速度並換 KT。',
    why: '進場速度太快接地超限、太慢失速。',
    worked: ['範例：失速 70 m/s ×1.18＝82.6 m/s。', '82.6×1.944≈161 KT（上限 94 m/s≈183 KT）。', '失速 >80 m/s 太重，盲降鎖定先耗油／拋掛。'] },
  { topic: 'turn', title: '轉彎 G', calculator: 'turn',
    objective: '用 G＝1/cos（坡度）算過載。',
    why: '坡度決定 G 與失速速度上升。',
    worked: ['範例：坡度 60°，cos60°＝0.5。', 'G＝1÷0.5＝2 G；失速速度×√2≈1.41。', '30°→1.15 G、45°→1.41 G、75°→3.9 G。'] },
  { topic: 'turn-radius', title: '轉彎半徑', calculator: 'turn',
    objective: '用 r＝v²/(g·tan 坡度) 算半徑。',
    why: '速度加倍半徑變 4 倍，高速轉不小。',
    worked: ['範例：200 m/s、坡度 45°，tan45°＝1。', 'r＝200²÷9.81≈4077 m。', '想轉小：減速比加坡度更有效。'] },
  { topic: 'missile-range', title: '飛彈射程縮放', calculator: 'missile',
    objective: '把規格射程換成遊戲射程。',
    why: '包絡判斷用遊戲射程，不是規格數字。',
    worked: ['範例：規格 160 km ×100 m＝16000 m＝16 km（Bolide-88）。', '最小射程同樣縮放，太近拒射。', '鎖得到≠打得到，要同時看包絡。'] },
  { topic: 'missile-time', title: '飛彈飛行時間', calculator: 'missile',
    objective: '用距離÷平均速度算飛行時間。',
    why: '飛行時間內目標可機動反制，末端能量衰減。',
    worked: ['範例：10 km＝10000 m，平均 800 m/s。', '10000÷800＝12.5 秒。', '飛彈先加速再滑翔，轉彎耗能量。'] },
  { topic: 'radar-range', title: '雷達有效距離',
    objective: '用 RNG/SENS 公式算有效距離。',
    why: '知道看多遠才知道何時調旋鈕、選莢艙。',
    worked: ['範例：範圍 40 km、靈敏度 50%、係數 1。', '40×(0.65＋0.5×0.7)＝40×1.0＝40 km。', '偵照莢艙係數 1.5；匿蹤／電戰目標可鎖距離被壓縮。'] },
];

const FLIGHT_MATH: readonly TutorialStep[] = [
  step({
    id: 'math-intro', kind: 'read', title: '簡易計算怎麼學',
    objective: '每題先看 worked example 逐步算式，再做隨機參數練習題。',
    why: '公式與遊戲判定同源；答錯會給正確算式並換一組參數重練。',
    procedure: [
      '試算器可即時驗證：單位、燃油、下滑道、轉彎、飛彈五種。',
      '練習題參數依 seed/attempt 變化，答案由公式計算，不是背數字。',
      '答錯 feedback 含完整算式；看懂再答下一題。',
    ],
    success: '讀完並按「下一頁」。',
    mistakes: ['背答案不看算式：參數一換就錯。'],
    holdSeconds: 0,
  }),
  ...MATH_TOPICS.flatMap((m) => [
    step({
      id: `math-${m.topic}-example`, kind: 'read' as const, title: `範例：${m.title}`,
      objective: m.objective,
      why: m.why,
      procedure: m.worked,
      success: '讀完範例並按「下一頁」，接著做練習題。',
      mistakes: ['跳過範例直接猜練習題。'],
      calculator: m.calculator,
      holdSeconds: 0,
    }),
    step({
      id: `math-${m.topic}-quiz`, kind: 'quiz' as const, title: `練習：${m.title}`,
      objective: m.objective,
      why: m.why,
      procedure: ['用範例公式代入本題參數。', '可用試算器驗證（若有）。'],
      success: '答對隨機參數練習題（容差內）。',
      mistakes: ['單位沒換就代入公式。'],
      calculator: m.calculator,
      quizTopic: m.topic,
      quiz: generateTutorialQuiz(m.topic),
      holdSeconds: 0,
    }),
  ]),
];

export const TUTORIAL_CHAPTERS: readonly TutorialChapter[] = [
  { id: 'cockpit-tour', title: '座艙熟悉：逐顆實體按鈕', en: 'COCKPIT TOUR', summary: '新互動模型（準星＋E／hover 點擊／觸控點按／鍵盤手把並列）、HUD 與警告音，並逐顆真的按下全部 23 顆實體按鈕。', legacyIds: ['controls'], steps: COCKPIT_TOUR },
  { id: 'preflight-takeoff', title: '啟動檢查、滑行與起飛', en: 'PREFLIGHT & TAKEOFF', summary: '起飛前檢查表、音量設定、滑行、對正、起飛滾行、抬輪、收架與爬升檢查點。', legacyIds: ['controls', 'setup'], steps: PREFLIGHT_TAKEOFF },
  { id: 'climb-cruise', title: '爬升與巡航', en: 'CLIMB & CRUISE', summary: '爬升姿態、改平、巡航油門、後燃器、自動駕駛與 AP 旋鈕。', legacyIds: ['controls'], steps: CLIMB_CRUISE },
  { id: 'basic-maneuvers', title: '基本機動', en: 'BASIC MANOEUVRES', summary: '滾轉、協調轉彎、換向改平、爬升下降、速度控制、方向舵與 G。', legacyIds: ['controls', 'knowledge'], steps: BASIC_MANEUVERS },
  { id: 'stall-recovery', title: '失速與改出', en: 'STALL & RECOVERY', summary: '迎角與失速原理、AOA／STALL／PULL UP 警告實作與改出、警告系統。', legacyIds: ['knowledge'], steps: STALL_RECOVERY },
  { id: 'navigation', title: '導航與航點', en: 'NAVIGATION', summary: 'MFD 地圖、NAV 資料、WPT 航點、對準方位、FIELD 信標與時間估算。', legacyIds: ['setup'], steps: NAVIGATION },
  { id: 'radar-lock', title: '雷達與鎖定', en: 'RADAR & LOCK', summary: '鎖定狀態機、RNG/SENS、選目標、建立與保持 LOCKED、接近率與有效距離計算。', legacyIds: ['sensors'], steps: RADAR_LOCK },
  { id: 'weapons', title: '武器運用：逐彈種情境', en: 'WEAPONS', summary: '紅外 LOAL/LOBL、超視距、持續照射、反輻射／掠海、座標滑翔、機炮情境與發射實作。', legacyIds: ['sensors'], steps: WEAPONS },
  { id: 'countermeasures', title: '反制與防禦', en: 'COUNTERMEASURES', summary: '來襲警告判讀、CHAFF/FLARE、防禦轉彎、側向脫鎖與地形遮蔽。', legacyIds: ['sensors', 'knowledge'], steps: COUNTERMEASURES },
  { id: 'approach-ils', title: '進場、盲降與重飛', en: 'APPROACH & ILS', summary: 'ILS 針盤、攔截、盲降啟用、穩定進場、決斷高度與 GO-AROUND 重飛實作。', legacyIds: ['sensors'], steps: APPROACH_ILS },
  { id: 'landing-taxi', title: '落地與滑行', en: 'LANDING & TAXI', summary: '接地限制、進場速度、五邊穩定、接地、滑行減速、停穩與開座艙罩。', legacyIds: ['knowledge', 'sensors'], steps: LANDING_TAXI },
  { id: 'mission-practice', title: '任務實作', en: 'MISSION PRACTICE', summary: '裝備頁與莢艙、戰役流程、完整出擊串連：航點→鎖定→發射→防禦→返場→講評。', legacyIds: ['setup', 'sensors'], steps: MISSION_PRACTICE },
  { id: 'flight-math', title: '簡易計算', en: 'FLIGHT MATH', summary: 'worked example＋隨機參數練習：單位、接近率、燃油航程、MTOW、下滑道、進場速度、轉彎 G/半徑、飛彈射程/時間、雷達有效距離。', legacyIds: ['math'], steps: FLIGHT_MATH },
];

/** Steps of a chapter that apply to this aircraft / input device. */
export function chapterSteps(
  chapter: TutorialChapter,
  opts: { afterburner: boolean; touch: boolean; gamepad?: boolean },
): TutorialStep[] {
  return chapter.steps.filter((st) =>
    (opts.afterburner || !st.needsAfterburner)
    && (!opts.touch || !st.keyboardOnly)
    && (opts.gamepad || !st.gamepadOnly));
}

/** Assessed checkpoints in a chapter: hands-on action steps plus quizzes. */
export function chapterCheckpointCount(chapter: TutorialChapter): number {
  return chapter.steps.filter((s) => (s.kind ?? 'action') !== 'read').length;
}

export const TUTORIAL_TOTAL_STEPS = TUTORIAL_CHAPTERS.reduce((n, c) => n + c.steps.length, 0);
export const TUTORIAL_TOTAL_CHECKPOINTS = TUTORIAL_CHAPTERS.reduce((n, c) => n + chapterCheckpointCount(c), 0);

export interface TutorialStats {
  /** Simulated seconds since the first update of this lesson. */
  elapsedSeconds: number;
  /** Simulated seconds on the current step. */
  stepElapsedSeconds: number;
  /** Wrong quiz answers + wrong cockpit buttons. */
  errors: number;
  /** Times a hold condition broke after progress had accumulated. */
  interruptions: number;
  /** Steps skipped with skip()/N. */
  skips: number;
  quizAttempts: number;
  quizCorrect: number;
  completedSteps: number;
  /** 0..100, see Tutorial scoring. */
  score: number;
  grade: 'S' | 'A' | 'B' | 'C' | 'D';
}

export interface TutorialView {
  index: number;
  total: number;
  title: string;
  hint: string;
  touchHint: string;
  gamepadHint: string;
  body: readonly string[];
  touchBody: readonly string[];
  kind: 'action' | 'read' | 'quiz';
  quiz: TutorialQuiz | null;
  calculator: TutorialCalculator | null;
  /** Feedback for the last quiz answer (null before answering). */
  feedback: string | null;
  /** Live correction hint for action steps. */
  correction: string | null;
  done: boolean;
  progress: number;
  wantsAutopilot: boolean;
  caution: string | null;
  // ---- structured lesson fields (always present; empty/null when done) ----
  stepId: string | null;
  objective: string;
  why: string;
  procedure: readonly string[];
  success: string;
  mistakes: readonly string[];
  highlightControl: CockpitControlId | null;
  /** Seconds the condition must hold continuously (0 for read/quiz/press). */
  holdSeconds: number;
  /** Seconds already held continuously toward holdSeconds. */
  heldSeconds: number;
  stats: TutorialStats;
  score: number;
  grade: TutorialStats['grade'];
  /** Completion debrief lines; null until the lesson is done. */
  debrief: readonly string[] | null;
}

export interface TutorialOptions {
  /** Seed for randomised quiz parameters (default 1, deterministic). */
  seed?: number;
  /** Starting attempt offset for randomised quizzes (default 0). */
  attempt?: number;
}

/** Guided checklist driven by physics snapshots plus UI/sensor events. */
export class Tutorial {
  private index = 0;
  private held = 0;
  private lastTime = -1;
  private seen = new Set<TutorialEvent>();
  private controlsSeen = new Set<CockpitControlId>();
  private readonly flags = new Set<TutorialFlag>();
  private waypoint: { x: number; z: number } | null = null;
  private lock: LockState | null = null;
  private ils: IlsState | null = null;
  private autolandBlockers: readonly string[] = [];
  private feedback: string | null = null;
  private wrongControl: CockpitControlId | null = null;
  private interruptedAt = -Infinity;
  private now = 0;
  private startedAt: number | null = null;
  private stepStartedAt = 0;
  private errors = 0;
  private interruptions = 0;
  private skips = 0;
  private quizAttempts = 0;
  private quizCorrect = 0;
  private completedSteps = 0;
  private readonly seed: number;
  private readonly attemptBase: number;
  private readonly quizAttemptsByStep = new Map<string, number>();

  constructor(
    private readonly steps: readonly TutorialStep[] = COCKPIT_TOUR,
    options: TutorialOptions = {},
  ) {
    this.seed = options.seed ?? 1;
    this.attemptBase = options.attempt ?? 0;
  }

  reset(): void {
    this.index = 0;
    this.held = 0;
    this.lastTime = -1;
    this.seen.clear();
    this.controlsSeen.clear();
    this.feedback = null;
    this.wrongControl = null;
    this.interruptedAt = -Infinity;
    this.startedAt = null;
    this.stepStartedAt = 0;
    this.errors = 0;
    this.interruptions = 0;
    this.skips = 0;
    this.quizAttempts = 0;
    this.quizCorrect = 0;
    this.completedSteps = 0;
    this.quizAttemptsByStep.clear();
  }

  /**
   * Report a one-shot event, or a physical cockpit press as
   * `note('cockpit:<id>')` (any cockpit spelling; see noteControl).
   */
  note(e: TutorialEvent | `cockpit:${string}`): void {
    if (e.startsWith('cockpit:')) {
      this.noteControl(e.slice('cockpit:'.length));
      return;
    }
    this.seen.add(e as TutorialEvent);
  }

  /** Report a physical cockpit control press (canonical id or alias). */
  noteControl(rawId: string): void {
    const id = normalizeCockpitControlId(rawId);
    if (!id) return;
    this.controlsSeen.add(id);
    const step = this.steps[this.index];
    if (step?.highlightControl && step.highlightControl !== id) {
      this.wrongControl = id;
      this.errors++;
    } else if (step?.highlightControl === id) {
      this.wrongControl = null;
    }
  }

  setFlag(flag: TutorialFlag, on: boolean): void {
    if (on) this.flags.add(flag);
    else this.flags.delete(flag);
  }

  setWaypoint(wp: { x: number; z: number } | null): void {
    this.waypoint = wp;
  }

  setLockState(lock: LockState | null): void {
    this.lock = lock;
  }

  setIlsState(ils: IlsState | null): void {
    this.ils = ils;
  }

  setAutolandBlockers(blockers: readonly string[]): void {
    this.autolandBlockers = blockers;
  }

  private context(s: AircraftSnapshot): TutorialContext {
    return {
      s, seen: this.seen, flags: this.flags, waypoint: this.waypoint,
      lock: this.lock, ils: this.ils, autolandBlockers: this.autolandBlockers,
      controls: this.controlsSeen,
    };
  }

  private advance(completed = true): void {
    if (completed && this.index < this.steps.length) this.completedSteps++;
    this.index++;
    this.held = 0;
    this.seen = new Set();
    this.controlsSeen = new Set();
    this.feedback = null;
    this.wrongControl = null;
    this.stepStartedAt = this.now;
  }

  acknowledge(): void {
    if (this.steps[this.index]?.kind === 'read') this.advance();
  }

  /** The quiz for the current step, regenerated per seed/attempt if randomised. */
  private currentQuiz(): TutorialQuiz | null {
    const step = this.steps[this.index];
    if (!step?.quiz) return null;
    if (!step.quizTopic) return step.quiz;
    const attempt = this.attemptBase + (this.quizAttemptsByStep.get(step.id) ?? 0);
    return generateTutorialQuiz(step.quizTopic, this.seed, attempt);
  }

  /** Answer the current quiz; advances on a correct answer. */
  answerQuiz(value: number): { correct: boolean; feedback: string } {
    const step = this.steps[this.index];
    const q = this.currentQuiz();
    if (!step || !q) return { correct: false, feedback: '' };
    this.quizAttempts++;
    const correct = q.choices
      ? value === q.answer
      : answerWithin(value, q.answer, q.tolerance ?? 0.08);
    const working = q.workedExample?.length
      ? `算式：${q.workedExample.join('；')}`
      : q.explain;
    if (correct) {
      this.quizCorrect++;
      this.feedback = `✓ 正確。${q.explain}`;
      const feedback = this.feedback;
      this.advance();
      this.feedback = feedback; // keep the explanation visible on the next step briefly
      return { correct, feedback };
    }
    this.errors++;
    if (step.quizTopic) {
      // Next attempt gets fresh parameters; the working above is the lesson.
      this.quizAttemptsByStep.set(step.id, (this.quizAttemptsByStep.get(step.id) ?? 0) + 1);
    }
    const answerText = q.choices
      ? `正確答案是「${q.choices[q.answer]}」`
      : `正確答案約 ${Math.round(q.answer * 10) / 10}${q.unit ? ` ${q.unit}` : ''}`;
    this.feedback = `✗ 不對。${answerText}。${working}${step.quizTopic ? ' 已換一組參數，用同一公式再算一次。' : ''}`;
    return { correct, feedback: this.feedback };
  }

  skip(): void {
    if (this.index < this.steps.length) {
      this.skips++;
      this.advance(false);
    }
  }

  /** Jump to a step by id (chapter page / review); returns false if unknown. */
  jumpTo(stepId: string): boolean {
    const i = this.steps.findIndex((s) => s.id === stepId);
    if (i < 0) return false;
    this.index = i;
    this.held = 0;
    this.seen = new Set();
    this.controlsSeen = new Set();
    this.feedback = null;
    this.wrongControl = null;
    this.stepStartedAt = this.now;
    return true;
  }

  private stats(): TutorialStats {
    const elapsedSeconds = this.startedAt === null ? 0 : Math.max(0, this.now - this.startedAt);
    // Simple transparent scoring: errors and instability cost most, then
    // skips, then taking far longer than ~45 s/step.
    const expected = Math.max(60, this.steps.length * 45);
    const timePenalty = elapsedSeconds > expected
      ? Math.min(15, ((elapsedSeconds - expected) / expected) * 15)
      : 0;
    const score = Math.max(0, Math.min(100, Math.round(
      100
      - Math.min(40, this.errors * 4)
      - Math.min(20, this.interruptions * 2)
      - Math.min(25, this.skips * 5)
      - timePenalty,
    )));
    const grade: TutorialStats['grade'] = score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 70 ? 'B' : score >= 60 ? 'C' : 'D';
    return {
      elapsedSeconds,
      stepElapsedSeconds: Math.max(0, this.now - this.stepStartedAt),
      errors: this.errors,
      interruptions: this.interruptions,
      skips: this.skips,
      quizAttempts: this.quizAttempts,
      quizCorrect: this.quizCorrect,
      completedSteps: this.completedSteps,
      score,
      grade,
    };
  }

  private debrief(stats: TutorialStats): readonly string[] {
    const mins = Math.floor(stats.elapsedSeconds / 60);
    const secs = Math.round(stats.elapsedSeconds % 60);
    const advice = stats.errors > 3
      ? '錯誤偏多：重看答錯／按錯的步驟，唸出檢查表再操作。'
      : stats.interruptions > 3
        ? '穩定中斷偏多：修正量放小，條件成立後保持姿態不要大動作。'
        : stats.skips > 0
          ? '有跳步：回教學頁用「跳到指定步驟」補完跳過的檢查點。'
          : '表現穩定：可以進下一課，或自由飛行複習。';
    return [
      `評級 ${stats.grade}（${stats.score} 分）· 用時 ${mins} 分 ${secs} 秒`,
      `完成 ${stats.completedSteps}/${this.steps.length} 步 · 錯誤 ${stats.errors} 次 · 穩定中斷 ${stats.interruptions} 次 · 跳步 ${stats.skips} 步`,
      `練習題答對 ${stats.quizCorrect}/${stats.quizAttempts} 次`,
      advice,
    ];
  }

  update(s: AircraftSnapshot): TutorialView {
    const dt = this.lastTime < 0 ? 0 : Math.max(0, Math.min(0.25, s.time - this.lastTime));
    this.lastTime = s.time;
    this.now = s.time;
    if (this.startedAt === null) {
      this.startedAt = s.time;
      this.stepStartedAt = s.time;
    }
    const step = this.steps[this.index];
    if (step && step.kind !== 'read' && step.kind !== 'quiz' && !s.crashed) {
      if (step.test(this.context(s))) {
        this.held += dt;
        if (this.held >= step.hold) this.advance();
      } else {
        if (this.held > 0.2) {
          this.interruptions++;
          this.interruptedAt = this.now;
        }
        this.held = 0;
      }
    }
    const cur = this.steps[this.index];
    const reading = cur?.kind === 'read' || cur?.kind === 'quiz';
    const expectsWarning = cur?.id === 'terrain' || cur?.id === 'stall-warning' || cur?.id === 'aoa';
    let caution: string | null = null;
    if (cur && !reading && !expectsWarning && !s.crashed && (s.warnMask & 1) !== 0) caution = '注意：PULL UP！先拉起來，再繼續練習。';
    else if (cur && !reading && !expectsWarning && s.altitude < 600 && s.airspeed > 40 && !s.landed) caution = '高度偏低，先拉高再繼續。';
    const doneHint = '本課完成！你可以繼續自由飛行、按 R 重新開始，或回教學頁挑下一課。';
    const stats = this.stats();
    const done = !cur;
    let correction: string | null = null;
    if (cur && !reading && !s.crashed) {
      if (this.wrongControl && cur.highlightControl) {
        correction = `你按的是 ${this.wrongControl}，這一步要按 ${cur.highlightControl}：準星對準高亮按鈕按 E／點擊（觸控點按）`;
      } else if (this.now - this.interruptedAt < 3 && cur.mistakes?.length) {
        correction = `穩定中斷，計時已重置。常見錯誤：${cur.mistakes[0]}`;
      } else {
        correction = cur.correction?.(this.context(s)) ?? null;
      }
    }
    return {
      index: this.index,
      total: this.steps.length,
      title: cur?.title ?? '完成',
      hint: cur?.hint ?? doneHint,
      touchHint: cur?.touchHint ?? cur?.hint ?? doneHint,
      gamepadHint: cur?.gamepadHint ?? cur?.hint ?? doneHint,
      body: cur?.body ?? [],
      touchBody: cur?.touchBody ?? cur?.body ?? [],
      kind: cur?.kind ?? 'action',
      quiz: this.currentQuiz(),
      calculator: cur?.calculator ?? null,
      feedback: this.feedback,
      correction,
      done,
      progress: cur ? (reading ? 0 : cur.hold > 0 ? Math.min(1, this.held / cur.hold) : 0) : 1,
      wantsAutopilot: reading,
      caution,
      stepId: cur?.id ?? null,
      objective: cur?.objective ?? doneHint,
      why: cur?.why ?? '',
      procedure: cur?.procedure ?? [],
      success: cur?.success ?? '',
      mistakes: cur?.mistakes ?? [],
      highlightControl: cur?.highlightControl ?? null,
      holdSeconds: cur?.holdSeconds ?? cur?.hold ?? 0,
      heldSeconds: this.held,
      stats,
      score: stats.score,
      grade: stats.grade,
      debrief: done ? this.debrief(stats) : null,
    };
  }
}
