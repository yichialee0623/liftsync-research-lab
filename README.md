# LiftSync Research Lab

**實驗資料檢查站 ＋ 實驗分析頁 ＋ 歷史數據回放與警示分析** — 國立陽明交通大學醫療設計實驗課程團隊作品 LiftSync 的獨立研究副本。延續 [LiftSync Data Lab v0.1.0](docs/SOURCE_COMMITS.md)（`d8f58a2`），在同一個靜態網站中加入兩個研究工具。**不接手正式產品維護，也不評分任何人的動作。**

- 目前版本：**Research Lab V0.4.3**（分支 `replay-v0.2`，建立於 `research-lab-v0.1` 之上；`main` 保持 Data Lab v0.1.0）
- 介面：繁體中文，專業術語英文；深色研究介面、橘色識別
- 技術：原生 HTML／CSS／JavaScript ES modules，**零執行期依賴**；純邏輯與 UI 分離
- 來源 commit：見 [`docs/SOURCE_COMMITS.md`](docs/SOURCE_COMMITS.md)

## V0.2 新增：歷史數據回放與警示分析

`replay/index.html` — 選日期與測量、EMG＋IMU 雙時間軸同步回放、逐次（stroke）標記、警示清單（點選跳轉）、影片並排與人工時間偏移（標示「未驗證」），規則為 **LiftSync Warning Rules V0.1**（IMU Roll 相對 baseline ±20° 且 ≥ 0.3 s；EMG active median 對 rest P95）。
命令列 `node scripts/historical-backtest.mjs --input <實驗.zip> --out <資料夾>` 與網頁使用同一組解析層與規則引擎，輸出可重現。
文件：[`docs/REPLAY.md`](docs/REPLAY.md)（匯入與操作）、[`docs/WARNING_RULES_V0.1.md`](docs/WARNING_RULES_V0.1.md)（規則、公式、參數、V0.2 建議）、[`docs/DATA_QUALITY_AND_LIMITATIONS.md`](docs/DATA_QUALITY_AND_LIMITATIONS.md)。

> **狀態**：2026/12/01、12/04、12/08 共 6 筆真實實驗 ZIP 已在本機私有環境匯入並以 V0.1 回測（原始資料與衍生結果不在本 repo）；影片與截圖尚未取得，**沒有人工標註，無法評估警示是否與實際動作相符**。公開發佈版本只含合成資料（日期為虛構）。「未觸發警示」不代表姿勢正確；警示不是醫療診斷或姿勢錯誤判定。

### 本機真實資料匯入（私有）
`node scripts/import-real-data.mjs --input <ZIP>...` 把真實實驗 ZIP **原樣、唯讀**保存到 `data-private/`（git 忽略、不進發佈包）、建立 SHA-256 索引、核對日期（以資料內容為準）、以 V0.1 規則回測；`node scripts/serve.mjs --root app --private data-private` 後，回放頁的「本機真實範例」選單可直接切換日期與測量。細節：[`docs/REAL_DATA_IMPORT.md`](docs/REAL_DATA_IMPORT.md)。**真實資料不要上傳、推送或部署。**

## V0.3 新增：Warning Rules Sandbox 與門檻敏感度分析

- 網頁第 7 節 **Warning Rules Sandbox**：可調 IMU 角度門檻、最短持續時間、EMG 休息參考百分位與休息轉場排除；即時重算並與固定的 V0.1 並列；圖上顯示門檻上下界、超標區間與警示時間；單次／全部測量比較；一鍵還原 V0.1；匯出比較表。結果一律標示「**實驗規則（非 V0.1）**」。
- `node scripts/sensitivity-analysis.mjs --private data-private`（或 `--input … --out …`）：資料品質摘要、IMU 門檻×持續時間敏感度表與熱度圖、EMG 百分位比較、每次測量的箱型圖與時間序列、研究摘要（SVG／CSV／Markdown）。
- **V0.1 規則引擎（`app/replay/rules.mjs`）未修改**；預設沙盒參數與 V0.1 結果逐項相同（測試與 CLI 皆核對）。
- 沒有影片人工標註或其他獨立標準答案時：**不宣稱準確率、靈敏度、特異度，也不判定最佳門檻**；Roll 為裝置相對角度，不等同人體後仰角度。
- 文件：[`docs/SANDBOX_AND_SENSITIVITY.md`](docs/SANDBOX_AND_SENSITIVITY.md)。

## V0.4.2：實測資料卡片

載入的資料全是公開去識別化真實展示資料時，「訓練成果回放」頁以「實測資料 1～6」卡片切換測量（日期時間為小字附註）；日期／測量選單保留在卡片下方並雙向同步；混入合成或本機資料時卡片仍在（V0.4.3）。

## V0.4.1 新增：真實實驗範例（去識別化展示資料）

「訓練成果回放」頁的範例選單可直接載入真實實驗範例，不必匯入 ZIP；真實範例與合成示範並存，原本的本機 ZIP 匯入完全保留。
- **預設尚未公開**：沒有團隊與受測者同意之前，公開網站上不含任何真實實驗資料（`app/data/real-demo/` 只有空 catalog，由公開守門把關）。
- 公開版只含 EMG／IMU 數值序列、提示標記與整分鐘的開始時間；不含姓名、影片、裝置識別碼、原始 metadata 或備註。三個資料檔與原始檔逐位元組相同，警示由同一套 Warning Rules V0.1 在瀏覽器重新計算（未修改任何門檻），本機核對與先前 CLI 回測一致。
- 流程（建置 → 核對 → 本機預覽 → 取得同意 → 核准後複製）與限制見 [`docs/REAL_DEMO.md`](docs/REAL_DEMO.md)。

## V0.4 新增：訓練成果回放（原站版面）

`results/index.html` — 與 LiftSync 原站「訓練成果」頁相同的操作方式與三欄版面：左側人體感測位置與裝置傾角、中央 EMG／IMU 共用時間軸圖表、右側同步數值與資料品質與警示狀態、底部播放控制與每次划船區段；以日期／時間選擇實驗，套用 **Warning Rules V0.1**（綠／黃／紅／紅雙標記／灰），點警示跳到對應時間，選用本機影片（人工偏移，未驗證）。
- 與「歷史數據回放」頁共用同一條警示管線（單元測試核對結果完全相同）；V0.1 規則未修改。
- 公開網站預設只含合成示範（真實範例需經同意才會出現，見 V0.4.1）；其他真實資料在本機瀏覽器匯入或以 `--private` 本機伺服器載入。
- 文件：[`docs/RESULTS_REPLAY.md`](docs/RESULTS_REPLAY.md)。

## V0.3.1 新增：歷史實驗數據驗證

`validation/index.html` — 讓每個警示都能回溯到實際量測數值：一次匯入多個實驗 ZIP、以日期／時間切換；IMU（原始 Pitch／Roll、相對 Roll、上下界、超標區間）與 EMG（RMS／MAV、動作 vs 休息、休息 P50–P95）圖表共用時間軸；點選時間點追溯到原始檔名、列號、原始時間戳與各項判定依據；跨實驗並排表（V0.1 與自訂規則並列）與 CSV／JSON／SVG 匯出；影片同步與姿勢標註（沒有標註與可靠時間對應時一律「未驗證」）。
- 重用既有解析層、Replay 與 Sandbox 引擎，**Warning Rules V0.1 未修改**；EMG 與 IMU 時間差標示為「不是硬體同步」。
- 公開網站只含合成範例；真實資料由使用者在本機瀏覽器匯入，不上傳、不保存。
- 文件：[`docs/HISTORICAL_VALIDATION.md`](docs/HISTORICAL_VALIDATION.md)。

## V0.1 內容

| 頁面 | 狀態 | 說明 |
|---|---|---|
| **實驗資料檢查站** `research/inspector/` | ✅ 可用 | 舊版 EMG CSV、新版 MAV/RMS CSV、IMU 三欄／九欄、LiftSync Session JSON（另含 Session 匯出的 CSV 與 markers.csv）。檢查缺值、時間重置、漏序、時間缺口、近端點、基準變化、通道缺失等，列出觸發條件與問題時段；缺必要欄位時顯示「無法評估」。保留原始來源、時間基準、單位與 SHA-256。 |
| **實驗分析頁** `research/analysis/` | ✅ 可用 | EMG 與 IMU 時序圖；人工選取動作／休息區間（拖曳或輸入秒數）；提示時間區間（Session 標記或 70 秒模板）分開保存；依格式可得的描述統計；同肌肉、同配置的回合比較（不同肌肉分組）；匯出統計 CSV、分析設定 JSON、SVG 圖；可列印成 PDF 的分析報告。 |
| 01 EMG 基礎教學、03 IMU 基礎教學 | ✅ 可用 | 沿用 Data Lab v0.1.0 |
| 06、07、08 | ◐ 部分可用 | 由上述研究工具提供部分範圍；說明頁列出已提供與尚未提供的內容 |
| 02、04、05、09、10 | ⏳ 開發中 | 只有導覽與待開發說明 |

詳細說明（格式、每項檢查的觸發條件、區間與統計約定、報告內容）：[`docs/RESEARCH_LAB.md`](docs/RESEARCH_LAB.md)。

重要界線：
- 研究狀態：檢查站是**工程品質檢查**，分析頁是**探索性描述**；都不是門檻、姿勢判定或分類效能。
- 人工觀察區間（從訊號圖選取，未經影片核對）與提示時間區間（預定指令）**分開保存、分開計算**。
- **不同肌肉分開分析**；只比較同肌肉、同配置的回合。
- 檔案只在瀏覽器分頁記憶體中處理：不上傳、不使用 IndexedDB／Web Storage、不連網、不使用 USB。
- 本 repo **只收錄合成（SYNTHETIC）範例**；原始量測資料與影片不放入程式碼（`data-private/` 已被 `.gitignore` 排除）。
- 分檔 EMG／IMU 的時間軸**未同步**；IMU 偏移只能人工設定。

## 啟動（需求：Node ≥ 20；不需 `npm install`）

```bash
node scripts/serve.mjs --root app --port 8080
```

開啟 <http://127.0.0.1:8080/>，首頁「研究工具」區有兩個工具的入口；也可直接開：

- 檢查站：<http://127.0.0.1:8080/research/inspector/index.html>
- 分析頁：<http://127.0.0.1:8080/research/analysis/index.html>

ES modules 需要 HTTP，**不支援 `file://` 直接開啟**。等價的替代方式：

```bash
python3 -m http.server 8080 --bind 127.0.0.1 -d app
```

### 快速試用（合成資料）
1. 檢查站：按「載入合成範例（14 個檔案）」→ 展開 `SYN_FAULTS_emg_features.csv` 看注入的缺值、時間重置、漏序、基準變化與其時段。
2. 分析頁：按「載入合成示範（4 回合）」→ 切換回合、拖曳圖表選取區間、看描述統計與比較 →「產生分析報告」→「列印／另存 PDF」。
   示範中的「人工觀察」區間是程式預填並標明「非真人觀察」；實際使用時請自行選取。

### 子路徑部署
所有連結皆相對路徑，`app/` 可放在任何子路徑下：

```bash
node scripts/serve.mjs --root app --port 8081 --base /research-lab/
```

開啟 <http://127.0.0.1:8081/research-lab/>。

## 測試

```bash
node --test tests/*.test.mjs            # 單元＋契約測試（格式解析、品質檢查、區間統計、比較、設定還原、靜態檢查）
node tests/browser/run.mjs              # 瀏覽器端到端（需 Playwright + Chromium，僅測試用；根路徑與子路徑）
node tests/browser/smoke.mjs http://127.0.0.1:8080/   # 對任何已啟動網址的冒煙測試
node scripts/make-research-fixtures.mjs --upstream ../reference/upstream/web --check   # 合成範例可由上游匯出程式重現
node scripts/run-verification.mjs       # 以上全部＋上游完整性，並寫出 verification/ 與 docs/TEST_RESULTS.md
```

結果見 [`docs/TEST_RESULTS.md`](docs/TEST_RESULTS.md)（含**未執行項目**清單：所有驗證只用合成資料，尚未以已授權真實資料驗證）。

## 專案結構

```
app/        靜態根目錄
  research/   formats.mjs quality.mjs analysis.mjs project.mjs sha256.mjs（純邏輯，無 DOM）、ui.mjs、inspector/、analysis/
  modules/    01、03 教學頁與待開發／部分可用說明頁
  analysis/   共用統計（stats.mjs 等，Data Lab 沿用）
  data/synthetic/research/  14 個合成驗證檔＋manifest.json
scripts/    serve.mjs、make-research-fixtures.mjs、make-fixtures.mjs、verify-upstream.mjs、run-verification.mjs、build-release.mjs
tests/      *.test.mjs（node:test）、browser/（Playwright）
docs/       SOURCE_COMMITS.md、RESEARCH_LAB.md、ARCHITECTURE.md、MATH_CONVENTIONS.md、TEST_RESULTS.md、handoff/
verification/  環境紀錄、上游完整性、測試輸出、截圖
```

## 與上游的關係
- 上游：<https://github.com/janet20030402-hue/Muscle-Mentor>。固定基準 `d8d2519`；格式比對 main `6347c8f`（兩者的 `serial.mjs`、`dual-core.mjs` blob 相同）。
- 上游 clone 放在**專案外**的 `../reference/`，唯讀，不被提交；網頁不載入上游程式碼。合成範例產生器在產生時唯讀匯入上游匯出程式，並先驗證 blob 雜湊。
- 沒有推送、沒有 PR、沒有部署；未修改上游、正式站或其他 IELAB 專案。

## 授權與資料
尚未指定授權條款（課程團隊作品；對外散布前請與團隊確認）。請勿將原始人體量測資料、影片或個人識別資料放入本專案或上傳至未授權服務；分析設定 JSON 只含檔案雜湊與人工設定，不含量測數值。
