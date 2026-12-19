/**
 * Keyboard layout — single source of truth for every key binding in the game.
 *
 * Design (2026-12-19, from pilot feedback that the weapon flow was complex):
 * the left hand stays around WASD. The three actions used every engagement
 * sit under the strongest fingers without leaving the throttle/yaw keys:
 *   Space  一鍵發射 (thumb, fires the current weapon mode)
 *   T      一鍵鎖定 (index finger, nearest hostile + request lock)
 *   Q      切換彈種 (ring finger, unchanged)
 *   `      機炮／飛彈模式切換 (pinky, left of 1)
 *   Shift / G  按住機炮 (pinky / index)
 *   X / Z  干擾絲／熱焰彈 (already on the left bottom row, unchanged)
 * Keys that were already taken were NOT reused: E = cockpit interaction,
 * R = restart, C = look recenter, V/B/M = panels + MFD pages, 1–7 = MFD
 * pages, arrows = pitch/roll. Every pre-existing key keeps working: old
 * primaries that moved (F fire, Tab cycle target) stay as `alias` entries
 * with a migration note, and the help overlay shows them as 舊鍵.
 *
 * `role` semantics for the conflict check:
 *  - primary: the recommended key for the action.
 *  - alias:   an older/alternate key for the SAME action (must carry `note`).
 *  - shared:  a code that intentionally drives two actions at once
 *             (pre-existing M/V/B panel+MFD double duty; Space confirm is
 *             context-scoped to menus). Must carry `note` explaining why.
 * A code bound to two different actions is a conflict unless at most one of
 * the entries is `primary` and every other entry is alias/shared with a note.
 */

export type KeyCategory =
  | 'flight' // 飛行
  | 'weapon' // 武器
  | 'target' // 目標／鎖定
  | 'defense' // 反制
  | 'pod' // 莢艙／頭盔（進階）
  | 'display' // 顯示／MFD
  | 'system'; // 系統

export const KEY_CATEGORY_LABELS: Record<KeyCategory, string> = {
  flight: '飛行 FLIGHT',
  weapon: '武器 WEAPON',
  target: '目標／鎖定 TARGET',
  defense: '反制 DEFENSE',
  pod: '莢艙／頭盔 PODS（進階）',
  display: '顯示／MFD DISPLAY',
  system: '系統 SYSTEM',
};

export type KeyRole = 'primary' | 'alias' | 'shared';

export interface KeyBinding {
  /** Stable action id (never rename: saves/docs may reference it). */
  action: string;
  /** KeyboardEvent.code. */
  code: string;
  role: KeyRole;
  category: KeyCategory;
  /** Short Traditional-Chinese label for the action. */
  label: string;
  /** One-line explanation shown in the help overlay. */
  description: string;
  /** Required for alias/shared: migration or double-duty explanation. */
  note?: string;
  /** When the binding is live, if not always (e.g. 'flying', 'menu'). */
  context?: string;
}

const b = (binding: KeyBinding): KeyBinding => binding;

export const KEYMAP: readonly KeyBinding[] = [
  // ---- 飛行（不變） -------------------------------------------------------
  b({ action: 'pitch-up', code: 'ArrowDown', role: 'primary', category: 'flight', label: '拉桿抬頭', description: '方向鍵 ↓（拉桿）' }),
  b({ action: 'pitch-down', code: 'ArrowUp', role: 'primary', category: 'flight', label: '推桿低頭', description: '方向鍵 ↑（推桿）' }),
  b({ action: 'roll-left', code: 'ArrowLeft', role: 'primary', category: 'flight', label: '左滾轉', description: '方向鍵 ←' }),
  b({ action: 'roll-right', code: 'ArrowRight', role: 'primary', category: 'flight', label: '右滾轉', description: '方向鍵 →' }),
  b({ action: 'yaw-left', code: 'KeyA', role: 'primary', category: 'flight', label: '方向舵左', description: 'A' }),
  b({ action: 'yaw-right', code: 'KeyD', role: 'primary', category: 'flight', label: '方向舵右', description: 'D' }),
  b({ action: 'throttle-up', code: 'KeyW', role: 'primary', category: 'flight', label: '油門增加', description: '按住 W' }),
  b({ action: 'throttle-down', code: 'KeyS', role: 'primary', category: 'flight', label: '油門減少', description: '按住 S' }),
  b({ action: 'cockpit-interact', code: 'KeyE', role: 'primary', category: 'flight', label: '座艙互動', description: '準星對準實體按鈕後按 E（或點擊）' }),
  b({ action: 'look-recenter', code: 'KeyC', role: 'primary', category: 'flight', label: '視角回正', description: 'C 把頭轉回正前方' }),

  // ---- 武器（新佈局核心） -------------------------------------------------
  b({
    action: 'fire', code: 'Space', role: 'primary', category: 'weapon', label: '一鍵發射',
    description: '發射目前模式：飛彈模式自動選彈後發射（條件不足會提示下一步）；機炮模式按住連發',
    context: 'flying',
  }),
  b({
    action: 'fire', code: 'KeyF', role: 'alias', category: 'weapon', label: '一鍵發射（飛彈）',
    description: '直接發射飛彈（同 Space 的飛彈模式）',
    note: '舊鍵保留：F 原為發射鍵，現與 Space 相同且會自動選彈；新佈局建議 Space（拇指，不離開 WASD）',
    context: 'flying',
  }),
  b({
    action: 'weapon-cycle', code: 'KeyQ', role: 'primary', category: 'weapon', label: '切換彈種',
    description: '循環切換有彈藥的飛彈（手動覆寫自動選彈）；同時切回飛彈模式',
    context: 'flying',
  }),
  b({
    action: 'weapon-mode', code: 'Backquote', role: 'primary', category: 'weapon', label: '機炮／飛彈模式',
    description: '` 切換 Space 要發射的是機炮還是飛彈',
    context: 'flying',
  }),
  b({
    action: 'cannon', code: 'ShiftLeft', role: 'primary', category: 'weapon', label: '機炮（按住）',
    description: '按住左 Shift 連發機炮（小指，不離開 WASD）',
    context: 'flying',
  }),
  b({
    action: 'cannon', code: 'KeyG', role: 'alias', category: 'weapon', label: '機炮（按住）',
    description: '按住 G 連發機炮',
    note: '舊鍵保留：G 原為機炮鍵；新佈局建議左 Shift 或機炮模式下按住 Space',
    context: 'flying',
  }),

  // ---- 目標／鎖定 ---------------------------------------------------------
  b({
    action: 'lock-nearest', code: 'KeyT', role: 'primary', category: 'target', label: '一鍵鎖定',
    description: '自動選最近敵對目標並請求鎖定；已鎖定中再按 T 換下一個最近敵機',
    context: 'flying',
  }),
  b({
    action: 'cycle-target', code: 'Tab', role: 'primary', category: 'target', label: '循環切換目標',
    description: '依序切換接觸點（手動選取，不自動鎖定）',
    note: '舊鍵保留：Tab 原為切目標鍵；日常建議 T 一鍵鎖定（自動選最近敵機＋鎖定），Tab 留給手動逐一選取',
    context: 'flying',
  }),

  // ---- 反制（已在左手底排，不變） -----------------------------------------
  b({ action: 'chaff', code: 'KeyX', role: 'primary', category: 'defense', label: '干擾絲 CHAFF', description: 'X 施放（對雷達導彈）', context: 'flying' }),
  b({ action: 'flare', code: 'KeyZ', role: 'primary', category: 'defense', label: '熱焰彈 FLARE', description: 'Z 施放（對紅外導彈）', context: 'flying' }),

  // ---- 莢艙／頭盔（進階，右手區不變） --------------------------------------
  b({ action: 'pod-jam', code: 'KeyJ', role: 'primary', category: 'pod', label: '電戰莢艙 JAM', description: 'J 切換干擾模式', context: 'flying' }),
  b({ action: 'pod-laser', code: 'KeyK', role: 'primary', category: 'pod', label: '雷射指示 LASER', description: 'K 開關雷射照射', context: 'flying' }),
  b({ action: 'pod-scan', code: 'KeyU', role: 'primary', category: 'pod', label: '偵察莢艙 SCAN', description: 'U 切換掃描模式', context: 'flying' }),
  b({ action: 'pod-link', code: 'KeyI', role: 'primary', category: 'pod', label: '數據鏈 LINK', description: 'I 切換數據鏈模式', context: 'flying' }),
  b({ action: 'pod-jettison', code: 'KeyY', role: 'primary', category: 'pod', label: '拋棄副油箱', description: 'Y 拋棄外掛油箱', context: 'flying' }),
  b({ action: 'helmet-toggle', code: 'KeyH', role: 'primary', category: 'pod', label: '頭盔瞄準開關', description: 'H 開關頭盔瞄準（HMD）', context: 'flying' }),

  // ---- 顯示／MFD ----------------------------------------------------------
  // M/V/B pre-existing double duty: panel toggle + MFD page in one press.
  b({ action: 'panel-map', code: 'KeyM', role: 'primary', category: 'display', label: '地圖面板', description: 'M 開關地圖面板' }),
  b({
    action: 'mfd-pod', code: 'KeyM', role: 'shared', category: 'display', label: 'MFD 莢艙頁',
    description: 'M 同時把 MFD 切到莢艙頁',
    note: '既有雙重功能：M 一按同時開關地圖面板並切 MFD 莢艙頁（數字鍵 2 只切頁）',
  }),
  b({ action: 'panel-nav', code: 'KeyV', role: 'primary', category: 'display', label: '導航面板', description: 'V 開關導航面板' }),
  b({
    action: 'mfd-map', code: 'KeyV', role: 'shared', category: 'display', label: 'MFD 地圖頁',
    description: 'V 同時把 MFD 切到地圖頁',
    note: '既有雙重功能：V 一按同時開關導航面板並切 MFD 地圖頁（數字鍵 1 只切頁）',
  }),
  b({ action: 'panel-radar', code: 'KeyB', role: 'primary', category: 'display', label: '雷達面板', description: 'B 開關雷達接觸面板' }),
  b({
    action: 'mfd-radar', code: 'KeyB', role: 'shared', category: 'display', label: 'MFD 雷達頁',
    description: 'B 同時把 MFD 切到雷達頁',
    note: '既有雙重功能：B 一按同時開關雷達面板並切 MFD 雷達頁（數字鍵 3 只切頁）',
  }),
  b({ action: 'mfd-map', code: 'Digit1', role: 'primary', category: 'display', label: 'MFD 地圖頁', description: '1 切 MFD 地圖頁' }),
  b({ action: 'mfd-pod', code: 'Digit2', role: 'primary', category: 'display', label: 'MFD 莢艙頁', description: '2 切 MFD 莢艙頁' }),
  b({ action: 'mfd-radar', code: 'Digit3', role: 'primary', category: 'display', label: 'MFD 雷達頁', description: '3 切 MFD 雷達頁' }),
  b({ action: 'mfd-flight', code: 'Digit4', role: 'primary', category: 'display', label: 'MFD 飛行頁', description: '4 切 MFD 飛行頁' }),
  b({ action: 'mfd-stores', code: 'Digit5', role: 'primary', category: 'display', label: 'MFD 武器頁', description: '5 切 MFD 武器頁' }),
  b({ action: 'mfd-ils', code: 'Digit6', role: 'primary', category: 'display', label: 'MFD ILS 頁', description: '6 切 MFD ILS 頁' }),
  b({ action: 'mfd-zoom', code: 'KeyL', role: 'primary', category: 'display', label: 'MFD 放大檢視', description: 'L 放大／關閉 MFD 檢視' }),
  b({ action: 'mfd-sys', code: 'Digit7', role: 'primary', category: 'display', label: 'MFD 系統頁', description: '7 切 MFD 系統頁' }),

  // ---- 系統 ---------------------------------------------------------------
  b({ action: 'help', code: 'Slash', role: 'primary', category: 'system', label: '按鍵說明', description: '?（Shift+/）開關按鍵說明浮層' }),
  b({
    action: 'help', code: 'F1', role: 'alias', category: 'system', label: '按鍵說明',
    description: 'F1 開關按鍵說明浮層',
    note: 'F1 為 ? 的備用鍵（部分鍵盤 ? 需要 Shift）',
  }),
  b({ action: 'pause', code: 'Escape', role: 'primary', category: 'system', label: '暫停／繼續', description: 'Esc 暫停或繼續' }),
  b({
    action: 'pause', code: 'KeyP', role: 'alias', category: 'system', label: '暫停／繼續',
    description: 'P 暫停或繼續',
    note: '舊鍵保留：P 原為暫停鍵，與 Esc 相同',
  }),
  b({ action: 'restart', code: 'KeyR', role: 'primary', category: 'system', label: '重新開始', description: 'R 重新開始飛行' }),
  b({ action: 'tutorial-skip', code: 'KeyN', role: 'primary', category: 'system', label: '略過教學步驟', description: 'N 略過目前教學步驟', context: 'flying' }),
  b({ action: 'confirm', code: 'Enter', role: 'primary', category: 'system', label: '確認', description: 'Enter 確認目前畫面的主要動作（選單開始／暫停繼續／教學下一步）' }),
  b({
    action: 'confirm', code: 'Space', role: 'shared', category: 'system', label: '確認（選單）',
    description: '選單／暫停／墜毀畫面按 Space 確認；飛行中 Space 改為發射',
    note: '情境共用：Space 飛行中是一鍵發射，非飛行畫面才是確認（Enter 永遠是確認）',
    context: 'menu',
  }),
];

/** Human-readable key name for a KeyboardEvent.code. */
const CODE_LABELS: Record<string, string> = {
  Space: 'Space', Tab: 'Tab', Escape: 'Esc', Enter: 'Enter', Backquote: '`',
  ShiftLeft: '左 Shift', ShiftRight: '右 Shift', Slash: '?', F1: 'F1',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
};

export function keyLabel(code: string): string {
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

export function bindingsForAction(action: string, bindings: readonly KeyBinding[] = KEYMAP): KeyBinding[] {
  return bindings.filter((entry) => entry.action === action);
}

/** The recommended key label for an action, e.g. primaryKeyLabel('fire') === 'Space'. */
export function primaryKeyLabel(action: string, bindings: readonly KeyBinding[] = KEYMAP): string {
  const primary = bindings.find((entry) => entry.action === action && entry.role === 'primary');
  return primary ? keyLabel(primary.code) : action;
}

/** True when `code` triggers `action` (primary, alias, or shared). */
export function isActionKey(code: string, action: string, bindings: readonly KeyBinding[] = KEYMAP): boolean {
  return bindings.some((entry) => entry.action === action && entry.code === code);
}

/** All actions a code triggers (usually one; M/V/B and Space return two). */
export function actionsForCode(code: string, bindings: readonly KeyBinding[] = KEYMAP): string[] {
  return bindings.filter((entry) => entry.code === code).map((entry) => entry.action);
}

export interface KeyConflict {
  code: string;
  actions: string[];
  reason: string;
}

/**
 * Pure conflict check: a code driving two different actions is a conflict
 * unless at most one entry is `primary` and every non-primary entry is an
 * alias/shared entry carrying an explanatory note. Also flags actions with
 * no primary key and alias/shared entries missing their note.
 */
export function findKeyConflicts(bindings: readonly KeyBinding[] = KEYMAP): KeyConflict[] {
  const conflicts: KeyConflict[] = [];
  const byCode = new Map<string, KeyBinding[]>();
  for (const entry of bindings) {
    const list = byCode.get(entry.code) ?? [];
    list.push(entry);
    byCode.set(entry.code, list);
    if (entry.role !== 'primary' && !entry.note) {
      conflicts.push({
        code: entry.code, actions: [entry.action],
        reason: `${entry.action} 的 ${entry.role} 綁定缺少遷移／共用說明 (note)`,
      });
    }
  }
  for (const [code, entries] of byCode) {
    const actions = [...new Set(entries.map((entry) => entry.action))];
    if (actions.length < 2) continue;
    const primaries = entries.filter((entry) => entry.role === 'primary');
    const explained = entries.every((entry) => entry.role === 'primary' || Boolean(entry.note));
    if (primaries.length > 1 || !explained) {
      conflicts.push({
        code, actions,
        reason: `${keyLabel(code)} 同時綁定 ${actions.join('、')}，且非已標示的別名／共用`,
      });
    }
  }
  const actions = new Set(bindings.map((entry) => entry.action));
  for (const action of actions) {
    if (!bindings.some((entry) => entry.action === action && entry.role === 'primary')) {
      conflicts.push({ code: '', actions: [action], reason: `${action} 沒有 primary 鍵` });
    }
  }
  return conflicts;
}

const escapeHtml = (text: string): string => text
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Help-overlay markup grouped by category. Class names (for style.css):
 * cfs-keymap-overlay / cfs-keymap-panel / cfs-keymap-title /
 * cfs-keymap-section / cfs-keymap-section-title / cfs-keymap-row /
 * cfs-keymap-key / cfs-keymap-label / cfs-keymap-desc / cfs-keymap-alias.
 * Inline styles keep it readable before coordinator CSS lands.
 */
export function keymapOverlayHtml(bindings: readonly KeyBinding[] = KEYMAP): string {
  const categories = Object.keys(KEY_CATEGORY_LABELS) as KeyCategory[];
  const sections = categories.map((category) => {
    const rows = bindings
      .filter((entry) => entry.category === category)
      .map((entry) => {
        const alias = entry.role === 'shared'
          ? ' <span class="cfs-keymap-alias">共用</span>'
          : entry.role === 'alias' || entry.note?.startsWith('舊鍵')
            ? ' <span class="cfs-keymap-alias">舊鍵</span>' : '';
        const note = entry.note ? `<div class="cfs-keymap-desc">${escapeHtml(entry.note)}</div>` : '';
        return `<div class="cfs-keymap-row" style="display:flex;gap:10px;padding:3px 0;align-items:baseline">`
          + `<kbd class="cfs-keymap-key" style="min-width:64px;text-align:center;border:1px solid rgba(125,255,154,.4);border-radius:4px;padding:2px 6px;font:600 12px ui-monospace,monospace;color:#7dff9a">${escapeHtml(keyLabel(entry.code))}</kbd>`
          + `<div><span class="cfs-keymap-label" style="font-weight:600">${escapeHtml(entry.label)}</span>${alias}`
          + `<div class="cfs-keymap-desc" style="opacity:.75;font-size:12px">${escapeHtml(entry.description)}</div>${note}</div></div>`;
      })
      .join('');
    return `<section class="cfs-keymap-section" style="margin:12px 0">`
      + `<h3 class="cfs-keymap-section-title" style="margin:0 0 6px;font-size:13px;letter-spacing:.08em;color:#7dff9a">${KEY_CATEGORY_LABELS[category]}</h3>${rows}</section>`;
  }).join('');
  return `<div class="cfs-keymap-panel" role="dialog" aria-label="按鍵說明" `
    + `style="max-width:min(680px,92vw);max-height:88vh;overflow:auto;background:rgba(4,18,10,.94);color:#d9f7e1;`
    + `border:1px solid rgba(125,255,154,.45);border-radius:10px;padding:18px 22px;font:14px/1.5 system-ui,sans-serif">`
    + `<h2 class="cfs-keymap-title" style="margin:0 0 4px;font-size:18px">按鍵說明 KEYMAP</h2>`
    + `<div class="cfs-keymap-desc" style="opacity:.8;font-size:13px">左手集中佈局：Space 發射 · T 鎖定 · Q 切彈 · \` 機炮/飛彈 · Shift 機炮 · X/Z 反制。舊鍵（F、Tab、G…）仍可用。按 ? 或 F1 關閉。飛行中開啟說明會自動暫停，關閉後恢復。</div>`
    + `${sections}</div>`;
}

/** Create (but do not attach) the help overlay element; caller toggles `hidden`. */
export function createKeymapOverlay(bindings: readonly KeyBinding[] = KEYMAP): HTMLDivElement {
  const overlay = document.createElement('div');
  overlay.className = 'cfs-keymap-overlay';
  overlay.id = 'cfs-keymap-overlay';
  overlay.hidden = true;
  overlay.style.cssText = 'position:fixed;inset:0;z-index:60;display:flex;align-items:center;'
    + 'justify-content:center;background:rgba(0,0,0,.45);pointer-events:auto';
  overlay.innerHTML = keymapOverlayHtml(bindings);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) {
      overlay.hidden = true;
      window.dispatchEvent(new CustomEvent('cfs:keymap-overlay', { detail: { open: false } }));
    }
  });
  return overlay;
}
