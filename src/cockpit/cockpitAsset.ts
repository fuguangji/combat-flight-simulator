/**
 * D7 Blender cockpit asset contract — pure logic, no Three.js.
 *
 * The asset (public/models/cockpit.gltf, manifest kind 'cockpit') is
 * authored at true body scale with the origin on the aircraft body
 * origin, so it seats around the layout.ts eye point ([-0.72, 1.05, 0])
 * and the 31 physical buttons without either moving; loadBodyTemplate
 * only rotates it into body coordinates (+X forward / +Y up / +Z right).
 *
 * Inside the glTF the local node axes are X right / Y up / Z backward
 * (nose toward -Z), and hinge rotations below are expressed in that
 * local space, because the stick/throttle pivot nodes are children of
 * the rotated scene — setting node.rotation directly uses glTF axes.
 */

/**
 * Expected cockpit_* node names in the asset.  cockpit_stick and
 * cockpit_throttle are hinge pivots (grip geometry offset +Y from the
 * pivot); the rest are structural parts.  Only the two pivots are
 * driven by code — a missing structural node is a modelling gap, not a
 * runtime failure, so lookups stay defensive.
 */
export const COCKPIT_NODE_NAMES = [
  'cockpit_panel',
  'cockpit_glareshield',
  'cockpit_console_l',
  'cockpit_console_r',
  'cockpit_mfd_bezel_l',
  'cockpit_mfd_bezel_r',
  'cockpit_hud_glass',
  'cockpit_hud_projector',
  'cockpit_canopy_frame',
  'cockpit_seat_pan',
  'cockpit_seat_back',
  'cockpit_seat_headrest',
  'cockpit_stick',
  'cockpit_throttle',
  'cockpit_throttle_base',
] as const;

export type CockpitNodeName = (typeof COCKPIT_NODE_NAMES)[number];

/**
 * Procedural cockpit parts (modularAircraft cockpit-* parts, meshed as
 * `<part-id>:mesh`) that the Blender asset replaces.  Hidden only after
 * the asset loads successfully; on failure they stay as the cockpit.
 * Note the hyphen: Blender nodes are cockpit_* (underscore) and must
 * never match this.
 */
export function isProceduralCockpitMesh(name: string): boolean {
  // 'cockpit-floor', 'cockpit-floor:mesh', and the component-prefixed
  // variant 'component-cockpit-floor:mesh' all name procedural parts.
  return /^cockpit-/.test(name) || /^component-cockpit-[^:]*:mesh$/.test(name);
}

export interface CockpitRotation { x: number; y: number; z: number }

/** Full-deflection stick tilt, radians (~22 deg pitch, ~19 deg roll). */
export const STICK_MAX_PITCH_RAD = 0.38;
export const STICK_MAX_ROLL_RAD = 0.34;
/** Total throttle lever travel, radians (~40 deg, centred at 0.5). */
export const THROTTLE_TRAVEL_RAD = 0.7;

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : 0;

/**
 * Stick pivot rotation for pitch/roll stick inputs (-1..1, pitch
 * positive = pull, roll positive = right), in glTF local axes
 * (X right / Y up / Z backward, grip above the pivot at +Y):
 *
 * - Pull (pitch > 0): grip top must fall toward the pilot, i.e. +Z.
 *   Rotation about +X takes +Y toward +Z (right-hand rule:
 *   (0,1,0) -> (0,cos,sin)), so rotation.x = +pitch * max.
 * - Roll right (roll > 0): grip top must fall toward +X.  Rotation
 *   about +Z takes +Y toward -X ((0,1,0) -> (-sin,cos,0)), so the
 *   sign flips: rotation.z = -roll * max.
 */
export function stickRotation(pitch: number, roll: number): CockpitRotation {
  return {
    x: clamp(pitch, -1, 1) * STICK_MAX_PITCH_RAD,
    y: 0,
    z: 0 - clamp(roll, -1, 1) * STICK_MAX_ROLL_RAD, // 0- avoids -0
  };
}

/**
 * Throttle pivot rotation for throttle01 (0 = idle/aft, 1 = full/
 * forward), in glTF local axes.  The lever grip sits +Y above the
 * pivot; rotation about +X takes +Y toward +Z (aft, toward the pilot),
 * so aft (0) is a positive X rotation and full-forward (1) negative:
 * rotation.x = (0.5 - throttle01) * travel, centred at mid-throttle.
 */
export function throttleRotation(throttle01: number): CockpitRotation {
  return { x: (0.5 - clamp(throttle01, 0, 1)) * THROTTLE_TRAVEL_RAD, y: 0, z: 0 };
}
