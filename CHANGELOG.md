# Changelog

格式參考 Keep a Changelog；版本依 Phase 1 路線（v0.1 為教學入口，完整模擬器為 v0.2）。

## [Research Lab 0.4.3] — 實測資料選擇介面微調 · 分支 `replay-v0.2`

### Changed
- 「訓練成果回放」頁：只要載入了公開去識別化實測資料，「實測資料 1–6」卡片就一律顯示（即使同時匯入合成資料或本機 ZIP）；預設仍選取實測資料 4。
- 實驗日期／測量下拉選單永遠保留，並移到卡片下方；卡片與下拉選單雙向同步（選到非公開資料時沒有卡片被選取）。
- 版本 0.4.2 → 0.4.3。只改資料選擇介面；實驗數據、圖表、警示引擎與門檻未更動。

## [Research Lab 0.4.2] — 實測資料卡片 · 分支 `replay-v0.2`

### Changed
- 「訓練成果回放」頁：當目前載入的資料**全部**都是公開的去識別化真實展示資料時，以大型「實測資料 N」卡片取代日期／測量兩個下拉選單（依日期時間排序；日期時間為小字附註；桌面 3 欄 × 2 列、手機 2 欄；已選取＝萊姆綠外框＋`aria-pressed="true"`）。點擊立即切換圖表、警示、同步數值與時間軸；預設選取 catalog 的 `default_id`（實測資料 4）。
- 合成示範、自行匯入的資料、真實與合成混合時，維持原本的日期／測量選單（卡片隱藏）。
- 版本 0.4.1 → 0.4.2。

### Not changed
- Warning Rules V0.1 與所有門檻、SHA-256 核對、實驗資料、ZIP、`catalog.json`、本機 ZIP 匯入、Validation 頁。

## [Research Lab 0.4.1] — 真實實驗範例（去識別化展示資料）· 分支 `replay-v0.2`

### Added
- 「訓練成果回放」頁新增範例選單（`#rs-example`）：真實實驗範例（單筆／全部）與合成示範並存、可切換；已核准時開啟頁面直接載入預設範例（`?example=none` 關閉）。載入時核對每個 ZIP 的 SHA-256；真實範例標示 `REAL EXPERIMENT`＋`去識別化展示資料`，時間只到分鐘。
- `scripts/build-real-demo.mjs`：由 `data-private/` 產生**候選**去識別化展示 ZIP（每筆恰好 emg_features.csv、imu.csv、markers.csv＋最小 metadata.json；前三者與原始檔逐位元組相同）、catalog 與待公開檔案清單，寫在 `data-private/public-candidate/`（不入版本庫）。
- `scripts/check-real-demo.mjs`：展示 ZIP ↔ 原始資料 ↔ 先前 CLI 回測（runs.csv／strokes.csv）逐項一致性檢查。
- `scripts/publish-real-demo.mjs`：需要明確的同意確認文字、稽核通過、一致性報告齊全，才把候選資料複製到 `app/data/real-demo/` 並寫入 `APPROVAL.json`；不 commit、不 push。
- `scripts/check-public-demo.mjs`：公開守門（未核准只允許空 catalog；核准後比對 APPROVAL.json、SHA-256、逐 ZIP 白名單稽核、`app/` 不得有其他 ZIP）；GitHub Pages 工作流程部署前執行。
- `scripts/serve.mjs --candidate <dir>`：本機預覽待公開資料（僅 127.0.0.1；catalog 狀態顯示為 local_preview）。
- `app/data/real-demo/catalog.json`（`not_published`，空）；`docs/REAL_DEMO.md`；`tests/real-demo.test.mjs`、`tests/lib/real-demo-fixture.mjs` 與 4 個瀏覽器測試（只用合成候選資料）。

### Changed
- `app/replay/sources.mjs`：`parseMetadata` 多讀 `alignment`；沒有 session.json 的 ZIP，若 metadata 宣告兩通道共用瀏覽器接收時間且時間基準相同，對齊說明為「共用瀏覽器接收時間軸（metadata 宣告；不是硬體同步）」。只影響說明文字。
- 版本 0.4.0 → 0.4.1。

### Not changed
- `app/replay/rules.mjs`（Warning Rules V0.1）、所有門檻與引擎版本；V0.4.0 版面；Validation 頁；原始 ZIP 的本機匯入。
- **預設仍是「尚未公開」**：沒有同意確認前，`app/data/real-demo/` 不含任何實驗資料。

## [Research Lab 0.4.0] — 訓練成果回放（原站版面）· 分支 `replay-v0.2`

### Added
- 新頁面 `results/index.html`「訓練成果回放」：沿用 LiftSync 原站「訓練成果」頁的操作方式與三欄版面（左：人體感測位置示意、裝置傾角、動作階段；中：EMG RMS、IMU Pitch／Roll／加速度／角速度共用時間軸；右：同步數值、資料品質、目前警示狀態；底部：播放控制、速度、上下一個警示、每次划船區段），把示意資料換成實驗數據並套用 Warning Rules V0.1（綠／黃／紅／紅雙標記／灰）。
- 日期與測量選單（時間取自 metadata）；點選警示跳到對應時間；選用本機影片與手動偏移（一律標示未驗證）；`?real=1` 時可從本機 `--private` 伺服器載入真實範例（核對 SHA-256）。
- `app/results/{model,charts,view,main}.mjs`、`app/styles/results.css`、`docs/RESULTS_REPLAY.md`、`tests/results.test.mjs` 與瀏覽器測試。

### Changed
- `app/replay/sources.mjs`：`m.series` **新增**額外序列（EMG baseline、raw_min／max、count_*、加速度、角速度；沒有該欄為 null）；既有序列與所有規則結果不變（單元測試核對）。
- 首頁新增第 4 個研究工具入口；版本 0.3.1 → 0.4.0。
- 「歷史實驗數據驗證」頁：功能不變。

### Not changed
- `app/replay/rules.mjs`（Warning Rules V0.1）與引擎版本：未修改。

## [Research Lab 0.3.1] — 歷史實驗數據驗證 · 分支 `replay-v0.2`

### Added
- 首頁第 4 個研究工具與新頁面 `validation/index.html`「歷史實驗數據驗證」：一次匯入多個 ZIP，以日期／時間選單切換；IMU 原始 Pitch／Roll、相對 Roll、上下界、超標區間、正式警示與暫態超標、箱型圖；EMG 原始特徵／RMS／MAV、動作 vs 休息箱型圖、逐次統計、休息 P50–P95 與轉場排除；角度門檻 5–40°、持續時間 0.1–1.0 s 即時重算。
- 追溯面板：所有時間序列共用時間軸；點選時間點顯示原始檔名、列號、原始時間戳、Pitch／Roll、baseline、相對角度、RMS／MAV、動作／休息區間與各項判定依據；原始 CSV 表格與 `*_serial_raw.jsonl` 封包檢視（依 seq 對應並與 CSV 比對）；EMG／IMU 時間差標示「不是硬體同步」。
- 跨實驗並排表（V0.1 固定規則與自訂規則並列）與 CSV／JSON／SVG 匯出；影片同步、人工偏移／單一錨點、姿勢標註（沒有可靠時間對應與標註時一律「未驗證」）。
- `app/validation/{metrics,trace,video,figures,main}.mjs`、`app/styles/validation.css`；`scripts/make-validation-fixtures.mjs`（合成範例 ZIP，含 serial_raw.jsonl）；`scripts/check-validation-consistency.mjs`（網頁模組對 CLI 結果逐格比對，報告只寫入私有資料夾）；`docs/HISTORICAL_VALIDATION.md`；`tests/validation.test.mjs` 與驗證頁瀏覽器測試。

### Changed
- `app/replay/charts-svg.mjs`：時間序列圖新增選用的 `stroke`／`dash`／`legend` 與 `data-plot` 屬性（既有圖表輸出不變）。
- 版本 0.3.0 → 0.3.1（`APP_VERSION`、`package.json`、合成範例 JSON 內的 app_version）。

### Not changed
- `app/replay/rules.mjs`（Warning Rules V0.1）與引擎版本：未修改。不宣稱準確率、靈敏度、特異度，不判定最佳門檻。

## [Research Lab 0.3.0] — Warning Rules Sandbox 與門檻敏感度分析 · 分支 `replay-v0.2`

### Added
- `app/replay/sandbox.mjs`：參數化的實驗規則（IMU 角度門檻 × 最短持續時間、EMG 休息參考百分位、休息區段轉場排除）；以明確參數呼叫 V0.1 的底層函式，預設參數與 V0.1 結果逐項相同；`imuGrid`／`emgGrid`／`restDiagnostics`／`comparisonTables`。
- `app/replay/sandbox-ui.mjs`：網頁第 7 節「Warning Rules Sandbox」——即時重算、V0.1 並列、門檻上下界／超標區間／警示時間圖、單次與全部測量比較、IMU 熱度圖、一鍵還原 V0.1、CSV／JSON 匯出。
- `app/replay/charts-svg.mjs`：純函式圖表（熱度圖、箱型圖、時間序列、群組長條圖），輸出節點樹，可序列化為 SVG 檔或在頁面以 DOM 建立（不使用 `innerHTML`）。
- `scripts/sensitivity-analysis.mjs`：資料品質摘要、IMU／EMG 敏感度表、圖表、研究摘要；私有資料輸出限制在私有資料夾內；先驗證 SHA-256。
- `report.analysisInputs()`：由 `evaluateRun` 抽出的輸入準備函式（行為不變；供沙盒使用相同輸入）。
- `docs/SANDBOX_AND_SENSITIVITY.md`；`tests/sandbox.test.mjs`；Sandbox 瀏覽器測試。

### Not changed
- `app/replay/rules.mjs`（Warning Rules V0.1）與其規格參數：未修改。沙盒不是新的警示標準。

### Changed
- 版本 0.2.0 → 0.3.0（`APP_VERSION`、`package.json`）。

## [Unreleased] — 本機私有真實資料匯入

### Added
- `scripts/import-real-data.mjs`：原樣唯讀保存、SHA-256 索引（`raw-index.json`／`raw-SHA256SUMS.txt`）、`--verify`、日期以資料內容核對（`match`／`mismatch_*`／`unverified`）、欄位／時間基準／取樣頻率盤點、V0.1 規則回測（不調整門檻）、規則結果推得的標籤建議、`replay-catalog.json`、`import-report.md`；私有資料夾在 git 專案內但未被忽略時拒絕寫入。
- `scripts/serve.mjs --private <dir>`：以 `/__private__/` 唯讀提供本機私有資料（只限 127.0.0.1；預設關閉）。
- 回放頁「本機真實範例」：偵測索引、範例選單（主要／待確認／額外）、載入時重新計算 SHA-256（不一致即拒絕該檔並標示）、`REAL EXPERIMENT`／`SYNTHETIC` 徽章、標籤與狀態、原始資料索引表、匯出檔名 `REAL_`／`MIXED_`。
- `docs/REAL_DATA_IMPORT.md`、`docs/examples/catalog.example.json`。

### Changed
- 匯出的 `source` 欄：非合成資料為 `REAL EXPERIMENT`（原 `real_declared_unverified`）。
- 重新分析（載入更多來源）時以測量 key 保留目前選取的測量（原本以序號 id，可能指到別筆）。

## [Research Lab 0.2.0] — 2026-12-10 · 分支 `replay-v0.2`

### Added
- **歷史數據回放與警示分析**（`app/replay/`）：日期／測量選擇、EMG＋IMU 雙時間軸、播放控制與鍵盤操作、警示清單點選跳轉、逐次判定、影片並排與人工偏移／錨點同步（一律標示未驗證）、圖 1–3、統計表、匯出（CSV／JSON／Markdown／SVG）。
- **LiftSync Warning Rules V0.1**（`rules.mjs`）：IMU Roll 偏移（±20°、≥ 0.3 s、各測量自己的 baseline）、EMG active median 對 rest P95、綜合判定表；規格參數不可覆寫，實作參數記錄於結果。
- 解析層（`sources.mjs`、`segments.mjs`、`sync.mjs`）與零依賴 ZIP 讀取器（`zip.mjs`；拒絕 zip-slip、加密、ZIP64，驗證 CRC-32）。
- `scripts/historical-backtest.mjs`（CLI，可重現）、`scripts/make-replay-fixtures.mjs`（合成 ZIP，以上游匯出程式產生並 `--check`）。
- 文件：`docs/REPLAY.md`、`docs/WARNING_RULES_V0.1.md`、`docs/DATA_QUALITY_AND_LIMITATIONS.md`。

### Changed
- 首頁／選單：3 個研究工具；版本 0.2.0；合成範例 JSON 的 `app_version` 隨版本更新。
- 驗證腳本：加入回放範例重現與 CLI 回測可重現檢查。

### Not done
- 真實歷史回測（12/01、12/04、12/08）：未取得資料與影片。

## [Research Lab 0.1.0] — 2026-12-09 · 分支 `research-lab-v0.1`

延續 LiftSync Data Lab v0.1.0（`d8f58a2`）；上游格式比對 `6347c8f`（見 `docs/SOURCE_COMMITS.md`）。

### Added
- **實驗資料檢查站**（`app/research/inspector/`）：辨識舊版 EMG 四欄、新版 MAV/RMS 特徵 CSV（USB／Session）、samples.csv、IMU 三欄／九欄、Session IMU CSV、Session JSON、markers.csv；20 餘項品質檢查（缺值、時間重置、漏序、時間缺口、近端點、基準變化、差值與 MAV／RMS 一致性、常數訊號、IMU 角度與六軸、零點、通道缺失、來源、標記），列出觸發條件、受影響列數與問題時段（列號、檔案行號、秒數），缺欄時「無法評估」；保留檔名、SHA-256、格式、標題、編碼、時間欄與基準、單位；可調參數；匯出檢查報告 JSON／CSV。
- **實驗分析頁**（`app/research/analysis/`）：回合（肌肉、配置、側別、來源、用途）、EMG／IMU 時序圖（拖曳選取）、人工觀察與提示時間區間分開保存、依格式可得的描述統計（逐區間、依類別、動作－休息對照）、同肌肉同配置比較（不同肌肉分組）、統計 CSV／分析設定 JSON／SVG 匯出、以 SHA-256 還原、可列印成 PDF 的報告。
- 純邏輯模組：`formats.mjs`、`quality.mjs`、`analysis.mjs`、`project.mjs`、純 JS `sha256.mjs`。
- `scripts/make-research-fixtures.mjs`：唯讀匯入上游匯出程式（先驗證 blob 雜湊）產生 14 個合成驗證檔，含注入故障；`--check` 可重現。
- 首頁「研究工具」區；選單分組；06／07／08 改為「部分可用」並連到工具；研究頁面橫幅標示本機檔案處理範圍。
- 圖表：不等間距序列（每像素 min/max 抽樣）、提示細條與標線、回合比較點圖、SVG 匯出；列印樣式（只輸出報告、A4）。
- 測試：33 個研究單元測試、靜態契約更新；8 個研究工具瀏覽器測試（含拖曳、還原、PDF、載入資料後的響應式）。

### Changed
- 產品名改為 LiftSync Research Lab；package 名稱 `liftsync-research-lab`；子路徑示例改為 `/research-lab/`。
- 交付檔與驗證紀錄改以 `LiftSync-Research-Lab-v0.1.0.*` 命名，不覆蓋 Data Lab v0.1.0 交付檔。

### Notes
- 所有驗證只使用合成資料；未取得、未使用任何已授權的真實量測資料或影片。
- 未推送、未建立 PR、未部署。

## [Data Lab 0.1.0] — 2026-12-07 · Phase 2

### Added
- 首頁：LiftSync Data Lab／Sensor Analytics & Engineering Validation、版本、研究用途、10 個模組卡片（可用／開發中）、版本路線、資料界線。
- **01 EMG 基礎教學**：ADC counts／baseline／difference／MAV／RMS 公式與單位；取樣、輸出、畫面頻率對照；5 個固定合成波形（靜止、出力、正負互抵、近端點、缺樣）與可調窗長的窗摘要（[start,end)、partial、覆蓋率、近端點計數）；「窗 RMS 平均」與「整段原始點 RMS」對照；小型數列計算器（均值、中位數、樣本標準差 ddof=1、IQR〔R-7 線性插值，`linear_r7_v1`〕、MAV、RMS，含計算過程、缺值政策、輸入語意切換）；CSV／JSON 匯出。
- **03 IMU 基礎教學**：加速度／角速度／pitch／roll／yaw 說明；互動姿態線框（含「只改 yaw，加速度不變」）；零點校正（原值不覆蓋、`zero_id`）；角速度積分漂移；三欄／九欄解析器；單腕 IMU 等效姿態示意（裝置姿態 vs 關節角 vs 軀幹角）。
- 02、04、05、06、07、08、09、10：導覽與待開發說明頁（明示版本與前置條件，無任何功能）。
- 純函式分析層（`app/analysis/`）、有種子的固定合成範例與生成器、來源標記（`source_kind`／`export_permission`）、CSV 公式注入防護。
- 零依賴靜態伺服器（支援 base path）、上游完整性驗證、一鍵驗證、雜湊清單與可攜發佈腳本。
- 測試：數學／契約／靜態單元測試；Playwright 端到端（根路徑與子路徑、360／390／768／1440 px、鍵盤、下載、截圖）。

### Notes
- 範圍僅限 V0.1。未實作 v0.2–v1.0 功能；未載入任何真實人體資料；未推送、未建立 PR、未部署。
- IMU 座標為教學慣例，尚未對上游韌體驗證。
