# 架構（Research Lab V0.2，延續 Research Lab V0.1／Data Lab V0.1）

原生 HTML／CSS／JavaScript ES modules，零執行期依賴；純數學與 UI 分離。

```
app/                      ← 靜態根目錄（可掛在 "/" 或任意子路徑；所有連結皆相對）
  index.html main.mjs     首頁：10 個模組卡片
  modules/
    01-emg-basics/        可用：EMG 基礎教學
    03-imu-basics/        可用：IMU 基礎教學
    pending.html|.mjs     其餘 8 個模組的「待開發說明」頁（無任何分析功能）
  analysis/               純函式（Node 與瀏覽器共用；不含 DOM/window/fetch）
    stats.mjs parse-series.mjs explain.mjs emg.mjs imu.mjs
  domain/                 modules.mjs（模組登錄表）provenance.mjs（來源標記）prng.mjs（有種子 PRNG）
  core/                   dom.mjs site.mjs（外框/導覽）chart.mjs（SVG 圖）export.mjs（CSV 安全輸出/下載）
  data/synthetic/         固定合成範例 JSON（由 scripts/make-fixtures.mjs 以種子產生）
  styles/datalab.css      深色研究介面、橘色識別；選擇器僅限本專案
scripts/                  serve.mjs（零依賴靜態伺服器）make-fixtures.mjs verify-upstream.mjs gen-checksums.mjs build-release.mjs
tests/                    *.test.mjs（node:test）與 browser/run.mjs（Playwright，僅測試用）
docs/                     MATH_CONVENTIONS.md、handoff/（交接包原文）
verification/             環境紀錄、上游完整性、測試結果、截圖
```

## 設計決定
- **路徑**：所有網址由 `import.meta.url` 推算（`core/site.mjs`），HTML 只用相對路徑；測試同時在 `/` 與 `/lab/data-lab/` 掛載驗證。
- **隔離**：不引用上游程式碼、不連線正式站、不使用 USB／Web Serial、IndexedDB、Web Storage；無任何網路請求（僅同源 `fetch` 讀取合成範例 JSON）。靜態測試強制檢查。
- **CSP**：每頁 `default-src 'self'`，無 inline script/style；SVG 顏色以 CSSOM 設定。
- **來源標記**：`domain/provenance.mjs` 為單一來源；所有匯出帶 `source_kind`／`export_permission`。
- **不提前實作**：02、04–10 只有導覽與規格摘要（`domain/modules.mjs`）；沒有模擬器、真實資料匯入、品質、門檻或模型。

## 未來整合（不屬 V0.1）
`app/` 可獨立部署；若日後納入正式站，需團隊核准並調整其 WSGI 公開清單（Phase 0 §11）。

## Research Lab V0.1 增加的部分
```
app/research/
  sha256.mjs     純 JS SHA-256（檔案雜湊；不依賴 SubtleCrypto，Node 與瀏覽器相同）
  formats.mjs    格式辨識與解析 → dataset {format, source, channels:{emg,imu}, markers, session}；缺值為 null
  quality.mjs    runChecks(dataset, params) → 每項 {status, trigger_zh, count, denominator, spans[]}；版次 research-qc-0.1.0
  analysis.mjs   指標、區間（manual_observation／scheduled_cue）、intervalStats、runSummary、compareRuns、統計 CSV 列
  project.mjs    回合組裝、對齊狀態、分析設定 JSON（只含雜湊）匯出／還原、檢查報告
  ui.mjs         兩個頁面共用的 DOM 元件（檔案讀取、檢查表、來源列表、下載）
  inspector/     實驗資料檢查站
  analysis/      實驗分析頁（含報告與列印）
app/data/synthetic/research/   由上游匯出程式產生的 14 個合成檔＋manifest.json
```
- 純邏輯（formats／quality／analysis／project／sha256）不含 DOM，Node 單元測試直接匯入；靜態測試強制檢查。
- 資料只在記憶體：沒有 IndexedDB／Web Storage；設定以 JSON 檔匯出、以 SHA-256 配對還原。
- 報告以 DOM 產生於 `#report`，列印時 `body.has-report` 只顯示報告；不使用第三方 PDF 函式庫（由瀏覽器「另存為 PDF」）。

## Research Lab V0.2 增加的部分（歷史回放與警示分析）
```
app/replay/
  zip.mjs        零依賴 ZIP 讀取（stored／deflate；CRC-32；zip-slip／加密／ZIP64／過大拒絕）
  rules.mjs      LiftSync Warning Rules V0.1：evaluateRoll／evaluateEmgStroke／combine／evaluateMeasurement（SPEC_PARAMS 不可覆寫；IMPL_PARAMS 記錄）
  segments.mjs   分段（標註 > 人工 > 標記 > 70 秒模板）、stroke 配對、標註標籤對應、警示與標註比對
  sources.mjs    統一解析層：分類／嗅探、配對分組、日期判定、通道有效性、analyzeArchive
  sync.mjs       影片↔感測資料時間對應（未同步／人工偏移／錨點）；一律「未驗證」
  report.mjs     evaluateRun 管線（網頁與 CLI 共用）、表格列、研究證據、資料品質報告
  playback.mjs   回放狀態（nearestIndex／liveAt／stepAlert／viewSeries）
  views.mjs      SVG 圖 1–3、姿態量表、表格（DOM）
  sandbox.mjs    V0.3 Warning Rules Sandbox 引擎（純邏輯）：以明確參數呼叫 rules.mjs 的底層函式；預設＝V0.1；敏感度網格與休息區段診斷
  charts-svg.mjs V0.3 純函式圖表（節點樹 → SVG 字串或 DOM）：熱度圖、箱型圖、時間序列、群組長條圖
  sandbox-ui.mjs V0.3 沙盒畫面（DOM）：控制項、圖表、比較表、匯出
  main.mjs       頁面控制（匯入、選擇、播放、影片、設定、匯出）
  index.html     頁面；CSP 額外 media-src 'self' blob:
scripts/historical-backtest.mjs   CLI；與網頁同一管線，輸出可重現
scripts/sensitivity-analysis.mjs  V0.3 門檻敏感度 CLI（與網頁沙盒同一個 sandbox.mjs）；私有資料輸出限制在私有資料夾
scripts/make-replay-fixtures.mjs  合成 ZIP 產生器（唯讀匯入上游匯出程式並驗證 blob 雜湊）
app/data/synthetic/replay/        SYNTHETIC_replay_demo_v0.2.zip、manifest.json、expected.json
```
- 規則引擎、解析層、同步、報告、回放狀態為純邏輯（無 DOM／fetch），Node 單元測試直接匯入；`views.mjs`／`main.mjs` 才碰 DOM。靜態測試強制檢查。
- 判斷鏈：原始資料列 → 區段（標註／人工／標記／模板，記錄來源）→ 公式（`FORMULAS`）→ 結果（帶列號、時間、參數、規則版本）。
- 影片只以 blob URL 在本機播放；同步映射 `video_t = offset + scale·sensor_t`，scale 限制 0.9–1.1。

## Research Lab V0.3.1 增加的部分（歷史實驗數據驗證）
```
app/validation/
  metrics.mjs   純邏輯：makeEntry（重用 report.analysisInputs）、imuValidation／emgValidation（重用 sandbox.evaluateSandbox）、超標時間占比、休息百分位、跨實驗列與 JSON
  trace.mjs     純邏輯：點選時間點的追溯（最近樣本、原始列號、判定依據）、CSV 列解析、serial_raw.jsonl 解碼與比對、EMG／IMU 時間差（非硬體同步）
  video.mjs     純邏輯：姿勢標註、驗證狀態機（none／unmapped／descriptive；can_claim_validated 恆為 false）、與警示的描述性重疊
  figures.mjs   純邏輯：以 charts-svg 產生圖表節點樹；所有時間序列共用 xMax 與左右邊界（時間軸對齊）
  main.mjs      頁面控制（DOM）：匯入、日期／時間選單、參數、游標與追溯面板、原始表格、跨實驗表、影片、匯出
  index.html    頁面；CSP 與回放頁相同（media-src 'self' blob:）
app/styles/validation.css
scripts/make-validation-fixtures.mjs     合成 ZIP（含 emg／imu_serial_raw.jsonl）；--check 驗證可重現
scripts/check-validation-consistency.mjs 網頁模組 vs CLI 結果逐格比對（報告只寫入私有資料夾）
app/data/synthetic/validation/           SYNTHETIC_validation_demo_v0.3.1.zip、manifest.json
```
- 沒有第二套警示計算：頁面的 V0.1 與自訂結果都由 `sandbox.evaluateSandbox` 取得（預設參數與 `rules.mjs` 逐項相同，單元測試核對）。
- 純邏輯模組不碰 DOM／fetch；靜態測試強制檢查，並禁止 `innerHTML`／`eval`／Web Storage／IndexedDB。

## Research Lab V0.4 增加的部分（訓練成果回放）
```
app/results/
  model.mjs   純邏輯：prepareRun（呼叫 replay/report.evaluateRun）、readoutAt（某時刻讀值＋逐次 active／rest 數值）、警示狀態、資料品質、日期分組
  charts.mjs  純邏輯：EMG／IMU／加速度／角速度圖（charts-svg 節點樹，共用 xMax 與邊界）
  view.mjs    DOM 元件：人體示意（自繪）、傾角示意、讀值格、狀態標籤
  main.mjs    頁面控制：匯入、選單、三欄更新、播放、影片、本機真實範例（?real=1）
  index.html  頁面；CSP 同回放頁
app/styles/results.css
```
- 沒有第二套警示計算：警示、逐次判定、跳轉目標全部來自 `replay/report` 與 `replay/playback`。
- `replay/sources.mjs` 只新增額外序列（baseline、raw_min／max、count_*、加速度、角速度），不影響規則。

### V0.4.1：真實實驗範例（去識別化展示資料）
```
app/data/real-demo/catalog.json        預設 status=not_published（空）；核准後 status=approved_for_public_demo，另有 APPROVAL.json 與 files/demo-real-NN.zip
scripts/lib/real-demo.mjs              純邏輯：最小 ZIP 建置、白名單稽核（檔名／標頭／每格形狀／可疑字樣）
scripts/build-real-demo.mjs            data-private → 候選資料＋待公開清單（寫在 data-private/public-candidate/，不入版本庫）
scripts/check-real-demo.mjs            展示 ZIP ↔ 原始資料 ↔ 先前 CLI 回測 逐項比對（本機）
scripts/publish-real-demo.mjs          需同意確認文字＋稽核＋一致性報告，才複製到 app/data/real-demo/（不 commit／push）
scripts/check-public-demo.mjs          公開守門（CI 部署前執行）
scripts/serve.mjs --candidate <dir>    本機預覽待公開資料（127.0.0.1；catalog 狀態改為 local_preview）
```
- 頁面用與「本機匯入」相同的 `openZip → analyzeArchive → prepareRun → evaluateRun`；沒有第二套計算。載入時核對 SHA-256 與大小。
- `replay/sources.mjs` 只多讀 metadata 的 `alignment`（說明文字用），不影響規則。

