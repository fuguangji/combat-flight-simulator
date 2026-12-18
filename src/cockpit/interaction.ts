/**
 * Pure interaction maths for the physical cockpit (no DOM / three.js), so the
 * pointer model can be unit-tested:
 * - unlocked mouse: raycast through the pointer's NDC;
 * - Pointer Lock:   raycast through the screen-centre crosshair NDC (0, 0) —
 *   clientX/clientY are frozen while locked and must never be used to aim;
 * - touch:          a short, nearly stationary press is a tap (activate);
 *   anything that travels further is a look-drag and must not activate.
 */

export interface Ndc { x: number; y: number }

/** Crosshair aim point used while Pointer Lock is engaged. */
export const CROSSHAIR_NDC: Ndc = { x: 0, y: 0 };

/** Client pixel coordinates -> normalised device coordinates for a host rect. */
export function ndcFromClient(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): Ndc | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  return {
    x: ((clientX - rect.left) / rect.width) * 2 - 1,
    y: -((clientY - rect.top) / rect.height) * 2 + 1,
  };
}

/**
 * Which NDC a pointer event should aim with. When Pointer Lock is engaged the
 * event's client coordinates no longer track the crosshair, so the centre is
 * the only correct answer; otherwise the pointer position is.
 */
export function aimNdc(
  pointerLocked: boolean,
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): Ndc | null {
  return pointerLocked ? { ...CROSSHAIR_NDC } : ndcFromClient(clientX, clientY, rect);
}

export interface TapSample {
  /** Total travel from press to release, in CSS pixels. */
  dx: number;
  dy: number;
  /** Press duration in milliseconds. */
  dtMs: number;
  pointerType: string;
}

/** Touch taps must be short and still; mouse clicks tolerate a little drift. */
export function isTap(sample: TapSample): boolean {
  const travel = Math.hypot(sample.dx, sample.dy);
  if (sample.pointerType === 'touch' || sample.pointerType === 'pen') {
    return travel <= 12 && sample.dtMs <= 450;
  }
  return travel <= 8 && sample.dtMs <= 800;
}

/** A press that has travelled past this many px is a drag, not a pending tap. */
export const DRAG_THRESHOLD_PX = 12;

export function isDrag(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > DRAG_THRESHOLD_PX;
}

/** Nearest hit wins; ties keep the earlier (higher-priority) entry. */
export function pickNearestHit<T extends { distance: number }>(hits: readonly T[]): T | null {
  let best: T | null = null;
  for (const hit of hits) {
    if (!Number.isFinite(hit.distance)) continue;
    if (!best || hit.distance < best.distance) best = hit;
  }
  return best;
}

/**
 * The stage requests Pointer Lock on `click`. A click that follows a cockpit
 * activation (same press) must be swallowed so operating a switch does not
 * also lock the pointer. Clicks land well within this window of pointerdown.
 */
export const CLICK_SUPPRESS_MS = 700;

export function shouldSuppressClick(lastInteractAt: number, now: number): boolean {
  return lastInteractAt > 0 && now - lastInteractAt <= CLICK_SUPPRESS_MS;
}

/** One detent step for a knob, clamped (or wrapped for heading-style knobs). */
export function knobStep(
  value: number,
  direction: 1 | -1,
  min: number,
  max: number,
  step: number,
  wrap = false,
): number {
  const next = value + direction * step;
  if (wrap) {
    const span = (Math.floor((max - min) / step) + 1) * step;
    return ((((next - min) % span) + span) % span) + min;
  }
  return Math.max(min, Math.min(max, next));
}

/**
 * Knob value while dragging vertically: `pxPerRange` pixels of upward travel
 * sweep the whole range, snapped to detents. Returns the snapped value.
 */
export function knobDragValue(
  startValue: number,
  startY: number,
  currentY: number,
  min: number,
  max: number,
  step: number,
  wrap = false,
  pxPerRange = 220,
): number {
  const raw = startValue + ((startY - currentY) / pxPerRange) * (max - min);
  const snapped = Math.round((raw - min) / step) * step + min;
  if (wrap) {
    const span = (Math.floor((max - min) / step) + 1) * step;
    return ((((snapped - min) % span) + span) % span) + min;
  }
  return Math.max(min, Math.min(max, snapped));
}
