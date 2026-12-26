import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Health-check regressions in src/main.ts DOM wiring (no node harness for
 * the boot function; source assertions pin the exact branches, same pattern
 * as tests/playSetup.test.ts and tests/keymap.test.ts).
 */
const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

const block = (start: string, length = 700): string => {
  const index = main.indexOf(start);
  expect(index, start).toBeGreaterThanOrEqual(0);
  return main.slice(index, index + length);
};

describe('main.ts audio / overlay wiring regressions', () => {
  it('resumeFlight re-enables environment audio like pauseFlight disabled it', () => {
    const pause = block('const pauseFlight');
    expect(pause).toContain('environmentAudio.setEnabled(false)');
    const resume = block('const resumeFlight');
    expect(resume).toContain('engineAudio.setEnabled(true)');
    // Regression: environment audio stayed off forever after one pause.
    expect(resume).toContain('environmentAudio.setEnabled(true)');
    expect(resume).toContain('combatAudio.setEnabled(true)');
  });

  it('settings audition emits preview sounds (audible in the menu)', () => {
    const testButton = block("getElementById('btn-audio-test')");
    expect(testButton).toContain("emitSound('decision-height', { preview: true })");
    expect(testButton).toContain("emitSound('ui-confirm', { preview: true })");
  });

  it('canopy hold-to-confirm overlay closes on restart and go-home', () => {
    expect(block('const beginFlight')).toContain('closeCanopyConfirm()');
    expect(block('const goHome')).toContain('closeCanopyConfirm()');
  });

  it('effects-quality setting goes through the throw-safe storage helpers', () => {
    expect(main).toContain('storedEffectsQuality()');
    expect(main).toContain('clearEffectsQuality()');
    expect(main).not.toContain('window.localStorage.getItem(EFFECTS_QUALITY_KEY)');
    expect(main).not.toContain('window.localStorage.removeItem(EFFECTS_QUALITY_KEY)');
  });
});
