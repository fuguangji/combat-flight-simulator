import type { AircraftDefinition } from '../aircraft/registry';
import {
  clearedLoadout, defaultLoadout, stationsFor, storeStationProblem, summarizeLoadout,
  STORE_CATALOG, type LoadoutSelection,
} from '../aircraft/loadoutSelection';

/**
 * Campaign / mission mode (Phase C).
 *
 * This module is the single source for the story campaign: chapter and
 * mission definitions, the spawn plan each mission generates in the combat
 * layer, the pure objective state machine that decides success / failure,
 * campaign progress persistence (unlock chain), and the one-click
 * recommended loadout builder. The DOM wiring lives in main.ts; the actual
 * spawning (AI aircraft, ground sites, escort route) lives in
 * combat/arcadeProjectiles.ts, which reads the active mission id from
 * `document.body.dataset.mission` — the same dataset channel the loadout
 * page uses (`dataset.loadout`), so free flight is untouched when no
 * mission id is published.
 *
 * Story: an entirely fictional conflict over the invented 「霧海群島」
 * (Mist Sea archipelago). The player flies for the fictional
 * 「凜冬航路同盟」 against the fictional 「灰燼公約」; no real country,
 * unit or place is referenced. Airframe and missile names match the renamed
 * fleet (Crotalus-21 … Helios Keep-37, Stellarine-17 … Emberwing-54).
 */

export type MissionType = 'strike' | 'air-superiority' | 'escort';

export const MISSION_TYPE_LABELS: Readonly<Record<MissionType, string>> = {
  strike: '轟炸地面目標',
  'air-superiority': '擊落指定敵機',
  escort: '護送友機',
};

/**
 * One objective of a mission. A mission succeeds when every objective is
 * complete; most missions have one, the finale combines escort + kills.
 * `targetIds` are the spawn ids that count toward a destroy objective, so
 * optional patrol aircraft never block (or accidentally complete) a mission.
 */
export type MissionObjective =
  | { kind: 'destroy-ground'; label: string; targetIds: readonly string[] }
  | { kind: 'destroy-air'; label: string; targetIds: readonly string[] }
  | { kind: 'escort'; label: string; escortId: string; arrivalRadiusM: number };

/** How one contact is generated, relative to the player's runway start. */
export interface MissionSpawn {
  id: string;
  kind: 'air' | 'ground';
  /** Display label shown on radar / contact list, e.g. 「敵機 · Crotalus-21」. */
  label: string;
  faction: 'hostile' | 'friendly';
  /** Airframe key for air spawns (drives traits / armour / cannon fit). */
  aircraftKey?: string;
  /** Metres ahead of the runway start along the takeoff heading (north). */
  aheadM: number;
  /** Metres to the right of the takeoff heading (negative = left). */
  acrossM: number;
  /** Absolute altitude for air spawns; ground spawns sit at y = 0. */
  altitudeM: number;
  /** Compass heading at spawn, degrees (0 = north, 180 = south). */
  headingDeg: number;
  /** Ground-site hit points (air spawns use their trait armour instead). */
  health?: number;
  /**
   * AI behaviour: `cruise` orbits its spawn area, `intercept` flies at its
   * target (the escort when `interceptTargetId` is set, else the player),
   * `route` flies the escort route to `routeDestination`, `formation`
   * keeps station on the player (play-setup wingmen; the combat layer's
   * formation behaviour already follows the player leader).
   */
  behavior: 'cruise' | 'intercept' | 'route' | 'formation';
  interceptTargetId?: string;
  /**
   * Play-setup wave index (0-based). Campaign spawns omit it (= wave 0,
   * generated at flight start); the combat layer generates wave N+1
   * hostile air spawns once wave N's are all destroyed.
   */
  wave?: number;
  /** Escort destination, same relative frame as aheadM / acrossM. */
  routeDestination?: { aheadM: number; acrossM: number; altitudeM: number };
}

export interface MissionDefinition {
  id: string;
  title: string;
  type: MissionType;
  /** One-line summary on the mission card. */
  summary: string;
  /** Story briefing shown before launch (劇情銜接). */
  briefing: string;
  /** Suggested airframe key (advisory; the player's choice is respected). */
  aircraftKey: string;
  /** Loadout hint shown in the briefing. */
  loadoutHint: string;
  /**
   * Store ids for the one-click recommended loadout, in priority order.
   * Applied only when the player presses that button; launching normally
   * respects the loadout page selection exactly as free flight does.
   */
  recommendedStores: readonly string[];
  objectives: readonly MissionObjective[];
  spawns: readonly MissionSpawn[];
  /** Mission fails when this many seconds of flight have elapsed. */
  timeLimitSec: number;
}

export interface MissionChapter {
  id: string;
  title: string;
  summary: string;
  missions: readonly MissionDefinition[];
}

const enemy = (
  id: string, aircraftKey: string, displayName: string,
  aheadM: number, acrossM: number, altitudeM: number,
  behavior: MissionSpawn['behavior'] = 'intercept',
  interceptTargetId?: string,
): MissionSpawn => ({
  id, kind: 'air', label: `敵機 · ${displayName}`, faction: 'hostile', aircraftKey,
  aheadM, acrossM, altitudeM, headingDeg: 180, behavior, interceptTargetId,
});

const groundSite = (
  id: string, label: string, aheadM: number, acrossM: number, health: number,
): MissionSpawn => ({
  id, kind: 'ground', label, faction: 'hostile',
  aheadM, acrossM, altitudeM: 0, headingDeg: 0, health, behavior: 'cruise',
});

const escortShip = (
  id: string, aircraftKey: string, displayName: string,
  aheadM: number, acrossM: number, altitudeM: number,
  destination: { aheadM: number; acrossM: number; altitudeM: number },
): MissionSpawn => ({
  id, kind: 'air', label: `護送對象 · ${displayName}`, faction: 'friendly', aircraftKey,
  aheadM, acrossM, altitudeM, headingDeg: 0, behavior: 'route', routeDestination: destination,
});

export const MISSION_CHAPTERS: readonly MissionChapter[] = [
  {
    id: 'chapter-mist-sea',
    title: '第一章 · 霧海航路',
    summary: '灰燼公約封鎖了霧海群島的補給航路。凜冬航路同盟的護航隊必須先奪回航路入口的制空權，再把補給送進群島。',
    missions: [
      {
        id: 'm01-mist-patrol',
        title: '霧海初哨',
        type: 'air-superiority',
        summary: '航路入口出現兩架灰燼公約巡邏機，擊落它們，為補給船隊打開通道。',
        briefing: '霧海群島的補給航路已被灰燼公約封鎖三週，朝霧機場的油料只剩最後一批。今晨雷達在航路入口抓到兩架公約巡邏機——它們是封鎖線的眼睛。你是護航隊的新飛行員，第一個任務很單純：起飛、北上、把這兩架巡邏機打下來，讓後面的補給航線有路可走。',
        aircraftKey: 'crotalus-21',
        loadoutHint: '空對空為主：Bolide-88 打中距、Stellarine-17 收尾近距；Q 切換彈種，X/Z 反制來襲導彈。',
        recommendedStores: ['bolide88', 'skyreaver91', 'sableclaw07', 'stellarine17', 'ew-pod'],
        objectives: [
          { kind: 'destroy-air', label: '擊落巡邏機', targetIds: ['M01-E1', 'M01-E2'] },
        ],
        spawns: [
          enemy('M01-E1', 'crotalus-21', 'Crotalus-21', 6500, -900, 2600),
          enemy('M01-E2', 'accipiter-16', 'Accipiter-16', 8200, 1100, 3000),
        ],
        timeLimitSec: 480,
      },
      {
        id: 'm02-harbor-curtain',
        title: '港灣鐵幕',
        type: 'strike',
        summary: '摧毀港灣外圍三座灰燼公約雷達與防空站點，撕開封鎖港灣的鐵幕。',
        briefing: '巡邏機被擊落後，公約把封鎖重心移到港灣外圍：三座雷達與防空站點組成鐵幕，補給機一接近就被鎖定。指揮部決定低空突防——由你摧毀三座站點。站點的雷達正在輻射，Stormlance-66 可以循著輻射找上門；Emberfall-9 需要你持續雷射照射，記得保持鎖定。空中可能有巡邏機干擾，不必戀戰。',
        aircraftKey: 'acantha-15',
        loadoutHint: '空對地為主：Stormlance-66 反輻射、Emberfall-9 雷射照射；標定莢艙能拉長對地鎖定距離。',
        recommendedStores: ['stormlance66', 'glasswing14', 'glasswing14', 'emberfall09', 'sableclaw07', 'targeting-pod'],
        objectives: [
          { kind: 'destroy-ground', label: '摧毀地面站點', targetIds: ['M02-G1', 'M02-G2', 'M02-G3'] },
        ],
        spawns: [
          groundSite('M02-G1', '雷達站點 · 港灣北', 5200, -1400, 4),
          groundSite('M02-G2', '防空站點 · 港灣東', 7000, 900, 4),
          groundSite('M02-G3', '雷達站點 · 港灣西', 8800, -600, 5),
          enemy('M02-E1', 'accipiter-16', 'Accipiter-16', 9500, 1800, 3200, 'cruise'),
        ],
        timeLimitSec: 600,
      },
      {
        id: 'm03-white-route',
        title: '白色航線',
        type: 'escort',
        summary: '護送補給機 Bastion-99 沿白色航線北上，保護它抵達雲嶺機場外海的會合點。',
        briefing: '鐵幕撕開了一道縫，第一架補給機今晚就出發：滿載油料與藥品的 Bastion-99 沿「白色航線」北上，目的地是雲嶺機場外海的會合點。公約的攔截機一定會來——它們的目標不是你，是補給機。貼著它飛，攔截機一出現就迎上去；補給機活著抵達，群島就撐得下去。',
        aircraftKey: 'vespa-18',
        loadoutHint: '空對空為主，帶足中距彈：攔截機速度快，Bolide-88 先手、Stellarine-17 補刀；電戰莢艙降低被鎖定機率。',
        recommendedStores: ['bolide88', 'bolide88', 'stellarine17', 'stellarine17', 'ew-pod', 'drop-tank'],
        objectives: [
          { kind: 'escort', label: '護送補給機抵達會合點', escortId: 'M03-ESCORT', arrivalRadiusM: 1200 },
        ],
        spawns: [
          escortShip('M03-ESCORT', 'bastion-99', 'Bastion-99 補給機', 3200, -500, 2400,
            { aheadM: 17500, acrossM: 1200, altitudeM: 2400 }),
          enemy('M03-E1', 'sirocco-8', 'Sirocco-8', 9000, -2200, 3000, 'intercept', 'M03-ESCORT'),
          enemy('M03-E2', 'crotalus-21', 'Crotalus-21', 11500, 2400, 2800, 'intercept', 'M03-ESCORT'),
          enemy('M03-E3', 'accipiter-16', 'Accipiter-16', 14000, -800, 3400, 'intercept', 'M03-ESCORT'),
        ],
        timeLimitSec: 600,
      },
      {
        id: 'm04-unrei-intercept',
        title: '雲嶺截擊',
        type: 'air-superiority',
        summary: '灰燼公約大編隊直撲雲嶺機場，擊落四架來襲機，守住群島的門戶。',
        briefing: '補給抵達的消息激怒了公約：一個四機編隊直撲雲嶺機場，想在補給卸載前把門戶打爛。雲嶺是群島最後一座能起降重型機的機場，丟了它，白色航線就斷了。這次沒有取巧的空間——四架，一架都不能放過去。匿蹤機型能讓你先看見他們。',
        aircraftKey: 'aquila-22',
        loadoutHint: '全空對空：Bolide-88 與 Rimefang-12 打中距編隊，Stellarine-17 處理纏鬥；彈藥要帶足。',
        recommendedStores: ['bolide88', 'bolide88', 'rimefang12', 'rimefang12', 'stellarine17', 'stellarine17'],
        objectives: [
          { kind: 'destroy-air', label: '擊落來襲編隊', targetIds: ['M04-E1', 'M04-E2', 'M04-E3', 'M04-E4'] },
        ],
        spawns: [
          enemy('M04-E1', 'crotalus-21', 'Crotalus-21', 7000, -1800, 3000),
          enemy('M04-E2', 'sirocco-8', 'Sirocco-8', 8500, 600, 3400),
          enemy('M04-E3', 'accipiter-16', 'Accipiter-16', 10000, -400, 2800),
          enemy('M04-E4', 'borealis-7', 'Borealis-7', 12000, 2000, 4200),
        ],
        timeLimitSec: 660,
      },
    ],
  },
  {
    id: 'chapter-ember-counter',
    title: '第二章 · 灰燼反撲',
    summary: '守住雲嶺之後，同盟轉守為攻：拔掉公約的炮台陣地，再把第二批補給送過夜潮海峽，徹底打通航路。',
    missions: [
      {
        id: 'm05-ember-battery',
        title: '灰燼炮台',
        type: 'strike',
        summary: '摧毀海峽兩岸四座灰燼炮台陣地，為夜間護航清出安全走廊。',
        briefing: '公約在夜潮海峽兩岸架了四座炮台陣地，專打低空通過的補給機。今晚的護航走廊必須先清乾淨。陣地有裝甲加固，輕型彈頭要多打幾發；Anvilfall-20 是座標滑翔彈，發射後不用照射，但最小射程較遠，提前規劃航線。兩架巡邏機在陣地上空盤旋，別讓它們拖住你。',
        aircraftKey: 'bastion-99',
        loadoutHint: '重型空對地：Anvilfall-20 座標打擊、Stormlance-66 反輻射、Emberfall-9 補刀；標定莢艙提高對地精度。',
        recommendedStores: ['driftwing40', 'stormlance66', 'glasswing14', 'emberfall09', 'sableclaw07', 'targeting-pod', 'ew-pod'],
        objectives: [
          { kind: 'destroy-ground', label: '摧毀炮台陣地', targetIds: ['M05-G1', 'M05-G2', 'M05-G3', 'M05-G4'] },
        ],
        spawns: [
          groundSite('M05-G1', '炮台陣地 · 海峽南', 5500, -1800, 5),
          groundSite('M05-G2', '炮台陣地 · 海峽東', 7300, 1300, 5),
          groundSite('M05-G3', '雷達站點 · 海峽西', 9200, -900, 4),
          groundSite('M05-G4', '炮台陣地 · 海峽北', 11000, 700, 6),
          enemy('M05-E1', 'crotalus-21', 'Crotalus-21', 9000, 2600, 3200, 'cruise'),
          enemy('M05-E2', 'vespa-18', 'Vespa-18', 12500, -2400, 3000, 'cruise'),
        ],
        timeLimitSec: 720,
      },
      {
        id: 'm06-nighttide-escort',
        title: '夜潮護航',
        type: 'escort',
        summary: '護送第二批補給機穿越夜潮海峽；公約派出了電子戰機與四架攔截機。',
        briefing: '炮台啞火，走廊打開了。第二批補給機今夜穿越夜潮海峽——但公約學乖了，這次攔截編隊裡混了一架 Revenant-3 電子戰機，你的雷達鎖定會被壓縮，導彈也更容易脫鎖。匿蹤機型加電戰莢艙能把劣勢扳回來。補給機的航線比上次更長，耐心跟著它，別被誘離太遠。',
        aircraftKey: 'umbra-35',
        loadoutHint: '匿蹤＋空對空：Rimefang-12 抗干擾強，適合打電子戰環境；Stellarine-17 近距收尾。',
        recommendedStores: ['rimefang12', 'rimefang12', 'stellarine17', 'stellarine17', 'ew-pod'],
        objectives: [
          { kind: 'escort', label: '護送補給機穿越海峽', escortId: 'M06-ESCORT', arrivalRadiusM: 1200 },
        ],
        spawns: [
          escortShip('M06-ESCORT', 'bastion-99', 'Bastion-99 補給機', 3200, 600, 2600,
            { aheadM: 19500, acrossM: -1400, altitudeM: 2600 }),
          enemy('M06-E1', 'revenant-3', 'Revenant-3', 9500, 2600, 3200, 'intercept', 'M06-ESCORT'),
          enemy('M06-E2', 'sirocco-8', 'Sirocco-8', 12000, -2600, 3000, 'intercept', 'M06-ESCORT'),
          enemy('M06-E3', 'crotalus-21', 'Crotalus-21', 15000, 1200, 3400, 'intercept', 'M06-ESCORT'),
          enemy('M06-E4', 'accipiter-16', 'Accipiter-16', 17500, -600, 2900, 'intercept', 'M06-ESCORT'),
        ],
        timeLimitSec: 720,
      },
      {
        id: 'm07-dawn-route',
        title: '黎明航路',
        type: 'escort',
        summary: '最後一班補給機在黎明前出發：護送它抵達，並擊落三架公約王牌攔截機。',
        briefing: '兩批補給讓群島站穩了腳跟，公約的封鎖正在崩解。最後一班補給機在黎明前出發，公約把剩下的王牌攔截機全壓了上來——這次光護送不夠，必須把三架王牌全部擊落，航路才算真正打通。補給機抵達後會在會合點盤旋等你，別讓它在那裡孤軍奮戰太久。天亮之前，結束這場封鎖。',
        aircraftKey: 'aquila-22',
        loadoutHint: '全空對空帶足彈藥：三架王牌都要擊落，Bolide-88／Rimefang-12 中距先手，機炮留給最後纏鬥。',
        recommendedStores: ['bolide88', 'bolide88', 'rimefang12', 'rimefang12', 'stellarine17', 'stellarine17'],
        objectives: [
          { kind: 'escort', label: '護送補給機抵達會合點', escortId: 'M07-ESCORT', arrivalRadiusM: 1200 },
          { kind: 'destroy-air', label: '擊落王牌攔截機', targetIds: ['M07-E1', 'M07-E2', 'M07-E3'] },
        ],
        spawns: [
          escortShip('M07-ESCORT', 'bastion-99', 'Bastion-99 補給機', 3200, -600, 2500,
            { aheadM: 18000, acrossM: 900, altitudeM: 2500 }),
          enemy('M07-E1', 'aquila-22', 'Aquila-22', 10000, -2400, 3600, 'intercept', 'M07-ESCORT'),
          enemy('M07-E2', 'sirocco-8', 'Sirocco-8', 13500, 2200, 3200, 'intercept', 'M07-ESCORT'),
          enemy('M07-E3', 'crotalus-21', 'Crotalus-21', 16500, -1000, 3000, 'intercept', 'M07-ESCORT'),
        ],
        timeLimitSec: 780,
      },
    ],
  },
];

/** All missions in campaign order (the unlock chain). */
export const ALL_MISSIONS: readonly MissionDefinition[] =
  MISSION_CHAPTERS.flatMap((chapter) => chapter.missions);

export function findMission(id: string | null | undefined): MissionDefinition | null {
  if (!id) return null;
  return ALL_MISSIONS.find((mission) => mission.id === id) ?? null;
}

/** The mission after `id` in the unlock chain, or null at campaign end. */
export function nextMission(id: string): MissionDefinition | null {
  const index = ALL_MISSIONS.findIndex((mission) => mission.id === id);
  return index >= 0 && index < ALL_MISSIONS.length - 1 ? ALL_MISSIONS[index + 1] : null;
}

/** Spawn plan the combat layer generates for a mission (defensive copy). */
export function missionSpawnPlan(mission: MissionDefinition): MissionSpawn[] {
  return mission.spawns.map((spawn) => ({
    ...spawn,
    routeDestination: spawn.routeDestination ? { ...spawn.routeDestination } : undefined,
  }));
}

// ---------------------------------------------------------------------------
// Objective state machine (pure; fed by the flight/combat layers each frame)
// ---------------------------------------------------------------------------

export type MissionPhase = 'running' | 'succeeded' | 'failed';
export type MissionFailureReason = 'player-down' | 'escort-down' | 'timeout';

export interface MissionObjectiveProgress {
  label: string;
  kind: MissionObjective['kind'];
  /** Destroyed count, or 1 once the escort has arrived. */
  done: number;
  total: number;
  complete: boolean;
}

export interface MissionState {
  missionId: string;
  phase: MissionPhase;
  failureReason: MissionFailureReason | null;
  objectives: MissionObjectiveProgress[];
  /** Seconds of flight elapsed when the state was evaluated. */
  elapsedSec: number;
}

export interface MissionObservation {
  /** Seconds since mission flight start (paused time excluded by caller). */
  elapsedSec: number;
  /** Player crashed or landed before completing the mission. */
  playerDown: boolean;
  /** Spawn ids currently destroyed (objective targets and anything else). */
  destroyedIds: ReadonlySet<string> | readonly string[];
  /** Escort still alive; ignored by missions without an escort objective. */
  escortAlive: boolean;
  /** Horizontal distance from escort to its destination, metres. */
  escortDistanceM: number | null;
}

export function initialMissionState(mission: MissionDefinition): MissionState {
  return {
    missionId: mission.id,
    phase: 'running',
    failureReason: null,
    objectives: mission.objectives.map((objective) => ({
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
 * Advance the mission state machine by one observation.
 *
 * Precedence, in order: a terminal state is sticky; player down fails even
 * if the last objective completed in the same tick; escort down fails;
 * all objectives complete succeeds; exceeding the time limit fails (so
 * completing exactly at the limit still counts). Escort arrival latches:
 * once the escort has reached its destination the objective stays complete
 * even if it later orbits away — but it must still be alive at the end.
 */
export function evaluateMission(
  mission: MissionDefinition,
  previous: MissionState,
  observation: MissionObservation,
): MissionState {
  if (previous.phase !== 'running') return previous;
  const destroyed = observation.destroyedIds instanceof Set
    ? observation.destroyedIds
    : new Set(observation.destroyedIds);
  const objectives = mission.objectives.map((objective, index): MissionObjectiveProgress => {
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
  const base: MissionState = {
    missionId: mission.id,
    phase: 'running',
    failureReason: null,
    objectives,
    elapsedSec: observation.elapsedSec,
  };
  const hasEscort = mission.objectives.some((objective) => objective.kind === 'escort');
  if (observation.playerDown) {
    return { ...base, phase: 'failed', failureReason: 'player-down' };
  }
  if (hasEscort && !observation.escortAlive) {
    return { ...base, phase: 'failed', failureReason: 'escort-down' };
  }
  if (objectives.every((objective) => objective.complete)) {
    return { ...base, phase: 'succeeded' };
  }
  if (observation.elapsedSec > mission.timeLimitSec) {
    return { ...base, phase: 'failed', failureReason: 'timeout' };
  }
  return base;
}

export const MISSION_FAILURE_TEXT: Readonly<Record<MissionFailureReason, string>> = {
  'player-down': '本機墜毀或提前降落，任務中止。',
  'escort-down': '護送對象被擊落，補給航線中斷。',
  timeout: '超過任務時限，敵方增援抵達，任務中止。',
};

// ---------------------------------------------------------------------------
// Campaign progress persistence (unlock chain)
// ---------------------------------------------------------------------------

export const CAMPAIGN_STORAGE_KEY = 'cfs.campaign.v1';

export interface CampaignProgress {
  version: 1;
  completed: string[];
  /** Best completion time per mission, seconds. */
  bestTimesSec: Record<string, number>;
}

export const emptyCampaignProgress = (): CampaignProgress => ({
  version: 1, completed: [], bestTimesSec: {},
});

/**
 * Parse stored progress. Anything unrecognisable (corrupt JSON, wrong
 * shape, unknown mission ids, non-finite times) falls back to a clean or
 * sanitised progress instead of throwing — a damaged save must never lock
 * the player out of the campaign page.
 */
export function parseCampaignProgress(raw: unknown): CampaignProgress {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw) return emptyCampaignProgress();
    try { value = JSON.parse(raw); } catch { return emptyCampaignProgress(); }
  }
  if (!value || typeof value !== 'object') return emptyCampaignProgress();
  const record = value as Partial<CampaignProgress>;
  const validIds = new Set(ALL_MISSIONS.map((mission) => mission.id));
  const completed: string[] = [];
  if (Array.isArray(record.completed)) {
    for (const id of record.completed) {
      if (typeof id === 'string' && validIds.has(id) && !completed.includes(id)) {
        completed.push(id);
      }
    }
  }
  const bestTimesSec: Record<string, number> = {};
  if (record.bestTimesSec && typeof record.bestTimesSec === 'object') {
    for (const [id, seconds] of Object.entries(record.bestTimesSec)) {
      if (validIds.has(id) && typeof seconds === 'number'
        && Number.isFinite(seconds) && seconds > 0) {
        bestTimesSec[id] = seconds;
      }
    }
  }
  return { version: 1, completed, bestTimesSec };
}

export const serializeCampaignProgress = (progress: CampaignProgress): string =>
  JSON.stringify(progress);

/** First mission is always open; each later one needs its predecessor done. */
export function isMissionUnlocked(progress: CampaignProgress, missionId: string): boolean {
  const index = ALL_MISSIONS.findIndex((mission) => mission.id === missionId);
  if (index < 0) return false;
  if (index === 0) return true;
  return progress.completed.includes(ALL_MISSIONS[index - 1].id);
}

export function recordMissionCompletion(
  progress: CampaignProgress,
  missionId: string,
  elapsedSec: number,
): CampaignProgress {
  if (!findMission(missionId)) return progress;
  const completed = progress.completed.includes(missionId)
    ? [...progress.completed]
    : [...progress.completed, missionId];
  const bestTimesSec = { ...progress.bestTimesSec };
  if (Number.isFinite(elapsedSec) && elapsedSec > 0
    && (bestTimesSec[missionId] === undefined || elapsedSec < bestTimesSec[missionId])) {
    bestTimesSec[missionId] = elapsedSec;
  }
  return { version: 1, completed, bestTimesSec };
}

// ---------------------------------------------------------------------------
// One-click recommended loadout
// ---------------------------------------------------------------------------

/**
 * Build a legal loadout carrying as many of the mission's recommended
 * stores as the airframe allows, in priority order. Weapons prefer the
 * stations that suit their category (heavy air-to-ground inboard, light
 * air-to-air outboard / in the bay); every tentative placement must keep
 * the whole selection legal (station rules, capacity, payload, MTOW), so
 * the result is always flyable. Falls back to the airframe's role preset
 * if no recommended weapon fits at all.
 */
export function recommendedLoadout(
  definition: AircraftDefinition,
  mission: MissionDefinition,
): LoadoutSelection {
  const selection = clearedLoadout(definition);
  const stations = stationsFor(definition);
  const stationRank = (storeId: string, kind: string): number => {
    const store = STORE_CATALOG[storeId];
    if (!store) return 99;
    if (store.kind === 'pod') return kind === 'pod' ? 0 : 1;
    if (store.category === 'air-to-air') {
      return kind === 'internal' ? 0 : kind === 'wing-outer' ? 1 : kind === 'wing-mid' ? 2 : 3;
    }
    return kind === 'wing-inner' ? 0 : kind === 'wing-mid' ? 1 : kind === 'internal' ? 2 : 3;
  };
  let placedWeapons = 0;
  for (const storeId of mission.recommendedStores) {
    const candidates = stations
      .filter((station) => !selection.stations[station.id]
        && !storeStationProblem(definition, station, storeId))
      .sort((a, b) => stationRank(storeId, a.kind) - stationRank(storeId, b.kind));
    for (const station of candidates) {
      selection.stations[station.id] = storeId;
      if (summarizeLoadout(definition, selection).ok) {
        if (STORE_CATALOG[storeId]?.kind === 'weapon') placedWeapons++;
        break;
      }
      selection.stations[station.id] = null;
    }
  }
  if (placedWeapons === 0) return defaultLoadout(definition);
  const firstWeapon = mission.recommendedStores.find(
    (storeId) => Object.values(selection.stations).includes(storeId)
      && STORE_CATALOG[storeId]?.kind === 'weapon',
  );
  selection.activeWeaponId = firstWeapon ?? null;
  return selection;
}
