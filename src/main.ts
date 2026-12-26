import './ui/style.css';
import { aircraftRegistry, type AircraftDefinition } from './aircraft/registry';
import {
  STORE_CATALOG, clearedLoadout, defaultLoadout, loadLoadoutSelection, loadoutStorageKey,
  physicsOverridesForLoadout, serializeLoadoutSelection, stationsFor, summarizeLoadout,
  type LoadoutSelection,
} from './aircraft/loadoutSelection';
import { MAIN_NAV, type NavId } from './ui/mainNav';
import {
  ALL_MISSIONS, CAMPAIGN_STORAGE_KEY, MISSION_CHAPTERS, MISSION_FAILURE_TEXT,
  MISSION_TYPE_LABELS, evaluateMission, findMission, initialMissionState,
  isMissionUnlocked, nextMission, parseCampaignProgress, recommendedLoadout,
  recordMissionCompletion, serializeCampaignProgress,
  type CampaignProgress, type MissionDefinition, type MissionState,
} from './ui/missions';
import { renderLoadoutPage } from './ui/loadoutPage';
import {
  PLAY_SETUP_RUN_ID, PLAY_START_LABELS, buildPlaySetupPlan, evaluatePlaySetup,
  initialPlaySetupState, loadPlaySetup, publishPlaySetup, readPlaySetupDataset,
  renderPlaySetup, resolveStartPose,
  type PlaySetupConfig, type PlaySetupPlan, type PlaySetupState,
} from './ui/playSetup';
import { applyDisplaySettings, loadDisplaySettings } from './cockpit/displaySettings';
import { detectCapabilities } from './core/capabilities';
import { CameraRig, attitudeFromQuat } from './cockpit/camera';
import { mountCockpitShell } from './cockpit/cockpitShell';
import { AircraftView } from './cockpit/aircraftView';
import { CockpitSceneControls } from './cockpit/sceneControls';
import { INITIAL_WAYPOINT, NavigationDisplay } from './navigation/navigation';
import { Hud } from './cockpit/hud';
import { PanelToggles } from './ui/panelToggles';
import { PhysicsClient, type ControlInput } from './physics/PhysicsClient';
import { CRASH_BUILDING, LAND_DECK, type AircraftSnapshot } from './physics/stateLayout';
import { DynamicResolution } from './rendering/dynamicResolution';
import { createRenderer } from './rendering/createRenderer';
import type { Backend } from './rendering/Renderer';
import { activeWarnings } from './physics/warnings';
import { attractCamera } from './ui/attract';
import { WarningAudio } from './ui/audio';
import { EngineAudio } from './ui/engineAudio';
import { EnvironmentAudio } from './ui/environmentAudio';
import { CombatAudio } from './ui/combatAudio';
import { emitSound, installAudioUnlock, loadAudioSettings, saveAudioSettings, type AudioSettings } from './ui/audioSettings';
import {
  clearEffectsQuality, loadEffectsQuality, saveEffectsQuality, storedEffectsQuality,
  type EffectsQuality,
} from './rendering/effectsModel';
import {
  COCKPIT_CONTROL_COCKPIT_ID, TUTORIAL_CHAPTERS, Tutorial, chapterCheckpointCount, chapterSteps,
  migrateTutorialDoneIds, migrateTutorialProgress,
  type TutorialFlag, type TutorialProgressSave, type TutorialView,
} from './ui/tutorial';
import { FreeLook, LOOK_SENSITIVITY } from './ui/look';
import { TouchControls, isTouchDevice } from './ui/touch';
import { KeyboardControls } from './ui/input';
import { EncyclopediaViewer } from './encyclopedia/modelViewer';
import * as THREE from 'three';
import { CARRIER, RUNWAYS } from './world/sites';
import {
  CARRIER_AIM_DISTANCE, RUNWAY_AIM_DISTANCE, approachSpeed, autolandAdvice, autolandCommand,
  createAutolandState, stallSpeed,
} from './navigation/autoland';
import type { LandingGuidance } from './navigation/landingGuidance';
import type { Vec3 } from './core/math';
import { getFollowWaypoint } from './flight/followGuidance';
import { installViewportLayout } from './ui/viewport';
import { GamepadPoller, type GamepadAction } from './ui/gamepad';
import { assessAutoland } from './navigation/ils';
import { MAX_AUTOLAND_STALL_SPEED } from './navigation/autoland';
import type { LockState } from './combat/radarLock';
import {
  fuelEnduranceMin, fuelRangeKm, glideHeightM, glideSinkMps, ktToMs,
  missileGameRangeM, msToKmh, msToKt, turnLoadFactor, turnRadiusM,
} from './ui/flightMath';

type Mode = 'loading' | 'menu' | 'flying' | 'paused' | 'crashed';

const MS_TO_KT = 1.943844;
/** Wall-clock delay between the impact and the result card, so the flash / shake can play. */
const CRASH_CARD_DELAY_MS = 1500;
const FADE_MS = 450;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id} in index.html`);
  return el as T;
};

const stage = $<HTMLDivElement>('stage');
const hudCanvas = $<HTMLCanvasElement>('hud');
const statusEl = $<HTMLPreElement>('status');
const errorEl = $<HTMLDivElement>('error');
const menuEl = $<HTMLElement>('menu');
const pauseEl = $<HTMLDivElement>('pause');
const crashEl = $<HTMLDivElement>('crash');
const fadeEl = $<HTMLDivElement>('fade');
// Main navigation is generated from MAIN_NAV: one button per destination.
const navButtons = new Map<NavId, HTMLButtonElement>();
{
  const navEl = $<HTMLElement>('main-nav');
  for (const item of MAIN_NAV) {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = item.id === 'takeoff' ? 'btn-start' : `btn-${item.id}`;
    button.dataset.navId = item.id;
    button.className = item.primary ? 'primary' : 'ghost';
    button.textContent = item.id === 'takeoff' ? '載入中… / LOADING…' : `${item.label} / ${item.en}`;
    if (item.id === 'takeoff' || item.id === 'tutorial') button.disabled = true;
    navButtons.set(item.id, button);
    navEl.append(button);
  }
}
const startBtn = navButtons.get('takeoff')!;
const crashStatsEl = $<HTMLDListElement>('crash-stats');
const crashTitleEl = $<HTMLHeadingElement>('crash-title');
const tutorialBtn = navButtons.get('tutorial')!;
const tutorialEl = $<HTMLElement>('tutorial');
const tutorialStepEl = $<HTMLElement>('tutorial-step');
const tutorialTitleEl = $<HTMLElement>('tutorial-title');
const tutorialHintEl = $<HTMLElement>('tutorial-hint');
const tutorialBarEl = $<HTMLElement>('tutorial-bar');
const tutorialCautionEl = $<HTMLElement>('tutorial-caution');
const tutorialChapterEl = $<HTMLElement>('tutorial-chapter');
const tutorialBodyEl = $<HTMLElement>('tutorial-body');
const tutorialNextBtn = $<HTMLButtonElement>('tutorial-next');
const tutorialCorrectionEl = $<HTMLElement>('tutorial-correction');
const tutorialQuizEl = $<HTMLElement>('tutorial-quiz');
const tutorialCalcEl = $<HTMLElement>('tutorial-calc');
const tutorialFeedbackEl = $<HTMLElement>('tutorial-feedback');
const tutorialObjectiveEl = $<HTMLElement>('tutorial-objective');
const tutorialProcedureEl = $<HTMLElement>('tutorial-procedure');
const tutorialSuccessEl = $<HTMLElement>('tutorial-success');
const tutorialHoldEl = $<HTMLElement>('tutorial-hold');
const tutorialDebriefEl = $<HTMLElement>('tutorial-debrief');

function fail(message: string): void {
  errorEl.hidden = false;
  errorEl.textContent = message;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function boot(): Promise<void> {
  installViewportLayout();
  const params = new URLSearchParams(location.search);
  const forced: Backend | undefined = params.get('backend') === 'webgl2' ? 'webgl2' : undefined;
  const lastKey = ((): string | null => {
    try {
      return localStorage.getItem('cfs.aircraft');
    } catch {
      return null;
    }
  })();
  let aircraft: AircraftDefinition =
    aircraftRegistry.find(params.get('aircraft') ?? lastKey ?? '') ?? aircraftRegistry.default;
  const caps = detectCapabilities();
  if (!caps.workers) throw new Error('此瀏覽器不支援 Web Worker，無法執行物理模擬。');

  let mode: Mode = 'loading';
  const setMode = (m: Mode): void => {
    mode = m;
    document.body.dataset.mode = m;
  };
  setMode('loading');
  const specStart = $<HTMLElement>('spec-start');
  const specAircraft = $<HTMLElement>('spec-aircraft');
  const specLoadout = $<HTMLElement>('spec-loadout');
  const loadoutWarningEl = $<HTMLElement>('loadout-warning');
  // The home "起始" line must describe the start the player will actually
  // get: the saved play-setup start location (default 機場跑道起飛, on the
  // ground at 0 KT), not the airframe's airborne start_altitude/start_speed
  // figures, which only apply to the 空中開始 option.
  const showStartClaim = (cfg: PlaySetupConfig = loadPlaySetup()): void => {
    specStart.textContent = cfg.startLocation === 'air'
      ? `${PLAY_START_LABELS.air} · ${aircraft.startAltitude.toLocaleString('en-US')} m · ${Math.round(aircraft.startSpeed * MS_TO_KT)} KT · 北向`
      : cfg.startLocation === 'carrier'
        ? `${PLAY_START_LABELS.carrier} · 北向`
        : `${PLAY_START_LABELS.airport} · 0 KT · 北向`;
  };
  const showAircraft = (): void => {
    document.body.dataset.aircraft = aircraft.key;
    specAircraft.textContent = `${aircraft.displayName} · ${aircraft.role}`;
    showStartClaim();
  };
  showAircraft();

  // ---- loadout selection state (single source; see loadoutSelection.ts) --
  const loadoutStorage: Storage | null = (() => {
    try { return localStorage; } catch { return null; }
  })();
  const selectionCache = new Map<string, LoadoutSelection>();
  const selectionFor = (definition: AircraftDefinition): LoadoutSelection => {
    let cached = selectionCache.get(definition.key);
    if (!cached) {
      cached = loadLoadoutSelection(definition, loadoutStorage).selection;
      selectionCache.set(definition.key, cached);
    }
    return cached;
  };
  let selection: LoadoutSelection = selectionFor(aircraft);
  let physicsRef: PhysicsClient | null = null;
  let booted = false;
  /** Physics scalars with trait + pod + store mass/drag/fuel folded in. */
  const playerPhysicsArray = (
    definition: AircraftDefinition = aircraft,
    sel: LoadoutSelection = selection,
  ): Float64Array => definition.toPhysicsArray(physicsOverridesForLoadout(definition, sel));
  const updateHomeSummary = (): void => {
    const summary = summarizeLoadout(aircraft, selection);
    const types = Object.keys(summary.weaponCounts).length;
    specLoadout.textContent = summary.missileCount > 0
      ? `飛彈 ${summary.missileCount} 枚（${types} 種）· 莢艙 ${summary.podIds.length} 個 · 總重 ${Math.round(summary.totalMassKg).toLocaleString('en-US')} kg`
      : `未掛載飛彈 · 莢艙 ${summary.podIds.length} 個 · 總重 ${Math.round(summary.totalMassKg).toLocaleString('en-US')} kg`;
    loadoutWarningEl.hidden = summary.ok;
    if (!summary.ok) {
      loadoutWarningEl.textContent = `⚠ 裝備超限，無法起飛：${summary.problems.join('；')}（到「裝備」頁調整）`;
    }
    startBtn.disabled = !booted || !summary.ok;
  };

  const hangarPage = $<HTMLElement>('hangar-page');
  const equipmentPage = $<HTMLElement>('equipment-page');
  const tutorialPage = $<HTMLElement>('tutorial-page');
  const tutorialGrid = $<HTMLDivElement>('tutorial-grid');
  const hangarGrid = $<HTMLDivElement>('hangar-grid');
  const missionsPage = $<HTMLElement>('missions-page');
  const settingsPage = $<HTMLElement>('settings-page');
  const playSetupPage = $<HTMLElement>('play-setup-page');
  const loadoutRoot = $<HTMLDivElement>('loadout-root');
  let hangarTab: 'aircraft' | 'encyclopedia' = 'aircraft';
  const encyclopedia = new EncyclopediaViewer(
    $<HTMLElement>('encyclopedia-root'),
    $<HTMLCanvasElement>('encyclopedia-model'),
  );
  const menuPanel = menuEl.querySelector('.panel') as HTMLDivElement;
  let hangarPreviewRenderer: THREE.WebGLRenderer | null = null;
  let hangarPreviewScene: THREE.Scene | null = null;
  let hangarPreviewCamera: THREE.PerspectiveCamera | null = null;
  let hangarPreviewRoot: THREE.Group | null = null;
  let hangarPreviewCanvas: HTMLCanvasElement | null = null;
  let hangarPreviewActive = false;
  let hangarPreviewResize: ResizeObserver | null = null;
  let hangarPreviewSelected: AircraftDefinition = aircraft;
  let hangarPointer: { x: number; y: number; id: number } | null = null;

  const setHangarPreviewModel = (definition: AircraftDefinition): void => {
    hangarPreviewSelected = definition;
    if (!hangarPreviewRoot) return;
    for (const child of [...hangarPreviewRoot.children]) {
      child.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) mesh.material.forEach((material) => material.dispose());
        else mesh.material?.dispose();
      });
    }
    hangarPreviewRoot.clear();
    // Clean airframe in the hangar; carried stores are shown in flight and
    // summarised on the loadout page (no duplicate loadout preview here).
    hangarPreviewRoot.add(encyclopedia.createAircraftModel(definition.id));
    hangarPreviewRoot.rotation.set(-0.12, -0.52, 0);
  };

  const resizeHangarPreview = (): void => {
    if (!hangarPreviewRenderer || !hangarPreviewCamera || !hangarPreviewCanvas) return;
    const host = hangarPreviewCanvas.parentElement;
    if (!host) return;
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    hangarPreviewRenderer.setSize(width, height, false);
    hangarPreviewCamera.aspect = width / height;
    hangarPreviewCamera.updateProjectionMatrix();
  };

  const ensureHangarPreview = (canvas: HTMLCanvasElement): void => {
    if (hangarPreviewRenderer) {
      resizeHangarPreview();
      return;
    }
    hangarPreviewCanvas = canvas;
    hangarPreviewRenderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'low-power' });
    hangarPreviewRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    hangarPreviewRenderer.outputColorSpace = THREE.SRGBColorSpace;
    hangarPreviewRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    hangarPreviewRenderer.toneMappingExposure = 1.2;
    hangarPreviewScene = new THREE.Scene();
    hangarPreviewScene.background = new THREE.Color(0x07120f);
    hangarPreviewScene.add(new THREE.HemisphereLight(0xd9f6e4, 0x15211d, 2.25));
    const keyLight = new THREE.DirectionalLight(0xffffff, 3.2);
    keyLight.position.set(7, 10, 8);
    hangarPreviewScene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x6bd9ae, 1.8);
    rimLight.position.set(-7, 3, -5);
    hangarPreviewScene.add(rimLight);
    const floor = new THREE.GridHelper(24, 24, 0x315447, 0x172b24);
    floor.position.y = -1.55;
    hangarPreviewScene.add(floor);
    hangarPreviewRoot = new THREE.Group();
    hangarPreviewScene.add(hangarPreviewRoot);
    hangarPreviewCamera = new THREE.PerspectiveCamera(38, 1, 0.1, 120);
    hangarPreviewCamera.position.set(9, 6.2, 10);
    hangarPreviewCamera.lookAt(0, 0, 0);
    hangarPreviewResize = new ResizeObserver(resizeHangarPreview);
    if (canvas.parentElement) hangarPreviewResize.observe(canvas.parentElement);
    canvas.addEventListener('pointerdown', (event) => {
      hangarPointer = { x: event.clientX, y: event.clientY, id: event.pointerId };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!hangarPointer || !hangarPreviewRoot) return;
      const dx = event.clientX - hangarPointer.x;
      const dy = event.clientY - hangarPointer.y;
      hangarPointer.x = event.clientX;
      hangarPointer.y = event.clientY;
      hangarPreviewRoot.rotation.y += dx * 0.009;
      hangarPreviewRoot.rotation.x = THREE.MathUtils.clamp(hangarPreviewRoot.rotation.x + dy * 0.006, -0.85, 0.85);
    });
    const stopHangarDrag = (): void => { hangarPointer = null; };
    canvas.addEventListener('pointerup', stopHangarDrag);
    canvas.addEventListener('pointercancel', stopHangarDrag);
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      if (!hangarPreviewCamera) return;
      hangarPreviewCamera.position.multiplyScalar(event.deltaY > 0 ? 1.08 : 0.93);
      hangarPreviewCamera.position.clampLength(6.5, 24);
      hangarPreviewCamera.lookAt(0, 0, 0);
    }, { passive: false });
    setHangarPreviewModel(hangarPreviewSelected);
    resizeHangarPreview();
    const draw = (): void => {
      requestAnimationFrame(draw);
      if (hangarPreviewActive && hangarPreviewRenderer && hangarPreviewScene && hangarPreviewCamera) {
        hangarPreviewRenderer.render(hangarPreviewScene, hangarPreviewCamera);
      }
    };
    requestAnimationFrame(draw);
  };

  const setHangarPreviewActive = (active: boolean): void => {
    hangarPreviewActive = active;
    if (active && hangarPreviewCanvas) {
      if (hangarPreviewCanvas.parentElement) hangarPreviewResize?.observe(hangarPreviewCanvas.parentElement);
      resizeHangarPreview();
    } else {
      hangarPreviewResize?.disconnect();
    }
  };

  const subpages = [hangarPage, missionsPage, equipmentPage, tutorialPage, settingsPage, playSetupPage];
  const openSubpage = (page: HTMLElement): void => {
    for (const candidate of subpages) candidate.hidden = candidate !== page;
    menuPanel.classList.add('subpage-open');
    encyclopedia.setActive(page === hangarPage && hangarTab === 'encyclopedia');
    setHangarPreviewActive(page === hangarPage && hangarTab === 'aircraft');
    if (page === settingsPage) syncSettingsPanelToggles();
  };
  const closeSubpage = (): void => {
    for (const candidate of subpages) candidate.hidden = true;
    encyclopedia.setActive(false);
    setHangarPreviewActive(false);
    menuPanel.classList.remove('subpage-open');
  };
  const setHangarTab = (tab: 'aircraft' | 'encyclopedia'): void => {
    hangarTab = tab;
    $<HTMLElement>('hangar-tab-aircraft').hidden = tab !== 'aircraft';
    $<HTMLElement>('hangar-tab-encyclopedia').hidden = tab !== 'encyclopedia';
    menuEl.querySelectorAll<HTMLButtonElement>('[data-hangar-tab]').forEach((button) => {
      button.setAttribute('aria-selected', String(button.dataset.hangarTab === tab));
    });
    if (!hangarPage.hidden) {
      encyclopedia.setActive(tab === 'encyclopedia');
      setHangarPreviewActive(tab === 'aircraft');
    }
  };
  menuEl.querySelectorAll<HTMLButtonElement>('[data-hangar-tab]').forEach((button) => {
    button.addEventListener('click', () => setHangarTab(button.dataset.hangarTab === 'encyclopedia' ? 'encyclopedia' : 'aircraft'));
  });
  // Settings page panel toggles drive the same PanelToggles state as M/V/B.
  const syncSettingsPanelToggles = (): void => {
    const datasetKeys: Record<string, string> = { map: 'showMap', nav: 'showNav', radar: 'showRadar' };
    menuEl.querySelectorAll<HTMLInputElement>('[data-panel-toggle]').forEach((input) => {
      input.checked = document.body.dataset[datasetKeys[input.dataset.panelToggle ?? '']] === '1';
    });
  };
  menuEl.querySelectorAll<HTMLInputElement>('[data-panel-toggle]').forEach((input) => {
    input.addEventListener('change', () => {
      window.dispatchEvent(new CustomEvent('cfs:panel-set', {
        detail: { panel: input.dataset.panelToggle, on: input.checked },
      }));
    });
  });
  // ---- campaign missions (Phase C) ---------------------------------------------------------
  // Progress (unlock chain + best times) persists in localStorage; a corrupt
  // save falls back to a clean progress (see parseCampaignProgress).
  let campaignProgress: CampaignProgress = parseCampaignProgress(((): string | null => {
    try { return localStorage.getItem(CAMPAIGN_STORAGE_KEY); } catch { return null; }
  })());
  const saveCampaignProgress = (): void => {
    try {
      localStorage.setItem(CAMPAIGN_STORAGE_KEY, serializeCampaignProgress(campaignProgress));
    } catch { /* storage optional */ }
  };
  let selectedMissionId: string =
    ALL_MISSIONS.find((m) => isMissionUnlocked(campaignProgress, m.id)
      && !campaignProgress.completed.includes(m.id))?.id
    ?? ALL_MISSIONS[0]?.id ?? '';
  /** Mission being flown / about to fly; null = free flight or tutorial. */
  let activeMission: MissionDefinition | null = null;
  let missionState: MissionState | null = null;
  let missionElapsedSec = 0;
  let playPlan: PlaySetupPlan | null = null;
  let playState: PlaySetupState | null = null;
  /** Play-setup run with objectives: settlement card replaces the crash card. */
  const playSettlementActive = (): boolean => Boolean(playPlan?.hasWinCondition);
  let playElapsedSec = 0;
  let missionRunId = 0;
  let missionResultShown = false;
  let missionResultPending = false;
  let missionPlayerDown = false;
  const missionStats = { hits: 0, kills: 0, missilesFired: 0, damageTaken: 0, hullPercent: 100, hullTier: '完整 INTACT' };
  interface CombatContactState {
    id: string; kind: string; faction: string; alive: boolean; position: Vec3;
  }
  let combatContacts: CombatContactState[] = [];
  let escortDestination: Vec3 | null = null;
  const missionPanelEl = $<HTMLElement>('mission-panel');
  const missionPanelTitle = $<HTMLElement>('mission-panel-title');
  const missionPanelTime = $<HTMLElement>('mission-panel-time');
  const missionPanelObjectives = $<HTMLElement>('mission-panel-objectives');
  const missionPanelDistance = $<HTMLElement>('mission-panel-distance');
  const missionResultEl = $<HTMLDivElement>('mission-result');
  let missionPanelSignature = '';

  const objectiveSummary = (mission: MissionDefinition): string =>
    mission.objectives.map((objective) => objective.kind === 'escort'
      ? objective.label
      : `${objective.label} ${objective.targetIds.length} ${objective.kind === 'destroy-air' ? '架' : '座'}`,
    ).join('；');
  const formatMissionTime = (seconds: number): string => {
    const total = Math.max(0, Math.round(seconds));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  };

  const renderMissions = (): void => {
    const host = $<HTMLElement>('mission-chapters');
    host.replaceChildren();
    for (const chapter of MISSION_CHAPTERS) {
      const section = document.createElement('section');
      section.className = 'mission-chapter';
      section.dataset.chapterId = chapter.id;
      const title = document.createElement('h3');
      title.textContent = chapter.title;
      const summary = document.createElement('p');
      summary.textContent = chapter.summary;
      section.append(title, summary);
      const list = document.createElement('div');
      list.className = 'mission-list';
      for (const mission of chapter.missions) {
        const unlocked = isMissionUnlocked(campaignProgress, mission.id);
        const completed = campaignProgress.completed.includes(mission.id);
        const best = campaignProgress.bestTimesSec[mission.id];
        const card = document.createElement('article');
        card.className = `mission-card${unlocked ? '' : ' locked'}${mission.id === selectedMissionId ? ' selected' : ''}`;
        card.dataset.missionId = mission.id;
        const heading = document.createElement('h4');
        heading.textContent = `${mission.title}${completed ? '　✓ 已完成' : unlocked ? '' : '　🔒 未解鎖'}`;
        const type = document.createElement('small');
        type.textContent = `${MISSION_TYPE_LABELS[mission.type]} · 目標：${objectiveSummary(mission)} · 時限 ${formatMissionTime(mission.timeLimitSec)}${best ? ` · 最佳 ${formatMissionTime(best)}` : ''}`;
        const text = document.createElement('p');
        text.textContent = mission.summary;
        const actions = document.createElement('div');
        actions.className = 'mission-actions';
        const briefingBtn = document.createElement('button');
        briefingBtn.type = 'button';
        briefingBtn.className = 'ghost';
        briefingBtn.textContent = '簡報 / BRIEFING';
        briefingBtn.addEventListener('click', () => {
          selectedMissionId = mission.id;
          renderMissions();
          host.querySelector('.mission-briefing')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        const launchBtn = document.createElement('button');
        launchBtn.type = 'button';
        launchBtn.className = 'primary';
        launchBtn.textContent = completed ? '再次出擊' : '出擊 / LAUNCH';
        launchBtn.disabled = !unlocked;
        launchBtn.title = unlocked ? '' : '完成上一關後解鎖';
        launchBtn.addEventListener('click', () => {
          enterImmersive();
          startMission(mission, false);
        });
        actions.append(briefingBtn, launchBtn);
        card.append(heading, type, text, actions);
        list.append(card);
      }
      section.append(list);
      host.append(section);
    }
    const mission = findMission(selectedMissionId);
    if (!mission) return;
    const unlocked = isMissionUnlocked(campaignProgress, mission.id);
    const suggested = aircraftRegistry.find(mission.aircraftKey);
    const loadoutSummary = summarizeLoadout(aircraft, selection);
    const briefing = document.createElement('section');
    briefing.className = 'mission-briefing';
    briefing.dataset.missionId = mission.id;
    const heading = document.createElement('h3');
    heading.textContent = `簡報 · ${mission.title}（${MISSION_TYPE_LABELS[mission.type]}）`;
    const story = document.createElement('p');
    story.textContent = mission.briefing;
    const objectives = document.createElement('ul');
    for (const objective of mission.objectives) {
      const item = document.createElement('li');
      item.textContent = objective.kind === 'escort'
        ? `${objective.label}（護送對象被擊落即失敗）`
        : `${objective.label}：${objective.targetIds.length} ${objective.kind === 'destroy-air' ? '架' : '座'}`;
      objectives.append(item);
    }
    const limit = document.createElement('li');
    limit.textContent = `時限 ${formatMissionTime(mission.timeLimitSec)}；本機墜毀／提前降落／超時判失敗，失敗可重試。`;
    objectives.append(limit);
    const hint = document.createElement('p');
    hint.textContent = `建議機型：${suggested?.displayName ?? mission.aircraftKey}。${mission.loadoutHint}`;
    const current = document.createElement('p');
    current.textContent = loadoutSummary.ok
      ? `目前機型與裝備：${aircraft.displayName} · 飛彈 ${loadoutSummary.missileCount} 枚 · 莢艙 ${loadoutSummary.podIds.length} 個（裝備頁選配會原樣帶進任務）。`
      : `目前裝備超限（${loadoutSummary.problems.join('；')}），請先到裝備頁調整，或套用建議配裝。`;
    const actions = document.createElement('div');
    actions.className = 'mission-actions';
    const launchCurrent = document.createElement('button');
    launchCurrent.type = 'button';
    launchCurrent.className = 'primary';
    launchCurrent.textContent = '以目前機型與裝備出擊';
    launchCurrent.disabled = !unlocked;
    launchCurrent.addEventListener('click', () => {
      enterImmersive();
      startMission(mission, false);
    });
    const launchRecommended = document.createElement('button');
    launchRecommended.type = 'button';
    launchRecommended.className = 'ghost';
    launchRecommended.textContent = `套用建議機型與配裝出擊（${suggested?.displayName ?? ''}）`;
    launchRecommended.title = '切換到建議機型並覆寫該機型的裝備選配';
    launchRecommended.disabled = !unlocked;
    launchRecommended.addEventListener('click', () => {
      enterImmersive();
      startMission(mission, true);
    });
    actions.append(launchCurrent, launchRecommended);
    briefing.append(heading, story, objectives, hint, current, actions);
    if (!unlocked) {
      const lockedNote = document.createElement('p');
      lockedNote.textContent = '🔒 尚未解鎖：先完成上一關。';
      briefing.append(lockedNote);
    }
    host.append(briefing);
  };
  renderMissions();
  let aircraftView: AircraftView | null = null;
  let dropTanksJettisoned = false;
  window.addEventListener('cfs:pod-jettison', (event) => {
    const d = (event as CustomEvent<{
      removedMassKg?: number; removedCd0?: number; removedFuelKg?: number;
    }>).detail;
    dropTanksJettisoned = true;
    physicsRef?.setStores(
      -(d?.removedMassKg ?? 0), -(d?.removedCd0 ?? 0), d?.removedFuelKg ?? 0);
    syncRuntimeLoadout();
  });
  const syncRuntimeLoadout = (definition: AircraftDefinition = aircraft): void => {
    const stationKinds = new Map(stationsFor(definition).map((station) => [station.id, station.kind]));
    const stores = Object.entries(selection.stations)
      .filter((entry): entry is [string, string] => Boolean(entry[1])
        && !(dropTanksJettisoned && entry[1] === 'drop-tank'))
      .map(([stationId, storeId]) => ({
        id: storeId,
        color: STORE_CATALOG[storeId]?.color ?? '#ffc56b',
        stationKind: stationKinds.get(stationId) ?? 'wing-inner',
      }));
    aircraftView?.setStores(definition, stores);
  };
  const renderLoadout = (): void => {
    const focusedStation = document.activeElement instanceof HTMLSelectElement
      ? document.activeElement.dataset.stationId
      : undefined;
    renderLoadoutPage(loadoutRoot, aircraft, selection, {
      onChange: (next) => applySelection(next),
      onResetDefault: () => applySelection(defaultLoadout(aircraft)),
      onClear: () => applySelection(clearedLoadout(aircraft)),
    });
    if (focusedStation) {
      loadoutRoot.querySelector<HTMLSelectElement>(`select[data-station-id="${focusedStation}"]`)?.focus();
    }
  };
  /**
   * Apply a selection everywhere it matters: persistence (per aircraft),
   * the dataset channel the combat layer reads (`loadout` JSON plus derived
   * `pods` / `equipment` mirrors), runtime store models, physics scalars,
   * and the home summary / takeoff gate.
   */
  const applySelection = (next: LoadoutSelection): void => {
    selection = next;
    selectionCache.set(aircraft.key, next);
    try { localStorage.setItem(loadoutStorageKey(aircraft.key), serializeLoadoutSelection(next)); } catch { /* storage optional */ }
    const summary = summarizeLoadout(aircraft, next);
    document.body.dataset.loadout = serializeLoadoutSelection(next);
    document.body.dataset.pods = summary.podIds.join(',');
    document.body.dataset.equipment = next.activeWeaponId ?? '';
    window.dispatchEvent(new CustomEvent('cfs:loadout-change', { detail: { selection: next } }));
    syncRuntimeLoadout();
    renderLoadout();
    updateHomeSummary();
    if (physicsRef && mode === 'menu') physicsRef.setAircraft(playerPhysicsArray());
  };
  const applyAircraftChoice = (key: string): void => {
    const next = aircraftRegistry.find(key);
    if (!next || next === aircraft) return;
    aircraft = next;
    selection = selectionFor(next);
    hangarPreviewSelected = next;
    setHangarPreviewModel(next);
    aircraftView?.setAircraft(next);
    physics.setAircraft(playerPhysicsArray(aircraft));
    window.dispatchEvent(new CustomEvent('cfs:aircraft', { detail: aircraft.key }));
    physics.pause();
    input.reset(aircraft.startThrottle);
    showAircraft();
    try { localStorage.setItem('cfs.aircraft', aircraft.key); } catch { /* storage optional */ }
    renderHangar();
    applySelection(selection);
  };
  let hangarRoster: HTMLDivElement | null = null;
  let hangarDetailTitle: HTMLElement | null = null;
  let hangarDetailRole: HTMLElement | null = null;
  let hangarDetailDescription: HTMLElement | null = null;
  let hangarDetailFeatures: HTMLElement | null = null;
  let hangarDetailSpecs: HTMLDivElement | null = null;
  let hangarDetailMetrics: HTMLDivElement | null = null;
  let hangarUseButton: HTMLButtonElement | null = null;

  const updateHangarDetail = (): void => {
    const item = hangarPreviewSelected;
    if (!hangarDetailTitle || !hangarDetailRole || !hangarDetailDescription || !hangarDetailFeatures || !hangarDetailSpecs || !hangarDetailMetrics || !hangarUseButton) return;
    hangarDetailTitle.textContent = item.displayName;
    hangarDetailRole.textContent = item.role;
    hangarDetailDescription.textContent = item.description;
    hangarDetailFeatures.textContent = item.features || '原創機型設定';
    hangarDetailSpecs.replaceChildren();
    const s = item.specs;
    const facts: Array<[string, string]> = [
      ['EMPTY MASS', Math.round(s.emptyMassKg).toLocaleString('en-US') + ' kg'],
      ['MAX TAKEOFF', Math.round(s.mtowKg).toLocaleString('en-US') + ' kg'],
      ['FUEL', Math.round(s.fuelKg).toLocaleString('en-US') + ' kg'],
      ['PAYLOAD', Math.round(s.payloadKg).toLocaleString('en-US') + ' kg'],
    ];
    for (const fact of facts) {
      const cell = document.createElement('div');
      cell.className = 'hangar-fact';
      const label = document.createElement('span');
      label.textContent = fact[0];
      const value = document.createElement('strong');
      value.textContent = fact[1];
      cell.append(label, value);
      hangarDetailSpecs.append(cell);
    }
    hangarDetailMetrics.replaceChildren();
    const all = aircraftRegistry.list();
    const metrics: Array<{ label: string; value: number; max: number; suffix: string; digits: number }> = [
      { label: 'MAX MACH', value: item.maxMach, max: Math.max(...all.map((a) => a.maxMach)), suffix: ' M', digits: 2 },
      { label: 'SERVICE CEILING', value: s.ceilingM, max: Math.max(...all.map((a) => a.specs.ceilingM)), suffix: ' m', digits: 0 },
      { label: 'COMBAT RADIUS', value: s.rangeKm, max: Math.max(...all.map((a) => a.specs.rangeKm)), suffix: ' km', digits: 0 },
      { label: 'THRUST', value: s.thrustKN, max: Math.max(...all.map((a) => a.specs.thrustKN)), suffix: ' kN', digits: 0 },
    ];
    for (const metric of metrics) {
      const row = document.createElement('div');
      row.className = 'hangar-metric';
      const header = document.createElement('div');
      header.className = 'hangar-metric-head';
      const label = document.createElement('span');
      label.textContent = metric.label;
      const value = document.createElement('strong');
      value.textContent = metric.value.toFixed(metric.digits) + metric.suffix;
      const track = document.createElement('div');
      track.className = 'hangar-metric-track';
      const fill = document.createElement('i');
      fill.style.width = Math.max(0, Math.min(100, metric.max > 0 ? metric.value / metric.max * 100 : 0)) + '%';
      track.append(fill);
      header.append(label, value);
      row.append(header, track);
      hangarDetailMetrics.append(row);
    }
    hangarUseButton.textContent = item.key === aircraft.key ? '目前使用中 / IN USE' : '使用此機型 / SELECT AIRCRAFT';
    hangarUseButton.disabled = item.key === aircraft.key;
    hangarRoster?.querySelectorAll<HTMLButtonElement>('[data-aircraft-key]').forEach((button) => {
      const active = button.dataset.aircraftKey === item.key;
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };

  const renderHangar = (): void => {
    if (!hangarRoster) {
      hangarGrid.className = 'hangar-layout';
      const rosterPanel = document.createElement('aside');
      rosterPanel.className = 'hangar-roster';
      const rosterHeading = document.createElement('div');
      rosterHeading.className = 'hangar-roster-heading';
      rosterHeading.textContent = 'FLEET ROSTER / 機隊';
      hangarRoster = document.createElement('div');
      hangarRoster.className = 'hangar-roster-list';
      rosterPanel.append(rosterHeading, hangarRoster);

      const detail = document.createElement('section');
      detail.className = 'hangar-detail';
      const head = document.createElement('div');
      head.className = 'hangar-detail-heading';
      const titleWrap = document.createElement('div');
      const eyebrow = document.createElement('p');
      eyebrow.className = 'hangar-eyebrow';
      eyebrow.textContent = 'AIRFRAME PROFILE / 機型資料';
      hangarDetailTitle = document.createElement('h3');
      hangarDetailRole = document.createElement('p');
      hangarDetailRole.className = 'hangar-role';
      titleWrap.append(eyebrow, hangarDetailTitle, hangarDetailRole);
      head.append(titleWrap);

      const viewer = document.createElement('div');
      viewer.className = 'hangar-viewer';
      const canvas = document.createElement('canvas');
      canvas.className = 'hangar-model-canvas';
      canvas.setAttribute('aria-label', '可旋轉縮放的飛機 3D 模型');
      const hint = document.createElement('span');
      hint.className = 'hangar-viewer-hint';
      hint.textContent = 'DRAG TO ROTATE · SCROLL TO ZOOM';
      viewer.append(canvas, hint);

      const factsLabel = document.createElement('p');
      factsLabel.className = 'hangar-section-label';
      factsLabel.textContent = 'AIRFRAME DATA / 機體數據';
      hangarDetailSpecs = document.createElement('div');
      hangarDetailSpecs.className = 'hangar-facts';
      const metricsLabel = document.createElement('p');
      metricsLabel.className = 'hangar-section-label';
      metricsLabel.textContent = 'PERFORMANCE INDEX / 性能指標';
      hangarDetailMetrics = document.createElement('div');
      hangarDetailMetrics.className = 'hangar-metrics';
      hangarDetailDescription = document.createElement('p');
      hangarDetailDescription.className = 'hangar-description';
      hangarDetailFeatures = document.createElement('p');
      hangarDetailFeatures.className = 'hangar-features';
      hangarUseButton = document.createElement('button');
      hangarUseButton.type = 'button';
      hangarUseButton.className = 'primary hangar-use';
      hangarUseButton.addEventListener('click', () => applyAircraftChoice(hangarPreviewSelected.key));
      detail.append(head, viewer, factsLabel, hangarDetailSpecs, metricsLabel, hangarDetailMetrics, hangarDetailDescription, hangarDetailFeatures, hangarUseButton);
      hangarGrid.replaceChildren(rosterPanel, detail);

      const style = document.createElement('style');
      style.textContent = '.hangar-layout{display:grid;grid-template-columns:minmax(155px,.62fr) minmax(0,2fr);gap:14px;min-height:520px;margin:14px 0}.hangar-roster{min-height:0;display:flex;flex-direction:column;border:1px solid rgba(125,255,154,.2);background:rgba(5,17,12,.55)}.hangar-roster-heading,.hangar-section-label{margin:0;padding:11px 12px;color:#8db9a1;font:10px ui-monospace,monospace;letter-spacing:.14em;border-bottom:1px solid rgba(125,255,154,.14)}.hangar-roster-list{overflow:auto;max-height:570px;padding:6px;display:flex;flex-direction:column;gap:4px}.hangar-roster-list button{width:100%;padding:10px 9px;text-align:left;font:11px ui-monospace,monospace;background:rgba(18,39,30,.65);border-color:rgba(125,255,154,.12);white-space:normal}.hangar-roster-list button.selected{color:#e3ffed;border-color:#8affb1;background:rgba(82,145,107,.3)}.hangar-detail{min-width:0;display:flex;flex-direction:column;gap:9px}.hangar-detail-heading h3{margin:0;color:#e5fff0;font-size:23px}.hangar-eyebrow,.hangar-section-label{padding:0;border:0;margin:0;color:#8db9a1;font:9px ui-monospace,monospace;letter-spacing:.16em}.hangar-role{margin:4px 0 0;color:#b3d5c0;font-size:12px}.hangar-viewer{position:relative;height:clamp(210px,34vh,330px);overflow:hidden;border:1px solid rgba(125,255,154,.24);border-radius:5px;background:radial-gradient(ellipse at 50% 45%,#1a3029,#07110f 76%)}.hangar-model-canvas{display:block;width:100%;height:100%;touch-action:none;cursor:grab}.hangar-model-canvas:active{cursor:grabbing}.hangar-viewer-hint{position:absolute;right:10px;bottom:8px;color:rgba(193,224,205,.58);font:8px ui-monospace,monospace;pointer-events:none}.hangar-facts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}.hangar-fact{padding:9px 8px;background:rgba(125,255,154,.045);border:1px solid rgba(125,255,154,.13);display:flex;flex-direction:column;gap:4px;min-width:0}.hangar-fact span{color:#8db9a1;font:8px ui-monospace,monospace;letter-spacing:.08em}.hangar-fact strong{color:#e6fff0;font:600 12px ui-monospace,monospace;overflow-wrap:anywhere}.hangar-metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 16px}.hangar-metric-head{display:flex;justify-content:space-between;gap:8px;margin-bottom:5px;color:#a6cbb4;font:9px ui-monospace,monospace}.hangar-metric-head strong{color:#e6fff0;font-weight:600}.hangar-metric-track{height:5px;background:rgba(255,255,255,.1);overflow:hidden;border-radius:4px}.hangar-metric-track i{display:block;height:100%;background:linear-gradient(90deg,#39765b,#a0f4b5);box-shadow:0 0 9px rgba(125,255,154,.25)}.hangar-description{margin:0;color:rgba(225,242,230,.78);font-size:12px;line-height:1.65}.hangar-features{margin:0;color:#9cc8aa;font:10px/1.6 ui-monospace,monospace}.hangar-use{width:100%;padding:12px}.hangar-use:disabled{opacity:.65;cursor:default}@media(max-width:720px),(max-height:520px){.hangar-layout{grid-template-columns:minmax(100px,.58fr) minmax(0,1.6fr);gap:7px;min-height:0}.hangar-roster-list{max-height:400px;padding:4px}.hangar-roster-list button{padding:8px 5px;font-size:9px}.hangar-detail-heading h3{font-size:17px}.hangar-viewer{height:190px}.hangar-facts{grid-template-columns:repeat(2,minmax(0,1fr))}.hangar-metrics{grid-template-columns:1fr;gap:7px}.hangar-fact strong{font-size:10px}.hangar-section-label{font-size:8px}}@media(max-width:560px) and (orientation:portrait){.hangar-layout{grid-template-columns:minmax(0,1fr)}.hangar-roster-list{flex-direction:row;overflow-x:auto;max-height:none}.hangar-roster-list button{flex:0 0 auto;width:auto}.hangar-viewer{height:190px}}@media(max-width:430px) and (orientation:landscape){.hangar-layout{grid-template-columns:94px minmax(0,1fr)}.hangar-viewer{height:165px}.hangar-roster-list button{font-size:8px}.hangar-detail-heading h3{font-size:15px}}';
      document.head.append(style);
      hangarRoster.replaceChildren();
      for (const item of aircraftRegistry.list()) {
        const entry = document.createElement('button');
        entry.type = 'button';
        entry.dataset.aircraftKey = item.key;
        entry.textContent = item.displayName;
        entry.addEventListener('click', () => {
          setHangarPreviewModel(item);
          updateHangarDetail();
        });
        hangarRoster.append(entry);
      }
      ensureHangarPreview(canvas);
    }
    updateHangarDetail();
  };
  renderHangar();
  // Publish the initial selection before physics/combat start so both read
  // the same loadout (dataset.loadout / pods / equipment).
  applySelection(selection);
  for (const item of MAIN_NAV) {
    if (!item.pageId) continue;
    const page = $<HTMLElement>(item.pageId);
    navButtons.get(item.id)?.addEventListener('click', () => {
      if (item.id === 'missions') renderMissions();
      openSubpage(page);
    });
  }
  menuEl.querySelectorAll<HTMLButtonElement>('[data-page-back]').forEach((button) => button.addEventListener('click', closeSubpage));

  const physics = new PhysicsClient();
  physicsRef = physics;
  const wasmUrl = new URL(`${import.meta.env.BASE_URL}wasm/physics_engine.wasm`, location.href).href;
  const [handle] = await Promise.all([createRenderer(stage, forced), physics.start(wasmUrl, playerPhysicsArray(aircraft))]);
  const { renderer, fallbackLog } = handle;
  handle.canvas.style.position = 'absolute';
  handle.canvas.style.inset = '0';
  handle.canvas.style.zIndex = '0';
  physics.pause(); // the sim only runs while a flight is in progress

  $<HTMLElement>('spec-backend').textContent = renderer.backend === 'webgpu' ? 'WebGPU' : 'WebGL 2';

  const hud = new Hud(hudCanvas);
  const input = new KeyboardControls(aircraft.startThrottle);
  window.addEventListener('cfs:throttle-set', (event) => {
    const value = (event as CustomEvent<{ value?: number }>).detail?.value;
    if (typeof value === 'number' && Number.isFinite(value)) {
      input.setThrottle(Math.max(0, Math.min(1, value)));
      noteManualThrottleInput();
    }
  });
  const dynRes = new DynamicResolution();
  const rig = new CameraRig();
  const audio = new WarningAudio();
  const engineAudio = new EngineAudio();
  const environmentAudio = new EnvironmentAudio();
  const combatAudio = new CombatAudio();
  // Audio: persisted master/engine/effects/warnings volumes, unlocked by the
  // first gesture anywhere (not just Start) and resumed on foreground return.
  let audioSettings: AudioSettings = loadAudioSettings();
  const applyAudioSettings = (next: AudioSettings): void => {
    audioSettings = saveAudioSettings(next);
    audio.setVolumes(audioSettings);
    engineAudio.setVolumes(audioSettings);
    environmentAudio.setVolumes(audioSettings);
    combatAudio.setVolumes(audioSettings);
    document.querySelectorAll<HTMLInputElement>('[data-audio-volume]').forEach((input) => {
      const key = input.dataset.audioVolume as keyof Omit<AudioSettings, 'muted'>;
      input.value = String(Math.round(audioSettings[key] * 100));
      const out = document.querySelector<HTMLOutputElement>(`[data-audio-output="${key}"]`);
      if (out) out.textContent = `${Math.round(audioSettings[key] * 100)}%`;
    });
    const mute = document.querySelector<HTMLInputElement>('[data-audio-muted]');
    if (mute) mute.checked = audioSettings.muted;
  };
  applyAudioSettings(audioSettings);
  const unlockAllAudio = (): void => {
    audio.unlock(); engineAudio.unlock(); environmentAudio.unlock(); combatAudio.unlock();
  };
  installAudioUnlock([unlockAllAudio]);
  document.querySelectorAll<HTMLInputElement>('[data-audio-volume]').forEach((input) => {
    input.addEventListener('input', () => {
      const key = input.dataset.audioVolume as keyof Omit<AudioSettings, 'muted'>;
      applyAudioSettings({ ...audioSettings, [key]: Number(input.value) / 100 });
    });
  });
  document.querySelector<HTMLInputElement>('[data-audio-muted]')?.addEventListener('change', (event) => {
    applyAudioSettings({ ...audioSettings, muted: (event.target as HTMLInputElement).checked });
  });
  // D6 effects quality: persisted setting, broadcast so the exhaust /
  // projectile scenes re-tier their particle budgets live.
  const effectsQualitySelect = document.querySelector<HTMLSelectElement>('[data-effects-quality]');
  if (effectsQualitySelect) {
    // storedEffectsQuality/clearEffectsQuality swallow storage failures
    // (privacy mode etc.) like every other persisted setting.
    effectsQualitySelect.value = storedEffectsQuality() ?? 'auto';
    effectsQualitySelect.addEventListener('change', () => {
      const value = effectsQualitySelect.value;
      if (value === 'low' || value === 'medium' || value === 'high') {
        saveEffectsQuality(value as EffectsQuality);
      } else {
        clearEffectsQuality();
      }
      window.dispatchEvent(new CustomEvent('cfs:effects-quality', { detail: { quality: loadEffectsQuality() } }));
    });
  }
  // Display settings: cockpit/MFD brightness + font scale, live-applied.
  {
    const cur = loadDisplaySettings();
    document.querySelectorAll<HTMLInputElement>('[data-display-setting]').forEach((input) => {
      const key = input.dataset.displaySetting as 'cockpitBrightness'|'mfdBrightness'|'fontScale';
      input.value = String(cur[key]);
      const out = document.querySelector<HTMLOutputElement>(`[data-display-output="${key}"]`);
      if (out) out.textContent = `${Math.round(cur[key]*100)}%`;
      input.addEventListener('input', () => {
        const next = applyDisplaySettings({ ...loadDisplaySettings(), [key]: Number(input.value) });
        if (out) out.textContent = `${Math.round(next[key]*100)}%`;
      });
    });
  }
  document.getElementById('btn-audio-test')?.addEventListener('click', () => {
    unlockAllAudio();
    // preview: CombatAudio is disabled outside a flight, so a plain emit
    // would be gated silent in the menu; preview bypasses only that gate.
    emitSound('decision-height', { preview: true });
    emitSound('ui-confirm', { preview: true });
  });
  window.addEventListener('cfs:incoming-missile', () => emitSound('incoming-warning'));
  const look = new FreeLook();
  const cockpit = mountCockpitShell();
  cockpit.setAircraft(aircraft.key);
  aircraftView = new AircraftView(stage, renderer);
  aircraftView.setAircraft(aircraft);
  syncRuntimeLoadout();
  aircraftView.setVisible(false);
  let visualGear = 0;
  let visualCanopy = 0;
  /** Battle damage: gear actuator / autopilot health (cfs:player-damage). */
  let damageGearOk = true;
  let damageAutopilotOk = true;
  window.addEventListener('cfs:gear-toggle', () => {
    if (!damageGearOk && mode === 'flying') {
      // Actuator dead: gear stays where it is. Message goes through the
      // combat message channel via a synthetic denied sound + dataset flag.
      document.body.dataset.gearFault = 'true';
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      window.dispatchEvent(new CustomEvent('cfs:gear-fault', { detail: { down: visualGear > 0.5 } }));
      return;
    }
    visualGear = visualGear < 0.5 ? 1 : 0;
    document.body.dataset.gearDown = String(visualGear > 0.5);
    window.dispatchEvent(new CustomEvent('cfs:gear-state', { detail: { down: visualGear > 0.5 } }));
  });

  // In-flight canopy opening is deliberately a hold-to-confirm action. This is a
  // simulator safety affordance; it does not expose a real-aircraft procedure.
  const canopyConfirm = document.createElement('aside');
  canopyConfirm.id = 'canopy-confirm';
  canopyConfirm.innerHTML = '<div class="canopy-confirm-card"><b>CANOPY INTERLOCK</b><span>空中開啟座艙罩？長按確認 1 秒</span><button type="button">按住以確認開啟</button><small>放開即取消</small></div>';
  const canopyStyle = document.createElement('style');
  canopyStyle.textContent = `#canopy-confirm{position:fixed;inset:0;z-index:80;display:none;place-items:center;background:rgba(0,0,0,.72);font:12px ui-monospace,monospace;color:#e8f5ec}#canopy-confirm.on{display:grid}#canopy-confirm .canopy-confirm-card{display:flex;flex-direction:column;gap:12px;width:min(340px,calc(100vw - 36px));padding:20px;border:1px solid #d6a45c;background:linear-gradient(160deg,#1b2922,#050a08);box-shadow:0 14px 50px #000;text-align:center}#canopy-confirm b{color:#ffc56b;letter-spacing:.14em}#canopy-confirm button{min-height:54px;border:1px solid #ffc56b;background:linear-gradient(#584326,#21170b);color:#fff0d2;font:700 12px ui-monospace,monospace;touch-action:none}#canopy-confirm button.holding{background:#8a5d24;box-shadow:inset 0 0 0 3px #ffc56b}#canopy-confirm small{color:#9ba99f}`;
  document.head.append(canopyStyle);
  document.body.append(canopyConfirm);
  const canopyConfirmButton = canopyConfirm.querySelector('button')!;
  let canopyHoldTimer = 0;
  const closeCanopyConfirm = (): void => {
    window.clearTimeout(canopyHoldTimer);
    canopyHoldTimer = 0;
    canopyConfirm.classList.remove('on');
    canopyConfirmButton.classList.remove('holding');
  };
  const applyCanopy = (open: boolean): void => {
    visualCanopy = open ? 1 : 0;
    document.body.dataset.canopyOpen = String(open);
    // Drive both the visible canopy animation and the WASM aerodynamic model.
    aircraftView?.setControls({ canopy: visualCanopy });
    physics.setCanopy(open);
    window.dispatchEvent(new CustomEvent('cfs:canopy-state', { detail: { open, parasiteDragCd: open ? 0.045 : 0 } }));
  };
  const requestCanopyToggle = (): void => {
    if (visualCanopy > 0.5) { applyCanopy(false); return; }
    const airborne = Boolean(lastSnap && !lastSnap.landed && lastSnap.altitude > 10);
    if (!airborne) { applyCanopy(true); return; }
    canopyConfirm.classList.add('on');
  };
  canopyConfirmButton.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    canopyConfirmButton.setPointerCapture(event.pointerId);
    canopyConfirmButton.classList.add('holding');
    canopyHoldTimer = window.setTimeout(() => {
      applyCanopy(true);
      closeCanopyConfirm();
    }, 1000);
  });
  const cancelCanopyHold = (): void => {
    if (canopyHoldTimer) closeCanopyConfirm();
  };
  canopyConfirmButton.addEventListener('pointerup', cancelCanopyHold);
  canopyConfirmButton.addEventListener('pointercancel', cancelCanopyHold);
  canopyConfirmButton.addEventListener('lostpointercapture', cancelCanopyHold);
  canopyConfirm.addEventListener('pointerdown', (event) => {
    if (event.target === canopyConfirm) closeCanopyConfirm();
  });
  window.addEventListener('cfs:canopy-toggle', requestCanopyToggle);
  window.addEventListener('cfs:canopy-state', (event) => {
    const open = Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open);
    environmentAudio.setCanopyOpen(open);
  });
  new PanelToggles();
  new NavigationDisplay();
  new CockpitSceneControls(stage, aircraftView, aircraft.key);
  window.addEventListener('cfs:look-recenter', () => { tutorial.note('recenter'); look.recenter(); });
  const touchMode = isTouchDevice();
  document.body.classList.toggle('touch', touchMode);
  window.dispatchEvent(new Event('cfs:touch-mode'));
  const touch = new TouchControls(document.body);
  touch.show(true); // visibility is driven by body[data-mode] in CSS
  hud.compact = touchMode;
  window.addEventListener('cfs:viewport', (event) => {
    hud.compact = touchMode || (event as CustomEvent<{ compactHud?: boolean }>).detail?.compactHud === true;
  });
  if (touchMode) {
    input.touch = touch.axes;
    touch.onThrottle = (v) => { input.setThrottle(v); noteManualThrottleInput(); };
    touch.onRecenter = () => { tutorial.note('recenter'); look.recenter(); };
    touch.onPause = () => pauseFlight();
    tutorialEl.style.pointerEvents = 'auto';
    $<HTMLElement>('tutorial-skip').textContent = '點此略過';
    tutorialEl.addEventListener('click', (e) => {
      if (e.target instanceof HTMLButtonElement) return;
      if (tutorialOn && mode === 'flying') tutorial.skip();
    });
  }
  /** Fullscreen + landscape lock where the browser allows it (must run inside the tap handler). */
  const enterImmersive = (): void => {
    if (!touchMode) return;
    try {
      void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).then(
        () => (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape').catch(() => undefined),
        () => undefined,
      );
    } catch {
      /* unsupported (iOS Safari): the rotate hint still covers portrait */
    }
  };
  let lastWaypoint: { x: number; z: number } | null = { ...INITIAL_WAYPOINT };
  const tutorialFlags: Record<TutorialFlag, boolean> = {
    map: document.body.dataset.showMap === '1',
    nav: document.body.dataset.showNav === '1',
    radar: document.body.dataset.showRadar === '1',
    autopilot: false,
    landingGuide: false,
    gearDown: true,
    autoland: false,
  };
  let gamepadConnected = false;
  let pendingTutorialStep: string | null = null;
  const setTutorialFlag = (flag: TutorialFlag, on: boolean): void => {
    tutorialFlags[flag] = on;
    tutorial.setFlag(flag, on);
  };
  const doneChapters = new Set<string>(((): string[] => {
    try {
      const saved = JSON.parse(localStorage.getItem('cfs.tutorial.done') ?? '[]') as string[];
      return migrateTutorialDoneIds(Array.isArray(saved) ? saved : []);
    } catch { return []; }
  })());
  let tutorialChapter = 0;
  const makeTutorial = (chapter: number): Tutorial => {
    const t = new Tutorial(chapterSteps(TUTORIAL_CHAPTERS[chapter], { afterburner: aircraft.hasAfterburner, touch: touchMode, gamepad: gamepadConnected }));
    t.setWaypoint(lastWaypoint);
    for (const [flag, on] of Object.entries(tutorialFlags)) t.setFlag(flag as TutorialFlag, on);
    return t;
  };
  let tutorial = new Tutorial();
  let tutorialOn = false;
  let tutorialView: TutorialView | null = null;
  /** True while the tutorial (not the pilot) has the autopilot engaged for a reading page. */
  let tutorialHoldsAutopilot = false;
  let lastSent: ControlInput = { ...input.state, throttle: -1 }; // force first send

  // ---- flight bookkeeping -------------------------------------------------------------------
  let lastSnap: AircraftSnapshot | null = null;
  let frozenSnap: AircraftSnapshot | null = null;
  let crashedAtMs = 0;
  let transitioning = false;
  const stats = { maxKt: 0, maxG: 0, minAlt: Infinity, preCrashKt: 0 };
  let wasLanded = false;
  let prevThrottleForSound = 0;
  const autopilot = { enabled: false, mode: 'hold' as 'hold' | 'follow' | 'autoland', targetId: null as string | null, targetAltitude: 3000, targetHeading: 0, throttle: 0.55, altitudeGain: 0.00018, pitchDamping: 0.62, rollGain: 0.9, headingGain: 0.22, yawDamping: 0.14, stickOverride: false, lastStickInputAt: 0, throttleManual: false, lastThrottleInputAt: 0 };
  // ---- autoland (blind landing): flies the active LANDING GUIDE approach down to touchdown ----
  let landingGuidance: LandingGuidance | null = null;
  let autolandState = createAutolandState();
  let lastAutolandAt = 0;
  window.addEventListener('cfs:landing-guidance', (event) => {
    landingGuidance = (event as CustomEvent<LandingGuidance | null>).detail ?? null;
  });
  type AutolandStatus = 'off' | 'armed' | 'engaged' | 'captured' | 'locked' | 'go-around';
  let lastAutolandStatus: AutolandStatus = 'off';
  const publishAutoland = (status: AutolandStatus, text: string): void => {
    lastAutolandStatus = status;
    window.dispatchEvent(new CustomEvent('cfs:autoland-state', { detail: { status, text } }));
  };
  /** Shared autoland eligibility (ils.ts): same answer for toggle, HUD and tutorial. */
  const autolandEligibility = () => {
    const g = landingGuidance;
    const vStall = currentStallSpeed();
    return assessAutoland({
      hasGuidance: Boolean(g),
      ils: g?.ils ?? null,
      distanceAlong: g?.distanceAlong ?? 0,
      lateralError: g?.lateralError ?? 0,
      glideError: g?.glideError ?? 0,
      speed: g?.speed ?? lastSnap?.airspeed ?? 0,
      stallSpeed: vStall,
      maxStallSpeed: MAX_AUTOLAND_STALL_SPEED,
      approachSpeed: approachSpeed(vStall),
    });
  };
  const currentStallSpeed = (): number => (lastSnap ? stallSpeed(aircraft.physics, lastSnap.fuel) : Number.NaN);
  let followTarget: { id: string; kind: string; alive: boolean; position: Vec3; velocity: Vec3 } | null = null;
  document.body.dataset.autopilot = 'false';
  window.addEventListener('cfs:autopilot-config', (event) => {
    const cfg = (event as CustomEvent<{ targetAltitude?: number; targetHeading?: number; throttle?: number; altitudeGain?: number; headingGain?: number }>).detail;
    if (Number.isFinite(cfg?.targetAltitude)) autopilot.targetAltitude = cfg.targetAltitude!;
    if (Number.isFinite(cfg?.targetHeading)) autopilot.targetHeading = cfg.targetHeading!;
    if (Number.isFinite(cfg?.throttle)) autopilot.throttle = Math.max(0.2, Math.min(1, cfg.throttle!));
    if (Number.isFinite(cfg?.altitudeGain)) autopilot.altitudeGain = Math.max(0.00005, Math.min(0.0005, cfg.altitudeGain!));
    if (Number.isFinite(cfg?.headingGain)) autopilot.headingGain = Math.max(0.05, Math.min(0.5, cfg.headingGain!));
  });
  const publishAutopilotState = (): void => {
    document.body.dataset.autopilot = String(autopilot.enabled);
    window.dispatchEvent(new CustomEvent('cfs:autopilot-state', { detail: { enabled: autopilot.enabled, mode: autopilot.mode, targetId: autopilot.targetId, manualOverride: autopilot.stickOverride, throttleMode: autopilot.throttleManual ? 'manual' : 'auto' } }));
  };
  window.addEventListener('cfs:follow-target-state', (event) => {
    const detail = (event as CustomEvent<{ id?: string; kind?: string; alive?: boolean; position?: Vec3; velocity?: Vec3 } | null>).detail;
    followTarget = detail && typeof detail.id === 'string' && Array.isArray(detail.position) && Array.isArray(detail.velocity)
      ? { id: detail.id, kind: detail.kind ?? '', alive: Boolean(detail.alive), position: [...detail.position] as Vec3, velocity: [...detail.velocity] as Vec3 }
      : null;
    if (autopilot.enabled && autopilot.mode === 'follow' &&
        (!followTarget?.alive || followTarget.kind !== 'air' || followTarget.id !== autopilot.targetId)) {
      autopilot.enabled = false;
      autopilot.mode = 'hold';
      autopilot.targetId = null;
      publishAutopilotState();
    }
  });
  const noteManualStickInput = (): void => {
    if (!autopilot.enabled) return;
    autopilot.stickOverride = true;
    autopilot.lastStickInputAt = performance.now();
  };
  const noteManualThrottleInput = (): void => {
    if (!autopilot.enabled || autopilot.mode !== 'follow') return;
    autopilot.throttleManual = true;
    autopilot.lastThrottleInputAt = performance.now();
    publishAutopilotState();
  };
  const disengageAutopilot = (): void => {
    setTutorialFlag('autoland', false);
    if (!autopilot.enabled) return;
    autopilot.enabled = false;
    autopilot.mode = 'hold';
    autopilot.targetId = null;
    autopilot.stickOverride = false;
    autopilot.throttleManual = false;
    publishAutopilotState();
  };
  input.onManualInput = noteManualStickInput;
  input.onThrottleInput = noteManualThrottleInput;
  touch.onManualInput = noteManualStickInput;
  window.addEventListener('cfs:autopilot-toggle', () => {
    if (!lastSnap || mode !== 'flying') return;
    if (!autopilot.enabled && !damageAutopilotOk) {
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      window.dispatchEvent(new Event('cfs:autopilot-fault'));
      return;
    }
    if (autopilot.enabled) {
      autopilot.enabled = false;
      autopilot.mode = 'hold';
      autopilot.targetId = null;
      autopilot.stickOverride = false;
      autopilot.throttleManual = false;
    } else if (landingGuidance) {
      // LANDING GUIDE is on: the autopilot becomes the blind-landing system,
      // but only when the shared ILS eligibility says the approach can be flown.
      const eligibility = autolandEligibility();
      if (!eligibility.armed) {
        publishAutoland('locked', `AUTOLAND 未就緒：${eligibility.blockers[0]}`);
        tutorial.setAutolandBlockers(eligibility.blockers);
        return;
      }
      autopilot.enabled = true;
      autopilot.mode = 'autoland';
      autopilot.targetId = null;
      autopilot.stickOverride = false;
      autopilot.throttleManual = false;
      autolandState = createAutolandState();
      if (visualGear < 0.5) window.dispatchEvent(new Event('cfs:gear-toggle'));
      publishAutoland('engaged', `AUTOLAND ENGAGED · ${landingGuidance.site.name}`);
      setTutorialFlag('autoland', true);
      tutorial.note('autoland-engaged');
    } else {
      autopilot.enabled = true;
      autopilot.mode = followTarget?.alive && followTarget.kind === 'air' ? 'follow' : 'hold';
      autopilot.targetId = autopilot.mode === 'follow' ? followTarget!.id : null;
      autopilot.stickOverride = false;
      autopilot.throttleManual = false;
    }
    publishAutopilotState();
  });

  // ---- battle damage / overspeed structural state -------------------------------------
  window.addEventListener('cfs:player-damage', (event) => {
    const detail = (event as CustomEvent<{
      fraction?: number; tierLabel?: string; source?: string;
      effects?: {
        thrustFactor: number; controlFactor: number; rollFactor: number;
        maxGFactor: number; fuelLeakKgMin: number; gearOk: boolean; autopilotOk: boolean;
      };
    }>).detail;
    const fx = detail?.effects;
    if (!fx) return;
    physics.setDamage({
      thrustFactor: fx.thrustFactor,
      controlFactor: Math.min(fx.controlFactor, 0.35 + 0.65 * fx.rollFactor),
      gLimitFactor: fx.maxGFactor,
      fuelLeakKgS: fx.fuelLeakKgMin / 60,
    });
    damageGearOk = fx.gearOk;
    damageAutopilotOk = fx.autopilotOk;
    if (!fx.gearOk) document.body.dataset.gearFault = 'true';
    else delete document.body.dataset.gearFault;
    if (!fx.autopilotOk && autopilot.enabled) {
      disengageAutopilot();
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      window.dispatchEvent(new Event('cfs:autopilot-fault'));
    }
    missionStats.hullPercent = Math.round((detail?.fraction ?? 1) * 100);
    missionStats.hullTier = detail?.tierLabel ?? missionStats.hullTier;
    if (detail?.source === 'missile') missionStats.damageTaken++;
  });
  window.addEventListener('cfs:player-destroyed', (event) => {
    if (mode !== 'flying') return;
    const source = (event as CustomEvent<{ source?: string }>).detail?.source;
    // Combat-layer destruction never sets snap.crashed, so the settlement
    // state machine only learns the player is down through this flag.
    if (activeMission || playSettlementActive()) missionPlayerDown = true;
    physics.pause();
    audio.silence();
    autopilot.enabled = false;
    publishAutopilotState();
    setMode('crashed');
    crashedAtMs = performance.now();
    crashTitleEl.textContent = source === 'overspeed' ? '結構失效' : '本機被擊毀';
    crashStatsEl.innerHTML =
      `<dt>事故</dt><dd>${source === 'overspeed' ? '持續超速撕裂機體結構' : '導彈命中，機體完整度歸零'}</dd>` +
      `<dt>飛行時間</dt><dd>${lastSnap?.time.toFixed(1) ?? '—'} s</dd>` +
      `<dt>最大速度</dt><dd>${stats.maxKt.toFixed(0)} KT</dd>` +
      `<dt>最大過載</dt><dd>${stats.maxG.toFixed(1)} G</dd>`;
    // In a mission / objective play-setup run the settlement card replaces it.
    if (!activeMission && !playSettlementActive()) showOverlay('crash');
  });

  /** "Next page" on a reading step, or "next chapter" once the chapter is finished. */
  const advanceTutorial = (): void => {
    if (!tutorialOn || mode !== 'flying' || !tutorialView) return;
    if (tutorialView.kind === 'read') tutorial.acknowledge();
    else if (tutorialView.done && tutorialChapter < TUTORIAL_CHAPTERS.length - 1) {
      tutorialChapter++;
      tutorial = makeTutorial(tutorialChapter);
      tutorialView = null;
    }
  };
  // Interactive calculator widgets for the flight-math chapter.
  let calcKind = '';
  const renderCalculator = (kind: TutorialView['calculator']): void => {
    if (!kind) {
      tutorialCalcEl.hidden = true;
      calcKind = '';
      return;
    }
    tutorialCalcEl.hidden = false;
    if (calcKind === kind) return;
    calcKind = kind;
    const fields: Record<string, Array<[string, string, number]>> = {
      units: [['速度 m/s', 'ms', 100]],
      fuel: [['燃油 kg', 'fuel', 3000], ['油耗 kg/min', 'burn', 60], ['速度 m/s', 'speed', 250]],
      glide: [['距跑道頭 m', 'dist', 5000], ['速度 m/s', 'speed', 80]],
      turn: [['坡度 °', 'bank', 45], ['速度 m/s', 'speed', 200]],
      missile: [['規格射程 km', 'spec', 110], ['平均速度 m/s', 'speed', 800]],
    };
    const inputs = new Map<string, HTMLInputElement>();
    const out = document.createElement('output');
    out.className = 'tutorial-calc-out';
    const update = (): void => {
      const get = (id: string): number => Number(inputs.get(id)?.value) || 0;
      out.textContent = kind === 'units'
        ? `${get('ms')} m/s ＝ ${msToKt(get('ms')).toFixed(0)} KT ＝ ${msToKmh(get('ms')).toFixed(0)} km/h（${ktToMs(msToKt(get('ms'))).toFixed(0)} m/s 回算）`
        : kind === 'fuel'
          ? `續航 ${fuelEnduranceMin(get('fuel'), get('burn')).toFixed(0)} 分鐘 · 航程約 ${fuelRangeKm(get('fuel'), get('burn'), get('speed')).toFixed(0)} km`
          : kind === 'glide'
            ? `下滑道高度 ${glideHeightM(get('dist')).toFixed(0)} m · 下降率 ${glideSinkMps(get('speed')).toFixed(1)} m/s（${(glideSinkMps(get('speed')) * 197).toFixed(0)} ft/min）`
            : kind === 'turn'
              ? `${turnLoadFactor(get('bank')).toFixed(2)} G · 半徑 ${turnRadiusM(get('speed'), get('bank')).toFixed(0)} m`
              : `遊戲射程 ${(missileGameRangeM(get('spec')) / 1000).toFixed(1)} km · 飛行約 ${(missileGameRangeM(get('spec')) / Math.max(1, get('speed'))).toFixed(1)} 秒`;
    };
    const nodes: HTMLElement[] = [];
    for (const [label, id, value] of fields[kind]) {
      const wrap = document.createElement('label');
      wrap.className = 'tutorial-calc-field';
      const input = document.createElement('input');
      input.type = 'number';
      input.inputMode = 'decimal';
      input.value = String(value);
      input.setAttribute('aria-label', label);
      input.addEventListener('input', update);
      inputs.set(id, input);
      wrap.append(document.createTextNode(label), input);
      nodes.push(wrap);
    }
    tutorialCalcEl.replaceChildren(...nodes, out);
    update();
  };

  let quizSig = '';
  const renderQuiz = (v: TutorialView): void => {
    if (!v.quiz) {
      tutorialQuizEl.hidden = true;
      quizSig = '';
      return;
    }
    tutorialQuizEl.hidden = false;
    const sig = v.quiz.question;
    if (quizSig === sig) return;
    quizSig = sig;
    const question = document.createElement('p');
    question.className = 'tutorial-quiz-q';
    question.textContent = v.quiz.question;
    const nodes: HTMLElement[] = [question];
    if (v.quiz.choices) {
      v.quiz.choices.forEach((choice, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ghost tutorial-quiz-choice';
        btn.textContent = choice;
        btn.addEventListener('click', () => { const r = tutorial.answerQuiz(i); emitSound(r.correct ? 'tutorial-step' : 'tutorial-wrong'); });
        nodes.push(btn);
      });
    } else {
      const row = document.createElement('div');
      row.className = 'tutorial-quiz-row';
      const input = document.createElement('input');
      input.type = 'number';
      input.inputMode = 'decimal';
      input.placeholder = v.quiz.unit ? `答案（${v.quiz.unit}）` : '答案';
      input.setAttribute('aria-label', '練習題答案');
      const submit = document.createElement('button');
      submit.type = 'button';
      submit.className = 'primary';
      submit.textContent = '作答';
      const answer = (): void => { const r = tutorial.answerQuiz(Number(input.value)); emitSound(r.correct ? 'tutorial-step' : 'tutorial-wrong'); };
      submit.addEventListener('click', answer);
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') answer();
      });
      row.append(input, submit);
      nodes.push(row);
    }
    tutorialQuizEl.replaceChildren(...nodes);
  };

  let tutorialPrevStepId: string | null = null;
  let tutorialPrevErrors = 0;
  const renderTutorial = (v: TutorialView): void => {
    const chapter = TUTORIAL_CHAPTERS[tutorialChapter];
    tutorialView = v;
    if (v.stepId !== tutorialPrevStepId) {
      if (tutorialPrevStepId !== null && !v.done) emitSound('tutorial-step');
      tutorialPrevStepId = v.stepId;
      window.dispatchEvent(new CustomEvent('cfs:cockpit-highlight', {
        detail: { id: v.highlightControl ? COCKPIT_CONTROL_COCKPIT_ID[v.highlightControl] : null },
      }));
    }
    if (v.stats.errors > tutorialPrevErrors) emitSound('tutorial-wrong');
    tutorialPrevErrors = v.stats.errors;
    tutorialObjectiveEl.hidden = !v.objective;
    tutorialObjectiveEl.textContent = v.objective ? `目標：${v.objective}${v.why ? `（${v.why}）` : ''}` : '';
    tutorialProcedureEl.hidden = v.procedure.length === 0;
    const procSig = v.procedure.join('|');
    if (tutorialProcedureEl.dataset.sig !== procSig) {
      tutorialProcedureEl.dataset.sig = procSig;
      tutorialProcedureEl.replaceChildren(...v.procedure.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
    }
    tutorialSuccessEl.hidden = !v.success;
    tutorialSuccessEl.textContent = v.success ? `成功標準：${v.success}` : '';
    tutorialHoldEl.hidden = !(v.holdSeconds > 0 && !v.done);
    tutorialHoldEl.textContent = v.holdSeconds > 0
      ? `保持穩定 ${v.heldSeconds.toFixed(1)} / ${v.holdSeconds.toFixed(0)} 秒` : '';
    tutorialDebriefEl.hidden = !v.debrief;
    tutorialDebriefEl.textContent = v.debrief ? v.debrief.join('　') : '';
    tutorialChapterEl.textContent = `第 ${tutorialChapter + 1} 課 · ${chapter.title}`;
    tutorialStepEl.textContent = v.done ? '完成' : `${v.index + 1} / ${v.total}`;
    tutorialTitleEl.textContent = v.title;
    tutorialHintEl.textContent = touchMode ? v.touchHint : gamepadConnected ? v.gamepadHint : v.hint;
    const bodyLines = touchMode ? v.touchBody : v.body;
    tutorialBodyEl.hidden = bodyLines.length === 0;
    const sig = bodyLines.join('|');
    if (tutorialBodyEl.dataset.sig !== sig) {
      tutorialBodyEl.dataset.sig = sig;
      tutorialBodyEl.replaceChildren(...bodyLines.map((line) => Object.assign(document.createElement('li'), { textContent: line })));
    }
    tutorialBarEl.style.width = `${(v.progress * 100).toFixed(0)}%`;
    tutorialCautionEl.hidden = v.caution === null;
    if (v.caution) tutorialCautionEl.textContent = v.caution;
    tutorialCorrectionEl.hidden = !v.correction;
    if (v.correction) tutorialCorrectionEl.textContent = `↳ ${v.correction}`;
    tutorialFeedbackEl.hidden = !v.feedback;
    if (v.feedback) tutorialFeedbackEl.textContent = v.feedback;
    renderQuiz(v);
    renderCalculator(v.calculator);
    const hasNext = tutorialChapter < TUTORIAL_CHAPTERS.length - 1;
    tutorialNextBtn.hidden = !(v.kind === 'read' || (v.done && hasNext));
    tutorialNextBtn.textContent = v.kind === 'read' ? '下一頁 ▶（Enter）' : `下一課：${TUTORIAL_CHAPTERS[tutorialChapter + 1]?.title ?? ''} ▶`;
    // Persist where the pilot is so the chapter page can offer 繼續/重看.
    try {
      localStorage.setItem('cfs.tutorial.progress', JSON.stringify({
        chapter: chapter.id, index: v.index, done: v.done, stepId: v.stepId ?? undefined,
      }));
    } catch { /* storage optional */ }
    if (v.done && !doneChapters.has(chapter.id)) {
      doneChapters.add(chapter.id);
      try { localStorage.setItem('cfs.tutorial.done', JSON.stringify([...doneChapters])); } catch { /* storage optional */ }
      renderTutorialPage();
    }
    // reading/quiz pages run on autopilot so the aircraft stays safe while the pilot reads
    if (lastSnap && v.wantsAutopilot && !autopilot.enabled) {
      const a = attitudeFromQuat(lastSnap.orientation);
      autopilot.targetAltitude = Math.max(1500, lastSnap.altitude);
      autopilot.targetHeading = a.heading;
      autopilot.enabled = true;
      tutorialHoldsAutopilot = true;
      publishAutopilotState();
    } else if (!v.wantsAutopilot && tutorialHoldsAutopilot) {
      tutorialHoldsAutopilot = false;
      disengageAutopilot();
    }
  };

  const showOverlay = (which: 'menu' | 'pause' | 'crash' | 'mission' | null): void => {
    menuEl.hidden = which !== 'menu';
    pauseEl.hidden = which !== 'pause';
    crashEl.hidden = which !== 'crash';
    missionResultEl.hidden = which !== 'mission';
  };

  /** Fade to black, run `change` while hidden, fade back in. */
  const withFade = async (change: () => void): Promise<void> => {
    if (transitioning) return;
    transitioning = true;
    fadeEl.classList.add('on');
    await sleep(FADE_MS);
    change();
    await sleep(60);
    fadeEl.classList.remove('on');
    transitioning = false;
  };

  const beginFlight = (): void => {
    closeCanopyConfirm(); // a hold-to-confirm overlay must not survive a restart
    // Publish the mission (or its absence) on the dataset channel the combat
    // layer reads, alongside dataset.loadout. Free flight publishes ''.
    document.body.dataset.mission = activeMission?.id ?? '';
    const playCfg = activeMission || tutorialOn ? null : readPlaySetupDataset(document.body.dataset);
    playPlan = playCfg ? buildPlaySetupPlan(playCfg, { playerAircraftKey: aircraft.key, playerAircraftName: aircraft.displayName }) : null;
    playState = playPlan ? initialPlaySetupState(playPlan) : null;
    playElapsedSec = 0;
    dropTanksJettisoned = false;
    syncRuntimeLoadout();
    missionRunId++;
    missionState = activeMission ? initialMissionState(activeMission) : null;
    missionElapsedSec = 0;
    missionResultShown = false;
    missionResultPending = false;
    missionPlayerDown = false;
    missionStats.hits = 0;
    missionStats.kills = 0;
    missionStats.missilesFired = 0;
    missionStats.damageTaken = 0;
    missionStats.hullPercent = 100;
    missionStats.hullTier = '完整 INTACT';
    combatContacts = [];
    escortDestination = null;
    missionPanelSignature = '';
    missionPanelEl.hidden = !activeMission && !playPlan;
    if (playPlan && !activeMission) {
      missionPanelTitle.textContent = `遊玩目標 · ${playPlan.objectiveText}`;
      missionPanelTime.textContent = playPlan.timeLimitSec ? formatMissionTime(playPlan.timeLimitSec) : '';
      missionPanelObjectives.replaceChildren();
      const li = document.createElement('li'); li.textContent = playPlan.winText; missionPanelObjectives.append(li);
      missionPanelDistance.textContent = '';
    }
    if (activeMission) {
      missionPanelTitle.textContent = `任務 · ${activeMission.title}`;
      missionPanelTime.textContent = formatMissionTime(activeMission.timeLimitSec);
      missionPanelObjectives.replaceChildren();
      missionPanelDistance.textContent = '起飛後北上前往任務空域';
    }
    const runway = RUNWAYS.find((item) => item.faction === 'friendly') ?? RUNWAYS[0];
    const runwayHeading = 0; // northbound start, aligned with the runway centreline
    const runwayZ = runway.cz + runway.halfLen - 120;
    const pose = playCfg ? resolveStartPose(playCfg, { aircraftStartSpeedMps: aircraft.startSpeed, aircraftStartAltitudeM: aircraft.startAltitude }) : null;
    // Runway judgement plane is y=0: the visual terrain is flattened to 0
    // around every airport (worldScene terrainPatchHeight) and the WASM
    // contact test uses the same plane. Spawning at the raw sampleTerrain
    // height (~475 m at the friendly field = the reported 1558 FT, floating
    // over bare hills with no runway under the aircraft) was the bug, so a
    // runway start is pinned to y=0 here regardless of the pose source.
    // Carrier/air starts get no ground-roll constraint at all: passing a
    // groundLevel for them made the worker reject the reset state
    // (carrier deck is not on a runway) or armed ground-roll at altitude.
    const runwayStart = !pose || pose.location === 'airport';
    const startPosition: [number, number, number] = runwayStart
      ? [runway.cx, 0, runwayZ]
      : [...pose.position];
    const groundLevel = runwayStart ? 0 : undefined;
    const orientation = new THREE.Quaternion()
      .setFromAxisAngle(new THREE.Vector3(0, 1, 0), runwayHeading + Math.PI / 2)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), aircraft.startAlpha));
    visualGear = pose ? (pose.gearDown ? 1 : 0) : 1;
    visualCanopy = 0;
    document.body.dataset.canopyOpen = 'false';
    // Gear indication (MFD SYS page + GEAR switch LED read the dataset)
    // and the tutorial flags must match the fresh start pose, not the
    // previous flight's end state. No cfs:gear-state event: that would
    // play the gear hydraulic sound on every restart.
    document.body.dataset.gearDown = String(visualGear > 0.5);
    setTutorialFlag('gearDown', visualGear > 0.5);
    setTutorialFlag('autoland', false);
    aircraftView?.setControls({ pitch: 0, roll: 0, yaw: 0, gear: visualGear, flaps: 0, canopy: visualCanopy });
    // Drop keyboard focus from any menu/setup field or button so flight
    // keys (T/Space/L/?…) reach the game handlers instead of a hidden
    // INPUT/SELECT, which those handlers deliberately ignore.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    physics.reset({
      initialState: {
        position: startPosition,
        velocity: pose?.velocity ?? [0, 0, 0],
        orientation: [orientation.x, orientation.y, orientation.z, orientation.w],
      },
      groundLevel,
    });
    physics.setCanopy(false);
    autopilot.enabled = false;
    autopilot.mode = 'hold';
    autopilot.targetId = null;
    publishAutopilotState();
    publishAutoland('off', '');
    input.reset(pose?.throttle ?? 0); // runway start idle; carrier/air starts carry speed
    lastSent = { ...input.state, throttle: -1 };
    rig.reset();
    look.reset();
    touch.reset();
    tutorial = makeTutorial(tutorialChapter);
    if (pendingTutorialStep) {
      tutorial.jumpTo(pendingTutorialStep);
      pendingTutorialStep = null;
    }
    tutorialView = null;
    tutorialHoldsAutopilot = false;
    tutorialEl.hidden = !tutorialOn;
    lastSnap = null;
    frozenSnap = null;
    stats.maxKt = 0;
    stats.maxG = 0;
    stats.minAlt = Infinity;
    stats.preCrashKt = 0;
    physics.resume();
    environmentAudio.resetFlight();
    environmentAudio.setEnabled(true);
    combatAudio.setEnabled(true);
    engineAudio.setEnabled(true);
    showOverlay(null);
    setMode('flying');
    window.dispatchEvent(new Event('cfs:flight-start'));
  };

  /**
   * Begin (or restart) a flight with the current mission/tutorial/play-setup
   * selection. Callers from the menu must go through the play-setup page
   * first (start button, Enter/Space confirm, R); this is only invoked
   * directly by the setup page's 開始飛行 and by pause/crash/mission-result
   * restarts, which keep the selection already chosen. `allowFlying` is
   * for the R restart key mid-flight.
   */
  const startFlight = (allowFlying = false): void => {
    if (mode !== 'menu' && mode !== 'paused' && mode !== 'crashed'
      && !(allowFlying && mode === 'flying')) return;
    if (mode === 'menu' && !summarizeLoadout(aircraft, selection).ok) {
      openSubpage(equipmentPage); // over-limit loadout: fix it before takeoff
      return;
    }
    engineAudio.unlock();
    environmentAudio.unlock();
    combatAudio.unlock();
    if (mode === 'menu') tutorialOn = false; // restarts keep the current mode; the menu button picks it
    void withFade(beginFlight);
  };

  const startTutorial = (chapter = 0, stepId: string | null = null): void => {
    pendingTutorialStep = stepId;
    if (mode !== 'menu') return;
    if (!summarizeLoadout(aircraft, selection).ok) {
      openSubpage(equipmentPage);
      return;
    }
    engineAudio.unlock();
    environmentAudio.unlock();
    combatAudio.unlock();
    tutorialChapter = chapter;
    tutorialOn = true;
    activeMission = null;
    delete document.body.dataset.playSetup; delete document.body.dataset.playMode;
    void withFade(beginFlight);
  };

  /**
   * Launch a campaign mission. By default the player's aircraft and loadout
   * page selection are respected exactly as in free flight; with
   * `useRecommended` the suggested airframe is selected and its loadout is
   * replaced by the mission's recommended stores (one-click preset).
   */
  const startMission = (mission: MissionDefinition, useRecommended: boolean): void => {
    if (mode !== 'menu' && mode !== 'paused' && mode !== 'crashed') return;
    if (!isMissionUnlocked(campaignProgress, mission.id)) return;
    if (useRecommended) {
      if (aircraft.key !== mission.aircraftKey) applyAircraftChoice(mission.aircraftKey);
      applySelection(recommendedLoadout(aircraft, mission));
    }
    if (!summarizeLoadout(aircraft, selection).ok) {
      if (mode === 'menu') openSubpage(equipmentPage);
      return;
    }
    engineAudio.unlock();
    environmentAudio.unlock();
    combatAudio.unlock();
    activeMission = mission;
    delete document.body.dataset.playSetup; delete document.body.dataset.playMode;
    selectedMissionId = mission.id;
    tutorialOn = false;
    tutorialEl.hidden = true;
    void withFade(beginFlight);
  };

  const goHome = (openMissions = false): void => {
    if (mode === 'menu' || mode === 'loading') return;
    closeCanopyConfirm();
    helpPausedFlight = false;
    void withFade(() => {
      physics.pause();
      audio.silence();
      engineAudio.setEnabled(false);
      environmentAudio.setEnabled(false);
      combatAudio.setEnabled(false);
      if (document.pointerLockElement) document.exitPointerLock();
      tutorialEl.hidden = true;
      tutorialOn = false;
      activeMission = null;
      missionState = null;
      missionResultShown = false;
      missionResultPending = false;
      missionRunId++;
      document.body.dataset.mission = '';
      delete document.body.dataset.playSetup; delete document.body.dataset.playMode; playPlan = null; playState = null;
      missionPanelEl.hidden = true;
      frozenSnap = null;
      lastSnap = null;
      showOverlay('menu');
      setMode('menu');
      updateHomeSummary();
      if (openMissions) {
        renderMissions();
        openSubpage(missionsPage);
      }
    });
  };

  const pauseFlight = (): void => {
    if (mode !== 'flying') return;
    physics.pause();
    audio.silence();
    engineAudio.setEnabled(false);
    environmentAudio.setEnabled(false);
    combatAudio.setEnabled(false);
    if (document.pointerLockElement) document.exitPointerLock();
    touch.reset();
    frozenSnap = lastSnap;
    showOverlay('pause');
    setMode('paused');
  };

  const resumeFlight = (): void => {
    if (mode !== 'paused' || missionResultShown) return;
    physics.resume();
    engineAudio.setEnabled(true);
    environmentAudio.setEnabled(true);
    combatAudio.setEnabled(true);
    showOverlay(null);
    setMode('flying');
  };

  // 按鍵說明（?/F1）開啟時自動暫停、關閉恢復——只恢復「說明造成」的暫停，
  // 原本就暫停/在選單時開啟說明，關閉後維持原狀態。L 放大 MFD 不暫停：
  // 那是瞄一眼儀表的輔助、控制仍活著，暫停反而打斷飛行節奏。
  let helpOpen = false;
  let helpPausedFlight = false;
  window.addEventListener('cfs:keymap-overlay', (event) => {
    const open = Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open);
    helpOpen = open;
    if (open && mode === 'flying') {
      helpPausedFlight = true;
      pauseFlight();
    } else if (!open && helpPausedFlight) {
      helpPausedFlight = false;
      if (mode === 'paused') resumeFlight();
    }
  });

  const showCrashCard = (s: AircraftSnapshot): void => {
    const building = s.crashKind === CRASH_BUILDING;
    const row = (k: string, v: string): string => `<dt>${k}</dt><dd>${v}</dd>`;
    if (s.landed) {
      const grade = s.landingSink < 1.5 ? '優異 EXCELLENT' : s.landingSink < 3 ? '良好 GOOD' : '合格 PASS';
      crashTitleEl.textContent = s.landingKind === LAND_DECK ? '降落成功 · 航艦甲板' : '降落成功 · 跑道';
      crashStatsEl.innerHTML =
        row('評級', grade) +
        row('接地下沉率', `${s.landingSink.toFixed(1)} m/s`) +
        row('接地速度', `${stats.preCrashKt.toFixed(0)} KT`) +
        row('飛行時間', `${s.crashTime.toFixed(1)} s`) +
        row('最大過載', `${stats.maxG.toFixed(1)} G`);
      showOverlay('crash');
      return;
    }
    crashTitleEl.textContent = building ? '撞上建築物' : '墜地';
    crashStatsEl.innerHTML =
      row('飛行時間', `${s.crashTime.toFixed(1)} s`) +
      row('撞擊速度', `${stats.preCrashKt.toFixed(0)} KT`) +
      row('最高速度', `${stats.maxKt.toFixed(0)} KT`) +
      row('最大過載', `${stats.maxG.toFixed(1)} G`) +
      row('最低高度', `${Number.isFinite(stats.minAlt) ? stats.minAlt.toFixed(0) : '—'} m`);
    showOverlay('crash');
  };

  window.addEventListener('cfs:aircraft-collision', () => {
    if (mode !== 'flying') return;
    if (activeMission || playSettlementActive()) missionPlayerDown = true;
    physics.pause();
    audio.silence();
    autopilot.enabled = false;
    publishAutopilotState();
    setMode('crashed');
    crashedAtMs = performance.now();
    crashTitleEl.textContent = '空中相撞';
    crashStatsEl.innerHTML =
      `<dt>事故</dt><dd>與 AI 飛機發生碰撞</dd>` +
      `<dt>飛行時間</dt><dd>${lastSnap?.time.toFixed(1) ?? '—'} s</dd>` +
      `<dt>撞擊前速度</dt><dd>${stats.preCrashKt.toFixed(0)} KT</dd>` +
      `<dt>最大過載</dt><dd>${stats.maxG.toFixed(1)} G</dd>`;
    // In a mission / objective play-setup run the settlement card replaces it.
    if (!activeMission && !playSettlementActive()) showOverlay('crash');
  });

  // ---- mission runtime: objective evaluation, HUD panel, settlement -------------------------
  const updateMissionPanel = (snap: AircraftSnapshot): void => {
    if (!activeMission || !missionState) return;
    const remaining = activeMission.timeLimitSec - missionElapsedSec;
    missionPanelTime.textContent = `剩餘 ${formatMissionTime(remaining)}`;
    missionPanelTime.style.color = remaining < 60 ? '#ffb0a3' : '';
    const signature = missionState.objectives
      .map((o) => `${o.done}/${o.total}`).join('|');
    if (signature !== missionPanelSignature) {
      missionPanelSignature = signature;
      missionPanelObjectives.replaceChildren(...missionState.objectives.map((objective) => {
        const item = document.createElement('li');
        item.className = objective.complete ? 'done' : '';
        item.textContent = objective.kind === 'escort'
          ? `${objective.label}${objective.complete ? ' ✓' : ''}`
          : `${objective.label} ${objective.done}/${objective.total}${objective.complete ? ' ✓' : ''}`;
        return item;
      }));
    }
    const byId = new Map(combatContacts.map((c) => [c.id, c]));
    const distances: string[] = [];
    for (const objective of activeMission.objectives) {
      if (objective.kind === 'escort') {
        const escort = byId.get(objective.escortId);
        if (escort?.alive) {
          const toEscort = Math.hypot(
            escort.position[0] - snap.position[0], escort.position[2] - snap.position[2]) / 1000;
          const toDest = escortDestination
            ? Math.hypot(escort.position[0] - escortDestination[0],
                escort.position[2] - escortDestination[2]) / 1000
            : null;
          distances.push(`護送對象 ${toEscort.toFixed(1)} km${toDest !== null ? ` · 距會合點 ${toDest.toFixed(1)} km` : ''}`);
        }
      } else {
        const alive = objective.targetIds
          .map((id) => byId.get(id))
          .filter((c): c is CombatContactState => Boolean(c?.alive));
        if (alive.length > 0) {
          const nearest = Math.min(...alive.map((c) => Math.hypot(
            c.position[0] - snap.position[0], c.position[1] - snap.position[1],
            c.position[2] - snap.position[2]))) / 1000;
          distances.push(`最近目標 ${nearest.toFixed(1)} km`);
        }
      }
    }
    missionPanelDistance.textContent = distances.join(' · ');
  };

  const finishMission = (mission: MissionDefinition, state: MissionState): void => {
    missionResultPending = true;
    const runId = missionRunId;
    const succeeded = state.phase === 'succeeded';
    if (succeeded) {
      campaignProgress = recordMissionCompletion(
        campaignProgress, mission.id, missionElapsedSec);
      saveCampaignProgress();
      renderMissions();
    }
    // Brief delay so the final explosion / arrival registers before the card.
    window.setTimeout(() => {
      if (runId !== missionRunId || activeMission !== mission) return;
      missionResultPending = false;
      missionResultShown = true;
      missionPanelEl.hidden = true;
      const next = nextMission(mission.id);
      $<HTMLElement>('mission-result-title').textContent = succeeded
        ? `任務完成 · ${mission.title}` : `任務失敗 · ${mission.title}`;
      $<HTMLElement>('mission-result-text').textContent = succeeded
        ? (next
          ? `目標達成。下一關「${next.title}」已解鎖。`
          : '目標達成。霧海航路全線打通，戰役完成！')
        : (state.failureReason ? MISSION_FAILURE_TEXT[state.failureReason] : '任務中止。');
      const row = (k: string, v: string): string => `<dt>${k}</dt><dd>${v}</dd>`;
      $<HTMLElement>('mission-result-stats').innerHTML =
        row('結果', succeeded ? '成功 SUCCESS' : '失敗 FAILED') +
        state.objectives.map((o) => row(o.label, o.kind === 'escort'
          ? (o.complete ? '已抵達' : '未抵達') : `${o.done}/${o.total}`)).join('') +
        row('任務時間', formatMissionTime(missionElapsedSec)) +
        row('命中', `${missionStats.hits} 次`) +
        row('擊落／摧毀', `${missionStats.kills}`) +
        row('發射飛彈', `${missionStats.missilesFired} 枚`) +
        row('本機受損', `${missionStats.damageTaken} 次命中 · 機身 ${missionStats.hullPercent}%（${missionStats.hullTier}）`);
      const nextBtn = $<HTMLButtonElement>('btn-mission-next');
      nextBtn.hidden = !(succeeded && next);
      if (next) nextBtn.textContent = `下一關：${next.title} / NEXT`;
      if (mode === 'flying') {
        physics.pause();
        audio.silence();
        frozenSnap = lastSnap;
        setMode('paused');
      }
      showOverlay('mission');
      emitSound(succeeded ? 'mission-complete' : 'mission-failed');
    }, 1400);
  };

  /** Evaluate the objective state machine once per frame while flying. */
  const updateMission = (snap: AircraftSnapshot, frameMs: number): void => {
    if (!activeMission || !missionState || missionState.phase !== 'running') return;
    if (mode === 'flying') missionElapsedSec += Math.min(frameMs, 100) / 1000;
    const escortObjective = activeMission.objectives.find((o) => o.kind === 'escort');
    const escort = escortObjective?.kind === 'escort'
      ? combatContacts.find((c) => c.id === escortObjective.escortId)
      : undefined;
    missionState = evaluateMission(activeMission, missionState, {
      elapsedSec: missionElapsedSec,
      playerDown: missionPlayerDown || snap.crashed || snap.landed,
      destroyedIds: combatContacts.filter((c) => !c.alive).map((c) => c.id),
      // Before the combat layer publishes its first state, assume alive.
      escortAlive: escort ? escort.alive : true,
      escortDistanceM: escort && escortDestination
        ? Math.hypot(escort.position[0] - escortDestination[0],
            escort.position[2] - escortDestination[2])
        : null,
    });
    updateMissionPanel(snap);
    if (missionState.phase !== 'running') finishMission(activeMission, missionState);
  };

  const updatePlaySetup = (snap: AircraftSnapshot, frameMs: number): void => {
    if (!playPlan || !playState || playState.phase !== 'running' || activeMission) return;
    if (mode === 'flying') playElapsedSec += Math.min(frameMs, 100) / 1000;
    if (playPlan.timeLimitSec) missionPanelTime.textContent = `剩餘 ${formatMissionTime(Math.max(0, playPlan.timeLimitSec - playElapsedSec))}`;
    const escort = combatContacts.find((c) => c.id === 'PS-ESCORT');
    playState = evaluatePlaySetup(playPlan, playState, {
      elapsedSec: playElapsedSec,
      playerDown: missionPlayerDown || snap.crashed || snap.landed,
      destroyedIds: combatContacts.filter((c) => !c.alive).map((c) => c.id),
      escortAlive: escort ? escort.alive : true,
      escortDistanceM: escort && escortDestination ? Math.hypot(escort.position[0]-escortDestination[0], escort.position[2]-escortDestination[2]) : null,
    });
    if (playState.phase !== 'running' && playPlan.hasWinCondition) {
      const ok = playState.phase === 'succeeded';
      // Same latch as finishMission: blocks the delayed crash card from
      // overwriting this settlement and Esc/Enter from resuming a finished run.
      missionResultShown = true;
      missionPanelEl.hidden = true;
      $<HTMLElement>('mission-result-title').textContent = ok ? '目標完成' : '目標失敗';
      $<HTMLElement>('mission-result-text').textContent = ok ? playPlan.winText : '未達成遊玩目標。';
      const row = (k: string, v: string): string => `<dt>${k}</dt><dd>${v}</dd>`;
      $<HTMLElement>('mission-result-stats').innerHTML = row('時間', formatMissionTime(playElapsedSec)) + row('擊落／摧毀', `${missionStats.kills}`) + row('發射飛彈', `${missionStats.missilesFired} 枚`) + row('機身', `${missionStats.hullPercent}%`);
      $<HTMLButtonElement>('btn-mission-next').hidden = true;
      if (mode === 'flying') { physics.pause(); audio.silence(); frozenSnap = lastSnap; setMode('paused'); }
      showOverlay('mission');
      emitSound(ok ? 'mission-complete' : 'mission-failed');
    }
  };
  window.addEventListener('cfs:combat-state', (event) => {
    const detail = (event as CustomEvent<{
      missionId?: string;
      escortDestination?: Vec3 | null;
      contacts?: CombatContactState[];
    }>).detail;
    if (activeMission ? detail?.missionId !== activeMission.id : detail?.missionId !== PLAY_SETUP_RUN_ID) return;
    combatContacts = detail.contacts ?? [];
    escortDestination = detail.escortDestination ?? null;
  });
  window.addEventListener('cfs:projectile-hit', (event) => {
    if ((!activeMission && !playPlan) || (activeMission && missionState?.phase !== 'running')) return;
    const detail = (event as CustomEvent<{ destroyed?: boolean; faction?: string }>).detail;
    if (detail?.faction === 'friendly') return; // enemy hits on the escort
    missionStats.hits++;
    if (detail?.destroyed) missionStats.kills++;
  });
  window.addEventListener('cfs:equipment-fire', () => {
    if ((activeMission && missionState?.phase === 'running') || playPlan) missionStats.missilesFired++;
  });
  $<HTMLButtonElement>('btn-mission-next').addEventListener('click', () => {
    if (!activeMission) return;
    const next = nextMission(activeMission.id);
    if (next) startMission(next, false);
  });
  $<HTMLButtonElement>('btn-mission-retry').addEventListener('click', () => {
    if (activeMission) startMission(activeMission, false);
    else if (playPlan) startFlight();
  });
  $<HTMLButtonElement>('btn-mission-home').addEventListener('click', () => goHome(Boolean(activeMission)));

  // ---- wiring -------------------------------------------------------------------------------
  renderPlaySetup($<HTMLElement>('play-setup-root'), {
    onStart: (cfg) => {
      enterImmersive();
      publishPlaySetup(cfg);
      activeMission = null;
      tutorialOn = false;
      startFlight();
    },
    onChange: (cfg) => showStartClaim(cfg),
    onBack: closeSubpage,
  });
  startBtn.addEventListener('click', () => openSubpage(playSetupPage));
  tutorialBtn.addEventListener('click', () => {
    renderTutorialPage(); // refresh ✓ marks and the 繼續 resume button
    openSubpage(tutorialPage);
  });
  const renderTutorialPage = (): void => {
    tutorialGrid.replaceChildren();
    // Saved mid-lesson position (written by renderTutorial): offer 繼續 on
    // that chapter instead of always restarting from step 1.
    const savedProgress = ((): ReturnType<typeof migrateTutorialProgress> => {
      try {
        const raw = localStorage.getItem('cfs.tutorial.progress');
        return migrateTutorialProgress(raw ? JSON.parse(raw) as TutorialProgressSave : null);
      } catch { return null; }
    })();
    TUTORIAL_CHAPTERS.forEach((chapter, i) => {
      const card = document.createElement('article');
      card.className = 'selection-card';
      const title = document.createElement('h3');
      title.textContent = `第 ${i + 1} 課　${chapter.title}${doneChapters.has(chapter.id) ? '　✓' : ''}`;
      const desc = document.createElement('p');
      desc.textContent = chapter.summary;
      const note = document.createElement('small');
      note.textContent = `${chapter.en} · ${chapterSteps(chapter, { afterburner: aircraft.hasAfterburner, touch: touchMode }).length} 步 · ${chapterCheckpointCount(chapter)} 個檢查點`;
      const go = document.createElement('button');
      go.type = 'button';
      go.className = i === 0 ? 'primary' : 'ghost';
      go.textContent = doneChapters.has(chapter.id) ? '再練一次' : '開始本課';
      go.addEventListener('click', () => {
        enterImmersive();
        startTutorial(i);
      });
      // Resume button for the chapter the pilot left mid-lesson. Step id
      // wins over the saved index (step lists vary by device/aircraft);
      // old saves without a stepId fall back to the index.
      let resumeBtn: HTMLButtonElement | null = null;
      if (savedProgress && savedProgress.chapter === chapter.id && !savedProgress.done
        && !doneChapters.has(chapter.id) && savedProgress.index > 0) {
        const steps = chapterSteps(chapter, {
          afterburner: aircraft.hasAfterburner, touch: touchMode, gamepad: gamepadConnected,
        });
        const resumeStep = (savedProgress.stepId
          ? steps.find((s) => s.id === savedProgress.stepId)
          : undefined) ?? steps[Math.min(savedProgress.index, steps.length - 1)];
        if (resumeStep) {
          resumeBtn = document.createElement('button');
          resumeBtn.type = 'button';
          resumeBtn.className = 'primary';
          resumeBtn.textContent = `繼續（第 ${steps.indexOf(resumeStep) + 1} 步：${resumeStep.title}）`;
          resumeBtn.addEventListener('click', () => {
            enterImmersive();
            startTutorial(i, resumeStep.id);
          });
        }
      }
      const jump = document.createElement('details');
      jump.className = 'tutorial-jump';
      const jumpSummary = document.createElement('summary');
      jumpSummary.textContent = '跳到指定步驟重看';
      jump.append(jumpSummary);
      for (const step of chapterSteps(chapter, { afterburner: aircraft.hasAfterburner, touch: touchMode, gamepad: gamepadConnected })) {
        const stepBtn = document.createElement('button');
        stepBtn.type = 'button';
        stepBtn.className = 'ghost tutorial-jump-step';
        stepBtn.textContent = step.title;
        stepBtn.addEventListener('click', () => {
          enterImmersive();
          startTutorial(i, step.id);
        });
        jump.append(stepBtn);
      }
      card.append(title, desc, note, ...(resumeBtn ? [resumeBtn] : []), go, jump);
      tutorialGrid.append(card);
    });
  };
  renderTutorialPage();
  $<HTMLButtonElement>('btn-resume').addEventListener('click', resumeFlight);
  $<HTMLButtonElement>('btn-restart-pause').addEventListener('click', () => startFlight());
  $<HTMLButtonElement>('btn-home-pause').addEventListener('click', () => goHome());
  $<HTMLButtonElement>('btn-restart-crash').addEventListener('click', () => startFlight());
  $<HTMLButtonElement>('btn-home-crash').addEventListener('click', () => goHome());

  // ---- free look: desktop uses Pointer Lock; touch keeps its dedicated gesture ----
  const canLook = (): boolean => mode === 'flying' || mode === 'crashed';
  stage.addEventListener('click', (event) => {
    if (touchMode || !canLook() || document.pointerLockElement === stage) return;
    // A click that just pressed a physical cockpit control must not also lock the mouse.
    if (performance.now() - lastCockpitInteractAt < 500) return;
    if (event.target instanceof HTMLElement && event.target.closest('button, input, summary, a')) return;
    try {
      const request = stage.requestPointerLock();
      if (request && typeof request.catch === 'function') request.catch(() => {
        statusEl.textContent = '此瀏覽器未授予滑鼠鎖定；請使用支援 Pointer Lock 的桌面瀏覽器。';
      });
    } catch {
      statusEl.textContent = '此瀏覽器不支援滑鼠鎖定。';
    }
  });
  document.addEventListener('pointerlockchange', () => {
    document.body.dataset.pointerLocked = String(document.pointerLockElement === stage);
  });
  // Touch gestures: one finger turns the pilot's head; two fingers optically zoom the pilot camera.
  // Pinch is deliberately independent from the pod camera and never changes flight controls.
  let lookFinger = -1;
  let lookX = 0;
  let lookY = 0;
  const zoomTouches = new Map<number, { x: number; y: number }>();
  let pinchDistance = 0;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !canLook()) return;
    zoomTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (zoomTouches.size >= 2) {
      lookFinger = -1;
      const [a, b] = [...zoomTouches.values()];
      pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
      e.preventDefault();
      stage.setPointerCapture(e.pointerId);
      return;
    }
    if (lookFinger !== -1) return;
    lookFinger = e.pointerId;
    lookX = e.clientX;
    lookY = e.clientY;
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (zoomTouches.has(e.pointerId)) {
      zoomTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (zoomTouches.size >= 2) {
        const [a, b] = [...zoomTouches.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDistance > 1 && distance > 1) {
          rig.adjustZoom(-Math.log(distance / pinchDistance) / 0.0016);
        }
        pinchDistance = distance;
        e.preventDefault();
        return;
      }
    }
    if (e.pointerId !== lookFinger || zoomTouches.size > 1) return;
    look.move(e.clientX - lookX, e.clientY - lookY, 0.004 / Math.sqrt(Math.max(1, rig.zoomLevel)));
    lookX = e.clientX;
    lookY = e.clientY;
  });
  const endLook = (e: PointerEvent): void => {
    zoomTouches.delete(e.pointerId);
    if (zoomTouches.size < 2) pinchDistance = 0;
    if (e.pointerId === lookFinger) lookFinger = -1;
    if (zoomTouches.size === 1) {
      const [id, point] = [...zoomTouches.entries()][0];
      lookFinger = id;
      lookX = point.x;
      lookY = point.y;
    }
  };
  stage.addEventListener('pointerup', endLook);
  stage.addEventListener('pointercancel', endLook);
  window.addEventListener('mousemove', (e) => {
    if (!canLook() || document.pointerLockElement !== stage) return;
    look.move(e.movementX, e.movementY, LOOK_SENSITIVITY / Math.sqrt(Math.max(1, rig.zoomLevel)));
  });
  stage.addEventListener('wheel', (event) => {
    if (touchMode || !canLook()) return;
    event.preventDefault();
    rig.adjustZoom(event.deltaY);
  }, { passive: false });
  input.onRecenter = () => {
    tutorial.note('recenter');
    if (canLook()) look.recenter();
  };
  input.onSkip = () => {
    if (helpOpen) return; // 說明開著時 N 不得在浮層下略過教學步驟
    if (tutorialOn && mode === 'flying') tutorial.skip();
  };
  // R: on the menu it must not bypass the play-setup page (it used to drop
  // straight into a runway flight); in flight / pause / crash it restarts
  // the current selection. Modifier chords never reach here (input guard).
  input.onReset = () => {
    if (helpOpen) return; // 說明開著時 R 不得在浮層下重新開始（關閉說明應恢復原飛行）
    if (mode === 'menu') openSubpage(playSetupPage);
    else startFlight(true);
  };
  input.onPause = () => {
    if (helpOpen) return; // 說明開著時 Esc 不得在浮層下恢復飛行
    if (mode === 'flying') pauseFlight();
    else if (mode === 'paused') resumeFlight();
  };
  input.onConfirm = () => {
    if (tutorialOn && mode === 'flying' && tutorialView && (tutorialView.kind === 'read' || tutorialView.done)) advanceTutorial();
    else if (mode === 'menu') openSubpage(playSetupPage);
    else if (mode === 'crashed') startFlight();
    else if (mode === 'paused' && !helpOpen) resumeFlight();
  };

  // ---- gamepad (standard mapping) alongside keyboard/touch ------------------------------
  let gamepadCannonHeld = false;
  const gamepad = new GamepadPoller({
    onConnected: () => {
      gamepadConnected = true;
      tutorial.note('gamepad');
      statusEl.textContent = '手把已連接：左搖桿俯仰/滾轉、右搖桿方向舵/油門、A 發射、Y 鎖定';
    },
    onAxes: (axes, dt) => {
      input.gamepad = { pitch: axes.pitch, roll: axes.roll, yaw: axes.yaw };
      if (Math.abs(axes.pitch) > 0.05 || Math.abs(axes.roll) > 0.05 || Math.abs(axes.yaw) > 0.05) {
        noteManualStickInput();
      }
      if (mode === 'flying' && axes.throttleDelta !== 0) {
        input.setThrottle(input.state.throttle + axes.throttleDelta * dt);
        noteManualThrottleInput();
      }
      if (gamepadCannonHeld && mode === 'flying') {
        window.dispatchEvent(new Event('cfs:cannon-trigger'));
      }
    },
    onAction: (action: GamepadAction, pressed: boolean) => {
      if (action === 'cannon') {
        // Release always lands (disconnect synthesis); the trigger itself
        // only fires in flight, never under the help overlay.
        gamepadCannonHeld = pressed;
        if (pressed && mode === 'flying' && !helpOpen) {
          window.dispatchEvent(new Event('cfs:cannon-trigger'));
        }
        return;
      }
      if (!pressed) return;
      if (helpOpen) return; // 說明開著時手把不得在浮層下恢復飛行/切目標（比照鍵盤守衛）
      tutorial.note('gamepad');
      switch (action) {
        case 'fire': window.dispatchEvent(new Event('cfs:missile-launch')); break;
        case 'cycle-weapon': window.dispatchEvent(new Event('cfs:weapon-cycle')); break;
        case 'chaff': window.dispatchEvent(new CustomEvent('cfs:countermeasure-request', { detail: { kind: 'chaff' } })); break;
        case 'flare': window.dispatchEvent(new CustomEvent('cfs:countermeasure-request', { detail: { kind: 'flare' } })); break;
        case 'cycle-target':
          if (mode === 'flying') window.dispatchEvent(new Event('cfs:cycle-target'));
          break;
        case 'lock':
          if (mode === 'flying') document.querySelector<HTMLButtonElement>('#focus-state')?.click();
          break;
        case 'pause':
          if (mode === 'flying') pauseFlight();
          else if (mode === 'paused') resumeFlight();
          break;
        case 'recenter': tutorial.note('recenter'); look.recenter(); break;
        case 'autopilot': window.dispatchEvent(new Event('cfs:autopilot-toggle')); break;
        default: break;
      }
    },
  });
  gamepad.start();
  window.addEventListener('gamepadconnected', () => { gamepadConnected = true; });
  window.addEventListener('gamepaddisconnected', () => {
    gamepadConnected = false;
    gamepadCannonHeld = false;
    input.gamepad = null;
  });

  // ---- tutorial feeds: UI events and switch states -------------------------------------------
  window.addEventListener('cfs:waypoint', (e) => {
    const d = (e as CustomEvent<{ x: number; z: number; changed: boolean }>).detail;
    lastWaypoint = { x: d.x, z: d.z };
    tutorial.setWaypoint(lastWaypoint);
    if (d.changed) tutorial.note('waypoint');
  });
  window.addEventListener('cfs:panel-toggle', (e) => {
    const d = (e as CustomEvent<{ panel: 'map' | 'nav' | 'radar'; on: boolean }>).detail;
    setTutorialFlag(d.panel, d.on);
  });
  window.addEventListener('cfs:autopilot-state', (e) => {
    setTutorialFlag('autopilot', Boolean((e as CustomEvent<{ enabled?: boolean }>).detail?.enabled));
  });
  window.addEventListener('cfs:contact-select', () => tutorial.note('contact'));
  window.addEventListener('cfs:contact-focus', (e) => {
    if ((e as CustomEvent<{ focused: boolean }>).detail?.focused) tutorial.note('focus');
  });
  window.addEventListener('cfs:radar-lock-state', (e) => {
    tutorial.setLockState((e as CustomEvent<LockState>).detail ?? null);
  });
  window.addEventListener('cfs:landing-guidance', (e) => {
    const g = (e as CustomEvent<LandingGuidance | null>).detail;
    tutorial.setIlsState(g?.ils ?? null);
    tutorial.setAutolandBlockers(autolandEligibility().blockers);
  });
  window.addEventListener('cfs:equipment-fire', () => tutorial.note('fire'));
  window.addEventListener('cfs:countermeasure', () => tutorial.note('countermeasure'));
  window.addEventListener('cfs:equipment-select', () => tutorial.note('weapon-cycle'));
  window.addEventListener('cfs:cannon-fire', () => tutorial.note('cannon'));
  window.addEventListener('cfs:mfd-switch', () => tutorial.note('mfd'));
  window.addEventListener('cfs:gear-toggle', () => tutorial.note('gear'));
  window.addEventListener('cfs:gear-state', (e) => {
    setTutorialFlag('gearDown', Boolean((e as CustomEvent<{ down?: boolean }>).detail?.down));
  });
  window.addEventListener('cfs:canopy-toggle', () => tutorial.note('canopy'));
  window.addEventListener('cfs:autoland-state', (e) => {
    const status = (e as CustomEvent<{ status?: string }>).detail?.status;
    if (status === 'engaged' || status === 'captured') {
      setTutorialFlag('autoland', true);
      tutorial.note('autoland-engaged');
    } else if (status === 'go-around') {
      setTutorialFlag('autoland', false);
      tutorial.note('go-around');
    }
  });
  window.addEventListener('cfs:landing-site-select', () => tutorial.note('landing-site'));
  window.addEventListener('cfs:landing-approach-state', (e) => {
    setTutorialFlag('landingGuide', Boolean((e as CustomEvent<{ active?: boolean }>).detail?.active));
  });
  window.addEventListener('cfs:cockpit-control', (e) => {
    const id = (e as CustomEvent<{ id?: string }>).detail?.id;
    if (id) tutorial.noteControl(id);
  });
  let lastCockpitInteractAt = -Infinity;
  window.addEventListener('cfs:cockpit-interacted', () => { lastCockpitInteractAt = performance.now(); });
  tutorialNextBtn.addEventListener('click', () => advanceTutorial());

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pauseFlight(); // the wall clock would otherwise run on without the sim
  });

  booted = true;
  tutorialBtn.disabled = false;
  startBtn.textContent = '起飛／自由飛行 / TAKE OFF';
  updateHomeSummary();
  showOverlay('menu');
  setMode('menu');
  startBtn.focus({ preventScroll: true });

  // ---- main loop ----------------------------------------------------------------------------
  let shownThrottle = -1;
  let lastFrame = performance.now();
  let statFrames = 0;
  let statStart = lastFrame;
  let fps = 0;
  let bufW = 0;
  let bufH = 0;

  // The home scene keeps orbiting on its own; mouse position adds a soft parallax look offset.
  let attractPointerX = 0;
  let attractPointerY = 0;
  let attractPointerTargetX = 0;
  let attractPointerTargetY = 0;
  window.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || mode !== 'menu') return;
    attractPointerTargetX = Math.max(-1, Math.min(1, (event.clientX / Math.max(1, window.innerWidth) - 0.5) * 2));
    attractPointerTargetY = Math.max(-1, Math.min(1, (event.clientY / Math.max(1, window.innerHeight) - 0.5) * 2));
  });
  window.addEventListener('blur', () => {
    attractPointerTargetX = 0;
    attractPointerTargetY = 0;
  });

  const frame = (now: number): void => {
    requestAnimationFrame(frame);
    const frameMs = now - lastFrame;
    lastFrame = now;

    const scale = dynRes.update(frameMs);
    const dpr = Math.min(window.devicePixelRatio || 1, touchMode ? 1.5 : 2);
    const w = Math.max(1, Math.round(stage.clientWidth * dpr * scale));
    const h = Math.max(1, Math.round(stage.clientHeight * dpr * scale));
    if (w !== bufW || h !== bufH) {
      renderer.resize(w, h);
      bufW = w;
      bufH = h;
    }

    let snap: AircraftSnapshot | null = null;

    if (mode === 'menu' || mode === 'loading') {
      audio.silence();
      aircraftView?.setVisible(false);
      const pointerEase = 1 - Math.exp(-Math.min(frameMs, 100) / 180);
      attractPointerX += (attractPointerTargetX - attractPointerX) * pointerEase;
      attractPointerY += (attractPointerTargetY - attractPointerY) * pointerEase;
      renderer.render(attractCamera(now, attractPointerX, attractPointerY));
      hud.draw(null, aircraft, now);
    } else if (mode === 'paused') {
      // frozen picture: same snapshot, same camera as the moment of pausing
      snap = frozenSnap;
      aircraftView?.setVisible(true);
      if (rig.last) renderer.render(rig.last);
      aircraftView?.render(look.yaw, look.pitch, stage.clientWidth, stage.clientHeight, Math.min(frameMs / 1000, 0.1), rig.last?.fovY);
      hud.draw(snap, aircraft, now, rig.last?.fovY, look);
    } else {
      // flying or crashed: the simulation keeps running (the wreck just stops moving)
      if (touchMode) touch.update(Math.min(frameMs / 1000, 0.1));
      input.update(Math.min(frameMs / 1000, 0.1));
      const c = input.state;
      document.body.dataset.throttle = String(c.throttle);
      window.dispatchEvent(new CustomEvent('cfs:throttle-state', { detail: { value: c.throttle } }));
      if (autopilot.enabled && lastSnap && mode === 'flying') {
        const attitude = attitudeFromQuat(lastSnap.orientation);
        if (autopilot.mode === 'follow' && followTarget?.alive && followTarget.id === autopilot.targetId) {
          // Hold a fixed trailing station; this is formation following, not interception.
          const waypoint = getFollowWaypoint(followTarget.position, followTarget.velocity, attitude.heading, 200, 0);
          autopilot.targetAltitude = waypoint[1];
          autopilot.targetHeading = Math.atan2(waypoint[0] - lastSnap.position[0], -(waypoint[2] - lastSnap.position[2]));
        }
        const stickActive = Math.abs(c.pitch) > 0.025 || Math.abs(c.roll) > 0.025 || Math.abs(c.yaw) > 0.025;
        if (autopilot.stickOverride && stickActive) autopilot.lastStickInputAt = now;
        if (autopilot.stickOverride && now - autopilot.lastStickInputAt >= 5000) {
          autopilot.stickOverride = false;
          publishAutopilotState();
        }
        if (autopilot.throttleManual && now - autopilot.lastThrottleInputAt >= 5000) {
          autopilot.throttleManual = false;
          publishAutopilotState();
        }
        if (autopilot.mode === 'autoland') {
          const g = landingGuidance;
          if (!g || g.phase === 'MISSED' || (g.ils.goAroundReasons.length > 0 && g.distanceAlong < 2500 && g.distanceAlong > 0)) {
            // approach cancelled or missed: hold level and climb away instead of flying on blindly
            autopilot.mode = 'hold';
            autopilot.targetAltitude = Math.max(lastSnap.altitude, 600) + 200;
            autopilot.targetHeading = g ? g.course : attitude.heading;
            autopilot.throttle = 0.9;
            publishAutoland('go-around', `AUTOLAND OFF · GO AROUND${g?.ils.goAroundReasons[0] ? '：' + g.ils.goAroundReasons[0] : ''}`);
            setTutorialFlag('autoland', false);
            tutorial.note('go-around');
            publishAutopilotState();
          } else {
            if (g.ils.stable && lastAutolandStatus === 'engaged') {
              publishAutoland('captured', `AUTOLAND CAPTURED · 穩定進場 ${g.site.name}`);
            }
            const carrier = g.site.kind === 'carrier';
            const dt = lastAutolandAt ? Math.min(0.1, (now - lastAutolandAt) / 1000) : 1 / 60;
            lastAutolandAt = now;
            if (!autopilot.stickOverride) {
              const cmd = autolandCommand(autolandState, {
                distanceAlong: g.distanceAlong,
                lateralError: g.lateralError,
                course: g.course,
                height: lastSnap.position[1] - (carrier ? CARRIER.deckY : 0),
                verticalSpeed: lastSnap.velocity[1],
                airspeed: lastSnap.airspeed,
                beta: lastSnap.beta,
                pitch: attitude.pitch,
                roll: attitude.roll,
                heading: attitude.heading,
                rates: [lastSnap.angularVelocity[0], lastSnap.angularVelocity[1], lastSnap.angularVelocity[2]],
                approachSpeed: approachSpeed(currentStallSpeed()),
                aimDistance: carrier ? CARRIER_AIM_DISTANCE : RUNWAY_AIM_DISTANCE,
                dt,
              });
              c.pitch = cmd.pitch;
              c.roll = cmd.roll;
              c.yaw = cmd.yaw;
              if (!autopilot.throttleManual) c.throttle = cmd.throttle;
            }
          }
        }
        const headingError = Math.atan2(
          Math.sin(autopilot.targetHeading - attitude.heading),
          Math.cos(autopilot.targetHeading - attitude.heading),
        );
        if (!autopilot.stickOverride && autopilot.mode !== 'autoland') {
          c.pitch = Math.max(-0.32, Math.min(0.32,
            (autopilot.targetAltitude - lastSnap.altitude) * autopilot.altitudeGain - attitude.pitch * autopilot.pitchDamping - lastSnap.angularVelocity[2] * 0.24));
          if (autopilot.mode === 'follow') {
            const desiredBank = Math.max(-0.48, Math.min(0.48, headingError * 1.25));
            c.roll = Math.max(-0.85, Math.min(0.85,
              (desiredBank - attitude.roll) * 2.1 - lastSnap.angularVelocity[0] * 0.22));
            c.yaw = Math.max(-0.3, Math.min(0.3, -lastSnap.beta * 2.5 - lastSnap.angularVelocity[1] * 0.08));
          } else {
            c.roll = Math.max(-0.45, Math.min(0.45, -attitude.roll * autopilot.rollGain - lastSnap.angularVelocity[0] * 0.22));
            c.yaw = Math.max(-0.3, Math.min(0.3, headingError * autopilot.headingGain - lastSnap.angularVelocity[1] * autopilot.yawDamping));
          }
        }
        if (autopilot.mode === 'follow') {
          if (!autopilot.throttleManual && followTarget) {
            const targetSpeed = Math.hypot(...followTarget.velocity);
            c.throttle = Math.max(0.15, Math.min(1, 0.55 + (targetSpeed - lastSnap.airspeed) * 0.012));
          }
        } else if (autopilot.mode !== 'autoland') {
          c.throttle = autopilot.throttle;
        }
      }
      aircraftView?.setControls({ pitch: c.pitch, roll: c.roll, yaw: c.yaw, gear: visualGear, flaps: 0, canopy: visualCanopy });
      if (touchMode && Math.abs(c.throttle - shownThrottle) > 1e-3) {
        shownThrottle = c.throttle;
        touch.setThrottle(c.throttle);
      }
      if (
        mode === 'flying' &&
        (Math.abs(c.throttle - lastSent.throttle) > 1e-3 ||
          Math.abs(c.pitch - lastSent.pitch) > 1e-3 ||
          Math.abs(c.roll - lastSent.roll) > 1e-3 ||
          Math.abs(c.yaw - lastSent.yaw) > 1e-3)
      ) {
        physics.setControls(c);
        lastSent = { ...c };
      }

      snap = physics.sample(now) ?? lastSnap;
      if (snap) {
        lastSnap = snap;
        if (!snap.crashed && !snap.landed) {
          const kt = snap.airspeed * MS_TO_KT;
          stats.maxKt = Math.max(stats.maxKt, kt);
          stats.preCrashKt = kt;
          stats.maxG = Math.max(stats.maxG, snap.loadFactor);
          stats.minAlt = Math.min(stats.minAlt, snap.altitude);
        } else if (mode === 'flying') {
          autopilot.enabled = false;
          autopilot.mode = 'hold';
          autopilot.targetId = null;
          publishAutopilotState();
          setMode('crashed');
          crashedAtMs = now;
        }
        if (mode === 'flying' && landingGuidance && !autopilot.enabled) {
          const eligibility = autolandEligibility();
          const want = eligibility.armed ? 'armed' : 'locked';
          if (lastAutolandStatus !== want) {
            publishAutoland(want, eligibility.armed
              ? `AUTOLAND ARMED · ${autolandAdvice(currentStallSpeed())}`
              : `AUTOLAND 未就緒：${eligibility.blockers[0]}`);
          }
        } else if (mode === 'flying' && !landingGuidance && (lastAutolandStatus === 'armed' || lastAutolandStatus === 'locked')) {
          publishAutoland('off', '');
        }
        if (snap.landed && !wasLanded) emitSound('touchdown');
        wasLanded = snap.landed;
        if (mode === 'flying' && ((prevThrottleForSound < 0.98 && c.throttle >= 0.98) || (prevThrottleForSound > 0.02 && c.throttle <= 0.02))) {
          emitSound('throttle-detent');
        }
        prevThrottleForSound = c.throttle;
        if (tutorialOn && mode === 'flying') {
          renderTutorial(tutorial.update(snap));
          if (look.active) tutorial.note('look');
        }
        if (activeMission) updateMission(snap, frameMs); else updatePlaySetup(snap, frameMs);
        audio.update(snap.crashed || snap.landed ? null : (activeWarnings(snap.warnMask)[0] ?? null), now);
        engineAudio.update(snap, mode === 'flying' && !snap.crashed);
        environmentAudio.update(snap, mode === 'flying' || mode === 'crashed');
        look.update(frameMs / 1000);
        window.dispatchEvent(new CustomEvent('cfs:look-direction', {
          detail: { yaw: look.yaw, pitch: look.pitch },
        }));
        const attitude = attitudeFromQuat(snap.orientation);
        cockpit.setFlightReadout(snap.altitude, snap.airspeed * MS_TO_KT, attitude.heading);
        const cam = rig.update(snap, aircraft, now, look);
        window.dispatchEvent(new CustomEvent('cfs:flight-snapshot', {
          detail: {
            x: snap.position[0],
            y: snap.altitude,
            z: snap.position[2],
            heading: attitude.heading,
            speed: snap.airspeed,
            verticalSpeed: snap.velocity[1],
            snapshot: snap,
            camera: cam,
          },
        }));
        aircraftView?.setVisible(true);
        renderer.render(cam);
        aircraftView?.render(look.yaw, look.pitch, stage.clientWidth, stage.clientHeight, Math.min(frameMs / 1000, 0.1), cam.fovY);
        hud.draw(snap, aircraft, now, cam.fovY, look);
        if (mode === 'crashed' && crashEl.hidden && !transitioning && !missionResultPending && !missionResultShown && now - crashedAtMs > CRASH_CARD_DELAY_MS) {
          showCrashCard(snap);
        }
      } else {
        hud.draw(null, aircraft, now);
      }
    }

    statFrames++;
    if (now - statStart >= 500) {
      fps = (statFrames * 1000) / (now - statStart);
      statFrames = 0;
      statStart = now;
      statusEl.textContent =
        `${renderer.backend.toUpperCase()}  ${fps.toFixed(0)} FPS  (${dynRes.smoothedFrameMs.toFixed(1)} ms)\n` +
        `render ${bufW}x${bufH} @ ${(scale * 100).toFixed(0)}%  draws ${renderer.stats.drawCalls}  inst ${renderer.stats.instances}\n` +
        `physics ${physics.measuredHz.toFixed(1)} Hz  t=${snap ? snap.time.toFixed(1) : '-'} s` +
        (fallbackLog.length ? `\nfallback: ${fallbackLog.join(' | ')}` : '') +
        (physics.lastError ? `\nphysics error: ${physics.lastError}` : '');
    }
  };
  requestAnimationFrame(frame);
}

boot().catch((e: unknown) => {
  console.error(e);
  fail(`啟動失敗：\n${e instanceof Error ? e.message : String(e)}`);
});
