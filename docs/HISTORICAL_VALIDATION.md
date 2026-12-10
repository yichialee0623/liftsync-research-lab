# 歷史實驗數據驗證（Historical Data Validation · V0.3.1）

頁面：`validation/index.html`（首頁第 4 個研究工具）。

**目的：讓每一個警示都能回溯到實際量測數值，而不只是呈現系統判定結果。**
頁面重用既有的 ZIP 讀取、解析層、Replay 分析輸入（`report.analysisInputs`）與 Sandbox 引擎（`sandbox.evaluateSandbox`），**沒有第二套警示計算**；Warning Rules V0.1（`app/replay/rules.mjs`）未修改。

## 資料與隱私

- 公開網站只內建合成範例（`app/data/synthetic/validation/SYNTHETIC_validation_demo_v0.3.1.zip`）。
- 真實實驗 ZIP 由使用者在自己的瀏覽器選取，**一次匯入全部**，再以日期／時間選單切換，不必重新匯入。資料只在該分頁的記憶體中處理，**不上傳、不保存**（不使用 localStorage／sessionStorage／IndexedDB／Cookie）。
- 匯出檔名依資料來源加前綴：`SYNTHETIC_`／`REAL_`／`MIXED_`。真實資料的匯出檔與衍生統計屬私有資料，請勿公開。
- 本頁**不會**宣稱準確率、靈敏度、特異度，也不判定最佳門檻。

## 頁面內容

| 節 | 內容 |
|---|---|
| 1 資料選擇 | 匯入多個 ZIP／CSV；日期、時間選單；每次測量的資料品質徽章與規則版本 |
| 2 IMU | 原始 Pitch／Roll、baseline 校正後的相對 Roll、警示上下界、超標區間（紅色）、正式警示（實線框）與暫態超標（虛線框）、Pitch／Roll 箱型圖、逐次最大相對 Roll |
| 3 EMG | 原始匯出特徵（emg_adc）、RMS、MAV（有才顯示）、動作 vs 休息箱型圖、逐次統計表、休息參考 P50／P75／P90／P95、轉場排除（開頭／結尾 0–2 s）、判讀依據 |
| 4 追溯 | 所有時間序列共用同一時間軸與游標；點圖或拖動時間軸即顯示原始檔名、列號、原始時間戳、Pitch／Roll、baseline、相對角度、RMS／MAV、所屬動作／休息區間、各項判定與計算依據；可展開原始 CSV 表格與 `*_serial_raw.jsonl` 封包檢視 |
| 5 跨實驗 | 並排表：IMU 警示數／警示時間、逐次最大相對 Roll、動作 RMS 中位數、休息 RMS 百分位、EMG 不明顯次數、資料品質；V0.1 與自訂參數並列；CSV／JSON／SVG 匯出 |
| 6 影片 | 選本機影片、與資料時間軸同步播放、手動偏移或單一錨點校正、姿勢標註（CSV 匯出） |

### 參數範圍
角度門檻 5–40°（預設 V0.1：20°）、持續時間 0.1–1.0 s（0.3 s）、休息參考百分位 P50／P75／P90／P95（P95）、轉場排除 0–2 s（無）。超出範圍的輸入被拒絕並保留上一個有效值。**預設值即 Warning Rules V0.1**；一旦調整，頁面明確標示「實驗規則（非 V0.1）」，V0.1 結果仍並列。

### 計算約定
- `relative Roll = Roll − baseline`；baseline 為初始靜止視窗的 Roll 中位數（V0.1 定義）。門檻比較為嚴格大於；持續時間 = 超標區間最後一點 − 第一點的時間差。
- 超標時間占比 = |相對 Roll| > 門檻 的有效時間 ÷ 有效時間（嚴格大於；每個樣本以相鄰樣本間隔加權，缺值不計）；本欄只描述資料，**不代表警示比例較低就較好**。
- 「EMG 活動差異不明顯」的依據：該次動作的 RMS 中位數 ≤ 所選休息 RMS 百分位。這只表示**與休息相比，匯出的 RMS 差異不明顯**，**不代表肌肉沒有出力**（匯出特徵受電極位置、增益、濾波、取樣視窗影響）。
- 沒有 RMS／IMU 時，該項顯示「資料不足」，不顯示成「正常」。
- **EMG 與 IMU 為兩條獨立的序列**：頁面顯示游標處最近兩筆 EMG／IMU 樣本的時間差、各自的取樣間隔與對齊方式，**不是硬體同步**；游標以各自最近的樣本呈現（缺口超過取樣間隔時不內插）。

### 列號與原始時間戳
列號為檔案中的行號（有表頭者第一筆資料 = 第 2 行；舊格式無表頭 `imu_raw.csv` = 第 1 行）。原始時間戳於點選時由 ZIP 內原始 CSV 該列讀出（`device_ms`、`host_rx_monotonic_ms`、`PC_receive_s`、`Board_time_original` 等），不使用重建值。`serial_raw.jsonl` 依 `seq` 對應，並與 CSV 同列比對數值；IMU 封包中意義未確認的欄位只標示位置，不亂命名。

## 影片與姿勢解讀

沒有人工標註、或沒有可靠的時間對應時，一律顯示「未驗證」。只有在「已加入標註」且「以單一錨點建立對應並由使用者勾選確認」時，才提供**描述性**的警示與標註重疊（`can_claim_validated` 恆為 false）；即使如此也**不等於姿勢解讀已驗證，不能據此計算準確率**。僅人工偏移不算可靠對應。

## 與 CLI 結果比對

`scripts/check-validation-consistency.mjs --private data-private --zip <ZIP>...` 以頁面使用的模組直接讀取 ZIP，與 CLI（`sensitivity-analysis.mjs`、`historical-backtest.mjs`）輸出的 CSV 逐格比對（IMU 敏感度、EMG 百分位×轉場、逐次統計、整次 V0.1 計數）。報告只寫入私有資料夾，標準輸出只印計數。

## 合成範例

`node scripts/make-validation-fixtures.mjs [--check]`：由回放合成範例衍生，並加入 `emg_serial_raw.jsonl`／`imu_serial_raw.jsonl`；虛構 ID `liftsync_SYN_20261124`。

## 限制
- Roll 軸向未確認前，不得直接解讀為人體後仰角度。
- 資料以 Session 標記分段（提示時程），不是觀察到的動作。
- 只有單一受試者、單次實驗時段、未經影片標註的資料，不足以作任何準確率推論。
