import type { MissileGuidanceConfig } from './missileGuidance';

/**
 * Missile flight data, keyed by equipment id (see weapons.json for the display/spec table).
 * Spec-table ranges are scaled for the game world: 1 spec km = 100 m in game
 * (RANGE_SCALE_M_PER_KM), so a 160 km BVR missile flies 16 km here. Max speed is
 * Mach x 295 m/s (speed of sound at altitude), clamped to 1600 m/s for the
 * Mach 6 glide weapon so the 30 Hz simulation stays stable.
 */
export const RANGE_SCALE_M_PER_KM = 100;
export const MAX_GAME_MISSILE_SPEED = 1600;

export type SeekerType = 'infrared' | 'radar' | 'laser' | 'gps-ins' | 'anti-radiation' | 'dual';
export type TrajectoryProfile = 'direct' | 'loft' | 'sea-skim' | 'top-attack' | 'glide';

/**
 * How the missile is actually guided, phase by phase (Phase A). Each mode is
 * a distinct state machine in ./guidance/seekerState.ts plus a distinct
 * guidance law in ./guidance/<missile>.ts — not one PN law with new gains.
 */
export type GuidanceMode =
  | 'ir-imaging-loal' // Stellarine-17: imaging IR, lock-on after launch, high off-boresight
  | 'ir-lobl' // Thornsting-5: dual-colour IR, lock-on before launch only
  | 'active-radar' // Bolide-88: inertial + datalink midcourse, active terminal, fire-and-forget
  | 'semi-active-laser' // Emberfall-9: needs continuous designation, top attack
  | 'sea-skim-dual' // Maelstrom-33: GPS cruise, radar/IR terminal, sea-skim + weave
  | 'passive-radiation' // Stormlance-66: homes on radar emissions, GPS memory if it shuts down
  | 'hypersonic-glide' // Astraea-1: high-altitude glide, coordinate + terminal seeker
  | 'datalink-dual' // Rimefang-12: third-party datalink (A shoots, B guides), strong ECCM
  | 'gps-ins-glide' // Anvilfall-20: pure coordinate strike, no seeker
  | 'semi-active-then-active'; // Emberwing-54: SARH cruise, active terminal, high loft dive

export interface SeekerModel {
  mode: GuidanceMode;
  /** True when a seeker lock must exist before launch (Thornsting-5). */
  lockBeforeLaunch: boolean;
  /** True when the missile can acquire after launch (Stellarine-17 LOAL). */
  lockAfterLaunch: boolean;
  /** Max launch off-boresight angle, degrees. */
  launchOffBoresightDeg: number;
  /** Range (game metres) inside which the terminal seeker takes over; 0 = always terminal. */
  terminalRangeM: number;
  /** Midcourse needs shooter radar illumination (Emberwing-54 SARH cruise). */
  requiresIllumination: boolean;
  /** Needs continuous laser designation (Emberfall-9). */
  requiresDesignation: boolean;
  /** Can be guided by a third-party datalink track (Rimefang-12, Bolide-88 updates). */
  datalinkCapable: boolean;
  /** ECCM strength 0..1 added to decoy resistance. */
  eccm: number;
  /** IR acquisition range at heat signature 1.0, game metres (0 for non-IR). */
  irAcquisitionRangeM: number;
}

export interface MissileDefinition {
  /** Ejection speed added to the launch aircraft velocity (m/s). */
  launchSpeed: number;
  /** Boost-phase acceleration (m/s^2) while the motor burns. */
  boostAcceleration: number;
  /** Sustainer acceleration after boost (ramjet / dual-thrust), 0 when none. */
  sustainAcceleration: number;
  /** Boost burn time (s); thrust ends afterwards (glide weapon: 0). */
  burnTime: number;
  /** Sustainer burn time after boost (s). */
  sustainTime: number;
  /** Aerodynamic drag: deceleration = dragCoefficient * speed^2 (1/m). */
  dragCoefficient: number;
  maxSpeed: number;
  /** Structural / seeker turn limit in g; turn rate = maxG*g/speed. */
  maxG: number;
  /** Absolute turn-rate cap (rad/s) at low speed, e.g. TVC dogfight missiles. */
  turnRateCap: number;
  flightTime: number;
  seeker: SeekerType;
  /** Seeker field of view half-angle (deg); outside it the missile flies straight. */
  seekerFovDeg: number;
  /** 0..1 probability the seeker rejects a matching decoy (chaff/flare). */
  countermeasureResistance: number;
  profile: TrajectoryProfile;
  massKg: number;
  warheadKg: number;
  /** Health points removed on a direct hit, derived from warhead mass. */
  damage: number;
  minRangeM: number;
  maxRangeM: number;
  guidance: MissileGuidanceConfig;
  seekerModel: SeekerModel;
  model: { length: number; radius: number; fins: number };
}

type Spec = Omit<MissileDefinition, 'flightTime' | 'damage' | 'minRangeM' | 'maxRangeM'> & {
  minRangeKm: number;
  maxRangeKm: number;
};

const make = (s: Spec): MissileDefinition => {
  const { minRangeKm, maxRangeKm, ...rest } = s;
  const maxRangeM = maxRangeKm * RANGE_SCALE_M_PER_KM;
  return {
    ...rest,
    minRangeM: minRangeKm * RANGE_SCALE_M_PER_KM,
    maxRangeM,
    damage: Math.max(1, Math.round(s.warheadKg / 5)),
    flightTime: Math.max(8, Math.min(45, maxRangeM / (0.5 * s.maxSpeed) + 4)),
  };
};

export const DEFAULT_MISSILE: MissileDefinition = make({
  launchSpeed: 260, boostAcceleration: 150, sustainAcceleration: 0, burnTime: 4, sustainTime: 0,
  dragCoefficient: 3e-5, maxSpeed: 850, maxG: 25, turnRateCap: 1.6,
  seeker: 'radar', seekerFovDeg: 60, countermeasureResistance: 0.5, profile: 'direct',
  massKg: 150, warheadKg: 20, minRangeKm: 1, maxRangeKm: 60,
  guidance: { program: 'lead-pursuit' },
  seekerModel: {
    mode: 'active-radar', lockBeforeLaunch: false, lockAfterLaunch: false,
    launchOffBoresightDeg: 60, terminalRangeM: 2000, requiresIllumination: false,
    requiresDesignation: false, datalinkCapable: true, eccm: 0, irAcquisitionRangeM: 0,
  },
  model: { length: 3.2, radius: 0.18, fins: 4 },
});

export const MISSILE_CATALOG: Readonly<Record<string, MissileDefinition>> = {
  // Stellarine-17: IR dogfight, TVC, strong flare rejection.
  stellarine17: make({
    launchSpeed: 240, boostAcceleration: 320, sustainAcceleration: 60, burnTime: 2.2, sustainTime: 3,
    dragCoefficient: 4.5e-5, maxSpeed: 944, maxG: 50, turnRateCap: 2.6,
    seeker: 'infrared', seekerFovDeg: 90, countermeasureResistance: 0.85, profile: 'direct',
    massKg: 88, warheadKg: 9.4, minRangeKm: 0.5, maxRangeKm: 25,
    guidance: { program: 'proportional-navigation', navigationConstant: 3.2, maxG: 50 },
    seekerModel: { mode: 'ir-imaging-loal', lockBeforeLaunch: false, lockAfterLaunch: true, launchOffBoresightDeg: 90, terminalRangeM: 0, requiresIllumination: false, requiresDesignation: false, datalinkCapable: false, eccm: 0.1, irAcquisitionRangeM: 2600 },
    model: { length: 2.9, radius: 0.064, fins: 4 },
  }),
  // Bolide-88: ramjet BVR, sustained thrust keeps endgame energy, loft profile.
  bolide88: make({
    launchSpeed: 300, boostAcceleration: 260, sustainAcceleration: 55, burnTime: 3, sustainTime: 14,
    dragCoefficient: 2.2e-5, maxSpeed: 1328, maxG: 30, turnRateCap: 1.4,
    seeker: 'radar', seekerFovDeg: 60, countermeasureResistance: 0.55, profile: 'loft',
    massKg: 185, warheadKg: 25, minRangeKm: 10, maxRangeKm: 160,
    guidance: { program: 'proportional-navigation', navigationConstant: 3.5, maxG: 30 },
    seekerModel: { mode: 'active-radar', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 60, terminalRangeM: 2600, requiresIllumination: false, requiresDesignation: false, datalinkCapable: true, eccm: 0.15, irAcquisitionRangeM: 0 },
    model: { length: 3.65, radius: 0.089, fins: 4 },
  }),
  // Emberfall-9: laser/mmW anti-armour, top-attack.
  emberfall09: make({
    launchSpeed: 200, boostAcceleration: 150, sustainAcceleration: 0, burnTime: 2.4, sustainTime: 0,
    dragCoefficient: 5e-5, maxSpeed: 384, maxG: 20, turnRateCap: 1.2,
    seeker: 'laser', seekerFovDeg: 45, countermeasureResistance: 0.7, profile: 'top-attack',
    massKg: 48, warheadKg: 9, minRangeKm: 1, maxRangeKm: 12,
    guidance: { program: 'lead-pursuit', maxLeadTime: 1.4 },
    seekerModel: { mode: 'semi-active-laser', lockBeforeLaunch: true, lockAfterLaunch: false, launchOffBoresightDeg: 45, terminalRangeM: 0, requiresIllumination: false, requiresDesignation: true, datalinkCapable: false, eccm: 0, irAcquisitionRangeM: 0 },
    model: { length: 1.63, radius: 0.089, fins: 4 },
  }),
  // Maelstrom-33: sea-skimming anti-ship, terminal weave handled in simulation.
  maelstrom33: make({
    launchSpeed: 230, boostAcceleration: 200, sustainAcceleration: 45, burnTime: 2.6, sustainTime: 10,
    dragCoefficient: 2.8e-5, maxSpeed: 826, maxG: 15, turnRateCap: 1.1,
    seeker: 'dual', seekerFovDeg: 50, countermeasureResistance: 0.5, profile: 'sea-skim',
    massKg: 670, warheadKg: 160, minRangeKm: 25, maxRangeKm: 220,
    guidance: { program: 'lead-pursuit', maxLeadTime: 2 },
    seekerModel: { mode: 'sea-skim-dual', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 50, terminalRangeM: 1800, requiresIllumination: false, requiresDesignation: false, datalinkCapable: true, eccm: 0.1, irAcquisitionRangeM: 1600 },
    model: { length: 4.8, radius: 0.175, fins: 4 },
  }),
  // Thornsting-5: light IR, fast reaction, weak flare rejection.
  thornsting05: make({
    launchSpeed: 260, boostAcceleration: 330, sustainAcceleration: 0, burnTime: 1.8, sustainTime: 0,
    dragCoefficient: 5.5e-5, maxSpeed: 797, maxG: 35, turnRateCap: 2.8,
    seeker: 'infrared', seekerFovDeg: 60, countermeasureResistance: 0.35, profile: 'direct',
    massKg: 72, warheadKg: 6.8, minRangeKm: 0.8, maxRangeKm: 15,
    guidance: { program: 'pure-pursuit' },
    seekerModel: { mode: 'ir-lobl', lockBeforeLaunch: true, lockAfterLaunch: false, launchOffBoresightDeg: 45, terminalRangeM: 0, requiresIllumination: false, requiresDesignation: false, datalinkCapable: false, eccm: 0, irAcquisitionRangeM: 1500 },
    model: { length: 2.87, radius: 0.064, fins: 4 },
  }),
  // Stormlance-66: anti-radiation; chaff barely affects a passive seeker.
  stormlance66: make({
    launchSpeed: 260, boostAcceleration: 240, sustainAcceleration: 40, burnTime: 3, sustainTime: 6,
    dragCoefficient: 3e-5, maxSpeed: 738, maxG: 20, turnRateCap: 1.5,
    seeker: 'anti-radiation', seekerFovDeg: 55, countermeasureResistance: 0.75, profile: 'loft',
    massKg: 360, warheadKg: 66, minRangeKm: 15, maxRangeKm: 140,
    guidance: { program: 'proportional-navigation', navigationConstant: 3, maxG: 20 },
    seekerModel: { mode: 'passive-radiation', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 55, terminalRangeM: 0, requiresIllumination: false, requiresDesignation: false, datalinkCapable: false, eccm: 0.2, irAcquisitionRangeM: 0 },
    model: { length: 4.14, radius: 0.127, fins: 4 },
  }),
  // Astraea-1: hypersonic glide; Mach 6 clamped to the game speed cap.
  astraea01: make({
    launchSpeed: 320, boostAcceleration: 420, sustainAcceleration: 0, burnTime: 3.2, sustainTime: 0,
    dragCoefficient: 1.2e-5, maxSpeed: MAX_GAME_MISSILE_SPEED, maxG: 12, turnRateCap: 0.7,
    seeker: 'gps-ins', seekerFovDeg: 40, countermeasureResistance: 0.9, profile: 'loft',
    massKg: 1350, warheadKg: 350, minRangeKm: 80, maxRangeKm: 450,
    guidance: { program: 'lead-pursuit', maxLeadTime: 3 },
    seekerModel: { mode: 'hypersonic-glide', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 40, terminalRangeM: 3000, requiresIllumination: false, requiresDesignation: false, datalinkCapable: false, eccm: 0.25, irAcquisitionRangeM: 0 },
    model: { length: 5.8, radius: 0.3, fins: 4 },
  }),
  // Rimefang-12: datalink BVR, strong ECCM (chaff/flare resistant).
  rimefang12: make({
    launchSpeed: 280, boostAcceleration: 290, sustainAcceleration: 35, burnTime: 2.8, sustainTime: 5,
    dragCoefficient: 2.6e-5, maxSpeed: 1180, maxG: 40, turnRateCap: 2.0,
    seeker: 'dual', seekerFovDeg: 65, countermeasureResistance: 0.8, profile: 'loft',
    massKg: 162, warheadKg: 20, minRangeKm: 5, maxRangeKm: 110,
    guidance: { program: 'proportional-navigation', navigationConstant: 2.8, maxG: 40 },
    seekerModel: { mode: 'datalink-dual', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 65, terminalRangeM: 2200, requiresIllumination: false, requiresDesignation: false, datalinkCapable: true, eccm: 0.35, irAcquisitionRangeM: 1800 },
    model: { length: 3.66, radius: 0.076, fins: 4 },
  }),
  // Anvilfall-20: unpowered glide bomb; energy only decays after release.
  anvilfall20: make({
    launchSpeed: 60, boostAcceleration: 0, sustainAcceleration: 0, burnTime: 0, sustainTime: 0,
    dragCoefficient: 1.8e-5, maxSpeed: 280, maxG: 8, turnRateCap: 0.6,
    seeker: 'gps-ins', seekerFovDeg: 35, countermeasureResistance: 0.9, profile: 'glide',
    massKg: 980, warheadKg: 430, minRangeKm: 15, maxRangeKm: 75,
    guidance: { program: 'lead-pursuit', maxLeadTime: 1.8 },
    seekerModel: { mode: 'gps-ins-glide', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 35, terminalRangeM: 0, requiresIllumination: false, requiresDesignation: false, datalinkCapable: false, eccm: 0.3, irAcquisitionRangeM: 0 },
    model: { length: 3.9, radius: 0.229, fins: 4 },
  }),
  // Emberwing-54: very-long-range interceptor, high loft then dive.
  emberwing54: make({
    launchSpeed: 300, boostAcceleration: 340, sustainAcceleration: 50, burnTime: 3.4, sustainTime: 7,
    dragCoefficient: 2e-5, maxSpeed: 1475, maxG: 25, turnRateCap: 1.3,
    seeker: 'radar', seekerFovDeg: 55, countermeasureResistance: 0.45, profile: 'loft',
    massKg: 465, warheadKg: 61, minRangeKm: 20, maxRangeKm: 200,
    guidance: { program: 'proportional-navigation', navigationConstant: 3.4, maxG: 25 },
    seekerModel: { mode: 'semi-active-then-active', lockBeforeLaunch: false, lockAfterLaunch: false, launchOffBoresightDeg: 55, terminalRangeM: 3000, requiresIllumination: true, requiresDesignation: false, datalinkCapable: false, eccm: 0.05, irAcquisitionRangeM: 0 },
    model: { length: 4.0, radius: 0.19, fins: 4 },
  }),
};

/** Pre-rename equipment ids -> current id (saved loadouts keep working). */
export const WEAPON_ID_ALIASES: Readonly<Record<string, string>> = {
  nova17: 'stellarine17', meteor88: 'bolide88', hellfire09: 'emberfall09',
  vortex33: 'maelstrom33', stinger05: 'thornsting05', thunder66: 'stormlance66',
  gungnir01: 'astraea01', frostbite12: 'rimefang12', ironhammer20: 'anvilfall20',
  phoenix54: 'emberwing54',
};

export function resolveWeaponId(id: string): string {
  return WEAPON_ID_ALIASES[id] ?? id;
}

export function getMissileDefinition(id: string): MissileDefinition {
  return MISSILE_CATALOG[resolveWeaponId(id)] ?? DEFAULT_MISSILE;
}

/** Which decoy can seduce this seeker; null = decoys do not work (laser / GPS-INS). */
export function decoyKindFor(seeker: SeekerType): 'chaff' | 'flare' | 'both' | null {
  switch (seeker) {
    case 'infrared': return 'flare';
    case 'radar': return 'chaff';
    // Passive anti-radiation seekers home on emissions; chaff does not seduce them.
    case 'anti-radiation': return null;
    case 'dual': return 'both';
    default: return null;
  }
}
