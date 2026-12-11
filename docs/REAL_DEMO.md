# 真實實驗範例（去識別化展示資料）— V0.4.1

目標：開啟公開的「訓練成果回放」頁後，不必自己匯入 ZIP，就能從選單直接挑一筆真實實驗範例回放（EMG／IMU 曲線、五次動作分段、Warning Rules V0.1 警示）。

**預設狀態是「尚未公開」。** 在團隊與受測者明確同意之前，`app/data/real-demo/` 只有一個空的 `catalog.json`（`status: not_published`），公開網站上的範例選單只會有合成示範。

## 公開版只包含什麼

六筆已驗證的真實測量（日期與時間見本機的 `publish-list.md`，取得同意後才公開），每筆一個 ZIP，ZIP 內恰好四個檔案：

| 檔案 | 內容 | 與原始檔 |
|---|---|---|
| `emg_features.csv` | 數值欄位（t、device_ms、host_rx_monotonic_ms、seq、emg_adc、baseline、difference、mav_adc、rms_adc、raw_min、raw_max、count_le10、count_ge1000、device_epoch） | 逐位元組相同 |
| `imu.csv` | 數值欄位（PC_receive_s、Board_time_original、pitch／roll、加速度、角速度、seq、zero_id、host_receive_ms）＋固定常數 `timing_basis` | 逐位元組相同 |
| `markers.csv` | 13 個提示標記（時間＋協議固定文字） | 逐位元組相同 |
| `metadata.json` | 展示編號 `demo-real-NN`、**整分鐘**的開始時間、`time_precision`、`deidentified`、`alignment` | 重寫（原檔不公開） |

**不公開：** 原 ZIP 檔名、原始 metadata（session id、裝置起訖資訊、韌體、備註、CNN 設定與檢查點雜湊）、`session.json`、`integrated.csv`、`events.csv`、序列埠原文（`*_serial_raw.jsonl`）、`cnn_predictions.json`、影片、任何自由文字，以及 `data-private/` 內所有分析報告與品質標籤。

## 為什麼警示結果會與先前 CLI 回測一致

展示 ZIP 由「網頁本機匯入用的同一組解析器」讀取，再由同一個 `evaluateRun`（Warning Rules V0.1，`app/replay/rules.mjs` 未修改）計算。三個資料檔與原始檔位元組相同，所以序列、分段、baseline、警示都是由同樣的輸入算出。
`scripts/check-real-demo.mjs` 在本機逐項比對（序列逐點、分段、基線、每次判定、警示清單、資料品質，以及先前 CLI 輸出 `runs.csv`／`strokes.csv` 的所有數值欄位），目前 867 格、0 不一致；它也做過「改一個 Roll 數值就會被抓到」的變異測試。

唯一的程式變更（additive）：`parseMetadata` 多讀 `alignment`；當沒有 `session.json`、metadata 宣告兩通道共用瀏覽器接收時間、且兩通道的時間基準確實相同時，對齊說明顯示「共用瀏覽器接收時間軸（metadata 宣告；不是硬體同步）」，而不是「不同板端時鐘」。這只影響說明文字，不影響任何規則計算。

## 流程（每一步都在本機；沒有任何一步會自動公開）

```bash
# 1. 由 data-private/ 產生「候選」資料與待公開清單（寫在 data-private/public-candidate/，已被 .gitignore 排除）
node scripts/build-real-demo.mjs

# 2. 與原始資料、先前 CLI 回測逐項核對（報告寫在私有資料夾）
node scripts/check-real-demo.mjs

# 3. 本機預覽（只綁 127.0.0.1；候選資料以 /data/real-demo/ 提供，catalog 狀態顯示為「本機預覽：尚未公開」）
node scripts/serve.mjs --root app --port 8080 --candidate data-private/public-candidate/real-demo
#    → http://127.0.0.1:8080/results/index.html

# 4. 閱讀 data-private/public-candidate/_review/publish-list.md，取得團隊與受測者同意

# 5. 只有在同意之後：複製進 app/（不 commit、不 push）
node scripts/publish-real-demo.mjs --consent-confirmed "<誰、何時、確認了什麼>"

# 6. 檢查、commit、push（push 到 main 會觸發 GitHub Pages 部署）
node scripts/check-public-demo.mjs
```

`publish-real-demo.mjs` 會拒絕：沒有同意確認文字、稽核未通過、沒有（或過期的）一致性報告。成功後寫入 `APPROVAL.json`（確認文字、時間、各檔 SHA-256）。

## 守門

- `scripts/check-public-demo.mjs`：未核准時只允許空 catalog；核准後要求 `APPROVAL.json`、各 ZIP 與核准紀錄／catalog 的 SHA-256 相同、每個 ZIP 再跑一次白名單稽核、不得有其他檔案；`app/` 內不得有 SYNTHETIC／展示 ZIP 以外的 ZIP。GitHub Pages 工作流程部署前會先執行它。
- 白名單稽核（`scripts/lib/real-demo.mjs`）：檔名、欄位標頭、每個儲存格的形狀；任何文字、路徑、電子郵件、序列埠名稱、MAC／UUID／長十六進位字串都會被拒絕。
- 頁面載入時核對每個 ZIP 的 SHA-256 與大小；不符就拒絕載入。

## 頁面行為

- 範例選單（`#rs-example`）：真實範例（單筆或全部）與合成示範；真實範例與合成範例可並存、用日期／測量選單切換。
- 已核准時，開啟頁面會直接載入預設範例（`--default-id`，預設 `demo-real-04`）；網址加 `?example=none` 可關閉自動載入。
- 真實範例標示 `REAL EXPERIMENT` ＋ `去識別化展示資料`；開始時間只顯示到分鐘。
- 原本的「合成示範」按鈕與「本機匯入 ZIP」完全保留，不受影響。

## 風險與限制（請一併評估後再同意）

- EMG／IMU 時間序列本身是人體量測資料；去除姓名與裝置資訊後，仍可能被熟識的人從日期時間與動作特徵辨認。
- 公開後無法保證他人沒有下載；撤回只能移除檔案，Git 歷史需另外改寫。
- 頁面仍然聲明：分段是提示標記（預定指令時間），不是觀察到的動作；Roll 軸向未確認，不解讀為人體後仰角度；沒有人工標註，不計算準確率、靈敏度或特異度，也不以警示比例判斷門檻好壞。
