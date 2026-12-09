# 架構（Research Lab V0.1，延續 Data Lab V0.1）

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
