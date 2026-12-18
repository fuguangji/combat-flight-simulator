# FighterController API

**版本：** `1.2.0`

可在瀏覽器主控台與遊戲腳本中透過 `window.fighterController` 使用，也可從 `src/api/fighterController.ts` 匯入。

本 API 可建立與控制額外的模擬飛機。外部飛機使用與玩家相同的 Rust / WASM 飛行動力模型、固定步進 Worker 與世界碰撞場景，並透過既有交通飛機視覺管線渲染。API 提供飛行控制、遙測、條件監控、控制序列與有限的外觀控制。

> 本 API 不提供武器掛載、發射、鎖定、導引或傷害控制。文件中的武器相關欄位不屬於目前公開 API。

## 快速開始

不要使用同步 `while` 迴圈等待模擬狀態，這會阻塞主執行緒。請使用 `onUpdate`、`waitUntil` 或 `driveSequence`。

```ts
const fc = window.fighterController!;

const wingman = await fc.addNew('crotalus-21', {
  id: 'wing-1',
  pos: [0, 900, 0],
});

fc.setThrottle('wing-1', 75);

await fc.waitUntil('wing-1', { speedAbove: 160 });

await fc.driveSequence('wing-1', [
  { command: 'rollRight', durationMs: 70, gapMs: 100 },
  { command: 'pull', durationMs: 45 },
]);

console.log(fc.info('wing-1'));
```

## 公開型別

```ts
export type FighterDriveCommand =
  | 'pull' | 'push'
  | 'rollLeft' | 'rollRight'
  | 'yawLeft' | 'yawRight';

export type FighterToggleCommand = 'gear' | 'flaps';

export type FighterErrorCode =
  | 'DUPLICATE_ID'
  | 'UNKNOWN_AIRCRAFT'
  | 'LIMIT_EXCEEDED'
  | 'INVALID_POS'
  | 'LOAD_LIMIT' // 保留碼；目前版本不會發出
  | 'INVALID_OPTIONS'
  | 'WORKER_START_FAILED'
  | 'TIMEOUT'
  | 'SIMULATION_PAUSED';

export interface FighterSpawnOptions {
  id: string;
  /** 世界座標，公尺。 */
  pos: [number, number, number];
  /** 從正北開始順時針，弧度；預設 0。 */
  headingRad?: number;
  /** 初始真空速，m/s；預設使用機型設定值。 */
  speed?: number;
}

export interface FighterInfo extends AircraftSnapshot {
  readonly id: string;
  readonly aircraftKey: string;
  /** 三維速度大小，m/s。 */
  readonly speed: number;
  /** 三維速度大小，km/h。 */
  readonly speedKmh: number;
}
```

`AircraftSnapshot` 的欄位包含：

- 時間與姿態：`time`、`position`、`orientation`、`velocity`、`angularVelocity`
- 飛行狀態：`airspeed`、`altitude`、`mach`、`alpha`、`beta`、`loadFactor`、`throttle`
- 警告與碰撞：`stallWarning`、`crashed`、`crashKind`、`crashTime`、`impactTime`、`warnMask`、`warnLevel`、`warnPrimary`
- 動力與燃油：`fuel`（kg）、`power`、`afterburner`、`gLimiting`、`thrust`、`gAvailable`、`dynamicPressure`、`elevator`
- 著陸：`landed`、`landingKind`、`landingSink`

`info()` 與 `playerInfo` 傳回的物件及向量均為快照複本，不會因呼叫端修改而改變模擬狀態。

## 公開屬性

### `fighterController.playerInfo`

最新玩家飛機快照；第一筆飛行快照到達前為 `null`。除 `AircraftSnapshot` 欄位外，另有 `speed`（m/s）及 `speedKmh`（km/h）。

### `fighterController.gameInfo`

傳回唯讀遊戲狀態：

- `mode`：`loading`、`menu`、`flying`、`paused` 或 `crashed`
- `paused`：目前是否不在 `flying` 模式
- `timeSeconds` / `timeMs`：玩家模擬時間
- `weather`：目前為 `null`
- `weatherAvailable`：目前為 `false`

預留天氣型別：

```ts
export interface WeatherInfo {
  readonly wind: [number, number, number]; // 世界座標，m/s
  readonly turbulence: number;            // 0..1
  readonly visibility: number;            // m
}
```

實際天氣模型接入前，`weather` 維持 `null`，不會回傳假造的天氣資料。

### `fighterController.radar`

唯讀陣列，包含目前雷達範圍內的空中接觸：

```ts
export interface RadarContact {
  readonly id: string;
  readonly aircraftKey: string;
  readonly source: 'scenario' | 'external';
  readonly position: Vec3;
  readonly velocity: Vec3;
  readonly distance: number;   // m
  readonly distanceKm: number;
  readonly speed: number;       // m/s
}
```

只包含空中接觸，不包含地面站點。外部飛機在雷達範圍內時會列入。此資料不包含目標鎖定狀態。

### `fighterController.units`

凍結的單位字典：`position`、`velocity`、`speed` 使用公尺及公尺/秒；`speedKmh` 使用公里/小時；`altitude` 使用公尺；`angle` 使用弧度；`time` 使用毫秒；`throttle` 使用百分比。

### `fighterController.constants`

凍結的常數字典，包含：

- `PHYSICS_HZ`
- `PHYSICS_DT`
- `MAX_EXTERNAL_AIRCRAFT`：8
- `MAX_CONTROL_PULSE_MS`：1000

## 方法

### `addNew(aircraftNameOrKey, options): Promise<FighterInfo>`

建立一架獨立控制的飛機。

- `aircraftNameOrKey`：註冊表鍵值或機型顯示名稱，例如 `crotalus-21`；2026-12-18 重新命名前的舊 key（如 `viper-t21`）仍可作為別名使用
- `options.id`：唯一腳本 ID
- `options.pos`：世界座標 `[x, y, z])，公尺
- `options.headingRad`：初始航向，弧度
- `options.speed`：初始速度，m/s

Promise 在 WASM Worker 初始化並取得第一筆遙測後解析。失敗時以 `FighterControllerError` 拒絕。

### 錯誤處理

```ts
import { FighterControllerError } from '../src/api/fighterController';

try {
  await fc.addNew('crotalus-21', {
    id: 'wing-1',
    pos: [0, 900, 0],
  });
} catch (error) {
  if (error instanceof FighterControllerError) {
    console.error(error.code, error.message);
  }
}
```

錯誤碼：

| 錯誤碼 | 意義 |
|---|---|
| `DUPLICATE_ID` | ID 已存在 |
| `UNKNOWN_AIRCRAFT` | 找不到機型 |
| `LIMIT_EXCEEDED` | 外部飛機數量已達上限 |
| `INVALID_POS` | 世界座標不是有限的三維數值 |
| `LOAD_LIMIT` | 預留碼；目前版本不會發出 |
| `INVALID_OPTIONS` | 參數或操作狀態不合法 |
| `WORKER_START_FAILED` | WASM Worker 初始化失敗 |
| `TIMEOUT` | 等待逾時 |
| `SIMULATION_PAUSED` | 控制序列遭遇非飛行模式 |

### `setThrottle(id, percent): boolean`

設定持續油門，輸入百分比會限制在 0 到 100。

### `setControls(id, input): boolean`

設定持續性控制軸，軸值範圍為 -1 到 1。支援 `pitch`、`roll`、`yaw`；省略的軸保留原值。

### `drive(id, command, durationMs): boolean`

排程一次有限時間的輸入脈衝。支援：

- `pull`、`push`
- `rollLeft`、`rollRight`
- `yawLeft`、`yawRight`

時間單位為模擬毫秒，限制在 1 到 1000 ms。脈衝從下一個物理步進邊界開始，Worker 會在脈衝邊界切分步進。重複呼叫可能在同一軸合併；一次性操作建議使用 `waitUntil` 或 `driveSequence`。

### `toggle(id, command): boolean`

切換外部飛機的模型外觀動畫：

- `gear`：收起 / 放下起落架外觀
- `flaps`：循環切換 0、0.5、1 三段襟翼外觀

**重要：** 這兩項目前只驅動模型動畫，不改變 WASM 飛行物理、阻力、升力或碰撞狀態。

### `waitUntil(id, condition, options?): Promise<FighterInfo>`

等待條件成立後解析 Promise。支援條件：

```ts
await fc.waitUntil('wing-1', { speedAbove: 160 });
await fc.waitUntil('wing-1', { altitudeBelow: 600 });
await fc.waitUntil('wing-1', (info) => info.loadFactor < 1.2);
```

物件條件包含 `speedAbove`、`speedBelow`、`altitudeAbove`、`altitudeBelow`、`crashed`、`landed`。可用 `{ timeoutMs: 30000 }` 設定牆鐘逾時，預設 30 秒。

也可使用常駐 callback 形式：

```ts
const stopWatching = fc.waitUntil(
  'wing-1',
  { speedAbove: 160 },
  (info) => console.log('Threshold reached', info.speed),
);

// 不再監控時取消
stopWatching();
```

Callback 形式採用邊緣觸發：條件由 false 轉為 true 時呼叫一次；條件再次變為 false 後重新待命。回傳取消訂閱函式。

### `driveSequence(id, steps): Promise<FighterInfo>`

依序執行多個短脈衝，不必自行撰寫 pulse latch。

```ts
await fc.driveSequence('wing-1', [
  { command: 'rollRight', durationMs: 70, gapMs: 100 },
  { command: 'pull', durationMs: 45 },
  { command: 'push', durationMs: 50 },
]);
```

每一步包含 `command`、`durationMs`（1–1000 模擬毫秒）及可選的 `gapMs`。序列以模擬時間計時；若飛機被移除、模擬離開 flying 模式或等待逾時，Promise 會拒絕。

### `formationWaypoint(targetId, options?): Vec3 | null`

計算玩家或另一架外部飛機後方的非交戰編隊位置。

```ts
const station = fc.formationWaypoint('player', {
  trailingDistance: 250,
  altitudeOffset: 20,
});
```

`targetId` 可為 `'player'` 或外部飛機 ID。此方法只計算世界座標中的編隊位置，不會自動操縱飛機，也不會計算攔截或武器導引。

### `exist(id): boolean`

若飛機已註冊且尚未墜毀或安全著陸，回傳 `true`。

### `info(id): FighterInfo | null`

傳回最新唯讀遙測快照；尚無快照或 ID 不存在時回傳 `null`。墜毀狀態透過 `info.crashed === true` 表示，不會改成另一種回傳型別。

### `list(): readonly string[]`

傳回目前所有已註冊外部飛機 ID，包含已墜毀但尚未移除的項目。

### `remove(id): boolean`

終止該飛機的 Worker，並從外部飛機交通視覺中移除。此操作是立即移除，不提供爆炸、撞地或失速動畫參數。

### `onUpdate(callback): () => void`

每個動畫影格呼叫一次 callback，傳入 `dtSeconds`。回傳取消訂閱函式。

```ts
const unsubscribe = fc.onUpdate((dtSeconds) => {
  const info = fc.info('wing-1');
  if (info) {
    // 在這裡更新自己的非阻塞腳本
  }
});

// 不再需要時
unsubscribe();
```

## 注意事項

- 外部飛機使用獨立 Physics Worker，但與玩家共用相同的 WASM 飛行動力模型與世界碰撞場景。
- 外部飛機透過既有交通飛機視覺管線渲染，並可出現在雷達資料中。
- 雷達範圍與靈敏度由既有座艙設定控制。
- 目前沒有實際天氣模型；`gameInfo.weather` 維持 `null`。
- `toggle('gear' | 'flaps')` 目前只改變外觀動畫，不改變飛行物理。
- 目前不支援外部飛機彼此之間，或外部飛機與玩家之間的飛機對飛機碰撞反應。
- 本 API 不提供武器掛載、發射、鎖定、導引或傷害控制。
