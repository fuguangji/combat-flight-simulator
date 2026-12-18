import { quatRotate, type Quat, type Vec3 } from '../core/math';
import { decoyKindFor, getMissileDefinition, resolveWeaponId, type MissileDefinition } from './missileCatalog';
import { guideMissileFor, type MissileGuidanceConfig } from './missileGuidance';

export type CombatTargetKind = 'air' | 'ground';
export type DecoyKind = 'chaff' | 'flare';
export const PLAYER_TARGET_ID = 'player';

export interface CombatContact {
  id: string;
  className: string;
  kind: CombatTargetKind;
  position: Vec3;
  previousPosition: Vec3;
  velocity: Vec3;
  health: number;
  alive: boolean;
}

export interface CombatMissileSpec {
  id?: string;
  effect?: string;
  life?: number;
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
): { ok: boolean; reason: 'too-close' | 'too-far' | null; minRangeM: number; maxRangeM: number } {
  const def = getMissileDefinition(equipmentId);
  if (rangeM < def.minRangeM) return { ok: false, reason: 'too-close', minRangeM: def.minRangeM, maxRangeM: def.maxRangeM };
  if (rangeM > def.maxRangeM) return { ok: false, reason: 'too-far', minRangeM: def.minRangeM, maxRangeM: def.maxRangeM };
  return { ok: true, reason: null, minRangeM: def.minRangeM, maxRangeM: def.maxRangeM };
}

export class CombatSimulation {
  readonly contacts: CombatContact[] = [];
  readonly missiles: CombatMissile[] = [];
  readonly bullets: CombatBullet[] = [];
  readonly impacts: CombatImpact[] = [];
  readonly decoys: CombatDecoy[] = [];
  readonly projectileHits: CombatProjectileHit[] = [];
  cannonRounds = 600;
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
  private playerPosition: Vec3 = [0, 0, 0];
  private playerVelocity: Vec3 = [0, 0, 0];
  private playerPreviousPosition: Vec3 = [0, 0, 0];

  /** `rng` is injectable so decoy seduction is deterministic in tests. */
  constructor(private readonly rng: () => number = Math.random) {}

  reset(origin: Vec3, heading: number): void {
    this.contacts.length = 0;
    this.missiles.length = 0;
    this.bullets.length = 0;
    this.impacts.length = 0;
    this.decoys.length = 0;
    this.projectileHits.length = 0;
    this.dispensers.clear();
    this.aiDispenseTimer.clear();
    this.cannonRounds = 600;
    this.destroyedCount = 0;
    this.playerHits = 0;
    this.seducedCount = 0;
    this.nextMissileId = 1;
    this.nextBulletId = 1;
    this.nextDecoyId = 1;
    this.playerPosition = [...origin];
    this.playerPreviousPosition = [...origin];

    const forward: Vec3 = [Math.sin(heading), 0, -Math.cos(heading)];
    const right: Vec3 = [Math.cos(heading), 0, Math.sin(heading)];
    const spawn = (id: string, className: string, kind: CombatTargetKind, ahead: number, across: number, height: number, health: number): void => {
      const position = addScaled(addScaled(origin, forward, ahead), right, across);
      position[1] = kind === 'ground' ? 0 : Math.max(100, origin[1] + height);
      this.contacts.push({
        id,
        className,
        kind,
        position,
        previousPosition: [...position],
        velocity: [0, 0, 0],
        health,
        alive: true,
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

  updateAirContact(id: string, position: Vec3, velocity: Vec3): void {
    const contact = this.getContact(id);
    if (!contact?.alive || contact.kind !== 'air') return;
    contact.previousPosition = [...contact.position];
    contact.position = [...position];
    contact.velocity = [...velocity];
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
    contact.health = 5;
    contact.alive = true;
    this.configureCountermeasures(id, 30, 30);
  }

  setPlayerState(position: Vec3, velocity: Vec3): void {
    this.playerPreviousPosition = [...this.playerPosition];
    this.playerPosition = [...position];
    this.playerVelocity = [...velocity];
  }

  /** Missiles currently homing on the player (for the incoming-warning HUD). */
  incomingMissiles(): CombatMissile[] {
    return this.missiles.filter((m) => m.targetId === PLAYER_TARGET_ID && m.seducedDecoyId === null);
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
    if (kind === 'chaff') { state.chaff -= 1; state.chaffCooldown = 0.35; }
    else { state.flare -= 1; state.flareCooldown = 0.35; }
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
    const velocity = addScaled(aircraft.velocity, forward, definition.launchSpeed);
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
      seekerLocked: true,
      seducedDecoyId: null,
      checkedDecoyIds: new Set(),
    });
    return true;
  }

  fireCannon(aircraft: CombatAircraft): boolean {
    if (this.cannonRounds <= 0) return false;
    this.cannonRounds -= 1;
    const forward = normalize(quatRotate(aircraft.orientation, [1, 0, 0]));
    const position = addScaled(aircraft.position, forward, 8);
    this.bullets.push({
      id: this.nextBulletId++,
      position,
      previousPosition: [...position],
      velocity: addScaled(aircraft.velocity, forward, 1000),
      remaining: 3,
    });
    return true;
  }

  update(dt: number): void {
    const step = Math.max(0, Math.min(dt, 0.05));
    if (step === 0) return;

    for (const state of this.dispensers.values()) {
      state.chaffCooldown = Math.max(0, state.chaffCooldown - step);
      state.flareCooldown = Math.max(0, state.flareCooldown - step);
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

      // Decoy seduction: a matching decoy near the target can capture the seeker.
      if (missile.seducedDecoyId === null) this.trySeduce(missile, definition, target.position);
      const decoy = missile.seducedDecoyId === null
        ? undefined
        : this.decoys.find((d) => d.id === missile.seducedDecoyId);
      if (missile.seducedDecoyId !== null && !decoy) {
        // Decoy burnt out: seeker keeps flying straight (lock lost for good).
        missile.seekerLocked = false;
      }
      const aimPosition = decoy ? decoy.position : target.position;
      const aimVelocity = decoy ? decoy.velocity : target.velocity;

      const speed = length(missile.velocity);
      const currentDirection = normalize(missile.velocity);
      const los = normalize(subtract(aimPosition, missile.position));
      const range = distanceBetween(missile.position, aimPosition);
      // Seeker field of view: outside it, no guidance updates (ballistic coast).
      const offBoresight = Math.acos(clamp(dot(currentDirection, los), -1, 1));
      missile.seekerLocked = missile.seducedDecoyId === null
        && offBoresight <= (definition.seekerFovDeg * Math.PI) / 180;

      let desired = currentDirection;
      if (decoy || missile.seekerLocked) {
        const shaped = this.shapeAimPoint(missile, definition, aimPosition, range);
        desired = guideMissileFor(missile.equipmentId, {
          position: missile.position,
          velocity: missile.velocity,
          targetPosition: shaped,
          targetVelocity: aimVelocity,
          deltaTime: step,
        }, missile.guidance);
      }
      // Turn limit from the missile's g limit at its current speed (plus a low-speed cap).
      const maxTurnRate = Math.min(definition.turnRateCap, (definition.maxG * G) / Math.max(speed, 60));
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
          this.projectileHits.push({ targetId: PLAYER_TARGET_ID, weapon: 'missile' });
        } else {
          const contact = this.getContact(missile.targetId)!;
          contact.health -= definition.damage;
          this.projectileHits.push({ targetId: contact.id, weapon: 'missile' });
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
        hit.health -= 1;
        this.projectileHits.push({ targetId: hit.id, weapon: 'cannon' });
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
  } | null {
    if (targetId === PLAYER_TARGET_ID) {
      return {
        position: this.playerPosition,
        previousPosition: this.playerPreviousPosition,
        velocity: this.playerVelocity,
        kind: 'air',
      };
    }
    const contact = this.getContact(targetId);
    if (!contact?.alive) return null;
    return contact;
  }

  /** Trajectory shaping per profile: returns the point guidance should aim at. */
  private shapeAimPoint(
    missile: CombatMissile,
    definition: MissileDefinition,
    targetPosition: Vec3,
    range: number,
  ): Vec3 {
    const aim: Vec3 = [...targetPosition];
    switch (definition.profile) {
      case 'loft':
        // Climb above the line of sight early, dive in the terminal phase.
        if (range > 2500) aim[1] += Math.min(900, range * 0.18);
        else if (range > 900) aim[1] += (range - 900) * 0.12;
        break;
      case 'sea-skim': {
        // Stay at 4 m over the surface until the terminal weave.
        if (range > 700) aim[1] = Math.max(4, Math.min(aim[1], 4));
        else {
          const weave = Math.sin(missile.age * 6) * 60 * (range / 700);
          const dir = normalize(subtract(targetPosition, missile.position));
          aim[0] += -dir[2] * weave;
          aim[2] += dir[0] * weave;
          aim[1] = Math.max(4, aim[1]);
        }
        break;
      }
      case 'top-attack':
        if (range > 450) aim[1] += 160;
        break;
      case 'glide':
        // Hold altitude while far out, then dive on the target.
        if (range > 1200) aim[1] = Math.max(aim[1], missile.position[1]);
        break;
      default:
        break;
    }
    return aim;
  }

  private trySeduce(missile: CombatMissile, definition: MissileDefinition, targetPosition: Vec3): void {
    const kind = decoyKindFor(definition.seeker);
    if (!kind) return;
    for (const decoy of this.decoys) {
      if (decoy.ownerId !== missile.targetId) continue;
      if (kind !== 'both' && decoy.kind !== kind) continue;
      // The decoy must be near the target and inside the seeker's view of it.
      if (distanceBetween(decoy.position, targetPosition) > 450) continue;
      if (distanceBetween(decoy.position, missile.position) > 3500) continue;
      // One seduction roll per decoy per missile.
      if (missile.checkedDecoyIds.has(decoy.id)) continue;
      missile.checkedDecoyIds.add(decoy.id);
      if (this.rng() > definition.countermeasureResistance) {
        missile.seducedDecoyId = decoy.id;
        this.seducedCount += 1;
        return;
      }
    }
  }

  /** AI air contacts dispense the matching decoy when a missile closes on them. */
  private aiDispense(step: number): void {
    for (const contact of this.contacts) {
      if (!contact.alive || contact.kind !== 'air') continue;
      const timer = (this.aiDispenseTimer.get(contact.id) ?? 0) - step;
      this.aiDispenseTimer.set(contact.id, timer);
      if (timer > 0) continue;
      const threat = this.missiles.find((m) =>
        m.targetId === contact.id && m.seducedDecoyId === null && m.age > 0.8
        && distanceBetween(m.position, contact.position) < 2600);
      if (!threat) continue;
      const kind = decoyKindFor(getMissileDefinition(threat.equipmentId).seeker);
      const kinds: DecoyKind[] = kind === 'both' ? ['chaff', 'flare'] : kind ? [kind] : [];
      let dispensed = false;
      for (const k of kinds) {
        if (this.dispense(contact.id, k, contact.position, contact.velocity)) dispensed = true;
      }
      if (dispensed) this.aiDispenseTimer.set(contact.id, 1.1);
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
