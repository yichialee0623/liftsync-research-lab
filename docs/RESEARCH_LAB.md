# Research Lab V0.1：實驗資料檢查站與實驗分析頁

兩個工具都只讀取你在本機選取的檔案；檔案只在該分頁的記憶體中處理，不上傳、不寫入瀏覽器儲存空間。關閉分頁即消失。

## 研究狀態與資料來源標示
- 每個頁面頂部標示「研究用途 · 非醫療器材」與「研究狀態」。檢查站是**工程品質檢查**；分析頁是**探索性描述**。兩者都不是門檻、姿勢判定或分類效能。
- 每個檔案或回合都有**資料來源**標記：`synthetic`（合成）、`real_declared`（使用者宣告的真實量測，工具無法驗證）、`unknown`（預設）。內建範例與 `kind=demo` 的 Session 自動標為合成。
- 匯出檔名：全部合成 → `SYNTHETIC_` 前綴；其他 → `PRIVATE_` 前綴，JSON 內 `export_permission=private`。
- 用途標記：實驗、背景／對照、異常排查、用途未確認。

## 1. 實驗資料檢查站（`app/research/inspector/`）

### 支援格式（依標題列自動判斷）
| 代碼 | 說明 | 時間欄 → 時間基準 |
|---|---|---|
| `emg_legacy_4col` | 舊版 EMG 四欄 `time_ms,emg_adc,baseline,difference` | `time_ms` → 檔案相對時間 |
| `emg_features_usb_v1` | 新版 MAV/RMS 特徵 CSV（USB 記錄器 `emg_features.csv`） | `device_ms` → 板端時鐘 |
| `emg_features_session_v1` | Session 匯出的 `emg_features.csv`（`t` 在第一欄） | `t` → Session 共用接收時間 |
| `emg_samples_v1` | USB 記錄器 `samples.csv` | `device_ms` |
| `imu_raw_3col`／`imu_raw_9col` | IMU 原始行（無標題；3 欄或 9 欄） | 第 1 欄 `device_ms` → IMU 板端時鐘 |
| `imu_csv_session_v1` | Session 匯出的 `imu.csv` | `PC_receive_s` → Session 共用接收時間 |
| `session_json_v1` | LiftSync Session JSON（`rowcue_dual_v1`），含 EMG、IMU、標記 | `t` → Session 共用接收時間 |
| `markers_csv_v1` | Session 匯出的 `markers.csv` | `time_s` |

另有 `*_generic` 變體（欄位可辨識但標題順序不同）。**不支援並會說明原因**：integrated.csv、events.csv、metadata.json、上游標註專案 JSON、非 UTF-8、空檔；時間欄只寫 `time` 時不猜單位。

### 檢查項目（版次 `research-qc-0.1.0`）
狀態：通過、警示、不一致、**無法評估**（缺必要欄位，不等於通過）、資訊。每項顯示觸發條件、受影響列數／分母、問題所在時段（列號、檔案行號、秒數；最多 50 段）。

| 代碼 | 檢查 | 觸發條件（預設參數） |
|---|---|---|
| `emg.time_reset` | 時間重置／倒退 | device_ms[i] ≤ 前一個有效值（時間未嚴格遞增）；或 device_epoch 改變（裝置重新連線） |
| `emg.missing` | 缺值 | 必要欄（device_ms, emg_adc）或已存在的數值欄出現空白、NaN、非數值，或該列欄位數與標題不符 |
| `emg.seq_gap` | 漏序（序號缺口） | seq[i] − seq[i−1] > 1 為漏序（缺 seq 差−1 筆）；≤ 0 為序號重置 |
| `emg.time_gap` | 時間缺口／停更 | 相鄰時間差 > 3 × 中位數間隔（17 ms → 門檻 51 ms） |
| `emg.rail_raw` | 近端點（板端 32 讀值窗） | raw_min ≤ 10、raw_max ≥ 1000、count_le10 > 0 或 count_ge1000 > 0 |
| `emg.baseline_change` | 基準變化 | baseline 與第一個有效值不同（同一回合基準應固定；新格式由開機握手給定） |
| `dataset.channels` | 通道缺失 | Session JSON：EMG 或 IMU 陣列為空、或來源宣告 missing；單一通道檔：另一通道未提供（資訊） |
| `dataset.time_basis` | 時間基準 | 列出各通道時間欄與基準；不同檔案或不同板的時間軸不視為已同步 |
| `emg.rail_mean` | 近端點（平均 ADC） | emg_adc ≤ 10 或 ≥ 1000（ADC 0–1023） |
| `emg.difference_consistency` | 差值一致性 | \|difference − (emg_adc − baseline)\| > 0.000001 |
| `emg.mav_rms_consistency` | MAV／RMS 一致性 | mav_adc < 0、rms_adc < 0、rms_adc > 1023 或 mav_adc > rms_adc + 0.002（同一組數 MAV ≤ RMS） |
| `emg.constant_signal` | 常數訊號 | 所有有效 emg_adc 都相同（例如接地對照或未接電極） |
| `imu.angle_range` | 角度範圍 | \|pitch\| 或 \|roll\| > 720°（上游 IMUProtocol 視為無效） |
| `imu.missing` | 缺值 | 必要欄（device_ms, pitch, roll）或已存在的數值欄出現空白、NaN、非數值，或該列欄位數與標題不符 |
| `imu.time_gap` | 時間缺口／停更 | 相鄰時間差 > 3 × 中位數間隔（100 ms → 門檻 300 ms） |
| `imu.six_axis` | 六軸欄位 | 九欄格式應有 ax/ay/az (g) 與 gx/gy/gz (°/s) |
| `imu.seq_gap` | 漏序（序號缺口） | seq[i] − seq[i−1] > 1 為漏序（缺 seq 差−1 筆）；≤ 0 為序號重置 |
| `imu.zero_identity` | 零點身份 | zero_id 欄存在且有值；同回合內改變表示重新歸零 |
| `imu.time_reset` | 時間重置／倒退 | 第 1 欄[i] ≤ 前一個有效值（時間未嚴格遞增）；或 device_epoch 改變（裝置重新連線） |
| `dataset.synthetic_source` | 資料來源 | Session kind 為 demo／mixed_import，或來源宣告 simulated |
| `dataset.markers` | 標記來源 | 提示標記與人工觀察分開；類型不明者不升級為人工觀察 |

可調參數（頁面「檢查參數」）：近下端點 10、近上端點 1000（ADC）、時間缺口倍數 3、MAV ≤ RMS 容差 0.002、IMU 角度上限 720°。參數會記錄在報告中。

### 保留的原始資訊
檔名、位元組數、SHA-256、最後修改時間（瀏覽器提供時）、格式代碼、編碼與 BOM、換行、標題列、資料列數、每個通道的時間欄、單位、時間基準、是否以首列歸零及原始起點。

### 輸出
- 檢查報告 JSON（`liftsync-research-qc-report-v0.1`）：來源摘要、每項檢查與時段、參數、版本、來源 commit。**不含量測數值陣列。**
- 檢查結果 CSV（每列一項檢查，UTF-8 BOM，公式注入防護）。

## 2. 實驗分析頁（`app/research/analysis/`）

1. **回合**：一個回合 = 一次錄製。填名稱、**肌肉**、**配置**（貼點／裝置／負重等）、側別、來源、用途；加入 EMG 檔、IMU 檔、Session JSON 或 markers.csv。每回合最多一個 EMG 與一個 IMU 來源。
2. **時序圖**：EMG（RMS、MAV、|difference|、difference、平均 ADC，依格式可用者）與 IMU（pitch、roll、加速度、角速度）。底色＝人工觀察區間；頂部細條＝提示區間；虛線＝提示標記；黃／紅＝品質旗標時段。
3. **區間**：在圖上按住拖曳選取，或輸入秒數；類別為動作或休息。區間左閉右開 `[start, end)`。同一依據內不可重疊。
   - **人工觀察區間**（`manual_observation`）：你從訊號圖判斷的範圍，未經影片核對。
   - **提示時間區間**（`scheduled_cue`）：由 Session／markers 的提示標記或上游 70 秒協議模板（靜止 10 s → 5×〔動作 7 s＋休息 3 s〕→ 靜止 10 s）建立；只代表預定指令。
   - 兩者**分開保存、分開計算**，不互相轉換；來源不明的標記不會升級為人工觀察。
4. **描述統計**：逐區間（筆數、有效、排除、覆蓋率、平均、中位數、SD、IQR、最小、最大）與依類別（合併樣本、區間平均的平均及其 SD）、動作－休息差值與比值（比值只對幅度指標）。可排除被警示／不一致標記的列。
5. **比較**：只在「同肌肉＋同配置」組內比較；**不同肌肉一律分組**，組間不比較。組內格式或來源類別不同時提示。未填肌肉或配置、缺指標或無區間的回合列在「未納入比較」。
6. **匯出**：統計 CSV（所有回合 × 可用指標 × 兩種依據，分列保存）、分析設定 JSON（`liftsync-research-analysis-config-v0.1`，只含 SHA-256 與人工設定）、EMG／IMU／比較圖 SVG。
7. **還原**：一次選取設定 JSON 與資料檔，以 SHA-256 配對；缺少的檔案會列出。
8. **報告**：「產生分析報告」→「列印／另存 PDF」。列印時只輸出報告（A4）。報告含研究狀態、資料來源、每回合的檔案雜湊與時間基準、品質結論、圖、兩種區間表、描述統計、比較與限制。設定變更後報告會清除，需重新產生。

### 時間對齊
- Session JSON：EMG 與 IMU 共用瀏覽器接收時間（非硬體同步，延遲未校正）。
- 分檔 EMG 與 IMU：各自從首列歸零，**未同步**；可手動輸入 IMU 偏移（秒），標示為人工設定、未驗證。

### 統計約定
沿用 Data Lab `app/analysis/stats.mjs`：缺值為 null、不補 0；SD 為樣本標準差 ddof=1；IQR 為 R-7 線性插值（`linear_r7_v1`）。RMS／MAV 為板端 32 讀值窗值，區間平均是窗值平均，不是逐點重算；舊格式沒有 RMS／MAV，不從平均 ADC 推算；|difference| 不等於 MAV。

## 驗證資料
`app/data/synthetic/research/` 的 14 個檔案全部為合成，由 `scripts/make-research-fixtures.mjs` 呼叫上游匯出程式產生（種子固定、可重現，`manifest.json` 記錄雜湊與注入的故障）。**沒有任何真實人體量測或影片。** 已授權真實資料的驗證尚未進行。
