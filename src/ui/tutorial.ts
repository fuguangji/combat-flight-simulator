import type { AircraftSnapshot } from '../physics/stateLayout';
import { attitudeFromQuat } from '../cockpit/camera';
import { radToDeg } from '../core/math';
import type { LockState } from '../combat/radarLock';
import type { IlsState } from '../navigation/ils';
import { answerWithin } from './flightMath';

/** AOA caution bit in the warning mask (see physics/warnings.ts). */
const WARN_AOA_BIT = 7;

/** One-shot things the pilot can do outside the flight model; reported by main.ts. */
export type TutorialEvent =
  | 'look' | 'recenter' | 'waypoint' | 'contact' | 'focus' | 'fire' | 'landing-site'
  | 'gear' | 'canopy' | 'countermeasure' | 'weapon-cycle' | 'cannon' | 'mfd'
  | 'gamepad' | 'autoland-engaged' | 'go-around' | 'pause';
/** Switches that are either on or off right now. */
export type TutorialFlag = 'map' | 'nav' | 'radar' | 'autopilot' | 'landingGuide' | 'gearDown' | 'autoland';

export interface TutorialContext {
  s: AircraftSnapshot;
  /** Events that happened since the current step began. */
  seen: ReadonlySet<TutorialEvent>;
  flags: ReadonlySet<TutorialFlag>;
  waypoint: { x: number; z: number } | null;
  /** Live radar lock state (same object the HUD/launch logic uses). */
  lock: LockState | null;
  /** Live ILS state (same object the HUD needles use). */
  ils: IlsState | null;
  /** Why autoland cannot engage right now (empty = armed). */
  autolandBlockers: readonly string[];
}

export interface TutorialQuiz {
  question: string;
  /** Multiple-choice options; omit for a numeric answer. */
  choices?: readonly string[];
  /** Index into choices, or the expected numeric value. */
  answer: number;
  unit?: string;
  /** Relative tolerance for numeric answers. */
  tolerance?: number;
  explain: string;
}

export type TutorialCalculator = 'units' | 'fuel' | 'glide' | 'turn' | 'missile';

export interface TutorialStep {
  id: string;
  title: string;
  hint: string;
  /** Replaces `hint` on touch devices. */
  touchHint?: string;
  /** Replaces `hint` when a gamepad is connected. */
  gamepadHint?: string;
  /**
   * `read` pages wait for "next"; `quiz` pages wait for a correct answer;
   * the autopilot keeps the aircraft safe during both.
   */
  kind?: 'action' | 'read' | 'quiz';
  /** Bullet lines shown under the hint (mostly for `read` pages). */
  body?: readonly string[];
  /** Touch-device variant of `body`. */
  touchBody?: readonly string[];
  quiz?: TutorialQuiz;
  /** Interactive calculator shown with this step. */
  calculator?: TutorialCalculator;
  /** Needs a keyboard (hidden on touch devices). */
  keyboardOnly?: boolean;
  /** Only shown when a gamepad is connected at chapter start. */
  gamepadOnly?: boolean;
  /** Skipped for aircraft without an afterburner. */
  needsAfterburner?: boolean;
  /** True while the condition holds; the step completes after it has held for `hold` seconds. */
  test: (c: TutorialContext) => boolean;
  hold: number;
  /** Live correction hint while the step is not yet satisfied. */
  correction?: (c: TutorialContext) => string | null;
}

export interface TutorialChapter {
  id: 'controls' | 'setup' | 'sensors' | 'math' | 'knowledge';
  title: string;
  en: string;
  summary: string;
  steps: readonly TutorialStep[];
}

const attitude = (s: AircraftSnapshot) => {
  const a = attitudeFromQuat(s.orientation);
  return { pitch: radToDeg(a.pitch), roll: radToDeg(a.roll), heading: a.heading };
};

const never = (): boolean => false;
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Bearing (rad) from the aircraft to the waypoint, same convention as the navigation map. */
export function bearingTo(from: { x: number; z: number }, to: { x: number; z: number }): number {
  return Math.atan2(to.x - from.x, -(to.z - from.z));
}

const lockCorrection = (c: TutorialContext): string | null => c.lock?.advice ?? null;
const ilsCorrection = (c: TutorialContext): string | null => c.ils?.advice ?? null;

// ---------------------------------------------------------------------------------------------
// Chapter 1: every input device and flight control
// ---------------------------------------------------------------------------------------------
const CONTROLS: readonly TutorialStep[] = [
  {
    id: 'overview',
    kind: 'read',
    title: '操作總覽：所有設備',
    hint: '先認識鍵盤、滑鼠、觸控與手把的全部操作。閱讀期間自動駕駛會維持安全，按「下一頁」或 Enter 繼續。',
    body: [
      '飛行軸（鍵盤）：↑/↓ 俯仰（↓ 拉桿抬頭）、←/→ 滾轉、A/D 方向舵、W/S 油門增減（推到底＝後燃器）。',
      '飛行軸（觸控）：左下四方向鈕 ▲壓頭 ▼拉頭 ◀▶滾轉（按住越久動作越大）、右側滑桿油門（頂端紅區＝後燃器）；觸控沒有方向舵，轉彎靠滾轉＋拉桿協調。',
      '飛行軸（手把，標準映射）：左搖桿俯仰／滾轉、右搖桿左右＝方向舵、右搖桿上下＝油門增減。',
      '視角：點畫面鎖定滑鼠（Pointer Lock）後移動環顧、滾輪光學縮放、C 或中鍵回正；觸控單指拖曳環顧、雙指捏合縮放；手把 Back/Share 回正。視角只轉頭，不改變操控軸。',
      '武器：F 發射飛彈、Q 切換彈種、按住 G 機炮、X 干擾絲（反雷達）、Z 熱焰彈（反紅外線）、Tab 切換目標；觸控／滑鼠可用左下儀表板按鈕；手把 A 發射、B 換彈、X 機炮、Y 鎖定、LB/RB 反制、L3 切目標、R3 自動駕駛。',
      '面板與座艙：M 地圖、V 導航、B 雷達開關；1/2/3/4 切 MFD 頁（地圖／莢艙相機／雷達／飛行資料）；座艙 3D 開關列 AUTO 自動駕駛、GEAR 起落架、CANOPY 座艙罩、WPT 航點、FIELD 機場航艦、APP 降落引導；中央旋鈕調自動駕駛高度／航向／油門；右側油門桿可拖曳。',
      '系統：Esc 或 P 暫停、R 重新開始、N 略過教學步驟、Enter/空白鍵確認。襟翼與煞車在本遊戲沒有獨立操控：接地後自動滑行減速，進場靠油門與俯仰控制速度。',
    ],
    touchBody: [
      '左下四方向鈕：▲ 壓機頭、▼ 拉機頭、◀ ▶ 左右滾轉；按住越久動作越大，放開自動回中。沒有方向舵，轉彎靠滾轉＋拉桿。',
      '右側滑桿＝油門，推到頂端紅區點燃後燃器；下方顯示百分比。',
      '單指拖曳畫面＝環顧（放開保持）、雙指捏合＝光學縮放；座艙 3D 開關（AUTO／GEAR／CANOPY／WPT／FIELD／APP）與 MFD 都可直接點。',
      '左下儀表板按鈕：MISSILE 發射、切換彈種、CANNON 機炮、LOCK 鎖定、CHAFF 干擾絲、FLARE 熱焰彈、自動駕駛。雷達面板點接觸點選目標、點「鎖定」、點信標選降落場。',
      '右上角 ⌖ 視角回正、❚❚ 暫停；教學面板的「下一頁」與練習題都可直接點。襟翼／煞車無獨立操控，接地自動減速。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'takeoff',
    title: '起飛',
    hint: '推油門（W 或拖座艙油門桿）加速，速度夠了輕拉 ↓ 離地爬升。起落架起飛時已放下。',
    touchHint: '把右側滑桿推到 80% 以上加速，速度夠了按住 ▼ 輕拉離地爬升。',
    gamepadHint: '右搖桿上推加油門加速，左搖桿後拉離地爬升。',
    test: ({ s }) => s.airspeed > 55 && s.velocity[1] > 1,
    hold: 0.5,
    correction: ({ s }) => (s.airspeed <= 55
      ? `目前速度 ${Math.round(s.airspeed * 1.943844)} KT，先加速到約 110 KT 以上再拉桿`
      : '速度夠了，輕拉桿離地，不要拉太猛（迎角警告）'),
  },
  {
    id: 'pitch',
    title: '俯仰',
    hint: '按 ↓ 拉桿，讓機頭抬高到地平線上方約 10°（俯仰梯上的 10）。',
    touchHint: '按住左下 ▼ 拉機頭，讓機頭抬高到地平線上方約 10°（俯仰梯上的 10）。',
    gamepadHint: '左搖桿後拉，讓機頭抬高到地平線上方約 10°。',
    test: ({ s }) => attitude(s).pitch > 10,
    hold: 0.3,
  },
  {
    id: 'level',
    title: '改平',
    hint: '按 ↑ 推回，讓機頭回到地平線附近（±4°），機翼保持水平。',
    touchHint: '按 ▲ 把機頭壓回地平線附近（±4°），機翼保持水平。',
    test: ({ s }) => {
      const a = attitude(s);
      return Math.abs(a.pitch) < 4 && Math.abs(a.roll) < 6;
    },
    hold: 1.5,
  },
  {
    id: 'roll',
    title: '滾轉與轉彎',
    hint: '按 → 向右滾轉到 45° 以上。轉彎＝滾轉建立坡度＋拉桿，坡度越大轉得越快、G 越高。',
    touchHint: '按住 ▶ 向右滾轉到 45° 以上。轉彎＝滾轉＋拉桿，坡度越大轉得越快。',
    gamepadHint: '左搖桿右推滾轉到 45° 以上。',
    test: ({ s }) => Math.abs(attitude(s).roll) > 45,
    hold: 0.3,
  },
  {
    id: 'unroll',
    title: '改正傾斜',
    hint: '按 ← 把機翼改回水平（傾斜小於 6°）。',
    touchHint: '按 ◀ 把機翼改回水平（傾斜小於 6°）。',
    test: ({ s }) => Math.abs(attitude(s).roll) < 6,
    hold: 1.0,
  },
  {
    id: 'rudder',
    title: '方向舵',
    hint: '按住 A 或 D 讓機頭左右擺動（偏航）。方向舵用來修正側滑與地面轉向，空中轉彎主要靠滾轉＋拉桿。',
    gamepadHint: '右搖桿左右推方向舵，讓機頭左右擺動。',
    keyboardOnly: true,
    test: ({ s }) => Math.abs(s.beta) > 0.02 || Math.abs(s.angularVelocity[1]) > 0.04,
    hold: 0.3,
  },
  {
    id: 'throttle',
    title: '油門',
    hint: '按住 W 把油門推到 80% 以上，觀察 HUD 左下 THR 與速度尺。座艙右側油門桿也可拖曳。',
    touchHint: '把右側滑桿往上推到 80% 以上，觀察 THR 與速度尺。',
    gamepadHint: '右搖桿上推，把油門推到 80% 以上。',
    test: ({ s }) => s.throttle >= 0.8,
    hold: 0.5,
  },
  {
    id: 'afterburner',
    title: '後燃器',
    hint: '油門推到底（100%）點燃後燃器，HUD 出現 AB。推力大增但燃油消耗數倍，巡航不要常開。',
    touchHint: '滑桿推到最頂端（紅區）點燃後燃器，HUD 出現 AB。注意燃油消耗。',
    needsAfterburner: true,
    test: ({ s }) => s.afterburner,
    hold: 1.0,
  },
  {
    id: 'idle',
    title: '收油門',
    hint: '按住 S 把油門收到 40% 以下，感受減速與機頭下沉傾向。',
    touchHint: '把滑桿往下拉到 40% 以下。',
    test: ({ s }) => s.throttle <= 0.4,
    hold: 0.5,
  },
  {
    id: 'gear',
    title: '起落架',
    hint: '點座艙開關列的 GEAR 收放起落架。起飛後收起減阻；降落前務必放下，盲降會自動放下。',
    touchHint: '點座艙開關列的 GEAR 收放起落架。降落前務必放下。',
    test: ({ seen }) => seen.has('gear'),
    hold: 0,
  },
  {
    id: 'look',
    title: '環顧與縮放',
    hint: '點畫面鎖定滑鼠，移動環顧四周；滾輪縮放。這只轉視角，飛機仍以機首為準。',
    touchHint: '單指拖曳畫面環顧，雙指捏合縮放；放開保持方向。',
    test: ({ seen }) => seen.has('look'),
    hold: 0.5,
  },
  {
    id: 'recenter',
    title: '視角回正',
    hint: '按 C（或滑鼠中鍵）讓視線回到機首方向。',
    touchHint: '點右上角 ⌖ 讓視線回到機首方向。',
    gamepadHint: '按 Back/Share 視角回正。',
    test: ({ seen }) => seen.has('recenter'),
    hold: 0,
  },
  {
    id: 'mfd',
    title: 'MFD 多功能顯示器',
    hint: '按 1/2/3/4 或點 MFD 底部切頁：左屏地圖／莢艙相機、右屏雷達／飛行資料；右屏底列 LOCK／STORE／AUTO 可直接操作。',
    touchHint: '點 MFD 底部切頁：左屏地圖／莢艙相機、右屏雷達／飛行資料；底列 LOCK／STORE／AUTO 可點。',
    test: ({ seen }) => seen.has('mfd'),
    hold: 0,
  },
  {
    id: 'systems-read',
    kind: 'read',
    title: '座艙開關與系統',
    hint: '座艙裡每一顆開關都是真的，逐項認識。',
    body: [
      'AUTO：自動駕駛開關。有降落導引時變成盲降（AUTOLAND），有空中目標選取時變成編隊跟隨，否則保持高度／航向。動操縱桿可暫時接管，5 秒無輸入自動恢復；再扳一次解除。',
      'GEAR 起落架、CANOPY 座艙罩（空中開啟需長按確認，阻力大增）、WPT 下一航點、FIELD 循環機場／航艦、APP 降落引導開關。',
      '中央旋鈕 AP ALT／HDG／THR：點按步進調整自動駕駛目標高度（500 m 一格）、航向（30° 一格）、巡航油門。',
      '設定面板（座艙 SETTINGS）：自動駕駛目標與反應、雷達靈敏度（10–100%）與雷達範圍（2–80 km）。有效雷達距離＝範圍×(0.65＋靈敏度×0.7)×機型／莢艙係數。',
      '暫停 Esc/P、重開 R；墜毀或落地後有結算卡。回主頁在暫停選單。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'gamepad-read',
    kind: 'read',
    title: '手把操作（Gamepad）',
    hint: '本遊戲支援標準映射手把，與鍵鼠／觸控可同時使用。',
    body: [
      '左搖桿：俯仰（後拉抬頭）／滾轉；右搖桿左右：方向舵；右搖桿上下：油門增減（上推加速）。搖桿有死區，輕推是微調。',
      'A 發射飛彈、B 切換彈種、X 按住機炮、Y 鎖定／解除、LB 干擾絲、RB 熱焰彈、L3 切換目標、R3 自動駕駛、Back 視角回正、Start 暫停。',
      '接上手把後按任一鍵即可啟用；教學會顯示手把提示。沒有手把也完全不影響遊玩。',
    ],
    test: never,
    hold: 0,
  },
];

// ---------------------------------------------------------------------------------------------
// Chapter 2: navigation, panels, loadout, missions, autopilot
// ---------------------------------------------------------------------------------------------
const SETUP: readonly TutorialStep[] = [
  {
    id: 'map-on',
    title: '開啟地圖',
    hint: '按 M（或 1 切左 MFD 地圖頁）。地圖北上顯示海洋、河流、森林、山地、機場／航艦與航點虛線，▲ 是你。',
    touchHint: '點左上角「地圖」或左 MFD 的 MAP 頁。▲ 是你，虛線指向航點。',
    test: ({ flags }) => flags.has('map'),
    hold: 0.4,
  },
  {
    id: 'nav-on',
    title: '開啟導航資料',
    hint: '按 V 顯示座標、航向、高度、航點距離與「下一航點／機場航艦／降落導引」按鈕。',
    touchHint: '點「導航」顯示座標、航向、高度與航點距離。',
    test: ({ flags }) => flags.has('nav'),
    hold: 0.4,
  },
  {
    id: 'waypoint',
    title: '設定航點',
    hint: '點導航面板「下一航點」或座艙 WPT 開關，地圖橘點就是新目的地。FIELD 開關則循環機場／航艦信標。',
    test: ({ seen }) => seen.has('waypoint'),
    hold: 0,
  },
  {
    id: 'steer',
    title: '飛向航點',
    hint: '滾轉＋拉桿轉向，讓航向對準航點（誤差 20° 內維持 2 秒）。地圖虛線在機頭正上方就是對準。',
    test: ({ s, waypoint }) => {
      if (!waypoint) return false;
      const err = wrapPi(bearingTo({ x: s.position[0], z: s.position[2] }, waypoint) - attitude(s).heading);
      return Math.abs(err) < (20 * Math.PI) / 180;
    },
    hold: 2,
  },
  {
    id: 'radar-on',
    title: '開啟雷達',
    hint: '按 B（或 3 切右 MFD 雷達頁）。雷達顯示空中／地面接觸點與機場／航艦信標，距離圈是有效雷達範圍。',
    touchHint: '點「雷達」或右 MFD 的 RADAR 頁，顯示接觸點與降落信標。',
    test: ({ flags }) => flags.has('radar'),
    hold: 0.4,
  },
  {
    id: 'loadout-read',
    kind: 'read',
    title: '裝備頁與莢艙',
    hint: '出擊前在主頁「裝備」逐掛點選配，這裡先懂規則。',
    body: [
      '每個掛點有重量上限與類別限制；總重（空重＋燃油＋掛載）不可超過 MTOW，淨負載與翼下／莢艙容量也各有上限，超限無法起飛。',
      '掛得越重：推重比下降、極速下降、失速速度上升（∝√重量）、機動變差——裝備頁即時顯示這些取捨。',
      '莢艙：電戰莢艙（敵雷達鎖定距離縮短、雷達彈易脫鎖）、標定莢艙（對地鎖定距離 ×1.45、精度 ×1.35）、偵照莢艙（己方雷達 ×1.5）、副油箱（+1400 kg 燃油，代價重量與阻力）。',
      '機炮彈藥、干擾絲／熱焰彈存量也在裝備頁設定；選配依機型保存在本機，自由飛行與任務都帶入。Q 切換已掛載彈種。',
      '匿蹤機型有內彈艙，外掛莢艙會破壞匿蹤外形所以受限；機庫可看每架機的 traits（匿蹤、DAS、向量推力、可變後掠、艦載容忍等）。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'missions-read',
    kind: 'read',
    title: '任務模式',
    hint: '主頁「任務」是戰役《霧海航路》2 章 7 關。',
    body: [
      '目標三類：擊落指定敵機、轟炸地面站點、護送友機到會合點（末關混合）；有時限，墜毀／護送對象被擊落／超時判失敗。',
      '簡報可「以目前裝備出擊」或一鍵套用建議機型與配裝。飛行中左上任務面板顯示進度、最近目標距離與剩餘時間。',
      '完成解鎖下一關並記錄最佳時間（保存在本機）；帶錯類別裝備（例如轟炸任務只帶空對空彈）可能無法完成，先看簡報建議。',
      '友軍接觸點（綠色）不可發射；護送對象被敵彈鎖定時要攔截發射者。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'autopilot-on',
    title: '自動駕駛',
    hint: '扳座艙 AUTO 開關（或儀表板自動駕駛鈕／手把 R3）。無導引時保持高度航向；中央旋鈕調目標。',
    test: ({ flags }) => flags.has('autopilot'),
    hold: 0.5,
  },
  {
    id: 'autopilot-off',
    title: '手動接管',
    hint: '再扳一次 AUTO 解除；或動操縱桿暫時接管（5 秒無輸入自動恢復）。',
    test: ({ flags }) => !flags.has('autopilot'),
    hold: 0.5,
  },
  {
    id: 'panels-off',
    title: '收起面板',
    hint: '不用的面板關掉（M、B）避免擋視線；小螢幕上雷達／教學會自動縮小重排，關鍵指示仍在 HUD。',
    touchHint: '點「地圖」「雷達」關掉不用面板，避免擋視線。',
    test: ({ flags }) => !flags.has('map') && !flags.has('radar'),
    hold: 0.4,
  },
];

// ---------------------------------------------------------------------------------------------
// Chapter 3: radar lock + ILS/autoland integrated practice (real game state)
// ---------------------------------------------------------------------------------------------
const SENSORS: readonly TutorialStep[] = [
  {
    id: 'radar-concepts',
    kind: 'read',
    title: '雷達鎖定原理',
    hint: '鎖定不是按鈕按下去就完成：品質要時間建立，幾何不好會衰減。',
    body: [
      '狀態流程：搜尋 SEARCH → 已選取 SELECTED → 鎖定中 ACQUIRING（品質 0–100% 上升）→ 已鎖定 LOCKED（品質 ≥85%）。目標離開雷達範圍或離軸超過 70°，品質衰減甚至遺失 LOST。',
      '有效雷達距離＝設定範圍×(0.65＋靈敏度×0.7)×機型雷達係數×偵照莢艙；匿蹤／電戰目標的可鎖距離被壓縮，標定莢艙則拉長對地鎖定距離。',
      'HUD 與雷達面板顯示同一份鎖定狀態：階段、品質條、距離 km、接近率 m/s（正＝接近）、預計交會時間。接近率太高代表很快飛過頭，要提早轉向或減速。',
      '選取：Tab 循環或點接觸點；鎖定：雷達面板「鎖定」鈕或 MFD 右屏 LOCK 或手把 Y。友軍可追蹤不可發射。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'contact',
    title: '實作：選取目標',
    hint: '開啟雷達（B），用 Tab 或點接觸點選一個敵方目標（藍＝空中、橘＝地面、綠＝友軍）。',
    touchHint: '開啟雷達，點一個敵方接觸點選取（藍＝空中、橘＝地面）。',
    gamepadHint: '按 L3 循環選取目標。',
    test: ({ seen }) => seen.has('contact'),
    hold: 0,
    correction: lockCorrection,
  },
  {
    id: 'lock-acquiring',
    title: '實作：建立鎖定',
    hint: '按「鎖定」並把機頭大致對向目標，保持在雷達範圍內，看品質上升。',
    touchHint: '點「鎖定」，轉向目標並保持距離，看品質上升。',
    gamepadHint: '按 Y 鎖定，保持目標在前方。',
    test: ({ lock }) => lock?.phase === 'acquiring' || lock?.phase === 'locked',
    hold: 0.3,
    correction: lockCorrection,
  },
  {
    id: 'lock-established',
    title: '實作：鎖定完成',
    hint: '維持幾何直到品質 ≥85% 顯示 LOCKED，並讀出距離與接近率。',
    test: ({ lock }) => lock?.phase === 'locked',
    hold: 1,
    correction: lockCorrection,
  },
  {
    id: 'lock-readout-quiz',
    kind: 'quiz',
    title: '判讀鎖定資訊',
    hint: '用剛才看到的讀數回答。',
    quiz: {
      question: '目標距離 6.0 km、接近率 +200 m/s，大約幾秒後交會（飛到目標位置）？',
      choices: ['約 3 秒', '約 15 秒', '約 30 秒', '約 60 秒'],
      answer: 2,
      explain: '時間＝距離÷接近率＝6000÷200＝30 秒。接近率為負代表正在遠離。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'weapon-conditions',
    kind: 'read',
    title: '逐彈種發射條件',
    hint: '鎖定完成只是門票，每種飛彈還有自己的條件。',
    body: [
      '先看類別：空對空彈只能打空中目標、空對地／反艦打地面／海面；Q 切換彈種，儀表板顯示目前彈種與存量。',
      '射程包絡：規格射程以 1 km＝100 m 縮放（例：160 km 彈＝遊戲 16 km），有最小／最大射程，太近太遠都拒射並提示。',
      'Stellarine-17 影像紅外 LOAL：可先射後鎖、離軸 90°；Thornsting-5 雙色紅外 LOBL：必須先鎖定且受熱源距離限制（目標開後燃器更遠可鎖）。',
      'Bolide-88 慣性＋數據鏈中段／主動雷達末端（射後不理）；Rimefang-12 第三方數據鏈（有僚機時可無自身鎖定發射）；Emberwing-54 SARH 巡航需持續照射（保持鎖定）轉主動末端。',
      'Emberfall-9 半主動雷射：需持續照射（保持鎖定），中斷就變彈道；Stormlance-66 反輻射：目標雷達須開機，關機後打記憶座標；Maelstrom-33 GPS 巡航＋掠海雙模；Astraea-1 極音速滑翔座標＋末端尋標；Anvilfall-20 純 GPS/INS 座標滑翔（無尋標頭，目標移動就打空）。',
      '機炮：按住 G（手把 X），型式／射速／彈藥依機型；砲彈受初速與重力，需提前量瞄準。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'fire',
    title: '實作：發射',
    hint: '條件相符時按 F（或 MISSILE 鈕／手把 A）發射；被拒射時看儀表板原因並修正（距離／類別／鎖定）。',
    touchHint: '點 MISSILE 發射；被拒射時看原因修正。',
    gamepadHint: '按 A 發射；被拒射時看原因修正。',
    test: ({ seen }) => seen.has('fire'),
    hold: 0,
    correction: lockCorrection,
  },
  {
    id: 'countermeasure',
    title: '實作：反制',
    hint: '按 X 干擾絲（反雷達／雙模）或 Z 熱焰彈（反紅外線／雙模）各施放一次。來襲警告會提示該用哪種；存量與冷卻看儀表板。',
    touchHint: '點 CHAFF 或 FLARE 施放反制。來襲警告會提示種類。',
    gamepadHint: 'LB 干擾絲、RB 熱焰彈。',
    test: ({ seen }) => seen.has('countermeasure'),
    hold: 0,
  },
  {
    id: 'ils-concepts',
    kind: 'read',
    title: '盲降 ILS 原理',
    hint: '定位道＋下滑道兩根針，就是盲降的全部語言。',
    body: [
      '選降落信標（機場／航艦）啟用進場導引：HUD 出現 ILS 針盤——垂直針＝定位道 LOC（左右偏），水平針＝下滑道 G/S（高低偏），每格 1 dot，滿偏 2 dots。針偏哪邊，往哪邊飛去追針。',
      '階段：攔截 INTERCEPT → 捕獲 CAPTURED（兩針 1.5 dots 內）→ 穩定 STABLE（兩針 1 dot 內、速度／下沉／航向合格）→ 決斷高度 DECISION（機場離地 60 m、航艦 45 m）：穩定才繼續落地，不穩定必須重飛。',
      '3° 下滑道：距離跑道頭 D 公尺時高度約 D×tan3°≈D/19；進場速度約失速速度×1.18（上限 94 m/s≈183 KT），接地限制速度 95 m/s、下沉 ≤5 m/s、坡度 ≤10°。',
      '重飛條件：飛越進場終點 MISSED、決斷高度以下未穩定、低高度下沉過大、短五邊太快或偏中線太多。重飛＝加油門、拉起爬升、重新攔截，不要硬落地。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'landing-site',
    title: '實作：選取降落信標',
    hint: '在雷達 LANDING BEACONS 區用上一則／下一則選機場或航艦（或座艙 FIELD＋APP），啟用進場導引。',
    test: ({ seen }) => seen.has('landing-site'),
    hold: 0,
  },
  {
    id: 'ils-intercept',
    title: '實作：攔截定位道／下滑道',
    hint: '飛向進場線，追 ILS 兩根針到 1.5 dots 內（CAPTURED）。修正提示會告訴你往哪修。',
    test: ({ ils }) => Boolean(ils?.captured || ils?.stable),
    hold: 1,
    correction: ilsCorrection,
  },
  {
    id: 'autoland-engage',
    title: '實作：啟用盲降',
    hint: '導引啟用且條件符合時扳 AUTO，盲降接手沿 LOC/G/S 進場並自動放起落架。不符合會明確提示原因，照提示修正。',
    test: ({ flags, seen }) => flags.has('autoland') || seen.has('autoland-engaged'),
    hold: 0.5,
    correction: ({ autolandBlockers, ils }) => (autolandBlockers.length
      ? `盲降未就緒：${autolandBlockers[0]}`
      : ils?.advice ?? null),
  },
  {
    id: 'ils-stable',
    title: '實作：穩定進場',
    hint: '保持（或讓盲降保持）兩針 1 dot 內、速度與下沉合格，維持穩定 2 秒。',
    test: ({ ils }) => Boolean(ils?.stable),
    hold: 2,
    correction: ilsCorrection,
  },
  {
    id: 'decision-quiz',
    kind: 'quiz',
    title: '決斷高度判斷',
    hint: '盲降也不是無條件落地。',
    quiz: {
      question: '到達決斷高度（機場離地 60 m）時定位道偏 1.8 dots、速度過高，正確處置是？',
      choices: ['繼續落地，跑道還很長', '重飛 GO AROUND，爬升重新進場', '關掉盲降改手動硬降', '收油門滑翔到跑道'],
      answer: 1,
      explain: '決斷高度以下未穩定就必須重飛；系統也會自動解除盲降並提示 GO AROUND。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'autoland-read',
    kind: 'read',
    title: '盲降限制與接管',
    hint: '知道系統邊界，才敢在雲霧裡用它。',
    body: [
      '啟用條件：已選信標、未錯過進場、失速速度 ≤80 m/s（太重先燒油）、距離 ≤15 km、偏中線 ≤2.6 km、高低偏不超過約 +1000/−700 m、速度不過高。不符合時 HUD／MFD 會寫明原因。',
      '盲降只靠 LOC/G/S 數字飛行，雲霧夜間可用；離地約 24 m 拉平、接地前收油門。航艦甲板短、容錯小，決斷高度 45 m。',
      '隨時接管：動操縱桿暫停修正（5 秒恢復），再扳 AUTO 完全解除；進場取消或判定重飛時系統自動解除並爬升。接地後仍需自行滑行減速。',
      '手動進場永遠保留：不開 AUTO，自己追針飛，判讀標準相同。',
    ],
    test: never,
    hold: 0,
  },
];

// ---------------------------------------------------------------------------------------------
// Chapter 4: simple calculations (interactive, same formulas as the game)
// ---------------------------------------------------------------------------------------------
const MATH: readonly TutorialStep[] = [
  {
    id: 'units',
    kind: 'read',
    title: '單位換算',
    hint: 'HUD 速度是節（KT）、高度是英尺（FT），物理與雷達用公尺。用試算器玩玩看。',
    calculator: 'units',
    body: [
      '1 m/s ＝ 1.944 KT ＝ 3.6 km/h；反過來 KT÷1.944＝m/s，km/h÷3.6＝m/s。',
      '高度：1 m ＝ 3.281 FT；升降率 VS 是 ft/min，÷197≈m/s（例：−1000 ft/min≈−5.1 m/s）。',
      '馬赫數 M＝速度÷當地音速（高空約 295 m/s）；M 1.0 在高空約 1062 km/h。',
      '心算捷徑：KT 約等於 m/s×2（略高估），km/h 約等於 KT×1.85。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'units-quiz',
    kind: 'quiz',
    title: '練習：換算速度',
    hint: '進場速度常用節表示。',
    calculator: 'units',
    quiz: {
      question: 'HUD 顯示 194 KT，約等於多少 m/s？',
      answer: 100,
      unit: 'm/s',
      tolerance: 0.06,
      explain: '194÷1.944≈100 m/s。接地速度上限 95 m/s≈185 KT。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'time-distance',
    kind: 'quiz',
    title: '練習：距離與時間',
    hint: '時間＝距離÷速度，接近率同理。',
    quiz: {
      question: '航點距離 18 km、地速 250 m/s，約幾秒到達？',
      answer: 72,
      unit: '秒',
      tolerance: 0.08,
      explain: '18000÷250＝72 秒。雷達接近率也是這樣算交會時間。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'fuel',
    kind: 'read',
    title: '燃油與航程',
    hint: '機型規格有巡航／後燃器油耗（kg/min），裝備頁與機庫可查。',
    calculator: 'fuel',
    body: [
      '續航時間（分）＝燃油 kg÷油耗 kg/min；航程（km）＝續航（秒）×速度（m/s）÷1000。',
      '後燃器油耗常是巡航的數倍：全程開 AB，航程會縮到幾分之一。副油箱 +1400 kg，但重量與阻力也增加油耗。',
      '燃油低於 25% HUD 轉黃、10% 轉紅；油盡熄火只能滑翔。留返場油是基本功。',
      '重量也影響失速：失速速度∝√總重。掛滿彈藥起飛，進場速度要跟著提高。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'fuel-quiz',
    kind: 'quiz',
    title: '練習：續航估算',
    hint: '用試算器或心算。',
    calculator: 'fuel',
    quiz: {
      question: '燃油 3000 kg、巡航油耗 60 kg/min，可飛約幾分鐘？',
      answer: 50,
      unit: '分鐘',
      tolerance: 0.06,
      explain: '3000÷60＝50 分鐘；以 250 m/s 巡航約 750 km（未扣爬升與備油）。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'mtow-quiz',
    kind: 'quiz',
    title: '練習：起飛重量 MTOW',
    hint: '裝備頁的總重條就是這個計算。',
    quiz: {
      question: '空重 9000 kg＋燃油 4000 kg＋掛載 2500 kg＝15500 kg，MTOW 15000 kg，超重多少 kg？',
      answer: 500,
      unit: 'kg',
      tolerance: 0.05,
      explain: '超重 500 kg 無法起飛：卸一枚重彈、少帶燃油或換輕莢艙。超重也拉高失速速度與進場速度。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'glide',
    kind: 'read',
    title: '3° 下滑道計算',
    hint: '盲降與手動進場共用同一條下滑道。',
    calculator: 'glide',
    body: [
      '高度≈距離×tan3°≈距離÷19（1:19 規則；航空常用的 1:60 是角度估算：1°≈距離/60，所以 3°≈距離/20）。',
      '例：距跑道頭 5 km 應在約 262 m 高；10 km 約 524 m。比這高＝G/S 針偏下（要下降），比這低＝偏上（要爬回）。',
      '下降率＝速度×sin3°≈速度×0.052：進場 80 m/s 時約 4.2 m/s（≈830 ft/min）。',
      '決斷高度 60 m 約在距跑道頭 60×19≈1.15 km 處。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'glide-quiz',
    kind: 'quiz',
    title: '練習：下滑道高度',
    hint: '用 1:19 估算即可。',
    calculator: 'glide',
    quiz: {
      question: '距跑道頭 3800 m，在 3° 下滑道上高度約多少 m？',
      answer: 199,
      unit: 'm',
      tolerance: 0.1,
      explain: '3800×tan3°≈199 m（3800÷19≈200）。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'approach-quiz',
    kind: 'quiz',
    title: '練習：進場速度',
    hint: '進場速度＝失速×1.18，上限 94 m/s。',
    quiz: {
      question: '某機型當下失速速度 70 m/s，盲降進場速度約多少 KT？',
      answer: 161,
      unit: 'KT',
      tolerance: 0.07,
      explain: '70×1.18＝82.6 m/s，×1.944≈161 KT。太重（失速 >80 m/s）盲降會鎖定。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'turn',
    kind: 'read',
    title: '轉彎與 G',
    hint: '坡度決定 G 與轉彎半徑，速度決定半徑大小。',
    calculator: 'turn',
    body: [
      '水平轉彎 G＝1/cos（坡度）：30°→1.15 G、45°→1.41 G、60°→2 G、75°→3.9 G。',
      '轉彎半徑 r＝v²/(g·tan 坡度)：速度加倍，半徑變 4 倍——高速大坡度也轉不小。',
      '拉桿越用力 G 越高、速度掉越快；接近機型 G 上限 HUD 轉黃紅，LIM 表示飛控限制中。',
      '失速速度隨 √G 上升：2 G 轉彎時失速速度約 ×1.41，低速大坡度容易失速。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'turn-quiz',
    kind: 'quiz',
    title: '練習：坡度與 G',
    hint: '用試算器驗證。',
    calculator: 'turn',
    quiz: {
      question: '水平轉彎坡度 60°，過載約多少 G？',
      answer: 2,
      unit: 'G',
      tolerance: 0.08,
      explain: '1/cos60°＝2 G；此時失速速度約變成平飛的 1.41 倍。',
    },
    test: never,
    hold: 0,
  },
  {
    id: 'missile-range',
    kind: 'read',
    title: '飛彈射程與能量',
    hint: '遊戲把規格射程縮放，飛行時間與能量決定打不打得到。',
    calculator: 'missile',
    body: [
      '射程縮放：規格 1 km＝遊戲 100 m。Bolide-88 規格 160 km→遊戲 16 km；最小射程同樣縮放（太近拒射）。',
      '飛彈先加速（boost）再滑翔／持續推力，轉彎消耗能量；目標逃逸或大機動會讓末端能量不足。遠射程要預留接近率與高度優勢。',
      '飛行時間≈距離÷平均速度：10 km、平均 800 m/s 約 12.5 秒——這段時間目標可以機動與施放反制。',
      '雷達鎖定距離與飛彈射程是兩回事：鎖得到不代表打得到，要同時看包絡提示。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'missile-quiz',
    kind: 'quiz',
    title: '練習：射程縮放',
    hint: '記住 1 km＝100 m。',
    calculator: 'missile',
    quiz: {
      question: '規格最大射程 110 km 的飛彈，遊戲內最大射程約多少 km？',
      answer: 11,
      unit: 'km',
      tolerance: 0.06,
      explain: '110×100 m＝11000 m＝11 km（Rimefang-12）。標定莢艙可拉長對地包絡。',
    },
    test: never,
    hold: 0,
  },
];

// ---------------------------------------------------------------------------------------------
// Chapter 5: flight knowledge + warning drills
// ---------------------------------------------------------------------------------------------
const KNOWLEDGE: readonly TutorialStep[] = [
  {
    id: 'hud',
    kind: 'read',
    title: '讀懂 HUD',
    hint: '閱讀期間自動駕駛接手。按「下一頁」或 Enter 繼續。',
    body: [
      '左尺＝空速 KT（下方 M 馬赫）、右尺＝高度 FT（下方 VS ft/min）；上方航向帶 N/E/S/W，中央框是目前航向。',
      '中央俯仰梯實線在地平線上、虛線在下；圓圈十字＝機頭，帶短翼圓圈＝飛行路徑標記（實際前進方向）。',
      '左下：THR 油門、G 過載、AOA 迎角、FUEL 燃油；鎖定與 ILS 指示在中央上方，與雷達／MFD 同步。',
      '小螢幕 HUD 會自動縮放重排：速度／高度尺靠近中央、狀態移到左上，觸控鈕不遮雷達與 ILS 針。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'speed-aoa',
    kind: 'read',
    title: '速度、迎角與失速',
    hint: '速度不夠、拉太猛，機翼都會失去升力。',
    body: [
      'AOA 迎角越大升力越大，超過失速角就失速（STALL）。飛控在失速角前擋住拉桿並顯示黃色 AOA。',
      '失速處理：鬆桿、低頭換速度、加油門，速度回來再拉起。進場速度用失速×1.18 就是留這個裕度。',
      '超速 OVERSPEED 同樣危險：收油門、避免大 G 機動；熱限制機型高速低空還會警告。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'g',
    kind: 'read',
    title: '過載（G）與燃油',
    hint: '每架飛機都有自己的過載與油量極限。',
    body: [
      'G 接近上限轉黃紅；LIM 表示飛控正在限制拉桿。轉彎拉越用力，G 越高、速度掉越快（見計算章）。',
      '後燃器耗油極快；燃油 <25% 黃、<10% 紅，油盡熄火。中等油門巡航最省。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'warnings',
    kind: 'read',
    title: '警告系統',
    hint: '紅色立刻處理，黃色注意，綠色提示；警告同時有聲音。',
    body: [
      'PULL UP（紅）：照目前路徑連最大過載都拉不起來，立刻拉桿。IMPACT 是直線預測撞擊秒數。',
      'TERRAIN／SINK RATE（黃）：離地太近或下沉太快，還拉得起來，儘早處理。',
      'STALL、OVERSPEED、OVER G、ENGINE FLAMEOUT（紅）：機體狀態危險。來襲導彈警告在儀表板，提示用 X 或 Z。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'world',
    kind: 'read',
    title: '認識空域',
    hint: '世界是無邊際程序化地貌，每次都一樣。',
    body: [
      '海洋湖泊深藍、河流藍帶、岸邊沙灘、內陸森林沙漠山地、高處覆雪。方塊建築全是實心，碰到就墜毀。',
      '地面起伏只影響顏色，飛行高度以 y=0 為準；機場跑道與航艦甲板是可降落面。',
      '用地圖色塊判地形，用航點與信標規劃路線；敵方機場／航艦有威脅標示。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'landing',
    kind: 'read',
    title: '降落基礎',
    hint: '機場長跑道容錯大，航艦甲板短要更準。',
    body: [
      '安全接地：下沉 ≤5 m/s、坡度 ≤10°、速度 ≤約 185 KT、航向偏差 ≤25°、俯仰 −3°～18°；超過視為墜毀。',
      '手動：選信標追 ILS 針、進場速度失速×1.18、決斷高度未穩定就重飛。盲降：條件符合扳 AUTO（見雷達與盲降章）。',
      '接地後自動滑行減速；航艦有攔阻索滑行短，滑出甲板邊緣落海。起落架記得放下（盲降自動放）。',
    ],
    test: never,
    hold: 0,
  },
  {
    id: 'aoa',
    title: '實作：迎角警告',
    hint: '高度 >1000 m 時持續拉桿，直到黃色 AOA 警告；飛控擋在失速角前。然後鬆桿。',
    touchHint: '高度 >1000 m 時按住 ▼，直到黃色 AOA 警告。然後放開。',
    test: ({ s }) => s.altitude > 1000 && (s.warnMask & (1 << WARN_AOA_BIT)) !== 0,
    hold: 0.3,
  },
  {
    id: 'terrain',
    title: '實作：地形警告',
    hint: '保持俯衝（↑）直到紅色 PULL UP，然後立刻拉桿（↓）改出。',
    touchHint: '按住 ▲ 俯衝，直到紅色 PULL UP，然後立刻按 ▼ 拉起。',
    test: ({ s }) => (s.warnMask & 1) !== 0,
    hold: 0.2,
  },
  {
    id: 'recover',
    title: '實作：改出',
    hint: '拉起後讓警告消失，並回到 1000 m 以上。',
    test: ({ s }) => s.altitude > 1000 && s.warnMask === 0,
    hold: 1.0,
  },
];

export const TUTORIAL_CHAPTERS: readonly TutorialChapter[] = [
  { id: 'controls', title: '基本操作與設備', en: 'CONTROLS', summary: '鍵盤／滑鼠／觸控／手把全部操作：起飛、俯仰滾轉方向舵、油門後燃器、起落架、環顧縮放、MFD 與座艙開關。', steps: CONTROLS },
  { id: 'setup', title: '導航、裝備與任務', en: 'SETUP', summary: '地圖導航航點、雷達面板、裝備頁與莢艙、任務戰役、自動駕駛與面板收合。', steps: SETUP },
  { id: 'sensors', title: '雷達鎖定與盲降實作', en: 'RADAR & ILS', summary: '用真實遊戲狀態練習：選目標→鎖定品質→逐彈種發射條件→反制；選信標→攔截 ILS→盲降→穩定進場與重飛判斷。', steps: SENSORS },
  { id: 'math', title: '簡易計算', en: 'FLIGHT MATH', summary: '互動試算與練習題：單位換算、距離時間、燃油航程、MTOW、3°下滑道、進場速度、轉彎 G、飛彈射程縮放。', steps: MATH },
  { id: 'knowledge', title: '飛行知識與警告', en: 'KNOWLEDGE', summary: 'HUD 讀數、失速與過載、警告、地形與降落基礎，並實作警告改出。', steps: KNOWLEDGE },
];

/** Steps of a chapter that apply to this aircraft / input device. */
export function chapterSteps(
  chapter: TutorialChapter,
  opts: { afterburner: boolean; touch: boolean; gamepad?: boolean },
): TutorialStep[] {
  return chapter.steps.filter((st) =>
    (opts.afterburner || !st.needsAfterburner)
    && (!opts.touch || !st.keyboardOnly)
    && (opts.gamepad || !st.gamepadOnly));
}

export interface TutorialView {
  index: number;
  total: number;
  title: string;
  hint: string;
  touchHint: string;
  gamepadHint: string;
  body: readonly string[];
  touchBody: readonly string[];
  kind: 'action' | 'read' | 'quiz';
  quiz: TutorialQuiz | null;
  calculator: TutorialCalculator | null;
  /** Feedback for the last quiz answer (null before answering). */
  feedback: string | null;
  /** Live correction hint for action steps. */
  correction: string | null;
  done: boolean;
  progress: number;
  wantsAutopilot: boolean;
  caution: string | null;
}

/** Guided checklist driven by physics snapshots plus UI/sensor events. */
export class Tutorial {
  private index = 0;
  private held = 0;
  private lastTime = -1;
  private seen = new Set<TutorialEvent>();
  private readonly flags = new Set<TutorialFlag>();
  private waypoint: { x: number; z: number } | null = null;
  private lock: LockState | null = null;
  private ils: IlsState | null = null;
  private autolandBlockers: readonly string[] = [];
  private feedback: string | null = null;

  constructor(private readonly steps: readonly TutorialStep[] = CONTROLS) {}

  reset(): void {
    this.index = 0;
    this.held = 0;
    this.lastTime = -1;
    this.seen.clear();
    this.feedback = null;
  }

  note(e: TutorialEvent): void {
    this.seen.add(e);
  }

  setFlag(flag: TutorialFlag, on: boolean): void {
    if (on) this.flags.add(flag);
    else this.flags.delete(flag);
  }

  setWaypoint(wp: { x: number; z: number } | null): void {
    this.waypoint = wp;
  }

  setLockState(lock: LockState | null): void {
    this.lock = lock;
  }

  setIlsState(ils: IlsState | null): void {
    this.ils = ils;
  }

  setAutolandBlockers(blockers: readonly string[]): void {
    this.autolandBlockers = blockers;
  }

  private context(s: AircraftSnapshot): TutorialContext {
    return {
      s, seen: this.seen, flags: this.flags, waypoint: this.waypoint,
      lock: this.lock, ils: this.ils, autolandBlockers: this.autolandBlockers,
    };
  }

  private advance(): void {
    this.index++;
    this.held = 0;
    this.seen = new Set();
    this.feedback = null;
  }

  acknowledge(): void {
    if (this.steps[this.index]?.kind === 'read') this.advance();
  }

  /** Answer the current quiz; advances on a correct answer. */
  answerQuiz(value: number): { correct: boolean; feedback: string } {
    const step = this.steps[this.index];
    if (!step?.quiz) return { correct: false, feedback: '' };
    const q = step.quiz;
    const correct = q.choices
      ? value === q.answer
      : answerWithin(value, q.answer, q.tolerance ?? 0.08);
    this.feedback = correct
      ? `✓ 正確。${q.explain}`
      : `✗ 再想想。提示：${q.explain}`;
    if (correct) {
      const feedback = this.feedback;
      this.advance();
      this.feedback = feedback; // keep the explanation visible on the next step briefly
      return { correct, feedback };
    }
    return { correct, feedback: this.feedback };
  }

  skip(): void {
    if (this.index < this.steps.length) this.advance();
  }

  /** Jump to a step by id (chapter page / review); returns false if unknown. */
  jumpTo(stepId: string): boolean {
    const i = this.steps.findIndex((s) => s.id === stepId);
    if (i < 0) return false;
    this.index = i;
    this.held = 0;
    this.seen = new Set();
    this.feedback = null;
    return true;
  }

  update(s: AircraftSnapshot): TutorialView {
    const dt = this.lastTime < 0 ? 0 : Math.max(0, Math.min(0.25, s.time - this.lastTime));
    this.lastTime = s.time;
    const step = this.steps[this.index];
    if (step && step.kind !== 'read' && step.kind !== 'quiz' && !s.crashed) {
      if (step.test(this.context(s))) {
        this.held += dt;
        if (this.held >= step.hold) this.advance();
      } else {
        this.held = 0;
      }
    }
    const cur = this.steps[this.index];
    const reading = cur?.kind === 'read' || cur?.kind === 'quiz';
    const expectsTerrain = cur?.id === 'terrain';
    let caution: string | null = null;
    if (cur && !reading && !expectsTerrain && !s.crashed && (s.warnMask & 1) !== 0) caution = '注意：PULL UP！先拉起來，再繼續練習。';
    else if (cur && !reading && !expectsTerrain && s.altitude < 600 && s.airspeed > 40) caution = '高度偏低，先拉高再繼續。';
    const doneHint = '本章完成！你可以繼續自由飛行、按 R 重新開始，或回教學頁挑下一章。';
    return {
      index: this.index,
      total: this.steps.length,
      title: cur?.title ?? '完成',
      hint: cur?.hint ?? doneHint,
      touchHint: cur?.touchHint ?? cur?.hint ?? doneHint,
      gamepadHint: cur?.gamepadHint ?? cur?.hint ?? doneHint,
      body: cur?.body ?? [],
      touchBody: cur?.touchBody ?? cur?.body ?? [],
      kind: cur?.kind ?? 'action',
      quiz: cur?.quiz ?? null,
      calculator: cur?.calculator ?? null,
      feedback: this.feedback,
      correction: cur && !reading && !s.crashed ? cur.correction?.(this.context(s)) ?? null : null,
      done: !cur,
      progress: cur ? (reading ? 0 : cur.hold > 0 ? Math.min(1, this.held / cur.hold) : 0) : 1,
      wantsAutopilot: reading,
      caution,
    };
  }
}
