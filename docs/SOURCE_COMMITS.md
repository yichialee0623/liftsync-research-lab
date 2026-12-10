# 來源 commit 紀錄（LiftSync Research Lab V0.1）

建立日期：2026-12-09。本檔記錄 Research Lab V0.1 延續自哪裡、比對了哪個上游版本，以及做了哪些「不覆蓋既有成果」的安排。程式內的同一份紀錄在 `app/domain/provenance.mjs` 的 `SOURCE_COMMITS`，所有匯出檔（檢查站報告、分析設定 JSON、交付包 MANIFEST）都會帶出。

| 角色 | Repository | Commit | 說明 |
|---|---|---|---|
| 延續基準（本 repo） | 本地獨立副本 `LiftSync-Data-Lab` | `d8f58a2bd0bebed61873b690440cce0562d7a15a`（main） | LiftSync Data Lab v0.1.0：教學模組 01、03，共用統計（`app/analysis/stats.mjs`）、SVG 圖表、CSV 安全匯出、來源標記、靜態伺服器與測試框架。Research Lab 從此 commit 開分支 `research-lab-v0.1`，**main 未改動**。 |
| 上游固定基準 | `janet20030402-hue/Muscle-Mentor` | `d8d25190e1e2e69d2a576d924f7cc4c30dedfe2b` | Data Lab 的固定基準；`../reference/upstream` 唯讀 clone，不在本 repo 內。 |
| 上游格式比對 | `janet20030402-hue/Muscle-Mentor` | `6347c8f69e8a6c10dbc13fd198ef58c85255e232`（main，2026-12-08） | 第二次技術盤點時的最新 main。與匯出格式相關的檔案 blob 與固定基準**完全相同**：`web/serial.mjs` `9f436e14…`、`web/dual-core.mjs` `edfe15af…`。因此 V0.1 的格式解析以此兩檔為準。 |

## 上游程式的使用方式
- 研究用合成範例由 `scripts/make-research-fixtures.mjs` 產生：它以**唯讀方式匯入** `../reference/upstream/web/serial.mjs`、`dual-core.mjs`、`rowing-cues.mjs`，先驗證三檔的 git blob SHA-1（`serial.mjs 9f436e14…`、`dual-core.mjs edfe15af…`、`rowing-cues.mjs 5bf8d496…`），再呼叫上游的 `NanoRecorder.exportFiles`、`exportSessionFiles` 產生檔案。這保證範例與上游實際匯出格式一致。
- 上游程式碼**不被複製進本 repo**，網頁執行期也不載入；`tests/static.test.mjs` 會檢查 app/ 沒有引用上游路徑或網址。
- 沒有修改上游、正式網站或其他 IELAB 專案；沒有推送、沒有 PR、沒有部署。

## 不覆蓋既有成果
- 開發分支：`research-lab-v0.1`（自 `d8f58a2` 分出）。`main` 保持 Data Lab v0.1.0 原樣。
- 教學模組 01、03 的程式與測試保留；只更新產品名稱、選單與 06／07／08 的狀態（改為「部分可用」並連到研究工具）。
- Data Lab v0.1.0 的交付檔（`deliverables/LiftSync-Data-Lab-v0.1.0.*`）保留不動；Research Lab 交付檔一律以 `LiftSync-Research-Lab-v0.1.0.*` 命名，驗證紀錄也加上產品名前綴。

## V0.2（歷史數據回放與警示分析）
- 開發分支：`replay-v0.2`，自 `research-lab-v0.1`（`1dacdb1`）分出；`main` 與 `research-lab-v0.1` 均未改動。
- 上游格式比對沿用 `6347c8f`（未重新抓取）；合成回放資料由上游 `web/serial.mjs`（`9f436e14…`）、`web/dual-core.mjs`（`edfe15af…`）、`web/rowing-cues.mjs`（`5bf8d496…`）唯讀匯入產生，產生前驗證 blob SHA-1。
- 上游 Repository 與正式網站**未修改**；未推送、未建立 PR、未部署。
- 交付檔命名 `LiftSync-Research-Lab-v0.2.0.*`，不覆蓋 v0.1.0 交付檔。
