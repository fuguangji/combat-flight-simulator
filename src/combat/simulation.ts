import { quatRotate, type Quat, type Vec3 } from '../core/math';
import {
  decoyKindFor, getMissileDefinition, resolveWeaponId,
  type MissileDefinition, type SeekerType,
} from './missileCatalog';
import { guideMissileFor, type MissileGuidanceConfig } from './missileGuidance';
import {
  checkLaunchLock, heatSignature, initialSeekerState, stepSeeker,
  type AimSource, type GuidancePhase, type SeekerState,
} from './guidance/seekerState';
import {
  DECOY_COOLDOWN_SEC, RECENT_DISPENSE_WINDOW_SEC, decoySeductionProbability,
  decoyTimingWindow, timeToImpactSec, type DecoyTimingWindow,
} from './defense';
import { DEFAULT_CANNON, type CannonDefinition } from './cannonCatalog';
import { aiDamageFactors } from './damage';
import { getAircraftTraits } from '../aircraft/traits';
import { resolveAircraftEffects } from '../aircraft/pods';

export type CombatTargetKind = 'air' | 'ground';
export type DecoyKind = 'chaff' | 'flare';
export const PLAYER_TARGET_ID = 'player';

export interface CombatContact {
  id: string;
  className: string;
  kind: CombatTargetKind;
  /** Friendly contacts (mission escort) must not be locked onto by the player. */
  faction: 'hostile' | 'friendly';
  position: Vec3;
  previousPosition: Vec3;
  velocity: Vec3;
  health: number;
  maxHealth: number;
  alive: boolean;
  /** Aircraft key when known; drives traits (stealth, EW, armour). */
  aircraftKey: string | null;
  /** IR heat signature (throttle / afterburner driven). */
  heatSignature: number;
  /** Radar emitting: anti-radiation missiles home on this. */
  radarEmitting: boolean;
  /** Enemy radar lock range factor against this contact (stealth / EW). */
  enemyRadarLockRangeFactor: number;
  /** Extra radar-missile break-lock probability (EW). */
  radarBreakLockBonus: number;
  /** Fraction of incoming damage ignored (armour). */
  damageResistance: number;
}

/** Defensive profile of an aircraft (player or contact) from traits + pods. */
export interface DefenseProfile {
  enemyRadarLockRangeFactor: number;
  radarBreakLockBonus: number;
  damageResistance: number;
}

export interface CombatMissileSpec {
  id?: string;
  effect?: string;
  life?: number;
  /**
   * Seeker lock existed at launch. When supplied, per-mode launch-lock
   * conditions are enforced (Thornsting-5 LOBL, Stellarine-17 LOAL basket,
   * Emberfall-9 designation, Stormlance-66 emission, Rimefang-12 datalink).
   * Legacy callers that omit it assert the lock themselves.
   */
  lockEstablished?: boolean;
  /** Laser designator on target at launch; update via missile fields after. */
  laserDesignated?: boolean;
  /** Shooter radar illumination (Emberwing-54 SARH cruise). */
  illumination?: boolean;
  /** Datalink track available (shooter or third party). */
  datalinkAvailable?: boolean;
  /** Strike coordinate for GPS/INS weapons; defaults to target position. */
  aimPoint?: Vec3;
  /** Accuracy multiplier for ground-attack guidance (targeting pod). */
  accuracyFactor?: number;
}

export interface CombatMissile {
  id: number;
  position: Vec3;
  previousPosition: Vec3;
  velocity: Vec3;
  /** Contact id, or PLAYER_TARGET_ID for an incoming training missile. */
  targetId: string;
  equipmentId: string;
  guidance: MissileGuidanceConfig;
  effect: string;
  remaining: number;
  age: number;
  life: number;
  color: string;
  trail: Vec3[];
  /** Seeker currently sees the target (inside its field of view). */
  seekerLocked: boolean;
  /** Guidance state machine (see guidance/seekerState.ts). */
  seekerState: SeekerState;
  guidancePhase: GuidancePhase;
  aimSource: AimSource;
  lockQuality: number;
  /** Live guidance support, updated by the shooter each frame. */
  laserDesignated: boolean;
  illumination: boolean;
  datalinkAvailable: boolean;
  accuracyFactor: number;
  /** Decoy this missile has been seduced onto, if any. */
  seducedDecoyId: number | null;
  /** Decoys already rolled against (one seduction roll per decoy). */
  checkedDecoyIds: Set<number>;
}

export interface CombatBullet {
  id: number;
  position: Vec3;
  previousPosition: Vec3;
  velocity: Vec3;
  remaining: number;
  /** Health removed on hit (per-airframe cannon fit). */
  damage: number;
}

/** A dispensed chaff cloud or flare. Chaff drifts and slows; flares fall and burn out. */
export interface CombatDecoy {
  id: number;
  kind: DecoyKind;
  ownerId: string;
  position: Vec3;
  velocity: Vec3;
  age: number;
  life: number;
  /** Simulation elapsed seconds when dispensed (saturation accounting). */
  dispensedAtSec: number;
}

/**
 * One missile homing on the player, shaped for the incoming-warning HUD.
 * Bearings use the world convention of `reset` heading: 0° = -Z (north),
 * 90° = +X (east), clockwise seen from above.
 */
export interface IncomingThreat {
  missileId: number;
  equipmentId: string;
  seeker: SeekerType;
  guidancePhase: GuidancePhase;
  lockQuality: number;
  rangeM: number;
  /** Closing speed (m/s); positive when the range is shrinking. */
  closureMps: number;
  /** rangeM / closureMps, or null when not closing. */
  timeToImpactSec: number | null;
  /**
   * Bearing of the missile from the player: relative to the player's nose
   * (-180…180, positive = to the right) when a heading was passed to
   * `incomingThreats`, otherwise the world azimuth (0…360). Prefer the
   * explicit `worldBearingDeg` / `relativeBearingDeg` fields.
   */
  bearingDeg: number;
  /** World azimuth of the missile as seen from the player, 0…360. */
  worldBearingDeg: number;
  /** Bearing relative to the player's nose, -180…180; null without a heading. */
  relativeBearingDeg: number | null;
  /** Decoy kind that can seduce this seeker; null = decoys do not work. */
  recommendedDecoy: 'chaff' | 'flare' | 'both' | null;
  /** What to do about it: dispense that decoy, shut the radar down, or nothing. */
  recommendedAction: 'chaff' | 'flare' | 'both' | 'radar-off' | null;
  /** Timing classification of a dispense right now. */
  timingWindow: DecoyTimingWindow;
  /** The seeker is in a phase where a decoy can seduce it at all. */
  susceptibleToDecoy: boolean;
  /**
   * Estimated seduction probability of one correct decoy (a complete pair
   * for dual seekers) dispensed *now* with the player's current geometry.
   * Null when no decoy works on this seeker. Only meaningful together with
   * `susceptibleToDecoy` / `timingWindow`.
   */
  estimatedSeductionProbability: number | null;
}

export interface CountermeasureState {
  chaff: number;
  flare: number;
  /** Seconds until the next dispense of each kind is allowed. */
  chaffCooldown: number;
  flareCooldown: number;
}

export interface CombatProjectileHit {
  targetId: string;
  weapon: 'missile' | 'cannon';
  /** Raw weapon damage before resistance (player damage model applies it). */
  damage: number;
  equipmentId?: string;
}

export interface CombatImpact {
  position: Vec3;
  radius: number;
  age: number;
  life: number;
  color: string;
  kind: 'missile' | 'cannon' | 'aircraft';
  effect: string;
  equipmentId: string;
}

export interface CombatAircraft {
  position: Vec3;
  velocity: Vec3;
  orientation: Quat;
}

const G = 9.81;
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const normalize = (v: Vec3): Vec3 => {
  const magnitude = length(v);
  return magnitude > 1e-6 ? [v[0] / magnitude, v[1] / magnitude, v[2] / magnitude] : [1, 0, 0];
};
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));
const addScaled = (a: Vec3, b: Vec3, scale: number): Vec3 => [
  a[0] + b[0] * scale,
  a[1] + b[1] * scale,
  a[2] + b[2] * scale,
];

export function distanceBetween(a: Vec3, b: Vec3): number {
  return length(subtract(a, b));
}

/** Launch envelope check against the (game-scaled) spec range. */
export function launchEnvelope(
  equipmentId: string,
  rangeM: number,
  options: { maxRangeFactor?: number } = {},
): { ok: boolean; reason: 'too-close' | 'too-far' | null; minRangeM: number; maxRangeM: number } {
  const def = getMissileDefinition(equipmentId);
  // A targeting pod stretches the practical air-to-ground launch range.
  const maxRangeM = def.maxRangeM * (options.maxRangeFactor ?? 1);
  if (rangeM < def.minRangeM) return { ok: false, reason: 'too-close', minRangeM: def.minRangeM, maxRangeM };
  if (rangeM > maxRangeM) return { ok: false, reason: 'too-far', minRangeM: def.minRangeM, maxRangeM };
  return { ok: true, reason: null, minRangeM: def.minRangeM, maxRangeM };
}

export class CombatSimulation {
  readonly contacts: CombatContact[] = [];
  readonly missiles: CombatMissile[] = [];
  readonly bullets: CombatBullet[] = [];
  readonly impacts: CombatImpact[] = [];
  readonly decoys: CombatDecoy[] = [];
  readonly projectileHits: CombatProjectileHit[] = [];
  cannonRounds = DEFAULT_CANNON.ammoCapacity;
  /** Cannon fit of the shooting aircraft (per-airframe, see cannonCatalog). */
  cannonDefinition: CannonDefinition = DEFAULT_CANNON;
  destroyedCount = 0;
  /** Incoming training missiles that reached the player. */
  playerHits = 0;
  /** Missiles seduced onto a decoy (either side). */
  seducedCount = 0;
  private nextMissileId = 1;
  private nextBulletId = 1;
  private nextDecoyId = 1;
  private readonly dispensers = new Map<string, CountermeasureState>();
  private readonly aiDispenseTimer = new Map<string, number>();
  /** Dispense timestamps per owner, for saturation (diminishing returns). */
  private readonly dispenseHistory = new Map<string, { atSec: number; kind: DecoyKind }[]>();
  /** Recent velocity samples per owner, for lateral-g (maneuver) estimation. */
  private readonly velocityHistory = new Map<string, { atSec: number; velocity: Vec3 }[]>();
  private playerPosition: Vec3 = [0, 0, 0];
  private playerVelocity: Vec3 = [0, 0, 0];
  private playerPreviousPosition: Vec3 = [0, 0, 0];
  private playerHeat = 0.7;
  private playerRadarEmitting = true;
  private readonly defenseProfiles = new Map<string, DefenseProfile>();
  private readonly radarOffUntil = new Map<string, number>();
  private elapsedSeconds = 0;

  /**
   * `rng` is injectable so decoy seduction is deterministic in tests.
   * Seduction uses the legacy resistance-roll convention: a decoy with
   * probability p seduces when `rng() >= 1 - p`, so rng = 0 never seduces
   * and rng close to 1 almost always does.
   */
  constructor(private readonly rng: () => number = Math.random) {}

  /** Clear all combat state without spawning the free-flight training set. */
  resetEmpty(origin: Vec3, heading: number): void {
    void heading;
    this.contacts.length = 0;
    this.missiles.length = 0;
    this.bullets.length = 0;
    this.impacts.length = 0;
    this.decoys.length = 0;
    this.projectileHits.length = 0;
    this.dispensers.clear();
    this.aiDispenseTimer.clear();
    this.dispenseHistory.clear();
    this.velocityHistory.clear();
    this.cannonRounds = this.cannonDefinition.ammoCapacity;
    this.defenseProfiles.clear();
    this.radarOffUntil.clear();
    this.elapsedSeconds = 0;
    this.destroyedCount = 0;
    this.playerHits = 0;
    this.seducedCount = 0;
    this.nextMissileId = 1;
    this.nextBulletId = 1;
    this.nextDecoyId = 1;
    this.playerPosition = [...origin];
    this.playerPreviousPosition = [...origin];

  }

  /**
   * Add one contact at a world position (mission spawn plan). Air contacts
   * get countermeasure stock; call `configureContactAircraft` afterwards to
   * bind traits/armour. Returns the created contact.
   */
  addContact(spec: {
    id: string;
    className: string;
    kind: CombatTargetKind;
    faction?: 'hostile' | 'friendly';
    position: Vec3;
    health: number;
  }): CombatContact {
    const contact: CombatContact = {
      id: spec.id,
      className: spec.className,
      kind: spec.kind,
      faction: spec.faction ?? 'hostile',
      position: [...spec.position],
      previousPosition: [...spec.position],
      velocity: [0, 0, 0],
      health: spec.health,
      maxHealth: spec.health,
      alive: true,
      aircraftKey: null,
      heatSignature: spec.kind === 'air' ? 0.7 : 0.3,
      radarEmitting: true,
      enemyRadarLockRangeFactor: 1,
      radarBreakLockBonus: 0,
      damageResistance: 0,
    };
    this.contacts.push(contact);
    if (spec.kind === 'air') this.configureCountermeasures(spec.id, 30, 30);
    return contact;
  }

  reset(origin: Vec3, heading: number): void {
    this.resetEmpty(origin, heading);
    const forward: Vec3 = [Math.sin(heading), 0, -Math.cos(heading)];
    const right: Vec3 = [Math.cos(heading), 0, Math.sin(heading)];
    const spawn = (id: string, className: string, kind: CombatTargetKind, ahead: number, across: number, height: number, health: number): void => {
      const position = addScaled(addScaled(origin, forward, ahead), right, across);
      position[1] = kind === 'ground' ? 0 : Math.max(100, origin[1] + height);
      this.contacts.push({
        id,
        className,
        kind,
        faction: 'hostile',
        position,
        previousPosition: [...position],
        velocity: [0, 0, 0],
        health,
        maxHealth: health,
        alive: true,
        aircraftKey: null,
        heatSignature: kind === 'air' ? 0.7 : 0.3,
        radarEmitting: true,
        enemyRadarLockRangeFactor: 1,
        radarBreakLockBonus: 0,
        damageResistance: 0,
      });
      if (kind === 'air') this.configureCountermeasures(id, 30, 30);
    };

    spawn('ECHO-01', 'CROTALUS-21 FIGHTER', 'air', 1800, -320, 180, 5);
    spawn('ECHO-02', 'CROTALUS-21 FIGHTER', 'air', 3900, 560, -120, 6);
    spawn('ECHO-03', 'CROTALUS-21 FIGHTER', 'air', 6500, -850, 320, 7);
    spawn('SITE-01', 'GROUND SITE', 'ground', 2600, 420, 0, 3);
    spawn('SITE-02', 'GROUND SITE', 'ground', 4700, -700, 0, 3);
  }

  getContact(id: string): CombatContact | undefined {
    return this.contacts.find((contact) => contact.id === id);
  }

  updateAirContact(
    id: string,
    position: Vec3,
    velocity: Vec3,
    state: { throttle?: number; afterburner?: boolean; radarEmitting?: boolean } = {},
  ): void {
    const contact = this.getContact(id);
    if (!contact?.alive || contact.kind !== 'air') return;
    contact.previousPosition = [...contact.position];
    contact.position = [...position];
    contact.velocity = [...velocity];
    this.recordVelocity(id, velocity);
    if (state.throttle !== undefined || state.afterburner !== undefined) {
      contact.heatSignature = heatSignature({
        throttle: state.throttle ?? 0.5,
        afterburner: state.afterburner ?? false,
        speedMps: length(velocity),
      });
    }
    if (state.radarEmitting !== undefined) contact.radarEmitting = state.radarEmitting;
  }

  /**
   * Bind a contact to an airframe: traits + pods set its armour health,
   * stealth/EW lock factors and damage resistance.
   */
  configureContactAircraft(id: string, aircraftKey: string, podIds: readonly string[] = []): void {
    const contact = this.getContact(id);
    if (!contact) return;
    const traits = getAircraftTraits(aircraftKey);
    const effects = resolveAircraftEffects(aircraftKey, podIds);
    contact.aircraftKey = aircraftKey;
    contact.maxHealth = traits.armor.hitPoints;
    contact.health = traits.armor.hitPoints;
    contact.damageResistance = traits.armor.damageResistance;
    contact.enemyRadarLockRangeFactor = effects.enemyRadarLockRangeFactor;
    contact.radarBreakLockBonus = effects.radarBreakLockBonus;
    this.defenseProfiles.set(id, {
      enemyRadarLockRangeFactor: effects.enemyRadarLockRangeFactor,
      radarBreakLockBonus: effects.radarBreakLockBonus,
      damageResistance: traits.armor.damageResistance,
    });
  }

  /** Defensive profile (stealth / EW / armour) for the player or a contact. */
  setDefenseProfile(ownerId: string, profile: DefenseProfile): void {
    this.defenseProfiles.set(ownerId, { ...profile });
  }

  defenseProfile(ownerId: string): DefenseProfile {
    return this.defenseProfiles.get(ownerId)
      ?? { enemyRadarLockRangeFactor: 1, radarBreakLockBonus: 0, damageResistance: 0 };
  }

  /**
   * Seed the cannon fit + ammunition for the shooting aircraft. `rounds`
   * is the loadout-page selection, clamped to the gun's capacity.
   */
  configureCannon(definition: CannonDefinition, rounds?: number): void {
    this.cannonDefinition = definition;
    this.cannonRounds = rounds === undefined
      ? definition.ammoCapacity
      : Math.max(0, Math.min(definition.ammoCapacity, Math.floor(rounds)));
  }

  destroyAirContact(id: string): void {
    const contact = this.getContact(id);
    if (contact?.alive && contact.kind === 'air') this.destroy(contact, contact.position);
  }

  respawnAirContact(id: string, className: string, position: Vec3): void {
    const contact = this.getContact(id);
    if (!contact || contact.kind !== 'air') return;
    contact.className = className;
    contact.previousPosition = [...position];
    contact.position = [...position];
    contact.velocity = [0, 0, 0];
    contact.health = contact.maxHealth;
    contact.alive = true;
    contact.radarEmitting = true;
    this.velocityHistory.delete(id);
    this.dispenseHistory.delete(id);
    this.configureCountermeasures(id, 30, 30);
  }

  setPlayerState(
    position: Vec3,
    velocity: Vec3,
    state: { throttle?: number; afterburner?: boolean; radarEmitting?: boolean } = {},
  ): void {
    this.playerPreviousPosition = [...this.playerPosition];
    this.playerPosition = [...position];
    this.playerVelocity = [...velocity];
    this.recordVelocity(PLAYER_TARGET_ID, velocity);
    if (state.throttle !== undefined || state.afterburner !== undefined) {
      this.playerHeat = heatSignature({
        throttle: state.throttle ?? 0.5,
        afterburner: state.afterburner ?? false,
        speedMps: length(velocity),
      });
    }
    if (state.radarEmitting !== undefined) this.playerRadarEmitting = state.radarEmitting;
  }

  /** Player IR heat signature, for lock checks in the arcade layer. */
  get playerHeatSignature(): number {
    return this.playerHeat;
  }

  /** Missiles currently homing on the player (for the incoming-warning HUD). */
  incomingMissiles(): CombatMissile[] {
    return this.missiles.filter((m) => m.targetId === PLAYER_TARGET_ID && m.seducedDecoyId === null);
  }

  /**
   * Incoming-threat readout for the warning HUD, most urgent first.
   * `playerHeadingRad` uses the world convention of `reset` (0 = -Z,
   * forward = [sin h, 0, -cos h]); pass it to get nose-relative bearings.
   */
  incomingThreats(playerHeadingRad?: number): IncomingThreat[] {
    const threats = this.incomingMissiles().map((missile): IncomingThreat => {
      const definition = getMissileDefinition(missile.equipmentId);
      const rangeM = distanceBetween(missile.position, this.playerPosition);
      const closureMps = this.closureMps(missile, this.playerPosition, this.playerVelocity);
      const tti = timeToImpactSec(rangeM, closureMps);
      const dx = missile.position[0] - this.playerPosition[0];
      const dz = missile.position[2] - this.playerPosition[2];
      const worldBearingDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
      const relativeBearingDeg = playerHeadingRad === undefined
        ? null
        : ((worldBearingDeg - (playerHeadingRad * 180) / Math.PI + 540) % 360) - 180;
      const recommendedDecoy = decoyKindFor(definition.seeker);
      const susceptibleToDecoy = recommendedDecoy !== null && missile.guidancePhase === 'terminal';
      return {
        missileId: missile.id,
        equipmentId: missile.equipmentId,
        seeker: definition.seeker,
        guidancePhase: missile.guidancePhase,
        lockQuality: missile.lockQuality,
        rangeM,
        closureMps,
        timeToImpactSec: tti,
        bearingDeg: relativeBearingDeg ?? worldBearingDeg,
        worldBearingDeg,
        relativeBearingDeg,
        recommendedDecoy,
        recommendedAction: recommendedDecoy
          ?? (definition.seeker === 'anti-radiation' ? 'radar-off' : null),
        timingWindow: decoyTimingWindow(tti),
        susceptibleToDecoy,
        estimatedSeductionProbability: recommendedDecoy === null
          ? null
          : decoySeductionProbability(definition, {
            rangeM,
            closureMps,
            targetSpeedMps: length(this.playerVelocity),
            lateralAccelG: this.lateralAccelG(PLAYER_TARGET_ID, this.playerVelocity),
            aspectDeg: this.aspectDeg(this.playerPosition, this.playerVelocity, missile.position),
            decoyAgeSec: 0,
            recentDispenses: this.recentDispensesBefore(
              PLAYER_TARGET_ID, this.elapsedSeconds,
              recommendedDecoy === 'both' ? null : recommendedDecoy, true,
            ),
            targetHeat: this.playerHeat,
            breakLockBonus: this.defenseProfile(PLAYER_TARGET_ID).radarBreakLockBonus,
            dualDecoyComplete: true,
          }).probability,
      };
    });
    threats.sort((a, b) =>
      (a.timeToImpactSec ?? Number.POSITIVE_INFINITY)
      - (b.timeToImpactSec ?? Number.POSITIVE_INFINITY));
    return threats;
  }

  configureCountermeasures(ownerId: string, chaff: number, flare: number): void {
    this.dispensers.set(ownerId, { chaff, flare, chaffCooldown: 0, flareCooldown: 0 });
  }

  countermeasures(ownerId: string): CountermeasureState {
    return this.dispensers.get(ownerId) ?? { chaff: 0, flare: 0, chaffCooldown: 0, flareCooldown: 0 };
  }

  /**
   * Dispense one chaff bundle or flare from an aircraft. Stock and a short
   * per-kind cooldown are enforced here so player, AI and tests share the rules.
   */
  dispense(ownerId: string, kind: DecoyKind, position: Vec3, velocity: Vec3): boolean {
    const state = this.dispensers.get(ownerId);
    if (!state) return false;
    if (kind === 'chaff' ? state.chaff <= 0 || state.chaffCooldown > 0 : state.flare <= 0 || state.flareCooldown > 0) {
      return false;
    }
    if (kind === 'chaff') { state.chaff -= 1; state.chaffCooldown = DECOY_COOLDOWN_SEC; }
    else { state.flare -= 1; state.flareCooldown = DECOY_COOLDOWN_SEC; }
    const history = this.dispenseHistory.get(ownerId) ?? [];
    history.push({ atSec: this.elapsedSeconds, kind });
    // Keep a little beyond the saturation window: a decoy rolled late
    // (missile only just entered seeker range) still needs its own history.
    this.dispenseHistory.set(
      ownerId,
      history.filter((entry) => entry.atSec >= this.elapsedSeconds - RECENT_DISPENSE_WINDOW_SEC - 9),
    );
    // Ejected down and slightly back relative to the aircraft.
    const eject: Vec3 = [-velocity[0] * 0.08, -6, -velocity[2] * 0.08];
    this.decoys.push({
      id: this.nextDecoyId++,
      kind,
      ownerId,
      position: [...position],
      velocity: [velocity[0] + eject[0], velocity[1] + eject[1], velocity[2] + eject[2]],
      age: 0,
      life: kind === 'chaff' ? 6 : 4,
      dispensedAtSec: this.elapsedSeconds,
    });
    return true;
  }

  fireMissile(aircraft: CombatAircraft, targetId: string, color: string, spec: CombatMissileSpec = {}): boolean {
    const target = this.getContact(targetId);
    if (!target?.alive) return false;
    return this.launch(aircraft, targetId, color, spec);
  }

  /** Hostile/training launch at the player, used for countermeasure practice. */
  fireMissileAtPlayer(aircraft: CombatAircraft, color: string, spec: CombatMissileSpec = {}): boolean {
    return this.launch(aircraft, PLAYER_TARGET_ID, color, spec);
  }

  private launch(aircraft: CombatAircraft, targetId: string, color: string, spec: CombatMissileSpec): boolean {
    const forward = quatRotate(aircraft.orientation, [1, 0, 0]);
    const position = addScaled(aircraft.position, forward, 8);
    const equipmentId = resolveWeaponId(spec.id ?? 'default');
    const definition = getMissileDefinition(equipmentId);
    const target = this.targetState(targetId);
    if (!target) return false;
    const lockEstablished = spec.lockEstablished ?? true;
    if (spec.lockEstablished !== undefined) {
      // Per-mode launch-lock conditions (LOBL vs LOAL, designation, emission).
      const los = normalize(subtract(target.position, aircraft.position));
      const offBoresightDeg = (Math.acos(clamp(dot(normalize(forward), los), -1, 1)) * 180) / Math.PI;
      const check = checkLaunchLock(definition, {
        lockEstablished,
        offBoresightDeg,
        rangeM: distanceBetween(aircraft.position, target.position),
        targetHeat: target.heatSignature,
        radarEmitting: target.radarEmitting,
        datalinkAvailable: spec.datalinkAvailable ?? false,
      });
      if (!check.ok) return false;
    }
    const velocity = addScaled(aircraft.velocity, forward, definition.launchSpeed);
    const seekerState = initialSeekerState(definition, {
      lockEstablished,
      aimPoint: spec.aimPoint ?? target.position,
      targetVelocity: target.velocity,
    });
    this.missiles.push({
      id: this.nextMissileId++,
      position,
      previousPosition: [...position],
      velocity,
      targetId,
      equipmentId,
      guidance: definition.guidance,
      effect: spec.effect ?? 'COMET TRAIL',
      remaining: definition.flightTime,
      age: 0,
      life: spec.life ?? 1.2,
      color,
      trail: [[...position]],
      seekerLocked: seekerState.phase === 'terminal',
      seekerState,
      guidancePhase: seekerState.phase,
      aimSource: 'target',
      lockQuality: seekerState.lockQuality,
      laserDesignated: spec.laserDesignated ?? lockEstablished,
      illumination: spec.illumination ?? lockEstablished,
      datalinkAvailable: spec.datalinkAvailable ?? true,
      accuracyFactor: spec.accuracyFactor ?? 1,
      seducedDecoyId: null,
      checkedDecoyIds: new Set(),
    });
    return true;
  }

  /**
   * Fire one trigger event of the configured cannon fit: Helios Keep-37
   * spawns five 70 mm projectiles at once, rotary guns one round per event.
   * Dispersion, muzzle velocity, damage and magazine all come from the fit.
   */
  fireCannon(aircraft: CombatAircraft, definition: CannonDefinition = this.cannonDefinition, aim?: { direction: Vec3; dispersionMrad: number }): boolean {
    if (this.cannonRounds <= 0) return false;
    const rounds = Math.min(definition.roundsPerTrigger, this.cannonRounds);
    this.cannonRounds -= rounds;
    const nose = normalize(quatRotate(aircraft.orientation, [1, 0, 0]));
    const forward = aim ? normalize(aim.direction) : nose;
    const position = addScaled(aircraft.position, nose, 8);
    // Orthonormal basis around the bore line for the dispersion cone.
    const up: Vec3 = Math.abs(forward[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const right = normalize([
      forward[1] * up[2] - forward[2] * up[1],
      forward[2] * up[0] - forward[0] * up[2],
      forward[0] * up[1] - forward[1] * up[0],
    ]);
    const trueUp: Vec3 = [
      right[1] * forward[2] - right[2] * forward[1],
      right[2] * forward[0] - right[0] * forward[2],
      right[0] * forward[1] - right[1] * forward[0],
    ];
    const spreadRad = (aim?.dispersionMrad ?? definition.dispersionMrad) / 1000;
    for (let i = 0; i < rounds; i++) {
      const angle = this.rng() * Math.PI * 2;
      const radius = spreadRad * Math.sqrt(this.rng());
      const direction = normalize(addScaled(
        addScaled(forward, right, Math.cos(angle) * radius),
        trueUp,
        Math.sin(angle) * radius,
      ));
      this.bullets.push({
        id: this.nextBulletId++,
        position: [...position],
        previousPosition: [...position],
        velocity: addScaled(aircraft.velocity, direction, definition.muzzleVelocityMps),
        remaining: definition.projectileLifeSeconds,
        damage: definition.damagePerHit,
      });
    }
    return true;
  }

  update(dt: number): void {
    const step = Math.max(0, Math.min(dt, 0.05));
    if (step === 0) return;
    this.elapsedSeconds += step;
    // Radars that shut down against an anti-radiation missile come back up.
    for (const [id, until] of this.radarOffUntil) {
      if (this.elapsedSeconds >= until) {
        const contact = this.getContact(id);
        if (contact) contact.radarEmitting = true;
        this.radarOffUntil.delete(id);
      }
    }

    for (const state of this.dispensers.values()) {
      // Snap float residue so an exact 0.5 s cooldown really ends at 0.5 s.
      state.chaffCooldown = Math.max(0, state.chaffCooldown - step);
      if (state.chaffCooldown < 1e-9) state.chaffCooldown = 0;
      state.flareCooldown = Math.max(0, state.flareCooldown - step);
      if (state.flareCooldown < 1e-9) state.flareCooldown = 0;
    }
    this.updateDecoys(step);
    this.aiDispense(step);

    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const missile = this.missiles[i];
      missile.remaining -= step;
      missile.age += step;
      const target = this.targetState(missile.targetId);
      if (!target || missile.remaining <= 0) {
        this.missiles.splice(i, 1);
        continue;
      }
      const definition = getMissileDefinition(missile.equipmentId);

      // Guidance state machine: phase, aim source and decoy susceptibility
      // differ per missile (LOAL search, datalink midcourse, laser spot,
      // passive memory, GPS coordinate, terminal active...).
      const speed = length(missile.velocity);
      const currentDirection = normalize(missile.velocity);
      const targetLos = normalize(subtract(target.position, missile.position));
      const offBoresightDeg = (Math.acos(clamp(dot(currentDirection, targetLos), -1, 1)) * 180) / Math.PI;
      const seeker = stepSeeker(definition, missile.seekerState, {
        rangeM: distanceBetween(missile.position, target.position),
        offBoresightDeg,
        targetPosition: target.position,
        targetVelocity: target.velocity,
        targetHeat: target.heatSignature,
        radarEmitting: target.radarEmitting,
        laserDesignated: missile.laserDesignated,
        illumination: missile.illumination,
        datalinkAvailable: missile.datalinkAvailable,
        dt: step,
      });
      missile.seekerState = seeker.state;
      missile.guidancePhase = seeker.state.phase;
      missile.aimSource = seeker.aimSource;
      missile.lockQuality = seeker.state.lockQuality;

      // Decoy seduction only works in susceptible phases: chaff cannot touch
      // a datalink midcourse, flares cannot touch a coordinate strike, and
      // nothing seduces a passive anti-radiation seeker.
      if (missile.seducedDecoyId === null && seeker.susceptibleToDecoy) {
        this.trySeduce(missile, definition, target);
      }
      const decoy = missile.seducedDecoyId === null
        ? undefined
        : this.decoys.find((d) => d.id === missile.seducedDecoyId);
      // Decoy burnt out before the missile reached it: the seeker committed
      // to the decoy, so the lock is lost for good and the missile flies
      // straight. (stepSeeker knows nothing about seduction and would
      // happily re-guide onto the target — and incomingMissiles() already
      // dropped the warning — so guidance must stay off here.)
      const lockLost = missile.seducedDecoyId !== null && !decoy;
      const aimPosition = decoy ? decoy.position : seeker.aimPosition;
      const aimVelocity = decoy ? decoy.velocity : seeker.aimVelocity;
      missile.seekerLocked = missile.seducedDecoyId === null
        && seeker.guiding && seeker.state.phase === 'terminal';

      let desired = currentDirection;
      if (decoy || (seeker.guiding && !lockLost)) {
        desired = guideMissileFor(missile.equipmentId, {
          position: missile.position,
          velocity: missile.velocity,
          targetPosition: aimPosition,
          targetVelocity: aimVelocity,
          deltaTime: step,
          ageSeconds: missile.age,
          guidancePhase: seeker.state.phase,
          targetHeat: target.heatSignature,
        }, missile.guidance);
      }
      // Turn limit from the missile's g limit at its current speed (plus a low-speed cap).
      const accuracy = target.kind === 'ground' ? missile.accuracyFactor : 1;
      const maxTurnRate = Math.min(
        definition.turnRateCap * accuracy,
        (definition.maxG * accuracy * G) / Math.max(speed, 60),
      );
      const direction = this.turnToward(currentDirection, desired, maxTurnRate * step);

      // Propulsion: boost, then sustainer, then drag-only coast. Gravity always applies.
      const thrust = missile.age <= definition.burnTime
        ? definition.boostAcceleration
        : missile.age <= definition.burnTime + definition.sustainTime
          ? definition.sustainAcceleration
          : 0;
      const drag = definition.dragCoefficient * speed * speed;
      const newSpeed = clamp(speed + (thrust - drag) * step, 40, definition.maxSpeed);
      missile.previousPosition = [...missile.position];
      missile.velocity = [
        direction[0] * newSpeed,
        direction[1] * newSpeed - G * step,
        direction[2] * newSpeed,
      ];
      missile.position = addScaled(missile.position, missile.velocity, step);
      missile.trail.push([...missile.position]);
      if (missile.trail.length > 14) missile.trail.shift();

      if (decoy) {
        if (distanceBetween(missile.position, decoy.position) < 30) {
          this.addImpact(missile.position, {
            kind: 'missile', color: missile.color, radius: 18, life: 0.6,
            effect: missile.effect, equipmentId: missile.equipmentId,
          });
          this.missiles.splice(i, 1);
        }
        continue;
      }

      const hitRadius = missile.targetId === PLAYER_TARGET_ID ? 30 : target.kind === 'air' ? 36 : 52;
      const hitPoint = this.movingSphereHit(
        missile.previousPosition, missile.position,
        target.previousPosition, target.position, hitRadius,
      );
      if (hitPoint) {
        this.missiles.splice(i, 1);
        if (missile.targetId === PLAYER_TARGET_ID) {
          this.playerHits += 1;
          this.addImpact(hitPoint, {
            kind: 'missile', color: missile.color, radius: 26, life: missile.life,
            effect: missile.effect, equipmentId: missile.equipmentId,
          });
          this.projectileHits.push({ targetId: PLAYER_TARGET_ID, weapon: 'missile', damage: definition.damage, equipmentId: missile.equipmentId });
        } else {
          const contact = this.getContact(missile.targetId)!;
          contact.health -= definition.damage * (1 - contact.damageResistance);
          this.projectileHits.push({ targetId: contact.id, weapon: 'missile', damage: definition.damage, equipmentId: missile.equipmentId });
          if (contact.health <= 0) {
            this.destroy(contact, hitPoint, {
              kind: 'missile', color: missile.color,
              radius: contact.kind === 'ground' ? 58 : 26,
              life: missile.life, effect: missile.effect, equipmentId: missile.equipmentId,
            });
          } else {
            this.addImpact(hitPoint, {
              kind: 'missile', color: missile.color, radius: 20, life: 0.7,
              effect: missile.effect, equipmentId: missile.equipmentId,
            });
          }
        }
        continue;
      }
      if (missile.position[1] <= 0) this.missiles.splice(i, 1);
    }

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const bullet = this.bullets[i];
      bullet.remaining -= step;
      bullet.previousPosition = [...bullet.position];
      bullet.velocity[0] *= 1 - 0.015 * step;
      bullet.velocity[1] -= G * step;
      bullet.velocity[2] *= 1 - 0.015 * step;
      bullet.position = addScaled(bullet.position, bullet.velocity, step);
      let hit: CombatContact | undefined;
      let hitPoint: Vec3 | null | undefined;
      for (const contact of this.contacts) {
        if (contact.alive && (hitPoint = this.movingSphereHit(
          bullet.previousPosition, bullet.position,
          contact.previousPosition, contact.position,
          contact.kind === 'air' ? 18 : 24,
        ))) {
          hit = contact;
          break;
        }
      }
      if (hit) {
        hit.health -= bullet.damage * (1 - hit.damageResistance);
        this.projectileHits.push({ targetId: hit.id, weapon: 'cannon', damage: bullet.damage });
        if (hit.health <= 0) {
          this.destroy(hit, hitPoint!, {
            kind: 'cannon', color: '#ffe7a3',
            radius: hit.kind === 'ground' ? 24 : 14,
            life: 0.42, effect: 'CANNON BURST', equipmentId: 'cannon',
          });
        } else {
          this.addImpact(hitPoint!, {
            kind: 'cannon', color: '#ffe7a3', radius: 11, life: 0.28,
            effect: 'CANNON BURST', equipmentId: 'cannon',
          });
        }
        this.bullets.splice(i, 1);
        continue;
      }
      if (bullet.remaining <= 0 || bullet.position[1] <= 0) this.bullets.splice(i, 1);
    }

    for (let i = this.impacts.length - 1; i >= 0; i--) {
      this.impacts[i].age += step;
      if (this.impacts[i].age >= this.impacts[i].life) this.impacts.splice(i, 1);
    }
  }

  drainProjectileHits(): CombatProjectileHit[] {
    return this.projectileHits.splice(0);
  }

  private targetState(targetId: string): {
    position: Vec3; previousPosition: Vec3; velocity: Vec3; kind: CombatTargetKind;
    heatSignature: number; radarEmitting: boolean;
  } | null {
    if (targetId === PLAYER_TARGET_ID) {
      return {
        position: this.playerPosition,
        previousPosition: this.playerPreviousPosition,
        velocity: this.playerVelocity,
        kind: 'air',
        heatSignature: this.playerHeat,
        radarEmitting: this.playerRadarEmitting,
      };
    }
    const contact = this.getContact(targetId);
    if (!contact?.alive) return null;
    return contact;
  }

  /** Sample an owner's velocity for lateral-g estimation (elapsed-time based). */
  private recordVelocity(ownerId: string, velocity: Vec3): void {
    const history = this.velocityHistory.get(ownerId) ?? [];
    const last = history[history.length - 1];
    if (last && Math.abs(last.atSec - this.elapsedSeconds) < 1e-9) {
      last.velocity = [...velocity]; // same instant: keep the freshest sample
    } else {
      history.push({ atSec: this.elapsedSeconds, velocity: [...velocity] });
    }
    this.velocityHistory.set(
      ownerId,
      history.filter((sample) => sample.atSec >= this.elapsedSeconds - 1.5).slice(-90),
    );
  }

  /**
   * Lateral acceleration (g) from the velocity change over the last
   * ~0.8 s: the component perpendicular to the current velocity, so pure
   * acceleration/braking does not count as maneuvering. 0 when there is
   * not enough history (spawn, teleport, stationary test fixtures).
   */
  private lateralAccelG(ownerId: string, currentVelocity: Vec3): number {
    const history = this.velocityHistory.get(ownerId);
    if (!history || history.length < 2) return 0;
    const newest = history[history.length - 1];
    const oldest = history.find((sample) => sample.atSec >= this.elapsedSeconds - 0.8) ?? history[0];
    const dt = newest.atSec - oldest.atSec;
    if (dt < 0.1) return 0;
    const speed = length(currentVelocity);
    if (speed < 20) return 0;
    const direction = normalize(currentVelocity);
    const accel = subtract(newest.velocity, oldest.velocity).map((v) => v / dt) as Vec3;
    const along = dot(accel, direction);
    const lateral: Vec3 = [
      accel[0] - direction[0] * along,
      accel[1] - direction[1] * along,
      accel[2] - direction[2] * along,
    ];
    return clamp(length(lateral) / G, 0, 12);
  }

  /** Closing speed (m/s) of a missile against a target; positive = closing. */
  private closureMps(missile: CombatMissile, targetPosition: Vec3, targetVelocity: Vec3): number {
    const los = normalize(subtract(targetPosition, missile.position));
    return dot(subtract(missile.velocity, targetVelocity), los);
  }

  /**
   * Aspect angle (deg): target velocity vs the line of sight from the
   * target toward the missile. 0 = head-on, 90 = beam, 180 = tail chase.
   * A near-stationary target has no beam geometry and reports 0.
   */
  private aspectDeg(targetPosition: Vec3, targetVelocity: Vec3, missilePosition: Vec3): number {
    if (length(targetVelocity) < 20) return 0;
    const toMissile = normalize(subtract(missilePosition, targetPosition));
    const cos = clamp(dot(normalize(targetVelocity), toMissile), -1, 1);
    return (Math.acos(cos) * 180) / Math.PI;
  }

  /**
   * Dispenses by this owner in the saturation window before `atSec`.
   * The opposite-kind half of a chaff+flare pair (dispensed within 1 s)
   * does not count: pairing against a dual seeker is correct play, not spam.
   */
  private recentDispensesBefore(
    ownerId: string,
    atSec: number,
    kind: DecoyKind | null,
    inclusive: boolean,
  ): number {
    const history = this.dispenseHistory.get(ownerId) ?? [];
    let count = 0;
    for (const entry of history) {
      const ageSec = atSec - entry.atSec;
      if (ageSec > RECENT_DISPENSE_WINDOW_SEC) continue;
      if (inclusive ? ageSec < -1e-9 : ageSec <= 1e-9) continue;
      if (kind !== null && entry.kind !== kind && ageSec <= 1) continue;
      count += 1;
    }
    return count;
  }

  private trySeduce(
    missile: CombatMissile,
    definition: MissileDefinition,
    target: { position: Vec3; velocity: Vec3; heatSignature: number },
  ): void {
    const kind = decoyKindFor(definition.seeker);
    if (!kind) return;
    const nearTarget = (decoy: CombatDecoy): boolean =>
      decoy.ownerId === missile.targetId
      // The decoy must be near the target and inside the seeker's view of it.
      && distanceBetween(decoy.position, target.position) <= 450
      && distanceBetween(decoy.position, missile.position) <= 3500;
    // One seduction roll per decoy per missile.
    const eligible = this.decoys.filter((decoy) =>
      nearTarget(decoy)
      && (kind === 'both' || decoy.kind === kind)
      && !missile.checkedDecoyIds.has(decoy.id));
    if (eligible.length === 0) return;

    const rangeM = distanceBetween(missile.position, target.position);
    const closureMps = this.closureMps(missile, target.position, target.velocity);
    const context = {
      rangeM,
      closureMps,
      targetSpeedMps: length(target.velocity),
      lateralAccelG: this.lateralAccelG(missile.targetId, target.velocity),
      aspectDeg: this.aspectDeg(target.position, target.velocity, missile.position),
      targetHeat: target.heatSignature,
      breakLockBonus: this.defenseProfile(missile.targetId).radarBreakLockBonus,
    };
    const roll = (
      representative: CombatDecoy,
      decoyAgeSec: number,
      recentDispenses: number,
      dualDecoyComplete: boolean,
    ): boolean => {
      const { probability } = decoySeductionProbability(definition, {
        ...context, decoyAgeSec, recentDispenses, dualDecoyComplete,
      });
      // Legacy resistance-roll convention (see constructor): high roll seduces.
      if (this.rng() >= 1 - probability) {
        missile.seducedDecoyId = representative.id;
        this.seducedCount += 1;
        return true;
      }
      return false;
    };
    const recentFor = (decoy: CombatDecoy): number =>
      this.recentDispensesBefore(missile.targetId, decoy.dispensedAtSec, decoy.kind, false);

    if (kind !== 'both') {
      for (const decoy of eligible) {
        missile.checkedDecoyIds.add(decoy.id);
        if (roll(decoy, decoy.age, recentFor(decoy), true)) return;
      }
      return;
    }

    // Dual seeker (Rimefang-12 / Maelstrom-33): full effect needs chaff AND
    // flare near the target at the same time. A lone decoy is held for up
    // to 1 s waiting for its pair (unless impact is imminent), then rolled
    // at the single-kind discount. A pair gets exactly one combined roll.
    const tti = timeToImpactSec(rangeM, closureMps);
    for (const decoy of eligible) {
      if (missile.checkedDecoyIds.has(decoy.id)) continue; // consumed as a pair half
      const complement = this.decoys.find((other) =>
        other.id !== decoy.id && other.kind !== decoy.kind && nearTarget(other));
      if (complement) {
        missile.checkedDecoyIds.add(decoy.id);
        missile.checkedDecoyIds.add(complement.id);
        const representative = decoy.dispensedAtSec >= complement.dispensedAtSec ? decoy : complement;
        const earlier = representative === decoy ? complement : decoy;
        if (roll(
          representative,
          Math.max(decoy.age, complement.age),
          recentFor(earlier),
          true,
        )) return;
      } else if (decoy.age >= 1 || (tti !== null && tti <= 1.8)) {
        missile.checkedDecoyIds.add(decoy.id);
        if (roll(decoy, decoy.age, recentFor(decoy), false)) return;
      }
      // Otherwise: wait for the complementary kind before rolling.
    }
  }

  /** AI air contacts dispense the matching decoy when a missile closes on them. */
  private aiDispense(step: number): void {
    for (const contact of this.contacts) {
      if (!contact.alive || contact.kind !== 'air') continue;
      const timer = (this.aiDispenseTimer.get(contact.id) ?? 0) - step;
      this.aiDispenseTimer.set(contact.id, timer);
      if (timer > 0) continue;
      // Wait for a useful dispense window instead of dumping decoys the
      // moment a missile exists: too early and the decoy burns out / drifts
      // off before the seeker commits (see defense.ts timing window).
      const threat = this.missiles.find((m) => {
        if (m.targetId !== contact.id || m.seducedDecoyId !== null || m.age <= 0.8) return false;
        const rangeM = distanceBetween(m.position, contact.position);
        if (getMissileDefinition(m.equipmentId).seeker === 'anti-radiation') return rangeM < 2600;
        const tti = timeToImpactSec(rangeM, this.closureMps(m, contact.position, contact.velocity));
        return tti !== null && tti <= 3.8;
      });
      if (!threat) continue;
      // Battle damage slows the countermeasure response cadence
      // (aiDamageFactors().dispenseFactor, damage.ts).
      const healthFraction = contact.maxHealth > 0 ? contact.health / contact.maxHealth : 1;
      const responseInterval = 1.1 / aiDamageFactors(healthFraction).dispenseFactor;
      const threatDefinition = getMissileDefinition(threat.equipmentId);
      if (threatDefinition.seeker === 'anti-radiation') {
        // Decoys do not work on a passive seeker: shut the radar down and
        // let the missile fly to its GPS memory coordinate instead.
        contact.radarEmitting = false;
        this.radarOffUntil.set(contact.id, this.elapsedSeconds + 4);
        this.aiDispenseTimer.set(contact.id, responseInterval);
        continue;
      }
      const kind = decoyKindFor(threatDefinition.seeker);
      const kinds: DecoyKind[] = kind === 'both' ? ['chaff', 'flare'] : kind ? [kind] : [];
      let dispensed = false;
      for (const k of kinds) {
        if (this.dispense(contact.id, k, contact.position, contact.velocity)) dispensed = true;
      }
      if (dispensed) this.aiDispenseTimer.set(contact.id, responseInterval);
    }
  }

  private updateDecoys(step: number): void {
    for (let i = this.decoys.length - 1; i >= 0; i--) {
      const decoy = this.decoys[i];
      decoy.age += step;
      if (decoy.kind === 'chaff') {
        // Light fibres: rapid drag to near wind speed, slow descent.
        const drag = Math.exp(-2.2 * step);
        decoy.velocity = [decoy.velocity[0] * drag, decoy.velocity[1] * drag - 1.2 * step, decoy.velocity[2] * drag];
      } else {
        const drag = Math.exp(-0.7 * step);
        decoy.velocity = [decoy.velocity[0] * drag, decoy.velocity[1] - G * 0.55 * step, decoy.velocity[2] * drag];
      }
      decoy.position = addScaled(decoy.position, decoy.velocity, step);
      if (decoy.age >= decoy.life || decoy.position[1] <= 0) this.decoys.splice(i, 1);
    }
  }

  private turnToward(current: Vec3, desired: Vec3, maxAngle: number): Vec3 {
    const angle = Math.acos(clamp(dot(current, desired), -1, 1));
    if (angle < 1e-6) return desired;
    const turn = Math.min(angle, maxAngle);
    const axisVector: Vec3 = [
      current[1] * desired[2] - current[2] * desired[1],
      current[2] * desired[0] - current[0] * desired[2],
      current[0] * desired[1] - current[1] * desired[0],
    ];
    const axis = length(axisVector) > 1e-6
      ? normalize(axisVector)
      : normalize([current[1], -current[0], 0]);
    return normalize([
      current[0] * Math.cos(turn) + (axis[1] * current[2] - axis[2] * current[1]) * Math.sin(turn),
      current[1] * Math.cos(turn) + (axis[2] * current[0] - axis[0] * current[2]) * Math.sin(turn),
      current[2] * Math.cos(turn) + (axis[0] * current[1] - axis[1] * current[0]) * Math.sin(turn),
    ]);
  }

  private movingSphereHit(
    start: Vec3, end: Vec3, targetStart: Vec3, targetEnd: Vec3, radius: number,
  ): Vec3 | null {
    const relativeStart = subtract(start, targetStart);
    const relativeEnd = subtract(end, targetEnd);
    const segment = subtract(relativeEnd, relativeStart);
    const lengthSquared = dot(segment, segment);
    const fromStart = subtract([0, 0, 0], relativeStart);
    const t = lengthSquared > 1e-6 ? clamp(dot(fromStart, segment) / lengthSquared, 0, 1) : 0;
    if (distanceBetween(addScaled(relativeStart, segment, t), [0, 0, 0]) > radius) return null;
    return addScaled(start, subtract(end, start), t);
  }

  private addImpact(position: Vec3, impact: Omit<CombatImpact, 'position' | 'age'>): void {
    this.impacts.push({ position: [...position], age: 0, ...impact });
  }

  private destroy(
    contact: CombatContact,
    position: Vec3,
    impact?: Omit<CombatImpact, 'position' | 'age'>,
  ): void {
    if (!contact.alive) return;
    contact.alive = false;
    this.destroyedCount += 1;
    this.addImpact(position, impact ?? {
      radius: contact.kind === 'ground' ? 58 : 26,
      life: 2.4,
      color: contact.kind === 'ground' ? '#ff9b56' : '#ffc56b',
      kind: 'aircraft',
      effect: 'AIRCRAFT EXPLOSION',
      equipmentId: 'aircraft',
    });
  }
}
