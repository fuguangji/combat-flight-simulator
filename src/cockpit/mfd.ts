import * as THREE from 'three';
import { quatRotate } from '../core/math';
import type { AircraftSnapshot } from '../physics/stateLayout';
import type { CameraState } from '../rendering/Renderer';
import type { Renderer } from '../rendering/Renderer';
import type { AircraftDefinition } from '../aircraft/registry';
import { layoutFor } from './layout';
import { isGameKeyEvent } from '../ui/input';
import { POD_STATE_EVENT, type PodStateEventDetail, type PodUnitSnapshot } from '../aircraft/podSystems';
import {
  DISPLAY_SETTINGS_EVENT, displaySettingsFromEvent, isMfdZoomKey,
  loadDisplaySettings, nextMfdZoomOpen, type DisplaySettings,
} from './displaySettings';

/**
 * MFD 畫布：實體解析度 1024×640，繪圖座標維持邏輯 512×320（ctx.scale 2），
 * 點擊命中換算不變。字級以邏輯 px 計並乘上 displaySettings.fontScale
 * （預設 1.2），內文等效約 22px，關鍵數字更大更粗。玻璃實體尺寸亦在
 * layout.ts 放大（0.405×0.285 m），三者疊加改善實玩可讀性。
 */
export const MFD_CANVAS_WIDTH = 1024;
export const MFD_CANVAS_HEIGHT = 640;
export const MFD_LOGICAL_WIDTH = 512;
export const MFD_LOGICAL_HEIGHT = 320;
export const MFD_RENDER_SCALE = MFD_CANVAS_WIDTH / MFD_LOGICAL_WIDTH;
/** 邏輯字級（未乘 fontScale）；body 為內文下限。 */
export const MFD_FONT = {
  title: 28, subtitle: 17, button: 18, body: 18, label: 16, value: 27, small: 16,
} as const;
/** 高對比配色：前景接近白綠、底色微提亮（感知亮度），次要文字不再用暗綠。 */
export const MFD_COLORS = {
  background: '#04180f', backgroundTop: '#123626',
  primary: '#d8ffe4', value: '#ffffff', secondary: '#b5e6c3', label: '#a8d8b6',
  accent: '#ffd28a', warn: '#ffab94',
} as const;

type LeftMode = 'MAP' | 'POD';
type RightMode = 'RADAR' | 'FLIGHT' | 'STORES' | 'ILS' | 'SYS';

/** MFD page ids shared with the physical bezel soft keys ('cfs:mfd-page'). */
export type MfdPage = 'map' | 'pod' | 'radar' | 'flight' | 'stores' | 'ils' | 'sys';

/**
 * Keyboard → MFD page. Note the crossed legacy letters: V (nav panel) shows
 * the left-MFD map page and M (map panel) shows the left-MFD pod page; B is
 * the right-MFD radar page. Digits 1-7 are the direct page keys. Tutorial,
 * settings and help copy must describe this mapping, not the intuitive one
 * (regression-tested against keymap.ts).
 */
export const MFD_KEY_PAGES: Readonly<Record<string, MfdPage>> = {
  Digit1: 'map', KeyV: 'map', Digit2: 'pod', KeyM: 'pod',
  Digit3: 'radar', KeyB: 'radar', Digit4: 'flight',
  Digit5: 'stores', Digit6: 'ils', Digit7: 'sys',
};
export const MFD_RIGHT_PAGES: readonly MfdPage[] = ['radar', 'flight', 'stores', 'ils', 'sys'];

type FlightEventDetail = { snapshot?: AircraftSnapshot; heading?: number };

/** Cockpit-mounted displays. The pod feed is a low-resolution pass on the primary renderer. */
export class CockpitMfd {
  readonly group = new THREE.Group();
  private readonly leftCanvas = document.createElement('canvas');
  private readonly rightCanvas = document.createElement('canvas');
  private readonly leftContext: CanvasRenderingContext2D;
  private readonly rightContext: CanvasRenderingContext2D;
  private readonly leftTexture: THREE.CanvasTexture;
  private readonly rightTexture: THREE.CanvasTexture;
  private leftScreen!: THREE.Mesh;
  private rightScreen!: THREE.Mesh;
  private leftHousing!: THREE.Group;
  private rightHousing!: THREE.Group;
  private leftMode: LeftMode = 'MAP';
  private rightMode: RightMode = 'RADAR';
  private snapshot: AircraftSnapshot | null = null;
  private heading = 0;
  private landing: { site?: { name?: string }; headingError?: number; course?: number; phase?: string; distanceToThreshold?: number; distanceAlong?: number; targetAltitude?: number; speed?: number; verticalSpeed?: number; lateralError?: number; glideError?: number; ils?: { locDots: number; gsDots: number; phase: string; stable: boolean; advice: string; decisionHeightM?: number } } | null = null;
  private lock: { phase?: string; quality?: number; rangeM?: number; closureMps?: number; targetId?: string | null } | null = null;
  private lastDraw = -Infinity;
  private sensorSweep = 0;
  private disposed = false;
  private podCanvas = document.createElement('canvas');
  private worldRenderer: Renderer | null = null;
  private podOffset: [number, number, number] = [0, -0.45, 0];
  private podBaseFov = 58 * Math.PI / 180;
  private podFov = this.podBaseFov;
  private annotations: Array<{ id: string; x: number; y: number; label?: string; type?: string }> = [];
  private podRenderPending = false;
  /** Latest 'cfs:pod-state' detail (podSystems snapshot); null = passive only. */
  private podState: PodStateEventDetail | null = null;
  private podFrame: ImageData | null = null;
  /** 顯示設定（MFD 亮度/字級），事件即時套用。 */
  private displaySettings: DisplaySettings = loadDisplaySettings();
  /** 放大檢視 overlay（KeyL 切換）：複製兩面 MFD 畫布放大顯示，非懸浮內裝。 */
  private zoomOpen = false;
  private zoomOverlay: HTMLDivElement | null = null;
  private zoomLeftContext: CanvasRenderingContext2D | null = null;
  private zoomRightContext: CanvasRenderingContext2D | null = null;

  private readonly frame = (): void => {
    if (this.disposed) return;
    const now = performance.now();
    if (now - this.lastDraw < 100) return;
    this.lastDraw = now;
    for (const ctx of [this.leftContext, this.rightContext]) {
      ctx.setTransform(MFD_RENDER_SCALE, 0, 0, MFD_RENDER_SCALE, 0, 0);
    }
    this.drawLeft();
    this.drawRight(now);
    this.leftTexture.needsUpdate = true;
    this.rightTexture.needsUpdate = true;
    if (this.zoomOpen) {
      this.zoomLeftContext?.drawImage(this.leftCanvas, 0, 0);
      this.zoomRightContext?.drawImage(this.rightCanvas, 0, 0);
    }
  };

  constructor() {
    this.group.name = 'cockpit-multifunction-displays';
    this.group.userData.cockpitAnchor = 'dashboard';
    this.leftCanvas.width = this.rightCanvas.width = MFD_CANVAS_WIDTH;
    this.leftCanvas.height = this.rightCanvas.height = MFD_CANVAS_HEIGHT;
    this.podCanvas.width = 256;
    this.podCanvas.height = 160;
    const left = this.leftCanvas.getContext('2d');
    const right = this.rightCanvas.getContext('2d');
    if (!left || !right) throw new Error('無法建立 3D 座艙多功能顯示器');
    this.leftContext = left;
    this.rightContext = right;
    this.leftTexture = new THREE.CanvasTexture(this.leftCanvas);
    this.rightTexture = new THREE.CanvasTexture(this.rightCanvas);
    this.leftTexture.colorSpace = this.rightTexture.colorSpace = THREE.SRGBColorSpace;
    this.leftTexture.anisotropy = this.rightTexture.anisotropy = 8; // 斜視面板時文字不糊
    this.leftScreen = this.addScreen('MFD-NAV', this.leftTexture, -0.42);
    this.rightScreen = this.addScreen('MFD-RADAR', this.rightTexture, 0.42);
    this.leftHousing = this.leftScreen.parent as THREE.Group;
    this.rightHousing = this.rightScreen.parent as THREE.Group;
    this.applyDisplaySettings(this.displaySettings);
    this.buildZoomOverlay();
    this.frame();
    window.addEventListener('cfs:flight-snapshot', this.onFlightSnapshot);
    window.addEventListener('cfs:landing-guidance', this.onLandingGuidance);
    window.addEventListener('cfs:autoland-state', this.onAutoland);
    window.addEventListener('cfs:radar-lock-state', this.onLockState);
    window.addEventListener('cfs:mfd-page', this.onMfdPage);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('cfs:flight-start', this.onFlightStart);
    window.addEventListener('cfs:pod-annotations', this.onPodAnnotations as EventListener);
    window.addEventListener('cfs:player-damage', this.onPlayerDamage);
    window.addEventListener(POD_STATE_EVENT, this.onPodState);
    window.addEventListener(DISPLAY_SETTINGS_EVENT, this.onDisplaySettings);
  }

  /** 字級：邏輯 px × 使用者字級倍率。 */
  private font(px: number, bold = false): string {
    return `${bold ? 'bold ' : ''}${(px * this.displaySettings.fontScale).toFixed(1)}px ui-monospace, monospace`;
  }

  /**
   * 長行文字：以 maxWidth 水平壓縮而非溢出畫布。字級上調後密集頁
   * （SYS/STORES/ILS 的中英混排長行）在 fontScale 預設 1.2 甚至上限
   * 1.4 都不會被右緣切掉；短行不受影響（未達 maxWidth 不壓縮）。
   */
  private fitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth = 468): void {
    ctx.fillText(text, x, y, maxWidth);
  }

  private onDisplaySettings = (event: Event): void => {
    this.applyDisplaySettings(displaySettingsFromEvent(event) ?? loadDisplaySettings());
    this.lastDraw = -Infinity;
    this.frame();
  };

  /** MFD 玻璃亮度（color scalar 可 >1）+ 字級即時套用。 */
  private applyDisplaySettings(settings: DisplaySettings): void {
    this.displaySettings = settings;
    for (const screen of [this.leftScreen, this.rightScreen]) {
      const material = screen.material as THREE.MeshBasicMaterial;
      material.color.setScalar(settings.mfdBrightness);
    }
  }

  get isZoomOpen(): boolean { return this.zoomOpen; }

  /** 切換/設定 MFD 放大檢視（KeyL）；開啟時立即重繪一幀填滿 overlay。 */
  toggleZoom(force?: boolean): boolean {
    this.zoomOpen = force ?? !this.zoomOpen;
    if (this.zoomOverlay) this.zoomOverlay.style.display = this.zoomOpen ? 'flex' : 'none';
    window.dispatchEvent(new CustomEvent('cfs:mfd-zoom', { detail: { open: this.zoomOpen } }));
    if (this.zoomOpen) {
      this.lastDraw = -Infinity;
      this.frame();
    }
    return this.zoomOpen;
  }

  /**
   * 放大檢視 overlay：把左右 MFD 畫布複製放大到畫面中央（顯示器放大檢視，
   * 不是懸浮 CSS 內裝；實體座艙與按鈕不變）。pointer-events none，
   * 不擋座艙點擊；再按 KeyL 關閉。
   */
  private buildZoomOverlay(): void {
    const overlay = document.createElement('div');
    overlay.className = 'mfd-zoom-overlay';
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '60', display: 'none',
      alignItems: 'center', justifyContent: 'center', gap: '18px',
      flexWrap: 'wrap', padding: '24px', boxSizing: 'border-box',
      background: 'rgba(2, 10, 7, 0.88)', pointerEvents: 'none',
    });
    const makePane = (label: string): CanvasRenderingContext2D | null => {
      const wrap = document.createElement('div');
      Object.assign(wrap.style, { display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center' });
      const caption = document.createElement('div');
      caption.textContent = label;
      Object.assign(caption.style, {
        color: MFD_COLORS.primary, font: 'bold 17px ui-monospace, monospace', letterSpacing: '0.08em',
      });
      const canvas = document.createElement('canvas');
      canvas.width = MFD_CANVAS_WIDTH;
      canvas.height = MFD_CANVAS_HEIGHT;
      Object.assign(canvas.style, {
        width: 'min(46vw, 880px)', height: 'auto', maxHeight: '78vh',
        border: '2px solid rgba(136,255,181,.55)', borderRadius: '10px',
        background: MFD_COLORS.background, boxShadow: '0 12px 48px rgba(0,0,0,.65)',
      });
      wrap.append(caption, canvas);
      overlay.append(wrap);
      return canvas.getContext('2d');
    };
    this.zoomLeftContext = makePane('MFD 左 LEFT');
    this.zoomRightContext = makePane('MFD 右 RIGHT');
    const hint = document.createElement('div');
    hint.textContent = '按 L 關閉放大檢視';
    Object.assign(hint.style, {
      position: 'absolute', bottom: '16px', left: '0', right: '0', textAlign: 'center',
      color: MFD_COLORS.secondary, font: '15px ui-monospace, monospace',
    });
    overlay.append(hint);
    document.body.append(overlay);
    this.zoomOverlay = overlay;
  }

  private addScreen(name: string, texture: THREE.CanvasTexture, lateral: number): THREE.Mesh {
    const housing = new THREE.Group();
    housing.name = name;
    housing.position.set(0.775, 0.50, lateral);
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.38, 0.26),
      new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide, toneMapped: false }),
    );
    glass.userData.cockpitMfd = true;
    glass.rotation.set(0, -Math.PI / 2, 0);
    glass.position.x = -0.031; // glass plane at layout x = 0.744
    housing.add(glass);
    this.group.add(housing);
    return glass;
  }

  /** Called by AircraftView after raycasting against the two actual 3D MFD glass planes. */
  handlePointer(raycaster: THREE.Raycaster): boolean {
    const hit = raycaster.intersectObjects([this.leftScreen, this.rightScreen], false)[0];
    if (!hit?.uv) return false;
    const x = hit.uv.x * 512;
    const y = (1 - hit.uv.y) * 320;
    if (hit.object === this.leftScreen) {
      if (y < 264) return false;
      this.setPage(x < 256 ? 'map' : 'pod');
      return true;
    }
    if (y >= 250 && y < 278) {
      const page = MFD_RIGHT_PAGES[Math.min(MFD_RIGHT_PAGES.length - 1, Math.floor(x / 512 * MFD_RIGHT_PAGES.length))];
      this.setPage(page);
      return true;
    }
    if (y >= 282) {
      // These are the existing integrated controls. The MFD only relocates their visible affordances.
      if (x < 170) document.querySelector<HTMLButtonElement>('#focus-state')?.click();
      else if (x < 342) document.querySelector<HTMLButtonElement>('[data-fire]')?.click();
      else document.querySelector<HTMLButtonElement>('[data-autopilot]')?.click();
      return true;
    }
    return false;
  }

  /** Crosshair tag text when aiming at a glass pane, else null. */
  describeHit(raycaster: THREE.Raycaster): string | null {
    const hit = raycaster.intersectObjects([this.leftScreen, this.rightScreen], false)[0];
    if (!hit) return null;
    return hit.object === this.leftScreen
      ? `MFD 左 · ${this.leftMode}`
      : `MFD 右 · ${this.rightMode}`;
  }

  private dispatchingPage = false;

  /** Switch page and tell the rest of the cockpit (tutorial, soft-key LEDs). */
  setPage(page: MfdPage): void {
    this.applyPage(page);
    this.dispatchingPage = true;
    window.dispatchEvent(new CustomEvent('cfs:mfd-page', { detail: { page } }));
    this.dispatchingPage = false;
    window.dispatchEvent(new Event('cfs:mfd-switch'));
    this.frame();
  }

  private applyPage(page: MfdPage): void {
    if (page === 'map') this.leftMode = 'MAP';
    else if (page === 'pod') this.leftMode = 'POD';
    else this.rightMode = page.toUpperCase() as RightMode;
  }

  private makePodCamera(): CameraState | null {
    const s = this.snapshot;
    if (!s) return null;
    const q = s.orientation;
    const offset = quatRotate(q, this.podOffset);
    const position = [s.position[0] + offset[0], s.position[1] + offset[1], s.position[2] + offset[2]] as [number, number, number];
    const forward = quatRotate(q, [0, -1, 0]);
    const up = quatRotate(q, [1, 0, 0]);
    const right = quatRotate(q, [0, 0, 1]);
    const normalize = (v: [number, number, number]): [number, number, number] => {
      const n = Math.hypot(...v) || 1;
      return [v[0] / n, v[1] / n, v[2] / n];
    };
    return { position, forward: normalize(forward), up: normalize(up), right: normalize(right), fovY: this.podFov };
  }

  setWorldRenderer(renderer: Renderer): void { this.worldRenderer = renderer; }
  setAircraft(definition: AircraftDefinition): void {
    this.podOffset = [...definition.podCamera.offset];
    this.podBaseFov = definition.podCamera.fovY;
    this.podFov = this.podBaseFov;
    const layout = layoutFor(definition.key);
    this.leftHousing.position.set(...layout.mfdLeft.center);
    this.rightHousing.position.set(...layout.mfdRight.center);
    const scaleX = layout.mfdGlass.width / 0.38;
    const scaleY = layout.mfdGlass.height / 0.26;
    this.leftScreen.scale.set(scaleX, scaleY, 1);
    this.rightScreen.scale.set(scaleX, scaleY, 1);
    this.frame();
  }
  isPodMode(): boolean { return this.leftMode === 'POD'; }
  isPodScreen(raycaster: THREE.Raycaster): boolean { const hit = raycaster.intersectObject(this.leftScreen, false)[0]; return this.leftMode === 'POD' && Boolean(hit?.uv && hit.uv.y > 0.175); }
  adjustPodZoom(scale: number): void { if (this.leftMode === 'POD' && Number.isFinite(scale) && scale > 0) { this.podFov = Math.max(25 * Math.PI / 180, Math.min(100 * Math.PI / 180, this.podFov / scale)); this.frame(); } }
  private onPodState = (event: Event): void => {
    const detail = (event as CustomEvent<PodStateEventDetail>).detail;
    // Defensive: a malformed payload must never break the displays; the
    // passive rendering below covers the no-event case.
    this.podState = detail && Array.isArray(detail.pods) ? detail : null;
    this.frame();
  };

  private targetingSnapshot(): PodUnitSnapshot | undefined {
    return this.podState?.pods.find((pod) => pod.kind === 'targeting');
  }

  private onPodAnnotations = (event: CustomEvent<Array<{ id: string; x: number; y: number; label?: string; type?: string }>>): void => { this.annotations = Array.isArray(event.detail) ? event.detail.filter((a) => Number.isFinite(a.x) && Number.isFinite(a.y)) : []; this.frame(); };

  private onFlightSnapshot = (event: Event): void => {
    const detail = (event as CustomEvent<FlightEventDetail>).detail;
    if (detail?.snapshot) this.snapshot = detail.snapshot;
    if (Number.isFinite(detail?.heading)) this.heading = detail.heading!;
    this.frame();
  };

  private damage: {
    fraction: number; tierLabel: string;
    effects: {
      thrustFactor: number; controlFactor: number; maxGFactor: number;
      radarRangeFactor: number; weaponFailureChance: number; fuelLeakKgMin: number;
      gearOk: boolean; autopilotOk: boolean; smokeLevel: number;
      subsystems: Array<{ label: string; health: number; status: string }>;
    };
  } | null = null;
  private onPlayerDamage = (event: Event): void => {
    const d = (event as CustomEvent<typeof this.damage>).detail;
    if (d?.effects) this.damage = d;
  };
  private autolandText = '';
  private autolandUntil = 0;
  private onAutoland = (event: Event): void => {
    const d = (event as CustomEvent<{ text?: string }>).detail;
    this.autolandText = d?.text ?? '';
    this.autolandUntil = performance.now() + 6000;
  };

  private onLockState = (event: Event): void => {
    this.lock = (event as CustomEvent<typeof this.lock>).detail;
    this.frame();
  };

  private onMfdPage = (event: Event): void => {
    if (this.dispatchingPage) return; // our own setPage already applied it
    const page = (event as CustomEvent<{ page?: string }>).detail?.page as MfdPage | undefined;
    if (!page || !['map', 'pod', ...MFD_RIGHT_PAGES].includes(page)) return;
    this.applyPage(page);
    window.dispatchEvent(new Event('cfs:mfd-switch'));
    this.frame();
  };

  private onLandingGuidance = (event: Event): void => {
    this.landing = (event as CustomEvent<typeof this.landing>).detail;
    if (this.landing) {
      const lateral = this.landing.lateralError ?? 0;
      const glide = this.landing.glideError ?? 0;
      this.annotations = [{ id: 'landing-reference', type: 'landing', label: 'APPROACH REF', x: 0.5 + Math.max(-0.42, Math.min(0.42, lateral / 120)), y: 0.5 + Math.max(-0.35, Math.min(0.35, glide / 100)) }];
    } else this.annotations = [];
    this.frame();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    // Shared game-key guard: form fields (incl. SELECT / contentEditable)
    // and browser/OS chords never switch MFD pages.
    if (event.repeat || !isGameKeyEvent(event)) return;
    if (isMfdZoomKey(event.code, event)) {
      this.toggleZoom(nextMfdZoomOpen(this.zoomOpen, event.code, event));
      return;
    }
    const page = MFD_KEY_PAGES[event.code];
    if (!page) return;
    this.setPage(page);
  };

  private onFlightStart = (): void => {
    this.snapshot = null;
    this.landing = null;
    this.podFrame = null;
    this.podState = null;
    this.leftMode = 'MAP';
    this.rightMode = 'RADAR';
    this.podFov = this.podBaseFov;
    this.frame();
  };

  private drawFrame(ctx: CanvasRenderingContext2D, title: string, subtitle: string): void {
    const w = MFD_LOGICAL_WIDTH, h = MFD_LOGICAL_HEIGHT;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = MFD_COLORS.background;
    ctx.fillRect(0, 0, w, h);
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, MFD_COLORS.backgroundTop);
    gradient.addColorStop(1, MFD_COLORS.background);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(136,255,181,.45)';
    ctx.lineWidth = 2;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.fillStyle = MFD_COLORS.primary;
    ctx.font = this.font(MFD_FONT.title, true);
    ctx.textAlign = 'left';
    ctx.fillText(title, 22, 38);
    ctx.fillStyle = MFD_COLORS.secondary;
    ctx.font = this.font(MFD_FONT.subtitle);
    ctx.textAlign = 'right';
    ctx.fillText(subtitle, w - 22, 38);
    ctx.strokeStyle = 'rgba(136,255,181,.4)';
    ctx.beginPath();
    ctx.moveTo(20, 52);
    ctx.lineTo(w - 20, 52);
    ctx.stroke();
  }

  private drawButton(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, label: string, active = false): void {
    ctx.fillStyle = active ? 'rgba(125,255,154,.25)' : 'rgba(125,255,154,.07)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = active ? MFD_COLORS.primary : 'rgba(136,255,181,.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.fillStyle = active ? MFD_COLORS.value : MFD_COLORS.secondary;
    ctx.font = this.font(MFD_FONT.button, true);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + w / 2, y + h / 2);
    ctx.textBaseline = 'alphabetic';
  }

  private drawLeftFooter(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = MFD_COLORS.background;
    ctx.fillRect(16, 264, 480, 44);
    this.drawButton(ctx, 20, 268, 232, 36, 'MAP', this.leftMode === 'MAP');
    this.drawButton(ctx, 260, 268, 232, 36, 'POD CAMERA', this.leftMode === 'POD');
  }

  private drawRightFooter(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = MFD_COLORS.background;
    ctx.fillRect(16, 248, 480, 64);
    const tabs: Array<[RightMode, string]> = [
      ['RADAR', 'RADAR'], ['FLIGHT', 'FLT'], ['STORES', 'STOR'], ['ILS', 'ILS'], ['SYS', 'SYS'],
    ];
    tabs.forEach(([mode, label], i) => {
      this.drawButton(ctx, 20 + i * 96, 250, 88, 26, label, this.rightMode === mode);
    });
    this.drawButton(ctx, 20, 282, 150, 26, 'LOCK');
    this.drawButton(ctx, 180, 282, 150, 26, 'FIRE');
    this.drawButton(ctx, 340, 282, 152, 26, 'AUTO');
  }

  private drawLeft(): void {
    const ctx = this.leftContext;
    this.drawFrame(ctx, this.leftMode === 'MAP' ? 'NAVIGATION' : 'POD CAMERA', this.leftMode === 'MAP' ? 'MAP / NORTH-UP' : 'LIVE WORLD VIEW');
    if (this.leftMode === 'MAP') {
      const source = document.querySelector<HTMLCanvasElement>('#navigation-display canvas');
      if (source) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(source, 22, 60, 468, 166);
      } else {
        ctx.fillStyle = MFD_COLORS.secondary;
        ctx.font = this.font(19);
        ctx.fillText('NAV DATA INITIALIZING', 28, 105);
      }
      const s = this.snapshot;
      ctx.fillStyle = MFD_COLORS.primary;
      ctx.font = this.font(20, true);
      ctx.textAlign = 'left';
      if (s) {
        const hdg = ((Math.round(this.heading * 180 / Math.PI) % 360) + 360) % 360;
        ctx.fillText(`OWN ${Math.round(s.position[0])} / ${Math.round(s.position[2])}`, 24, 252);
        ctx.textAlign = 'right';
        ctx.fillText(`HDG ${String(hdg).padStart(3, '0')}°`, 488, 252);
      } else ctx.fillText('WAITING FOR FLIGHT DATA', 24, 252);
      const wp = document.querySelector('#nav-waypoint')?.textContent;
      if (wp) {
        ctx.fillStyle = MFD_COLORS.accent;
        ctx.font = this.font(MFD_FONT.small, true);
        ctx.textAlign = 'left';
        this.fitText(ctx, wp.slice(0, 44), 24, 234, 464);
      }
    } else if (this.snapshot && this.worldRenderer?.renderToImageData) {
      if (this.podFrame) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.podCanvas, 22, 60, 468, 166);
        this.drawPodAnnotations(ctx);
      }
      const camera = this.makePodCamera();
      if (camera && !this.podRenderPending) {
        this.podRenderPending = true;
        const rendered = this.worldRenderer.renderToImageData(camera, 256, 160);
        void Promise.resolve(rendered).then((frame) => {
          this.podRenderPending = false;
          if (this.disposed || this.leftMode !== 'POD') return;
          const pixels = frame.data;
          for (let i = 0; i < pixels.length; i += 4) { const y = Math.round(pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722); pixels[i] = pixels[i + 1] = pixels[i + 2] = y; }
          this.podFrame = frame;
          this.podCanvas.getContext('2d')?.putImageData(frame, 0, 0);
          this.frame();
        }).catch(() => { this.podRenderPending = false; });
      }
      this.drawPodStatus(ctx);
    } else {
      ctx.fillStyle = MFD_COLORS.secondary;
      ctx.font = this.font(19);
      ctx.textAlign = 'center';
      ctx.fillText(this.snapshot ? 'INITIALIZING POD VIDEO…' : 'WAITING FOR FLIGHT DATA', 256, 140);
      if (this.leftMode === 'POD' && !this.worldRenderer?.renderToImageData) ctx.fillText('POD FEED NOT AVAILABLE', 256, 168);
      if (this.leftMode === 'POD') this.drawPodStatus(ctx);
    }
    this.drawLeftFooter(ctx);
  }

  /**
   * Targeting-pod status strip over the POD feed: zoom, ground lock and
   * laser designation from 'cfs:pod-state'. Without the event it shows the
   * passive camera state (zoom derived from the live pod FOV) — no errors.
   */
  private drawPodStatus(ctx: CanvasRenderingContext2D): void {
    const targeting = this.targetingSnapshot();
    const fovZoom = this.podBaseFov / Math.max(0.05, this.podFov);
    const zoom = targeting?.zoom ?? Math.max(1, Math.round(fovZoom * 10) / 10);
    let line1: string;
    let line2: string;
    let laserHot = false;
    if (!this.podState) {
      line1 = `標定相機被動待命 PASSIVE · 縮放 ×${zoom}`;
      line2 = '地面鎖定 — · 雷射 —（主動狀態未啟用）';
    } else if (!targeting) {
      line1 = `未掛載標定莢艙 · 相機縮放 ×${zoom}`;
      line2 = '地面鎖定 — · 雷射 —';
    } else {
      const lockText = targeting.groundLock === 'locked'
        ? `鎖定 ${targeting.groundTargetId ?? ''}`
        : targeting.groundLock === 'searching' ? '搜尋中 SEARCHING'
          : targeting.groundLock === 'lost' ? '鎖定遺失 LOST' : '無鎖定';
      line1 = `標定 ×${zoom} · ${lockText} · ${targeting.modeLabel}`;
      laserHot = Boolean(targeting.laserDesignating);
      line2 = laserHot
        ? '雷射照射中 LASER ON（半主動導引維持中）'
        : targeting.laserBreakLabel
          ? `雷射中斷：${targeting.laserBreakLabel}`
          : '雷射關閉 LASER OFF';
      if (targeting.failed) line2 = '標定莢艙失效 FAILED';
      else if (targeting.cooldownLock) line2 = `過熱冷卻中 HEAT ${Math.round(targeting.heat01 * 100)}%`;
    }
    ctx.fillStyle = 'rgba(2,12,8,.88)';
    ctx.fillRect(18, 212, 476, 48);
    ctx.strokeStyle = laserHot ? 'rgba(255,125,117,.85)' : 'rgba(136,255,181,.5)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(18, 212, 476, 48);
    ctx.textAlign = 'left';
    ctx.font = this.font(MFD_FONT.body, true);
    ctx.fillStyle = MFD_COLORS.primary;
    this.fitText(ctx, line1.slice(0, 40), 26, 233, 460);
    ctx.fillStyle = laserHot ? MFD_COLORS.warn : MFD_COLORS.secondary;
    this.fitText(ctx, line2.slice(0, 40), 26, 254, 460);
  }

  private drawPodAnnotations(ctx: CanvasRenderingContext2D): void { ctx.save(); for (const a of this.annotations) { const x = 22 + Math.max(0, Math.min(1, a.x)) * 468, y = 60 + Math.max(0, Math.min(1, a.y)) * 166; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(x - 10, y); ctx.lineTo(x + 10, y); ctx.moveTo(x, y - 10); ctx.lineTo(x, y + 10); ctx.stroke(); if (a.label) { ctx.font = this.font(15, true); ctx.fillText(a.label, x + 10, y - 8); } } ctx.restore(); }

  private drawRight(now: number): void {
    const ctx = this.rightContext;
    if (this.rightMode === 'FLIGHT') this.drawFlightPage(ctx);
    else if (this.rightMode === 'STORES') this.drawStoresPage(ctx);
    else if (this.rightMode === 'ILS') this.drawIlsPage(ctx);
    else if (this.rightMode === 'SYS') this.drawSysPage(ctx);
    else this.drawRadarPage(ctx, now);
    this.drawRightFooter(ctx);
  }

  private drawFlightPage(ctx: CanvasRenderingContext2D): void {
    this.drawFrame(ctx, 'FLIGHT DATA', 'PRIMARY / SECONDARY');
    const s = this.snapshot;
    if (!s) {
      ctx.fillStyle = MFD_COLORS.secondary;
      ctx.font = this.font(21);
      ctx.fillText('WAITING FOR TELEMETRY', 24, 105);
      return;
    }
    const hdg = ((Math.round(this.heading * 180 / Math.PI) % 360) + 360) % 360;
    const values: Array<[string, string]> = [
      ['ALTITUDE', `${Math.round(s.altitude).toLocaleString()} m`],
      ['AIRSPEED', `${Math.round(s.airspeed * 1.943844)} kt`],
      ['MACH', s.mach.toFixed(2)],
      ['HEADING', `${String(hdg).padStart(3, '0')}°`],
      ['VERTICAL SPEED', `${s.velocity[1] >= 0 ? '+' : ''}${s.velocity[1].toFixed(1)} m/s`],
      ['LOAD FACTOR', `${s.loadFactor.toFixed(1)} G`],
      ['FUEL', `${Math.round(s.fuel).toLocaleString()} kg`],
      ['ENGINE POWER', `${Math.round(s.power * 100)} %`],
    ];
    values.forEach(([label, value], index) => {
      const col = index % 2, row = Math.floor(index / 2);
      const x = 26 + col * 236, y = 80 + row * 41;
      ctx.fillStyle = MFD_COLORS.label;
      ctx.font = this.font(MFD_FONT.label, true);
      ctx.textAlign = 'left';
      ctx.fillText(label, x, y);
      ctx.fillStyle = MFD_COLORS.value;
      ctx.font = this.font(MFD_FONT.value, true);
      this.fitText(ctx, value, x, y + 27, 228);
    });
    ctx.fillStyle = s.stallWarning ? MFD_COLORS.accent : MFD_COLORS.primary;
    ctx.font = this.font(17, true);
    ctx.textAlign = 'left';
    ctx.fillText(s.stallWarning ? 'STALL WARNING' : s.afterburner ? 'ENGINE BOOST' : 'FLIGHT NORMAL', 26, 246);
    if (this.landing?.ils) {
      const ils = this.landing.ils;
      ctx.textAlign = 'right';
      ctx.fillStyle = ils.stable ? '#8dffb8' : '#ffc56b';
      ctx.font = this.font(MFD_FONT.small, true);
      this.fitText(ctx, `ILS ${ils.phase.toUpperCase()} LOC ${ils.locDots.toFixed(1)}◆ G/S ${ils.gsDots.toFixed(1)}◆ · ${(((this.landing.distanceAlong ?? this.landing.distanceToThreshold) ?? 0) / 1000).toFixed(1)} KM`, 488, 246, 462);
    } else if (this.autolandText && performance.now() < this.autolandUntil) {
      ctx.textAlign = 'right';
      ctx.fillStyle = this.autolandText.includes('LOCKED') || this.autolandText.includes('未') ? '#ff9a7a' : '#8dffb8';
      ctx.font = this.font(MFD_FONT.small, true);
      this.fitText(ctx, this.autolandText.slice(0, 40), 488, 246, 462);
    }
  }

  private textOf(selector: string): string {
    return document.querySelector(selector)?.textContent?.trim() ?? '';
  }

  private drawLines(ctx: CanvasRenderingContext2D, lines: Array<[string, string]>, top = 78): void {
    lines.forEach(([label, value], index) => {
      const y = top + index * 34;
      ctx.fillStyle = MFD_COLORS.label;
      ctx.font = this.font(MFD_FONT.label, true);
      ctx.textAlign = 'left';
      ctx.fillText(label, 26, y);
      ctx.fillStyle = MFD_COLORS.value;
      ctx.font = this.font(20, true);
      this.fitText(ctx, value.slice(0, 38), 26, y + 21);
    });
  }

  /** Weapon / loadout page + per-pod active-mode status (cfs:pod-state). */
  private drawStoresPage(ctx: CanvasRenderingContext2D): void {
    this.drawFrame(ctx, 'STORES', 'WEAPON / LOADOUT / PODS');
    const readout = this.textOf('#dashboard-readout') || 'NO STORE DATA';
    const parts = readout.split('·').map((part) => part.trim()).filter(Boolean);
    const rows: Array<[string, string]> = [
      ['選定武器 STORE', [parts[0], ...parts.slice(1, 3)].filter(Boolean).join(' · ') || '—'],
      ['干擾 CM', parts.slice(3).join(' · ') || '—'],
      ['目標/鎖定 TGT', `${this.textOf('#contact-name') || '—'} · ${this.textOf('#lock-readout') || '—'}`],
    ];
    ctx.textAlign = 'left';
    rows.forEach(([label, value], i) => {
      const y = 78 + i * 25;
      ctx.fillStyle = MFD_COLORS.label;
      ctx.font = this.font(MFD_FONT.label, true);
      ctx.fillText(label, 26, y);
      ctx.fillStyle = MFD_COLORS.value;
      ctx.font = this.font(MFD_FONT.body, true);
      this.fitText(ctx, value.slice(0, 34), 186, y, 300);
    });
    // Pod section: mode / heat / power / tank fuel per unit. Without the
    // event, pods are simply at their passive baseline.
    ctx.fillStyle = MFD_COLORS.primary;
    ctx.font = this.font(17, true);
    const state = this.podState;
    this.fitText(ctx, state
      ? `莢艙 PODS · 電力 ${state.powerDrawKw.toFixed(0)}/${state.powerCapacityKw.toFixed(0)} kW${state.powerFactor < 1 ? ' 過載!' : ''} · 暴露 ${Math.round(state.exposureFactor * 100)}%`
      : '莢艙 PODS · 被動待命 PASSIVE（主動狀態未啟用）', 26, 158);
    if (!state || state.pods.length === 0) {
      ctx.fillStyle = MFD_COLORS.secondary;
      ctx.font = this.font(MFD_FONT.body);
      this.fitText(ctx, state ? '未掛載莢艙' : '電戰/標定/偵照/副油箱以被動效果運作', 26, 186);
      return;
    }
    state.pods.slice(0, state.message ? 3 : 4).forEach((pod, i) => {
      const y = 184 + i * 20;
      const heat = pod.kind === 'tank' ? '' : ` 熱${Math.round(pod.heat01 * 100)}%`;
      const power = pod.powerKw > 0 ? ` ${pod.powerKw.toFixed(0)}kW` : '';
      const tank = pod.kind === 'tank'
        ? (pod.jettisoned ? ' · 已拋棄' : ` · 燃油 ${Math.round(pod.tankFuelKg ?? 0)}/${Math.round(pod.tankCapacityKg ?? 0)} kg`)
        : '';
      const health = pod.failed ? ' · 失效' : pod.degraded ? ` · 效能衰減 ${Math.round(pod.health * 100)}%` : '';
      ctx.fillStyle = pod.failed ? '#ff7d75' : pod.cooldownLock ? '#ffc56b' : '#c9f5d8';
      ctx.font = this.font(MFD_FONT.body, true);
      this.fitText(ctx, `${pod.name.split(' ')[0]} ${pod.modeLabel}${heat}${power}${tank}${health}`.slice(0, 44), 26, y);
    });
    if (state.message) {
      ctx.fillStyle = MFD_COLORS.accent;
      ctx.font = this.font(MFD_FONT.small, true);
      this.fitText(ctx, state.message.slice(0, 46), 26, 184 + Math.min(3, state.pods.length) * 20);
    }
  }

  /** ILS / approach page from the landing-guidance event stream. */
  private drawIlsPage(ctx: CanvasRenderingContext2D): void {
    this.drawFrame(ctx, 'ILS APPROACH', 'BLIND LANDING');
    const g = this.landing;
    if (!g) {
      ctx.fillStyle = MFD_COLORS.accent;
      ctx.font = this.font(20, true);
      ctx.textAlign = 'left';
      ctx.fillText('ILS 未啟用 · 按 APP / ILS 鍵啟用進場', 26, 115);
      ctx.fillStyle = MFD_COLORS.secondary;
      ctx.font = this.font(MFD_FONT.body);
      ctx.fillText('PRESS APP OR ILS TO ENABLE APPROACH', 26, 148);
      return;
    }
    const ils = g.ils;
    this.drawLines(ctx, [
      ['SITE 場站', g.site?.name ?? this.textOf('#landing-site-name') ?? '—'],
      ['PHASE 階段', `${g.phase ?? '—'}${ils ? ` · ILS ${ils.phase.toUpperCase()} · DH ${ils.decisionHeightM ?? '—'}m` : ''}`],
      ['DISTANCE 距離', `${(((g.distanceAlong ?? g.distanceToThreshold) ?? 0) / 1000).toFixed(1)} km · THR ${((g.distanceToThreshold ?? 0) / 1000).toFixed(1)} km`],
      ['LOC / G/S 偏差', ils ? `LOC ${ils.locDots.toFixed(1)}◆ · G/S ${ils.gsDots.toFixed(1)}◆ · ${ils.stable ? 'STABLE 穩定' : 'UNSTABLE 未穩定'}` : '—'],
      ['ADVICE 建議', (ils?.advice ?? this.textOf('#landing-advice') ?? '—').slice(0, 44)],
    ], 78);
    if (this.autolandText && performance.now() < this.autolandUntil) {
      ctx.fillStyle = '#8dffb8';
      ctx.font = this.font(MFD_FONT.small, true);
      ctx.textAlign = 'left';
      this.fitText(ctx, this.autolandText.slice(0, 46), 26, 244);
    }
  }

  /** System status page: hull/subsystem damage + configuration state. */
  private drawSysPage(ctx: CanvasRenderingContext2D): void {
    this.drawFrame(ctx, 'SYSTEMS', 'HULL / SUBSYSTEMS');
    const s = this.snapshot;
    const dmg = this.damage;
    const fx = dmg?.effects;
    const hullPct = Math.round((dmg?.fraction ?? 1) * 100);
    // Hull bar
    ctx.textAlign = 'left';
    ctx.font = this.font(19, true);
    ctx.fillStyle = hullPct > 75 ? '#8dffb8' : hullPct > 50 ? '#ffc56b' : '#ff7d75';
    ctx.fillText(`機身 HULL ${hullPct}% ${dmg?.tierLabel ?? '完整 INTACT'}`, 26, 68);
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 2;
    ctx.strokeRect(26, 74, 300, 9);
    ctx.fillRect(26, 74, 300 * Math.max(0, Math.min(1, hullPct / 100)), 9);
    if (s && (s.structuralStress > 0.03 || s.structuralDamage > 0.01)) {
      ctx.fillStyle = s.structuralStress > 0.55 ? '#ff7d75' : '#ffc56b';
      ctx.font = this.font(MFD_FONT.small, true);
      this.fitText(ctx,
        `應力${Math.round(s.structuralStress * 100)}% 損傷${Math.round(s.structuralDamage * 100)}%`,
        340, 68, 150);
    }
    // Subsystem bars (two columns)
    const subs = fx?.subsystems ?? [];
    ctx.font = this.font(MFD_FONT.small, true);
    subs.forEach((sub, i) => {
      const x = 26 + (i % 2) * 238;
      const y = 106 + Math.floor(i / 2) * 27;
      ctx.fillStyle = sub.status === 'OK' ? '#8dffb8' : sub.status === 'DEGRADED' ? '#ffc56b' : '#ff7d75';
      ctx.fillText(`${sub.label} ${sub.status}`, x, y);
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y + 5, 200, 7);
      ctx.fillRect(x, y + 5, 200 * Math.max(0, Math.min(1, sub.health)), 7);
    });
    const range = document.querySelector<HTMLInputElement>('#lock-range')?.value;
    const sens = document.querySelector<HTMLInputElement>('#lock-sens')?.value;
    const perf = fx
      ? `推力 ${Math.round(fx.thrustFactor * 100)}% · 操縱 ${Math.round(fx.controlFactor * 100)}% · G上限 ${Math.round(fx.maxGFactor * 100)}% · 雷達 ${Math.round(fx.radarRangeFactor * 100)}%`
      : '推力 100% · 操縱 100% · G上限 100% · 雷達 100%';
    const faults = fx
      ? [
          fx.fuelLeakKgMin > 0 ? `燃油洩漏 ${fx.fuelLeakKgMin.toFixed(0)} kg/min` : '',
          fx.weaponFailureChance > 0 ? `武器故障率 ${Math.round(fx.weaponFailureChance * 100)}%` : '',
          !fx.gearOk ? '起落架失效' : '',
          !fx.autopilotOk ? '自動駕駛失效' : '',
          fx.smokeLevel >= 3 ? '起火 FIRE' : fx.smokeLevel >= 1 ? '冒煙 SMOKE' : '',
        ].filter(Boolean).join(' · ') || '無故障'
      : '無故障';
    // Pod summary (detail list lives on STORES): mode/heat/power/tank.
    const podState = this.podState;
    const podLine = !podState
      ? '莢艙 PODS 被動待命 PASSIVE'
      : podState.pods.length === 0
        ? '莢艙 PODS 未掛載'
        : `莢艙 ${podState.pods.map((pod) => pod.kind === 'tank'
            ? `${pod.name.split(' ')[0]}${pod.jettisoned ? '已拋棄' : `${Math.round(pod.tankFuelKg ?? 0)}kg`}`
            : `${pod.name.split(' ')[0]}:${pod.modeLabel} 熱${Math.round(pod.heat01 * 100)}%`).join(' · ')} · 電力 ${podState.powerDrawKw.toFixed(0)}/${podState.powerCapacityKw.toFixed(0)}kW`;
    ctx.font = this.font(MFD_FONT.small, true);
    ctx.fillStyle = podState?.pods.some((pod) => pod.failed || pod.cooldownLock) ? MFD_COLORS.accent : MFD_COLORS.primary;
    this.fitText(ctx, podLine.slice(0, 50), 26, 212);
    ctx.font = this.font(MFD_FONT.small, true);
    ctx.fillStyle = MFD_COLORS.value;
    this.fitText(ctx, `${perf} · ${faults}`.slice(0, 50), 26, 229);
    ctx.fillStyle = MFD_COLORS.primary;
    this.fitText(ctx,
      `ENG ${s ? Math.round(s.power * 100) : '—'}% · FUEL ${s ? Math.round(s.fuel).toLocaleString() : '—'} kg · GEAR ${document.body.dataset.gearDown === 'true' ? 'DOWN' : 'UP'} · AP ${document.body.dataset.autopilot === 'true' ? 'ON' : 'OFF'} · RADAR ${range ?? '—'}km/${sens ?? '—'}%`,
      26, 245);
  }

  private drawRadarPage(ctx: CanvasRenderingContext2D, now: number): void {
    this.drawFrame(ctx, 'RADAR', 'SITUATIONAL DISPLAY');
    const source = document.querySelector<HTMLCanvasElement>('#combat-radar');
    if (source) {
      // Reuse the already-running radar display; this is a presentation move, not a new sensor.
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(source, 146, 58, 220, 178);
    } else {
      const cx = 256, cy = 150, radius = 82;
      ctx.strokeStyle = 'rgba(136,255,181,.32)';
      ctx.lineWidth = 2;
      for (const scale of [1, 0.66, 0.33]) {
        ctx.beginPath(); ctx.arc(cx, cy, radius * scale, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy);
      ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius); ctx.stroke();
      this.sensorSweep = (now / 2600) % (Math.PI * 2);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.sensorSweep);
      const sweep = ctx.createLinearGradient(0, 0, radius, 0);
      sweep.addColorStop(0, 'rgba(125,255,154,.5)');
      sweep.addColorStop(1, 'rgba(125,255,154,0)');
      ctx.fillStyle = sweep;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, radius, -0.22, 0.22); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    const rangeKm = document.querySelector<HTMLInputElement>('#lock-range')?.value;
    const sensPct = document.querySelector<HTMLInputElement>('#lock-sens')?.value;
    if (rangeKm) {
      ctx.fillStyle = MFD_COLORS.secondary;
      ctx.font = this.font(MFD_FONT.small, true);
      ctx.textAlign = 'left';
      ctx.fillText(`RNG ${rangeKm} km · SENS ${sensPct ?? '—'}%`, 22, 70);
    }
    ctx.textAlign = 'center';
    if (this.lock?.targetId && this.lock.phase !== 'search') {
      ctx.fillStyle = this.lock.phase === 'locked' ? '#8dffb8' : '#ffc56b';
      ctx.font = this.font(16, true);
      this.fitText(ctx, `${this.lock.targetId} ${(this.lock.phase ?? '').toUpperCase()} ${Math.round((this.lock.quality ?? 0) * 100)}% · ${((this.lock.rangeM ?? 0) / 1000).toFixed(1)} KM · ${Math.round(this.lock.closureMps ?? 0)} m/s`, 256, 244);
    } else if (this.landing?.ils) {
      ctx.fillStyle = MFD_COLORS.accent;
      ctx.font = this.font(MFD_FONT.small, true);
      ctx.fillText(`ILS ${this.landing.ils.phase.toUpperCase()} LOC ${this.landing.ils.locDots.toFixed(1)}◆ G/S ${this.landing.ils.gsDots.toFixed(1)}◆`, 256, 244);
    } else {
      ctx.fillStyle = MFD_COLORS.primary;
      ctx.font = this.font(16, true);
      ctx.fillText('RADAR FEED LINKED', 256, 244);
    }
  }

  dispose(): void {
    this.disposed = true;
    window.removeEventListener('cfs:flight-snapshot', this.onFlightSnapshot);
    window.removeEventListener('cfs:landing-guidance', this.onLandingGuidance);
    window.removeEventListener('cfs:autoland-state', this.onAutoland);
    window.removeEventListener('cfs:radar-lock-state', this.onLockState);
    window.removeEventListener('cfs:mfd-page', this.onMfdPage);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('cfs:flight-start', this.onFlightStart);
    window.removeEventListener('cfs:pod-annotations', this.onPodAnnotations as EventListener);
    window.removeEventListener('cfs:player-damage', this.onPlayerDamage);
    window.removeEventListener(POD_STATE_EVENT, this.onPodState);
    window.removeEventListener(DISPLAY_SETTINGS_EVENT, this.onDisplaySettings);
    this.zoomOverlay?.remove();
    this.zoomOverlay = null;
    this.leftTexture.dispose();
    this.rightTexture.dispose();
    this.group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const material = mesh.material;
        if (Array.isArray(material)) material.forEach((item) => { (item as THREE.MeshBasicMaterial).map?.dispose(); item.dispose(); });
        else { (material as THREE.MeshBasicMaterial).map?.dispose(); material.dispose(); }
      }
    });
    this.group.removeFromParent();
  }
}
