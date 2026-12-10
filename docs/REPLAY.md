# 歷史數據回放與警示分析（Historical Replay & Warning Analysis）

LiftSync Research Lab **V0.2** 的新頁面：`app/replay/index.html`。
這是**獨立研究環境**，不是正式產品網站；規則為 **LiftSync Warning Rules V0.1**（見 [`WARNING_RULES_V0.1.md`](WARNING_RULES_V0.1.md)）。

> **現況（必讀）**：本環境沒有取得 2026/12/01、12/04、12/08 的實驗 ZIP、影片，也沒有正式網站「訓練成果」頁面截圖。
> 因此**真實歷史回測尚未執行**，五項研究問題尚未回答；UI 依文字描述設計，未與截圖逐項比對。
> 頁面內建的示範資料是**合成（SYNTHETIC）**資料，日期 2026-11-21／22／23 為虛構，不是任何真實實驗。
> 取得 ZIP 後，依下面的「歷史資料匯入」一步即可執行。

## 啟動

```bash
node scripts/serve.mjs --root app --port 8080
```

開啟 `http://127.0.0.1:8080/replay/index.html`（或首頁的「歷史數據回放與警示分析」卡片）。需要 Node ≥ 20，不需 `npm install`。
也可用 `python3 -m http.server -d app 8080`。不支援 `file://`（ES modules 需要 HTTP）。

## 歷史資料匯入

**網頁**：把實驗 ZIP（可多個）、CSV、JSON 或影片拖到頁面，或用「選擇檔案」。檔案只在瀏覽器分頁記憶體中處理：不上傳、不寫入 IndexedDB／Web Storage、不連外。

**命令列**（與網頁使用同一組解析層與規則引擎，結果相同）：

```bash
node scripts/historical-backtest.mjs --input <實驗.zip | 資料夾 | 檔案>... --out <輸出資料夾>
```

選用參數：`--template-start <秒>`、`--role-map map.json`（標註標籤 → action／rest／still／quality／ignore）、`--tz Asia/Taipei|UTC`、`--date-override YYYY-MM-DD`、`--prefer annotation|manual|markers|template`、`--stamp`（報告加時間戳；預設不加以保持可重現）。

輸出（皆為衍生統計，不複製原始量測資料或影片）：`runs.csv`、`strokes.csv`、`date_summary.csv`、`runs.json`、`quality_report.md`、`provenance.json`。同樣的輸入與參數會得到逐位元相同的輸出。

### 解析層如何處理不一致的資料

- **不假設欄位名稱、時間原點或目錄結構一致**：依內容辨識 EMG 原始、IMU 原始、integrated、metadata、events／LED、Session JSON、標註專案、影片。
- **配對**：以檔名主幹與目錄分組；同一目錄內剛好各一個 EMG-only 與 IMU-only 檔案時才保守配對，並標示 `inferred_pairing`；可在頁面「設定」手動重新指派。
- **日期判定**（優先序）：metadata／Session 的 `started_at`（UTC → Asia/Taipei，可改 UTC）> 檔案路徑 > ZIP 檔名 > 檔案修改時間（不可靠）。記錄 `date_source` 與衝突，可手動覆寫。
- **資料不完整**：保留可用通道。只有 EMG → IMU 判「資料不足」、EMG 仍個別評估；只有 IMU → EMG「資料不足」、IMU 仍分析；沒有 RMS 的舊格式 EMG 不從 `emg_adc` 推算。
- **ZIP 安全**：拒絕 zip-slip 路徑、加密、ZIP64、超過大小上限的條目（列在「略過」清單）；deflate 以串流限制解壓大小並驗證 CRC-32。
- 每次測量記錄：日期、測量時間、資料有效性（EMG／IMU）、排除或警告原因、IMU 警示次數、EMG 警示次數、每次 stroke 的判定。

## 操作說明

1. **載入**：載入檔案，或按「載入合成示範」。匯入摘要列出各類檔案的數量與無法解析的檔案及原因。
2. **選擇**：先選日期，再選測量（run）。徽章顯示 EMG／IMU 有效性、分段來源、日期來源、是否合成。
3. **播放**：
   - 播放／暫停按鈕、速度（0.25–4×）、時間滑桿、直接在 Roll 或 RMS 圖上按住拖曳。
   - 鍵盤：`Space` 播放／暫停、`←`／`→` ±1 s（`Shift` ±0.1 s）、`[`／`]` 上一個／下一個警示、`Home`／`End`。
4. **警示清單**：每筆警示列出類型、時間範圍、第幾次 stroke 與依據（例：`−23.5° 持續 1.00 s（|Δroll| > 20°，≥ 0.3 s）`）；點選即跳到警示前 0.3 s。「資料不足」另列，**不會被當成正常**。
5. **畫面**：左側姿態量表與資訊（baseline、Roll／Pitch）；右側即時值（Δroll、RMS、目前 stroke、IMU 狀態、最終狀態）；中間 EMG／IMU 雙時間軸，動作／休息區段與逐次（stroke）標記同步顯示；底部播放列。
6. **影片**（選用）：在「影片」區載入影片（WebM／MP4 視瀏覽器支援）。
   - 預設**未同步**；影片與感測資料沒有可靠時間對應時，請用「影片時間偏移」（`video_t = data_t + 偏移`）人工設定，或以一個／兩個事件錨點估計（兩個錨點可估計時間比例，需在 0.9–1.1）。
   - 同步狀態一律明確標示（未同步／人工設定偏移／單錨點／兩錨點／標註專案確認），**全部標示「未驗證」，不宣稱精確同步**。
   - 偏移導致超出影片範圍時顯示提示；影片與資料漂移超過 0.25 s 才重新定位。
7. **設定**：分段來源（自動／標註／人工／標記／模板）、70 秒模板起點、IMU 時間偏移、日期覆寫、標註標籤對應、檔案重新指派。變更後立即重新評估，並保留目前時間。
8. **圖表與表格**：圖 1 IMU 相對 Roll（±20° 線、超限區間陰影、baseline）；圖 2 EMG RMS（動作／休息、rest P95、逐次統計）；圖 3 逐次綜合（active median、rest P95、比值、最大 Roll 偏差、超限時間、最終狀態）。逐次表、各測量警示統計表、各日期摘要表。
9. **匯出**：測量統計 CSV、逐次 CSV、日期摘要 CSV、完整結果 JSON（不含原始資料列）、資料品質與限制報告（Markdown）、三張圖 SVG。合成資料的檔名以 `SYNTHETIC_` 開頭。
10. **研究證據**：頁面底部以描述統計整理五項研究問題的證據（只呈現數字與來源，不下結論）。

## Warning Rules Sandbox（V0.3）

第 7 節可調整門檻並即時比較；V0.1 固定並列，結果標示「實驗規則（非 V0.1）」。細節與限制見 [`SANDBOX_AND_SENSITIVITY.md`](SANDBOX_AND_SENSITIVITY.md)。

## 隱私與安全

- 原始量測資料與影片**不放入程式碼或 repo**（`data-private/` 已被 `.gitignore` 排除）；repo 只含合成範例。
- CSP：`default-src 'self'`，回放頁額外 `media-src 'self' blob:`（影片只來自本機 blob）；無 inline script／style。
- 不使用 IndexedDB、Web Storage、`innerHTML`、`eval`；靜態測試強制檢查。

## 重現合成範例

```bash
node scripts/make-replay-fixtures.mjs --upstream ../reference/upstream/web --check
```

產生器唯讀匯入上游匯出程式（先驗證 blob SHA-1），ZIP、manifest 與預期結果逐位元重現。合成情境與預期結果見 `app/data/synthetic/replay/expected.json`。
