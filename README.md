# LiftSync Data Lab

**Sensor Analytics & Engineering Validation** — 國立陽明交通大學醫療設計實驗課程團隊作品 LiftSync 的獨立教學、數據分析與工程驗證平台。聚焦「驗證數據的標準」。**不接手正式產品維護，也不評分任何人的動作。**

- 目前版本：**V0.1.0（Phase 2）** — 教學入口
- 介面：繁體中文，專業術語英文；深色研究介面、橘色識別
- 技術：原生 HTML／CSS／JavaScript ES modules，**零執行期依賴**；純數學函式與 UI 分離

## V0.1 內容

| 模組 | 狀態 | 說明 |
|---|---|---|
| 01 EMG 基礎教學 | ✅ 可用 | ADC counts、baseline、difference、MAV、RMS；取樣／輸出／畫面頻率；5 個固定合成波形＋窗摘要（窗長可調）；近端點與雜訊；小型數列計算器（均值、中位數、樣本標準差 ddof=1、IQR〔線性插值 R-7〕、MAV、RMS，含公式與計算過程） |
| 03 IMU 基礎教學 | ✅ 可用 | 加速度（g）、角速度（°/s）、pitch／roll／yaw、零點校正、三欄／九欄格式、互動姿態示意、角速度積分漂移、單腕 IMU 為何不能判定軀幹姿勢 |
| 02、04、05（v0.2）／06、07、08（v0.3）／09（v0.4）／10（v0.5） | ⏳ 開發中 | 只有導覽與待開發說明，**沒有任何分析功能** |

重要界線：
- 所有合成資料在畫面與匯出明確標記（`source_kind=synthetic`；計算器輸入標為 `user_entered`）。
- V0.1 **不載入、不上傳任何真實人體量測資料**；不使用 USB、IndexedDB 或網路。
- 現有 EMG 板端資料多為 32 讀值摘要，無法還原原始波形，也不能做可靠頻譜分析。
- IMU 座標為**教學慣例**，未對上游韌體驗證；三欄／九欄資料都**沒有 yaw**。
- 無可核對的人工真值：不提供門檻、姿勢評分或分類效能。

## 啟動（需求：Node ≥ 20；不需 `npm install`）

```bash
node scripts/serve.mjs --root app --port 8080
```

開啟 <http://127.0.0.1:8080/>。ES modules 需要 HTTP，**不支援 `file://` 直接開啟**。

等價的替代方式（根路徑）：

```bash
python3 -m http.server 8080 --bind 127.0.0.1 -d app
```

### 子路徑部署
所有連結皆相對路徑，`app/` 可放在任何子路徑下。測試用伺服器可模擬：

```bash
node scripts/serve.mjs --root app --port 8081 --base /data-lab/
```

開啟 <http://127.0.0.1:8081/data-lab/>。

## 測試

```bash
node --test tests/*.test.mjs            # 數學單元測試＋靜態契約測試（Node 內建，無依賴）
node tests/browser/run.mjs              # 瀏覽器端到端（需 Playwright + Chromium，僅測試用）
node tests/browser/smoke.mjs http://127.0.0.1:8080/   # 對任何已啟動網址的冒煙測試
LIFTSYNC_BASELINE=../reference/baseline node --test tests/static.test.mjs   # 另加上游隔離檢查
node scripts/verify-upstream.mjs --upstream ../reference/upstream --baseline ../reference/baseline
node scripts/run-verification.mjs       # 以上全部，並寫出 verification/ 與 docs/TEST_RESULTS.md
```

結果見 [`docs/TEST_RESULTS.md`](docs/TEST_RESULTS.md)（含**未執行項目**清單）。

## 專案結構

```
app/        靜態根目錄（index.html、modules/、analysis/ 純函式、domain/、core/、data/synthetic/、styles/）
scripts/    serve.mjs、make-fixtures.mjs、verify-upstream.mjs、run-verification.mjs、gen-checksums.mjs、build-release.mjs
tests/      *.test.mjs（node:test）、browser/（Playwright）
docs/       ARCHITECTURE.md、MATH_CONVENTIONS.md、TEST_RESULTS.md、handoff/（交接包原文）
verification/  環境紀錄、上游完整性、測試輸出、截圖
```

- 架構與設計決定：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- 數學、缺值、IQR 插值、容差、匯出約定：[`docs/MATH_CONVENTIONS.md`](docs/MATH_CONVENTIONS.md)
- 重新產生固定合成範例（有種子、可重現）：`node scripts/make-fixtures.mjs`（`--check` 只比對）

## 與上游的關係
- 上游：<https://github.com/janet20030402-hue/Muscle-Mentor>，固定基準 `d8d25190e1e2e69d2a576d924f7cc4c30dedfe2b`（71 個追蹤檔案）。
- 上游 clone 與 baseline 放在**專案外**的 `../reference/`，不在本 repo 內、不被提交；本專案沒有任何檔案與上游檔案逐位元相同，也未引用其程式碼（IMU 行格式規則為依文件獨立重寫）。
- 沒有推送 fork、沒有 PR、沒有部署；未修改上游、正式站或其他 IELAB 專案。

## 版本路線
v0.1 教學入口（本版）→ v0.2 02／04／05 模擬器 → v0.3 06／07／08 真實資料瀏覽、品質、統計 → v0.4 09 門檻 → v0.5 10 模型比較 → v1.0 整理與可選整合。依賴關係與驗收標準見 Phase 1 報告（`docs/handoff/`）。

## 授權與資料
尚未指定授權條款（課程團隊作品；對外散布前請與團隊確認）。這是課程小組資料：請勿將原始人體量測資料或個人識別資料放入本專案或上傳至未授權服務；`data-private/` 已被 `.gitignore` 排除。
