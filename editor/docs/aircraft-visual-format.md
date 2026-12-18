# 飛機模型建模者手冊（V3）

> 本文件是飛機模型編輯器與遊戲端共用的建模規範。編輯器端副本位於 `editor/docs/aircraft-visual-format.md`；遊戲端副本位於 `docs/aircraft-visual-format.md`。兩份內容應同步維護。

## 1. 先理解座標：所有尺寸以公尺計

模型使用飛機本體座標，不是 Three.js 預設的「Z 軸向前」：

| 軸 | 正方向 | 建模用途 |
|---|---|---|
| +X | 機首／前方 | 機鼻、前機身、儀表板 |
| -X | 機尾／後方 | 尾錐、發動機、尾翼 |
| +Y | 上方 | 機背、垂直尾翼、座艙頂部 |
| -Y | 下方 | 機腹、起落架方向 |
| +Z | 飛機右側 | 右機翼、右側控制台 |
| -Z | 飛機左側 | 左機翼、左側控制台 |

所有長度、位置和縮放都以公尺為單位；旋轉使用弧度。不要把「前方」誤設為 +Z，也不要把機翼左右方向放到 X 軸。

## 2. V2 / V3 檔案結構

每架飛機的飛行與座艙資料仍以 `src/aircraft/data/<aircraft-key>.json` 為準；外觀模型則獨立儲存為 `src/aircraft/visuals/<aircraft-key>.json`。編輯器只負責外觀建模，匯出時無尾焰輸出純視覺 V2/V3 JSON、有尾焰輸出純視覺 V3 JSON，不會包入或改動 `physics`、`cockpit`、`specs`。請將匯出結果存入 `src/aircraft/visuals/`，不要用它取代 `data` 中的完整機型資料。

遊戲載入外觀時，若機型資料內有 `visual` 會優先使用；否則讀取 `src/aircraft/visuals/<aircraft-key>.json`，最後才使用程序化預設模型。新建或修改外觀時，請以獨立的 `visuals` 檔案作為編輯器匯出目標。

基本結構：

```json
{
  "version": 2,
  "name": "Aircraft display name",
  "aircraftKey": "aircraft-key",
  "components": [
    { "id": "aircraft-root", "name": "飛機本體" },
    { "id": "component-fuselage", "name": "機身", "parent": "aircraft-root" }
  ],
  "parts": [
    {
      "id": "fuselage-shell",
      "componentId": "component-fuselage",
      "shape": "cylinder",
      "radiusTop": 0.3,
      "radiusBottom": 0.4,
      "height": 6.2,
      "rotation": [0, 0, -1.5707963]
    }
  ]
}
```

- `version: 2` 表示沒有尾焰設定；`version: 3` 表示具有 `exhaust` 欄位。\n- `version: 3` 的 `exhaust` 必須包含 `nozzles`、`flameColor`、`coreColor`、`smokeColor`、`length`、`width`、`afterburnerMultiplier`、`smokeDensity`、`powerThreshold`。\n- `nozzles` 是模型座標中的噴口位置，格式為 `[[x, y, z], ...]`，單位為公尺；其餘欄位皆為視覺渲染參數，不參與飛行物理。\n- 版本 1 舊資料仍會遷移為 V2；不會自動生成尾焰。 舊機型資料中的 `effects.exhaust` 僅保留作為相容遷移來源；V3 視覺檔一旦存在，遊戲渲染以 `visual.exhaust` 為準。
- `components` 是階層節點；必須只有一個根節點，建議 ID 固定為 `aircraft-root`。
- `parts` 是實際幾何；每個 part 必須指定存在的 `componentId`。
- `aircraftKey` 必須與對應 `src/aircraft/data/*.json` 的 `key` 一致；它只用來識別這份外觀屬於哪架飛機。
- ID 必須唯一且穩定。不要依賴清單順序來識別零件。

## 3. Component 與 Part 的分工

**Component 是組件／樞軸，Part 是幾何細節。**

建議階層：

- `aircraft-root`
  - `fuselage`
  - `nose`
  - `left-wing`、`right-wing`
  - `tail`
  - `cockpit-interior`
    - `pilot-seat`
    - `instrument-panel`
    - `hud`
    - `control-stick`
    - `cockpit-canopy`

一個組件可以包含多個 Part。需要一起移動、旋轉或動畫的零件應放在同一個 Component 底下。組件的位置是相對父組件的位置；Part 的位置則是相對所屬 Component 的局部位置。不要為了方便把所有幾何都堆在根節點，也不要把整架飛機拆成互不相關的根組件。

## 4. 機身與機翼建模順序

1. 建立機身主體，確認機首朝 +X。
2. 建立機鼻，放在機身前方；尾錐和發動機放在 -X 一側。
3. 建立左右機翼：左翼通常使用 -Z，右翼使用 +Z。可先完成一側，再沿 Z 軸鏡像。
4. 建立水平尾翼與垂直尾翼。垂直尾翼應主要向 +Y 延伸。
5. 再建立座艙、座艙罩、起落架艙門等細節。
6. 從正面、側面、俯視與斜視角檢查比例，確認沒有零件重疊或離開機體。

機翼輪廓通常使用 `polygon`，`plane: "xz"`；垂直尾翼可使用 `plane: "xy"`。擠出厚度由 `depth` 控制。圓柱的預設長軸是 Y 軸，若要沿機身 X 軸延伸，通常需要繞 Z 軸旋轉約 -90°。

## 5. 座艙與飛行員視點（最重要）

飛行視角的攝影機固定在飛行員眼點；它不是機體原點，也不是機鼻位置。模型的座椅、頭枕、儀表板、HUD 和座艙罩必須圍繞同一個眼點安排。

目前共用座艙範本的參考位置（機體座標、公尺）：

| 部件 | 建議位置／範圍 |
|---|---|
| 座椅坐墊中心 | 約 `[-0.62, 0.06, 0]` |
| 座椅靠背中心 | 約 `[-0.90, 0.50, 0]` |
| 頭枕中心 | 約 `[-1.01, 1.00, 0]` |
| 儀表板中心 | 約 `[0.88, 0.48, 0]` |
| HUD 中心 | 約 `[1.22, 0.92, 0]` |
| 座艙罩中心 | 約 `[0, 0.67, 0]` |
| 飛行員眼點 | 約 `[-0.72, 1.05, 0]` |

這些是目前範本的校準起點，不是所有機型都必須照抄。每架飛機都應依座椅實際位置微調眼點。

**眼點設定位置：** `src/aircraft/data/<aircraft-data-file>.json` 的 `cockpit.eyeOffset`，格式為 `[x, y, z]`。這個欄位屬於機型設定，不是 V2/V3 視覺 JSON 的 `parts` 欄位。

例如：

```json
"cockpit": {
  "eyeOffset": [-0.72, 1.05, 0],
  "fovDeg": 70
}

可選的機腹觀測攝影機設定也放在同一個機型 JSON 的 `cockpit.podCamera`，位置使用機體座標、公尺；方向固定朝機腹（機體 -Y），會隨機身姿態轉動，不做地面穩定：

```json
"podCamera": {
  "offset": [0, -0.45, 0],
  "fovDeg": 58
}
```

每架機型都可獨立調整 `offset` 與 `fovDeg`。這是觀測攝影機安裝資料，不屬於外觀編輯器匯出的 V2 視覺模型。
```

校準原則：

- X 必須落在座椅附近，通常略在頭枕前方；絕不可把正值機鼻座標當成眼點。
- Y 應高於坐墊，接近坐姿飛行員眼睛高度。
- Z 通常為 0，除非駕駛位置本來就偏向一側。
- 從眼點看出去，儀表板應在前下方，HUD 位於前方視線附近，座椅與頭枕應在身後，座艙罩應包覆頭部周圍。
- 若回頭時完全看不到座椅／頭枕，先檢查眼點和座椅位置，不要用 CSS 假造座艙。

## 6. 編輯器操作流程

1. 開啟飛機模型編輯器，在模型名稱旁輸入模型名稱及正確的 `機型 Key`。
2. 先保留唯一根組件 `aircraft-root`，再建立機身、機翼、尾翼與座艙等 Component。
3. 選取所屬 Component，再新增 Box、Cylinder、Cone、Sphere、Torus 或 Polygon 等 Part。
4. 以局部座標調整 Part 的位置、旋轉和尺寸；需要成組移動或動畫的零件應先建立 Component。
5. 使用格線和座標軸檢查方向；拖曳模型從正面、側面、上方和內部檢查。
5. 幾何可用圓角方體、膠囊體與旋轉曲面補足曲面細節；旋轉曲面的截面點按 `[半徑, Y]` 排列。
6. 布林運算：先選取第一個物件，按聯集／差集／交集，再選取同一組件中的第二個物件。運算會以結果網格取代兩個來源物件，建議先複製備份。
6. 建立座艙時可使用「建立座艙內飾」作為起點，再調整座椅、儀表、HUD、操縱桿、側台與座艙罩。
7. 使用動畫測試台逐一檢查已綁定的動畫通道。
8. 按「複製 JSON」，將匯出內容存為 `src/aircraft/visuals/<aircraft-key>.json`。
9. 到對應的 `src/aircraft/data/*.json` 校準 `cockpit.eyeOffset`；確認眼點與座椅對齊後再進行遊戲內測試。

## 7. 可用幾何與材質欄位

支援形狀：`box`、`roundedBox`、`cylinder`、`hollowCylinder`、`cone`、`sphere`、`capsule`、`torus`、`polygon`、`lathe`、`mesh`。

- `roundedBox`：圓角方體，使用 `bevelSize`、`bevelThickness`、`bevelSegments` 控制邊角。
- `capsule`：膠囊體，使用 `radius`、`height`、`radialSegments`。
- `lathe`：旋轉曲面，`profile` 是 `[半徑, Y]` 點列，可用於製作軸對稱外殼與接頭。
- `mesh`：布林運算輸出的三角網格，使用 `meshVertices` 與 `meshIndices` 保存，匯出 JSON 後仍可載入。

常用欄位：

- 幾何尺寸：`width`、`height`、`depth`、`radius`、`radiusTop`、`radiusBottom`、`innerRadius`、`tube`
- 位置與姿態：`position`、`rotation`、`scale`
- 材質：`color`（`#RRGGBB`）、`metalness`、`roughness`、`opacity`、`visible`
- 多邊形：`vertices`、`plane`、`depth`

材質的 `metalness`、`roughness`、`opacity` 範圍均為 0 到 1。幾何尺寸必須是大於 0 的有限數值。

## 8. 尾焰視覺設定（V3）

在飛機模型編輯器右側的「引擎尾焰」區塊啟用 V3 設定。勾選後會把目前機型舊版的尾焰資料複製到視覺設定（若沒有舊資料則使用預設值）；取消勾選會移除 `exhaust` 並降回 V2。

- 噴口位置：使用模型座標 `[x, y, z])，可輸入多組噴口；每個模型最多 8 組。
- 外焰、焰心、煙霧顏色：純顯示色彩，可使用任意合法的 `#RRGGBB`。
- 長度、寬度：控制尾焰外觀尺寸，單位為公尺。
- 加力外觀倍率：只控制動畫外觀比例，不影響飛行物理。
- 煙霧密度、透明度、尺寸、生命週期、擴散與延伸距離：分別控制粒子濃度、透明度、螢幕尺寸、可見時間與分布範圍；只影響畫面。
- 顯示門檻：控制尾焰開始顯示的視覺強度門檻。
- 動畫測試台的「尾焰預覽強度」可即時檢查顏色、噴口位置與粒子效果；不會寫入飛行參數。

V3 範例：

```json
{
  "version": 3,
  "exhaust": {
    "nozzles": [[-3.1, -0.02, -0.48], [-3.1, -0.02, 0.48]],
    "flameColor": "#ff9a4a",
    "coreColor": "#fff0d4",
    "smokeColor": "#766e68",
    "length": 1.75,
    "width": 0.38,
    "afterburnerMultiplier": 1.9,
    "smokeDensity": 0.22,
    "powerThreshold": 0.2
  },
  "components": [{ "id": "aircraft-root", "name": "飛機本體" }],
  "parts": []
}
```


## 8A. 虛構裝備外觀與整合尾焰（Weapon Appearance V1）

裝備外觀使用獨立 JSON，例如 `src/encyclopedia/weapon-visuals/nova17.json`。這份資料描述圖鑑／模型展示所需的視覺識別、配色、模型預設與尾焰；它不是機型資料，也不應放進 `physics`、玩法欄位或任何現實裝備參數表。

- `schema`:固定為 `cfs.weapon-appearance.v1`。
- `id`:對應圖鑑模型 ID；Stellarine-17 的顯示名稱為「Stellarine-17 超新星17號」。
- `visualOnly`:必須為 `true`，表示此檔案只供外觀渲染。
- `modelPreset`:選擇 `weaponModels.ts` 中的原創程序化造型。
- `palette`、`style`:外殼配色與美術描述。
- `exhaust`:同一份外觀資產中的尾焰設定，包括噴口視覺位置、外焰／焰心／光暈顏色、長寬、焰心比例、透明度、脈動與煙霧顯示選項。這些值只控制圖鑑動畫與匯出的視覺網格。

編輯器匯出的完整可編輯模型 JSON，請存為 `src/encyclopedia/weapon-visuals/models/<id>.json`（例如 `models/stellarine17.json`）。這個檔案使用 `{"kind":"missile-visual","version":1,"id":"stellarine17","visual":{...}}` 外層格式；原本的 `src/encyclopedia/weapon-visuals/<id>.json` 仍保留配色、預設造型與圖鑑尾焰美術設定，兩者用途不同。共用模型載入器會優先讀取 `models/` 中的編輯器模型，沒有該檔案時才使用程序化預設。

Stellarine-17 範例的尾焰由外焰、焰心與光暈三層組成；圖鑑預覽會以時間脈動動畫呈現。煙霧目前關閉。若將外觀匯出至編輯器相容格式，會使用 V3 視覺結構保存尾焰描述，並把可見尾焰網格一併匯出。

**重要界線：** 裝備尾焰是美術效果，不代表真實推進系統；不得將此 JSON 的顏色、長度、位置、脈動或煙霧欄位解讀成推力、燃燒、導引、速度、射程、命中或其他物理／武器參數。裝備玩法資料仍與外觀 JSON 分離。


## 8B. 引擎煙霧與大氣雲層（純視覺）

V3 的 `exhaust` 可使用下列煙霧欄位；它們只控制視覺粒子，不參與推力、飛行物理或空氣動力計算：

| 欄位 | 意義 | 建議範圍 |
|---|---|---|
| `smokeColor` | 煙霧顏色（十六進位色碼） | 依美術風格 |
| `smokeDensity` | 粒子密度／視覺濃度 | 0–1 |
| `smokeOpacity` | 整體透明度 | 0–0.8 |
| `smokeSize` | 粒子基準螢幕尺寸（px），會依深度縮放 | 8–36 |
| `smokeLifetimeSeconds` | 粒子可見時間 | 3–15 秒 |
| `smokeSpread` | 煙霧橫向擴散尺度 | 0.1–4 |
| `smokeDriftDistance` | 粒子沿機體後方延伸的視覺距離 | 2–30 |
| `haloColor` | 尾焰光暈顏色 | `#RRGGBB` |
| `coreLengthRatio` / `coreWidthRatio` | 焰心相對外焰的長寬比例 | 0.1–1 |
| `opacity` | 尾焰整體透明度 | 0–1 |
| `pulseRate` / `pulseAmplitude` | 尾焰脈動頻率與幅度 | 0–30 / 0–0.5 |
| `flameRadius` | 火焰截面半徑（控制火焰粗細） | 0.03–1.5 公尺 |
| `flameTurbulence` | 程序化火焰邊緣擾動 | 0–1 |
| `lightIntensity` | 真正 PointLight 光源強度；0 可關閉照明 | 0–20 |
| `lightRange` | 火焰照明影響距離 | 1–100 公尺 |
| `lightDecay` | 光源隨距離衰減的指數 | 1–3 |

火焰由多層半透明錐形殼組成，每幀對共用錐形網格進行輕量頂點形變，加入時間變化的邊緣擾動；`flameRadius` 控制橫截面半徑。火焰同時建立真正的 Three.js `PointLight`，顏色取自 `haloColor`（未設定時使用外焰色），光強會隨引擎輸出與火焰閃爍變化。每組尾焰共用一盞不投射陰影的點光源，避免大量陰影貼圖造成效能負擔；`lightRange` 與 `lightDecay` 控制照明範圍和距離衰減。這些光源只參與場景照明，不參與飛行物理。煙霧粒子從火焰尾端之外生成，避免被火焰遮住；以固定大小的粒子池重複使用，並以較長生命週期形成連續煙帶。舊機型未提供新欄位時，渲染器會使用內建預設值。

世界渲染器的天空另有程序化雲層：WebGL2 與 WebGPU 使用相同的雙高度雲層視覺邏輯，依攝影機高度顯示上方或下方雲層。雲層是天空著色器的程序化效果，不會生成碰撞體，也不影響飛行或能見度物理。

## 9. 動畫綁定

動畫寫在 Component 的 `animation`：

```json
{
  "channel": "pitch",
  "axis": "z",
  "min": -0.16,
  "max": 0.16
}
```

- 通道：`pitch`、`roll`、`yaw`、`gear`、`flaps`、`canopy`
- 軸：`x`、`y`、`z`
- `min`、`max` 是相對基準姿態的旋轉偏移，單位為弧度。
- Component 原點應放在實際轉軸；不要把樞軸放在零件幾何中心以外卻忘記調整局部位置。

動畫測試台用來確認方向和行程。動畫只影響視覺節點，不改變飛行物理。

## 10. 匯入、匯出與生成規則

- 編輯器匯出一律是純視覺 V2/V3 JSON，不得包含外層完整機型的 `id`、`key`、`physics`、`cockpit` 或 `specs`。
- 將檔案命名為 `<aircraft-key>.json`，並放進 `src/aircraft/visuals/`。
- 導彈編輯器匯出的 `missile-visual v1`，命名為 `<id>.json` 並放進 `src/encyclopedia/weapon-visuals/models/`；請勿覆蓋同層的 `<id>.json` 美術描述檔。
- 專屬視覺 JSON 會優先於程序生成模型。
- `scripts/generate-visual-assets.mjs` 會在開發、建置與 Pages CI 前，為尚無專屬檔案的機型生成 V2 預設模型；已存在的手工模型不會被覆蓋。
- 不要把模型幾何欄位塞進飛行物理的 `physics` 區塊。
- 不要以 CSS 形狀代替真正的 3D 座艙零件。

## 11. 完成前檢查清單

- [ ] 機首朝 +X、上方朝 +Y、右翼朝 +Z。
- [ ] 只有一個根組件，所有 Component 都有有效父節點。
- [ ] 每個 Part 都有有效且唯一的 ID 與 `componentId`。
- [ ] 機身、機翼、尾翼、發動機與座艙零件分離且位置合理。
- [ ] 座椅、頭枕、儀表板、HUD 和座艙罩彼此對齊。
- [ ] `cockpit.eyeOffset` 位於座椅上的飛行員眼睛位置，而不是機鼻。
- [ ] 動畫樞軸與方向正確。
- [ ] 匯出 JSON 可由遊戲端共用載入器讀取。

## 12. 驗證

在遊戲專案根目錄執行：

```bash
npm run generate:visuals
npm test -- --run tests/aircraft-builder.test.ts
npm run build
```

V2/V3 的結構驗證會拒絕多個根節點、孤兒組件、循環父子關係、重複 ID、孤兒 Part、無效幾何尺寸及不合法動畫欄位。完成建模後仍須在遊戲中實際檢查第一人稱座艙視角；通過 JSON 驗證不等於視覺比例已經校準。

## 座艙撥動開關設計規範

> 實作：`src/cockpit/switchDesign.ts`（資料）、`src/cockpit/sceneControls.ts`（3D 造型）；`tests/switchDesign.test.ts` 會檢查下列規則。

1. **只放飛行操作**：AUTO 自動駕駛、GEAR 起落架、CANOPY 座艙罩、WPT 下一航點、FIELD 機場/航艦、APP 降落引導。暫停、視角回正、武器等非飛行按鈕不得出現在撥動開關列。
2. **固定順序**：由左至右依上列順序排成單排，沿面板中線置中、等間距。
3. **位置不遮擋**：開關底板高度 y = 0.21 m，最高點 ≤ 0.31 m（MFD 外殼下緣最低 0.33 m 再留 0.02 m 間隙，含底板傾角的真實最高點）；總寬不得超出面板半寬 0.74 m；間距 pitch ≥ 0.17 m。版面座標以 `src/cockpit/layout.ts` 為單一來源，`tests/cockpitLayout.test.ts` 逐機型驗證視線 keep-out 與不重疊。
4. **依機型選造型**（`SwitchStyle`）：`bat` 蝙蝠柄（戰鬥機）、`paddle` 槳式（匿蹤/高性能）、`rocker` 搖臂（運輸/巡邏/偵察）、`slide` 滑動（無人/太空）、`guarded` 護蓋（重型機，防誤觸）。
5. **護蓋規則**：重型機的 GEAR、CANOPY（超大型機再加 AUTO）使用紅色翻蓋；開關 ON 時護蓋掀起。
6. **標示**：底板上以細白字雙語標示（英文在上、中文在下），朝向飛行員。
7. **狀態燈**：每個開關旁一顆 LED，ON 時以機型 accent 色發光；瞬時開關按下時閃爍約 0.2 秒。
8. **底座**：整排開關下方有固定軌座，視覺上與面板為一體，隨機身移動。
9. **新機型**：在 `SWITCH_DESIGNS` 加入機型鍵與造型；未登錄者使用預設蝙蝠柄。
