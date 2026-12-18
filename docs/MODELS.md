# 模型資產清單與寫實化路線圖（批次 D）

使用者目標：「整理各模型，利用 Blender 慢慢將整體所有內容全部寫實化。」
本文件是批次 D 的資產總帳：現況、管線規範、分階段順序與每階段驗收標準。
所有模型皆為原創虛構設計，不複製現實戰機／武器的外形、尺寸或標記。

## 1. 資產盤點（2026-12-18，D1 開始時）

### 1.1 戰機（16 型）

| id | key | 名稱 | 現況來源 | 品質落差 |
|---|---|---|---|---|
| 0 | crotalus-21 | Crotalus-21 響尾蛇21號 | **D1 Blender 旗艦**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 1 | pelagia-9 | Pelagia-9 亞特蘭提斯9號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 2 | acantha-15 | Acantha-15 棘刺15號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 3 | umbra-35 | Umbra-35 暗影35號 | **D1 Blender 旗艦**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 4 | borealis-7 | Borealis-7 極光07號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 5 | bastion-99 | Bastion-99 泰坦99號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 6 | accipiter-16 | Accipiter-16 遊隼16號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 7 | revenant-3 | Revenant-3 幽靈03號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 8 | brontide-97 | Brontide-97 雷暴97號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 9 | aquila-22 | Aquila-22 猛禽22號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 10 | foehn-4 | Foehn-4 狂風04號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 11 | sirocco-8 | Sirocco-8 暴風08號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 12 | pallas-s | Pallas-S 雅典娜S | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 13 | vespa-18 | Vespa-18 胡蜂18號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 14 | noctua-12 | Noctua-12 黑鷹12號 | **D2 Blender 參數化**（圖鑑/機庫）＋程序模型（飛行） | 飛行中仍程序模型 |
| 15 | helios-keep-37 | Helios Keep-37 太陽神堡壘37 | **D2 Blender 參數化**（圖鑑/機庫）＋編輯器 V2 JSON（飛行） | 飛行中仍舊模型 |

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

現況：`src/encyclopedia/weaponModels.ts` 程序化模型（逐彈種外形參數表），
飛行中投射物走 `projectileScene.ts`。落差：無尋標頭玻璃細節、無 stencil
標記、鰭面為平板。

### 1.3 莢艙（5 種）與機炮（16 型逐機型）

莢艙：`ew-pod` 電戰、`targeting-pod` 標定（**D1 旗艦**）、`recon-pod` 偵照、
`drop-tank` 副油箱、`datalink-pod` 資料鏈。現況 `storeModels.ts` 程序化。
機炮：`cannonCatalog.ts` 逐機型口徑/管數，圖鑑模型 `buildCannonModel`
程序化；飛行中機炮為機身內建、無外部模型。

### 1.4 駕駛艙與場景

- 駕駛艙：`src/cockpit/` 3D 實體按鈕（31 顆）、MFD、開關列、油門桿，
  程序化 Three.js 幾何＋CanvasTexture 標籤。落差：面板材質單色、無磨損。
- 場景：程序化地形/海洋（`src/terrain/` shader）、機場建築與航艦
  （`src/world/sites.ts` 的 `airportBuildings()`/`carrierParts()` 方塊陣列，
  在 WebGPU/WebGL shader 場景中渲染）。落差：建築與航艦為無紋理方塊。

## 2. Blender 資產管線（D1 建立）

### 2.1 檔案佈局

| 位置 | 內容 |
|---|---|
| `scripts/blender/model_lib.py` | 共用程序建模函式庫（放樣機身、翼面、垂尾、PBR 材質、面板紋理產生） |
| `scripts/blender/build_flagships.py` | 旗艦 builder＋D2 參數化機隊 builder（`FLEET_SPECS` 逐型參數表）＋匯出 |
| `scripts/blender/render_previews.py` | Cycles CPU 工作室渲染（多角度預覽圖，QA 用） |
| `public/models/<id>.gltf` | 交付資產：自包含文字 glTF（base64 內嵌 buffer/紋理） |
| `src/models/manifest.ts` | 寫實模型註冊表＋體積/面數預算（測試強制） |
| `src/models/realisticModel.ts` | 非同步載入器：程序模型先行、glTF 到達後替換、失敗保留後備 |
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
  放在鉸鏈軸上，供後續飛行整合直接驅動。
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
- 寫實資產總量 ≤ 5.8 MB（D2 實際約 5.42 MB／19 件：16 型戰機平均
  約 318 KB＋3 件掛載物）。載入是逐模型 lazy async-swap，只有正在看的
  圖鑑/機庫條目會下載，總量是 repo/Pages 體積守門、不是首載成本；
  後續階段擴充時需同步調整並說明，不能默默膨脹。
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
- 整合範圍：圖鑑詳情、圖鑑卡片縮圖、機庫預覽。飛行中玩家/AI 機
  仍用程序模型（動畫分件與座艙互動已綁定，換裝風險高，列 D3）。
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
- 飛行中仍程序模型，換裝＋LOD 列 D3；其餘飛彈/莢艙/機炮列 D4。

## 5. 後續階段路線圖

| 階段 | 範圍 | 驗收標準 |
|---|---|---|
| D2 | ~~其餘 14 型戰機參數化寫實化~~ **已完成**（見第 4 節） | 16 型全數進 manifest；逐型渲染檢查；總體積預算調整並說明 |
| D3 | 飛行整合：玩家機/僚機/AI 換 glTF，驅動 anim_* 分件（起落架/座艙罩/控制面），LOD（遠距低面數或程序模型） | 飛行中動畫不壞、座艙互動不壞、幀率不退步；載入失敗後備 |
| D4 | 其餘 14 種飛彈＋4 種莢艙＋機炮模型；掛載點對齊裝備頁示意 | 圖鑑/裝備頁/飛行投射物一致 |
| D5 | 駕駛艙寫實化：面板材質、磨損紋理、MFD 邊框、座椅/操縱桿細節 | 實體按鈕互動不變、標籤可讀 |
| D6 | 場景：機場建築、航艦、跑道標線與燈光材質 | 盲降/著艦判定不變、效能預算內 |

每階段獨立提交推送、更新本文件與計畫檔；不一次假裝全部完成。
