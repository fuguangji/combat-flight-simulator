# 模型資產清單與寫實化路線圖（批次 D）

使用者目標：「整理各模型，利用 Blender 慢慢將整體所有內容全部寫實化。」
本文件是批次 D 的資產總帳：現況、管線規範、分階段順序與每階段驗收標準。
所有模型皆為原創虛構設計，不複製現實戰機／武器的外形、尺寸或標記。

## 1. 資產盤點（2026-12-18，D1 開始時）

### 1.1 戰機（16 型）

| id | key | 名稱 | 現況來源 | 品質落差 |
|---|---|---|---|---|
| 0 | crotalus-21 | Crotalus-21 響尾蛇21號 | **D1 Blender 旗艦**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 1 | pelagia-9 | Pelagia-9 亞特蘭提斯9號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 2 | acantha-15 | Acantha-15 棘刺15號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 3 | umbra-35 | Umbra-35 暗影35號 | **D1 Blender 旗艦**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 4 | borealis-7 | Borealis-7 極光07號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 5 | bastion-99 | Bastion-99 泰坦99號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 6 | accipiter-16 | Accipiter-16 遊隼16號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 7 | revenant-3 | Revenant-3 幽靈03號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 8 | brontide-97 | Brontide-97 雷暴97號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 9 | aquila-22 | Aquila-22 猛禽22號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 10 | foehn-4 | Foehn-4 狂風04號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 11 | sirocco-8 | Sirocco-8 暴風08號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 12 | pallas-s | Pallas-S 雅典娜S | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 13 | vespa-18 | Vespa-18 胡蜂18號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 14 | noctua-12 | Noctua-12 黑鷹12號 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋程序模型（遠距 LOD/後備） | 飛行近距已 glTF |
| 15 | helios-keep-37 | Helios Keep-37 太陽神堡壘37 | **D2 Blender 參數化**（圖鑑/機庫/飛行 D3）＋編輯器 V2 JSON（遠距 LOD/後備） | 飛行近距已 glTF |

程序模型的產生方式：`createProceduralAircraftConfig(id)` 以 id 參數變化
（雙引擎/鴨翼/雙垂尾/三角翼/翼展/配色），`scripts/generate-visual-assets.mjs`
在 build 時為沒有手作 JSON 的機型產生 V2 visual JSON；`visualRepository.ts`
是圖鑑、機庫、飛行共用的載入入口。另有 `viper-t21.json`（Crotalus-21 舊名）
手作資產。飛行中玩家機與 AI 機都走這條路，動畫分件（座艙罩、操縱桿、
起落架桿）以 component animation 綁定。

### 1.2 飛彈（16 種）

`stellarine17` Stellarine-17（**D1 旗艦**）、`bolide88` Bolide-88（**D1 旗艦**）、
`emberfall09` Emberfall-9、`maelstrom33` Maelstrom-33、`thornsting05` Thornsting-5、
`stormlance66` Stormlance-66、`astraea01` Astraea-1、`rimefang12` Rimefang-12、
`anvilfall20` Anvilfall-20、`emberwing54` Emberwing-54、`sableclaw07` Sableclaw-7、
`skyreaver91` Skyreaver-91、`glasswing14` Glasswing-14、`seawraith28` Seawraith-28、
`driftwing40` Driftwing-40、`skylark00` Skylark-00。

現況：**D4 全數 Blender 參數化寫實化**（第 6 節），圖鑑/飛行掛載/發射後
投射物一致；`src/encyclopedia/weaponModels.ts` 程序化模型保留為載入後備與
投射物遠距 LOD。

### 1.3 莢艙（5 種）與機炮（16 型逐機型）

莢艙：`ew-pod` 電戰、`targeting-pod` 標定（**D1 旗艦**）、`recon-pod` 偵照、
`drop-tank` 副油箱、`datalink-pod` 資料鏈。**D4 全數 Blender 寫實化**。
機炮：`cannonCatalog.ts` 逐機型口徑/管數，**D4 逐機型 Blender 模型**
（`cannon-<機型>.gltf`）進圖鑑；飛行中機炮仍為機身內建、無外部模型，
炮口位置不變。`storeModels.ts` 程序化模型保留為後備。

### 1.4 駕駛艙與場景

- 駕駛艙：`src/cockpit/` 3D 實體按鈕（31 顆）、MFD、開關列、油門桿，
  程序化 Three.js 幾何＋CanvasTexture 標籤。落差：面板材質單色、無磨損。
- 場景：程序化地形/海洋（`src/terrain/` shader）、機場建築與航艦
  （`src/world/sites.ts` 的 `airportBuildings()`/`carrierParts()` 方塊陣列，
  在 WebGPU/WebGL shader 場景中渲染）。**D5 已細化**（第 7 節）：近場
  地形網格＋機場/航艦/地面陣地 glTF＋道具散佈，shader 方塊退為遠距
  LOD 與載入後備。

## 2. Blender 資產管線（D1 建立）

### 2.1 檔案佈局

| 位置 | 內容 |
|---|---|
| `scripts/blender/model_lib.py` | 共用程序建模函式庫（放樣機身、翼面、垂尾、PBR 材質、面板紋理產生） |
| `scripts/blender/build_flagships.py` | 旗艦 builder＋D2 參數化機隊 builder（`FLEET_SPECS` 逐型參數表）＋匯出 |
| `scripts/blender/store_builders.py` | D4 參數化掛載物 builder（`MISSILE_SPECS`／莢艙／`CANNON_SPECS`） |
| `scripts/blender/scene_builders.py` | D5 場景 builder（機場／航艦／地面陣地／地形道具，`--only`/`--render`） |
| `scripts/blender/effects_builders.py` | D6 特效 builder（fx-plume 羽流＋馬赫盤、fx-explosion 火球/衝擊波/煙/碎片，`--only`/`--render`） |
| `scripts/blender/cockpit_builders.py` | D7 駕駛艙 builder（body 座標真實比例、對齊 layout.ts 版面） |
| `src/rendering/effectsModel.ts` | D6 特效純邏輯：品質分級、羽流/尾煙/爆炸/誘餌/尾跡參數映射、粒子池 |
| `src/world/worldScene.ts` | D5 場景層：地形 patch、場景 glTF 放置/LOD、道具散佈、地面目標模型 |
| `scripts/blender/render_previews.py` | Cycles CPU 工作室渲染（多角度預覽圖，QA 用） |
| `public/models/<id>.gltf` | 交付資產：自包含文字 glTF（base64 內嵌 buffer/紋理） |
| `src/models/manifest.ts` | 寫實模型註冊表＋體積/面數預算（測試強制） |
| `src/models/realisticModel.ts` | 非同步載入器：程序模型先行、glTF 到達後替換、失敗保留後備 |
| `src/models/flightModel.ts` | D3 飛行換裝：anim_* 分件驅動、LOD 遲滯、站位/噴嘴校準、shared clone |
| `~/workspace/blender-projects/combat-flight-simulator/models/*.blend` | .blend 原始檔（**不進 repo**，避免二進位膨脹；可由腳本完整重建） |

為什麼是文字 `.gltf` 而不是 `.glb`：交付路徑（GitHub connector snapshot）
只支援 UTF-8 文字，binary .glb 推不上去；Blender 5.3 也移除了
GLTF_EMBEDDED 匯出選項。因此腳本匯出 GLTF_SEPARATE 後自行把 .bin 與
紋理 base64 內嵌成單一文字檔，`GLTFLoader` 直接可讀，GitHub Pages
靜態托管無需額外設定。代價是體積 +33%，以預算上限控制（見 2.4）。

### 2.2 座標與命名規範

- Blender 內：`+Y` 機首、`+X` 右翼、`+Z` 上，單位為遊戲公尺
  （戰機長約 9 m，與既有程序模型同尺度）。
- glTF 匯出 Y-up、機首 `-Z`；載入器旋轉回遊戲機體座標
  （`+X` 前、`+Y` 上、`+Z` 右）並縮放到 manifest 的 `displayLength`、
  置中原點。
- 動畫分件命名固定：`anim_canopy`、`anim_gear_nose/main_l/main_r`、
  `anim_aileron_l/r`、`anim_stab_l/r`、`anim_rudder_l/r`，且 origin
  放在鉸鏈軸上，供飛行整合直接驅動。D7 補齊
  `anim_wing_sweep_l/r`（Foehn-4）、`anim_wing_fold_l/r`
  （Pelagia-9/Vespa-18）、`anim_nozzle_l/r`（Aquila-22/Pallas-S
  向量噴嘴），外翼段/副翼/圓標/翼尖燈/外側掛架 parent 到對應節點。
- 駕駛艙資產（D7）例外：以 body 座標真實比例建模、原點在機體原點，
  載入器（`loadBodyTemplate`）只旋轉不縮放不置中，精確對齊
  `src/cockpit/layout.ts` 眼點與實體按鈕版面；節點 `cockpit_*`，
  `cockpit_stick`/`cockpit_throttle` 為 pivot 節點由 runtime 驅動。
- 材質命名 `<型號>_<用途>`（body/accent/dark/steel/nozzle/tire/seat/
  screen/nav_*），座艙玻璃共用 `canopy_glass`。

### 2.3 重建資產

```bash
# 建模 + 匯出 public/models/*.gltf（.blend 寫到 repo 外）
~/workspace/tools/blender/current/blender -b -noaudio \
  --python scripts/blender/build_flagships.py
# 只重建單一模型
~/workspace/tools/blender/current/blender -b -noaudio \
  --python scripts/blender/build_flagships.py -- --only umbra-35
# 渲染預覽圖（Cycles CPU；本機無 GPU，Eevee 不可用）
~/workspace/tools/blender/current/blender -b -noaudio \
  --python scripts/blender/render_previews.py -- --samples 40
```

新增模型流程：① 在 `build_flagships.py` 加 builder（參數化外形）→
② 跑腳本產出 `.gltf` → ③ 在 `src/models/manifest.ts` 註冊 →
④ 跑 `npm test`（`tests/models.test.ts` 驗證檔案、預算、命名）→
⑤ 渲染預覽目視檢查比例/破面。

### 2.4 體積與品質預算（tests/models.test.ts 強制）

- 戰機 ≤ 450 KB、≤ 12,000 三角面；掛載物 ≤ 250 KB、≤ 6,000 面
  （D2 收緊：旗艦重建後 Crotalus-21 346 KB、Umbra-35 305 KB）。
- 駕駛艙 ≤ 350 KB、≤ 14,000 三角面（D7 實際 287 KB／5,648 面）。
- 寫實資產總量 ≤ 11.9 MB（D7 實際約 10.93 MB／60 件：D6 的 10.65 MB／59 件
  ＋駕駛艙 0.29 MB；D5 約 10.50 MB／57 件：D4 的
  9.03 MB／53 件＋4 件場景資產約 1.47 MB；場景件預算機場/航艦
  ≤600 KB/28,000 面、地面陣地/道具 ≤350 KB/14,000 面）。載入是
  逐模型 lazy async-swap，只有正在看的圖鑑/機庫條目、實際掛載的
  掛載物、發射的飛彈或近距場景會下載，總量是 repo/Pages 體積
  守門、不是首載成本；後續階段擴充時需同步調整並說明，不能默默膨脹。
- 紋理 256×256 程序面板紋理（D1 為 384²，D2 降解析度＋球/環/圓柱
  分段瘦身，幾何 buffer 才是體積主因）；量化色階避免 PNG 噪點膨脹；
  PBR 金屬度/粗糙度以材質參數表達，bump 由紋理衍生。
- 載入失敗一律保留程序模型（async-swap placeholder），遊戲不空白。

## 3. D1 成果

- 管線：`scripts/blender/` 三支腳本＋manifest＋載入器＋測試。
- 旗艦模型 5 件：Crotalus-21（常規雙發＋鴨翼）、Umbra-35（匿蹤切面
  機身＋DSI＋V 尾）、Stellarine-17（尋標頭圓頂）、Bolide-88（衝壓
  進氣道）、標定莢艙（萬向感測球）。含平滑放樣機身、座艙罩玻璃與
  內裝、進氣道、控制面分件、噴嘴瓣片、面板紋理、塗裝色帶/圓標、
  起落架（鉸鏈 pivot）、航行燈。
- 整合範圍：圖鑑詳情、圖鑑卡片縮圖、機庫預覽；飛行換裝於 D3 完成。
- 渲染預覽：`~/workspace/goals/combat-flight-simulator/files/`
  （每架戰機 4 角度、掛載物 2 角度，Cycles CPU）。

## 4. D2 成果（其餘 14 型戰機）

- 參數化 builder：`build_aircraft(coll, spec)`＋`FLEET_SPECS` 逐型參數表
  （機身剖面 profile、翼平面形狀/後掠/前翼、垂尾單/雙/V/T/三角翼、
  進氣道 side/DSI/cheek/chin/ventral/nacelle/wedge、座艙罩大小/雙座/
  色調、塗裝、特殊結構）。14 型各自特色：
  Pelagia-9 艦載折疊翼＋尾鉤、Acantha-15 翼身融合＋腹進氣＋彈艙、
  Borealis-7 細長高空截擊＋單垂尾、Bastion-99 重裝甲雙座＋脊背油箱、
  Accipiter-16 輕型單發下巴進氣、Revenant-3 電戰莢艙式凸包/陣列＋雙座、
  Brontide-97 直翼高翼＋雙發動機艙＋旋轉機炮＋T 尾、Aquila-22 匿蹤
  DSI＋V 尾＋方形向量噴嘴＋彈艙、Foehn-4 可變後掠翼套＋樞軸整流罩、
  Sirocco-8 前翼三角翼無尾、Pallas-S 楔形機身＋機腹進氣、Vespa-18
  艦載折疊翼＋尾鉤、Noctua-12 細長偵察＋感測條、Helios Keep-37
  四發＋雙發動機艙＋三座砲塔＋重裝甲。
- 16 型全數進 manifest，圖鑑詳情/縮圖與機庫自動 async-swap 顯示，
  失敗保留程序模型；動畫分件命名/pivot 沿用 D1 規範（單垂尾以
  上下分段保留 `anim_rudder_l/r`）。
- 體積：每型 259–441 KB（上限 450 KB），16 型合計約 5.10 MB，
  加 3 件掛載物總量約 5.42 MB（預算 5.8 MB，理由見 2.4）。
- 逐型 Cycles CPU 前斜視渲染存
  `~/workspace/goals/combat-flight-simulator/files/<id>-front-quarter.png`，
  已逐張目視檢查比例/起落架/座艙罩；修正裝甲頰板與電戰陣列過大、
  形成燈條過亮、掛架過厚。已知可接受落差：座艙罩玻璃與 HUD 玻璃
  偏方、形成燈仍為簡化色條、Helios Keep-37 內側發動機無獨立發動機艙。
- 飛行換裝＋LOD 已於 D3 完成（第 5 節）；飛彈/莢艙/機炮已於 D4 完成（第 6 節）。

## 5. D3 成果（飛行中換裝 glTF）

- 玩家機與 AI 僚機/敵機飛行中改用 glTF（`src/models/flightModel.ts`
  `RealisticFlightModel`）：程序模型先行顯示，glTF 到達後近距接管，
  載入失敗保留程序模型，永不空白。
- 動畫分件驅動（與程序模型同一組控制通道、平滑插值）：起落架收放
  （向後上收進艙）、座艙罩開合、副翼差動、平尾隨 pitch、方向舵隨
  yaw；可變後掠（Foehn-4 依空速）、艦載折疊翼（Pelagia-9/Vespa-18
  落地靜止時）、向量噴嘴節點為前向相容映射——現有模型尚無
  sweep/fold/nozzle 節點，Blender 補節點後自動生效，不需改驅動碼。
- 駕駛艙不壞：實體按鈕/MFD/掛載掛在機體座標根節點而非機身模型，
  換裝不移位；玩家第一人稱隱藏 glTF 座艙內裝（座椅/儀表板/MFD/
  HUD 玻璃/操縱桿），座艙罩玻璃改透明不寫深度，不遮擋實體座艙。
- 掛點對位：掛載站位改由「目前顯示機身」的可見 bounds 計算
  （`storeStationPosition` 共用函式），換裝後自動重掛；尾焰噴嘴以
  `calibrateNozzles` 由程序 bounds 仿射映射到 glTF bounds，羽流貼齊
  新機尾（玩家與 AI 皆然）。
- 效能：同型 AI 共用 template geometry/material（shared clone，一次
  上傳、多機共用，dispose 跳過 shared 緩衝）；遠距 LOD 切回程序模型
  （>1500 m 切出、<1000 m 切回，遲滯防閃爍）；戰機 glTF ≤12,000 面、
  約 62–118 個 mesh（draw call 量級），程序模型遠距接手。
- 損傷煙火視覺（Batch A 遺留）：玩家完整度 <50% 出現灰煙拖尾、
  <25% 轉深色火煙，依 `cfs:player-damage` 驅動。
- 已知限制：無瀏覽器目視驗證（本機無瀏覽器），第一人稱機鼻/座艙罩
  遮擋與掛點貼合需實機確認；AI 控制面只有 pitch/gear 通道
  （snapshot 無 roll/yaw 輸入）；sweep/fold/nozzle 節點待 Blender 補。

## 6. D4 成果（飛彈／莢艙／機炮 Blender 細化）

- 參數化 builder `scripts/blender/store_builders.py`：`MISSILE_SPECS`
  逐彈種參數表（彈體長/徑鏡像程序 CFG 顯示比例、鼻形、尋標頭、進氣道、
  翼面佈局、噴嘴型式、色帶），其餘 14 種飛彈各自特色——
  Emberfall-9 雷射窗＋盒形 X 翼、Maelstrom-33 雙模圓頂＋涵道風扇尾＋
  側進氣、Thornsting-5 尖鼻三尾翼、Stormlance-66 被動 RF 天線＋刀型
  天線＋無噴嘴、Astraea-1 長尖鼻＋發光翼尖大 X 翼＋景觀影像條、
  Rimefang-12 雙聯彈體、Anvilfall-20 粗短滑翔彈體＋GPS 貼片、
  Emberwing-54 雷達罩＋三噴嘴、Sableclaw-7 大前翼＋TVC 噴流片、
  Skyreaver-91 雙脈衝分段環、Glasswing-14 扁平影像窗＋發光翼對、
  Seawraith-28 掠海腹進氣＋融合翼對、Driftwing-40 大直翼滑翔＋雷射窗、
  Skylark-00 訓練彈藍色色帶。Stellarine-17／Bolide-88／標定莢艙同步
  補電纜槽與 anchor 一致化。
- 莢艙 4 種：電戰（扁平彈體＋雙側干擾天線陣列＋刀型天線）、偵照
  （感測窗列＋背部穹頂）、副油箱（流線彈體＋注油口＋放油桅杆）、
  資料鏈（天線罩隆起＋天線桅杆＋散熱孔）；皆含掛架/搖擺支撐與
  `pylon_anchor`。
- 機炮 16 型逐機型：依 `cannonCatalog` 口徑/管數建模（單管＋護套、
  雙管、四管、六/七管旋轉束＋支撐環、Helios 五挺 70 mm 弧形排列），
  含機匣、彈藥鼓/箱、供彈槽、炮口制退器與 `muzzle_anchor`；
  模型炮管數由測試逐型核對目錄。
- 整合：圖鑑詳情/縮圖（機炮條目同步換裝）、飛行掛載（shared template
  一次上傳多份共用、莢艙掛點改用莢艙模型、清除時不誤刪共享資源）、
  發射後投射物（`projectileScene` async 換 glTF、2.6/3.4 km 距離 LOD
  遲滯、程序模型後備）。每枚飛彈模型含 `exhaust_anchor` 噴嘴出口
  錨點，投射物場景同步建立 `missile-exhaust-anchor`，作為 D6 尾焰/
  尾煙對位接口；現有尾跡線不變。
- 體積：掛載物 56–197 KB/件（預算 ≤250 KB、≤6,000 面，實際
  968–2,668 面），53 件總量約 9.03 MB（預算 9.6 MB，理由見 2.4）。
- 逐件 Cycles CPU 前斜視渲染存
  `~/workspace/goals/combat-flight-simulator/files/<id>-front-quarter.png`
  並目視檢查。已知限制：無瀏覽器目視驗證，飛行掛載貼合與投射物
  換裝需實機確認；裝備頁本身無 3D 預覽，掛載外觀在圖鑑與飛行中呈現；
  機炮僅圖鑑模型，飛行中炮口仍為內建位置。

## 7. D5 成果（地形／機場／航艦／場景物件細化）

- Blender 場景資產 4 件（`scripts/blender/scene_builders.py`，原點即
  判定錨點、真實公尺、Y-up，不縮放不置中）：
  `scene-airport`（527 KB/5,996 面：跑道 2400×68 標線/邊燈/進近燈/
  PAPI、平行滑行道/聯絡道/停機坪、塔台、3 座弧頂機庫、航站＋空橋、
  貨運棚、消防站、油庫 4 槽、雷達站、車輛、風向袋，建築包覆既有
  shader 方塊）、`scene-carrier`（381 KB/4,107 面：艦艏 +Z、甲板
  380×84 頂面恰 y=24、斜角甲板標線、攔阻索 4 道、彈射器 2 條、
  升降機 2 部、艦島包覆 x 42..58/z −66..−50 至 y≈48、CIWS、尾跡）、
  `scene-ground-site`（334 KB/3,265 面：雷達車、飛彈發射車×2、指揮
  方艙、土堤環、偽裝網、桅杆、圍欄，半徑約 58 m）、
  `scene-terrain-props`（224 KB/1,120 面：`prop_pine/broadleaf/rock/
  bush/turbine` 五個命名節點）。
- 地形網格：`src/world/worldScene.ts` 以與判定同一 `sampleTerrain`
  高度函數生成近場 12 km×12 km patch（75 m 格距、51,200 面、單一
  draw call），頂點高度即判定高度；vertex color 依 biome/高度/坡度
  分層海岸沙/草地/森林/沙漠/岩層/雪線，水面壓 `SEA_LEVEL`，機場
  周邊 blend 壓平至跑道判定面 y=0、航艦周邊壓海平面，邊緣 1.4 km
  alpha 淡出露出 shader 地面；跟隨玩家 snap（>400 m 重算）。
  Blender 道具以 InstancedMesh 確定性 hash 散佈（90 m cell、半徑
  4.5 km、上限 2500 instance、僅陸地、避機場區/航艦/陡坡）。
- 整合：機場/航艦 glTF shared clone 近距顯示（<16 km、>18 km 隱藏
  回 shader 方塊，遲滯防閃爍），機場建築側別依 `sites.ts` 既有規則
  rotY π 鏡像；地面目標接觸點（`kind='ground'`）顯示防空陣地模型、
  擊毀隱藏，視覺基底貼齊地形、判定點不動；載入失敗保留 shader
  後備、永不空白。材質 PBR＋程序紋理、emissive 僅燈光，日夜光照
  由場景燈光決定、不寫死。
- 判定不變證明：`sites.ts`/ILS/LANDING 零改動，`tests/worldScene.test.ts`
  凍結跑道 1200/34、航艦 190/42/deckY 24/艦島 (50,−58,half 8,H 48)、
  LANDING 全值、決斷高度 60/45 m，並驗證 patch 高度一致性與壓平、
  LOD 遲滯、側別鏡像、散佈確定性/上限/避機場、後備不 throw。
- 體積：57 件總量約 10.50 MB（預算 11.0 MB，理由見 2.4）。
  Cycles 預覽 6 張（機場鳥瞰/塔台、航艦鳥瞰/甲板、地面陣地、地形）
  存 `~/workspace/goals/combat-flight-simulator/files/scene-*.png`
  並目視檢查。
- 已知限制：Three overlay 與 shader 世界無共享深度，glTF 輪廓外
  可能露出底下 shader 方塊邊角；patch 邊緣淡出帶與平面 shader 地面
  有高度/色差；patch snap 重算冷啟動約 90 ms、高速飛行可能掉幀；
  跑道邊燈間距 150 m（體積取捨）；未瀏覽器目視驗證，貼合/光照/
  效能需實機確認。

## 8. D6 成果（尾焰／尾煙／爆炸特效細化）

- Blender 特效資產 2 件（`scripts/blender/effects_builders.py`，原點在
  特效錨點、單位尺度、as-authored 載入後由特效碼縮放）：
  `fx-plume`（69 KB/2,064 面：三層 lathe 羽流錐＋漸層貼圖、
  `mach_disc_1..5` 間距遞增，原點在噴嘴出口、羽流往後延伸）、
  `fx-explosion`（75 KB/2,712 面：`fireball` 雙殼噪聲球、
  `shockwave` 水平扁環、`smoke_puff`、`debris` 四面體群）。
- 後燃器羽流：玩家/AI 尾焰外層換 Blender 羽流（shared clone、
  程序錐後備），`plumeParameters` 依油門/後燃器/高度/Mach 給
  長度、寬度、核心色（橘→藍白）、馬赫盤數（僅後燃器）與不透明度，
  對位 D3 `calibrateNozzles` 噴嘴位置。
- 飛彈尾煙：`missileSmokeParameters` 依推力段分 boost（濃煙＋
  發射煙霧爆發）/sustain（薄煙）/coast/滑翔（無煙，Anvilfall-20、
  Driftwing-40 全程乾淨），馬達羽流錐掛 D4 `exhaust_anchor`，
  煙粒子進共用池；尾跡線不透明度隨相位淡出。
- 機炮曳光輝光＋炮口焰（首 45 ms）、爆炸 Blender 火球/衝擊波/
  煙團/碎片（`explosionParameters` 相位曲線）＋煙柱/碎片粒子、
  干擾絲 3D 擴散雲團與熱焰彈燃燒光球＋火花拖尾（取代 2D 標記，
  `decoyVisualParameters`）、損傷煙火加 additive 火粒子（完整度
  <25%）、翼尖渦流（高 G）/凝結尾跡（高空高速，
  `contrailParameters`）。
- 效能：單一共用 `ParticlePool`（SoA、覆寫最舊、容量上限、
  一個 Points draw call）；特效品質分級 low/medium/high
  （粒子預算 1200/4000/10000、羽流層數、馬赫盤、曳光/尾跡開關），
  設定頁 AUTO/LOW/MEDIUM/HIGH 持久化（`cfs:effects-quality`）、
  手機自動 low、即時廣播切換不重啟。
- Cycles 預覽 `fx-plume-afterburner.png`/`fx-explosion.png` 存
  goals files/ 並目視檢查。已知限制：未瀏覽器目視驗證，羽流
  additive 疊加亮度、煙粒子大小與爆炸色調需實機確認；炮口焰
  以彈丸首現位置近似炮口。

## 9. D7 成果（駕駛艙細化＋動畫節點補齊，批次 D 收尾）

- Blender 駕駛艙資產 `cockpit`（`scripts/blender/cockpit_builders.py`，
  287 KB／5,648 面／18 材質）：儀表板＋遮光罩＋警示燈列、MFD 殼與
  邊框（玻璃區全開給 runtime MFD、軟鍵凸起）、側控台（256² 磨損
  紋理）＋開關護蓋/斷路器、彈射座椅（座墊/靠背/頭枕/傘包/安全帶/
  彈射拉環）、操縱桿、油門象限座、HUD 玻璃＋投影儀、座艙罩弓框/
  側軌/後視鏡、踏板/地板/管線。以 body 座標真實比例建模、原點在
  機體原點，`loadBodyTemplate` 只旋轉不縮放不置中，精確對齊
  `layout.ts` 眼點與 31 顆實體按鈕版面（按鈕/hit proxy/標籤/LED
  零變動）；載入成功才隱藏程序座艙零件與 runtime 油門可見網格
  （proxy 保留），失敗保留程序座艙。`cockpit_stick` 隨 pitch/roll、
  `cockpit_throttle` 隨油門驅動（`src/cockpit/cockpitAsset.ts` 純邏輯）。
- 動畫節點補齊：Foehn-4 `anim_wing_sweep_l/r`（pivot 在既有後掠
  整流罩）、Pelagia-9/Vespa-18 `anim_wing_fold_l/r`（折疊鉸鏈，
  副翼 root 移到折疊線外）、Aquila-22/Pallas-S `anim_nozzle_l/r`
  （向量噴嘴根部）；外翼段/副翼/圓標/翼尖燈/外側掛架 parent 到
  對應節點，D3 前向相容映射正式生效。幾何驗證修正 sweep/fold
  旋轉符號（sweep=1 翼尖向後、fold=1 翼尖向上，舊符號相反）。
- Cycles 預覽 `cockpit-front-quarter.png`/`cockpit-pilot-view.png`/
  `cockpit-side.png` 存 goals files/ 並目視檢查（飛行員視角：HUD
  置中、遮光罩不遮視線、MFD 開口未遮、框架不進中央視野）。
  已知限制：未瀏覽器目視，HUD 玻璃透明度、座艙與實體按鈕實際
  遮擋、sweep/fold 大角度貼合需實機確認；座艙罩只有框架無玻璃
  （玻璃由機身 anim_canopy 提供）。

## 10. 路線圖（D1–D7 全完成）

使用者 2026-12-19 追加：「繼續將地形、飛彈、尾焰等模型也全部使用
Blender 細化」——後續階段據此擴充如下。

| 階段 | 範圍 | 驗收標準 |
|---|---|---|
| D2 | ~~其餘 14 型戰機參數化寫實化~~ **已完成**（見第 4 節） | 16 型全數進 manifest；逐型渲染檢查；總體積預算調整並說明 |
| D3 | ~~飛行整合：玩家機/僚機/AI 換 glTF、anim_* 分件、LOD~~ **已完成**（見第 5 節） | 飛行中動畫不壞、座艙互動不壞；載入失敗後備 |
| D4 | ~~其餘 14 種飛彈＋4 種莢艙＋逐機型機炮 Blender 細化；飛行投射物與掛載模型換 glTF~~ **已完成**（見第 6 節） | 圖鑑/飛行掛載/投射物一致；尋標頭/鰭面/色帶細節 |
| D5 | ~~地形/機場/航艦/場景物件 Blender 細化~~ **已完成**（見第 7 節） | 盲降/著艦判定不變；效能預算內；遠距 LOD |
| D6 | ~~特效模型細化：尾焰/後燃器羽流、飛彈尾煙、機炮曳光、爆炸/煙火/損傷煙粒子、干擾絲/熱焰彈視覺~~ **已完成**（見第 8 節） | 與物理/警告時序一致；粒子預算有上限；不遮擋 HUD |
| D7 | ~~駕駛艙寫實化：面板材質、磨損紋理、MFD 邊框、座椅/操縱桿/油門細節、sweep/fold/nozzle 動畫節點補齊~~ **已完成**（見第 9 節） | 實體按鈕互動不變、標籤可讀 |

每階段獨立提交推送、更新本文件與計畫檔；不一次假裝全部完成。
D1–D7 至此全數完成：60 件 Blender 資產（16 戰機／16 飛彈／5 莢艙／
16 機炮／4 場景／2 特效／1 駕駛艙）全進 manifest，總量約
10.93 MB（預算 11.9 MB，lazy 載入）。後續若再細化（逐機型座艙
差異、LOD 低模、紋理圖集）另開階段。
