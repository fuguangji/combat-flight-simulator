import { clamp } from '../core/math';

export interface TouchAxes {
  pitch: number; // +1 = stick back (nose up) = finger dragged down
  roll: number; // +1 = right
  yaw: number; // +1 = right rudder (unused on touch: roll coordinates the turn)
}

/** Which of the four direction buttons are held. */
export interface DpadState { up: boolean; down: boolean; left: boolean; right: boolean }

/**
 * Target control values for the held buttons. Same convention as the keyboard: ▼ = stick back =
 * nose up (+1 pitch), ▲ = nose down; ▶ = roll right (+1). Opposite buttons cancel out.
 */
export function dpadTarget(d: DpadState): { pitch: number; roll: number } {
  return { pitch: (d.down ? 1 : 0) - (d.up ? 1 : 0), roll: (d.right ? 1 : 0) - (d.left ? 1 : 0) };
}

/** Move `current` toward `target` at `rate` per second (so a tap is a nudge, a hold is a full input). */
export function rampAxis(current: number, target: number, dt: number, rate = 2.6, centre = 5): number {
  if (target === 0) {
    const step = centre * dt;
    return Math.abs(current) <= step ? 0 : current - Math.sign(current) * step;
  }
  return clamp(current + target * rate * dt, -1, 1);
}

/** Throttle slider: finger y within the track (top = 100 %). */
export function sliderValue(y: number, top: number, height: number): number {
  return clamp(1 - (y - top) / height, 0, 1);
}

export function isTouchDevice(search = location.search): boolean {
  const q = new URLSearchParams(search).get('touch');
  if (q === '1') return true;
  if (q === '0') return false;
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

/**
 * On-screen flight control stick for phones and tablets. Throttle and system controls are
 * operated through the physical 3D cockpit controls.
 */
export class TouchControls {
  readonly axes: TouchAxes = { pitch: 0, roll: 0, yaw: 0 };
  onThrottle: ((v: number) => void) | null = null;
  onManualInput: (() => void) | null = null;
  onPause: (() => void) | null = null;
  onRecenter: (() => void) | null = null;

  private readonly root: HTMLDivElement;
  private readonly held: DpadState = { up: false, down: false, left: false, right: false };
  private readonly throttleTrack: HTMLDivElement;
  private throttlePointer = -1;
  private throttleValue = 0.5;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'touch';
    this.root.hidden = true;
    this.root.innerHTML = `
      <div class="t-dpad" aria-label="方向鍵：俯仰與滾轉">
        <button type="button" class="t-btn t-up" data-dir="up" aria-label="機頭下壓">▲<small>壓</small></button>
        <button type="button" class="t-btn t-left" data-dir="left" aria-label="向左滾轉">◀<small>左滾</small></button>
        <button type="button" class="t-btn t-right" data-dir="right" aria-label="向右滾轉">▶<small>右滾</small></button>
        <button type="button" class="t-btn t-down" data-dir="down" aria-label="機頭拉起">▼<small>拉</small></button>
      </div>
      <div class="t-top">
        <button type="button" class="t-btn small" data-recenter aria-label="視角回正">⌖</button>
        <button type="button" class="t-btn small" data-pause aria-label="暫停">❚❚</button>
      </div>
      <div class="t-throttle" role="slider" aria-label="油門" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" tabindex="0">
        <span class="t-throttle-title">THR</span>
        <span class="t-ab"></span><span class="t-fill"></span><span class="t-handle"></span>
        <span class="t-throttle-value">50%</span>
      </div>
`;
    parent.appendChild(this.root);
    this.throttleTrack = this.root.querySelector<HTMLDivElement>('.t-throttle')!;
    const setThrottleFromPointer = (event: PointerEvent): void => {
      const rect = this.throttleTrack.getBoundingClientRect();
      this.throttleValue = sliderValue(event.clientY, rect.top, rect.height);
      this.setThrottle(this.throttleValue);
      this.onThrottle?.(this.throttleValue);
    };
    this.throttleTrack.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      this.throttlePointer = event.pointerId;
      this.throttleTrack.setPointerCapture(event.pointerId);
      setThrottleFromPointer(event);
    });
    this.throttleTrack.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.throttlePointer) return;
      event.preventDefault();
      setThrottleFromPointer(event);
    });
    const releaseThrottle = (event: PointerEvent): void => {
      if (event.pointerId === this.throttlePointer) this.throttlePointer = -1;
    };
    this.throttleTrack.addEventListener('pointerup', releaseThrottle);
    this.throttleTrack.addEventListener('pointercancel', releaseThrottle);
    this.throttleTrack.addEventListener('lostpointercapture', releaseThrottle);
    this.throttleTrack.addEventListener('keydown', (event) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      this.throttleValue = event.key === 'Home' ? 0 : event.key === 'End' ? 1
        : Math.max(0, Math.min(1, this.throttleValue + (event.key === 'ArrowUp' ? 0.05 : -0.05)));
      this.setThrottle(this.throttleValue);
      this.onThrottle?.(this.throttleValue);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-dir]').forEach((b) => {
      const dir = b.dataset.dir as keyof DpadState;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.onManualInput?.();
        b.setPointerCapture(e.pointerId);
        this.held[dir] = true;
        b.classList.add('on');
      });
      const up = (): void => {
        this.held[dir] = false;
        b.classList.remove('on');
      };
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);
    });

    this.root.querySelector('[data-pause]')?.addEventListener('click', () => this.onPause?.());
    this.root.querySelector('[data-recenter]')?.addEventListener('click', () => this.onRecenter?.());
    // Aircraft-system switches are physical 3D controls; this panel is for the flight axes/throttle.
  }

  /** Ease the control axes toward the held buttons; call once per frame while flying. */
  update(dt: number): void {
    const t = dpadTarget(this.held);
    this.axes.pitch = rampAxis(this.axes.pitch, t.pitch, dt);
    this.axes.roll = rampAxis(this.axes.roll, t.roll, dt);
  }

  /** Synchronize the floating throttle with the live aircraft throttle value. */
  setThrottle(value: number): void {
    this.throttleValue = clamp(value, 0, 1);
    const percent = Math.round(this.throttleValue * 100);
    this.throttleTrack.style.setProperty('--throttle-value', `${percent}%`);
    this.throttleTrack.setAttribute('aria-valuenow', String(percent));
    const label = this.throttleTrack.querySelector<HTMLElement>('.t-throttle-value');
    if (label) label.textContent = `${percent}%`;
  }

  /** Release every control (new flight, pause). */
  reset(): void {
    this.held.up = this.held.down = this.held.left = this.held.right = false;
    this.root.querySelectorAll('[data-dir]').forEach((b) => b.classList.remove('on'));
    this.axes.pitch = this.axes.roll = this.axes.yaw = 0;
  }

  show(on: boolean): void {
    this.root.hidden = !on;
    if (!on) this.reset();
  }
}
