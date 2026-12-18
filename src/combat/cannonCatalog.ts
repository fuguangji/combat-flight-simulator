import { resolveAircraftKey } from '../aircraft/aliases';

/**
 * Per-airframe cannon fits (Phase A). The combat sim reads muzzle velocity,
 * dispersion, damage and rounds-per-trigger from here; the arcade layer
 * reads the trigger interval and the HUD ammunition count is seeded from
 * `ammoCapacity`. Brontide-97 carries a 30 mm seven-barrel rotary cannon;
 * Helios Keep-37 fires five 70 mm guns simultaneously at low rate for very
 * high per-volley damage; the fighters carry single 20-30 mm guns.
 */
export interface CannonDefinition {
  /** Gun designation shown by UI / README. */
  name: string;
  caliberMm: number;
  /** Number of guns / barrels in the installation. */
  barrels: number;
  /** Trigger events per minute (a Helios volley is one event). */
  rateOfFireRpm: number;
  /** Rounds consumed (and projectiles spawned) per trigger event. */
  roundsPerTrigger: number;
  /** Total rounds carried. */
  ammoCapacity: number;
  muzzleVelocityMps: number;
  /** Dispersion cone half-angle, milliradians. */
  dispersionMrad: number;
  /** Contact health removed per projectile hit. */
  damagePerHit: number;
  /** Projectile lifetime, seconds. */
  projectileLifeSeconds: number;
}

const gun = (partial: Partial<CannonDefinition> & Pick<CannonDefinition, 'name' | 'caliberMm'>): CannonDefinition => ({
  barrels: 1,
  rateOfFireRpm: 1500,
  roundsPerTrigger: 1,
  ammoCapacity: 500,
  muzzleVelocityMps: 1030,
  dispersionMrad: 4,
  damagePerHit: 1,
  projectileLifeSeconds: 3,
  ...partial,
});

export const CANNON_CATALOG: Readonly<Record<string, CannonDefinition>> = {
  'crotalus-21': gun({ name: '27 mm 單管機炮', caliberMm: 27, rateOfFireRpm: 1700, ammoCapacity: 450, muzzleVelocityMps: 1025, damagePerHit: 1.3 }),
  'pelagia-9': gun({ name: '20 mm 六管旋轉機炮', caliberMm: 20, barrels: 6, rateOfFireRpm: 3000, ammoCapacity: 578, muzzleVelocityMps: 1036, dispersionMrad: 5, damagePerHit: 1 }),
  'acantha-15': gun({ name: '30 mm 雙管機炮', caliberMm: 30, barrels: 2, rateOfFireRpm: 1500, ammoCapacity: 400, muzzleVelocityMps: 900, damagePerHit: 1.7 }),
  'umbra-35': gun({ name: '25 mm 四管機炮', caliberMm: 25, barrels: 4, rateOfFireRpm: 2400, ammoCapacity: 480, muzzleVelocityMps: 1040, damagePerHit: 1.2 }),
  'borealis-7': gun({ name: '23 mm 雙管機炮', caliberMm: 23, barrels: 2, rateOfFireRpm: 2000, ammoCapacity: 420, muzzleVelocityMps: 980, damagePerHit: 1.1 }),
  'bastion-99': gun({ name: '30 mm 雙管機炮', caliberMm: 30, barrels: 2, rateOfFireRpm: 1500, ammoCapacity: 520, muzzleVelocityMps: 900, damagePerHit: 1.7 }),
  'accipiter-16': gun({ name: '20 mm 六管旋轉機炮', caliberMm: 20, barrels: 6, rateOfFireRpm: 3000, ammoCapacity: 511, muzzleVelocityMps: 1036, dispersionMrad: 5, damagePerHit: 1 }),
  'revenant-3': gun({ name: '20 mm 六管旋轉機炮', caliberMm: 20, barrels: 6, rateOfFireRpm: 3000, ammoCapacity: 511, muzzleVelocityMps: 1036, dispersionMrad: 5, damagePerHit: 1 }),
  // Brontide-97: 30 mm seven-barrel rotary, very high rate, deep magazine.
  'brontide-97': gun({
    name: '30 mm 七管旋轉機炮', caliberMm: 30, barrels: 7, rateOfFireRpm: 3900,
    ammoCapacity: 1174, muzzleVelocityMps: 1010, dispersionMrad: 6, damagePerHit: 1.8,
  }),
  'aquila-22': gun({ name: '20 mm 六管旋轉機炮', caliberMm: 20, barrels: 6, rateOfFireRpm: 3000, ammoCapacity: 480, muzzleVelocityMps: 1036, dispersionMrad: 4, damagePerHit: 1 }),
  'foehn-4': gun({ name: '27 mm 單管機炮', caliberMm: 27, rateOfFireRpm: 1700, ammoCapacity: 450, muzzleVelocityMps: 1025, damagePerHit: 1.3 }),
  'sirocco-8': gun({ name: '27 mm 單管機炮', caliberMm: 27, rateOfFireRpm: 2000, ammoCapacity: 400, muzzleVelocityMps: 1025, damagePerHit: 1.3 }),
  'pallas-s': gun({ name: '30 mm 單管機炮', caliberMm: 30, rateOfFireRpm: 900, ammoCapacity: 300, muzzleVelocityMps: 1100, dispersionMrad: 3, damagePerHit: 1.9 }),
  'vespa-18': gun({ name: '20 mm 六管旋轉機炮', caliberMm: 20, barrels: 6, rateOfFireRpm: 3000, ammoCapacity: 578, muzzleVelocityMps: 1036, dispersionMrad: 5, damagePerHit: 1 }),
  'noctua-12': gun({ name: '23 mm 雙管機炮', caliberMm: 23, barrels: 2, rateOfFireRpm: 1600, ammoCapacity: 360, muzzleVelocityMps: 980, damagePerHit: 1.1 }),
  // Helios Keep-37: five 70 mm guns firing together, slow but devastating.
  'helios-keep-37': gun({
    name: '70 mm 五挺同步機炮', caliberMm: 70, barrels: 5, rateOfFireRpm: 120,
    roundsPerTrigger: 5, ammoCapacity: 500, muzzleVelocityMps: 850,
    dispersionMrad: 7, damagePerHit: 3.2, projectileLifeSeconds: 4,
  }),
};

export const DEFAULT_CANNON: CannonDefinition = gun({
  name: '20 mm 機炮', caliberMm: 20, rateOfFireRpm: 750, ammoCapacity: 600,
  muzzleVelocityMps: 1000, damagePerHit: 1,
});

export function getCannonDefinition(aircraftKey: string): CannonDefinition {
  return CANNON_CATALOG[resolveAircraftKey(aircraftKey)] ?? DEFAULT_CANNON;
}

/** Seconds between trigger events at the gun's cyclic rate. */
export function cannonTriggerIntervalSeconds(definition: CannonDefinition): number {
  return 60 / Math.max(1, definition.rateOfFireRpm);
}

/** Damage of one full trigger event if every projectile hits. */
export function cannonVolleyDamage(definition: CannonDefinition): number {
  return definition.damagePerHit * definition.roundsPerTrigger;
}
