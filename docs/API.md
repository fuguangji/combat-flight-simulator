## FighterController API

**版本：** `1.0.0`

這個 API 可以在瀏覽器主控台和遊戲腳本中以 `window.fighterController` 使用，也可以從 `src/api/fighterController.ts` 匯入。

這個 API 控制額外的模擬飛機，使用和玩家相同的 Rust / WASM 飛行動力模型與固定步進 Worker 架構。外部飛機會渲染在世界中，也會出現在雷達讀數裡。API 提供飛行控制與遙測資料、武器發射及鎖定，不提供武器導引或損傷控制。

### 快速開始
不要使用同步 `while` 迴圈來做模擬更新，它會阻塞渲染與 Worker 訊息處理，請改用 `onUpdate`。一次 `drive` 呼叫會排程一個有限的輸入脈衝，在每個 update 都呼叫它，會刻意產生重複脈衝。

### 公開屬性

**`fighterController.playerInfo`**
傳回最新玩家飛機快照，若在第一次飛行快照之前則為 `null`。

**`fighterController.gameInfo`**
傳回：
- **mode**：目前遊戲模式（`loading`、`menu`、`flying`、`paused` 或 `crashed`）。
- **paused**：是否不在 `flying` 模式。
- **weather**：目前為 `null`。

### 方法

**`addNew(aircraftName, options)`**
建立一架獨立控制的飛機。

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| aircraftName | `aircraftName` | 註冊表鍵值（例如 `viper-t21`） |
| options.id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
| options.pos | `Vec3` | 世界位置，單位公尺 |
| options.wingStore | `storeList` | 飛機的掛翼飛彈 |
| options.fuel | `string`| 飛機的初始燃油 |
### Returns:
成功： `SUCCESS`
重複的id：`DUPLICATE_ID`
未知飛機類型：`UNKNOWN_AIRCRAFT`
已達數量上限：`LIMIT_EXCEEDED`
非法座標：`INVALID_POS`
載重限制：`LOAD_TOO_MUCH`
燃油限制：`FUEL_TOO_MUCH`
其他錯誤：`UNKNOWN_ERROR`


**`setThrottle(id, percent)`**
設定持續性油門

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
| percent | `number` | 0 到 100 百分比，數值會被箝制在此範圍內。 |
### Returns:
`boolean`


**`drive(id, command, durationMs)`**
操縱飛機

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
| command | `driveCommand` | 操控指令 |
| durationMs | `number`  | 操控的毫秒數，箝制在 33到 5016 ms。脈衝會以 33 ms 無條件捨去積分，這不是用 `setTimeout` 實作的。|
### Returns:
`boolean`

**`toggle(id,command)`**
切換或者一次性開關。一律步進一步（如部分機型襟翼：1→2→3→1）

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
| toggle | `toggleCommand` | 操控指令 |
### Returns:
`boolean`

**`exist(id)`**
檢查某飛機 ID 是否仍在飛行未墜毀。

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
### Returns:
`boolean`

**`info(id)`**
傳回最新唯讀遙測快照，若無快照可用則為 `null`，墜毀時傳回`{"crash": true}`

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
### Returns:
`FighterInfo | null `


**`list()`**
傳回所有已註冊外部飛機 ID。

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| 無| | |
### Returns:
`readonly string[]`

**`remove(id,handle?)`**
終止該飛機的飛行，預設為空中自爆。 終止worker 並移除其世界視覺物件。

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
| handle? | `removeHandle` | 對於消失的動畫處理 |
### Returns:
`boolean`

**`onUpdate(callback)`**
註冊一個每個動畫影格呼叫一次的回呼，帶有 `dtSeconds`，傳回取消訂閱函式。

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| callback | `void()` | 腳本|
### Returns:
`void()`
### 範例：監控玩家與雷達

** `waitUntil(id, condition, callback)`**
註冊一個常駐觸發函式，在condition 為true時觸發，回傳取消常駐函式

### 參數:
| 名稱 | 類型 | 描述 |
|-----------|------|-------------------|
| callback | `void()` | 腳本 |
| id | `string` | 唯一腳本指定 ID及名稱，不可與玩家名稱相同 |
| condition | `bool` | `true`時觸發 |
### Returns:
`void()`
### 範例：在PULL UP出現時自動拉高


### 引用型別的詞彙表
程式無法引用這些「型別」，但它們有助於解釋API中的一些引數。
```ts
type storeList = {
    [key in "wing" | "ATP"]?: number
}

type driveCommand = PNull< "pull"  | "push" | "rollLeft" | "rollRight" | "yawLeft" | "yawRight" >

type toggleCommand = PNull<"storeShoot" | "gear" | "flip" | "autoPilot">
// API的自動駕駛僅能使戰機繼續朝最後控制方向自動前進以及簡易警告處理

type FighterInfo = {
  warn: warning[];
  altitude: number(m);
  speed: number(kt);
  fuel: number(%);
  gear: bool;
  flip: number;
  storeLeft: storeList;
  nav: number(0~359);
}

type warning = PNull< "PULL UP" | "STALL" | "OVERSPEED" | "ENGINE FLAMEOUT" | "OVER G" | "TERRAIN" | "SINK RATE" | "AOA" | "SPEED" | "BANK ANGLE" | "FUEL LOW" | "LOW ALT" | "G LIMIT" | "BINGO FUEL">

type radar = {
  id: number;
  aircraftKey: aircraftName;
  source: PNull<"scenario" | "external" | "player" >;
  distance: number(公尺）;
  lock: bool;
}
// 地面站點會被排除。外部飛機會在位於相同雷達範圍內時被包含。

type removeHandle = PNull<
  "explosion" |     // 空中爆炸
  "crash" |            // 仰角最低，撞地
  "stall"               // 失去升力>
```


### 注意事項

- 物理使用和玩家相同的 WASM 飛行動力模型與世界碰撞場景。
- 外部飛機有獨立的物理 worker，並透過現有的交通飛機視覺管線渲染。
- 雷達接敵為唯讀。雷達範圍與靈敏度仍由現有座艙設定控制。
- 目前世界沒有實作的天氣模型，在新增之前，`gameInfo.weather` 會維持 `null`。
- 這個 API 可控制武器或武器相關系統。

現在的 API 只有「手動飛」加「看數據」，最自然的擴充是讓它從手動控制變成可以寫劇本、編隊、做 AI，請實作。

另外一個必須先做的底層擴充：
- **劇本工具**：`driveSequence(id, [...])` 這種高階 helper，可以讓新手不用自己寫 `pulseSent` 這種閂鎖邏輯。
