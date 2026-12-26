import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LAST_ACTIVE_SLOT, SAMPLE_SLOT, SCRATCH_SLOT, createEditorHistory,
  editorSlotKey, independentSlot, persistEditorConfig, pushEditorHistory,
  readLastActiveSlot, redoEditorHistory, undoEditorHistory,
  type EditorStorage,
} from '../src/editor/persistence';
import type { AircraftVisualConfig } from '../src/aircraft/builder/modularAircraft';

const BASE = 'cfs-aircraft-visual-editor-v1';

const fakeStorage = (): EditorStorage & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
};

const validConfig = (name = 'Test'): AircraftVisualConfig => ({
  version: 2,
  name,
  components: [{ id: 'aircraft-root', name: '飛機本體' }],
  parts: [{
    id: 'part-1', componentId: 'aircraft-root', shape: 'box',
    width: 1, height: 1, depth: 1, color: '#8899aa',
  }],
});

/** Exhaust length 99 is outside the validated 0.2–5 m range. */
const invalidConfig = (): AircraftVisualConfig => ({
  ...validConfig('Broken'),
  version: 3,
  exhaust: {
    nozzles: [[-3, 0, 0]],
    flameColor: '#ff7b32', coreColor: '#fff1c2', smokeColor: '#77736f',
    length: 99, width: 0.32, afterburnerMultiplier: 1.8,
    smokeDensity: 0.45, powerThreshold: 0.12,
  },
});

describe('editor autosave slots', () => {
  it('independent models persist under their custom key, else scratch', () => {
    expect(independentSlot('crotalus-21')).toBe('crotalus-21');
    expect(independentSlot(undefined)).toBe(SCRATCH_SLOT);
    expect(independentSlot('  ')).toBe(SCRATCH_SLOT);
    expect(SAMPLE_SLOT).not.toBe(SCRATCH_SLOT);
  });

  it('persist writes the slot and the last-active pointer for reload restore', () => {
    const storage = fakeStorage();
    expect(persistEditorConfig(storage, BASE, 'crotalus-21', validConfig())).toEqual({ ok: true });
    expect(storage.data.get(editorSlotKey(BASE, 'crotalus-21'))).toContain('"Test"');
    expect(readLastActiveSlot(storage, BASE)).toBe('crotalus-21');
    expect(storage.data.get(editorSlotKey(BASE, LAST_ACTIVE_SLOT))).toBe('crotalus-21');
  });

  it('an invalid config never overwrites the last good autosave', () => {
    const storage = fakeStorage();
    persistEditorConfig(storage, BASE, 'aquila-22', validConfig('Good'));
    const result = persistEditorConfig(storage, BASE, 'aquila-22', invalidConfig());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('尾焰長度');
    // The good save (and the pointer) survive: reload restores the model
    // instead of rejecting the whole config and showing an empty editor.
    expect(storage.data.get(editorSlotKey(BASE, 'aquila-22'))).toContain('"Good"');
    expect(readLastActiveSlot(storage, BASE)).toBe('aquila-22');
  });

  it('storage failures are reported, not thrown', () => {
    const broken: EditorStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    expect(persistEditorConfig(broken, BASE, SCRATCH_SLOT, validConfig()).ok).toBe(false);
    expect(readLastActiveSlot(broken, BASE)).toBeNull();
  });
});

describe('editor undo history', () => {
  it('a freshly loaded model has nothing to undo (no cross-model undo)', () => {
    const history = createEditorHistory('model-b');
    expect(undoEditorHistory(history)).toBeUndefined();
    pushEditorHistory(history, 'model-b-edited');
    expect(undoEditorHistory(history)).toBe('model-b');
    expect(undoEditorHistory(history)).toBeUndefined();
    expect(redoEditorHistory(history)).toBe('model-b-edited');
    expect(redoEditorHistory(history)).toBeUndefined();
  });

  it('pushing after undo drops the redo tail and caps the length', () => {
    const history = createEditorHistory(0);
    for (let i = 1; i <= 70; i++) pushEditorHistory(history, i);
    expect(history.entries).toHaveLength(60);
    expect(history.entries[history.index]).toBe(70);
    undoEditorHistory(history);
    pushEditorHistory(history, 999);
    expect(redoEditorHistory(history)).toBeUndefined();
    expect(history.entries[history.index]).toBe(999);
  });
});

describe('editor main wiring regressions', () => {
  // src/editor/main.ts is DOM wiring with no node harness; pin the branches
  // (same pattern as tests/playSetup.test.ts).
  const main = readFileSync(new URL('../src/editor/main.ts', import.meta.url), 'utf8');

  it('loadConfig resets history and derives the autosave slot', () => {
    expect(main).toMatch(/const loadConfig = \(input: AircraftVisualInput, message: string, slot\?: string\)/);
    expect(main).toMatch(/persistSlot = slot \?\? \(IS_MISSILE_EDITOR/);
    expect(main).toMatch(/resetHistory\(\); persist\(\);/);
    expect(main).not.toMatch(/saveHistory\(\); persist\(\);\n  renderPartsList\(\); fillInspector\(\); renderModel\(\);\n  notify\(message\);/);
  });

  it('startup restores the last-active slot, independent models included', () => {
    expect(main).toMatch(/readLastActiveSlot\(localStorage, STORAGE_KEY\)/);
    expect(main).toMatch(/independentStored/);
    expect(main).toMatch(/persistSlot = lastSlot;/);
  });

  it('the sample reads back its own slot instead of overwriting edits', () => {
    expect(main).toMatch(/storedVisual\(SAMPLE_SLOT\)/);
    expect(main).toMatch(/SAMPLE_SLOT\);/);
  });
});
