/**
 * Framing / lighting constants for the encyclopedia thumbnail wall and the
 * detail model viewer.
 *
 * Real-device feedback: thumbnails and the detail model read as "small and
 * dark". The models are normalised to a ~6.4-unit longest axis, but the old
 * cameras sat ~10.5 units away with ACES exposure 1.15 over a near-black
 * background, so a flat airframe filled barely half the frame height and
 * dark liveries merged into the backdrop. These values pull the cameras in
 * (~25% larger on screen) and lift exposure / fill light; the background is
 * a touch lighter so silhouettes separate from it.
 */

/** Detail viewer: initial orbit distance on a wide (landscape) canvas. */
export const DETAIL_BASE_DISTANCE = 8.4;
/** Detail viewer: closest user zoom (unchanged from the original clamp). */
export const DETAIL_MIN_DISTANCE = 5.5;
export const DETAIL_MAX_DISTANCE = 20;
export const DETAIL_EXPOSURE = 1.42;
export const DETAIL_BACKGROUND = 0x0e2019;

/** Thumbnail camera position; distance ~8.5 (was ~10.6). */
export const THUMB_CAMERA_POSITION: readonly [number, number, number] = [5.1, 2.9, 6.1];
export const THUMB_EXPOSURE = 1.5;
export const THUMB_BACKGROUND = 0x142a21;
/** Normalised longest axis for thumbnails (was 6.6 aircraft / 6.2 other). */
export const THUMB_TARGET_AIRCRAFT = 6.9;
export const THUMB_TARGET_OTHER = 6.7;

/** Shared viewer lighting (detail + thumbnail scenes). */
export const VIEWER_LIGHTING = {
  hemisphereSky: 0xd8f7e4,
  hemisphereGround: 0x24333a,
  hemisphereIntensity: 2.7,
  keyIntensity: 3.9,
  fillIntensity: 1.25,
  rimIntensity: 42,
} as const;

/**
 * Initial detail distance for a canvas aspect ratio. Wide canvases get the
 * close base distance; narrow (portrait) canvases pull back just enough
 * that the normalised model's projected width (~6.6 units at fov 38°) is
 * not clipped, while still sitting closer than the old fixed 10.5.
 */
export function encyclopediaDetailDistance(aspect: number): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1.6;
  const fitWidth = 9.8 / safeAspect;
  return Math.min(13, Math.max(DETAIL_BASE_DISTANCE, fitWidth));
}
