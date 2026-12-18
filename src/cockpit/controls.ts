/**
 * Physical cockpit control catalogue (2026-12-18 實體化).
 *
 * Single list of every clickable / draggable control that lives on the 3D
 * airframe. `sceneControls.ts` builds one mesh + enlarged hit proxy per entry,
 * `layout.ts` (`controlPlacements`) gives each entry its body-frame position,
 * and the tutorial / tests reference controls by `id`:
 * - highlight request:  window 'cfs:cockpit-highlight' { id: string | null }
 * - activation report:  window 'cfs:cockpit-control'   { id, action }
 * - switch sound:       window 'cfs:sound'             { name, variant }
 */
export type CockpitControlKind = 'switch' | 'button' | 'knob' | 'softkey' | 'throttle';
export type CockpitSoundName = 'switch' | 'knob' | 'mfd-beep';

export interface CockpitControlSpec {
  /** Stable id used by layout placements, highlight events and the tutorial. */
  id: string;
  /** Short English label printed on the physical control. */
  en: string;
  /** Traditional-Chinese label printed under the English one. */
  zh: string;
  kind: CockpitControlKind;
  /** What activating it does (human-readable, for tests / tutorial copy). */
  action: string;
  /** Sound dispatched on activation ('cfs:sound'). */
  sound: CockpitSoundName;
  /** Toggle controls keep an ON pose + LED; momentary ones only blink. */
  toggle?: boolean;
}

const S = (
  id: string, en: string, zh: string, kind: CockpitControlKind,
  action: string, sound: CockpitSoundName, toggle = false,
): CockpitControlSpec => ({ id, en, zh, kind, action, sound, toggle });

export const COCKPIT_CONTROLS: readonly CockpitControlSpec[] = [
  // ---- existing flight switch bank (front panel, below the MFDs) ----
  S('AUTO', 'AUTO', '自動駕駛', 'switch', '切換自動駕駛（cfs:autopilot-toggle）', 'switch', true),
  S('GEAR', 'GEAR', '起落架', 'switch', '收放起落架（cfs:gear-toggle）', 'switch', true),
  S('CANOPY', 'CANOPY', '座艙罩', 'switch', '開關座艙罩（cfs:canopy-toggle）', 'switch', true),
  S('WAYPOINT', 'WPT', '下一航點', 'switch', '切換到下一個航點（#nav-next）', 'switch'),
  S('AIRFIELD', 'FIELD', '機場航艦', 'switch', '循環選取機場／航艦（#nav-site）', 'switch'),
  S('APPROACH', 'APP', '降落引導', 'switch', '開關降落引導（#landing-guide-toggle）', 'switch', true),
  // ---- autopilot knobs (centre column) ----
  S('AP-ALT', 'AP ALT', '目標高度', 'knob', '調整自動駕駛目標高度（#ap-alt）', 'knob'),
  S('AP-HDG', 'AP HDG', '目標航向', 'knob', '調整自動駕駛目標航向（#ap-hdg）', 'knob'),
  S('AP-THR', 'AP THR', '巡航油門', 'knob', '調整自動駕駛巡航油門（#ap-thr）', 'knob'),
  // ---- left console: radar ----
  S('RADAR', 'RADAR', '雷達開關', 'switch', '開關雷達（cfs:radar-power＋面板狀態）', 'switch', true),
  S('RNG', 'RNG', '雷達範圍', 'knob', '調整雷達範圍（#lock-range）', 'knob'),
  S('SENS', 'SENS', '靈敏度', 'knob', '調整雷達靈敏度（#lock-sens）', 'knob'),
  // ---- lower front panel: weapons row ----
  S('WPN', 'WPN', '武器選擇', 'button', '循環切換武器（cfs:weapon-cycle）', 'switch'),
  S('TGT', 'TGT', '目標切換', 'button', '切換雷達目標（cfs:cycle-target）', 'switch'),
  S('LOCK', 'LOCK', '鎖定', 'button', '鎖定／解除鎖定目標（#focus-state）', 'switch', true),
  S('FIRE', 'FIRE', '發射', 'button', '發射選定武器（cfs:missile-launch）', 'switch'),
  S('GUN', 'GUN', '機炮', 'button', '機炮短射（cfs:cannon-trigger）', 'switch'),
  S('CHAFF', 'CHAFF', '干擾絲', 'button', '投放干擾絲（cfs:countermeasure-request chaff）', 'switch'),
  S('FLARE', 'FLARE', '熱焰彈', 'button', '投放熱焰彈（cfs:countermeasure-request flare）', 'switch'),
  // ---- right console (beside the throttle) ----
  S('ILS', 'ILS', '盲降啟用', 'button', '啟用盲降進場並切到 ILS 頁（#landing-guide-toggle）', 'switch', true),
  S('GA', 'G/A', '重飛', 'button', '重飛：解除自動降落並推油門', 'switch'),
  S('THROTTLE', 'THR', '油門桿', 'throttle', '拖曳調整油門（cfs:throttle-set）', 'knob'),
  // ---- pod active-mode controls (batch B) ----
  S('JAM', 'JAM', '電戰干擾', 'button', '循環電戰莢艙模式：待命→低功率→高功率（cfs:pod-action jam）', 'switch', true),
  S('SCAN', 'SCAN', '偵照掃描', 'button', '循環偵照莢艙掃描：被動→主動（cfs:pod-action scan）', 'switch', true),
  S('LINK', 'LINK', '資料鏈', 'button', '循環資料鏈莢艙：待命→主動共享（cfs:pod-action link）', 'switch', true),
  S('LASER', 'LASER', '雷射照射', 'button', '開關標定莢艙雷射照射（cfs:pod-action laser）', 'switch', true),
  S('ZOOM', 'ZOOM', '莢艙變焦', 'button', '循環標定莢艙相機倍率（cfs:pod-action zoom）', 'mfd-beep'),
  S('JETTISON', 'JETT', '拋棄副油箱', 'button', '拋棄副油箱（不可回收，cfs:pod-action jettison）', 'switch'),
  S('HMD', 'HMD', '頭盔瞄準', 'button', '開關頭盔自瞄機炮（cfs:helmet-toggle）', 'switch', true),
  // ---- MFD bezel soft keys (physical keys beside the glass) ----
  S('MFD-MAP', 'MAP', '地圖頁', 'softkey', '左 MFD 切到導航地圖頁（cfs:mfd-page map）', 'mfd-beep'),
  S('MFD-POD', 'POD', '莢艙頁', 'softkey', '左 MFD 切到莢艙攝影頁（cfs:mfd-page pod）', 'mfd-beep'),
  S('NAV', 'NAV', '導航切換', 'button', '開關導航／地圖顯示並切到地圖頁', 'switch', true),
  S('MFD-RADAR', 'RADAR', '雷達頁', 'softkey', '右 MFD 切到雷達頁（cfs:mfd-page radar）', 'mfd-beep'),
  S('MFD-FLIGHT', 'FLT', '飛行頁', 'softkey', '右 MFD 切到飛行資料頁（cfs:mfd-page flight）', 'mfd-beep'),
  S('MFD-STORES', 'STOR', '武器頁', 'softkey', '右 MFD 切到武器／掛載頁（cfs:mfd-page stores）', 'mfd-beep'),
  S('MFD-ILS', 'ILS', '進場頁', 'softkey', '右 MFD 切到 ILS 進場頁（cfs:mfd-page ils）', 'mfd-beep'),
  S('MFD-SYS', 'SYS', '系統頁', 'softkey', '右 MFD 切到系統狀態頁（cfs:mfd-page sys）', 'mfd-beep'),
  S('PAGE', 'PAGE', '切換頁面', 'softkey', '循環切換右 MFD 頁面', 'mfd-beep'),
];

export const COCKPIT_CONTROL_IDS: readonly string[] = COCKPIT_CONTROLS.map((c) => c.id);

export function cockpitControl(id: string): CockpitControlSpec | undefined {
  return COCKPIT_CONTROLS.find((c) => c.id === id);
}
