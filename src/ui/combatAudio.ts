/**
 * Procedural combat / cockpit / UI sound effects (Web Audio API, no asset files — same approach as
 * WarningAudio and EnvironmentAudio). The AudioContext is created in unlock(), which is idempotent
 * and resumes a suspended context, so installAudioUnlock() can call it on any gesture.
 *
 * Buses: effects (weapons/UI/mechanisms) and warnings (lock/alerts), each = channel × master
 * (see audioSettings.ts), summed through a limiter. Warning-class sounds bypass the voice cap
 * and per-category throttle; repeat-prone categories (cannon/hit/UI/…) are throttled, and the
 * effects bus ducks under `cfs:audio-duck` (dispatched by WarningAudio).
 *
 * Events (all `window` CustomEvents) → sound:
 *  cfs:sound               → named one-shot, detail {name, variant?, kind?, severity?}; names:
 *                            switch knob mfd-beep ui-select ui-confirm ui-back countermeasure
 *                            incoming-warning touchdown go-around autoland-engage autoland-disengage
 *                            decision-height ils-deviation mission-complete mission-failed
 *                            tutorial-step tutorial-wrong over-g stall-buffet throttle-detent
 *                            afterburner radar-sweep lock-lost
 *  cfs:equipment-fire      → missile launch: ejection thump + rocket-ignition noise whoosh
 *  cfs:missiles-active     → missile motor: band-passed noise loop, level follows in-flight count
 *  cfs:radar-lock-state    → acquiring beeps (interval/pitch follow quality), locked completion,
 *                            lost tone; detail {phase, quality, rangeM, closureMps}
 *  cfs:contact-focus       → continuous 1 kHz lock tone held while locked (+ beeps when no
 *                            radar-lock-state stream is active, back-compat)
 *  cfs:cannon-fire         → cannon: short low noise crack per round (throttled)
 *  cfs:projectile-hit      → bullet hit: metallic tick; missile hit: impact crack (throttled)
 *  cfs:target-destroyed    → explosion: long low-passed noise boom (ground targets heavier)
 *  cfs:weapon-denied       → "no-go" low double buzz (warnings bus)
 *  cfs:countermeasure      → chaff/flare dispenser pop + hiss, detail {kind}
 *  cfs:player-hit          → own-ship impact thud + alarm chirp (warnings bus)
 *  cfs:thermal-warning     → thermal-limit warning beeps when detail.warning turns true
 *  cfs:gear-state          → gear: hydraulic whine + mechanical clunk at the end
 *  cfs:canopy-state        → canopy: pneumatic hiss + latch click
 *  cfs:equipment-select    → weapon-select click
 *  cfs:contact-select      → radar contact-step blip
 *  cfs:autopilot-state     → autopilot engage chirp / disconnect chime (on change)
 *  cfs:autoland-state      → engage/disengage/go-around from detail.status transitions
 *  cfs:landing-guidance    → decision-height callout + ILS deviation cue (throttled)
 *  cfs:mfd-switch          → MFD page beep
 *  cfs:wing-sweep          → variable-sweep servo whine (throttled)
 *  button click (UI)       → short UI tick (throttled)
 */
import {
  channelGain,
  clamp01,
  clampAudioSettings,
  DEFAULT_AUDIO_SETTINGS,
  DUCK_FACTOR,
  DUCK_HOLD_MS,
  lockBeepFrequencyHz,
  lockBeepIntervalMs,
  SoundThrottle,
  type AudioSettings,
  type SoundDetail,
} from './audioSettings';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
type Bus = 'effects' | 'warnings';
const MAX_VOICES = 24;

export class CombatAudio {
  private ctx: AudioContext | null = null;
  private effectsBus: GainNode | null = null;
  private warningsBus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private motorGain: GainNode | null = null;
  private motorCount = 0;
  private lockGain: GainNode | null = null;
  private enabled = false;
  private settings: AudioSettings = { ...DEFAULT_AUDIO_SETTINGS };
  private locked = false;
  private autopilot: boolean | null = null;
  private autolandStatus: string | null = null;
  private lockPhase: string | null = null;
  private lastLockBeepAt = 0;
  private lastRadarLockAt = -Infinity;
  private belowDecisionHeight = false;
  private thermalWarning = false;
  private lastDamageTierRank = 0;
  private voices = 0;
  private duckUntil = 0;
  private duckTimer = 0;
  private readonly throttle = new SoundThrottle({
    cannon: 45, hit: 60, ui: 40, switch: 30, knob: 35, select: 50,
    'radar-sweep': 900, 'stall-buffet': 650, 'over-g': 900, 'ils-deviation': 1400,
    'wing-sweep': 1200, countermeasure: 120, touchdown: 1500,
  });

  constructor() {
    const on = (name: string, fn: (detail: any) => void): void => {
      window.addEventListener(name, (e) => { if (this.ready()) fn((e as CustomEvent).detail); });
    };
    // cfs:sound is the one channel with a preview escape hatch (settings
    // audition in the menu); every other combat event stays gated on
    // enabled, so nothing else sounds outside a flight.
    window.addEventListener('cfs:sound', (e) => {
      const detail = (e as CustomEvent<SoundDetail>).detail;
      if (this.ready() || (detail?.preview && this.previewReady())) this.namedSound(detail);
    });
    on('cfs:equipment-fire', (d: { id?: string }) => this.missileLaunch(d?.id));
    on('cfs:pod-event', (d: { type?: string }) => this.podEvent(d?.type));
    on('cfs:missiles-active', (d: { count?: number }) => this.setMotor(d?.count ?? 0));
    on('cfs:radar-lock-state', (d: any) => this.onRadarLockState(d));
    on('cfs:contact-focus', (d: { focused?: boolean }) => this.setLock(Boolean(d?.focused)));
    on('cfs:cannon-fire', () => { if (this.throttle.tryAcquire('cannon', performance.now())) this.cannonShot(); });
    on('cfs:projectile-hit', (d: { weapon?: string; destroyed?: boolean }) => {
      if (!this.throttle.tryAcquire('hit', performance.now())) return;
      if (d?.weapon === 'missile') this.burst(0.5, 0.35, 1800, 300);
      else this.bulletHit();
    });
    on('cfs:target-destroyed', (d: { kind?: string }) => this.explosion(d?.kind === 'ground' ? 1 : 0.8));
    on('cfs:weapon-denied', () => {
      this.tone(180, 0.09, 0.08, 'square', 0, undefined, 'warnings');
      this.tone(150, 0.09, 0.08, 'square', 0.13, undefined, 'warnings');
    });
    on('cfs:countermeasure', (d: { kind?: string }) => this.countermeasure(d?.kind));
    on('cfs:player-hit', () => {
      this.tone(70, 0.35, 0.3, 'sine', 0, 38, 'warnings');
      this.burst(0.4, 0.4, 1200, 120, 0, 'warnings');
      this.tone(1250, 0.09, 0.07, 'square', 0.05, undefined, 'warnings');
      this.tone(1250, 0.09, 0.07, 'square', 0.2, undefined, 'warnings');
    });
    on('cfs:thermal-warning', (d: { warning?: boolean }) => {
      const warning = Boolean(d?.warning);
      if (warning && !this.thermalWarning) {
        for (let i = 0; i < 3; i++) this.tone(980, 0.1, 0.07, 'square', i * 0.16, undefined, 'warnings');
      }
      this.thermalWarning = warning;
    });
    on('cfs:gear-state', () => this.gear());
    on('cfs:weapon-fault', () => {
      this.tone(220, 0.12, 0.09, 'square', 0, 160, 'warnings');
      this.tone(220, 0.12, 0.09, 'square', 0.18, 160, 'warnings');
    });
    on('cfs:player-damage', (d: { tier?: string; source?: string }) => {
      // Tier worsening alarm (missile hits already thud via cfs:player-hit).
      if (d?.source === 'reset' || !d?.tier) return;
      const rank: Record<string, number> = { intact: 0, light: 1, moderate: 2, heavy: 3, critical: 4, destroyed: 5 };
      const r = rank[d.tier] ?? 0;
      if (r > this.lastDamageTierRank && r >= 2) {
        for (let i = 0; i < Math.min(4, r); i++) {
          this.tone(880, 0.11, 0.08, 'square', i * 0.17, undefined, 'warnings');
        }
        if (r >= 3) this.burst(0.5, 0.25, 700, 150, 0, 'warnings'); // structure groan
      }
      this.lastDamageTierRank = r;
    });
    on('cfs:canopy-state', () => { this.burst(0.18, 0.7, 5000, 1500); this.tone(900, 0.03, 0.1, 'square', 0.68); });
    on('cfs:equipment-select', () => {
      if (!this.throttle.tryAcquire('select', performance.now())) return;
      this.tone(1400, 0.025, 0.06, 'square'); this.tone(2000, 0.02, 0.05, 'square', 0.04);
    });
    on('cfs:contact-select', () => {
      if (this.throttle.tryAcquire('select', performance.now())) this.tone(1650, 0.045, 0.06, 'sine');
    });
    on('cfs:autopilot-state', (d: { enabled?: boolean }) => {
      const en = Boolean(d?.enabled);
      if (this.autopilot !== null && en !== this.autopilot) {
        if (en) { this.tone(700, 0.08, 0.06, 'sine'); this.tone(1050, 0.1, 0.06, 'sine', 0.09); }
        else { this.tone(1050, 0.12, 0.07, 'triangle'); this.tone(700, 0.12, 0.07, 'triangle', 0.15); this.tone(470, 0.2, 0.07, 'triangle', 0.3); }
      }
      this.autopilot = en;
    });
    on('cfs:autoland-state', (d: { status?: string }) => this.onAutolandState(d?.status));
    on('cfs:landing-guidance', (d: any) => this.onLandingGuidance(d));
    on('cfs:mfd-switch', () => {
      if (this.throttle.tryAcquire('ui', performance.now())) this.tone(1560, 0.04, 0.05, 'sine');
    });
    on('cfs:wing-sweep', () => {
      if (!this.throttle.tryAcquire('wing-sweep', performance.now())) return;
      this.tone(240, 0.5, 0.025, 'sawtooth', 0, 330);
    });
    // Ducking is not gated on ready(): the bus gains must recover even if disabled mid-duck.
    window.addEventListener('cfs:audio-duck', () => this.duck());
    document.addEventListener('click', (e) => {
      if (this.ready() && (e.target as Element | null)?.closest?.('button')
        && this.throttle.tryAcquire('ui', performance.now())) {
        this.tone(2400, 0.015, 0.04, 'square');
      }
    }, true);
  }

  /** Create/resume the context. Idempotent; call from any user gesture. */
  unlock(): void {
    if (!this.ctx) {
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        this.ctx = ctx;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 6;
        limiter.ratio.value = 14;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.18;
        limiter.connect(ctx.destination);
        this.effectsBus = ctx.createGain();
        this.effectsBus.connect(limiter);
        this.warningsBus = ctx.createGain();
        this.warningsBus.connect(limiter);
        this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const data = this.noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        // Missile motor loop (silent until missiles are in flight; effects bus).
        const motor = ctx.createBufferSource();
        motor.buffer = this.noise; motor.loop = true;
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.7;
        this.motorGain = ctx.createGain(); this.motorGain.gain.value = 0;
        motor.connect(bp).connect(this.motorGain).connect(this.effectsBus);
        motor.start();
        // Lock tone (continuous while locked; warnings bus so it is never ducked away).
        const lock = ctx.createOscillator(); lock.type = 'sine'; lock.frequency.value = 1000;
        this.lockGain = ctx.createGain(); this.lockGain.gain.value = 0;
        lock.connect(this.lockGain).connect(this.warningsBus);
        lock.start();
        this.applyVolumes();
        this.applyMotor();
        this.applyLock(this.locked);
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
    // Deliberately NOT enabled here: unlock fires on every gesture
    // (installAudioUnlock), so enabling would resurrect combat sounds in
    // the menu / while paused. setEnabled(true) on flight start/resume is
    // the only way in; the settings audition uses SoundDetail.preview.
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) { this.applyMotor(); this.applyLock(false); }
    else { this.applyMotor(); this.applyLock(this.locked); }
  }

  /** Apply volume settings live, including motor loop and lock tone (via their buses). */
  setVolumes(settings: AudioSettings): void {
    this.settings = clampAudioSettings(settings);
    this.applyVolumes();
  }

  get volumes(): AudioSettings {
    return { ...this.settings };
  }

  toggleMuted(): boolean {
    this.settings = { ...this.settings, muted: !this.settings.muted };
    this.applyVolumes();
    this.applyMotor();
    this.applyLock(this.locked);
    return this.settings.muted;
  }

  private ready(): boolean {
    return Boolean(this.ctx && this.effectsBus && this.enabled && !this.settings.muted);
  }

  /** Preview (settings audition) needs a live context but not `enabled`. */
  private previewReady(): boolean {
    return Boolean(this.ctx && this.effectsBus && !this.settings.muted);
  }

  private applyVolumes(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const ducked = performance.now() < this.duckUntil;
    this.effectsBus?.gain.setTargetAtTime(
      channelGain(this.settings, 'effects') * 0.9 * (ducked ? DUCK_FACTOR : 1), t, 0.03);
    this.warningsBus?.gain.setTargetAtTime(channelGain(this.settings, 'warnings'), t, 0.03);
  }

  private duck(): void {
    this.duckUntil = performance.now() + DUCK_HOLD_MS;
    this.applyVolumes();
    window.clearTimeout(this.duckTimer);
    this.duckTimer = window.setTimeout(() => this.applyVolumes(), DUCK_HOLD_MS + 30);
  }

  private setMotor(count: number): void {
    this.motorCount = count;
    this.applyMotor();
  }

  private applyMotor(): void {
    if (!this.ctx || !this.motorGain) return;
    const level = this.ready() ? clamp(this.motorCount, 0, 4) * 0.035 : 0;
    this.motorGain.gain.setTargetAtTime(level, this.ctx.currentTime, 0.25);
  }

  private setLock(focused: boolean): void {
    // Beeps only as back-compat when no radar-lock-state stream is driving them.
    const radarStreamActive = performance.now() - this.lastRadarLockAt < 2000;
    if (focused !== this.locked && !radarStreamActive) {
      if (focused) { this.tone(1200, 0.06, 0.06, 'sine', 0, undefined, 'warnings'); this.tone(1600, 0.08, 0.06, 'sine', 0.08, undefined, 'warnings'); }
      else this.tone(600, 0.12, 0.05, 'sine', 0, undefined, 'warnings');
    }
    this.locked = focused;
    this.applyLock(focused);
  }

  private applyLock(on: boolean): void {
    if (!this.ctx || !this.lockGain) return;
    this.lockGain.gain.setTargetAtTime(on && this.ready() ? 0.018 : 0, this.ctx.currentTime + (on ? 0.2 : 0), 0.03);
  }

  private onRadarLockState(d: {
    phase?: string; quality?: number; rangeM?: number; range?: number; closureMps?: number; closure?: number;
  } | null): void {
    if (!d?.phase) return;
    this.lastRadarLockAt = performance.now();
    const quality = clamp01(d.quality ?? 0);
    const prev = this.lockPhase;
    this.lockPhase = d.phase;
    if (d.phase === 'acquiring') {
      const now = performance.now();
      if (now - this.lastLockBeepAt >= lockBeepIntervalMs(quality)) {
        this.lastLockBeepAt = now;
        this.tone(lockBeepFrequencyHz(quality), 0.05, 0.055, 'sine', 0, undefined, 'warnings');
      }
    } else if (d.phase === 'locked' && prev !== 'locked') {
      this.tone(1200, 0.07, 0.07, 'sine', 0, undefined, 'warnings');
      this.tone(1600, 0.1, 0.07, 'sine', 0.09, undefined, 'warnings');
      this.locked = true;
      this.applyLock(true);
    } else if (d.phase === 'lost' && (prev === 'locked' || prev === 'acquiring')) {
      this.lockLost();
      this.locked = false;
      this.applyLock(false);
    } else if (d.phase === 'search' || d.phase === 'selected') {
      if (this.locked) { this.locked = false; this.applyLock(false); }
    }
  }

  private lockLost(): void {
    this.tone(900, 0.1, 0.06, 'sine', 0, 620, 'warnings');
    this.tone(620, 0.14, 0.06, 'sine', 0.12, 440, 'warnings');
  }

  private onAutolandState(status: string | undefined): void {
    if (!status || status === this.autolandStatus) return;
    const prev = this.autolandStatus;
    this.autolandStatus = status;
    if (status === 'go-around') this.goAround();
    else if (status === 'engaged' || status === 'captured' || status === 'locked') {
      if (prev === null || prev === 'off' || prev === 'armed' || prev === 'go-around') this.autolandEngage();
    } else if (status === 'off' && prev !== null && prev !== 'off' && prev !== 'armed') {
      this.autolandDisengage();
    }
  }

  private onLandingGuidance(d: {
    phase?: string;
    ils?: { belowDecisionHeight?: boolean; stable?: boolean; locDots?: number; gsDots?: number };
  } | null): void {
    if (!d?.ils) { this.belowDecisionHeight = false; return; }
    const below = Boolean(d.ils.belowDecisionHeight);
    if (below && !this.belowDecisionHeight) this.decisionHeight();
    this.belowDecisionHeight = below;
    const deviation = Math.max(Math.abs(d.ils.locDots ?? 0), Math.abs(d.ils.gsDots ?? 0));
    if (d.phase === 'FINAL' && !d.ils.stable && deviation >= 1
      && this.throttle.tryAcquire('ils-deviation', performance.now())) {
      this.ilsDeviation(clamp01(deviation / 2));
    }
  }

  /** `cfs:sound` named one-shots. Unknown names are ignored (forward-compatible). */
  private namedSound(d: SoundDetail | null): void {
    if (!d?.name) return;
    const now = performance.now();
    switch (d.name) {
      case 'switch': {
        if (!this.throttle.tryAcquire('switch', now)) return;
        // variant textures: light = crisp high click, heavy = deep clunk, guard = two-stage.
        if (d.variant === 'light') { this.burst(0.1, 0.03, 9000, 3000); this.tone(3200, 0.02, 0.05, 'square'); }
        else if (d.variant === 'heavy') { this.burst(0.28, 0.06, 1600, 300); this.tone(420, 0.05, 0.12, 'triangle', 0, 240); }
        else if (d.variant === 'guard') { this.burst(0.14, 0.04, 5000, 1500); this.burst(0.2, 0.05, 3000, 800, 0.07); }
        else { this.burst(0.16, 0.04, 6000, 1800); this.tone(1800, 0.025, 0.07, 'square', 0.01, 1100); }
        break;
      }
      case 'knob':
        if (this.throttle.tryAcquire('knob', now)) {
          this.burst(0.12, 0.025, 7000, 2500);
          this.tone(2200, 0.018, 0.045, 'square');
        }
        break;
      case 'mfd-beep':
        if (this.throttle.tryAcquire('ui', now)) this.tone(1560, 0.045, 0.05, 'sine');
        break;
      case 'ui-select':
        if (this.throttle.tryAcquire('ui', now)) this.tone(1320, 0.04, 0.05, 'sine', 0, 1560);
        break;
      case 'ui-confirm':
        this.tone(880, 0.06, 0.06, 'sine'); this.tone(1320, 0.09, 0.06, 'sine', 0.07);
        break;
      case 'ui-back':
        this.tone(990, 0.05, 0.05, 'sine'); this.tone(660, 0.08, 0.05, 'sine', 0.06);
        break;
      case 'countermeasure':
        this.countermeasure(d.kind);
        break;
      case 'incoming-warning':
        // Priority: never throttled, warnings bus, and duck everything else.
        this.duck();
        for (let i = 0; i < 3; i++) this.tone(1400, 0.09, 0.09, 'square', i * 0.14, 1150, 'warnings');
        break;
      case 'touchdown':
        if (this.throttle.tryAcquire('touchdown', now)) {
          this.tone(65, 0.3, 0.28, 'sine', 0, 40);
          this.burst(0.35, 0.35, 900, 80);
          this.burst(0.1, 0.5, 5000, 2000, 0.05); // tyre chirp / rollout hiss
        }
        break;
      case 'go-around':
        this.goAround();
        break;
      case 'autoland-engage':
        this.autolandEngage();
        break;
      case 'autoland-disengage':
        this.autolandDisengage();
        break;
      case 'decision-height':
        this.decisionHeight();
        break;
      case 'ils-deviation':
        if (this.throttle.tryAcquire('ils-deviation', now)) this.ilsDeviation(clamp01(d.severity ?? 0.5));
        break;
      case 'mission-complete':
        [660, 880, 1100, 1320].forEach((hz, i) => this.tone(hz, 0.16, 0.07, 'triangle', i * 0.13));
        break;
      case 'mission-failed':
        [520, 440, 349, 262].forEach((hz, i) => this.tone(hz, 0.22, 0.08, 'triangle', i * 0.17, undefined, 'warnings'));
        break;
      case 'tutorial-step':
        this.tone(1046, 0.07, 0.06, 'sine'); this.tone(1568, 0.1, 0.06, 'sine', 0.08);
        break;
      case 'tutorial-wrong':
        this.tone(300, 0.12, 0.07, 'square', 0, 240, 'warnings');
        this.tone(240, 0.14, 0.07, 'square', 0.14, 190, 'warnings');
        break;
      case 'over-g':
        if (this.throttle.tryAcquire('over-g', now)) {
          this.burst(0.14, 0.4, 500, 60, 0, 'warnings'); // airframe creak/groan
          this.tone(140, 0.35, 0.06, 'sawtooth', 0, 95, 'warnings');
        }
        break;
      case 'stall-buffet':
        if (this.throttle.tryAcquire('stall-buffet', now)) {
          this.burst(0.22, 0.45, 420, 40, 0, 'warnings');
          this.burst(0.16, 0.3, 600, 60, 0.18, 'warnings');
        }
        break;
      case 'throttle-detent':
        if (this.throttle.tryAcquire('knob', now)) {
          this.burst(0.2, 0.05, 2500, 500);
          this.tone(700, 0.04, 0.08, 'triangle', 0.01, 500);
        }
        break;
      case 'afterburner':
        this.tone(80, 0.5, 0.22, 'sine', 0, 45);
        this.burst(0.4, 0.9, 2600, 150);
        break;
      case 'radar-sweep':
        if (this.throttle.tryAcquire('radar-sweep', now)) {
          this.tone(1750, 0.12, 0.03, 'sine', 0, 2100);
        }
        break;
      case 'lock-lost':
        this.lockLost();
        break;
      case 'helmet':
        // Envelope edge / toggle: short cue, pitch tells in vs out.
        if (d.variant === 'in' || d.variant === 'on') this.tone(1320, 0.06, 0.05, 'sine', 0, 1760);
        else this.tone(880, 0.08, 0.05, 'sine', 0, 660);
        break;
      default:
        break;
    }
  }

  private countermeasure(kind: string | undefined): void {
    if (!this.throttle.tryAcquire('countermeasure', performance.now())) return;
    if (kind === 'flare') {
      this.burst(0.3, 0.12, 3500, 600); // dispenser pop
      this.burst(0.12, 0.7, 6000, 2500, 0.05); // flare hiss
    } else {
      this.burst(0.26, 0.1, 4500, 900); // chaff pop
      this.burst(0.08, 0.4, 8000, 3500, 0.04); // foil rustle
    }
  }

  private goAround(): void {
    this.duck();
    this.tone(760, 0.12, 0.09, 'square', 0, undefined, 'warnings');
    this.tone(760, 0.12, 0.09, 'square', 0.18, undefined, 'warnings');
    this.tone(1140, 0.2, 0.09, 'square', 0.36, undefined, 'warnings');
  }

  private autolandEngage(): void {
    this.tone(700, 0.08, 0.06, 'sine'); this.tone(1050, 0.1, 0.06, 'sine', 0.09);
    this.tone(1400, 0.12, 0.05, 'sine', 0.2);
  }

  private autolandDisengage(): void {
    this.tone(1050, 0.12, 0.07, 'triangle', 0, undefined, 'warnings');
    this.tone(700, 0.14, 0.07, 'triangle', 0.15, undefined, 'warnings');
  }

  private decisionHeight(): void {
    this.tone(880, 0.12, 0.08, 'sine', 0, undefined, 'warnings');
    this.tone(880, 0.12, 0.08, 'sine', 0.2, undefined, 'warnings');
  }

  private ilsDeviation(severity: number): void {
    const hz = 620 + severity * 380;
    this.tone(hz, 0.11, 0.05 + severity * 0.04, 'sine', 0, hz * 0.85, 'warnings');
  }

  private missileLaunch(id?: string): void {
    // Per-type launch character (batch B additions get distinct signatures).
    switch (id) {
      case 'sableclaw07': // short, sharp dogfight rail launch
        this.tone(140, 0.12, 0.2, 'sine', 0, 60);
        this.burst(0.3, 0.7, 4200, 400, 0.03);
        return;
      case 'skyreaver91': // dual-pulse: second ignition roar after a beat
        this.tone(80, 0.25, 0.28, 'sine', 0, 36);
        this.burst(0.38, 1.6, 2800, 200, 0.05);
        this.burst(0.3, 1.1, 2400, 180, 1.15);
        this.tone(70, 0.3, 0.2, 'sine', 1.15, 40);
        return;
      case 'glasswing14': // light ejection, small motor
        this.burst(0.16, 0.5, 3600, 600, 0.02);
        this.tone(220, 0.1, 0.1, 'triangle', 0, 120);
        return;
      case 'seawraith28': // heavy subsonic cruise missile drop + ignition
        this.tone(60, 0.35, 0.3, 'sine', 0, 30);
        this.burst(0.42, 2.0, 1800, 120, 0.08);
        return;
      case 'driftwing40': // unpowered glide release: clunk + wind, no motor
        this.burst(0.22, 0.12, 1200, 200);
        this.tone(180, 0.12, 0.14, 'triangle', 0, 110);
        this.burst(0.08, 0.8, 3000, 900, 0.1);
        return;
      case 'skylark00': // training round: launch + telemetry beeps
        this.tone(120, 0.14, 0.16, 'sine', 0, 55);
        this.burst(0.22, 0.8, 3200, 300, 0.04);
        for (let i = 0; i < 3; i++) this.tone(2100, 0.05, 0.045, 'sine', 0.35 + i * 0.3);
        return;
      default:
        this.tone(90, 0.18, 0.25, 'sine', 0, 40);
        this.burst(0.35, 1.3, 3200, 250, 0.05);
    }
  }

  /** Pod-system events (batch B): overheat/laser/jettison/failure cues. */
  private podEvent(type?: string): void {
    switch (type) {
      case 'overheat':
      case 'power-overload':
        for (let i = 0; i < 2; i++) this.tone(1040, 0.1, 0.08, 'square', i * 0.16, undefined, 'warnings');
        break;
      case 'cooldown-complete':
        this.tone(880, 0.08, 0.05, 'sine', 0, 1170);
        break;
      case 'laser-on':
        this.tone(1760, 0.07, 0.06, 'sine');
        this.tone(2340, 0.09, 0.05, 'sine', 0.08);
        break;
      case 'laser-break':
      case 'lock-lost':
        this.tone(1170, 0.12, 0.06, 'sine', 0, 780, 'warnings');
        break;
      case 'lock':
        this.tone(1560, 0.06, 0.05, 'sine', 0, 2090);
        break;
      case 'jettison':
        this.burst(0.3, 0.18, 1400, 150); // release clunk
        this.burst(0.14, 0.7, 3800, 700, 0.12); // tank falling away
        break;
      case 'tank-empty':
        this.tone(660, 0.1, 0.05, 'triangle');
        break;
      case 'failed':
        this.tone(240, 0.16, 0.09, 'square', 0, 150, 'warnings');
        this.tone(240, 0.16, 0.09, 'square', 0.2, 150, 'warnings');
        break;
      default:
        break;
    }
  }

  private cannonShot(): void { this.burst(0.16, 0.06, 1400, 90); }

  private bulletHit(): void { this.tone(2600, 0.04, 0.05, 'triangle', 0, 1700); this.burst(0.08, 0.05, 6000, 2500); }

  private explosion(intensity: number): void {
    this.tone(60, 0.9, 0.35 * intensity, 'sine', 0, 28);
    this.burst(0.6 * intensity, 1.8, 900, 30);
  }

  private gear(): void {
    if (!this.ctx || !this.effectsBus || !this.claimVoice('effects')) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator(); osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, t); osc.frequency.linearRampToValueAtTime(320, t + 1.4);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.03, t + 0.15);
    g.gain.setValueAtTime(0.03, t + 1.3); g.gain.linearRampToValueAtTime(0, t + 1.5);
    osc.connect(lp).connect(g).connect(this.effectsBus);
    osc.onended = () => { this.voices = Math.max(0, this.voices - 1); };
    osc.start(t); osc.stop(t + 1.6);
    this.burst(0.35, 0.15, 500, 40, 1.5);
  }

  /** Voice cap for effects; warnings always get through. */
  private claimVoice(bus: Bus): boolean {
    if (bus === 'warnings') return true;
    if (this.voices >= MAX_VOICES) return false;
    this.voices += 1;
    return true;
  }

  private releaseVoice(bus: Bus): void {
    if (bus === 'effects') this.voices = Math.max(0, this.voices - 1);
  }

  /** Enveloped oscillator; optional pitch glide to `endHz`. */
  private tone(
    hz: number, seconds: number, level: number, type: OscillatorType,
    delay = 0, endHz?: number, bus: Bus = 'effects',
  ): void {
    const dest = bus === 'warnings' ? this.warningsBus : this.effectsBus;
    if (!this.ctx || !dest || !this.claimVoice(bus)) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator(); osc.type = type;
    osc.frequency.setValueAtTime(hz, t);
    if (endHz) osc.frequency.exponentialRampToValueAtTime(endHz, t + seconds);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.min(level, 0.4), t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(g).connect(dest);
    osc.onended = () => this.releaseVoice(bus);
    osc.start(t); osc.stop(t + seconds + 0.02);
  }

  /** Enveloped band-limited noise burst. */
  private burst(
    level: number, seconds: number, lowpassHz: number, highpassHz: number,
    delay = 0, bus: Bus = 'effects',
  ): void {
    const dest = bus === 'warnings' ? this.warningsBus : this.effectsBus;
    if (!this.ctx || !dest || !this.noise || !this.claimVoice(bus)) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource(); src.buffer = this.noise;
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = lowpassHz;
    const hp = this.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = highpassHz;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.min(level, 0.65), t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    src.connect(lp).connect(hp).connect(g).connect(dest);
    src.onended = () => this.releaseVoice(bus);
    src.start(t, Math.random() * 1.5); src.stop(t + seconds + 0.02);
  }
}
