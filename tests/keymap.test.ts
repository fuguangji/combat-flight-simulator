import { describe, expect, it } from 'vitest';
import {
  KEYMAP, actionsForCode, bindingsForAction, findKeyConflicts,
  isActionKey, keyLabel, keymapOverlayHtml, primaryKeyLabel,
  type KeyBinding,
} from '../src/ui/keymap';

describe('keymap layout', () => {
  it('has no unmarked conflicts: one code never drives two primary actions', () => {
    expect(findKeyConflicts()).toEqual([]);
  });

  it('left-hand primaries for the weapon flow', () => {
    expect(primaryKeyLabel('fire')).toBe('Space');
    expect(primaryKeyLabel('lock-nearest')).toBe('T');
    expect(primaryKeyLabel('weapon-cycle')).toBe('Q');
    expect(primaryKeyLabel('weapon-mode')).toBe('`');
    expect(primaryKeyLabel('cannon')).toBe('左 Shift');
    expect(primaryKeyLabel('chaff')).toBe('X');
    expect(primaryKeyLabel('flare')).toBe('Z');
    expect(primaryKeyLabel('help')).toBe('?');
  });

  it('keeps every legacy key working as a marked alias', () => {
    for (const [code, action] of [
      ['KeyF', 'fire'], ['Tab', 'cycle-target'], ['KeyG', 'cannon'],
      ['KeyQ', 'weapon-cycle'], ['KeyX', 'chaff'], ['KeyZ', 'flare'],
      ['KeyJ', 'pod-jam'], ['KeyK', 'pod-laser'], ['KeyU', 'pod-scan'],
      ['KeyI', 'pod-link'], ['KeyY', 'pod-jettison'], ['KeyH', 'helmet-toggle'],
      ['KeyP', 'pause'], ['F1', 'help'],
    ] as const) {
      expect(isActionKey(code, action), `${code} -> ${action}`).toBe(true);
    }
    for (const entry of KEYMAP.filter((e) => e.role === 'alias')) {
      expect(entry.note, `${entry.action}/${entry.code}`).toBeTruthy();
    }
  });

  it('does not reuse keys already taken by flight/cockpit/MFD', () => {
    // E cockpit interact, R restart, C recenter, 1-7 MFD, arrows flight:
    // none of them may also be a weapon/target/defense key.
    const weaponCodes = new Set(KEYMAP
      .filter((e) => ['weapon', 'target', 'defense'].includes(e.category))
      .map((e) => e.code));
    for (const taken of ['KeyE', 'KeyR', 'KeyC', 'KeyW', 'KeyA', 'KeyS', 'KeyD',
      'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7',
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
      expect(weaponCodes.has(taken), taken).toBe(false);
    }
  });

  it('marks the pre-existing M/V/B and Space double duty as shared with notes', () => {
    expect(actionsForCode('KeyM').sort()).toEqual(['mfd-pod', 'panel-map']);
    expect(actionsForCode('KeyV').sort()).toEqual(['mfd-map', 'panel-nav']);
    expect(actionsForCode('KeyB').sort()).toEqual(['mfd-radar', 'panel-radar']);
    expect(actionsForCode('Space').sort()).toEqual(['confirm', 'fire']);
    for (const entry of KEYMAP.filter((e) => e.role === 'shared')) {
      expect(entry.note, `${entry.action}/${entry.code}`).toBeTruthy();
    }
  });

  it('every action has exactly one primary key', () => {
    const actions = new Set(KEYMAP.map((e) => e.action));
    for (const action of actions) {
      const primaries = bindingsForAction(action).filter((e) => e.role === 'primary');
      expect(primaries, action).toHaveLength(1);
    }
  });

  it('conflict checker catches two primaries on one code and unnoted aliases', () => {
    const bad: KeyBinding[] = [
      { action: 'a', code: 'KeyT', role: 'primary', category: 'weapon', label: 'a', description: '' },
      { action: 'b', code: 'KeyT', role: 'primary', category: 'weapon', label: 'b', description: '' },
      { action: 'c', code: 'KeyY', role: 'alias', category: 'weapon', label: 'c', description: '' },
    ];
    const conflicts = findKeyConflicts(bad);
    expect(conflicts.some((c) => c.code === 'KeyT')).toBe(true);
    expect(conflicts.some((c) => c.actions.includes('c'))).toBe(true);
    // Same code, one primary + noted alias for another action: allowed.
    const ok: KeyBinding[] = [
      { action: 'a', code: 'KeyT', role: 'primary', category: 'weapon', label: 'a', description: '' },
      { action: 'b', code: 'KeyT', role: 'shared', category: 'weapon', label: 'b', description: '', note: '情境共用' },
      { action: 'b', code: 'KeyU', role: 'primary', category: 'weapon', label: 'b', description: '' },
    ];
    expect(findKeyConflicts(ok)).toEqual([]);
  });

  it('overlay html lists sections, new keys, and legacy aliases with class hooks', () => {
    const html = keymapOverlayHtml();
    for (const cls of ['cfs-keymap-panel', 'cfs-keymap-section', 'cfs-keymap-row',
      'cfs-keymap-key', 'cfs-keymap-alias']) {
      expect(html).toContain(cls);
    }
    for (const text of ['Space', '一鍵發射', '一鍵鎖定', '舊鍵', '武器 WEAPON', '飛行 FLIGHT', '自動暫停']) {
      expect(html).toContain(text);
    }
  });

  it('key labels are human readable', () => {
    expect(keyLabel('KeyQ')).toBe('Q');
    expect(keyLabel('Digit3')).toBe('3');
    expect(keyLabel('ArrowDown')).toBe('↓');
    expect(keyLabel('Backquote')).toBe('`');
  });
});
