import { quatRotate, type Vec3 } from '../core/math';
import { attitudeFromQuat } from '../cockpit/camera';
import { aircraftRegistry, type AircraftDefinition } from '../aircraft/registry';
import type { CameraState } from '../rendering/Renderer';
import type { AircraftSnapshot } from '../physics/stateLayout';
import { CombatSimulation, PLAYER_TARGET_ID, distanceBetween, launchEnvelope, type CombatContact, type CombatTargetKind, type DecoyKind } from './simulation';
import { getMissileDefinition, resolveWeaponId } from './missileCatalog';
import { checkLaunchLock, irLockRangeM } from './guidance/seekerState';
import {
  closureRate, evaluateLock, isLockOptionalMode, stepLockQuality,
  type LockInput, type LockState,
} from './radarLock';
import { cannonTriggerIntervalSeconds, getCannonDefinition } from './cannonCatalog';
import { getAircraftTraits, helmetSightFor, sweepAngleDeg, thermalState } from '../aircraft/traits';
import { HELMET_SIGHT_EVENT, lookDirectionBody, solveHelmetCannon } from './helmetCannon';
import {
  PodSystem, podDamageFromSubsystems, publishPodState, resolveActiveAircraftEffects,
  type ActiveAircraftEffects, type PodActionResult, type TargetingEnvironment,
} from '../aircraft/podSystems';
import { validatePodLoadout } from '../aircraft/pods';
import {
  parseLoadoutSelection, summarizeLoadout, type LoadoutSelection,
} from '../aircraft/loadoutSelection';
import { CombatAircraftEntity, type AIFlightBehavior } from './aircraftEntity';
import {
  aiDamageFactors, damageEffects, playerMaxHealth,
  type DamageEffects, type DamageTier,
} from './damage';
import { collectAiTrafficVisuals, createAiCrashVisual, type AiCrashVisual } from './aiAircraftVisuals';
import { CombatProjectileScene } from './projectileScene';
import { SITE_MARKERS, RUNWAYS, airportBuildings } from '../world/sites';
import { sampleTerrain } from '../terrain/procedural';
import weaponCatalog from './weapons.json';
import { findMission, missionSpawnPlan, type MissionDefinition, type MissionSpawn } from '../ui/missions';
import { PLAY_SETUP_RUN_ID, buildPlaySetupPlan, readPlaySetupDataset, type PlaySetupPlan } from '../ui/playSetup';
import { createKeymapOverlay, isActionKey, primaryKeyLabel } from '../ui/keymap';
import {
  assessWeapon, cycleWeaponId, lockTargetChoice, nextStep, recommendWeapon,
  smartLaunchPlan, toggleWeaponMode,
  type FlowState, type FlowTarget, type WeaponCandidate, type WeaponMode,
} from './weaponFlow';

type EquipmentId = string;
type FlightSnapshotEvent = CustomEvent<{
  snapshot: AircraftSnapshot;
  camera: CameraState;
}>;
type ProjectedPoint = { x: number; y: number; depth: number };

const EQUIPMENT = Object.fromEntries(weaponCatalog.map((weapon) => [weapon.id, weapon])) as Record<
  EquipmentId,
  (typeof weaponCatalog)[number]
>;
const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const relative = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export class ArcadeProjectileSystem {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly panel: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly reticle: HTMLDivElement;
  private readonly simulation = new CombatSimulation();
  private readonly projectileScene: CombatProjectileScene;
  private readonly airEntities = new Map<string, CombatAircraftEntity>();
  private readonly airframeById = new Map<string, AircraftDefinition>();
  private readonly latestAirSnapshots = new Map<string, AircraftSnapshot>();
  private readonly externalTraffic = new Map<string, {
    id: string;
    aircraftKey: string;
    snapshot: AircraftSnapshot;
    visualControls?: { gear?: number; flaps?: number };
  }>();
  private readonly crashedAirVisuals = new Map<string, AiCrashVisual>();
  private readonly pendingAiRespawns = new Map<string, number>();
  private readonly wasmUrl: string;
  private equipment: EquipmentId = 'stellarine17';
  private ammo: Record<EquipmentId, number> = Object.fromEntries(weaponCatalog.map((weapon) => [weapon.id, weapon.capacity]));
  /** Missiles actually loaded per type (loadout page); ammo starts at these counts. */
  private loadedCounts: Record<EquipmentId, number> = { ...this.ammo };
  private cooldowns: Record<EquipmentId, number> = Object.fromEntries(weaponCatalog.map((weapon) => [weapon.id, 0]));
  private selectedTargetId: string | null = null;
  /** Pilot requested lock; `focused` (established) is derived from lock quality. */
  private lockRequested = false;
  private lockQuality = 0;
  private lockState: LockState | null = null;
  private lastLockSignature = '';
  private get focused(): boolean { return this.lockState?.established ?? false; }
  private landingSiteId: string | null = null;
  private landingSiteIndex = 0;
  private initialized = false;
  private lastMode = '';
  private lastSimTime = 0;
  private lastFrameTime = performance.now();
  private lastUiTime = 0;
  private lastUiSignature = '';
  private lastContactsSignature = '';
  private readonly notifiedDestroyed = new Set<string>();
  /** Keys currently held for cannon fire (Shift / G / Space in cannon mode). */
  private readonly cannonKeys = new Set<string>();
  private get cannonHeld(): boolean { return this.cannonKeys.size > 0; }
  /** What Space fires: missile (smart launch) or cannon (hold). ` toggles. */
  private weaponMode: WeaponMode = 'missile';
  private readonly keymapOverlay: HTMLDivElement;
  /** Visible in-flight feedback line (the dashboard panel is hidden in flight). */
  private readonly toast: HTMLDivElement;
  private cannonBurstUntil = 0;
  private cannonAccumulator = 0;
  private cannonFlash = 0;
  private missileFlash = 0;
  private message = '';
  private messageUntil = 0;
  private radarRange = 20_000;
  private radarSensitivity = 0.5;
  /** Physical RADAR switch on the left console ('cfs:radar-power'). */
  private radarPower = true;
  private autopilotEnabled = false;
  private landingApproachActive = false;
  private airEntitiesReady = false;
  private airEntitiesStarting: Promise<void> | null = null;
  private airEntityGeneration = 0;
  private aiActive = false;
  private hostileTimer = 20;
  private hostileLaunches = 0;
  /** Queued follow-up shots (salvo second angle / re-attack), seconds left. */
  private readonly pendingHostileShots: Array<{ delay: number; equipmentId: string }> = [];
  /** Player airframe health (damage system); max from armour hit points. */
  private playerHealth = 6;
  private playerMaxHealthValue = 6;
  private playerDamageTier: DamageTier = 'intact';
  private playerDestroyed = false;
  /** Structural (overspeed) damage already converted into health loss. */
  private structuralDamageApplied = 0;
  private lastDamagePublishSignature = '';
  private lastThreatPublishAt = 0;
  private readonly aiDamageApplied = new Map<string, number>();
  private thermalWarningActive = false;
  private lastSweepDeg = -1;
  /** Active campaign mission (dataset.mission), null in free flight. */
  private activeMission: MissionDefinition | null = null;
  private readonly missionSpawnById = new Map<string, MissionSpawn>();
  private escortDestinationWorld: Vec3 | null = null;
  private playPlan: PlaySetupPlan | null = null;
  private playWave = 0;
  private playOrigin: Vec3 | null = null;
  private playHeading = 0;
  /** Active pod modes (batch B): EW/recon/datalink/targeting/drop-tank state. */
  private readonly podSystem = new PodSystem([]);
  private podPublishTimer = 0;
  private lastPodTargetId: string | null = null;
  /** Pilot head direction from main ('cfs:look-direction'), body-frame angles. */
  private lookYaw = 0;
  private lookPitch = 0;
  private helmetEnabled = true;
  private lastHelmetAim: Vec3 | null = null;
  private lastHelmetAimAt = 0;
  private helmetInEnvelope: boolean | null = null;
  private lastFuelKg: number | null = null;

  constructor() {
    this.wasmUrl = new URL(`${import.meta.env.BASE_URL}wasm/physics_engine.wasm`, location.href).href;
    const initial = document.body.dataset.equipment as EquipmentId | undefined;
    if (initial && EQUIPMENT[resolveWeaponId(initial)]) this.equipment = resolveWeaponId(initial);
    this.applyLoadoutAmmo();

    this.canvas = document.createElement('canvas');
    this.canvas.id = 'projectile-effects';
    this.panel = document.createElement('div');
    this.panel.id = 'cockpit-dashboard';
    this.panel.innerHTML = `
      <div class="dashboard-heading"><span>COCKPIT / STORES</span><span>SIM TRAINING</span></div>
      <div class="dashboard-readout" id="dashboard-readout"></div>
      <div class="dashboard-controls">
        <button type="button" data-fire>發射 FIRE (Space)</button>
        <button type="button" data-cannon>機炮 CANNON (Shift)</button>
        <button type="button" data-lock>一鍵鎖定 LOCK (T)</button>
        <button type="button" data-weapon-cycle>切換彈種 (Q)</button>
        <button type="button" data-weapon-mode>模式：飛彈 (\`)</button>
        <button type="button" data-chaff>CHAFF 干擾絲 (X)</button>
        <button type="button" data-flare>FLARE 熱焰彈 (Z)</button>
        <button type="button" data-autopilot>自動駕駛：OFF</button>
        <button type="button" data-keymap-help>按鍵說明 (?)</button>
      </div>
      <div class="dashboard-lock" id="lock-readout">雷達：搜尋中</div>
      <div class="dashboard-next-step" id="weapon-next-step" style="font-weight:600"></div>
      <div class="dashboard-note" id="combat-feedback">Space 發射 · T 一鍵鎖定 · Q 切換彈種 · \` 機炮/飛彈 · 按住 Shift 機炮 · X 干擾絲 · Z 熱焰彈 · ? 按鍵說明</div>
    `;
    this.status = document.createElement('div');
    this.status.id = 'contact-status';
    this.status.innerHTML = `
      <div class="combat-head"><span>TRAINING RADAR</span><span id="radar-readout">20 KM</span></div>
      <canvas id="combat-radar" width="180" height="180" aria-label="訓練雷達"></canvas>
      <div class="combat-section"><small>CONTACTS / 接觸點</small><div class="contact-actions" id="contact-actions"></div></div>
      <div class="combat-section"><small>LANDING BEACONS / 降落信標</small><div class="landing-beacon-actions" id="landing-beacon-actions"><button type="button" data-landing-prev aria-label="上一個降落信標">上一則</button><span id="landing-beacon-current">選取設施</span><button type="button" data-landing-next aria-label="下一個降落信標">下一則</button></div></div>
      <div class="combat-focus"><span id="contact-name">等待雷達接觸</span><button type="button" id="focus-state" data-focus>鎖定</button></div>
      <div class="combat-lock" id="lock-state">SEARCH 搜尋中</div>
      <div class="radar-config">
        <label>雷達範圍 <span id="radar-range-out">20 km</span><input id="radar-range" type="range" min="2" max="80" step="1" value="20" aria-label="雷達範圍"></label>
        <label>靈敏度 <span id="radar-sens-out">50%</span><input id="radar-sens" type="range" min="10" max="100" step="1" value="50" aria-label="雷達靈敏度"></label>
      </div>
      <div class="combat-hint" id="radar-hint">目標：選取並鎖定後發射；機場／航艦：點選信標開始進場導引。</div>
    `;
    this.reticle = document.createElement('div');
    this.reticle.id = 'view-reticle';
    this.reticle.setAttribute('aria-hidden', 'true');
    this.reticle.innerHTML = '<i></i><b></b>';
    this.keymapOverlay = createKeymapOverlay();
    this.toast = document.createElement('div');
    this.toast.id = 'combat-toast';
    this.toast.setAttribute('role', 'status');
    this.toast.style.cssText = 'position:fixed;left:50%;bottom:18%;transform:translateX(-50%);'
      + 'z-index:30;max-width:min(640px,92vw);padding:8px 14px;border:1px solid rgba(125,255,154,.5);'
      + 'border-radius:6px;background:rgba(2,14,8,.88);color:#d9f7e1;text-align:center;'
      + 'font:600 14px/1.45 ui-monospace,monospace;pointer-events:none;display:none';
    document.body.append(this.canvas, this.panel, this.status, this.reticle, this.keymapOverlay, this.toast);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Combat display canvas unavailable');
    this.ctx = ctx;
    this.projectileScene = new CombatProjectileScene(document.body);

    this.panel.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) return;
      if (target.hasAttribute('data-fire')) this.launch();
      if (target.hasAttribute('data-cannon')) this.cannonBurstUntil = performance.now() + 600;
      if (target.hasAttribute('data-lock')) this.oneKeyLock();
      if (target.hasAttribute('data-weapon-cycle')) this.cycleWeapon();
      if (target.hasAttribute('data-weapon-mode')) this.toggleWeaponMode();
      if (target.hasAttribute('data-keymap-help')) this.toggleKeymapOverlay();
      if (target.hasAttribute('data-chaff')) this.dispenseCountermeasure('chaff');
      if (target.hasAttribute('data-flare')) this.dispenseCountermeasure('flare');
      if (target.hasAttribute('data-autopilot')) window.dispatchEvent(new Event('cfs:autopilot-toggle'));
      // Return keyboard focus to the game so Space/T/Q keep working.
      target.blur();
    });
    this.status.addEventListener('click', (event) => {
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) return;
      if (target.hasAttribute('data-landing-prev')) { this.cycleLandingSite(-1); return; }
      if (target.hasAttribute('data-landing-next')) { this.cycleLandingSite(1); return; }
      if (target.dataset.landingId) { this.selectLandingSite(target.dataset.landingId); return; }
      if (target.dataset.contactId) this.selectContact(target.dataset.contactId);
      if (target.hasAttribute('data-focus')) this.toggleFocus();
    });
    const radarRangeInput = this.status.querySelector<HTMLInputElement>('#radar-range');
    const radarSensInput = this.status.querySelector<HTMLInputElement>('#radar-sens');
    const applyRadarConfig = (): void => {
      const rangeKm = Number(radarRangeInput?.value ?? 20);
      const sens = Number(radarSensInput?.value ?? 50);
      this.radarRange = clamp(rangeKm * 1000, 2000, 80_000);
      this.radarSensitivity = clamp(sens / 100, 0.1, 1);
      const rangeOut = this.status.querySelector<HTMLElement>('#radar-range-out');
      const sensOut = this.status.querySelector<HTMLElement>('#radar-sens-out');
      if (rangeOut) rangeOut.textContent = `${rangeKm} km`;
      if (sensOut) sensOut.textContent = `${sens}%`;
      this.lastUiSignature = '';
      this.updatePanel(true);
    };
    radarRangeInput?.addEventListener('input', applyRadarConfig);
    radarSensInput?.addEventListener('input', applyRadarConfig);
    this.landingSiteIndex = Math.max(0, SITE_MARKERS.findIndex((site) => site.id === this.landingSiteId));
    this.renderLandingBeacon();
    window.addEventListener('cfs:flight-start', () => this.resetFlight());
    window.addEventListener('cfs:flight-snapshot', (event) => this.onSnapshot(event as FlightSnapshotEvent));
    window.addEventListener('cfs:external-aircraft-traffic', (event) => {
      const traffic = (event as CustomEvent<{ traffic?: Array<{
        id: string;
        aircraftKey: string;
        snapshot: AircraftSnapshot;
        visualControls?: { gear?: number; flaps?: number };
      }> }>).detail?.traffic ?? [];
      this.externalTraffic.clear();
      for (const item of traffic) this.externalTraffic.set(item.id, item);
    });
    window.addEventListener('cfs:landing-approach-state', (event) => {
      const state = (event as CustomEvent<{ active?: boolean; siteId?: string | null }>).detail;
      if (state?.siteId) {
        this.landingSiteId = state.siteId;
        const index = SITE_MARKERS.findIndex((site) => site.id === state.siteId);
        if (index >= 0) this.landingSiteIndex = index;
      }
      this.landingApproachActive = Boolean(state?.active);
      this.updatePanel(true);
    });
    window.addEventListener('cfs:missile-launch', () => this.launch());
    window.addEventListener('cfs:gear-fault', (event) => {
      const down = Boolean((event as CustomEvent<{ down?: boolean }>).detail?.down);
      this.setMessage(down ? '⚠ 起落架作動器失效 · 保持放下（阻力增加）' : '⚠ 起落架作動器失效 · 無法放下，準備機腹著陸', 3000);
    });
    window.addEventListener('cfs:autopilot-fault', () => {
      this.setMessage('⚠ 自動駕駛失效（受損）· 改手動飛行', 3000);
    });
    window.addEventListener('cfs:cycle-target', () => this.cycleContact());
    window.addEventListener('cfs:countermeasure-request', (event) => {
      const kind = (event as CustomEvent<{ kind?: string }>).detail?.kind;
      if (kind === 'chaff' || kind === 'flare') this.dispenseCountermeasure(kind);
    });
    window.addEventListener('cfs:weapon-cycle', () => this.cycleWeapon());
    window.addEventListener('cfs:loadout-change', () => {
      if (document.body.dataset.mode !== 'flying') this.applyLoadoutAmmo();
      this.lastUiSignature = '';
      this.renderPanel();
    });
    window.addEventListener('cfs:cannon-trigger', () => { this.cannonBurstUntil = performance.now() + 260; });
    window.addEventListener('cfs:pod-action', (event) => {
      const action = (event as CustomEvent<{ action?: string }>).detail?.action;
      if (action) this.podAction(action);
    });
    window.addEventListener('cfs:helmet-toggle', () => {
      this.helmetEnabled = !this.helmetEnabled;
      const sight = helmetSightFor(this.playerAircraft().key);
      this.setMessage(!sight ? '本機型無頭盔瞄準 · NO HMD'
        : this.helmetEnabled ? `頭盔瞄準 ON · 離軸上限 ${sight.maxOffBoresightDeg}°` : '頭盔瞄準 OFF · 機炮回機首方向', 1600);
      window.dispatchEvent(new CustomEvent('cfs:sound', { detail: { name: 'helmet', variant: this.helmetEnabled ? 'on' : 'off' } }));
    });
    window.addEventListener('cfs:look-direction', (event) => {
      const d = (event as CustomEvent<{ yaw?: number; pitch?: number }>).detail;
      if (Number.isFinite(d?.yaw)) this.lookYaw = d!.yaw!;
      if (Number.isFinite(d?.pitch)) this.lookPitch = d!.pitch!;
    });
    window.addEventListener('cfs:equipment-select', (event) => {
      const rawId = (event as CustomEvent<{ id?: string }>).detail?.id;
      const id = rawId ? resolveWeaponId(rawId) : undefined;
      if (id && EQUIPMENT[id] && (this.loadedCounts[id] ?? 0) > 0) {
        this.equipment = id;
        this.lastUiSignature = '';
        this.renderPanel();
      }
    });
    window.addEventListener('cfs:target-display-config', (event) => {
      const config = (event as CustomEvent<{ rangeKm?: number; sensitivity?: number }>).detail;
      if (Number.isFinite(config?.rangeKm)) this.radarRange = clamp(config.rangeKm! * 1000, 2000, 80_000);
      if (Number.isFinite(config?.sensitivity)) this.radarSensitivity = clamp(config.sensitivity!, 0.1, 1);
      const rangeInput = this.status.querySelector<HTMLInputElement>('#radar-range');
      const sensInput = this.status.querySelector<HTMLInputElement>('#radar-sens');
      if (rangeInput) rangeInput.value = String(Math.round(this.radarRange / 1000));
      if (sensInput) sensInput.value = String(Math.round(this.radarSensitivity * 100));
      this.lastUiSignature = '';
    });
    window.addEventListener('cfs:radar-power', (event) => {
      this.radarPower = Boolean((event as CustomEvent<{ on?: boolean }>).detail?.on);
      if (!this.radarPower) {
        this.lockRequested = false;
        this.lockQuality = 0;
        this.refreshLockState(0);
        this.dispatchFocus();
        this.setMessage('雷達 OFF · RADAR OFF', 1400);
      } else {
        this.setMessage('雷達 ON · RADAR ON', 1400);
      }
      this.lastUiSignature = '';
      this.updatePanel(true);
    });
    window.addEventListener('cfs:autopilot-state', (event) => {
      this.autopilotEnabled = Boolean((event as CustomEvent<{ enabled?: boolean }>).detail?.enabled);
      const mode = (event as CustomEvent<{ enabled?: boolean; mode?: string }>).detail?.mode;
      const button = this.panel.querySelector<HTMLButtonElement>('[data-autopilot]');
      if (button) {
        button.textContent = this.autopilotEnabled
          ? (mode === 'follow' ? '自動跟隨：ON' : '自動駕駛：ON')
          : '自動駕駛：OFF';
        button.dataset.active = String(this.autopilotEnabled);
        button.dataset.mode = mode ?? 'hold';
      }
    });
    window.addEventListener('keydown', (event) => {
      // Browser/OS chords (Ctrl+Shift+R…) and typing in form fields never
      // drive the game — including the help overlay.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const keyTarget = event.target as HTMLElement | null;
      if (keyTarget && (keyTarget.tagName === 'INPUT' || keyTarget.tagName === 'TEXTAREA'
        || keyTarget.tagName === 'SELECT' || keyTarget.isContentEditable)) return;
      // Help overlay works on every screen (? / F1 from keymap).
      if (!event.repeat && isActionKey(event.code, 'help')
        && (event.code !== 'Slash' || event.key === '?' || event.shiftKey)) {
        event.preventDefault();
        this.cannonKeys.clear();
        this.toggleKeymapOverlay();
        return;
      }
      if (!this.keymapOverlay.hidden) return;
      if (document.body.dataset.mode !== 'flying') return;
      const code = event.code;
      if (isActionKey(code, 'cannon')) {
        // Shift (new) / G (legacy alias): hold to fire.
        event.preventDefault();
        this.cannonKeys.add(code);
      } else if (isActionKey(code, 'fire')) {
        event.preventDefault();
        if (code === 'Space' && this.weaponMode === 'cannon') {
          this.cannonKeys.add(code);
        } else if (!event.repeat) {
          this.launch();
        }
      } else if (!event.repeat && isActionKey(code, 'lock-nearest')) {
        event.preventDefault();
        this.oneKeyLock();
      } else if (!event.repeat && isActionKey(code, 'weapon-mode')) {
        event.preventDefault();
        this.toggleWeaponMode();
      } else if (!event.repeat && isActionKey(code, 'weapon-cycle')) {
        event.preventDefault();
        this.cycleWeapon();
      } else if (!event.repeat && isActionKey(code, 'chaff')) {
        event.preventDefault();
        this.dispenseCountermeasure('chaff');
      } else if (!event.repeat && isActionKey(code, 'flare')) {
        event.preventDefault();
        this.dispenseCountermeasure('flare');
      } else if (!event.repeat && isActionKey(code, 'cycle-target')) {
        event.preventDefault();
        this.cycleContact();
      } else if (!event.repeat && (isActionKey(code, 'pod-jam') || isActionKey(code, 'pod-laser')
        || isActionKey(code, 'pod-scan') || isActionKey(code, 'pod-link')
        || isActionKey(code, 'pod-jettison') || isActionKey(code, 'helmet-toggle'))) {
        event.preventDefault();
        const action = { KeyJ: 'jam', KeyK: 'laser', KeyU: 'scan', KeyI: 'link', KeyY: 'jettison' }[code];
        if (action) this.podAction(action);
        else window.dispatchEvent(new Event('cfs:helmet-toggle'));
      }
    });
    window.addEventListener('keyup', (event) => {
      this.cannonKeys.delete(event.code);
    });
    window.addEventListener('blur', () => { this.cannonKeys.clear(); });

    this.renderPanel();
    requestAnimationFrame(this.frame);
  }

  /** Player airframe from the hangar selection. */
  private playerAircraft() {
    return aircraftRegistry.find(document.body.dataset.aircraft ?? '') ?? aircraftRegistry.default;
  }

  /**
   * The player's loadout selection, published by the loadout page as JSON on
   * `document.body.dataset.loadout` (with `dataset.pods` / `dataset.equipment`
   * kept as derived mirrors). Null when no selection has been published.
   */
  private playerLoadout(): LoadoutSelection | null {
    const raw = document.body.dataset.loadout;
    if (!raw) return null;
    return parseLoadoutSelection(raw, this.playerAircraft());
  }

  /** Equipped pods from the loadout selection; invalid selections are dropped. */
  private playerPods(): string[] {
    const selection = this.playerLoadout();
    const ids = selection
      ? summarizeLoadout(this.playerAircraft(), selection).podIds
      : (document.body.dataset.pods ?? '').split(',').map((id) => id.trim()).filter(Boolean);
    return validatePodLoadout(this.playerAircraft(), ids).ok ? ids : [];
  }

  /**
   * Seed missile ammunition from the loadout selection: exactly the loaded
   * types and counts, nothing else. Without a selection (legacy entry) the
   * catalogue capacities remain as before.
   */
  private applyLoadoutAmmo(): void {
    const selection = this.playerLoadout();
    if (!selection) return;
    const counts = summarizeLoadout(this.playerAircraft(), selection).weaponCounts;
    this.loadedCounts = Object.fromEntries(weaponCatalog.map((weapon) => [weapon.id, counts[weapon.id] ?? 0]));
    this.ammo = { ...this.loadedCounts };
    const active = selection.activeWeaponId;
    this.equipment = active && (counts[active] ?? 0) > 0
      ? active
      : weaponCatalog.find((weapon) => (counts[weapon.id] ?? 0) > 0)?.id ?? this.equipment;
  }

  /** Q / dashboard button / physical WPN: cycle to the next loaded missile. */
  private cycleWeapon(): void {
    if (document.body.dataset.mode !== 'flying') return;
    const next = cycleWeaponId(this.weaponCandidates(), this.equipment);
    if (!next) {
      this.setMessage(`未掛載飛彈或彈藥耗盡 · 按 ${primaryKeyLabel('weapon-mode')} 用機炮，或回裝備頁選配`, 1600);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    this.weaponMode = 'missile';
    this.applyWeaponSelection(next);
    this.setMessage(`${EQUIPMENT[this.equipment].name} · ${this.ammo[this.equipment]} 枚`, 1200);
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  /** Select a missile type everywhere it is mirrored (dataset + event). */
  private applyWeaponSelection(id: string): void {
    this.equipment = id;
    document.body.dataset.equipment = id;
    window.dispatchEvent(new CustomEvent('cfs:equipment-select', { detail: { id } }));
  }

  /** ` / dashboard button: Space fires cannon <-> missile. */
  private toggleWeaponMode(): void {
    if (document.body.dataset.mode !== 'flying') return;
    this.weaponMode = toggleWeaponMode(this.weaponMode);
    this.cannonKeys.clear();
    this.setMessage(this.weaponMode === 'cannon'
      ? `機炮模式 · 按住 ${primaryKeyLabel('fire')} 連發（${primaryKeyLabel('weapon-mode')} 切回飛彈）`
      : `飛彈模式 · ${EQUIPMENT[this.equipment].name} · 按 ${primaryKeyLabel('fire')} 發射`, 1400);
    window.dispatchEvent(new CustomEvent('cfs:weapon-mode', { detail: { mode: this.weaponMode } }));
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  private toggleKeymapOverlay(): void {
    this.keymapOverlay.hidden = !this.keymapOverlay.hidden;
    // main.ts listens: opening help mid-flight pauses the sim (the
    // 2026-12-19 recording read help for ~45 s while the jet descended
    // into the ground), closing resumes only if help caused the pause.
    window.dispatchEvent(new CustomEvent('cfs:keymap-overlay', {
      detail: { open: !this.keymapOverlay.hidden },
    }));
  }

  /** Live contacts adapted for the pure weapon-flow logic. */
  private flowTargets(): FlowTarget[] {
    return this.simulation.contacts.map((contact) => ({
      id: contact.id,
      kind: contact.kind,
      faction: contact.faction,
      alive: contact.alive,
      rangeM: this.latestSnapshot
        ? distanceBetween(contact.position, this.latestSnapshot.position) : 0,
      withinRadar: this.withinRadarRange(contact),
      radarEmitting: contact.radarEmitting,
    }));
  }

  private weaponCandidates(): WeaponCandidate[] {
    const wingman = this.wingmanAvailable();
    const contact = this.selectedContact();
    const sensorFactor = this.playerEffects().irLockRangeFactor;
    return weaponCatalog.map((weapon) => {
      const definition = getMissileDefinition(weapon.id);
      return {
        id: weapon.id,
        name: weapon.name,
        kind: this.equipmentKind(weapon.category),
        ammo: this.ammo[weapon.id] ?? 0,
        cooldownSec: this.cooldowns[weapon.id] ?? 0,
        minRangeM: definition.minRangeM,
        maxRangeM: definition.maxRangeM,
        lockOptional: isLockOptionalMode(definition.seekerModel.mode, wingman),
        seekerMode: definition.seekerModel.mode,
        launchOffBoresightDeg: definition.seekerModel.launchOffBoresightDeg,
        irLockRangeM: irLockRangeM(definition, contact?.heatSignature ?? 1, sensorFactor),
      };
    });
  }

  private flowState(): FlowState {
    const candidates = this.weaponCandidates();
    const target = this.flowTargets().find((t) => t.id === this.selectedTargetId) ?? null;
    const contact = this.selectedContact();
    let offBoresightDeg: number | undefined;
    if (contact && this.latestSnapshot) {
      const forward = quatRotate(this.latestSnapshot.orientation, [1, 0, 0]);
      const los = relative(contact.position, this.latestSnapshot.position);
      const len = Math.hypot(los[0], los[1], los[2]) || 1;
      offBoresightDeg = (Math.acos(clamp(
        (forward[0] * los[0] + forward[1] * los[1] + forward[2] * los[2]) / len, -1, 1,
      )) * 180) / Math.PI;
    }
    return {
      mode: this.weaponMode,
      radarPower: this.radarPower,
      target,
      hostileExists: this.simulation.contacts.some((c) => c.alive && c.faction === 'hostile'),
      hostileWithinRadar: this.simulation.contacts.some(
        (c) => c.alive && c.faction === 'hostile' && this.withinRadarRange(c)),
      offBoresightDeg,
      lockRequested: this.lockRequested,
      locked: this.focused,
      lockQuality01: this.lockState?.quality ?? 0,
      current: candidates.find((w) => w.id === this.equipment) ?? null,
      candidates,
      cannonRounds: this.simulation.cannonRounds,
    };
  }

  /**
   * 自動選彈: when the current missile cannot engage this target (wrong
   * kind / no ammo / out of envelope), switch to the recommended one.
   * A merely-cooling suitable missile is kept. Returns the new name.
   */
  private autoSelectWeapon(target: FlowTarget): string | null {
    const candidates = this.weaponCandidates();
    const current = candidates.find((w) => w.id === this.equipment);
    if (current) {
      const issues = assessWeapon(current, target).issues.filter((i) => i !== 'cooldown');
      if (issues.length === 0) return null;
    }
    const recommended = recommendWeapon(candidates, target);
    if (!recommended || recommended.weaponId === this.equipment) return null;
    this.applyWeaponSelection(recommended.weaponId);
    return EQUIPMENT[recommended.weaponId].name;
  }

  /** Request (not toggle) lock on the selected contact. */
  private requestLock(): void {
    const contact = this.selectedContact();
    if (!contact?.alive || !this.radarPower) return;
    this.lockRequested = true;
    this.refreshLockState(0);
    this.dispatchFocus();
  }

  /**
   * T / dashboard LOCK: 一鍵鎖定 — grab the nearest hostile inside radar
   * range, auto-select a suitable missile, and request lock. Pressing T
   * again while locking/locked walks to the next-nearest hostile.
   */
  private oneKeyLock(): void {
    if (document.body.dataset.mode !== 'flying') return;
    if (!this.radarPower) {
      this.setMessage('雷達未開啟 · 先開左側實體 RADAR 開關', 1600);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    const choice = lockTargetChoice(
      this.flowTargets(), this.selectedTargetId, this.lockRequested || this.focused);
    if (!choice) {
      const hostile = this.simulation.contacts.some((c) => c.alive && c.faction === 'hostile');
      this.setMessage(hostile
        ? '敵機都在雷達範圍外 · 接近後再按 T 鎖定'
        : '雷達上沒有敵對目標', 1600);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    if (choice.id === this.selectedTargetId && (this.lockRequested || this.focused)) {
      this.setMessage(`${choice.id} · ${this.focused ? '已鎖定' : '鎖定中'}（唯一雷達內敵機）· 按 ${primaryKeyLabel('fire')} 發射`, 1600);
      return;
    }
    this.selectContact(choice.id, false);
    const switched = this.autoSelectWeapon(choice);
    this.requestLock();
    this.setMessage(
      `${choice.id} · 鎖定中…${switched ? ` · 自動選彈 ${switched}` : ''} · 鎖定後按 ${primaryKeyLabel('fire')} 發射`,
      1800);
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  /** Cannon rounds + countermeasures from the selection (or airframe defaults). */
  private seedPlayerStores(): void {
    const playerAircraft = this.playerAircraft();
    const selection = this.playerLoadout();
    const cm = playerAircraft.specs.countermeasures ?? { chaff: 60, flare: 60 };
    this.simulation.configureCountermeasures(
      PLAYER_TARGET_ID, selection?.chaff ?? cm.chaff, selection?.flare ?? cm.flare);
    this.simulation.configureCannon(getCannonDefinition(playerAircraft.key), selection?.cannonRounds);
  }

  /** Traits + pods resolved into the numbers combat reads. */
  private playerEffects(): ActiveAircraftEffects {
    return resolveActiveAircraftEffects(this.playerAircraft().key, this.playerPods(), this.podSystem);
  }

  /** Targeting-pod geometry for the selected ground contact. */
  private targetingEnv(): TargetingEnvironment {
    const contact = this.selectedContact();
    const snap = this.latestSnapshot;
    if (!contact || contact.kind !== 'ground' || !contact.alive || !snap) return { targetId: null };
    const forward = quatRotate(snap.orientation, [1, 0, 0]);
    const los = relative(contact.position, snap.position);
    const len = Math.hypot(los[0], los[1], los[2]) || 1;
    const gimbalDeg = (Math.acos(clamp(dot(forward, los) / len, -1, 1)) * 180) / Math.PI;
    return {
      targetId: contact.id, rangeM: len, lineOfSight: true, obscured01: 0, gimbalDeg,
    };
  }

  /** Physical pod buttons / keys (JAM/SCAN/LINK/LASER/ZOOM/JETTISON). */
  private podAction(action: string): void {
    if (document.body.dataset.mode !== 'flying') return;
    let result: PodActionResult;
    const factorsBefore = this.podSystem.factors();
    switch (action) {
      case 'jam': result = this.podSystem.cycleEw(); break;
      case 'scan': result = this.podSystem.cycleRecon(); break;
      case 'link': result = this.podSystem.cycleDatalink(); break;
      case 'laser': result = this.podSystem.toggleLaser(this.targetingEnv()); break;
      case 'zoom': result = this.podSystem.cycleZoom(); break;
      case 'jettison': result = this.podSystem.jettisonTanks(); break;
      default: return;
    }
    this.setMessage(result.message, 2000);
    if (!result.ok) window.dispatchEvent(new Event('cfs:weapon-denied'));
    for (const ev of result.events) {
      window.dispatchEvent(new CustomEvent('cfs:pod-event', { detail: ev }));
    }
    if (action === 'jettison' && result.ok) {
      // Main rebuilds physics scalars + hides the tank mesh.
      const factorsAfter = this.podSystem.factors();
      window.dispatchEvent(new CustomEvent('cfs:pod-jettison', {
        detail: {
          factors: factorsAfter,
          removedMassKg: factorsBefore.massKgDelta - factorsAfter.massKgDelta,
          removedCd0: factorsBefore.cd0Delta - factorsAfter.cd0Delta,
          removedFuelKg: factorsBefore.fuelKgDelta - factorsAfter.fuelKgDelta,
        },
      }));
      const effects = this.playerEffects();
      this.simulation.setDefenseProfile(PLAYER_TARGET_ID, {
        enemyRadarLockRangeFactor: effects.enemyRadarLockRangeFactor,
        radarBreakLockBonus: effects.radarBreakLockBonus,
        damageResistance: getAircraftTraits(this.playerAircraft().key).armor.damageResistance,
      });
    }
    publishPodState(this.podSystem, result.message);
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  /** Per-frame pod resources, laser maintenance, fuel priority, MFD publish. */
  private updatePods(dt: number, snapshot: AircraftSnapshot): void {
    const env = this.targetingEnv();
    const targetId = env.targetId ?? null;
    if (targetId !== this.lastPodTargetId) {
      this.lastPodTargetId = targetId;
      if (this.podSystem.units.some((u) => u.kind === 'targeting')) {
        this.podSystem.setGroundTarget(targetId ? env : null);
      }
    }
    const fx = this.playerDamageEffects();
    this.podSystem.setDamage(podDamageFromSubsystems(fx.subsystems, fx.healthFraction));
    for (const ev of this.podSystem.update(dt, { targeting: env })) {
      window.dispatchEvent(new CustomEvent('cfs:pod-event', { detail: ev }));
      if (ev.type !== 'mode') this.setMessage(ev.message, 2400);
    }
    // Drop tanks burn first: debit tank fuel by the observed total burn.
    if (this.lastFuelKg !== null && snapshot.fuel < this.lastFuelKg) {
      this.podSystem.consumeFuel(this.lastFuelKg - snapshot.fuel);
    }
    this.lastFuelKg = snapshot.fuel;
    this.podPublishTimer -= dt;
    if (this.podPublishTimer <= 0) {
      this.podPublishTimer = 0.25;
      publishPodState(this.podSystem);
    }
  }

  /**
   * A wingman that can feed a third-party datalink track: the formation AI
   * flying with the player, or an external FighterController aircraft.
   */
  private wingmanAvailable(): boolean {
    return this.externalTraffic.size > 0
      || [...this.airEntities.values()].some((entity) => entity.behavior === 'formation');
  }

  /** Current player damage effects (continuous degradation curves). */
  playerDamageEffects(): DamageEffects {
    return damageEffects(this.playerMaxHealthValue > 0
      ? this.playerHealth / this.playerMaxHealthValue : 0);
  }

  private resetPlayerDamage(): void {
    const traits = getAircraftTraits(this.playerAircraft().key);
    this.playerMaxHealthValue = playerMaxHealth(traits.armor.hitPoints);
    this.playerHealth = this.playerMaxHealthValue;
    this.playerDamageTier = 'intact';
    this.playerDestroyed = false;
    this.structuralDamageApplied = 0;
    this.lastDamagePublishSignature = '';
    this.pendingHostileShots.length = 0;
    this.aiDamageApplied.clear();
    this.publishPlayerDamage('reset');
  }

  /** Broadcast hull/subsystem state for HUD, MFD SYS, main physics and audio. */
  private publishPlayerDamage(source: string): void {
    const effects = this.playerDamageEffects();
    const signature = [Math.round(this.playerHealth * 20), effects.tier, source].join('|');
    if (signature === this.lastDamagePublishSignature && source === 'tick') return;
    this.lastDamagePublishSignature = signature;
    window.dispatchEvent(new CustomEvent('cfs:player-damage', {
      detail: {
        health: this.playerHealth,
        maxHealth: this.playerMaxHealthValue,
        fraction: effects.healthFraction,
        tier: effects.tier,
        tierLabel: effects.tierLabel,
        effects,
        source,
        destroyed: this.playerDestroyed,
      },
    }));
  }

  /** Apply raw damage to the player airframe (resistance already in traits). */
  private damagePlayer(rawDamage: number, source: string): void {
    if (this.playerDestroyed || rawDamage <= 0) return;
    const resistance = getAircraftTraits(this.playerAircraft().key).armor.damageResistance;
    this.playerHealth = Math.max(0, this.playerHealth - rawDamage * (1 - resistance));
    const effects = this.playerDamageEffects();
    const tierChanged = effects.tier !== this.playerDamageTier;
    this.playerDamageTier = effects.tier;
    this.publishPlayerDamage(source);
    if (this.playerHealth <= 0) {
      this.playerDestroyed = true;
      this.setMessage('💥 本機被擊毀 · 機體結構失效', 4000);
      window.dispatchEvent(new CustomEvent('cfs:player-destroyed', { detail: { source } }));
    } else if (tierChanged) {
      this.setMessage(`⚠ 機體受損 ${effects.tierLabel} · 機身完整度 ${Math.round(effects.healthFraction * 100)}%（MFD SYS 查看子系統）`, 3200);
    }
    this.lastUiSignature = '';
  }

  /** Own radar range after airframe sensor, DAS and recon-pod factors. */
  private effectiveRadarRange(): number {
    return this.radarRange * (0.65 + this.radarSensitivity * 0.7) * this.playerEffects().radarRangeFactor
      * this.playerDamageEffects().radarRangeFactor;
  }

  private resetFlight(): void {
    this.activeMission = findMission(document.body.dataset.mission);
    const playCfg = this.activeMission ? null : readPlaySetupDataset(document.body.dataset);
    this.playPlan = playCfg ? buildPlaySetupPlan(playCfg, { playerAircraftKey: this.playerAircraft().key, playerAircraftName: this.playerAircraft().displayName }) : null;
    this.playWave = 0; this.playOrigin = null;
    this.missionSpawnById.clear();
    this.escortDestinationWorld = null;
    this.disposeAirEntities();
    this.initialized = false;
    this.selectedTargetId = null;
    this.lockRequested = false;
    this.lockQuality = 0;
    this.lockState = null;
    this.cannonKeys.clear();
    this.weaponMode = 'missile';
    this.cannonBurstUntil = 0;
    this.cannonAccumulator = 0;
    this.applyLoadoutAmmo();
    this.cooldowns = Object.fromEntries(weaponCatalog.map((weapon) => [weapon.id, 0]));
    this.autopilotEnabled = false;
    // Missions give the player time to take off before the first hostile launch.
    this.hostileTimer = this.playPlan ? this.playPlan.hostileFirstLaunchSec : this.activeMission ? 35 : 20;
    this.hostileLaunches = 0;
    const playerAircraft = this.playerAircraft();
    this.seedPlayerStores();
    const effects = this.playerEffects();
    this.simulation.setDefenseProfile(PLAYER_TARGET_ID, {
      enemyRadarLockRangeFactor: effects.enemyRadarLockRangeFactor,
      radarBreakLockBonus: effects.radarBreakLockBonus,
      damageResistance: getAircraftTraits(playerAircraft.key).armor.damageResistance,
    });
    this.thermalWarningActive = false;
    this.lastSweepDeg = -1;
    this.podSystem.reset(this.playerPods());
    this.lastPodTargetId = null;
    this.lastFuelKg = null;
    this.lastHelmetAim = null;
    publishPodState(this.podSystem);
    this.resetPlayerDamage();
    this.notifiedDestroyed.clear();
    this.pendingAiRespawns.clear();
    this.lastContactsSignature = '';
    this.lastUiSignature = '';
    this.setMessage('任務開始 · 雷達掃描中', 1800);
    this.renderPanel();
  }

  private onSnapshot(event: FlightSnapshotEvent): void {
    const { snapshot, camera } = event.detail;
    const mode = document.body.dataset.mode ?? '';
    if (!this.initialized) {
      const forward = quatRotate(snapshot.orientation, [1, 0, 0]);
      const heading = Math.atan2(forward[0], -forward[2]);
      this.activeMission = findMission(document.body.dataset.mission);
      if (!this.activeMission && !this.playPlan) {
        const playCfg = readPlaySetupDataset(document.body.dataset);
        if (playCfg) this.playPlan = buildPlaySetupPlan(playCfg, { playerAircraftKey: this.playerAircraft().key, playerAircraftName: this.playerAircraft().displayName });
      }
      if (this.activeMission) this.spawnMissionContacts(snapshot.position, heading);
      else if (this.playPlan) this.spawnPlayContacts(snapshot.position, heading);
      else this.simulation.reset(snapshot.position, heading);
      const playerAircraft = this.playerAircraft();
      this.seedPlayerStores();
      this.podSystem.reset(this.playerPods());
      this.lastPodTargetId = null;
      this.lastFuelKg = null;
      this.lastHelmetAim = null;
      publishPodState(this.podSystem);
      const effects = this.playerEffects();
      this.simulation.setDefenseProfile(PLAYER_TARGET_ID, {
        enemyRadarLockRangeFactor: effects.enemyRadarLockRangeFactor,
        radarBreakLockBonus: effects.radarBreakLockBonus,
        damageResistance: getAircraftTraits(playerAircraft.key).armor.damageResistance,
      });
      this.resetPlayerDamage();
      if (mode === 'flying') this.startAirEntities(snapshot);
      this.initialized = true;
      this.lastSimTime = snapshot.time;
      this.selectedTargetId = this.simulation.contacts.find((c) => c.faction === 'hostile')?.id
        ?? this.simulation.contacts[0]?.id ?? null;
      this.lockRequested = false;
      this.lockQuality = 0;
      this.lastUiSignature = '';
    }

    this.latestSnapshot = snapshot;
    if (mode === 'flying') {
      const dt = clamp(snapshot.time - this.lastSimTime, 0, 0.05);
      this.lastSimTime = snapshot.time;
      this.simulation.setPlayerState(snapshot.position, snapshot.velocity, {
        throttle: snapshot.throttle,
        afterburner: snapshot.afterburner,
      });
      this.updatePods(dt, snapshot);
      this.publishHelmetSight(snapshot);
      this.refreshLockState(dt);
      this.updateMissileSupport();
      this.updateTraitState(snapshot);
      this.updateStructuralDamage(snapshot);
      this.simulation.update(dt);
      this.syncAiDamage();
      this.publishIncomingThreats(snapshot);
      this.updateHostileLaunches(dt, snapshot);
      this.maybeAdvancePlayWave(snapshot);
      for (const hit of this.simulation.drainProjectileHits()) {
        if (hit.targetId === PLAYER_TARGET_ID) {
          this.damagePlayer(hit.damage, 'missile');
          if (!this.playerDestroyed) {
            const fx = this.playerDamageEffects();
            this.setMessage(`💥 導彈命中本機 · 機身 ${Math.round(fx.healthFraction * 100)}%（${fx.tierLabel}）`, 3000);
          }
          window.dispatchEvent(new CustomEvent('cfs:player-hit', {
            detail: { damage: hit.damage, equipmentId: hit.equipmentId ?? null },
          }));
          continue;
        }
        const contact = this.simulation.getContact(hit.targetId);
        const weapon = hit.weapon === 'missile' ? '導彈' : '機砲';
        this.setMessage(contact?.faction === 'friendly'
          ? `⚠ 護送對象受擊 · ${weapon}命中`
          : contact?.alive ? `${hit.targetId} · ${weapon}命中` : `${hit.targetId} · 目標摧毀`, 1000);
        window.dispatchEvent(new CustomEvent('cfs:projectile-hit', { detail: { weapon: hit.weapon, targetId: hit.targetId, destroyed: !contact?.alive, faction: contact?.faction ?? 'hostile' } }));
      }
      for (const contact of this.simulation.contacts) {
        if (!contact.alive && !this.notifiedDestroyed.has(contact.id)) this.notifyDestroyed(contact);
      }
      for (const id of Object.keys(this.cooldowns)) this.cooldowns[id] = Math.max(0, this.cooldowns[id] - dt);
      this.cannonAccumulator += dt;
      if (this.playPlan?.infiniteWeapons) this.simulation.cannonRounds = this.simulation.cannonDefinition.ammoCapacity;
      const cannonActive = this.cannonHeld || performance.now() < this.cannonBurstUntil;
      const cannonInterval = cannonTriggerIntervalSeconds(this.simulation.cannonDefinition);
      while (cannonActive && this.cannonAccumulator >= cannonInterval) {
        this.cannonAccumulator -= cannonInterval;
        this.fireCannon(snapshot);
      }
      if (!cannonActive) this.cannonAccumulator = 0;
      if (this.simulation.missiles.length !== this.lastMissileCount) {
        this.lastMissileCount = this.simulation.missiles.length;
        window.dispatchEvent(new CustomEvent('cfs:missiles-active', { detail: { count: this.lastMissileCount } }));
      }
    }

    this.latestSnapshot = snapshot;
    this.latestCamera = camera;
    this.publishRadarState();
    this.publishMissionState();
    this.updatePanel(false);
  }

  private lastMissileCount = 0;
  private latestSnapshot: AircraftSnapshot | null = null;
  private latestCamera: CameraState | null = null;

  /**
   * Generate the active mission's contacts from its spawn plan, in the
   * runway-relative frame (ahead/across from the player's start). Ground
   * sites use the existing ground-target system; air spawns are bound to
   * their airframe (traits/armour) in startAirEntities via
   * configureContactAircraft, exactly like free-flight AI.
   */
  private spawnMissionContacts(origin: Vec3, heading: number): void {
    this.spawnPlanContacts(missionSpawnPlan(this.activeMission!), origin, heading, true);
  }
  private spawnPlayContacts(origin: Vec3, heading: number): void {
    this.playOrigin = [...origin]; this.playHeading = heading; this.playWave = 0;
    this.spawnPlanContacts(this.playPlan!.spawns.filter((sp) => (sp.wave ?? 0) === 0), origin, heading, true);
  }
  private maybeAdvancePlayWave(snapshot: AircraftSnapshot): void {
    if (!this.playPlan || !this.playOrigin) return;
    const cur = this.playPlan.spawns.filter((sp) => (sp.wave ?? 0) === this.playWave && sp.faction === 'hostile' && sp.kind === 'air');
    if (cur.length === 0) return;
    if (cur.some((sp) => this.simulation.getContact(sp.id)?.alive)) return;
    const next = this.playPlan.spawns.filter((sp) => (sp.wave ?? 0) === this.playWave + 1);
    if (next.length === 0) return;
    this.playWave += 1;
    this.spawnPlanContacts(next, snapshot.position, this.playHeading, false);
    this.setMessage(`第 ${this.playWave + 1} 波敵機接近`, 2400);
    this.startAirEntities(snapshot);
  }
  private spawnPlanContacts(spawns: readonly MissionSpawn[], origin: Vec3, heading: number, reset: boolean): void {
    if (reset) { this.simulation.resetEmpty(origin, heading); this.missionSpawnById.clear(); this.escortDestinationWorld = null; }
    const forward: Vec3 = [Math.sin(heading), 0, -Math.cos(heading)];
    const right: Vec3 = [Math.cos(heading), 0, Math.sin(heading)];
    const place = (aheadM: number, acrossM: number, altitudeM: number): Vec3 => [
      origin[0] + forward[0] * aheadM + right[0] * acrossM,
      altitudeM,
      origin[2] + forward[2] * aheadM + right[2] * acrossM,
    ];
    for (const spawn of spawns) {
      this.missionSpawnById.set(spawn.id, spawn);
      this.simulation.addContact({
        id: spawn.id,
        className: spawn.label,
        kind: spawn.kind,
        faction: spawn.faction,
        position: place(spawn.aheadM, spawn.acrossM, spawn.kind === 'ground' ? 0 : spawn.altitudeM),
        health: spawn.health ?? 6,
      });
      if (spawn.routeDestination) {
        this.escortDestinationWorld = place(
          spawn.routeDestination.aheadM, spawn.routeDestination.acrossM,
          spawn.routeDestination.altitudeM,
        );
      }
    }
  }

  /** Mission contact state for the objective state machine in main.ts. */
  private publishMissionState(): void {
    if (!this.activeMission && !this.playPlan) return;
    window.dispatchEvent(new CustomEvent('cfs:combat-state', {
      detail: {
        missionId: this.activeMission?.id ?? PLAY_SETUP_RUN_ID,
        escortDestination: this.escortDestinationWorld
          ? [...this.escortDestinationWorld] : null,
        contacts: this.simulation.contacts.map((contact) => ({
          id: contact.id,
          kind: contact.kind,
          faction: contact.faction,
          alive: contact.alive,
          position: [...contact.position] as Vec3,
        })),
      },
    }));
  }

  private randomAircraft() {
    const fleet = aircraftRegistry.list();
    return fleet[Math.floor(Math.random() * fleet.length)] ?? aircraftRegistry.default;
  }

  private startAirEntities(player: AircraftSnapshot): void {
    if (this.airEntitiesStarting) return;
    const fleet = aircraftRegistry.list();
    if (fleet.length === 0) {
      this.setMessage('沒有可用的 AI 機型', 5000);
      return;
    }

    const token = this.airEntityGeneration;
    const baseHeading = attitudeFromQuat(player.orientation).heading;
    const contacts = this.simulation.contacts.filter((contact) => contact.kind === 'air' && contact.alive && !this.airEntities.has(contact.id));
    if (contacts.length === 0) return;
    this.setMessage(this.activeMission ? '任務空域 · AI 初始化中' : 'AI FLEET · RANDOM AIRFRAMES INITIALIZING', 5000);
    const forward: Vec3 = [Math.sin(baseHeading), 0, -Math.cos(baseHeading)];
    const right: Vec3 = [Math.cos(baseHeading), 0, Math.sin(baseHeading)];
    const jobs = contacts.map(async (contact, index) => {
      const spawn = (this.activeMission || this.playPlan) ? this.missionSpawnById.get(contact.id) : undefined;
      const aircraft = (spawn?.aircraftKey
        ? aircraftRegistry.find(spawn.aircraftKey)
        : undefined) ?? this.randomAircraft();
      const altitude = Math.max(1800, contact.position[1]);
      contact.position[1] = altitude;
      if (!spawn) contact.className = aircraft.displayName.toUpperCase();
      const heading = spawn
        ? (spawn.headingDeg * Math.PI) / 180
        : baseHeading + (index - (contacts.length - 1) / 2) * 0.3;
      const routeDestination = spawn?.routeDestination
        ? [
            player.position[0] + forward[0] * spawn.routeDestination.aheadM
              + right[0] * spawn.routeDestination.acrossM,
            spawn.routeDestination.altitudeM,
            player.position[2] + forward[2] * spawn.routeDestination.aheadM
              + right[2] * spawn.routeDestination.acrossM,
          ] as Vec3
        : null;
      const entity = new CombatAircraftEntity(
        contact.id, contact.position, heading, 0.035 + index * 0.006,
        altitude, aircraft.startSpeed, undefined, 0.65 + Math.random() * 0.3,
        spawn ? spawn.behavior : index === 1 ? 'formation' : 'cruise',
        null, routeDestination,
      );
      this.airEntities.set(contact.id, entity);
      this.airframeById.set(contact.id, aircraft);
      const cm = aircraft.specs.countermeasures ?? { chaff: 30, flare: 30 };
      this.simulation.configureCountermeasures(contact.id, cm.chaff, cm.flare);
      this.simulation.configureContactAircraft(contact.id, aircraft.key);
      await entity.start(this.wasmUrl, aircraft);
      return { id: contact.id, aircraftName: aircraft.displayName };
    });

    // Isolate per-aircraft failures: one rejected airframe must not dispose
    // the whole fleet (Promise.all + disposeAirEntities did exactly that).
    this.airEntitiesStarting = Promise.allSettled(jobs)
      .then((results) => {
        if (token !== this.airEntityGeneration) return;
        const failures: string[] = [];
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') return;
          const contact = contacts[index];
          const detail = result.reason instanceof Error ? result.reason.message : String(result.reason);
          console.error(`Could not initialize AI aircraft ${contact.id}`, result.reason);
          failures.push(`${contact.id}（${this.airframeById.get(contact.id)?.displayName ?? '未知機型'}）：${detail}`);
          this.airEntities.get(contact.id)?.dispose();
          this.airEntities.delete(contact.id);
          this.airframeById.delete(contact.id);
          this.latestAirSnapshots.delete(contact.id);
          this.simulation.destroyAirContact(contact.id);
        });
        const online = results.length - failures.length;
        this.airEntitiesReady = online > 0;
        if (failures.length === 0) {
          this.setMessage('AI FLEET · PHYSICS ONLINE', 1800);
        } else if (online > 0) {
          this.setMessage(`AI 部分初始化失敗（${online}/${results.length} 在線）· ${failures.join('；')}`, 6000);
        } else {
          this.setMessage(`AI 飛機初始化失敗 · ${failures.join('；')}`, 6000);
        }
      })
      .finally(() => {
        if (token === this.airEntityGeneration) this.airEntitiesStarting = null;
      });
  }

  private crashAiAircraft(id: string, now: number, reason: string): void {
    const entity = this.airEntities.get(id);
    const aircraft = this.airframeById.get(id);
    const contact = this.simulation.getContact(id);
    if (!entity || !aircraft || !contact || this.pendingAiRespawns.has(id)) return;
    const snapshot = this.latestAirSnapshots.get(id) ?? this.snapshotFromContact(contact);

    // Keep a frozen visual snapshot for the breakup animation before disposing physics.
    this.crashedAirVisuals.set(id, createAiCrashVisual(id, aircraft.key, snapshot, now + 5200));
    entity.pause();
    entity.dispose();
    this.airEntities.delete(id);
    this.airframeById.delete(id);
    this.latestAirSnapshots.delete(id);
    this.simulation.destroyAirContact(id);
    if (this.activeMission || this.playPlan) {
      // Mission/play-setup contacts are finite: destroyed means destroyed.
      this.setMessage(`${id} · ${reason}`, 2400);
      return;
    }
    // Leave enough time for the 5-second breakup and final smoke fade before respawning.
    this.pendingAiRespawns.set(id, now + 6500 + Math.random() * 3000);
    this.setMessage(`${id} · ${reason} · 機場重新派遣中`, 2400);
  }

  private snapshotFromContact(contact: CombatContact): AircraftSnapshot {
    const speed = Math.hypot(contact.velocity[0], contact.velocity[1], contact.velocity[2]);
    const heading = Math.atan2(contact.velocity[0], -contact.velocity[2]);
    return {
      time: this.latestSnapshot?.time ?? 0,
      position: [...contact.position],
      orientation: [0, Math.sin(heading * 0.5), 0, Math.cos(heading * 0.5)],
      velocity: [...contact.velocity],
      angularVelocity: [0, 0, 0],
      crashed: true,
      airspeed: speed,
      altitude: contact.position[1],
      mach: 0,
      alpha: 0,
      beta: 0,
      loadFactor: 1,
      throttle: 0,
      dynamicPressure: 0,
      stallWarning: false,
      crashKind: 0,
      crashTime: 0,
      impactTime: 99,
      warnMask: 0,
      warnLevel: 0,
      warnPrimary: -1,
      fuel: 0,
      power: 0,
      afterburner: false,
      gLimiting: false,
      thrust: 0,
      gAvailable: 0,
      elevator: 0,
      landed: false,
      landingKind: 0,
      landingSink: 0,
      overspeedRatio: 0, structuralStress: 0, structuralDamage: 0, buffet: 0, thrustFactor: 1, controlFactor: 1,
    };
  }

  private async respawnAiAircraft(id: string): Promise<void> {
    const runway = RUNWAYS[Math.floor(Math.random() * RUNWAYS.length)];
    const aircraft = this.randomAircraft();
    const heading = Math.random() < 0.5 ? 0 : Math.PI;
    const startZ = runway.cz + (heading === 0 ? runway.halfLen - 170 : -runway.halfLen + 170);
    // Runway judgement/visual plane is y=0 (terrain is flattened there);
    // raw sampleTerrain height would float the AI hundreds of metres up.
    const ground = 0;
    const position: Vec3 = [runway.cx, ground, startZ];
    const contact = this.simulation.getContact(id);
    if (!contact) return;
    this.simulation.respawnAirContact(id, aircraft.displayName.toUpperCase(), position);
    const altitude = Math.max(ground + 1500, 1500);
    const behavior: AIFlightBehavior = Math.random() < 0.28 ? 'formation' : 'cruise';
    const entity = new CombatAircraftEntity(id, position, heading, 0.025 + Math.random() * 0.02, altitude, aircraft.startSpeed, 0, 0.65 + Math.random() * 0.3, behavior, ground);
    this.airEntities.set(id, entity);
    this.airframeById.set(id, aircraft);
    const cm = aircraft.specs.countermeasures ?? { chaff: 30, flare: 30 };
    this.simulation.configureCountermeasures(id, cm.chaff, cm.flare);
    this.simulation.configureContactAircraft(id, aircraft.key);
    try {
      await entity.start(this.wasmUrl, aircraft);
      this.notifiedDestroyed.delete(id);
      this.setMessage(`${aircraft.displayName} · ${runway.name} · 起飛程序開始`, 2600);
    } catch (error) {
      console.error('AI runway respawn failed', error);
      this.airEntities.delete(id);
      this.airframeById.delete(id);
      this.latestAirSnapshots.delete(id);
      this.simulation.destroyAirContact(id);
      this.pendingAiRespawns.set(id, performance.now() + 5000);
    }
  }

  private publishTrafficVisuals(now: number): void {
    const liveVisuals = [...this.latestAirSnapshots.entries()].flatMap(([id, snapshot]) => {
      const aircraft = this.airframeById.get(id);
      const contact = this.simulation.getContact(id);
      if (!aircraft || !contact?.alive || snapshot.crashed) return [];
      return [{ id, aircraftKey: aircraft.key, snapshot }];
    });
    const trafficVisuals = [
      ...collectAiTrafficVisuals(liveVisuals, [...this.crashedAirVisuals.values()], now),
      ...[...this.externalTraffic.values()].filter((item) => !item.snapshot.crashed),
    ];
    for (const [id, wreck] of this.crashedAirVisuals) {
      if (wreck.expiresAt <= now) this.crashedAirVisuals.delete(id);
    }
    // D5: ground targets ride the same event so the overlay world scene
    // can place scene-ground-site clones; judgement/spawn logic is
    // untouched, dead sites stay listed with alive=false to hide them.
    const groundSites = this.simulation.contacts
      .filter((contact) => contact.kind === 'ground')
      .map((contact) => ({
        id: contact.id,
        position: [...contact.position] as Vec3,
        alive: contact.alive,
      }));
    window.dispatchEvent(new CustomEvent('cfs:aircraft-traffic-visuals', {
      detail: { traffic: trafficVisuals, groundSites },
    }));
  }

  private publishRadarState(): void {
    if (!this.latestSnapshot) return;
    const rangeMeters = this.effectiveRadarRange();
    const contactsById = new Map<string, { id: string; aircraftKey: string; position: Vec3; velocity: Vec3 }>();
    for (const contact of this.simulation.contacts) {
      // Stealth / EW contacts only appear inside their compressed lock range.
      const contactRange = rangeMeters * contact.enemyRadarLockRangeFactor;
      if (contact.kind !== 'air' || !contact.alive || distanceBetween(contact.position, this.latestSnapshot.position) > contactRange) continue;
      contactsById.set(contact.id, {
        id: contact.id,
        aircraftKey: this.airframeById.get(contact.id)?.key ?? contact.className,
        position: [...contact.position] as Vec3,
        velocity: [...contact.velocity] as Vec3,
      });
    }
    // External FighterController aircraft are independent physics entities, not CombatSimulation
    // contacts. Publish them through the same radar feed so both the API and radar UI can see them.
    for (const item of this.externalTraffic.values()) {
      const snapshot = item.snapshot;
      if (snapshot.crashed || distanceBetween(snapshot.position, this.latestSnapshot.position) > rangeMeters) continue;
      contactsById.set(item.id, {
        id: item.id,
        aircraftKey: item.aircraftKey,
        position: [...snapshot.position] as Vec3,
        velocity: [...snapshot.velocity] as Vec3,
      });
    }
    window.dispatchEvent(new CustomEvent('cfs:radar-state', {
      detail: { rangeMeters, contacts: [...contactsById.values()] },
    }));
  }

  private updateAirEntities(mode: string, now: number): void {
    if (mode !== 'flying') {
      for (const entity of this.airEntities.values()) entity.pause();
      this.aiActive = false;
      // Continue publishing frozen airframes and wrecks while the player is crashed/paused.
      this.publishTrafficVisuals(now);
      return;
    }
    if (!this.aiActive) {
      for (const entity of this.airEntities.values()) entity.resume();
      this.aiActive = true;
    }
    if (!this.airEntitiesReady) {
      // External API aircraft must remain visible even while the built-in AI fleet is starting.
      this.publishTrafficVisuals(now);
      return;
    }

    for (const [id, at] of this.pendingAiRespawns) {
      if (now >= at && !this.airEntities.has(id)) {
        this.pendingAiRespawns.delete(id);
        void this.respawnAiAircraft(id);
      }
    }

    const traffic = this.simulation.contacts
      .filter((contact) => contact.kind === 'air' && contact.alive)
      .map((contact) => ({ id: contact.id, position: contact.position }));
    const buildings = airportBuildings();

    for (const [id, entity] of [...this.airEntities]) {
      const contact = this.simulation.getContact(id);
      if (!contact?.alive) {
        entity.pause();
        continue;
      }
      // Play-setup spawns live in the same map: without this, escort-mode
      // interceptors ignore interceptTargetId and chase the player instead.
      const spawn = (this.activeMission || this.playPlan) ? this.missionSpawnById.get(id) : undefined;
      const nearby = traffic.filter((item) =>
        item.id !== contact.id && item.id !== spawn?.interceptTargetId);
      const playerTerrain = this.latestSnapshot
        ? sampleTerrain(this.latestSnapshot.position[0], this.latestSnapshot.position[2]).height
        : Infinity;
      const playerAirborne = Boolean(this.latestSnapshot && this.latestSnapshot.altitude - playerTerrain > 120 && this.latestSnapshot.airspeed > 30);
      const playerLeader = playerAirborne && this.latestSnapshot
        ? { position: this.latestSnapshot.position, velocity: this.latestSnapshot.velocity }
        : undefined;
      // Interceptors close on their assigned target: the escort when the
      // mission says so, otherwise the player. Formation keeps the player.
      const interceptContact = spawn?.interceptTargetId
        ? this.simulation.getContact(spawn.interceptTargetId)
        : undefined;
      const leader = entity.behavior === 'intercept' && interceptContact?.alive
        ? { position: interceptContact.position, velocity: interceptContact.velocity }
        : playerLeader;
      if (entity.behavior === 'cruise' && playerLeader) {
        nearby.push({ id: 'player', position: playerLeader.position });
      }
      const state = entity.update(now, nearby, leader);
      if (!state) continue;
      this.latestAirSnapshots.set(id, state);
      this.simulation.updateAirContact(id, state.position, state.velocity, {
        throttle: state.throttle,
        afterburner: state.afterburner,
      });
      const terrain = sampleTerrain(state.position[0], state.position[2]).height;
      const hitBuilding = buildings.some(([x, z, width, height]) =>
        Math.abs(state.position[0] - x) < width * 0.5 + 8 &&
        Math.abs(state.position[2] - z) < 34 &&
        state.position[1] < terrain + height + 3,
      );
      if (state.crashed || (!state.landed && state.airspeed > 25 && state.position[1] <= terrain + 3) || hitBuilding) {
        this.crashAiAircraft(id, now, hitBuilding ? '建築物碰撞' : '地形／失速墜毀');
      } else if (state.landed) {
        entity.pause();
      }
    }

    // Narrow-phase aircraft collision checks run after physics updates, so separation
    // is based on actual simulated positions rather than radar marker estimates.
    const airborne = this.simulation.contacts.filter((contact) => contact.kind === 'air' && contact.alive);
    for (let i = 0; i < airborne.length; i++) {
      for (let j = i + 1; j < airborne.length; j++) {
        if (distanceBetween(airborne[i].position, airborne[j].position) < 24) {
          this.crashAiAircraft(airborne[i].id, now, '空中相撞');
          this.crashAiAircraft(airborne[j].id, now, '空中相撞');
        }
      }
      if (this.latestSnapshot && distanceBetween(airborne[i].position, this.latestSnapshot.position) < 24) {
        this.crashAiAircraft(airborne[i].id, now, '與玩家機碰撞');
        window.dispatchEvent(new CustomEvent('cfs:aircraft-collision', {
          detail: { aircraftId: airborne[i].id, position: [...airborne[i].position] },
        }));
      }
    }

    this.publishTrafficVisuals(now);
  }

  private disposeAirEntities(): void {
    this.airEntityGeneration++;
    for (const entity of this.airEntities.values()) entity.dispose();
    this.airEntities.clear();
    this.airframeById.clear();
    this.latestAirSnapshots.clear();
    this.crashedAirVisuals.clear();
    window.dispatchEvent(new CustomEvent('cfs:aircraft-traffic-visuals', { detail: { traffic: [] } }));
    this.airEntitiesReady = false;
    this.airEntitiesStarting = null;
    this.aiActive = false;
  }

  private cycleLandingSite(direction: -1 | 1): void {
    this.landingSiteIndex = (this.landingSiteIndex + direction + SITE_MARKERS.length) % SITE_MARKERS.length;
    this.selectLandingSite(SITE_MARKERS[this.landingSiteIndex].id);
  }

  private renderLandingBeacon(): void {
    const site = SITE_MARKERS[this.landingSiteIndex];
    const current = this.status.querySelector<HTMLElement>('#landing-beacon-current');
    if (!current || !site) return;
    const distance = this.latestSnapshot
      ? Math.hypot(site.x - this.latestSnapshot.position[0], site.z - this.latestSnapshot.position[2]) / 1000
      : null;
    const side = site.faction === 'friendly' ? '友軍' : '敵軍';
    const threat = site.strikeCapable ? ' · 具打擊能力' : site.threat === 'elevated' ? ' · 高威脅' : '';
    current.textContent = `${side} · ${site.name} · ${site.kind === 'carrier' ? '航艦' : '機場'}${threat} · ${distance === null ? '—' : distance.toFixed(1) + ' km'}`;
    current.title = site.name;
    current.dataset.active = String(site.id === this.landingSiteId && this.landingApproachActive);
  }

  private selectLandingSite(id: string): void {
    const site = SITE_MARKERS.find((item) => item.id === id);
    if (!site) return;
    this.landingSiteId = site.id;
    this.landingSiteIndex = SITE_MARKERS.findIndex((item) => item.id === id);
    this.renderLandingBeacon();
    window.dispatchEvent(new CustomEvent('cfs:landing-site-select', { detail: { id: site.id } }));
    this.setMessage(`${site.name} · 降落導引啟用`, 1800);
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  private selectedContact(): CombatContact | undefined {
    return this.selectedTargetId ? this.simulation.getContact(this.selectedTargetId) : undefined;
  }

  private selectContact(id: string, announce = true): void {
    const contact = this.simulation.getContact(id);
    if (!contact) return;
    this.selectedTargetId = id;
    this.lockRequested = false;
    this.lockQuality = 0;
    this.dispatchFocus();
    if (announce) {
      const flow = this.flowTargets().find((t) => t.id === id);
      const switched = flow && contact.faction === 'hostile' ? this.autoSelectWeapon(flow) : null;
      this.setMessage(
        `${contact.id} · ${contact.className} 已選取${switched ? ` · 自動選彈 ${switched}` : ''} · 按 ${primaryKeyLabel('lock-nearest')} 鎖定`,
        1400);
    }
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  private cycleContact(): void {
    const contacts = this.simulation.contacts.filter((contact) => contact.alive);
    if (contacts.length === 0) return;
    const index = contacts.findIndex((contact) => contact.id === this.selectedTargetId);
    this.selectContact(contacts[(index + 1) % contacts.length].id);
  }

  private toggleFocus(): void {
    if (!this.radarPower) {
      this.setMessage('雷達未開啟 · 先開左側 RADAR 開關', 1600);
      return;
    }
    const contact = this.selectedContact();
    if (!contact?.alive) {
      this.setMessage('無有效接觸點', 1600);
      return;
    }
    if (!this.lockRequested && !this.withinRadarRange(contact)) {
      this.setMessage('目標超出目前雷達範圍，接近後再鎖定', 1800);
      return;
    }
    this.lockRequested = !this.lockRequested;
    if (!this.lockRequested) this.lockQuality = 0;
    this.refreshLockState(0);
    this.dispatchFocus();
    this.setMessage(this.lockRequested ? `${contact.id} · 鎖定中…` : '鎖定解除', 1400);
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  /** Lock geometry for the selected contact, fed to the shared state machine. */
  private lockInput(contact: CombatContact | undefined): LockInput {
    const snap = this.latestSnapshot;
    const spec = EQUIPMENT[this.equipment];
    if (!contact || !snap) {
      return {
        hasSelection: false, alive: false, friendly: false, lockRequested: false,
        rangeM: 0, radarRangeM: this.effectiveRadarRange(), offBoresightDeg: 0,
        closureMps: 0, kind: 'air', equipmentMatches: false,
      };
    }
    const forward = quatRotate(snap.orientation, [1, 0, 0]);
    const los = relative(contact.position, snap.position);
    const losLength = Math.hypot(los[0], los[1], los[2]) || 1;
    const offBoresightDeg = (Math.acos(clamp(
      (forward[0] * los[0] + forward[1] * los[1] + forward[2] * los[2]) / losLength, -1, 1,
    )) * 180) / Math.PI;
    let radarRangeM = this.effectiveRadarRange() * this.playerDamageEffects().lockRangeFactor;
    if (contact.kind === 'ground') radarRangeM *= this.playerEffects().groundLockRangeFactor;
    else radarRangeM *= contact.enemyRadarLockRangeFactor;
    return {
      hasSelection: true,
      alive: contact.alive,
      friendly: contact.faction === 'friendly',
      lockRequested: this.radarPower && this.lockRequested,
      rangeM: distanceBetween(contact.position, snap.position),
      radarRangeM,
      offBoresightDeg,
      closureMps: closureRate(snap.position, snap.velocity, contact.position, contact.velocity),
      kind: contact.kind,
      equipmentMatches: spec ? this.equipmentKind(spec.category) === contact.kind : false,
    };
  }

  /**
   * Advance + publish the shared lock state. HUD, MFD, dashboard and the
   * tutorial all read this one object (cfs:radar-lock-state).
   */
  private refreshLockState(dt: number): void {
    const contact = this.selectedContact();
    const input = this.lockInput(contact);
    this.lockQuality = stepLockQuality(this.lockQuality, input, dt);
    const prevPhase = this.lockState?.phase;
    this.lockState = evaluateLock(input, this.lockQuality);
    const s = this.lockState;
    const signature = [s.phase, Math.round(s.quality * 20), this.selectedTargetId,
      Math.round(s.rangeM / 100), Math.round(s.closureMps / 10)].join('|');
    if (signature !== this.lastLockSignature) {
      this.lastLockSignature = signature;
      window.dispatchEvent(new CustomEvent('cfs:radar-lock-state', {
        detail: {
          ...s,
          targetId: this.selectedTargetId,
          kind: contact?.kind ?? null,
          faction: contact?.faction ?? null,
          className: contact?.className ?? null,
          lockRequested: this.lockRequested,
        },
      }));
      if (s.phase === 'locked' && prevPhase !== 'locked') {
        this.setMessage(`${this.selectedTargetId} · LOCK 已鎖定`, 1400);
        this.dispatchFocus();
      } else if (prevPhase === 'locked' && s.phase !== 'locked') {
        this.setMessage('鎖定遺失 · ' + s.advice, 1800);
        this.dispatchFocus();
      }
      this.lastUiSignature = '';
    }
  }

  private dispatchFocus(): void {
    window.dispatchEvent(new CustomEvent('cfs:contact-select', {
      detail: { id: this.selectedTargetId, index: this.simulation.contacts.findIndex((item) => item.id === this.selectedTargetId) },
    }));
    window.dispatchEvent(new CustomEvent('cfs:contact-focus', { detail: { focused: this.focused, lockRequested: this.lockRequested, phase: this.lockState?.phase ?? 'search' } }));
  }

  private withinRadarRange(contact: CombatContact): boolean {
    if (!this.latestSnapshot) return false;
    const input = this.lockInput(contact);
    return input.rangeM <= input.radarRangeM;
  }

  /** Feed live designation / illumination / datalink support to own missiles. */
  private updateMissileSupport(): void {
    const wingman = this.wingmanAvailable();
    const effects = this.playerEffects();
    for (const missile of this.simulation.missiles) {
      if (missile.targetId === PLAYER_TARGET_ID) continue;
      const supported = this.focused && this.selectedTargetId === missile.targetId;
      // Targeting-pod laser designation is the real designator when carried;
      // without the pod the established lock doubles as designation (legacy).
      const hasTargetingPod = this.podSystem.units.some((u) => u.kind === 'targeting');
      missile.laserDesignated = hasTargetingPod
        ? effects.laserDesignating && effects.laserTargetId === missile.targetId
        : supported;
      missile.illumination = supported;
      // Rimefang-12 / Skyreaver-91 keep guiding on the wingman's track
      // (A shoots, B guides); a datalink pod strengthens that share.
      missile.datalinkAvailable = supported || wingman
        || effects.datalinkLockShareFactor > 1.2;
    }
  }

  /** Helmet-sight solution for the current look direction + selected target. */
  private helmetSolution(snapshot: AircraftSnapshot) {
    const sight = this.helmetEnabled ? helmetSightFor(this.playerAircraft().key) : null;
    const contact = this.selectedContact();
    const target = contact?.alive && contact.faction !== 'friendly' ? contact : null;
    const now = performance.now();
    const solution = solveHelmetCannon({
      noseDirection: quatRotate(snapshot.orientation, [1, 0, 0]),
      lookDirection: quatRotate(snapshot.orientation, lookDirectionBody(this.lookYaw, this.lookPitch)),
      shooterPosition: snapshot.position,
      shooterVelocity: snapshot.velocity,
      targetPosition: target?.position ?? null,
      targetVelocity: target?.velocity,
      muzzleVelocityMps: this.simulation.cannonDefinition.muzzleVelocityMps,
      sight,
      baseDispersionMrad: this.simulation.cannonDefinition.dispersionMrad,
      previousAimDirection: this.lastHelmetAim ?? undefined,
      dtSeconds: this.lastHelmetAim ? Math.max(0.001, (now - this.lastHelmetAimAt) / 1000) : undefined,
    });
    return { sight, target, solution };
  }

  /** Publish HMD state for the HUD (lead pip, envelope) + envelope edge sound. */
  private publishHelmetSight(snapshot: AircraftSnapshot): void {
    const { sight, target, solution } = this.helmetSolution(snapshot);
    if (sight && this.helmetInEnvelope !== null
      && solution.inEnvelope !== this.helmetInEnvelope
      && Math.abs(this.lookYaw) + Math.abs(this.lookPitch) > 0.05) {
      window.dispatchEvent(new CustomEvent('cfs:sound', {
        detail: { name: 'helmet', variant: solution.inEnvelope ? 'in' : 'out' },
      }));
    }
    this.helmetInEnvelope = solution.inEnvelope;
    const inv: [number, number, number, number] = [
      -snapshot.orientation[0], -snapshot.orientation[1], -snapshot.orientation[2], snapshot.orientation[3],
    ];
    window.dispatchEvent(new CustomEvent(HELMET_SIGHT_EVENT, {
      detail: {
        aircraftKey: this.playerAircraft().key,
        supported: Boolean(sight),
        inEnvelope: solution.inEnvelope,
        offBoresightDeg: solution.offBoresightDeg,
        maxOffBoresightDeg: solution.maxOffBoresightDeg,
        dispersionMrad: solution.dispersionMrad,
        hasTarget: Boolean(target),
        reason: solution.reason,
        aimDirectionBody: quatRotate(inv, solution.aimDirection),
        leadDirectionBody: solution.leadPoint
          ? quatRotate(inv, relative(solution.leadPoint, snapshot.position))
          : undefined,
        atMs: performance.now(),
      },
    }));
  }

  /** Thermal-limit and variable-sweep trait state for the player airframe. */
  private updateTraitState(snapshot: AircraftSnapshot): void {
    const traits = getAircraftTraits(this.playerAircraft().key);
    const thermal = thermalState(traits, snapshot.mach, snapshot.altitude);
    if (thermal.warning !== this.thermalWarningActive) {
      this.thermalWarningActive = thermal.warning;
      window.dispatchEvent(new CustomEvent('cfs:thermal-warning', {
        detail: { ...thermal, mach: snapshot.mach, altitude: snapshot.altitude },
      }));
      if (thermal.warning) this.setMessage('⚠ 熱限制警告 · 降低速度或高度', 2200);
    }
    if (traits.variableSweep) {
      const sweep = sweepAngleDeg(traits, snapshot.mach);
      if (Math.abs(sweep - this.lastSweepDeg) >= 2) {
        this.lastSweepDeg = sweep;
        window.dispatchEvent(new CustomEvent('cfs:wing-sweep', { detail: { sweepDeg: sweep, mach: snapshot.mach } }));
      }
    }
  }

  /**
   * Space / F / FIRE button / physical FIRE: 一鍵發射. Fires immediately
   * when conditions allow (auto-switching the missile first if needed);
   * otherwise does the one missing step for the pilot (select nearest
   * hostile / request lock) and says what to press next.
   */
  private launch(): void {
    if (document.body.dataset.mode !== 'flying' || !this.latestSnapshot) return;
    const plan = smartLaunchPlan({ ...this.flowState(), mode: 'missile' }, this.flowTargets());
    if (plan.action === 'select-and-lock' && plan.targetId) {
      this.selectContact(plan.targetId, false);
      const flow = this.flowTargets().find((t) => t.id === plan.targetId);
      if (flow) this.autoSelectWeapon(flow);
      this.requestLock();
      this.setMessage(plan.message, 2000);
      this.lastUiSignature = '';
      this.updatePanel(true);
      return;
    }
    if (plan.action === 'request-lock') {
      if (plan.weaponId) this.applyWeaponSelection(plan.weaponId);
      this.requestLock();
      this.setMessage(plan.message, 2000);
      this.lastUiSignature = '';
      this.updatePanel(true);
      return;
    }
    if (plan.action === 'blocked') {
      this.setMessage(plan.message, 2000);
      this.missileFlash = 0.12;
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      this.lastUiSignature = '';
      this.updatePanel(true);
      return;
    }
    if (plan.weaponId) {
      this.applyWeaponSelection(plan.weaponId);
      this.setMessage(`自動選彈 ${EQUIPMENT[plan.weaponId].name} · 發射`, 1200);
    }
    this.launchChecked();
  }

  /** Full launch checks (seeker lock, envelope, faults) then fire. */
  private launchChecked(): void {
    if (document.body.dataset.mode !== 'flying' || !this.latestSnapshot) return;
    const spec = EQUIPMENT[this.equipment];
    if (!spec || this.ammo[this.equipment] <= 0 || this.cooldowns[this.equipment] > 0) {
      this.setMessage(this.ammo[this.equipment] <= 0
        ? ((this.loadedCounts[this.equipment] ?? 0) > 0 ? '此彈種彈藥耗盡 · 按 Q 切換或 Space 自動選彈' : '未掛載此彈種 · 回裝備頁選配')
        : '裝備冷卻中', 1300);
      this.missileFlash = 0.12;
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    const definition = getMissileDefinition(this.equipment);
    const mode = definition.seekerModel.mode;
    const wingman = this.wingmanAvailable();
    // Lock requirements differ per guidance mode: LOAL IR, datalink and
    // coordinate weapons may launch on a selected contact without the
    // shooter's own lock; LOBL IR and laser weapons may not.
    const lockOptional = isLockOptionalMode(mode, wingman);
    if (!this.selectedTargetId || (!this.focused && !lockOptional)) {
      this.setMessage(mode === 'datalink-dual'
        ? '請先鎖定，或等待僚機數據鏈目標'
        : `請先按 ${primaryKeyLabel('lock-nearest')} 一鍵鎖定`, 1800);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    const contact = this.selectedContact();
    if (contact?.faction === 'friendly') {
      this.setMessage('友軍接觸點 · 禁止發射', 1600);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    if (!contact?.alive || !this.withinRadarRange(contact)) {
      this.lockRequested = false;
      this.lockQuality = 0;
      this.refreshLockState(0);
      this.dispatchFocus();
      this.setMessage('鎖定中斷 · 目標超出雷達範圍', 1800);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    const effects = this.playerEffects();
    const envelope = launchEnvelope(
      this.equipment,
      distanceBetween(contact.position, this.latestSnapshot.position),
      { maxRangeFactor: contact.kind === 'ground' ? effects.groundLockRangeFactor : 1 },
    );
    if (!envelope.ok) {
      this.setMessage(envelope.reason === 'too-close'
        ? `${spec.name} 距離過近 · 最小射程 ${(envelope.minRangeM / 1000).toFixed(1)} km（遊戲縮放）`
        : `${spec.name} 超出最大射程 ${(envelope.maxRangeM / 1000).toFixed(1)} km（遊戲縮放）`, 1800);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    const kind = this.equipmentKind(spec.category);
    if (kind !== contact.kind) {
      this.setMessage(kind === 'air' ? '此裝備僅適用空中接觸點' : '此裝備僅適用地面接觸點', 1800);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    const weaponFault = this.playerDamageEffects().weaponFailureChance;
    if (weaponFault > 0 && Math.random() < weaponFault) {
      this.cooldowns[this.equipment] = Math.max(this.cooldowns[this.equipment], 2.5);
      this.setMessage('⚠ 武器系統故障 · 掛點無回應（受損），稍後再試或切換彈種', 2200);
      window.dispatchEvent(new Event('cfs:weapon-fault'));
      return;
    }
    const forward = quatRotate(this.latestSnapshot.orientation, [1, 0, 0]);
    const los = relative(contact.position, this.latestSnapshot.position);
    const losLength = Math.hypot(los[0], los[1], los[2]) || 1;
    const offBoresightDeg = (Math.acos(clamp(
      (forward[0] * los[0] + forward[1] * los[1] + forward[2] * los[2]) / losLength, -1, 1,
    )) * 180) / Math.PI;
    const lockCheck = checkLaunchLock(definition, {
      lockEstablished: this.focused,
      offBoresightDeg,
      rangeM: distanceBetween(contact.position, this.latestSnapshot.position),
      targetHeat: contact.heatSignature,
      radarEmitting: contact.radarEmitting,
      datalinkAvailable: this.focused || wingman,
      sensorFactor: effects.irLockRangeFactor,
    });
    if (!lockCheck.ok) {
      const messages: Record<string, string> = {
        'no-lock': `${spec.name} 需發射前鎖定`,
        'off-boresight': `${spec.name} 目標離軸角過大 · 上限 ${definition.seekerModel.launchOffBoresightDeg}°`,
        'ir-range': `${spec.name} 紅外鎖定距離不足 · 目標熱源太弱`,
        'no-emission': `${spec.name} 目標雷達未開機 · 無輻射源可追蹤`,
        'no-designation': `${spec.name} 需雷射照射目標`,
      };
      this.setMessage(messages[lockCheck.reason ?? 'no-lock'], 1800);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    if (!this.simulation.fireMissile({
      position: this.latestSnapshot.position,
      velocity: this.latestSnapshot.velocity,
      orientation: this.latestSnapshot.orientation,
    }, contact.id, spec.color, {
      id: this.equipment,
      effect: spec.effect,
      life: spec.life,
      lockEstablished: this.focused,
      laserDesignated: this.podSystem.units.some((u) => u.kind === 'targeting')
        ? effects.laserDesignating && effects.laserTargetId === contact.id
        : this.focused,
      illumination: this.focused,
      datalinkAvailable: this.focused || wingman,
      aimPoint: [...contact.position],
      accuracyFactor: contact.kind === 'ground' ? effects.groundAccuracyFactor : 1,
    })) {
      this.setMessage('目標已失效，請重新選取', 1600);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    if (!this.playPlan?.infiniteWeapons) this.ammo[this.equipment] -= 1;
    this.cooldowns[this.equipment] = spec.cooldown;
    this.missileFlash = 0.18;
    this.setMessage(`${spec.name} 發射 · ${contact.id}`, 1500);
    this.lastUiSignature = '';
    this.updatePanel(true);
    window.dispatchEvent(new CustomEvent('cfs:equipment-fire', { detail: { id: this.equipment, targetId: contact.id } }));
  }

  private dispenseCountermeasure(kind: DecoyKind): void {
    if (document.body.dataset.mode !== 'flying' || !this.latestSnapshot) return;
    const ok = this.simulation.dispense(
      PLAYER_TARGET_ID, kind, this.latestSnapshot.position, this.latestSnapshot.velocity,
    );
    if (!ok) {
      const state = this.simulation.countermeasures(PLAYER_TARGET_ID);
      this.setMessage(kind === 'chaff'
        ? (state.chaff <= 0 ? '干擾絲耗盡' : '干擾絲冷卻中')
        : (state.flare <= 0 ? '熱焰彈耗盡' : '熱焰彈冷卻中'), 1100);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    this.setMessage(kind === 'chaff' ? 'CHAFF 干擾絲施放' : 'FLARE 熱焰彈施放', 900);
    window.dispatchEvent(new CustomEvent('cfs:countermeasure', { detail: { kind } }));
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  /**
   * Overspeed structural damage (physics snapshot, irreversible 0..1) eats
   * into the same hull pool as battle damage: full structural failure is
   * worth ~80% of the airframe, so a long overspeed can cripple the jet.
   */
  private updateStructuralDamage(snapshot: AircraftSnapshot): void {
    const structural = Math.max(0, Math.min(1, snapshot.structuralDamage));
    if (structural <= this.structuralDamageApplied) return;
    const delta = structural - this.structuralDamageApplied;
    this.structuralDamageApplied = structural;
    // Bypass armour resistance: this is the airframe tearing itself apart.
    const before = this.playerHealth;
    this.playerHealth = Math.max(0, this.playerHealth - delta * this.playerMaxHealthValue * 0.8);
    if (this.playerHealth < before) {
      const effects = this.playerDamageEffects();
      this.playerDamageTier = effects.tier;
      this.publishPlayerDamage('overspeed');
      if (this.playerHealth <= 0 && !this.playerDestroyed) {
        this.playerDestroyed = true;
        this.setMessage('💥 結構失效 · 超速撕裂機體', 4000);
        window.dispatchEvent(new CustomEvent('cfs:player-destroyed', { detail: { source: 'overspeed' } }));
      } else {
        this.setMessage(`⚠ 結構損傷累積 · 機身 ${Math.round(effects.healthFraction * 100)}%（${effects.tierLabel}）`, 2600);
      }
      this.lastUiSignature = '';
    }
  }

  /** Push each AI contact's damage weakening into its physics entity. */
  private syncAiDamage(): void {
    for (const [id, entity] of this.airEntities) {
      const contact = this.simulation.getContact(id);
      if (!contact) continue;
      const fraction = contact.maxHealth > 0
        ? Math.max(0, contact.health / contact.maxHealth) : 1;
      const applied = this.aiDamageApplied.get(id) ?? 1;
      if (Math.abs(fraction - applied) < 0.02) continue;
      this.aiDamageApplied.set(id, fraction);
      const ai = aiDamageFactors(fraction);
      const fx = damageEffects(fraction);
      entity.setDamage({
        thrustFactor: fx.thrustFactor,
        controlFactor: fx.controlFactor,
        gLimitFactor: fx.maxGFactor,
        fuelLeakKgS: fx.fuelLeakKgMin / 60,
        maneuverFactor: ai.maneuverFactor,
      });
    }
  }

  /** Threat picture for the HUD: direction/range/tti/recommended decoy. */
  private publishIncomingThreats(snapshot: AircraftSnapshot): void {
    const now = performance.now();
    if (now - this.lastThreatPublishAt < 120) return;
    this.lastThreatPublishAt = now;
    const forward = quatRotate(snapshot.orientation, [1, 0, 0]);
    const heading = Math.atan2(forward[0], -forward[2]);
    const threats = this.simulation.incomingThreats(heading);
    window.dispatchEvent(new CustomEvent('cfs:incoming-threats', { detail: { threats } }));
  }

  /**
   * Training threat: periodically an AI contact launches a practice missile at
   * the player (alternating IR / radar seekers) so chaff/flare use is exercised.
   */
  private updateHostileLaunches(dt: number, snapshot: AircraftSnapshot): void {
    // Queued follow-up shots fire even while a missile is inbound: that is
    // the point of a salvo (second angle while you are busy defending).
    for (let i = this.pendingHostileShots.length - 1; i >= 0; i--) {
      const shot = this.pendingHostileShots[i];
      shot.delay -= dt;
      if (shot.delay <= 0) {
        this.pendingHostileShots.splice(i, 1);
        this.fireHostileShot(shot.equipmentId, snapshot, true);
      }
    }
    if (this.simulation.incomingMissiles().length > 0) return;
    this.hostileTimer -= dt;
    if (this.hostileTimer > 0) return;
    // Damaged hostiles shoot less often; healthy ones keep the pressure up.
    const healthyHostiles = this.simulation.contacts.filter(
      (c) => c.kind === 'air' && c.alive && c.faction === 'hostile');
    const avgHealth = healthyHostiles.length
      ? healthyHostiles.reduce((sum, c) => sum + Math.max(0, c.health / Math.max(1, c.maxHealth)), 0)
        / healthyHostiles.length
      : 1;
    this.hostileTimer = (this.activeMission ? 16 : 30) * (this.playPlan?.hostileLaunchIntervalFactor ?? 1)
      * aiDamageFactors(avgHealth).launchIntervalFactor;
    // Rotate IR / radar / helmet-LOAL / dual-pulse so every seeker type and
    // countermeasure pairing gets exercised (batch B additions included).
    const hostileRotation = ['thornsting05', 'bolide88', 'sableclaw07', 'skyreaver91'];
    const equipmentId = hostileRotation[this.hostileLaunches % hostileRotation.length];
    // In escort missions every other hostile launch targets the escort, so
    // protecting it is a real job; otherwise hostiles shoot at the player.
    const escort = (this.activeMission || this.playPlan)
      ? this.simulation.contacts.find((c) => c.faction === 'friendly' && c.alive && c.id === 'PS-ESCORT' || (this.activeMission && c.faction === 'friendly' && c.alive))
      : undefined;
    const targetEscort = Boolean(escort) && this.hostileLaunches % 2 === 1;
    const targetPosition = targetEscort ? escort!.position : snapshot.position;
    // Stealth / EW compresses the range at which hostiles can lock the
    // target; the IR missile additionally needs its heat signature.
    const lockFactor = targetEscort
      ? escort!.enemyRadarLockRangeFactor
      : this.playerEffects().enemyRadarLockRangeFactor;
    const targetHeat = targetEscort ? escort!.heatSignature : this.simulation.playerHeatSignature;
    const seeker = getMissileDefinition(equipmentId).seeker;
    // Active jamming / scanning radiates: anti-radiation-minded shooters and
    // radar locks find the player sooner (exposure from pod modes).
    const exposure = targetEscort ? 0 : this.playerEffects().exposureFactor;
    const maxLaunchRange = seeker === 'infrared'
      ? Math.max(900, irLockRangeM(getMissileDefinition(equipmentId), targetHeat))
      : 7000 * lockFactor * (1 + exposure * 0.6);
    const minLaunchRange = Math.min(1200, maxLaunchRange * 0.5);
    const shooter = this.simulation.contacts.find((contact) =>
      contact.kind === 'air' && contact.alive && contact.faction === 'hostile'
      && distanceBetween(contact.position, targetPosition) < maxLaunchRange
      && distanceBetween(contact.position, targetPosition) > minLaunchRange);
    if (!shooter) return;
    this.hostileLaunches += 1;
    const toTarget = relative(targetPosition, shooter.position);
    const heading = Math.atan2(toTarget[0], -toTarget[2]);
    // Body +X forward: rotating +X about Y by (PI/2 - heading) gives [sin h, 0, -cos h].
    const theta = Math.PI / 2 - heading;
    const orientation: [number, number, number, number] = [0, Math.sin(theta / 2), 0, Math.cos(theta / 2)];
    const shooterState = { position: shooter.position, velocity: shooter.velocity, orientation };
    const fired = targetEscort
      ? this.simulation.fireMissile(shooterState, escort!.id, '#ff7d75',
          { id: equipmentId, effect: 'COMET TRAIL', life: 1.2 })
      : this.simulation.fireMissileAtPlayer(shooterState, '#ff7d75',
          { id: equipmentId, effect: 'COMET TRAIL', life: 1.2 });
    if (fired) {
      this.setMessage(targetEscort
        ? '⚠ 敵導彈鎖定護送對象 · 攔截發射者'
        : `⚠ 來襲導彈（${seeker === 'infrared' ? '紅外線 · Z 熱焰彈' : '雷達 · X 干擾絲'}＋切向機動，單按鍵不夠）`,
        3200);
      window.dispatchEvent(new CustomEvent('cfs:incoming-missile', { detail: { equipmentId, seeker, targetId: targetEscort ? escort!.id : PLAYER_TARGET_ID } }));
      this.lastUiSignature = '';
      this.updatePanel(true);
      // Salvo pressure: from the second engagement on, sometimes a second
      // missile follows a few seconds later from another angle/seeker, and
      // a re-attack comes sooner after a successful defence. Tutorial-paced
      // first shot stays single.
      if (!targetEscort && this.hostileLaunches >= 2 && Math.random() < 0.45) {
        const followUp = seeker === 'infrared' ? 'bolide88' : 'sableclaw07';
        this.pendingHostileShots.push({ delay: 3.5 + Math.random() * 3, equipmentId: followUp });
      }
    }
  }

  /** Fire one queued follow-up shot at the player from a fresh shooter. */
  private fireHostileShot(equipmentId: string, snapshot: AircraftSnapshot, followUp: boolean): void {
    const lockFactor = this.playerEffects().enemyRadarLockRangeFactor;
    const targetHeat = this.simulation.playerHeatSignature;
    const maxLaunchRange = getMissileDefinition(equipmentId).seeker === 'infrared'
      ? Math.max(900, irLockRangeM(getMissileDefinition(equipmentId), targetHeat))
      : 7000 * lockFactor * (1 + this.playerEffects().exposureFactor * 0.6);
    const shooters = this.simulation.contacts.filter((contact) =>
      contact.kind === 'air' && contact.alive && contact.faction === 'hostile'
      && distanceBetween(contact.position, snapshot.position) < maxLaunchRange
      && distanceBetween(contact.position, snapshot.position) > Math.min(1200, maxLaunchRange * 0.5));
    if (shooters.length === 0) return;
    // Prefer a different bearing than the first shot: farthest shooter wins.
    const shooter = shooters.reduce((best, c) =>
      distanceBetween(c.position, snapshot.position) > distanceBetween(best.position, snapshot.position) ? c : best);
    const toTarget = relative(snapshot.position, shooter.position);
    const heading = Math.atan2(toTarget[0], -toTarget[2]);
    const theta = Math.PI / 2 - heading;
    const orientation: [number, number, number, number] = [0, Math.sin(theta / 2), 0, Math.cos(theta / 2)];
    const fired = this.simulation.fireMissileAtPlayer(
      { position: shooter.position, velocity: shooter.velocity, orientation },
      '#ff7d75', { id: equipmentId, effect: 'COMET TRAIL', life: 1.2 });
    if (fired) {
      const seeker = getMissileDefinition(equipmentId).seeker;
      this.setMessage(followUp
        ? `⚠ 第二枚來襲（${seeker === 'infrared' ? '紅外線 · Z' : '雷達 · X'}）· 換方向機動`
        : '⚠ 來襲導彈', 3200);
      window.dispatchEvent(new CustomEvent('cfs:incoming-missile', {
        detail: { equipmentId, seeker, targetId: PLAYER_TARGET_ID, followUp },
      }));
      this.lastUiSignature = '';
      this.updatePanel(true);
    }
  }

  private equipmentKind(category: string): CombatTargetKind {
    return category.includes('AIR-TO-AIR') ? 'air' : 'ground';
  }

  private fireCannon(snapshot: AircraftSnapshot): void {
    const jamChance = this.playerDamageEffects().weaponFailureChance * 0.35;
    if (jamChance > 0 && Math.random() < jamChance) {
      this.cannonKeys.clear();
      this.cannonBurstUntil = 0;
      this.setMessage('⚠ 機砲卡彈 · 武器系統受損', 1600);
      window.dispatchEvent(new Event('cfs:weapon-fault'));
      return;
    }
    const { solution } = this.helmetSolution(snapshot);
    this.lastHelmetAim = solution.aimDirection;
    this.lastHelmetAimAt = performance.now();
    const fired = this.simulation.fireCannon({
      position: snapshot.position,
      velocity: snapshot.velocity,
      orientation: snapshot.orientation,
    }, this.simulation.cannonDefinition, solution.supported && solution.inEnvelope
      ? { direction: solution.aimDirection, dispersionMrad: solution.dispersionMrad }
      : undefined);
    if (!fired) {
      this.cannonKeys.clear();
      this.cannonBurstUntil = 0;
      this.setMessage('機砲彈藥耗盡', 1800);
      window.dispatchEvent(new Event('cfs:weapon-denied'));
      return;
    }
    window.dispatchEvent(new Event('cfs:cannon-fire'));
    this.cannonFlash = 0.09;
    this.lastUiSignature = '';
    this.updatePanel(true);
  }

  private notifyDestroyed(contact: CombatContact | undefined): void {
    if (!contact || this.notifiedDestroyed.has(contact.id)) return;
    this.notifiedDestroyed.add(contact.id);
    this.setMessage(contact.faction === 'friendly'
      ? `護送對象被擊落 · ${contact.className}`
      : `${contact.id} 摧毀 · 任務目標 ${this.simulation.destroyedCount}`, 2200);
    window.dispatchEvent(new CustomEvent('cfs:target-destroyed', { detail: { id: contact.id, kind: contact.kind } }));
    if (contact.kind === 'air') this.crashAiAircraft(contact.id, performance.now(), '擊落');
    if (contact.kind === 'ground') window.dispatchEvent(new CustomEvent('cfs:terrain-damaged', { detail: { id: contact.id } }));
  }

  private setMessage(text: string, durationMs: number): void {
    this.message = text;
    this.messageUntil = performance.now() + durationMs;
    this.lastUiSignature = '';
    // The dashboard that used to show this is display:none in flight
    // (physical-cockpit mode), so T/Space feedback looked like "no
    // reaction". Mirror it on a transient toast the pilot can see.
    this.toast.textContent = text;
    this.toast.style.display = text ? 'block' : 'none';
  }

  private renderPanel(): void {
    this.updatePanel(true);
  }

  private updatePanel(force: boolean): void {
    const spec = EQUIPMENT[this.equipment];
    const contact = this.selectedContact();
    const remaining = this.ammo[this.equipment] ?? 0;
    const cooldown = this.cooldowns[this.equipment] ?? 0;
    const state = cooldown > 0 ? `冷卻 ${cooldown.toFixed(1)} s` : remaining > 0 ? 'READY' : 'EMPTY';
    const step = nextStep(this.flowState());
    const signature = [
      this.equipment, this.weaponMode, step.code, step.message, remaining, state, this.selectedTargetId, this.focused,
      this.lockState?.phase, Math.round((this.lockState?.quality ?? 0) * 20),
      contact?.health, contact?.alive, this.simulation.cannonRounds, this.simulation.destroyedCount,
      this.simulation.countermeasures(PLAYER_TARGET_ID).chaff,
      this.simulation.countermeasures(PLAYER_TARGET_ID).flare,
      this.simulation.incomingMissiles().length,
      this.landingSiteId, this.landingApproachActive,
    ].join('|');
    if (!force && signature === this.lastUiSignature && performance.now() - this.lastUiTime < 150) return;
    this.lastUiSignature = signature;
    this.lastUiTime = performance.now();

    const readout = this.panel.querySelector<HTMLElement>('#dashboard-readout');
    const cmState = this.simulation.countermeasures(PLAYER_TARGET_ID);
    const incoming = this.simulation.incomingMissiles();
    if (readout) readout.textContent = `${this.weaponMode === 'cannon' ? '機炮模式' : '飛彈模式'} · ${spec.name} · ${remaining}/${this.loadedCounts[this.equipment] ?? spec.capacity} · ${state} · ${this.simulation.cannonDefinition.caliberMm}mm機砲 ${this.simulation.cannonRounds} · 干擾絲 ${cmState.chaff} · 熱焰彈 ${cmState.flare}${incoming.length ? ` · ⚠ 來襲 ×${incoming.length}` : ''}`;
    const nextStepEl = this.panel.querySelector<HTMLElement>('#weapon-next-step');
    if (nextStepEl) {
      nextStepEl.textContent = `下一步：${step.message}`;
      nextStepEl.dataset.step = step.code;
    }
    const modeBtn = this.panel.querySelector<HTMLButtonElement>('[data-weapon-mode]');
    if (modeBtn) {
      modeBtn.textContent = this.weaponMode === 'cannon' ? '模式：機炮 (`)' : '模式：飛彈 (`)';
      modeBtn.dataset.active = String(this.weaponMode === 'cannon');
    }
    this.panel.style.setProperty('--equipment-color', spec.color);
    this.panel.dataset.state = remaining > 0 && cooldown <= 0 ? 'ready' : 'busy';
    const fire = this.panel.querySelector<HTMLButtonElement>('[data-fire]');
    if (fire) {
      fire.disabled = false;
      fire.dataset.step = step.code;
      fire.title = step.message;
    }

    const name = this.status.querySelector<HTMLElement>('#contact-name');
    const focus = this.status.querySelector<HTMLButtonElement>('#focus-state');
    const hint = this.status.querySelector<HTMLElement>('#radar-hint');
    const radarReadout = this.status.querySelector<HTMLElement>('#radar-readout');
    if (name) {
      const range = contact && this.latestSnapshot ? distanceBetween(contact.position, this.latestSnapshot.position) / 1000 : 0;
      name.textContent = contact
        ? `${contact.id} · ${contact.className} · ${contact.alive ? `${range.toFixed(1)} km` : 'DESTROYED'}`
        : '沒有有效接觸點';
    }
    if (focus) {
      focus.textContent = this.focused ? '已鎖定' : '鎖定';
      focus.dataset.active = String(this.focused);
      focus.disabled = !contact?.alive || !this.withinRadarRange(contact);
    }
    this.status.dataset.focused = String(this.focused);
    if (hint) hint.textContent = contact?.alive
      ? `${this.lockState?.advice ?? ''} · ${contact.health} HP · ${step.message}`
      : `按 ${primaryKeyLabel('lock-nearest')} 一鍵鎖定最近敵機；點降落信標啟用進場`;
    if (radarReadout) radarReadout.textContent = this.radarPower
      ? `有效 ${(this.effectiveRadarRange() / 1000).toFixed(0)} KM`
      : 'RADAR OFF';
    const feedback = this.panel.querySelector<HTMLElement>('#combat-feedback');
    if (feedback) feedback.textContent = performance.now() < this.messageUntil
      ? this.message
      : step.message;
    if (this.toast.style.display !== 'none'
      && (performance.now() >= this.messageUntil || document.body.dataset.mode !== 'flying')) {
      this.toast.style.display = 'none';
    }

    const actions = this.status.querySelector<HTMLElement>('#contact-actions');
    const contactSignature = this.simulation.contacts.map((item) => `${item.id}:${item.alive}`).join('|');
    if (actions && contactSignature !== this.lastContactsSignature) {
      this.lastContactsSignature = contactSignature;
      const buttons = this.simulation.contacts.map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.contactId = item.id;
        button.dataset.faction = item.faction;
        button.dataset.active = String(item.id === this.selectedTargetId);
        button.dataset.destroyed = String(!item.alive);
        button.textContent = item.id;
        button.title = `${item.className} · ${item.kind === 'air' ? '空中' : '地面'} · ${item.alive ? `${item.health} HP` : '已摧毀'}`;
        button.disabled = !item.alive;
        return button;
      });
      actions.replaceChildren(...buttons);
    }
    if (actions) {
      actions.querySelectorAll<HTMLButtonElement>('[data-contact-id]').forEach((button) => {
        const item = this.simulation.getContact(button.dataset.contactId ?? '');
        button.dataset.active = String(item?.id === this.selectedTargetId);
        button.dataset.destroyed = String(!item?.alive);
        button.disabled = !item?.alive;
      });
    }
    const lock = this.lockState;
    const phaseLabel: Record<string, string> = {
      search: 'SEARCH 搜尋', selected: 'SELECTED 已選取', acquiring: 'ACQUIRING 鎖定中',
      locked: 'LOCKED 已鎖定', lost: 'LOST 遺失',
    };
    const lockText = lock && contact
      ? `${phaseLabel[lock.phase]} · 品質 ${Math.round(lock.quality * 100)}% · ${(lock.rangeM / 1000).toFixed(1)} km · 接近率 ${lock.closureMps >= 0 ? '+' : ''}${Math.round(lock.closureMps)} m/s${lock.timeToInterceptSec ? ` · 交會 ${lock.timeToInterceptSec.toFixed(0)}s` : ''}`
      : 'SEARCH 搜尋中';
    const lockEl = this.status.querySelector<HTMLElement>('#lock-state');
    if (lockEl) lockEl.textContent = lockText;
    const lockReadout = this.panel.querySelector<HTMLElement>('#lock-readout');
    if (lockReadout) lockReadout.textContent = contact ? `${contact.id} · ${lockText}` : '雷達：搜尋中';
    const lockBtn = this.panel.querySelector<HTMLButtonElement>('[data-lock]');
    if (lockBtn) {
      lockBtn.textContent = this.focused ? '已鎖定 LOCKED (T 換目標)' : this.lockRequested ? `鎖定中 ${Math.round((lock?.quality ?? 0) * 100)}%` : '一鍵鎖定 LOCK (T)';
      lockBtn.dataset.active = String(this.focused);
    }
    if (focus) focus.textContent = this.focused ? '已鎖定' : this.lockRequested ? `鎖定中 ${Math.round((lock?.quality ?? 0) * 100)}%` : '鎖定';
    this.renderLandingBeacon();
    this.drawRadar();
  }

  private drawRadar(): void {
    const radar = this.status.querySelector<HTMLCanvasElement>('#combat-radar');
    const snapshot = this.latestSnapshot;
    if (!radar || !snapshot || !this.initialized) return;
    const ctx = radar.getContext('2d');
    if (!ctx) return;
    // Backing store follows the responsive CSS size (--radar-px) × DPR.
    const cssPx = radar.clientWidth || 180;
    const backing = Math.max(90, Math.round(cssPx * Math.min(window.devicePixelRatio || 1, 2)));
    if (radar.width !== backing || radar.height !== backing) {
      radar.width = backing;
      radar.height = backing;
    }
    const { width, height } = radar;
    if (!this.radarPower) {
      const cx0 = width / 2;
      const cy0 = height / 2;
      ctx.clearRect(0, 0, width, height);
      ctx.strokeStyle = 'rgba(125,255,154,.18)';
      ctx.beginPath(); ctx.arc(cx0, cy0, Math.min(width, height) * 0.42, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#ffc56b';
      ctx.font = `bold ${Math.max(11, width * 0.09)}px ui-monospace, monospace`;
      ctx.textAlign = 'center';
      ctx.fillText('RADAR OFF', cx0, cy0);
      return;
    }
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.min(width, height) * 0.42;
    const forward = quatRotate(snapshot.orientation, [1, 0, 0]);
    const right = quatRotate(snapshot.orientation, [0, 0, 1]);
    const range = this.effectiveRadarRange();
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.strokeStyle = 'rgba(125,255,154,.25)';
    ctx.lineWidth = 1;
    for (const scale of [0.33, 0.66, 1]) {
      ctx.beginPath(); ctx.arc(cx, cy, radius * scale, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy); ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius); ctx.stroke();
    ctx.fillStyle = '#7dff9a';
    ctx.beginPath(); ctx.arc(cx, cy, 3, 0, Math.PI * 2); ctx.fill();
    const sweep = performance.now() / 1200;
    ctx.strokeStyle = 'rgba(125,255,154,.55)';
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.sin(sweep) * radius, cy - Math.cos(sweep) * radius); ctx.stroke();

    const radarContacts = [
      ...this.simulation.contacts
        .filter((contact) => contact.alive)
        .map((contact) => ({ id: contact.id, kind: contact.kind, faction: contact.faction, position: contact.position })),
      ...[...this.externalTraffic.values()]
        .filter((item) => !item.snapshot.crashed && !this.simulation.getContact(item.id))
        .map((item) => ({ id: item.id, kind: 'air' as const, position: item.snapshot.position })),
    ];
    for (const contact of radarContacts) {
      const offset = relative(contact.position, snapshot.position);
      const ahead = dot(offset, forward);
      const across = dot(offset, right);
      const distance = Math.hypot(ahead, across);
      if (distance > range) continue;
      const scale = distance / range;
      const x = cx + (across / Math.max(distance, 1)) * radius * scale;
      const y = cy - (ahead / Math.max(distance, 1)) * radius * scale;
      ctx.fillStyle = contact.id === this.selectedTargetId ? '#ffc56b'
        : 'faction' in contact && contact.faction === 'friendly' ? '#7dff9a'
        : contact.kind === 'air' ? '#7de7ff' : '#ff9878';
      const ms = Math.max(4, width * 0.033);
      ctx.fillRect(x - ms / 2, y - ms / 2, ms, ms);
      if (contact.id === this.selectedTargetId) {
        ctx.strokeStyle = this.focused ? '#7dff9a' : '#ffc56b';
        const bs = Math.max(9, width * 0.07);
        ctx.strokeRect(x - bs / 2, y - bs / 2, bs, bs);
      }
    }
    for (const site of SITE_MARKERS) {
      const offset: Vec3 = [site.x - snapshot.position[0], 0, site.z - snapshot.position[2]];
      const ahead = dot(offset, forward);
      const across = dot(offset, right);
      const distance = Math.hypot(ahead, across);
      if (distance > range) continue;
      const scale = distance / range;
      const x = cx + (across / Math.max(distance, 1)) * radius * scale;
      const y = cy - (ahead / Math.max(distance, 1)) * radius * scale;
      const active = site.id === this.landingSiteId && this.landingApproachActive;
      ctx.strokeStyle = active ? '#7dff9a' : site.faction === 'friendly' ? '#7dff9a' : '#ff7777';
      ctx.lineWidth = active ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x + 5, y);
      ctx.lineTo(x, y + 5);
      ctx.lineTo(x - 5, y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  private project(position: Vec3, camera: CameraState, width: number, height: number): ProjectedPoint | null {
    const offset = relative(position, camera.position);
    const depth = dot(offset, camera.forward);
    if (depth <= 2) return null;
    const tan = Math.tan(camera.fovY / 2);
    const x = dot(offset, camera.right) / (depth * tan * (width / height));
    const y = dot(offset, camera.up) / (depth * tan);
    return { x: width * (0.5 + x * 0.5), y: height * (0.5 - y * 0.5), depth };
  }

  private readonly frame = (now: number): void => {
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
    this.lastFrameTime = now;
    this.cannonFlash = Math.max(0, this.cannonFlash - dt);
    this.missileFlash = Math.max(0, this.missileFlash - dt);
    const mode = document.body.dataset.mode ?? '';
    if (mode === 'menu' && this.lastMode !== 'menu') this.resetFlight();
    this.lastMode = mode;
    this.updateAirEntities(mode, now);
    const selected = this.selectedContact();
    window.dispatchEvent(new CustomEvent('cfs:follow-target-state', {
      detail: selected ? {
        id: selected.id,
        kind: selected.kind,
        alive: selected.alive,
        position: [...selected.position],
        velocity: [...selected.velocity],
      } : null,
    }));
    this.projectileScene.render(
      this.latestCamera,
      this.simulation.missiles,
      this.simulation.bullets,
      this.simulation.impacts,
      mode === 'flying' || mode === 'crashed',
      this.simulation.decoys,
    );
    this.resizeAndDraw(mode, now);
    if (now - this.lastUiTime > 150) this.updatePanel(false);
    requestAnimationFrame(this.frame);
  };

  private resizeAndDraw(mode: string, now: number): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const visible = mode === 'flying' || mode === 'crashed';
    this.panel.hidden = !visible;
    this.status.hidden = !visible;
    this.reticle.hidden = !visible;
    if (!visible || !this.latestSnapshot || !this.latestCamera) return;

    const camera = this.latestCamera;
    const cx = w / 2;
    const cy = h / 2;
    if (this.cannonFlash > 0) {
      const amount = this.cannonFlash / 0.09;
      ctx.save();
      ctx.globalAlpha = amount * 0.6;
      ctx.strokeStyle = '#ffe7a3';
      ctx.beginPath(); ctx.arc(cx, cy, 8 + (1 - amount) * 16, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
    if (this.missileFlash > 0) {
      ctx.save();
      ctx.globalAlpha = this.missileFlash / 0.18;
      ctx.fillStyle = '#ffc56b';
      ctx.beginPath(); ctx.arc(cx, cy + h * 0.2, 5, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    for (const contact of this.simulation.contacts) {
      if (!contact.alive) continue;
      const point = this.project(contact.position, camera, w, h);
      if (!point || point.x < -40 || point.x > w + 40 || point.y < -40 || point.y > h + 40) continue;
      const selected = contact.id === this.selectedTargetId;
      const color = contact.faction === 'friendly' ? '#7dff9a'
        : this.focused && selected ? '#7dff9a' : selected ? '#ffc56b'
        : contact.kind === 'air' ? '#7de7ff' : '#ff9878';
      const size = clamp(2400 / point.depth, 7, 18);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = selected ? 1.8 : 1.2;
      ctx.globalAlpha = Math.max(0.35, 1 - point.depth / 30_000);
      ctx.beginPath();
      ctx.moveTo(point.x, point.y - size);
      ctx.lineTo(point.x + size, point.y);
      ctx.lineTo(point.x, point.y + size);
      ctx.lineTo(point.x - size, point.y);
      ctx.closePath();
      ctx.stroke();
      if (selected) {
        const distance = this.latestSnapshot ? distanceBetween(contact.position, this.latestSnapshot.position) : 0;
        ctx.font = '11px ui-monospace, Menlo, monospace';
        ctx.fillText(`${contact.id} · ${(distance / 1000).toFixed(1)} KM · ${contact.health} HP`, point.x + size + 8, point.y - 5);
        if (this.focused) {
          ctx.beginPath();
          ctx.arc(point.x, point.y, size + 8, -Math.PI * 0.75, Math.PI * 0.75);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Decoys render as 3D chaff clouds / burning flares in the
    // projectile scene (D6); no 2D overlay markers.
    if (now < this.messageUntil) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = '600 13px ui-monospace, Menlo, monospace';
      ctx.fillStyle = '#d9f7e1';
      ctx.shadowColor = '#00140b';
      ctx.shadowBlur = 5;
      ctx.fillText(this.message, cx, h * 0.69);
      ctx.restore();
    }
  }
}
