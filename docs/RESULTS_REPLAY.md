# 訓練成果回放（Training Results Replay · V0.4.0）

頁面：`results/index.html`（首頁第 4 個研究工具；歷史實驗數據驗證頁移到第 5 個）。

**目的：** 把歷史實驗（真實或合成）放進與 LiftSync 原站「訓練成果」頁相同的操作方式與版面，把原本的示意資料換成實際量測數據，並加上 Warning Rules V0.1。這不是新的分析報告頁；需要追溯到原始列號／時間戳時，用「歷史實驗數據驗證」頁（功能完整保留）。

## 版面（參考原站，樣式為本專案自寫）

| 區域 | 內容 |
|---|---|
| 頂部 | 日期選單、測量選單（時間取自每次實驗 `metadata.started_at`，Asia/Taipei）、資料來源徽章（`REAL EXPERIMENT`／`SYNTHETIC`）、規則版本、分段來源 |
| 警示摘要 | 整次測量的狀態與各狀態次數；警示時間按鈕（點選 → 底部時間軸跳到該時刻，與回放頁相同：警示起點前 0.3 s） |
| 左欄 | 背面人體肌群示意（自繪簡圖）＋感測器位置示意；裝置相對傾角（Pitch、Roll、Δ Roll）；時間與目前動作階段 |
| 中欄 | EMG RMS 時序圖（每次動作的 active_median、休息 rest_P95）；IMU Pitch／Roll 圖（Roll baseline、±20° 上下界、紅色超標區間：實線框＝正式警示、虛線框＝暫態）；IMU 九欄即時讀值；加速度圖；角速度圖。全部共用同一時間軸與游標，可點選或拖曳定位 |
| 右欄 | 目前 RMS、MAV、平均 ADC、基準值、基準差、原始最小／最大、低／高端計數；IMU 角度；資料品質；目前警示狀態；該次動作的 active_median／rest_median／rest_P95／active/rest ratio／EMG 與 IMU 判定 |
| 底部（固定） | 播放／暫停、時間軸拖曳、速度（0.25–4×）、上一個／下一個警示、每次划船區段（點選跳到該次動作；依判定上色） |
| 影片（選用） | 選擇本機影片、手動偏移與微調、與資料時間同步播放；同步狀態一律「人工設定、未驗證」 |

加速度、角速度、baseline、raw_min／max 等欄位只有在原始檔案實際存在時才顯示（舊版三欄 IMU 檔沒有就明說，不畫假資料）。

## 警示狀態顏色

| 顏色 | 意義（V0.1 綜合判定，與回放頁相同） |
|---|---|
| 綠 ○ | 未觸發警示（不代表姿勢正確） |
| 黃 ◆ | EMG 活動差異提醒：動作 RMS 中位數 ≤ 休息 P95（不代表肌肉沒有出力） |
| 紅 ▲ | IMU 角度偏移：Roll 相對 baseline 超過 ±20° 並持續 ≥ 0.3 s |
| 紅（雙重框）▲◆ | 兩項同時成立 |
| 灰 ？ | 資料不足（缺 IMU／缺 RMS／缺 baseline／樣本不足），**不會顯示成綠色** |

顏色之外一律有符號與文字。

## 重用與不重寫

- ZIP／資料解析：`replay/zip.mjs`、`replay/sources.mjs`（只**新增**額外序列：EMG baseline、raw_min／max、count_*、加速度、角速度；不影響任何規則）
- 警示：`replay/report.evaluateRun`（Warning Rules V0.1，`rules.mjs` 未修改）→ 與「歷史數據回放」頁**同一條管線**；單元測試逐項比對兩者輸出完全相同
- 回放狀態、跳轉：`replay/playback.mjs`；影片同步：`replay/sync.mjs`；圖表：`replay/charts-svg.mjs`
- 新增：`results/model.mjs`（純函式：讀值、狀態、品質、分組）、`results/charts.mjs`（純函式圖表）、`results/view.mjs`／`main.mjs`（DOM）、`styles/results.css`

## 真實資料

公開網站與發佈包只含合成示範。使用真實資料的方式：

1. **在瀏覽器選取 ZIP**（可一次選多個，不上傳、不保存）；或
2. 本機以 `node scripts/serve.mjs --root app --private data-private` 啟動，開啟 `…/results/index.html?real=1`，按「載入本機真實範例」（逐檔重新計算 SHA-256，不一致即拒絕）。

日期與時間以每個 ZIP 內 `metadata.started_at` 為準；選單只列出實際匯入的測量，不合併、不編造。

## 限制
- 人體示意圖是本專案自繪的簡圖，不是解剖圖，紅色不是各肌肉的即時量測值；實際貼片位置以實驗紀錄為準。
- Roll 為裝置相對角度；軸向未確認前不得解讀為人體後仰角度。
- EMG 與 IMU 為兩條獨立序列，時間差**不是硬體同步**。
- 動作分段來自 Session 標記（提示時程），不是觀察到的動作。
- 沒有影片人工標註時，不宣稱準確率、靈敏度、特異度，不判定最佳門檻。
