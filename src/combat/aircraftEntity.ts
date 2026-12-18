import { attitudeFromQuat } from '../cockpit/camera';
import { clamp, quatMultiply, type Quat, type Vec3 } from '../core/math';
import type { AircraftDefinition } from '../aircraft/registry';
import { resolveAircraftEffects } from '../aircraft/pods';
import { PhysicsClient, type ControlInput } from '../physics/PhysicsClient';
import type { AircraftSnapshot } from '../physics/stateLayout';
import { sampleTerrain } from '../terrain/procedural';

const wrapPi = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));
export type AIFlightBehavior = 'cruise' | 'formation' | 'route' | 'intercept';

export class CombatAircraftEntity {
  private readonly physics = new PhysicsClient();
  private readonly center: Vec3;
  private paused = false;
  /** Damage weakening (0..1): scales control authority when hurt. */
  private damageManeuverFactor = 1;
  private takeoffGroundLevel: number | null;

  constructor(
    readonly id: string,
    position: Vec3,
    private readonly heading: number,
    private readonly orbitRate: number,
    private readonly altitude: number,
    private readonly cruiseSpeed: number,
    private readonly initialSpeed = cruiseSpeed,
    private readonly avoidanceReliability = 0.82,
    readonly behavior: AIFlightBehavior = 'cruise',
    groundLevel: number | null = null,
    /** Destination for `route` behaviour (mission escort); orbits it on arrival. */
    private readonly routeDestination: Vec3 | null = null,
  ) {
    this.center = [...position];
    this.takeoffGroundLevel = groundLevel;
  }

  async start(wasmUrl: string, aircraft: AircraftDefinition): Promise<void> {
    const yaw = this.heading + Math.PI / 2;
    const yawRotation: Quat = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    const pitchRotation: Quat = [0, 0, Math.sin(aircraft.startAlpha / 2), Math.cos(aircraft.startAlpha / 2)];
    const orientation = quatMultiply(yawRotation, pitchRotation);
    const velocity: Vec3 = this.takeoffGroundLevel === null ? [
      Math.sin(this.heading) * this.initialSpeed,
      0,
      -Math.cos(this.heading) * this.initialSpeed,
    ] : [0, 0, 0];
    await this.physics.start(wasmUrl, aircraft.toPhysicsArray(resolveAircraftEffects(aircraft.key).physicsOverrides), {
      initialState: { position: [...this.center], velocity, orientation },
      groundLevel: this.takeoffGroundLevel ?? undefined,
    });
  }

  update(
    nowMs: number,
    traffic: readonly { position: Vec3 }[] = [],
    leader?: { position: Vec3; velocity: Vec3 },
  ): AircraftSnapshot | null {
    if (this.paused) return null;
    const snapshot = this.physics.sample(nowMs);
    if (!snapshot) return null;
    if (this.takeoffGroundLevel !== null) {
      if (snapshot.altitude > this.takeoffGroundLevel + 120) {
        this.takeoffGroundLevel = null;
      } else {
        const rotationSpeed = this.cruiseSpeed * 0.72;
        this.physics.setControls({
          throttle: 1,
          pitch: snapshot.airspeed >= rotationSpeed ? 0.18 : 0.02,
          roll: 0,
          yaw: 0,
        });
        return snapshot;
      }
    }
    const attitude = attitudeFromQuat(snapshot.orientation);
    const pathAngle = this.heading + snapshot.time * this.orbitRate;
    let waypoint: Vec3 = [
      this.center[0] + Math.sin(pathAngle) * 2800,
      this.altitude,
      this.center[2] - Math.cos(pathAngle) * 2800,
    ];
    let targetAltitude = this.altitude;
    if (this.behavior === 'route' && this.routeDestination) {
      // Escort route: fly the leg to the destination, then hold over it.
      waypoint = [...this.routeDestination];
      targetAltitude = this.routeDestination[1];
    } else if (this.behavior === 'intercept' && leader) {
      // Mission interceptor: close on its assigned target (escort or player).
      waypoint = [...leader.position];
      targetAltitude = leader.position[1];
    } else if (this.behavior === 'formation' && leader) {
      const leaderHeading = Math.atan2(leader.velocity[0], -leader.velocity[2]);
      const rightX = Math.cos(leaderHeading);
      const rightZ = Math.sin(leaderHeading);
      waypoint = [
        leader.position[0] + rightX * 360 - Math.sin(leaderHeading) * 420,
        leader.position[1] + 120,
        leader.position[2] + rightZ * 360 + Math.cos(leaderHeading) * 420,
      ];
      targetAltitude = leader.position[1] + 120;
    }
    let desiredHeading = Math.atan2(waypoint[0] - snapshot.position[0], -(waypoint[2] - snapshot.position[2]));
    let avoidanceStrength = 0;
    // Non-tactical traffic separation: gently bias away from nearby aircraft.
    for (const other of traffic) {
      const dx = snapshot.position[0] - other.position[0];
      const dz = snapshot.position[2] - other.position[2];
      const horizontal = Math.hypot(dx, dz);
      const vertical = Math.abs(snapshot.position[1] - other.position[1]);
      if (horizontal < 900 && vertical < 500 && horizontal > 1) {
        const weight = (1 - horizontal / 900) * (1 - vertical / 650) * this.avoidanceReliability;
        const awayHeading = Math.atan2(dx, -dz);
        desiredHeading += wrapPi(awayHeading - desiredHeading) * weight * 0.85;
        avoidanceStrength = Math.max(avoidanceStrength, weight);
      }
    }
    // Terrain look-ahead uses the same deterministic height field as the world renderer.
    const lookAhead = 650;
    const terrainX = snapshot.position[0] + Math.sin(attitude.heading) * lookAhead;
    const terrainZ = snapshot.position[2] - Math.cos(attitude.heading) * lookAhead;
    const terrainHeight = sampleTerrain(terrainX, terrainZ).height;
    const terrainClearance = snapshot.altitude - terrainHeight;
    if (terrainClearance < 420) {
      const turnSide = Math.sin(this.heading * 3.1 + snapshot.time * 0.17) >= 0 ? 1 : -1;
      desiredHeading += turnSide * clamp((420 - terrainClearance) / 420, 0, 1) * 0.8 * this.avoidanceReliability;
      avoidanceStrength = Math.max(avoidanceStrength, 0.65);
    }
    const headingError = wrapPi(desiredHeading - attitude.heading);
    const desiredBank = clamp(headingError * (1.6 + avoidanceStrength * 0.8), -0.55, 0.55)
      * this.damageManeuverFactor;
    const verticalSpeed = snapshot.velocity[1];
    const desiredPitch = clamp(
      (targetAltitude - snapshot.altitude) * 0.0005 - verticalSpeed * 0.055 +
      (terrainClearance < 420 ? clamp((420 - terrainClearance) / 420, 0, 1) * 0.18 : 0),
      -0.22, 0.32,
    );
    const controls: ControlInput = {
      throttle: clamp(0.35 + (this.cruiseSpeed - snapshot.airspeed) * 0.003, 0.2, 0.85),
      pitch: clamp((desiredPitch - attitude.pitch) * 2.2, -0.65, 0.65) * (0.45 + 0.55 * this.damageManeuverFactor),
      roll: clamp((desiredBank - attitude.roll) * 2.1 - snapshot.angularVelocity[0] * 0.14, -1, 1),
      yaw: clamp(-snapshot.beta * 2.5 - snapshot.angularVelocity[1] * 0.08, -0.35, 0.35),
    };
    this.physics.setControls(controls);
    return snapshot;
  }

  /** Apply battle-damage weakening: physics factors + gentler manoeuvring. */
  setDamage(factors: {
    thrustFactor: number; controlFactor: number; gLimitFactor: number;
    fuelLeakKgS: number; maneuverFactor: number;
  }): void {
    this.damageManeuverFactor = clamp(factors.maneuverFactor, 0.15, 1);
    this.physics.setDamage(factors);
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.physics.pause();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.physics.resume();
  }

  dispose(): void {
    this.physics.dispose();
  }
}
