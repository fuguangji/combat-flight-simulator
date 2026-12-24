import {
  MISSION_FAILURE_TEXT,
  type MissionFailureReason,
  type MissionObjective,
  type MissionObjectiveProgress,
  type MissionObservation,
  type MissionSpawn,
} from './missions';
import { CARRIERS, RUNWAYS } from '../world/sites';
import { sampleTerrain } from '../terrain/procedural';

/**
 * Play-setup page logic (遊玩前設定頁).
 *
 * Pressing 遊玩 / TAKEOFF lands here first: the player picks a goal —
 * 純粹飛行 (no hostiles), 自由戰鬥 (enemy waves), 護送, 轟炸/對地, or
 * 自訂任務 (every parameter open) — then presses 開始飛行.
 *
 * This module is deliberately wiring-agnostic, mirroring missions.ts:
 *  - pure config type + presets + localStorage persistence,
 *  - `buildPlaySetupPlan` turns a config into the same MissionSpawn /
 *    MissionObjective shapes the campaign uses, so the combat layer can
 *    generate contacts with its existing mission-spawn path,
 *  - `evaluatePlaySetup` is the settlement state machine (same precedence
 *    as evaluateMission),
 *  - `resolveStartPose` gives the physics-reset pose for airport /
 *    carrier / airborne starts,
 *  - `renderPlaySetup` builds the DOM page (class names only; CSS lives
 *    in style.css, owned by the coordinator).
 *
 * Coordinator wiring (main.ts / arcadeProjectiles.ts — not done here):
 *  1. main.ts: 遊玩 button opens a subpage hosting renderPlaySetup;
 *     onStart(config) → publishPlaySetup(config) (dataset.playSetup /
 *     dataset.playMode, the same channel as dataset.loadout / mission),
 *     activeMission = null, then the existing startFlight()/beginFlight()
 *     flow, with beginFlight using resolveStartPose(config, …) instead of
 *     the hardcoded friendly-runway pose.
 *  2. arcadeProjectiles.ts: on flight start / first snapshot, if
 *     readPlaySetupDataset(document.body.dataset) returns a config, build
 *     the plan and generate wave-0 spawns exactly like
 *     spawnMissionContacts (resetEmpty + addContact + missionSpawnById),
 *     generate wave N+1 hostile air spawns when wave N is destroyed,
 *     publish cfs:combat-state with missionId 'play-setup', use
 *     plan.hostileFirstLaunchSec / hostileLaunchIntervalFactor for the
 *     hostile launch timer, and skip ammo/cannon decrement when
 *     plan.infiniteWeapons. Play-setup contacts are finite (no AI
 *     respawn), like campaign missions.
 *  3. main.ts settlement: feed cfs:combat-state contacts into
 *     evaluatePlaySetup each frame (same observation shape as missions);
 *     free-flight has no win condition — landing/crash just ends it.
 *
 * Fields intentionally NOT offered (no architecture behind them yet):
 * timeOfDay / weather (sky is a fixed shader, no day-night or weather
 * system) and infiniteFuel (fuel is owned by the WASM physics state;
 * would need a physics-side flag). infiniteWeapons IS offered because
 * ammo/cannon counts live in arcadeProjectiles/simulation and the
 * coordinator only has to skip the decrement.
 */

export type PlayMode = 'free-flight' | 'combat' | 'escort' | 'strike' | 'custom';
export type PlayDifficulty = 'easy' | 'normal' | 'hard';
export type PlayStartLocation = 'airport' | 'carrier' | 'air';

export interface PlaySetupConfig {
  mode: PlayMode;
  /** Hostile aircraft per wave (0 = none; forced off in free-flight). */
  enemyCount: number;
  /** Number of hostile air waves. */
  waves: number;
  difficulty: PlayDifficulty;
  /** Friendly formation wingmen. */
  wingmen: number;
  /** Hostile ground sites to destroy. */
  groundTargets: number;
  /** Escort a friendly transport (escort mode always; custom optional). */
  escort: boolean;
  startLocation: PlayStartLocation;
  /** Missiles/cannon never deplete (coordinator skips the decrement). */
  infiniteWeapons: boolean;
}

export const PLAY_SETUP_STORAGE_KEY = 'cfs.playSetup.v1';
/** Synthetic id used on the cfs:combat-state channel for play-setup runs. */
export const PLAY_SETUP_RUN_ID = 'play-setup';

export const PLAY_SETUP_LIMITS = {
  enemyCount: { min: 0, max: 8 },
  waves: { min: 1, max: 5 },
  wingmen: { min: 0, max: 3 },
  groundTargets: { min: 0, max: 8 },
} as const;

export const DEFAULT_PLAY_SETUP: PlaySetupConfig = {
  mode: 'combat',
  enemyCount: 3,
  waves: 2,
  difficulty: 'normal',
  wingmen: 1,
  groundTargets: 0,
  escort: false,
  startLocation: 'airport',
  infiniteWeapons: false,
};

type NumericField = 'enemyCount' | 'waves' | 'wingmen' | 'groundTargets';

export interface PlayModeDefinition {
  id: PlayMode;
  label: string;
  en: string;
  summary: string;
  /** Objective line shown on the setup page and in-flight panel. */
  objectiveText: string;
  /** Win / settlement condition line. */
  winText: string;
  /** Numeric parameters the preset sets (start/difficulty/infinite kept). */
  preset: Pick<PlaySetupConfig, NumericField | 'escort'>;
  /** Numeric fields editable in this mode (others show preset, disabled). */
  editable: readonly NumericField[];
  /** Whether the escort toggle is editable (custom only). */
  escortEditable: boolean;
}

export const PLAY_MODES: readonly PlayModeDefinition[] = [
  {
    id: 'free-flight',
    label: '純粹飛行',
    en: 'FREE FLIGHT',
    summary: '沒有敵機、沒有目標，單純享受飛行與起降練習。',
    objectiveText: '自由飛行：無敵機、無任務目標。',
    winText: '無勝負條件；降落或墜毀即結束本次飛行。',
    preset: { enemyCount: 0, waves: 1, wingmen: 0, groundTargets: 0, escort: false },
    editable: ['wingmen'],
    escortEditable: false,
  },
  {
    id: 'combat',
    label: '自由戰鬥',
    en: 'AIR COMBAT',
    summary: '敵機分波次來襲，擊落全部敵機獲勝。',
    objectiveText: '擊落全部來襲敵機（含後續波次）。',
    winText: '全部敵機擊落即勝利；本機墜毀或超時則失敗。',
    preset: { enemyCount: 3, waves: 2, wingmen: 1, groundTargets: 0, escort: false },
    editable: ['enemyCount', 'waves', 'wingmen'],
    escortEditable: false,
  },
  {
    id: 'escort',
    label: '護送',
    en: 'ESCORT',
    summary: '護送補給機抵達會合點，攔截機的目標是它，不是你。',
    objectiveText: '保護補給機抵達會合點。',
    winText: '補給機活著抵達即勝利；補給機或本機被擊落、超時則失敗。',
    preset: { enemyCount: 3, waves: 1, wingmen: 1, groundTargets: 0, escort: true },
    editable: ['enemyCount', 'wingmen'],
    escortEditable: false,
  },
  {
    id: 'strike',
    label: '轟炸／對地',
    en: 'STRIKE',
    summary: '摧毀地面雷達與防空站點，空中巡邏機只是干擾。',
    objectiveText: '摧毀全部地面目標。',
    winText: '地面目標全數摧毀即勝利；本機墜毀或超時則失敗。',
    preset: { enemyCount: 2, waves: 1, wingmen: 1, groundTargets: 4, escort: false },
    editable: ['groundTargets', 'enemyCount', 'wingmen'],
    escortEditable: false,
  },
  {
    id: 'custom',
    label: '自訂任務',
    en: 'CUSTOM',
    summary: '敵機、波次、僚機、地面目標與護送全部自己設定。',
    objectiveText: '依自訂參數生成的目標（擊落敵機／摧毀地面目標／護送）。',
    winText: '全部目標達成即勝利；本機墜毀、護送對象被擊落或超時則失敗。',
    preset: { enemyCount: 3, waves: 1, wingmen: 1, groundTargets: 2, escort: false },
    editable: ['enemyCount', 'waves', 'wingmen', 'groundTargets'],
    escortEditable: true,
  },
];

export const playModeDefinition = (mode: PlayMode): PlayModeDefinition =>
  PLAY_MODES.find((definition) => definition.id === mode) ?? PLAY_MODES[1];

export const PLAY_DIFFICULTY_LABELS: Readonly<Record<PlayDifficulty, string>> = {
  easy: '簡單',
  normal: '普通',
  hard: '困難',
};

export const PLAY_START_LABELS: Readonly<Record<PlayStartLocation, string>> = {
  airport: '機場跑道起飛',
  carrier: '航空母艦甲板起飛',
  air: '空中開始（已在飛行）',
};

/** Apply a mode preset, keeping difficulty / start / infinite-weapons. */
export function presetForMode(mode: PlayMode, current: PlaySetupConfig): PlaySetupConfig {
  return normalizePlaySetup({
    ...current,
    mode,
    ...playModeDefinition(mode).preset,
  });
}

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;

/** Coerce anything (stored JSON, partial UI state) into a valid config. */
export function normalizePlaySetup(input: unknown): PlaySetupConfig {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const d = DEFAULT_PLAY_SETUP;
  return {
    mode: oneOf(o.mode, PLAY_MODES.map((m) => m.id), d.mode),
    enemyCount: clampInt(o.enemyCount, PLAY_SETUP_LIMITS.enemyCount.min,
      PLAY_SETUP_LIMITS.enemyCount.max, d.enemyCount),
    waves: clampInt(o.waves, PLAY_SETUP_LIMITS.waves.min,
      PLAY_SETUP_LIMITS.waves.max, d.waves),
    difficulty: oneOf(o.difficulty, ['easy', 'normal', 'hard'] as const, d.difficulty),
    wingmen: clampInt(o.wingmen, PLAY_SETUP_LIMITS.wingmen.min,
      PLAY_SETUP_LIMITS.wingmen.max, d.wingmen),
    groundTargets: clampInt(o.groundTargets, PLAY_SETUP_LIMITS.groundTargets.min,
      PLAY_SETUP_LIMITS.groundTargets.max, d.groundTargets),
    escort: typeof o.escort === 'boolean' ? o.escort : d.escort,
    startLocation: oneOf(o.startLocation, ['airport', 'carrier', 'air'] as const, d.startLocation),
    infiniteWeapons: typeof o.infiniteWeapons === 'boolean' ? o.infiniteWeapons : d.infiniteWeapons,
  };
}

// ---------------------------------------------------------------------------
// Persistence (localStorage; corrupt saves fall back to defaults)
// ---------------------------------------------------------------------------

export interface PlaySetupStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultStorage = (): PlaySetupStorage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

export function parsePlaySetup(raw: string | null | undefined): PlaySetupConfig {
  if (!raw) return { ...DEFAULT_PLAY_SETUP };
  try {
    return normalizePlaySetup(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PLAY_SETUP };
  }
}

export const serializePlaySetup = (config: PlaySetupConfig): string =>
  JSON.stringify(normalizePlaySetup(config));

export function loadPlaySetup(storage: PlaySetupStorage | null = defaultStorage()): PlaySetupConfig {
  try {
    return parsePlaySetup(storage?.getItem(PLAY_SETUP_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_PLAY_SETUP };
  }
}

export function savePlaySetup(
  config: PlaySetupConfig,
  storage: PlaySetupStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(PLAY_SETUP_STORAGE_KEY, serializePlaySetup(config));
  } catch {
    /* storage optional */
  }
}

/**
 * Publish the chosen config on the dataset channel the combat layer reads
 * (same pattern as dataset.loadout / dataset.mission). Pass ''-clearing by
 * deleting the keys when a campaign mission or tutorial starts instead.
 */
export function publishPlaySetup(
  config: PlaySetupConfig,
  dataset: DOMStringMap = document.body.dataset,
): void {
  const normalized = normalizePlaySetup(config);
  dataset.playSetup = serializePlaySetup(normalized);
  dataset.playMode = normalized.mode;
}

/** Read a published config back; null when no play-setup run is active. */
export function readPlaySetupDataset(
  dataset: Partial<Pick<DOMStringMap, 'playSetup'>>,
): PlaySetupConfig | null {
  return dataset.playSetup ? parsePlaySetup(dataset.playSetup) : null;
}

// ---------------------------------------------------------------------------
// Spawn plan / objectives (pure; same shapes as campaign missions)
// ---------------------------------------------------------------------------

export interface PlaySetupPlan {
  mode: PlayMode;
  title: string;
  objectiveText: string;
  winText: string;
  /** False only for free-flight (nothing to win; landing/crash ends it). */
  hasWinCondition: boolean;
  spawns: MissionSpawn[];
  objectives: MissionObjective[];
  /** Null = no time limit (free-flight and custom). */
  timeLimitSec: number | null;
  /** Seconds before the first hostile missile launch (takeoff grace). */
  hostileFirstLaunchSec: number;
  /** Multiplier on the combat layer's hostile launch interval. */
  hostileLaunchIntervalFactor: number;
  infiniteWeapons: boolean;
  startLocation: PlayStartLocation;
  totalHostileAir: number;
  totalGroundTargets: number;
}

/** Enemy airframe pools per difficulty (keys exist in the registry). */
const ENEMY_POOLS: Readonly<Record<PlayDifficulty, readonly { key: string; name: string }[]>> = {
  easy: [
    { key: 'crotalus-21', name: 'Crotalus-21' },
    { key: 'accipiter-16', name: 'Accipiter-16' },
    { key: 'vespa-18', name: 'Vespa-18' },
  ],
  normal: [
    { key: 'accipiter-16', name: 'Accipiter-16' },
    { key: 'sirocco-8', name: 'Sirocco-8' },
    { key: 'crotalus-21', name: 'Crotalus-21' },
    { key: 'borealis-7', name: 'Borealis-7' },
  ],
  hard: [
    { key: 'aquila-22', name: 'Aquila-22' },
    { key: 'sirocco-8', name: 'Sirocco-8' },
    { key: 'revenant-3', name: 'Revenant-3' },
    { key: 'umbra-35', name: 'Umbra-35' },
  ],
};

const GROUND_LABELS = ['雷達站點', '防空站點', '炮台陣地', '雷達站點'] as const;
const GROUND_HEALTH: Readonly<Record<PlayDifficulty, number>> = { easy: 3, normal: 4, hard: 6 };
const HOSTILE_FIRST_LAUNCH_SEC: Readonly<Record<PlayDifficulty, number>> = {
  easy: 40, normal: 32, hard: 24,
};
const HOSTILE_INTERVAL_FACTOR: Readonly<Record<PlayDifficulty, number>> = {
  easy: 1.4, normal: 1, hard: 0.65,
};

/** Deterministic lateral offsets so formations spread instead of stacking. */
const spreadAcross = (index: number, count: number, spacingM: number): number =>
  (index - (count - 1) / 2) * spacingM;

export function buildPlaySetupPlan(
  rawConfig: PlaySetupConfig,
  options: { playerAircraftKey?: string; playerAircraftName?: string } = {},
): PlaySetupPlan {
  const config = normalizePlaySetup(rawConfig);
  const definition = playModeDefinition(config.mode);
  const freeFlight = config.mode === 'free-flight';
  const escort = !freeFlight && (config.mode === 'escort' || config.escort);
  const enemyPerWave = freeFlight ? 0 : config.enemyCount;
  const waves = enemyPerWave > 0 ? config.waves : 0;
  const groundCount = freeFlight ? 0 : config.groundTargets;
  const pool = ENEMY_POOLS[config.difficulty];

  const spawns: MissionSpawn[] = [];

  if (escort) {
    spawns.push({
      id: 'PS-ESCORT', kind: 'air', label: '護送對象 · Bastion-99 補給機',
      faction: 'friendly', aircraftKey: 'bastion-99',
      aheadM: 3200, acrossM: -500, altitudeM: 2400, headingDeg: 0,
      behavior: 'route',
      routeDestination: { aheadM: 17500, acrossM: 1200, altitudeM: 2400 },
      wave: 0,
    });
  }

  for (let i = 0; i < config.wingmen; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const rank = Math.floor(i / 2) + 1;
    spawns.push({
      id: `PS-W${i + 1}`, kind: 'air',
      label: `僚機 · ${options.playerAircraftName ?? 'Wingman'}`,
      faction: 'friendly',
      aircraftKey: options.playerAircraftKey ?? 'vespa-18',
      aheadM: 600, acrossM: side * rank * 700, altitudeM: 2200, headingDeg: 0,
      behavior: 'formation', wave: 0,
    });
  }

  const hostileAirIds: string[] = [];
  for (let wave = 0; wave < waves; wave++) {
    for (let i = 0; i < enemyPerWave; i++) {
      const enemy = pool[(wave * enemyPerWave + i) % pool.length];
      const id = `PS-E${wave + 1}-${i + 1}`;
      hostileAirIds.push(id);
      spawns.push({
        id, kind: 'air', label: `敵機 · ${enemy.name}`, faction: 'hostile',
        aircraftKey: enemy.key,
        aheadM: 7000 + wave * 2500 + i * 900,
        acrossM: spreadAcross(i, enemyPerWave, 1600) + (wave % 2 === 0 ? 0 : 800),
        altitudeM: 2600 + ((wave + i) % 3) * 400,
        headingDeg: 180,
        // Strike patrols loiter over the sites; everyone else intercepts
        // (the escort when there is one, else the player).
        behavior: config.mode === 'strike' && !escort ? 'cruise' : 'intercept',
        interceptTargetId: escort ? 'PS-ESCORT' : undefined,
        wave,
      });
    }
  }

  const groundIds: string[] = [];
  for (let i = 0; i < groundCount; i++) {
    const id = `PS-G${i + 1}`;
    groundIds.push(id);
    spawns.push({
      id, kind: 'ground',
      label: `${GROUND_LABELS[i % GROUND_LABELS.length]} · 目標 ${i + 1}`,
      faction: 'hostile',
      aheadM: 5200 + i * 1400,
      acrossM: spreadAcross(i, groundCount, 1800),
      altitudeM: 0, headingDeg: 0,
      health: GROUND_HEALTH[config.difficulty],
      behavior: 'cruise', wave: 0,
    });
  }

  const objectives: MissionObjective[] = [];
  if (escort) {
    objectives.push({
      kind: 'escort', label: '護送補給機抵達會合點',
      escortId: 'PS-ESCORT', arrivalRadiusM: 1200,
    });
  }
  // Strike patrols and escort interceptors are obstacles, not objectives:
  // strike wins on ground targets alone, escort on arrival alone (the
  // mode's winText promises exactly that; custom keeps the combination).
  if (hostileAirIds.length > 0 && config.mode !== 'strike' && config.mode !== 'escort') {
    objectives.push({
      kind: 'destroy-air',
      label: waves > 1 ? `擊落敵機（${waves} 波次）` : '擊落敵機',
      targetIds: hostileAirIds,
    });
  }
  if (groundIds.length > 0) {
    objectives.push({ kind: 'destroy-ground', label: '摧毀地面目標', targetIds: groundIds });
  }

  // Zeroed-out counts (combat with 0 enemies, strike with 0 ground
  // targets, custom with nothing) leave no objectives: say so and drop
  // the time limit instead of promising a win condition that can never
  // settle (hasWinCondition is already false in that case).
  const noObjectives = objectives.length === 0 && !freeFlight;
  const timeLimitSec = freeFlight || config.mode === 'custom' || noObjectives
    ? null
    : config.mode === 'escort'
      ? 600
      : 300 + hostileAirIds.length * 60 + groundIds.length * 60;

  const objectiveText = noObjectives
    ? '無任務目標（數量調為 0）：同純粹飛行，自由飛行與起降練習。'
    : objectives.length === 0
      ? definition.objectiveText
      : objectives.map((objective) => objective.kind === 'escort'
        ? objective.label
        : `${objective.label} × ${objective.targetIds.length}`).join('；') + '。';

  return {
    mode: config.mode,
    title: definition.label,
    objectiveText,
    winText: noObjectives
      ? '無勝負條件；降落或墜毀即結束本次飛行。'
      : definition.winText,
    hasWinCondition: objectives.length > 0,
    spawns,
    objectives,
    timeLimitSec,
    hostileFirstLaunchSec: HOSTILE_FIRST_LAUNCH_SEC[config.difficulty],
    hostileLaunchIntervalFactor: HOSTILE_INTERVAL_FACTOR[config.difficulty],
    infiniteWeapons: config.infiniteWeapons,
    startLocation: config.startLocation,
    totalHostileAir: hostileAirIds.length,
    totalGroundTargets: groundIds.length,
  };
}

// ---------------------------------------------------------------------------
// Settlement state machine (pure; same precedence as evaluateMission)
// ---------------------------------------------------------------------------

export type PlaySetupPhase = 'running' | 'succeeded' | 'failed';

export interface PlaySetupState {
  phase: PlaySetupPhase;
  failureReason: MissionFailureReason | null;
  objectives: MissionObjectiveProgress[];
  elapsedSec: number;
}

export function initialPlaySetupState(plan: PlaySetupPlan): PlaySetupState {
  return {
    phase: 'running',
    failureReason: null,
    objectives: plan.objectives.map((objective) => ({
      label: objective.label,
      kind: objective.kind,
      done: 0,
      total: objective.kind === 'escort' ? 1 : objective.targetIds.length,
      complete: false,
    })),
    elapsedSec: 0,
  };
}

/**
 * Advance one observation. Precedence mirrors evaluateMission: terminal
 * states stick; player down fails even on a same-tick completion; escort
 * down fails; all objectives complete succeeds; exceeding the limit
 * fails. A plan with no objectives (free-flight / empty custom) never
 * succeeds — player down simply ends it as 'failed'/player-down, and the
 * coordinator should show the plain landing/crash card instead of a
 * mission settlement.
 */
export function evaluatePlaySetup(
  plan: PlaySetupPlan,
  previous: PlaySetupState,
  observation: MissionObservation,
): PlaySetupState {
  if (previous.phase !== 'running') return previous;
  const destroyed = observation.destroyedIds instanceof Set
    ? observation.destroyedIds
    : new Set(observation.destroyedIds);
  const objectives = plan.objectives.map((objective, index): MissionObjectiveProgress => {
    const before = previous.objectives[index];
    if (objective.kind === 'escort') {
      const arrived = before.complete
        || (observation.escortDistanceM !== null
          && observation.escortDistanceM <= objective.arrivalRadiusM);
      return {
        label: objective.label, kind: objective.kind,
        done: arrived ? 1 : 0, total: 1, complete: arrived,
      };
    }
    const done = objective.targetIds.filter((id) => destroyed.has(id)).length;
    return {
      label: objective.label, kind: objective.kind,
      done, total: objective.targetIds.length,
      complete: done >= objective.targetIds.length,
    };
  });
  const base: PlaySetupState = {
    phase: 'running', failureReason: null, objectives, elapsedSec: observation.elapsedSec,
  };
  const hasEscort = plan.objectives.some((objective) => objective.kind === 'escort');
  if (observation.playerDown) {
    return { ...base, phase: 'failed', failureReason: 'player-down' };
  }
  if (hasEscort && !observation.escortAlive) {
    return { ...base, phase: 'failed', failureReason: 'escort-down' };
  }
  if (objectives.length > 0 && objectives.every((objective) => objective.complete)) {
    return { ...base, phase: 'succeeded' };
  }
  if (plan.timeLimitSec !== null && observation.elapsedSec > plan.timeLimitSec) {
    return { ...base, phase: 'failed', failureReason: 'timeout' };
  }
  return base;
}

export const PLAY_SETUP_FAILURE_TEXT = MISSION_FAILURE_TEXT;

// ---------------------------------------------------------------------------
// Start pose (airport replicates main.ts beginFlight exactly)
// ---------------------------------------------------------------------------

export interface PlayStartPose {
  location: PlayStartLocation;
  /** World position for physics.reset initialState. */
  position: [number, number, number];
  /** World velocity (north = -Z); zero on runway/deck, flying speed in air. */
  velocity: [number, number, number];
  headingDeg: 0;
  gearDown: boolean;
  /** Ground/deck level for physics.reset groundLevel. */
  groundLevel: number;
  /** Suggested initial throttle 0..1 (deck/air starts need power at once). */
  throttle: number;
}

export function resolveStartPose(
  config: PlaySetupConfig,
  options: { aircraftStartSpeedMps?: number; aircraftStartAltitudeM?: number } = {},
): PlayStartPose {
  const { startLocation } = normalizePlaySetup(config);
  if (startLocation === 'carrier') {
    const carrier = CARRIERS.find((item) => item.faction === 'friendly') ?? CARRIERS[0];
    return {
      location: 'carrier',
      // Stern end of the deck, northbound; initial speed stands in for the
      // catapult stroke the short deck (halfLen 190 m) cannot provide.
      position: [carrier.cx, carrier.deckY, carrier.cz + carrier.halfLen - 40],
      velocity: [0, 0, -55],
      headingDeg: 0,
      gearDown: true,
      groundLevel: carrier.deckY,
      throttle: 1,
    };
  }
  const runway = RUNWAYS.find((item) => item.faction === 'friendly') ?? RUNWAYS[0];
  const runwayZ = runway.cz + runway.halfLen - 120;
  const groundLevel = sampleTerrain(runway.cx, runwayZ).height;
  if (startLocation === 'air') {
    const altitude = Math.max(
      options.aircraftStartAltitudeM ?? 2500, groundLevel + 1800);
    const speed = options.aircraftStartSpeedMps ?? 170;
    return {
      location: 'air',
      position: [runway.cx, altitude, runwayZ],
      velocity: [0, 0, -speed],
      headingDeg: 0,
      gearDown: false,
      groundLevel,
      throttle: 0.7,
    };
  }
  return {
    location: 'airport',
    position: [runway.cx, groundLevel, runwayZ],
    velocity: [0, 0, 0],
    headingDeg: 0,
    gearDown: true,
    groundLevel,
    throttle: 0,
  };
}

// ---------------------------------------------------------------------------
// DOM page (class names only — coordinator owns style.css)
// ---------------------------------------------------------------------------

export interface PlaySetupCallbacks {
  /** 開始飛行 pressed with the final (already persisted) config. */
  onStart: (config: PlaySetupConfig) => void;
  /** Any change, after persistence (e.g. to refresh a home summary). */
  onChange?: (config: PlaySetupConfig) => void;
  /** 返回 pressed; the back button only renders when provided. */
  onBack?: () => void;
}

export interface PlaySetupHandle {
  getConfig: () => PlaySetupConfig;
  setConfig: (config: PlaySetupConfig) => void;
}

const NUMERIC_FIELDS: readonly { key: NumericField; label: string; hint: string }[] = [
  { key: 'enemyCount', label: '每波敵機數量', hint: '架' },
  { key: 'waves', label: '敵機波次', hint: '波' },
  { key: 'wingmen', label: '僚機數量', hint: '架' },
  { key: 'groundTargets', label: '地面目標數量', hint: '座' },
];

/**
 * Build the setup page inside `container` (replacing its children).
 * Every change persists to localStorage immediately, so reopening the
 * page — or the next visit — restores the last setup. Mode cards apply
 * the mode preset; numeric fields outside the mode's editable set are
 * shown disabled with their preset values.
 *
 * Class names for style.css: play-setup, play-setup-modes,
 * play-setup-mode (+ .is-selected), play-setup-mode-label,
 * play-setup-mode-en, play-setup-mode-summary, play-setup-objective,
 * play-setup-win, play-setup-form, play-setup-field,
 * play-setup-field-label, play-setup-number, play-setup-select,
 * play-setup-check, play-setup-actions, play-setup-start,
 * play-setup-back. (Start/back also carry the existing primary/ghost
 * button classes.)
 */
export function renderPlaySetup(
  container: HTMLElement,
  callbacks: PlaySetupCallbacks,
  initial: PlaySetupConfig = loadPlaySetup(),
): PlaySetupHandle {
  let config = normalizePlaySetup(initial);
  const doc = container.ownerDocument;

  const root = doc.createElement('div');
  root.className = 'play-setup';

  const modesEl = doc.createElement('div');
  modesEl.className = 'play-setup-modes';
  modesEl.setAttribute('role', 'radiogroup');
  modesEl.setAttribute('aria-label', '遊玩模式');
  const modeButtons = new Map<PlayMode, HTMLButtonElement>();
  for (const definition of PLAY_MODES) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'play-setup-mode';
    button.dataset.mode = definition.id;
    button.setAttribute('role', 'radio');
    const label = doc.createElement('span');
    label.className = 'play-setup-mode-label';
    label.textContent = definition.label;
    const en = doc.createElement('span');
    en.className = 'play-setup-mode-en';
    en.textContent = definition.en;
    const summary = doc.createElement('span');
    summary.className = 'play-setup-mode-summary';
    summary.textContent = definition.summary;
    button.append(label, en, summary);
    button.addEventListener('click', () => update(presetForMode(definition.id, config)));
    modeButtons.set(definition.id, button);
    modesEl.append(button);
  }

  const objectiveEl = doc.createElement('p');
  objectiveEl.className = 'play-setup-objective';
  const winEl = doc.createElement('p');
  winEl.className = 'play-setup-win';

  const form = doc.createElement('div');
  form.className = 'play-setup-form';

  const numberInputs = new Map<NumericField, HTMLInputElement>();
  for (const field of NUMERIC_FIELDS) {
    const wrap = doc.createElement('label');
    wrap.className = 'play-setup-field';
    const label = doc.createElement('span');
    label.className = 'play-setup-field-label';
    label.textContent = `${field.label}（${field.hint}）`;
    const input = doc.createElement('input');
    input.type = 'number';
    input.className = 'play-setup-number';
    input.dataset.field = field.key;
    input.min = String(PLAY_SETUP_LIMITS[field.key].min);
    input.max = String(PLAY_SETUP_LIMITS[field.key].max);
    input.step = '1';
    input.addEventListener('change', () => {
      update({ ...config, [field.key]: Number(input.value) });
    });
    numberInputs.set(field.key, input);
    wrap.append(label, input);
    form.append(wrap);
  }

  const selectField = <T extends string>(
    labelText: string,
    options: readonly { value: T; label: string }[],
    apply: (value: T) => void,
  ): HTMLSelectElement => {
    const wrap = doc.createElement('label');
    wrap.className = 'play-setup-field';
    const label = doc.createElement('span');
    label.className = 'play-setup-field-label';
    label.textContent = labelText;
    const select = doc.createElement('select');
    select.className = 'play-setup-select';
    for (const option of options) {
      const el = doc.createElement('option');
      el.value = option.value;
      el.textContent = option.label;
      select.append(el);
    }
    select.addEventListener('change', () => apply(select.value as T));
    wrap.append(label, select);
    form.append(wrap);
    return select;
  };

  const difficultySelect = selectField<PlayDifficulty>(
    '難度',
    (Object.keys(PLAY_DIFFICULTY_LABELS) as PlayDifficulty[])
      .map((value) => ({ value, label: PLAY_DIFFICULTY_LABELS[value] })),
    (difficulty) => update({ ...config, difficulty }),
  );
  const startSelect = selectField<PlayStartLocation>(
    '起始位置',
    (Object.keys(PLAY_START_LABELS) as PlayStartLocation[])
      .map((value) => ({ value, label: PLAY_START_LABELS[value] })),
    (startLocation) => update({ ...config, startLocation }),
  );

  const checkField = (
    labelText: string,
    apply: (checked: boolean) => void,
  ): HTMLInputElement => {
    const wrap = doc.createElement('label');
    wrap.className = 'play-setup-field play-setup-check';
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.addEventListener('change', () => apply(input.checked));
    const label = doc.createElement('span');
    label.className = 'play-setup-field-label';
    label.textContent = labelText;
    wrap.append(input, label);
    form.append(wrap);
    return input;
  };

  const escortCheck = checkField('護送補給機', (escort) => update({ ...config, escort }));
  const infiniteCheck = checkField(
    '無限武器（飛彈／機炮不耗盡）',
    (infiniteWeapons) => update({ ...config, infiniteWeapons }),
  );

  const actions = doc.createElement('div');
  actions.className = 'play-setup-actions';
  if (callbacks.onBack) {
    const back = doc.createElement('button');
    back.type = 'button';
    back.className = 'ghost play-setup-back';
    back.textContent = '返回 / BACK';
    back.addEventListener('click', () => callbacks.onBack?.());
    actions.append(back);
  }
  const start = doc.createElement('button');
  start.type = 'button';
  start.className = 'primary play-setup-start';
  start.textContent = '開始飛行 / START';
  start.addEventListener('click', () => {
    savePlaySetup(config);
    callbacks.onStart({ ...config });
  });
  actions.append(start);

  root.append(modesEl, objectiveEl, winEl, form, actions);
  container.replaceChildren(root);

  const refresh = (): void => {
    const definition = playModeDefinition(config.mode);
    for (const [mode, button] of modeButtons) {
      const selected = mode === config.mode;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-checked', String(selected));
    }
    const plan = buildPlaySetupPlan(config);
    objectiveEl.textContent = `目標：${plan.objectiveText}`;
    winEl.textContent = `勝利條件：${plan.winText}`
      + (plan.timeLimitSec !== null
        ? `（時限 ${Math.round(plan.timeLimitSec / 60)} 分鐘）` : '（無時限）');
    for (const field of NUMERIC_FIELDS) {
      const input = numberInputs.get(field.key)!;
      input.value = String(config[field.key]);
      input.disabled = !definition.editable.includes(field.key);
    }
    difficultySelect.value = config.difficulty;
    startSelect.value = config.startLocation;
    escortCheck.checked = config.mode === 'escort' || config.escort;
    escortCheck.disabled = !definition.escortEditable;
    infiniteCheck.checked = config.infiniteWeapons;
  };

  const update = (next: PlaySetupConfig): void => {
    config = normalizePlaySetup(next);
    savePlaySetup(config);
    refresh();
    callbacks.onChange?.({ ...config });
  };

  refresh();
  return {
    getConfig: () => ({ ...config }),
    setConfig: (next) => update(next),
  };
}
