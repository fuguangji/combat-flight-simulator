import { clamp, damp } from '../core/math';

/** Radians of head rotation per pixel of mouse movement. */
export const LOOK_SENSITIVITY = 0.0022;

/**
 * Head orientation relative to the airframe (yaw + = look right, pitch + = look up).
 * It only moves the camera; the flight controls still act on the nose, never on the view.
 */
/** Highest/lowest head pitch (just short of vertical). */
export const PITCH_LIMIT = 1.45;

function wrapPi(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

export class FreeLook {
  yaw = 0;
  pitch = 0;
  /** When true the view eases back to straight ahead only after an explicit recenter command. */
  recentering = false;

  /** Mouse movement in pixels. Cancels any recentering in progress. */
  move(dx: number, dy: number, sensitivity = LOOK_SENSITIVITY): void {
    this.recentering = false;
    // Head limits keep drag intuitive regardless of aircraft attitude: pitch stops short of straight
    // up/down (where left/right would flip) and yaw wraps around so the pilot can look behind.
    this.yaw = wrapPi(this.yaw + dx * sensitivity);
    this.pitch = clamp(this.pitch - dy * sensitivity, -PITCH_LIMIT, PITCH_LIMIT);
  }

  /** Explicitly recenter only when requested by the pilot (C / recenter control). */
  recenter(): void {
    this.recentering = true;
  }

  /** Jump straight ahead (new flight). */
  reset(): void {
    this.yaw = 0;
    this.pitch = 0;
    this.recentering = false;
  }

  get active(): boolean {
    return Math.abs(this.yaw) > 1e-4 || Math.abs(this.pitch) > 1e-4;
  }

  update(dtSeconds: number): void {
    if (!this.recentering) return;
    const k = damp(9, clamp(dtSeconds, 0, 0.1));
    this.yaw -= this.yaw * k;
    this.pitch -= this.pitch * k;
    if (Math.abs(this.yaw) < 1e-3 && Math.abs(this.pitch) < 1e-3) {
      this.yaw = 0;
      this.pitch = 0;
      this.recentering = false;
    }
  }
}
