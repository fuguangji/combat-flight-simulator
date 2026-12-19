import type { AircraftDefinition } from '../aircraft/registry';
import { quatRotate, radToDeg, type Quat } from '../core/math';
import { CRASH_BUILDING, LAND_DECK, type AircraftSnapshot } from '../physics/stateLayout';
import { activeWarnings } from '../physics/warnings';
import { attitudeFromQuat, bodyDirToView } from './camera';
import { BANK_MARKS, hudTopLayout, severity, tapeTicks, wrapDeg, type Severity } from './hudMath';
import type { LandingGuidance } from '../navigation/landingGuidance';
import { classifyViewport } from '../ui/viewport';
import type { LockState } from '../combat/radarLock';
import { helmetSightFor } from '../aircraft/traits';
import {
  HELMET_SIGHT_EVENT, angleBetweenDeg, lookDirectionBody,
  type HelmetSightEventDetail,
} from '../combat/helmetCannon';
import {
  DISPLAY_SETTINGS_EVENT, displaySettingsFromEvent, loadDisplaySettings,
} from './displaySettings';

const GREEN = '#7dff9a';
const WARN = '#ff5a4d';
const CAUTION = '#ffc233';
/** Dark outline under every stroke / glyph so the green stays legible over bright sky and snow. */
const HALO = 'rgba(0, 18, 6, 0.62)';
const MS_TO_KT = 1.943844;
const M_TO_FT = 3.28084;

/** Canvas-2D HUD: zero 3D draw calls. Drawn in CSS pixels; backing store is scaled by DPR. */
export class Hud {
  private readonly ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private dpr = 1;
  /** Touch layout: status block moves to the top-left so the on-screen controls stay clear. */
  compact = false;
  /** UI scale of the frame being drawn (used by the text / stroke helpers). */
  private u = 1;
  private landingGuidance: LandingGuidance | null = null;
  private lock: (LockState & { targetId?: string | null }) | null = null;
  /** Live helmet-sight fire solution (cfs:helmet-sight); optional enrichment. */
  private helmet: HelmetSightEventDetail | null = null;
  /** 使用者字級倍率（displaySettings.fontScale，預設 1.2）。 */
  private fontScale = loadDisplaySettings().fontScale;
  private autolandStatus = '';
  private autolandText = '';
  /** Hull integrity from the damage system (cfs:player-damage). */
  private hullFraction = 1;
  private hullTierLabel = '';
  /** Incoming missile picture (cfs:incoming-threats). */
  private threats: Array<{
    seeker: string; rangeM: number; timeToImpactSec: number | null;
    relativeBearingDeg: number | null; recommendedDecoy: string | null;
    recommendedAction: string | null; timingWindow: string;
    estimatedSeductionProbability: number | null;
  }> = [];

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    window.addEventListener('cfs:landing-guidance', (event) => {
      this.landingGuidance = (event as CustomEvent<LandingGuidance | null>).detail;
    });
    window.addEventListener('cfs:radar-lock-state', (event) => {
      this.lock = (event as CustomEvent<LockState & { targetId?: string | null }>).detail;
    });
    window.addEventListener('cfs:player-damage', (event) => {
      const d = (event as CustomEvent<{ fraction?: number; tierLabel?: string }>).detail;
      if (typeof d?.fraction === 'number') this.hullFraction = d.fraction;
      this.hullTierLabel = d?.tierLabel ?? '';
    });
    window.addEventListener('cfs:incoming-threats', (event) => {
      const d = (event as CustomEvent<{ threats?: Hud['threats'] }>).detail;
      this.threats = d?.threats ?? [];
    });
    window.addEventListener(HELMET_SIGHT_EVENT, (event) => {
      const d = (event as CustomEvent<HelmetSightEventDetail | null>).detail;
      this.helmet = d && typeof d.offBoresightDeg === 'number' ? d : null;
    });
    window.addEventListener(DISPLAY_SETTINGS_EVENT, (event) => {
      this.fontScale = (displaySettingsFromEvent(event) ?? loadDisplaySettings()).fontScale;
    });
    window.addEventListener('cfs:autoland-state', (event) => {
      const d = (event as CustomEvent<{ status?: string; text?: string }>).detail;
      this.autolandStatus = d?.status ?? '';
      this.autolandText = d?.text ?? '';
    });
  }

  private colour(sev: Severity): string {
    return sev === 2 ? WARN : sev === 1 ? CAUTION : GREEN;
  }

  /** HUD 字體：邏輯 px × 響應式 u × 使用者字級倍率。 */
  private font(px: number, bold = false, family = 'ui-monospace, Menlo, Consolas, monospace'): string {
    return `${bold ? 'bold ' : ''}${(px * this.u * this.fontScale).toFixed(1)}px ${family}`;
  }

  /** Stroke a path twice: a wider dark halo first, then the HUD colour on top. */
  private stroke(path: Path2D): void {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = HALO;
    ctx.lineWidth += 2.5 * this.u;
    ctx.stroke(path);
    ctx.restore();
    ctx.stroke(path);
  }

  /** Text with a dark outline (alignment / fill colour come from the context). */
  private text(s: string, x: number, y: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = HALO;
    ctx.lineWidth = 3 * this.u;
    ctx.lineJoin = 'round';
    ctx.strokeText(s, x, y);
    ctx.restore();
    ctx.fillText(s, x, y);
  }

  /**
   * Scrolling tape (speed on the left, altitude on the right). Ticks point to the screen edge, the
   * value box sits on the inner side, so the middle of the screen stays clear.
   */
  private tape(o: {
    x: number;
    cy: number;
    dir: -1 | 1;
    value: number;
    pxPerUnit: number;
    half: number;
    minor: number;
    major: number;
    boxText: string;
    sev: Severity;
    top: string;
    bottom: string;
  }): void {
    const { ctx, u } = this;
    const { x, cy, dir, half } = o;
    const path = new Path2D();
    path.moveTo(x, cy - half);
    path.lineTo(x, cy + half);
    const labels: [string, number][] = [];
    for (const t of tapeTicks(o.value, half / o.pxPerUnit, o.minor, o.major)) {
      const y = cy - (t.value - o.value) * o.pxPerUnit;
      if (Math.abs(y - cy) > half || (Math.abs(y - cy) < 16 * u && t.major)) continue; // keep the box area clean
      const len = (t.major ? 14 : 7) * u;
      path.moveTo(x, y);
      path.lineTo(x + dir * len, y);
      if (t.major && t.value >= 0) labels.push([String(Math.round(t.value)), y]);
    }
    this.stroke(path);
    ctx.textAlign = dir < 0 ? 'right' : 'left';
    for (const [label, y] of labels) this.text(label, x + dir * 20 * u, y);

    // value box + pointer
    const bw = 70 * u;
    const bh = 26 * u;
    const inner = x - dir * 8 * u; // box edge nearest the tape, offset towards the screen centre
    const bx = dir < 0 ? x + 8 * u : x - 8 * u - bw;
    const box = new Path2D();
    box.rect(bx, cy - bh / 2, bw, bh);
    const pointer = new Path2D();
    pointer.moveTo(x, cy);
    pointer.lineTo(inner, cy - 5 * u);
    pointer.lineTo(inner, cy + 5 * u);
    pointer.closePath();
    ctx.fillStyle = 'rgba(0, 18, 6, 0.55)';
    ctx.fillRect(bx, cy - bh / 2, bw, bh);
    ctx.strokeStyle = this.colour(o.sev);
    this.stroke(box);
    this.stroke(pointer);
    ctx.fillStyle = this.colour(o.sev);
    ctx.textAlign = 'center';
    this.text(o.boxText, bx + bw / 2, cy);
    ctx.fillStyle = GREEN;
    ctx.strokeStyle = GREEN;
    ctx.textAlign = dir < 0 ? 'right' : 'left';
    this.text(o.top, x + dir * 20 * u, cy - half - 12 * u);
    this.text(o.bottom, x + dir * 20 * u, cy + half + 14 * u);
  }

  private fit(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w !== this.w || h !== this.h || dpr !== this.dpr) {
      this.w = w;
      this.h = h;
      this.dpr = dpr;
      this.canvas.width = Math.max(1, Math.round(w * dpr));
      this.canvas.height = Math.max(1, Math.round(h * dpr));
    }
  }

  private drawLandingGuidance(cx: number, y: number, w: number): void {
    const guidance = this.landingGuidance;
    if (!guidance) return;
    const { ctx, u } = this;
    const ils = guidance.ils;
    const width = Math.min(w - 16 * u, 500 * u);
    const height = 72 * u;
    const x = cx - width / 2;
    const course = String((Math.round(guidance.course * 180 / Math.PI) + 360) % 360).padStart(3, '0');
    const goAround = ils.goAroundReasons.length > 0;
    ctx.save();
    ctx.fillStyle = 'rgba(0, 12, 8, 0.8)';
    ctx.fillRect(x, y, width, height);
    ctx.strokeStyle = goAround ? WARN : ils.stable ? GREEN : CAUTION;
    ctx.lineWidth = 1.2 * u;
    ctx.strokeRect(x, y, width, height);
    ctx.textAlign = 'center';
    ctx.font = this.font(12, true);
    ctx.fillStyle = goAround ? WARN : GREEN;
    const phaseLabel = ils.phase.toUpperCase();
    this.text(`${guidance.site.name.toUpperCase()} · ILS ${phaseLabel} · THR ${(guidance.distanceAlong / 1000).toFixed(1)} KM · DH ${ils.decisionHeightM}m`, cx, y + 13 * u);
    ctx.font = this.font(11, true);
    ctx.fillStyle = GREEN;
    this.text(`CRS ${course}°  LOC ${ils.locDots >= 0 ? '+' : ''}${ils.locDots.toFixed(1)}◆  G/S ${ils.gsDots >= 0 ? '+' : ''}${ils.gsDots.toFixed(1)}◆  ${Math.round(guidance.speed * MS_TO_KT)} KT  VS ${guidance.verticalSpeed.toFixed(1)}`, cx, y + 29 * u);
    // ILS needles: vertical bar = localizer (fly toward it), horizontal = glideslope.
    const nx = cx;
    const ny = y + 48 * u;
    const span = 52 * u;
    const dots = new Path2D();
    for (const d of [-2, -1, 1, 2]) {
      dots.moveTo(nx + (d / 2) * span, ny - 3 * u);
      dots.lineTo(nx + (d / 2) * span, ny + 3 * u);
      dots.moveTo(nx - 3 * u, ny + (d / 2) * span * 0.32);
      dots.lineTo(nx + 3 * u, ny + (d / 2) * span * 0.32);
    }
    dots.moveTo(nx - span, ny);
    dots.lineTo(nx + span, ny);
    dots.moveTo(nx, ny - span * 0.32);
    dots.lineTo(nx, ny + span * 0.32);
    ctx.strokeStyle = 'rgba(125,255,154,0.55)';
    ctx.lineWidth = 1 * u;
    ctx.stroke(dots);
    const locX = nx - (ils.locDots / 2) * span; // needle shows where the course is
    const gsY = ny + (ils.gsDots / 2) * span * 0.32;
    ctx.strokeStyle = Math.abs(ils.locDots) <= 1 ? GREEN : CAUTION;
    ctx.lineWidth = 2.4 * u;
    ctx.beginPath(); ctx.moveTo(locX, ny - 13 * u); ctx.lineTo(locX, ny + 13 * u); ctx.stroke();
    ctx.strokeStyle = Math.abs(ils.gsDots) <= 1 ? GREEN : CAUTION;
    ctx.beginPath(); ctx.moveTo(nx - 16 * u, gsY); ctx.lineTo(nx + 16 * u, gsY); ctx.stroke();
    ctx.fillStyle = goAround ? WARN : CAUTION;
    ctx.font = this.font(11, true);
    const status = this.autolandStatus === 'engaged' || this.autolandStatus === 'captured'
      ? `AUTOLAND ${this.autolandStatus.toUpperCase()} · ${ils.advice}`
      : this.autolandText && (this.autolandStatus === 'locked' || this.autolandStatus === 'go-around')
        ? this.autolandText
        : ils.advice;
    this.text(status, cx, y + height - 8 * u);
    ctx.restore();
  }

  /**
   * Helmet-sight (HMD/HMCS) symbol: a circle on the look direction (screen
   * centre) with the off-boresight angle against the envelope limit. Green
   * inside the envelope, amber near the limit, red outside (gun back on the
   * nose). Derived from the look angles + traits, so it works with no event
   * feed; a fresh cfs:helmet-sight picture adds the lead diamond, the actual
   * aim pip and the dispersion readout. Unsupported airframes get a grey
   * hint only while the head is turned.
   */
  private drawHelmetSight(
    cx: number, cy: number, def: AircraftDefinition,
    look: { yaw: number; pitch: number }, nowMs: number,
    toScreen: (v: [number, number, number]) => [number, number] | null,
  ): void {
    const { ctx, u } = this;
    const sight = helmetSightFor(def.key);
    const lookAway = Math.abs(look.yaw) > 0.035 || Math.abs(look.pitch) > 0.035;
    if (!sight) {
      if (lookAway) {
        ctx.save();
        ctx.textAlign = 'center';
        ctx.font = this.font(12);
        ctx.fillStyle = 'rgba(180, 190, 180, 0.75)';
        this.text('NO HMD · 無頭盔瞄準', cx, cy + 46 * u);
        ctx.restore();
      }
      return;
    }
    // Prefer the combat layer's picture when it is fresh and for this airframe.
    const ev = this.helmet;
    const fresh = !!ev
      && (ev.aircraftKey === undefined || ev.aircraftKey === def.key)
      && (ev.atMs === undefined || nowMs - ev.atMs < 300);
    const maxOff = sight.maxOffBoresightDeg;
    const off = fresh && ev ? ev.offBoresightDeg
      : angleBetweenDeg([1, 0, 0], lookDirectionBody(look.yaw, look.pitch));
    const inEnvelope = fresh && ev ? ev.inEnvelope : off <= maxOff;
    const nearLimit = inEnvelope && off > maxOff * 0.85;
    const colour = !inEnvelope ? WARN : nearLimit ? CAUTION : GREEN;

    ctx.save();
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = 1.6 * u;
    // Sight circle + ticks on the look direction (screen centre).
    const r = 24 * u;
    const p = new Path2D();
    p.arc(cx, cy, r, 0, Math.PI * 2);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      p.moveTo(cx + dx * (r - 6 * u), cy + dy * (r - 6 * u));
      p.lineTo(cx + dx * (r + 5 * u), cy + dy * (r + 5 * u));
    }
    p.moveTo(cx - 2.5 * u, cy);
    p.lineTo(cx + 2.5 * u, cy);
    p.moveTo(cx, cy - 2.5 * u);
    p.lineTo(cx, cy + 2.5 * u);
    this.stroke(p);
    // Off-boresight readout + envelope fraction bar under the circle.
    ctx.textAlign = 'center';
    ctx.font = this.font(13, true);
    const dispersion = fresh && ev?.dispersionMrad !== undefined
      ? ` · ${ev.dispersionMrad.toFixed(1)} mrad` : '';
    const state = !inEnvelope ? ' 超出包線' : fresh && ev?.hasTarget ? ' LEAD' : '';
    this.text(`HMD ${off.toFixed(0)}°/${maxOff.toFixed(0)}°${dispersion}${state}`, cx, cy + r + 16 * u);
    const bw = 84 * u;
    const frac = Math.min(1, Math.max(0, off / maxOff));
    ctx.lineWidth = 1 * u;
    ctx.strokeRect(cx - bw / 2, cy + r + 24 * u, bw, 4 * u);
    ctx.fillRect(cx - bw / 2, cy + r + 24 * u, bw * frac, 4 * u);
    // Lead diamond + actual aim pip from the combat layer, when provided.
    if (fresh && ev?.leadDirectionBody) {
      const at = toScreen(ev.leadDirectionBody);
      if (at) {
        const [lx, ly] = at;
        const d = 9 * u;
        const diamond = new Path2D();
        diamond.moveTo(lx, ly - d);
        diamond.lineTo(lx + d, ly);
        diamond.lineTo(lx, ly + d);
        diamond.lineTo(lx - d, ly);
        diamond.closePath();
        ctx.strokeStyle = inEnvelope ? GREEN : CAUTION;
        ctx.lineWidth = 1.6 * u;
        this.stroke(diamond);
      }
    }
    if (fresh && ev?.aimDirectionBody) {
      const at = toScreen(ev.aimDirectionBody);
      if (at) {
        const [ax, ay] = at;
        const d = 6 * u;
        const pip = new Path2D();
        pip.moveTo(ax - d, ay - d);
        pip.lineTo(ax + d, ay + d);
        pip.moveTo(ax + d, ay - d);
        pip.lineTo(ax - d, ay + d);
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.8 * u;
        this.stroke(pip);
      }
    }
    ctx.restore();
    ctx.strokeStyle = GREEN;
    ctx.fillStyle = GREEN;
  }

  /** Radar lock readout: phase, quality bar, range and closure (shared state). */
  private drawLockState(cx: number, y: number, barY: number): void {
    const lock = this.lock;
    if (!lock || lock.phase === 'search' || !lock.targetId) return;
    const { ctx, u } = this;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.font = this.font(13, true);
    ctx.fillStyle = lock.phase === 'locked' ? GREEN : lock.phase === 'lost' ? WARN : CAUTION;
    const closure = `${lock.closureMps >= 0 ? '+' : ''}${Math.round(lock.closureMps)} m/s`;
    this.text(`${lock.targetId} ${lock.phase.toUpperCase()} ${(lock.rangeM / 1000).toFixed(1)} KM · ${closure}`, cx, y);
    const bw = 110 * u;
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1 * u;
    ctx.strokeRect(cx - bw / 2, barY, bw, 4 * u);
    ctx.fillRect(cx - bw / 2, barY, bw * Math.max(0, Math.min(1, lock.quality)), 4 * u);
    ctx.restore();
  }

  /** `fovY` is the field of view actually used by the 3D camera (it varies with speed). */
  draw(s: AircraftSnapshot | null, def: AircraftDefinition, nowMs: number, fovY = def.fovY, look = { yaw: 0, pitch: 0 }): void {
    this.fit();
    const { ctx, w, h } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!s) return;

    if (s.crashed) this.drawCrashOverlay(s);

    const layout = classifyViewport(w, h);
    this.compact = this.compact || layout.compactHud;
    const u = layout.hudScale; // shared responsive scale (ui/viewport.ts)
    this.u = u;
    // Overspeed buffet shakes the whole symbology a touch (readability kept).
    const buffetShake = Math.min(1, Math.max(0, s.buffet)) * 2.2 * this.u;
    const cx = w / 2 + (buffetShake > 0.15 ? Math.sin(nowMs * 0.09) * buffetShake : 0);
    const cy = h / 2 + (buffetShake > 0.15 ? Math.cos(nowMs * 0.113) * buffetShake : 0);
    const att = attitudeFromQuat(s.orientation);
    const pxPerUnit = h / 2 / Math.tan(fovY / 2); // pixels per tan(angle)

    ctx.strokeStyle = GREEN;
    ctx.fillStyle = GREEN;
    ctx.lineWidth = 1.5 * u;
    ctx.lineJoin = 'round';
    ctx.font = this.font(15.5, true);
    ctx.textBaseline = 'middle';

    // The pitch ladder is only valid for a view straight ahead; while the head is turned the
    // aircraft-referenced symbols (boresight, flight path marker) move across the screen instead.
    const lookAway = Math.abs(look.yaw) > 0.035 || Math.abs(look.pitch) > 0.035;
    // body direction -> screen position (null when behind the view plane)
    const toScreen = (v: [number, number, number]): [number, number] | null => {
      const d = bodyDirToView(v, look.yaw, look.pitch);
      if (d[0] < 0.05) return null;
      return [cx + (d[2] / d[0]) * pxPerUnit, cy - (d[1] / d[0]) * pxPerUnit];
    };

    // Top-centre stack (heading tape / target label / threats / ILS
    // panel) laid out without overlap at any scale — see hudTopLayout.
    const topStack = hudTopLayout(u, this.fontScale, {
      lock: !s.crashed && !s.landed
        && !!this.lock && this.lock.phase !== 'search' && !!this.lock.targetId,
      threats: s.crashed || s.landed ? 0 : Math.min(2, this.threats.length),
      landing: !s.crashed && !s.landed && !!this.landingGuidance,
    });
    const tapeY = topStack.tapeY;
    const half = (layout.shortHeight ? 0.15 : this.compact ? 0.17 : 0.2) * h;

    // --- Pitch ladder (rotates with the world, clipped to a central window) + bank scale
    if (!lookAway) {
      const solid = new Path2D();
      const dashed = new Path2D();
      const marks: [string, number, number][] = [];
      for (let deg = -90; deg <= 90; deg += 5) {
        const rel = (deg * Math.PI) / 180 - att.pitch;
        if (Math.abs(rel) > 0.6) continue;
        const y = -Math.tan(rel) * pxPerUnit;
        const horizon = deg === 0;
        const major = deg % 10 === 0;
        const halfLen = (horizon ? 0.26 : major ? 0.09 : 0.05) * h;
        const gap = (horizon ? 0.05 : 0.03) * h;
        const path = deg < 0 ? dashed : solid;
        path.moveTo(-halfLen, y);
        path.lineTo(-gap, y);
        path.moveTo(gap, y);
        path.lineTo(halfLen, y);
        if (major && !horizon) marks.push([String(Math.abs(deg)), halfLen, y]);
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(cx - 0.3 * h, cy - 0.32 * h, 0.6 * h, 0.64 * h);
      ctx.clip();
      ctx.translate(cx, cy);
      ctx.rotate(-att.roll);
      this.stroke(solid);
      ctx.setLineDash([6 * u, 5 * u]);
      this.stroke(dashed);
      ctx.setLineDash([]);
      for (const [label, halfLen, y] of marks) {
        ctx.textAlign = 'right';
        this.text(label, -halfLen - 6 * u, y);
        ctx.textAlign = 'left';
        this.text(label, halfLen + 6 * u, y);
      }
      ctx.restore();

      // Bank scale: fixed graduations on the aircraft, pointer rides with the horizon.
      const R = (this.compact ? 0.3 : 0.35) * h;
      if (cy - R - 16 * u > topStack.bankClearY + 4 * u) {
        const scale = new Path2D();
        for (const mark of BANK_MARKS) {
          const a = (mark * Math.PI) / 180;
          const len = (mark === 0 || Math.abs(mark) === 30 || Math.abs(mark) === 60 ? 11 : 6) * u;
          scale.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
          scale.lineTo(cx + Math.sin(a) * (R + len), cy - Math.cos(a) * (R + len));
        }
        this.stroke(scale);
        const ptr = new Path2D();
        ptr.moveTo(0, -R + 2 * u);
        ptr.lineTo(-6 * u, -R + 12 * u);
        ptr.lineTo(6 * u, -R + 12 * u);
        ptr.closePath();
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-att.roll);
        this.stroke(ptr);
        ctx.restore();
      }
    }

    // --- Flight path marker: where the aircraft is actually going (differs from the nose by AoA / sideslip)
    const conj: Quat = [-s.orientation[0], -s.orientation[1], -s.orientation[2], s.orientation[3]];
    const vb = quatRotate(conj, s.velocity);
    const fpm = !s.crashed && vb[0] > 5 ? toScreen(vb) : null;
    if (fpm) {
      const [fx, fy] = fpm;
      if (Math.abs(fx - cx) < w && Math.abs(fy - cy) < h) {
        const p = new Path2D();
        p.arc(fx, fy, 7 * u, 0, Math.PI * 2);
        p.moveTo(fx - 17 * u, fy);
        p.lineTo(fx - 7 * u, fy);
        p.moveTo(fx + 7 * u, fy);
        p.lineTo(fx + 17 * u, fy);
        p.moveTo(fx, fy - 7 * u);
        p.lineTo(fx, fy - 15 * u);
        this.stroke(p);
      }
    }

    // --- Boresight (the nose direction; stays centred unless the head is turned)
    const bore = toScreen([1, 0, 0]);
    if (bore) {
      const [bx0, by0] = bore;
      const p = new Path2D();
      p.arc(bx0, by0, 5 * u, 0, Math.PI * 2);
      p.moveTo(bx0 - 18 * u, by0);
      p.lineTo(bx0 - 5 * u, by0);
      p.moveTo(bx0 + 5 * u, by0);
      p.lineTo(bx0 + 18 * u, by0);
      p.moveTo(bx0, by0 - 5 * u);
      p.lineTo(bx0, by0 - 14 * u);
      this.stroke(p);
    }
    if (lookAway) {
      ctx.textAlign = 'center';
      this.text(`LOOK ${radToDeg(look.yaw).toFixed(0)}° / ${radToDeg(look.pitch).toFixed(0)}°  ${this.compact ? '(放開回正)' : '(C = 回正)'}`, cx, h - 24 * u);
    }
    if (!s.crashed && !s.landed) this.drawHelmetSight(cx, cy, def, look, nowMs, toScreen);

    // --- Heading tape
    const hd = radToDeg(att.heading);
    const pxPerDeg = 5 * u;
    ctx.textAlign = 'center';
    const hdgTicks = new Path2D();
    for (let d = Math.floor((hd - 30) / 10) * 10; d <= hd + 30; d += 10) {
      const x = cx + (d - hd) * pxPerDeg;
      const n = wrapDeg(d);
      hdgTicks.moveTo(x, tapeY);
      hdgTicks.lineTo(x, tapeY + 8 * u);
      const label = n === 0 ? 'N' : n === 90 ? 'E' : n === 180 ? 'S' : n === 270 ? 'W' : String(n / 10).padStart(2, '0');
      this.text(label, x, topStack.headingLabelY);
    }
    // intermediate 5-degree ticks
    for (let d = Math.floor((hd - 30) / 10) * 10 + 5; d <= hd + 30; d += 10) {
      const x = cx + (d - hd) * pxPerDeg;
      hdgTicks.moveTo(x, tapeY);
      hdgTicks.lineTo(x, tapeY + 4 * u);
    }
    this.stroke(hdgTicks);
    const hdgBox = new Path2D();
    hdgBox.rect(cx - 24 * u, topStack.headingBoxTop, 48 * u, 22 * u);
    this.stroke(hdgBox);
    this.text(String(Math.round(hd) % 360).padStart(3, '0'), cx, topStack.headingBoxTop + 11 * u);

    // --- Speed tape (left) and altitude tape (right)
    const kt = s.airspeed * MS_TO_KT;
    const ft = s.altitude * M_TO_FT;
    const vsFpm = s.velocity[1] * M_TO_FT * 60;
    const speedSev: Severity = (s.warnMask & (1 << 2)) !== 0 ? 2 : (s.warnMask & (1 << 8)) !== 0 ? 1 : 0; // OVERSPEED / SPEED
    this.tape({
      x: cx - Math.min(0.3 * w, 0.42 * h + 90 * u), cy, dir: -1, value: kt, pxPerUnit: 2.2 * u, half, minor: 10, major: 50,
      boxText: kt.toFixed(0), sev: speedSev,
      top: 'KT', bottom: `M ${s.mach.toFixed(2)}`,
    });
    this.tape({
      x: cx + Math.min(0.3 * w, 0.42 * h + 90 * u), cy, dir: 1, value: ft, pxPerUnit: 0.14 * u, half, minor: 100, major: 500,
      boxText: ft.toFixed(0), sev: severity(s.altitude, 150, 40),
      top: 'FT', bottom: `VS ${vsFpm.toFixed(0)}`,
    });

    // --- Lower-left status
    ctx.textAlign = 'left';
    const bx = Math.max(10 * u, cx - Math.min(0.46 * w, 0.62 * h + 160 * u));
    const by = this.compact ? 0.3 * h : h - 130 * u;
    const g = s.loadFactor;
    this.text(`THR ${(s.throttle * 100).toFixed(0)}%${s.afterburner ? '  AB' : ''}`, bx, by);
    ctx.fillStyle = this.colour(severity(g, def.gLimit * 0.8, def.gLimit * 0.97));
    this.text(`G   ${g.toFixed(1)}${s.gLimiting ? '  LIM' : ''}`, bx, by + 20 * u);
    ctx.fillStyle = GREEN;
    this.text(`AOA ${radToDeg(s.alpha).toFixed(1)}°`, bx, by + 40 * u);
    const fuelPct = (s.fuel / def.fuelCapacity) * 100;
    ctx.fillStyle = this.colour(severity(fuelPct, 25, 10));
    this.text(`FUEL ${s.fuel.toFixed(0)} kg (${fuelPct.toFixed(0)}%)`, bx, by + 60 * u);
    // fuel gauge under the text
    const gaugeW = 150 * u;
    ctx.strokeStyle = ctx.fillStyle;
    const gauge = new Path2D();
    gauge.rect(bx, by + 70 * u, gaugeW, 5 * u);
    this.stroke(gauge);
    ctx.fillRect(bx, by + 70 * u, (gaugeW * Math.max(0, Math.min(100, fuelPct))) / 100, 5 * u);
    // Hull integrity + structural stress (damage / overspeed systems).
    const hullPct = Math.round(this.hullFraction * 100);
    ctx.fillStyle = hullPct > 75 ? GREEN : hullPct > 50 ? CAUTION : WARN;
    this.text(`HULL ${hullPct}%${this.hullTierLabel ? ' ' + this.hullTierLabel.split(' ')[0] : ''}`, bx, by + 92 * u);
    ctx.strokeStyle = ctx.fillStyle;
    const hullGauge = new Path2D();
    hullGauge.rect(bx, by + 102 * u, gaugeW, 5 * u);
    this.stroke(hullGauge);
    ctx.fillRect(bx, by + 102 * u, (gaugeW * Math.max(0, Math.min(100, hullPct))) / 100, 5 * u);
    if (s.overspeedRatio > 0.95 || s.structuralStress > 0.03) {
      ctx.fillStyle = s.structuralStress > 0.55 ? WARN : CAUTION;
      this.text(
        `OVERSPEED ×${s.overspeedRatio.toFixed(2)}  STRESS ${Math.round(s.structuralStress * 100)}%`
        + (s.structuralDamage > 0.01 ? `  DMG ${Math.round(s.structuralDamage * 100)}%` : ''),
        bx, by + 124 * u);
      ctx.strokeStyle = ctx.fillStyle;
      const stressGauge = new Path2D();
      stressGauge.rect(bx, by + 134 * u, gaugeW, 5 * u);
      this.stroke(stressGauge);
      ctx.fillRect(bx, by + 134 * u, gaugeW * Math.min(1, s.structuralStress), 5 * u);
      // 55% damage-onset tick
      ctx.fillRect(bx + gaugeW * 0.55, by + 131 * u, 2 * u, 11 * u);
    }
    ctx.fillStyle = GREEN;
    ctx.strokeStyle = GREEN;

    // --- Warnings: master banner (highest priority) + stacked list of the rest
    const blink = Math.floor(nowMs / 250) % 2 === 0;
    const list = s.crashed || s.landed ? [] : activeWarnings(s.warnMask);
    ctx.textAlign = 'center';
    if (s.crashed) {
      ctx.font = this.font(28, true, 'system-ui, sans-serif');
      ctx.fillStyle = WARN;
      this.text(s.crashKind === CRASH_BUILDING ? 'COLLISION' : 'CRASHED', cx, cy + 0.28 * h);
    } else if (s.landed) {
      ctx.font = this.font(28, true, 'system-ui, sans-serif');
      ctx.fillStyle = GREEN;
      this.text(s.landingKind === LAND_DECK ? 'TRAPPED' : 'LANDED', cx, cy + 0.28 * h);
    } else if (list.length > 0) {
      const top = list[0];
      const colour = top.level === 3 ? WARN : top.level === 2 ? CAUTION : GREEN;
      ctx.fillStyle = colour;
      ctx.font = this.font(28, true, 'system-ui, sans-serif');
      if (top.level < 3 || blink) this.text(top.text, cx, cy + 0.28 * h);
      let line = cy + 0.28 * h + 28 * u;
      ctx.font = this.font(16.5, true);
      if (s.impactTime < 8 && (s.warnMask & ((1 << 0) | (1 << 5))) !== 0) {
        this.text(`IMPACT ${s.impactTime.toFixed(1)} s`, cx, line);
        line += 20 * u;
      }
      for (const wdef of list.slice(1, 4)) {
        ctx.fillStyle = wdef.level === 3 ? WARN : wdef.level === 2 ? CAUTION : GREEN;
        this.text(wdef.text, cx, line);
        line += 20 * u;
      }
      if (top.level === 3) {
        // master warning frame
        ctx.strokeStyle = WARN;
        ctx.lineWidth = 4 * u;
        if (blink) ctx.strokeRect(2 * u, 2 * u, w - 4 * u, h - 4 * u);
        ctx.strokeStyle = GREEN;
        ctx.lineWidth = 1.5 * u;
      }
    }
    if (!s.crashed && !s.landed) {
      if (topStack.lockY !== null && topStack.lockBarY !== null) {
        this.drawLockState(cx, topStack.lockY, topStack.lockBarY);
      }
      this.drawThreats(cx, topStack.threatYs, nowMs);
      if (topStack.landingY !== null) this.drawLandingGuidance(cx, topStack.landingY, w);
    }
    ctx.fillStyle = GREEN;
  }

  /**
   * Incoming-missile picture: clock direction, range, time to impact and the
   * recommended decoy + timing window. Information, not a guarantee — the
   * pilot still has to time the dispense and manoeuvre across the beam.
   */
  private drawThreats(cx: number, ys: readonly number[], nowMs: number): void {
    if (this.threats.length === 0) return;
    const { ctx } = this;
    ctx.textAlign = 'center';
    ctx.font = this.font(16.5, true);
    const blink = Math.floor(nowMs / 300) % 2 === 0;
    this.threats.slice(0, 2).forEach((t, i) => {
      const rel = t.relativeBearingDeg ?? 0;
      const clock = ((Math.round(rel / 30) % 12) + 12) % 12 || 12;
      const decoy = t.recommendedAction === 'radar-off' ? '關雷達 RADAR OFF'
        : t.recommendedDecoy === 'chaff' ? 'X 干擾絲'
        : t.recommendedDecoy === 'flare' ? 'Z 熱焰彈'
        : t.recommendedDecoy === 'both' ? 'X+Z 成對'
        : '機動';
      const timing = t.timingWindow === 'optimal' ? '時機窗 NOW'
        : t.timingWindow === 'too-early' ? '太早 WAIT'
        : t.timingWindow === 'too-late' ? '太晚 LATE'
        : t.timingWindow === 'opening' ? '接近中'
        : '可施放';
      const tti = t.timeToImpactSec !== null ? ` TTI ${t.timeToImpactSec.toFixed(1)}s` : '';
      const prob = t.estimatedSeductionProbability !== null
        ? ` 誘偏≈${Math.round(t.estimatedSeductionProbability * 100)}%` : '';
      ctx.fillStyle = t.timingWindow === 'optimal' ? CAUTION : WARN;
      if (i > 0 || blink || t.timingWindow === 'optimal') {
        this.text(
          `⚠ ${clock}點鐘 ${(t.rangeM / 1000).toFixed(1)}km${tti} · ${decoy}＋切向機動 · ${timing}${prob}`,
          cx, ys[i] ?? ys[ys.length - 1] ?? 0);
      }
    });
    ctx.fillStyle = GREEN;
    ctx.font = this.font(15.5, true);
  }

  /** Bright flash at the moment of impact, then a darkening vignette. */
  private drawCrashOverlay(s: AircraftSnapshot): void {
    const { ctx, w, h } = this;
    const since = Math.max(0, s.time - s.crashTime);
    const flash = Math.max(0, 1 - since * 3.2);
    if (flash > 0) {
      ctx.fillStyle = `rgba(255, ${Math.round(210 - 120 * (1 - flash))}, ${Math.round(150 * flash)}, ${(flash * 0.85).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
    const dark = Math.min(0.75, since * 0.55);
    if (dark > 0) {
      const g = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.15, w / 2, h / 2, Math.max(w, h) * 0.75);
      g.addColorStop(0, `rgba(30, 0, 0, ${(dark * 0.25).toFixed(3)})`);
      g.addColorStop(1, `rgba(0, 0, 0, ${dark.toFixed(3)})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.fillStyle = GREEN;
  }
}
