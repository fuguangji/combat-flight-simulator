import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombatAudio } from '../src/ui/combatAudio';
import { DEFAULT_AUDIO_SETTINGS } from '../src/ui/audioSettings';

/**
 * Regression (health check): the settings-page 試聽警告音 button emitted
 * cfs:sound while CombatAudio was disabled in the menu, so it was always
 * silent. Preview sounds now bypass only the enabled gate; other combat
 * sounds stay gated, and unlock() (fired on every gesture) must not
 * re-enable combat audio outside a flight.
 */

interface FakeNode {
  connect: (dest: unknown) => unknown;
  gain: {
    value: number;
    setTargetAtTime: () => void;
    setValueAtTime: () => void;
    exponentialRampToValueAtTime: () => void;
  };
  frequency: { value: number; setValueAtTime: () => void; exponentialRampToValueAtTime: () => void };
  threshold: { value: number };
  knee: { value: number };
  ratio: { value: number };
  attack: { value: number };
  release: { value: number };
  type: string;
  buffer: unknown;
  loop: boolean;
  Q: { value: number };
  onended: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const fakeNode = (): FakeNode => {
  const node: FakeNode = {
    connect: (dest) => dest,
    gain: {
      value: 0,
      setTargetAtTime: () => undefined,
      setValueAtTime: () => undefined,
      exponentialRampToValueAtTime: () => undefined,
    },
    frequency: {
      value: 0,
      setValueAtTime: () => undefined,
      exponentialRampToValueAtTime: () => undefined,
    },
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 0 },
    attack: { value: 0 },
    release: { value: 0 },
    type: '',
    buffer: null,
    loop: false,
    Q: { value: 0 },
    onended: null,
    start: () => undefined,
    stop: () => undefined,
  };
  return node;
};

class FakeAudioContext {
  static oscillators = 0;
  state = 'running';
  currentTime = 0;
  sampleRate = 44100;
  destination = fakeNode();
  createDynamicsCompressor = (): FakeNode => fakeNode();
  createGain = (): FakeNode => fakeNode();
  createBiquadFilter = (): FakeNode => fakeNode();
  createBufferSource = (): FakeNode => fakeNode();
  createOscillator = (): FakeNode => {
    FakeAudioContext.oscillators += 1;
    return fakeNode();
  };
  createBuffer = (_channels: number, length: number): { getChannelData: () => Float32Array } => ({
    getChannelData: () => new Float32Array(length),
  });
  resume = (): Promise<void> => Promise.resolve();
}

const installFakeWindow = (): { dispatch: (name: string, detail?: unknown) => void } => {
  const handlers = new Map<string, Set<(event: unknown) => void>>();
  const add = (name: string, fn: (event: unknown) => void): void => {
    if (!handlers.has(name)) handlers.set(name, new Set());
    handlers.get(name)!.add(fn);
  };
  vi.stubGlobal('window', {
    addEventListener: add,
    removeEventListener: () => undefined,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    AudioContext: FakeAudioContext,
  });
  vi.stubGlobal('document', { addEventListener: add, removeEventListener: () => undefined });
  return {
    dispatch: (name, detail) => {
      handlers.get(name)?.forEach((fn) => fn({ detail }));
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  FakeAudioContext.oscillators = 0;
});

describe('CombatAudio preview gate', () => {
  it('preview sounds play while disabled; plain combat sounds do not', () => {
    const { dispatch } = installFakeWindow();
    const audio = new CombatAudio();
    audio.unlock(); // menu gesture: context live, but NOT enabled
    const afterUnlock = FakeAudioContext.oscillators; // lock tone oscillator

    dispatch('cfs:sound', { name: 'decision-height' });
    dispatch('cfs:weapon-denied');
    expect(FakeAudioContext.oscillators).toBe(afterUnlock);

    dispatch('cfs:sound', { name: 'decision-height', preview: true });
    expect(FakeAudioContext.oscillators).toBe(afterUnlock + 2); // two warning tones
    dispatch('cfs:sound', { name: 'ui-confirm', preview: true });
    expect(FakeAudioContext.oscillators).toBe(afterUnlock + 4);
  });

  it('unlock does not enable; setEnabled(true) does, setEnabled(false) gates again', () => {
    const { dispatch } = installFakeWindow();
    const audio = new CombatAudio();
    audio.unlock();
    audio.unlock(); // every-gesture unlock must not resurrect menu sounds
    const base = FakeAudioContext.oscillators;
    dispatch('cfs:sound', { name: 'ui-confirm' });
    expect(FakeAudioContext.oscillators).toBe(base);

    audio.setEnabled(true);
    dispatch('cfs:sound', { name: 'ui-confirm' });
    expect(FakeAudioContext.oscillators).toBe(base + 2);

    audio.setEnabled(false); // pause / go home
    audio.unlock();
    dispatch('cfs:sound', { name: 'ui-confirm' });
    expect(FakeAudioContext.oscillators).toBe(base + 2);
    // …but the settings audition still works while paused/in the menu.
    dispatch('cfs:sound', { name: 'ui-confirm', preview: true });
    expect(FakeAudioContext.oscillators).toBe(base + 4);
  });

  it('preview still respects mute', () => {
    const { dispatch } = installFakeWindow();
    const audio = new CombatAudio();
    audio.setVolumes({ ...DEFAULT_AUDIO_SETTINGS, muted: true });
    audio.unlock();
    const base = FakeAudioContext.oscillators;
    dispatch('cfs:sound', { name: 'decision-height', preview: true });
    expect(FakeAudioContext.oscillators).toBe(base);
  });
});
