/**
 * Procedural combat / cockpit sound effects (Web Audio API, no asset files — same approach as
 * WarningAudio and EnvironmentAudio). The AudioContext is created in unlock(), which main.ts calls
 * from the Start/Tutorial button gesture.
 *
 * Events (all `window` CustomEvents) → sound:
 *  cfs:equipment-fire      → missile launch: ejection thump + rocket-ignition noise whoosh
 *  cfs:missiles-active     → missile motor: band-passed noise loop, level follows in-flight count
 *  cfs:contact-focus       → lock: rising double-beep on lock, falling beep on lock release;
 *                            continuous 1 kHz lock tone held while locked
 *  cfs:cannon-fire         → cannon: short low noise crack per round
 *  cfs:projectile-hit      → bullet hit: metallic tick; missile hit: impact crack
 *  cfs:target-destroyed    → explosion: long low-passed noise boom (ground targets heavier)
 *  cfs:weapon-denied       → "no-go" low double buzz (no ammo / cooldown / no lock / wrong target)
 *  cfs:gear-state          → gear: hydraulic whine + mechanical clunk at the end
 *  cfs:canopy-state        → canopy: pneumatic hiss + latch click
 *  cfs:equipment-select    → weapon-select click
 *  cfs:contact-select      → radar contact-step blip
 *  cfs:autopilot-state     → autopilot engage chirp / disconnect chime (on change)
 *  button click (UI)       → short UI tick
 */
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export class CombatAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private motorGain: GainNode | null = null;
  private lockGain: GainNode | null = null;
  private enabled = false;
  private muted = false;
  private locked = false;
  private autopilot: boolean | null = null;

  constructor() {
    const on = (name: string, fn: (detail: any) => void): void => {
      window.addEventListener(name, (e) => { if (this.ready()) fn((e as CustomEvent).detail); });
    };
    on('cfs:equipment-fire', () => this.missileLaunch());
    on('cfs:missiles-active', (d: { count?: number }) => this.setMotor(d?.count ?? 0));
    on('cfs:contact-focus', (d: { focused?: boolean }) => this.setLock(Boolean(d?.focused)));
    on('cfs:cannon-fire', () => this.cannonShot());
    on('cfs:projectile-hit', (d: { weapon?: string; destroyed?: boolean }) => {
      if (d?.weapon === 'missile') this.burst(0.5, 0.35, 1800, 300);
      else this.bulletHit();
    });
    on('cfs:target-destroyed', (d: { kind?: string }) => this.explosion(d?.kind === 'ground' ? 1 : 0.8));
    on('cfs:weapon-denied', () => { this.tone(180, 0.09, 0.08, 'square'); this.tone(150, 0.09, 0.08, 'square', 0.13); });
    on('cfs:gear-state', () => this.gear());
    on('cfs:canopy-state', () => { this.burst(0.18, 0.7, 5000, 1500); this.tone(900, 0.03, 0.1, 'square', 0.68); });
    on('cfs:equipment-select', () => { this.tone(1400, 0.025, 0.06, 'square'); this.tone(2000, 0.02, 0.05, 'square', 0.04); });
    on('cfs:contact-select', () => this.tone(1650, 0.045, 0.06, 'sine'));
    on('cfs:autopilot-state', (d: { enabled?: boolean }) => {
      const en = Boolean(d?.enabled);
      if (this.autopilot !== null && en !== this.autopilot) {
        if (en) { this.tone(700, 0.08, 0.06, 'sine'); this.tone(1050, 0.1, 0.06, 'sine', 0.09); }
        else { this.tone(1050, 0.12, 0.07, 'triangle'); this.tone(700, 0.12, 0.07, 'triangle', 0.15); this.tone(470, 0.2, 0.07, 'triangle', 0.3); }
      }
      this.autopilot = en;
    });
    document.addEventListener('click', (e) => {
      if (this.ctx && !this.muted && (e.target as Element | null)?.closest?.('button')) this.tone(2400, 0.015, 0.04, 'square');
    }, true);
  }

  /** Call synchronously from the Start gesture. */
  unlock(): void {
    if (!this.ctx) {
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        this.ctx = ctx;
        this.master = ctx.createGain();
        this.master.gain.value = 0.9;
        this.master.connect(ctx.destination);
        this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
        const data = this.noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        // Missile motor loop (silent until missiles are in flight).
        const motor = ctx.createBufferSource();
        motor.buffer = this.noise; motor.loop = true;
        const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.7;
        this.motorGain = ctx.createGain(); this.motorGain.gain.value = 0;
        motor.connect(bp).connect(this.motorGain).connect(this.master);
        motor.start();
        // Lock tone (continuous while locked).
        const lock = ctx.createOscillator(); lock.type = 'sine'; lock.frequency.value = 1000;
        this.lockGain = ctx.createGain(); this.lockGain.gain.value = 0;
        lock.connect(this.lockGain).connect(this.master);
        lock.start();
      } catch {
        this.ctx = null;
        return;
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.enabled = true;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) { this.setMotor(0, true); this.applyLock(false); }
    else this.applyLock(this.locked);
  }

  toggleMuted(): boolean {
    this.muted = !this.muted;
    this.setEnabled(this.enabled);
    return this.muted;
  }

  private ready(): boolean { return Boolean(this.ctx && this.master && this.enabled && !this.muted); }

  private setMotor(count: number, force = false): void {
    if (!this.ctx || !this.motorGain) return;
    const level = force || !this.ready() ? 0 : clamp(count, 0, 4) * 0.035;
    this.motorGain.gain.setTargetAtTime(level, this.ctx.currentTime, 0.25);
  }

  private setLock(focused: boolean): void {
    if (focused !== this.locked) {
      if (focused) { this.tone(1200, 0.06, 0.06, 'sine'); this.tone(1600, 0.08, 0.06, 'sine', 0.08); }
      else this.tone(600, 0.12, 0.05, 'sine');
    }
    this.locked = focused;
    this.applyLock(focused);
  }

  private applyLock(on: boolean): void {
    if (!this.ctx || !this.lockGain) return;
    this.lockGain.gain.setTargetAtTime(on && this.ready() ? 0.018 : 0, this.ctx.currentTime + (on ? 0.2 : 0), 0.03);
  }

  private missileLaunch(): void {
    this.tone(90, 0.18, 0.25, 'sine', 0, 40);
    this.burst(0.35, 1.3, 3200, 250, 0.05);
  }

  private cannonShot(): void { this.burst(0.16, 0.06, 1400, 90); }

  private bulletHit(): void { this.tone(2600, 0.04, 0.05, 'triangle', 0, 1700); this.burst(0.08, 0.05, 6000, 2500); }

  private explosion(intensity: number): void {
    this.tone(60, 0.9, 0.35 * intensity, 'sine', 0, 28);
    this.burst(0.6 * intensity, 1.8, 900, 30);
  }

  private gear(): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator(); osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, t); osc.frequency.linearRampToValueAtTime(320, t + 1.4);
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.03, t + 0.15);
    g.gain.setValueAtTime(0.03, t + 1.3); g.gain.linearRampToValueAtTime(0, t + 1.5);
    osc.connect(lp).connect(g).connect(this.master);
    osc.start(t); osc.stop(t + 1.6);
    this.burst(0.35, 0.15, 500, 40, 1.5);
  }

  /** Enveloped oscillator; optional pitch glide to `endHz`. */
  private tone(hz: number, seconds: number, level: number, type: OscillatorType, delay = 0, endHz?: number): void {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator(); osc.type = type;
    osc.frequency.setValueAtTime(hz, t);
    if (endHz) osc.frequency.exponentialRampToValueAtTime(endHz, t + seconds);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    osc.connect(g).connect(this.master);
    osc.start(t); osc.stop(t + seconds + 0.02);
  }

  /** Enveloped band-limited noise burst. */
  private burst(level: number, seconds: number, lowpassHz: number, highpassHz: number, delay = 0): void {
    if (!this.ctx || !this.master || !this.noise) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource(); src.buffer = this.noise;
    const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = lowpassHz;
    const hp = this.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = highpassHz;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds);
    src.connect(lp).connect(hp).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5); src.stop(t + seconds + 0.02);
  }
}
