import {
  validateAircraftVisualConfig,
  type AircraftVisualConfig,
} from '../aircraft/builder/modularAircraft';

/**
 * Editor autosave + undo-history state, split out of main.ts so the
 * data-loss rules are unit-testable:
 *
 * - History belongs to ONE loaded model. Loading another model resets it,
 *   so undo can never resurrect the previous model's config into the
 *   current model's autosave slot.
 * - Every model persists under its own slot: registered aircraft / missile
 *   id, the independent model's custom aircraftKey, `scratch-sample` for
 *   the built-in example, or `scratch` for a keyless independent model.
 *   A `last-active` pointer records the slot so a reload restores the
 *   model that was actually being edited (independent models included).
 * - A config that fails validation is NEVER written: out-of-range values
 *   typed into the inspector would otherwise overwrite the last good
 *   autosave and the whole model would vanish on reload (startup
 *   normalization rejects it). The caller surfaces the reason instead.
 */

export interface EditorStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const SCRATCH_SLOT = 'scratch';
export const SAMPLE_SLOT = 'scratch-sample';
export const LAST_ACTIVE_SLOT = 'last-active';

export const editorSlotKey = (baseKey: string, slot: string): string =>
  `${baseKey}:${slot}`;

/** Slot for a standalone (non-registered) model: its custom key, else scratch. */
export function independentSlot(aircraftKey: string | undefined): string {
  const key = aircraftKey?.trim();
  return key ? key : SCRATCH_SLOT;
}

export type PersistResult = { ok: true } | { ok: false; error: string };

/**
 * Validate, then write `config` under `slot` and point `last-active` at it.
 * Invalid configs and storage failures write nothing, preserving the last
 * good autosave.
 */
export function persistEditorConfig(
  storage: EditorStorage,
  baseKey: string,
  slot: string,
  config: AircraftVisualConfig,
): PersistResult {
  try {
    validateAircraftVisualConfig(config);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '模型驗證失敗' };
  }
  try {
    storage.setItem(editorSlotKey(baseKey, slot), JSON.stringify(config));
    storage.setItem(editorSlotKey(baseKey, LAST_ACTIVE_SLOT), slot);
  } catch {
    return { ok: false, error: '本機儲存不可用；請記得匯出 JSON' };
  }
  return { ok: true };
}

/** The slot edited last session, or null when unknown/unreadable. */
export function readLastActiveSlot(storage: EditorStorage, baseKey: string): string | null {
  try {
    return storage.getItem(editorSlotKey(baseKey, LAST_ACTIVE_SLOT));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Undo history (one model at a time; see reset on load in main.ts)
// ---------------------------------------------------------------------------

export interface EditorHistory<T> {
  entries: T[];
  index: number;
}

/** Fresh history whose only entry is the just-loaded model: undo is empty. */
export function createEditorHistory<T>(initial: T): EditorHistory<T> {
  return { entries: [initial], index: 0 };
}

export function pushEditorHistory<T>(
  history: EditorHistory<T>,
  entry: T,
  cap = 60,
): void {
  history.entries = history.entries.slice(0, history.index + 1);
  history.entries.push(entry);
  if (history.entries.length > cap) history.entries.shift();
  history.index = history.entries.length - 1;
}

/** Step back; returns the entry to restore, or undefined at the start. */
export function undoEditorHistory<T>(history: EditorHistory<T>): T | undefined {
  if (history.index <= 0) return undefined;
  history.index -= 1;
  return history.entries[history.index];
}

/** Step forward; returns the entry to restore, or undefined at the end. */
export function redoEditorHistory<T>(history: EditorHistory<T>): T | undefined {
  if (history.index >= history.entries.length - 1) return undefined;
  history.index += 1;
  return history.entries[history.index];
}
