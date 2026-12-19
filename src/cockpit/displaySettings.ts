/**
 * 座艙顯示設定：座艙亮度 / MFD 亮度 / 字級（純邏輯 + localStorage 持久化）。
 *
 * 背景（使用者實機回饋「座艙太黑、MFD 吃力」）：Blender 座艙材質 base color
 * 線性值僅約 0.012–0.04（cockpit_panel_mat / panel_light / black），且金屬度
 * 0.4–0.6 在沒有環境貼圖的場景裡幾乎不反射漫射光；原本只有 Hemisphere +
 * 兩盞外部 Directional，面板朝向飛行員吃不到足夠光，再被 ACES tone mapping
 * 壓暗。修法是座艙內補光（ambient + 飛行員頭部上方的 point light）+ 材質
 * 色彩/背光 emissive 提升 + 曝光微調，全部由這裡的設定控制，預設明顯比
 * 舊版亮，日夜皆可讀（補光固定在座艙座標，不隨外界日夜變化）。
 *
 * Coordinator integration:
 *   import { loadDisplaySettings, applyDisplaySettings, DISPLAY_SETTINGS_EVENT }
 *     from './cockpit/displaySettings';
 *   const s = loadDisplaySettings();           // 初始值（已 clamp）
 *   applyDisplaySettings({ ...s, cockpitBrightness: 1.6 }); // 存檔 + 廣播事件，座艙/MFD/HUD 即時套用
 *   window.addEventListener(DISPLAY_SETTINGS_EVENT, (e) => { ... e.detail ... });
 */

export interface DisplaySettings {
  /** 座艙內照明倍率（補光強度、材質提亮、曝光）。 */
  cockpitBrightness: number;
  /** MFD 玻璃亮度倍率（MeshBasicMaterial color scalar，可 >1）。 */
  mfdBrightness: number;
  /** MFD / HUD 字級倍率。 */
  fontScale: number;
}

export const DISPLAY_SETTINGS_KEY = 'cfs.display.settings';
/** 設定變更事件名；detail 為 clamp 後的 DisplaySettings。 */
export const DISPLAY_SETTINGS_EVENT = 'cfs:display-settings';

export const DISPLAY_SETTING_RANGES = {
  // 預設值第二輪上調（實玩回饋：上一版 1.35/1.25/1.1 仍偏暗、字偏小）。
  // 範圍不變，index.html 滑桿 min/max 仍吻合；已存檔的使用者設定不受影響。
  cockpitBrightness: { min: 0.4, max: 2.2, default: 1.55 },
  mfdBrightness: { min: 0.5, max: 1.8, default: 1.45 },
  fontScale: { min: 0.9, max: 1.4, default: 1.2 },
} as const satisfies Record<keyof DisplaySettings, { min: number; max: number; default: number }>;

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  cockpitBrightness: DISPLAY_SETTING_RANGES.cockpitBrightness.default,
  mfdBrightness: DISPLAY_SETTING_RANGES.mfdBrightness.default,
  fontScale: DISPLAY_SETTING_RANGES.fontScale.default,
};

const level = (v: unknown, range: { min: number; max: number; default: number }): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.max(range.min, Math.min(range.max, v))
    : range.default;

/** 把任意輸入（解析後的 JSON、UI 部分狀態）收斂成合法設定；未知欄位丟棄。 */
export function clampDisplaySettings(input: unknown): DisplaySettings {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  return {
    cockpitBrightness: level(o.cockpitBrightness, DISPLAY_SETTING_RANGES.cockpitBrightness),
    mfdBrightness: level(o.mfdBrightness, DISPLAY_SETTING_RANGES.mfdBrightness),
    fontScale: level(o.fontScale, DISPLAY_SETTING_RANGES.fontScale),
  };
}

export function parseDisplaySettings(raw: string | null | undefined): DisplaySettings {
  if (!raw) return { ...DEFAULT_DISPLAY_SETTINGS };
  try {
    return clampDisplaySettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DISPLAY_SETTINGS };
  }
}

export function serializeDisplaySettings(settings: DisplaySettings): string {
  return JSON.stringify(clampDisplaySettings(settings));
}

/** Minimal storage shape so tests / non-browser callers can inject a fake. */
export interface DisplaySettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultStorage = (): DisplaySettingsStorage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null; // privacy mode etc.
  }
};

export function loadDisplaySettings(
  storage: DisplaySettingsStorage | null = defaultStorage(),
): DisplaySettings {
  if (!storage) return { ...DEFAULT_DISPLAY_SETTINGS };
  try {
    return parseDisplaySettings(storage.getItem(DISPLAY_SETTINGS_KEY));
  } catch {
    return { ...DEFAULT_DISPLAY_SETTINGS };
  }
}

/** Persist (clamped) settings; returns the clamped value actually stored. Never throws. */
export function saveDisplaySettings(
  settings: DisplaySettings,
  storage: DisplaySettingsStorage | null = defaultStorage(),
): DisplaySettings {
  const clamped = clampDisplaySettings(settings);
  try {
    storage?.setItem(DISPLAY_SETTINGS_KEY, serializeDisplaySettings(clamped));
  } catch {
    /* quota / privacy mode: settings still apply for this session */
  }
  return clamped;
}

/** 存檔並廣播 DISPLAY_SETTINGS_EVENT，座艙 / MFD / HUD 監聽後即時套用。 */
export function applyDisplaySettings(settings: DisplaySettings): DisplaySettings {
  const clamped = saveDisplaySettings(settings);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<DisplaySettings>(DISPLAY_SETTINGS_EVENT, { detail: clamped }));
  }
  return clamped;
}

/** 從事件 detail 取設定（容錯：detail 缺失/損壞時回傳 null，呼叫端改讀存檔）。 */
export function displaySettingsFromEvent(event: Event): DisplaySettings | null {
  const detail = (event as CustomEvent<unknown>).detail;
  if (typeof detail !== 'object' || detail === null) return null;
  return clampDisplaySettings(detail);
}

/**
 * 座艙亮度 → 照明參數。舊版基準：exposure 1.05、hemisphere 1.7、無 ambient /
 * point 補光、材質不提亮。預設 brightness 1.55 時每一項都明顯高於舊版。
 */
export interface CockpitLightRig {
  /** renderer.toneMappingExposure。 */
  exposure: number;
  /** HemisphereLight intensity。 */
  hemisphere: number;
  /** AmbientLight intensity（面板朝飛行員、方向光吃不到時的底光）。 */
  ambient: number;
  /** 飛行員頭部上方 PointLight intensity（物理衰減 decay 1.8、距離上限 7 m）。 */
  point: number;
  /** 材質 base color 軟提亮指數（見 liftCockpitChannel）。 */
  colorLift: number;
  /** 背光 emissive 係數（乘上提亮後色彩，單通道上限見 emissiveCap）。 */
  emissiveFactor: number;
  /** emissive 單通道上限，避免淺色件（標牌/鋼件）自發光洗白。 */
  emissiveCap: number;
  /** 金屬度乘數：無環境貼圖時金屬面近乎全黑，必須壓低才吃得到補光。 */
  metalnessScale: number;
}

export function cockpitLightRig(cockpitBrightness: number): CockpitLightRig {
  const b = level(cockpitBrightness, DISPLAY_SETTING_RANGES.cockpitBrightness);
  // 錄影回饋（2026-12-19）：上一輪補光過頭，座艙框/後視鏡/HUD 框整片
  // 洗成淺灰白（point 4.5 在 0.8 m 處衰減後仍約 7 倍輻照）。本輪把
  // ambient/point/emissive 砍約半、colorLift 收斂，預設仍明顯亮於舊版
  // （exposure/hemisphere 高於舊基準、面板提亮 >2 倍），但不再洗白；
  // 想要更亮仍可把滑桿拉到 2.2。
  return {
    exposure: 1.02 + 0.1 * b,
    hemisphere: 1.7 * (0.82 + 0.18 * b),
    ambient: 0.34 * b,
    point: 1.45 * b,
    colorLift: 1 + 0.7 * b,
    emissiveFactor: 0.15 * b,
    emissiveCap: 0.04,
    metalnessScale: 1 - 0.65 * Math.min(1, b),
  };
}

/**
 * 單通道色彩軟提亮：c' = 1 - (1-c)^lift。暗色（面板 0.015）約放大 lift 倍，
 * 淺色（標牌 0.58）只溫和推高、永不超過 1，不洗白。
 */
export function liftCockpitChannel(channel: number, colorLift: number): number {
  const c = Number.isFinite(channel) ? Math.max(0, Math.min(1, channel)) : 0;
  const lift = Number.isFinite(colorLift) ? Math.max(1, colorLift) : 1;
  return 1 - Math.pow(1 - c, lift);
}

/** 原始材質是否需要提亮：淺色件（鋼件/標牌/後視鏡）提亮只會洗白，保留原色。 */
export function cockpitMaterialLiftApplies(r: number, g: number, b: number): boolean {
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return Number.isFinite(lum) && lum < 0.16;
}

/** 背光 emissive 單通道：提亮後色彩 × 係數，並以 cap 封頂。 */
export function cockpitEmissiveChannel(liftedChannel: number, rig: CockpitLightRig): number {
  const c = Number.isFinite(liftedChannel) ? Math.max(0, liftedChannel) : 0;
  return Math.min(rig.emissiveCap, c * rig.emissiveFactor);
}

/**
 * MFD 放大檢視切換鍵。KeyM 已被 MFD POD 頁 / 地圖面板占用（mfd.ts、panelToggles），
 * 其餘字母鍵盤點後 KeyL / KeyO / KeyT 無綁定；選 KeyL（enLarge）。
 */
export const MFD_ZOOM_KEY = 'KeyL';

export interface ZoomKeyModifiers {
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

/** 是否為 MFD 放大切換鍵（忽略長按重複與修飾鍵組合）。 */
export function isMfdZoomKey(code: string, modifiers: ZoomKeyModifiers = {}): boolean {
  return code === MFD_ZOOM_KEY
    && !modifiers.repeat && !modifiers.ctrlKey && !modifiers.metaKey && !modifiers.altKey;
}

/** 放大開關的下一個狀態：切換鍵才翻轉，其餘按鍵維持原狀。 */
export function nextMfdZoomOpen(open: boolean, code: string, modifiers: ZoomKeyModifiers = {}): boolean {
  return isMfdZoomKey(code, modifiers) ? !open : open;
}
