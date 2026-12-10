# 真實實驗資料：本機私有匯入

> **狀態**：這套流程已完成並以「格式替身」測試（由合成範例改名而成，不是人體量測）。
> 你預計匯入的 6 筆真實 ZIP（12/08 17:28、17:33、17:57；12/04 23:21；12/01 21:00、21:36）**尚未被處理**——它們不在 Claude 的雲端環境裡，所以沒有任何真實結果。
> **建議在你自己的電腦上執行下面的步驟**：真實人體資料不需要離開你的電腦。

## 隱私原則（不變）
- 真實資料只放在 `data-private/`（已被 `.gitignore` 排除；發佈包的白名單與掃描也會擋掉它）。**不推送、不上傳、不部署、不打包進公開發佈版本。**
- 工具若偵測到私有資料夾位於 git 專案內卻未被忽略，會**拒絕寫入**。
- 網頁仍然只在分頁記憶體處理資料：不上傳、不保存、不使用瀏覽器儲存空間；「本機真實範例」只向 `127.0.0.1` 的本機伺服器唯讀讀取，且該伺服器預設**沒有**這個功能（需 `--private`，且只能綁本機位址）。
- 規則不變：LiftSync Warning Rules V0.1（20°、0.3 s、RMS、P95）。匯入流程**不調整任何門檻**，`provenance.json` 會記錄 `rule_changes: none`。

## 步驟

**0. 準備預期清單（選用但建議）**：複製 `docs/examples/catalog.example.json` 為 `catalog.json`（放在專案外或 `data-private/` 內都可以），把 `match` 改成各 ZIP 檔名片段（或 `sha256:前綴`）。`expected` 是你預期的日期時間，工具會拿它與**資料內容**（metadata／Session 的 `started_at`）核對，**不是拿檔名**。`label` 只填你自己判斷的標籤；留 `null` 則只顯示規則結果推得的「建議標籤」。

**1. 匯入**（原樣保存、建立索引、盤點、回測）：

```bash
node scripts/import-real-data.mjs --input "<12-08 17:28>.zip" "<12-08 17:33>.zip" "<12-08 17:57>.zip" "<12-04 23:21>.zip" "<12-01 21:00>.zip" "<12-01 21:36>.zip" --catalog catalog.json
```

Windows PowerShell 的路徑寫法例：`--input "C:\Users\你\Downloads\a.zip" "C:\Users\你\Downloads\b.zip"`。可選：`--tz UTC`（日期換算時區，預設 Asia/Taipei）、`--tolerance-min 10`（時間核對的回報容差，只用於提示）、`--private <資料夾>`。

**2. 閱讀報告**：`data-private/import-report.md`——成功匯入筆數、各筆有效性、EMG／IMU 各自的資料品質、取樣頻率與時間基準、日期核對、警示統計、無法匯入的原因、待確認項目。`report/` 內有 `runs.csv`、`strokes.csv`、`quality_report.md`。

**3. 核對 SHA-256**（隨時可重做）：

```bash
node scripts/import-real-data.mjs --verify
```

Linux／macOS 也可用 `cd data-private && sha256sum -c raw-SHA256SUMS.txt`。

**4. 回放**：

```bash
node scripts/serve.mjs --root app --port 8080 --private data-private
```

開啟 `http://127.0.0.1:8080/replay/index.html?real=1`（或開啟頁面後按「偵測本機真實範例」）→「範例選單」→ 載入單筆或「載入全部」。之後用上方的**日期**與**測量**選單切換；合成示範（SYNTHETIC）仍可同時載入，來源以 `SYNTHETIC`／`REAL EXPERIMENT` 徽章區分。每筆測量顯示標籤、狀態、「SHA-256 核對：N/N 一致」，並可在設定區展開原始資料索引表。

## 匯入流程做了什麼（對應你的 10 點）
| # | 要求 | 做法 |
|---|---|---|
| 1 | 解壓並確認檔案 | 逐筆讀取 ZIP（CRC-32、zip-slip／加密／ZIP64／過大拒絕），依內容辨識 EMG、IMU、metadata、events、integrated、Session、標註、影片 |
| 2 | 時間起點、單位、欄位、取樣頻率 | `import-report.md` §3：原欄位名、時間基準、中位數取樣間隔與 Hz、時間範圍、筆數 |
| 3 | 確認對應的日期時間 | 以 metadata／Session 的 `started_at` 為準（UTC 換算為 Asia/Taipei）；與預期不符標 `mismatch_date`／`mismatch_time`；檔名／路徑的日期只作旁證，矛盾會列出 |
| 4 | 保留原始資料 | `data-private/raw/<id>/` 原檔名、原欄位名、唯讀；已存在且內容不同時**停止**，絕不覆蓋 |
| 5 | SHA-256 索引 | `raw-index.json`＋`raw-SHA256SUMS.txt`（含 ZIP 本身與每個檔案） |
| 6 | 匯入 Historical Replay | `replay-catalog.json` → 網頁「本機真實範例」 |
| 7 | 每筆獨立測量選項 | 每個測量一個選項，含日期、時間、標籤、狀態 |
| 8 | 區分 SYNTHETIC 與 REAL | 內容標示合成者一律 `SYNTHETIC`（即使 catalog 說是真實）；其餘為 `REAL EXPERIMENT`；匯出檔名 `SYNTHETIC_`／`REAL_`／`MIXED_` |
| 9 | 不完整通道獨立標示 | EMG、IMU 各自有 valid／valid_with_warnings／invalid／missing；一個通道失效不丟棄另一個 |
| 10 | 用現有規則回測 | 與網頁、CLI 相同的 `evaluateRun`；測試確認匯入結果與直接評估逐項相同 |

## 標籤
- 你的五個標籤：穩定參考案例、IMU 角度偏移案例、EMG 活動差異不明顯案例、姿態變化案例、資料品質異常案例。
- **人工標籤**（catalog 的 `label`）顯示為「人工指定」。
- **建議標籤**由 V0.1 規則結果機械推得，未經人工確認：資料品質異常（通道有警告／無效、有資料不足的 stroke、日期矛盾）、IMU 角度偏移（有 IMU 警示）、EMG 活動差異不明顯（有 EMG 提醒）、穩定參考（兩通道有效、全部 stroke 未觸發）。
- 「姿態變化案例」沒有對應規則，**不會自動建議**，只能由你人工指定。
- 「穩定參考案例」只代表「在 V0.1 規則下未觸發警示」，**不代表姿勢正確**。

## 狀態
- `ok`（已匯入）：至少一個通道可用，日期核對相符或沒有預期可核對。
- `review`（待確認）：日期／時間未能由資料內容確認、或你指定為「先檢查再決定」（例：12/01 21:00）。資料仍可載入檢視，不被丟棄；是否納入由你決定。
- `excluded`（無法匯入）：兩個通道都沒有可用資料；原因寫在 `problems`。
