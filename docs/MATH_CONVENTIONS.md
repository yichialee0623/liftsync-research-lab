# 數學與資料約定（V0.1）

實作位置：`app/analysis/stats.mjs`、`emg.mjs`、`imu.mjs`、`parse-series.mjs`。對應 Phase 1 驗收 S01。

## 輸入語意
| 模式 | 輸入是什麼 | 平均／中位數／標準差／IQR | MAV／RMS |
|---|---|---|---|
| `relative`（預設） | 已相對基準的 x_i | 對輸入值 | 直接對輸入值 |
| `adc` | 原始 ADC counts | 對輸入值（ADC counts） | 對 x_i = 輸入 − baseline；**baseline 缺少 → 不可得（不預設 0）** |

## 公式
- mean = Σv / n；median：n 為偶數取中間兩數平均。
- **樣本標準差**：√(Σ(v−mean)² / (n−1))，`ddof = 1`。n<2 → 不可得。
- **分位數**：線性插值（R-7）。h=(n−1)p，q = s[⌊h⌋] + (h−⌊h⌋)·(s[⌈h⌉]−s[⌊h⌋])；等同 NumPy `linear`、Excel `QUARTILE.INC`。版次字串 `linear_r7_v1`。
- **IQR** = Q3 − Q1（同一插值法）。n<2 → 不可得（單點沒有離散度）。
- **MAV** = mean(|x_i|)；**RMS** = √mean(x_i²)；單位 ADC counts。恆有 RMS ≥ MAV。
- **difference** = mean(x_i)，帶符號，正負會互抵。
- 數值穩定：RMS 與標準差先以最大絕對值縮放，避免平方溢位；結果非有限 → 不可得（`non_finite_result`）。

## 缺值與不可得
- 缺值 = `null`／`NaN`／非有限數；**不補 0**，只對有效值計算，回報 `n_total / n_valid / n_missing`。
- 輸入文字：空欄位（逗號之間）與 `NA、N/A、null、none、missing、-、—、缺` 為缺值；`0` 就是 0。非十進位數字（`Infinity`、`0x10`、`1,000` 等）回報位置，不猜測。
- 無法計算 → `{value: null, reason}`，UI 顯示「—」與原因；不顯示 0，也不顯示 NaN。

## Window（`emg.mjs`）
- 區間 `[start, end)`，單位 sample index；步進預設 = 窗長（不重疊）。
- 最後不足一窗保留為 `partial`，並記 `sample_count`、`expected_count`、`coverage`。
- 窗內缺值不補 0；整窗無有效值 → difference／MAV／RMS 不可得。
- 「各窗 RMS 的平均」與「整段原始點重算 RMS」是**不同統計量**；兩者並列顯示，板端摘要資料只能得到前者。
- `count_le10`（≤10）、`count_ge1000`（≥1000）是韌體的**工程警示設定**，不是品質判定標準。缺值不計入。

## 容差
- 單元測試以絕對容差 `1e-9` 比較浮點數；期望值由 Python `statistics`（`fmean`、`stdev`、`quantiles(method='inclusive')`）獨立計算後固定於測試中。
- 畫面顯示最多 8 位有效數字（窗表 6 位）；匯出 JSON 保留完整雙精度。

## IMU（`imu.mjs`）— 教學慣例，未對韌體驗證
- X 向前、Y 向左、Z 向上；靜止水平時 az≈+1 g；R = Rz(yaw)·Ry(pitch)·Rx(roll)（裝置→世界）。
- 靜止讀值 a = (−sin p, cos p·sin r, cos p·cos r)（g）；反推 p = atan2(−ax, √(ay²+az²))，r = atan2(ay, az)。**yaw 不出現** → 加速度計無法觀測 yaw。
- 零點：relative = raw − zero，原值保留，另記 `zero_id`；無零點 → `unknown`，相對值不可得。差值**不做 ±180° 環繞**。
- 角速度是速率（°/s）。Δθ = (rate + bias)·T；偏差造成漂移。
- 三欄 = `device_ms,pitch,roll`；九欄多 `ax_g,ay_g,az_g,gx_dps,gy_dps,gz_dps`。**兩者都沒有 yaw 欄位。** 三欄缺少的欄位是 `null`，不是 0。解析規則與上游基準 d8d2519 的 `IMUProtocol` 一致（欄數 3／9、全為有限數、device_ms 為非負整數、|pitch|、|roll| ≤ 720），但為獨立重寫，未引用上游程式碼。
- 單腕平面示意（教學簡化）：device_pitch = 肩屈曲 + 肘屈曲 − 軀幹前傾 − 90° + 安裝偏角。軀幹前傾與肩屈曲可互相抵銷 → 同一個 device pitch 對應無窮多種身體姿態。

## 匯出
- 合成資料：`source_kind=synthetic`、`export_permission=synthetic`、`contains_human_measurement=false`；檔名以 `SYNTHETIC_` 開頭。
- 使用者輸入：`source_kind=user_entered`、`export_permission=private`（來源未驗證）；檔名以 `USER_ENTERED_` 開頭。
- CSV：文字欄位以 `'` 前綴避免試算表公式注入（`= + - @ Tab CR` 開頭）；數值不處理；缺值為空欄；`\r\n` 換行。
- 匯出內容不含時間戳與主機資訊，以利重現比對。
