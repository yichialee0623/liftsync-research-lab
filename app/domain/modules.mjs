// 十個模組的登錄表（單一事實來源）。內容摘自 Phase 1 十模組規格。
// status: 'available'（已可用）| 'partial'（Research Lab V0.1 已提供部分功能，連到研究工具；其餘仍待開發）
//         | 'planned'（僅導覽與待開發說明，不含任何功能）
// 研究工具（tool）：inspector = 實驗資料檢查站；analysis = 實驗分析頁。
export const MODULES = Object.freeze([
  { id: '01', slug: '01-emg-basics', status: 'available', target: 'v0.1', short: 'EMG 基礎教學', en: 'EMG Basics',
    purpose: '閱讀 ADC、baseline、difference、MAV、RMS、原始波形與窗摘要；用小型已知序列計算並切換說明。',
    output: '顯示公式、單位與窗長。[1,-1] 的均值 0、MAV 1、RMS 1；沒有 RMS 的舊檔保留差值欄。' },
  { id: '02', slug: '02-emg-simulator', status: 'planned', target: 'v0.2', short: 'EMG 互動模擬器', en: 'EMG Simulator',
    purpose: '固定隨機種子，調整振幅、基準漂移、突波、缺樣與端點，顯示合成逐點值及窗摘要。',
    output: 'CSV／參數 JSON 可重現同一訊號；平滑與窗長變化顯示延遲；合成標籤保留；暫不模擬個人肌力。',
    needs: '無外部資料依賴；V0.1 之後的下一個版本。' },
  { id: '03', slug: '03-imu-basics', status: 'available', target: 'v0.1', short: 'IMU 基礎教學', en: 'IMU Basics',
    purpose: '解釋加速度 g、角速度 °/s、相對傾角與零點，用已知位置圖示解說軸方向。',
    output: '三欄舊檔可顯示傾角，缺六軸呈缺值；加速度保留重力說明；位置及座標設定可追查。' },
  { id: '04', slug: '04-imu-simulator', status: 'planned', target: 'v0.2', short: 'IMU 互動模擬器', en: 'IMU Simulator',
    purpose: '控制 pitch/roll、零點偏差、雜訊、掉包及時間漂移，以已知合成動作畫圖。',
    output: '對已知角度及時刻驗證值；歸零前後另存變換參數，零點不覆蓋原值；三維示意依設定姿態旋轉。',
    needs: '無外部資料依賴；V0.1 之後的下一個版本。' },
  { id: '05', slug: '05-joint-simulator', status: 'planned', target: 'v0.2', short: 'EMG＋IMU 聯合模擬器', en: 'Joint Simulator',
    purpose: '對已知共同時間軸加入兩路延遲與漂移，比較單路規則及聯合規則，調整人工錨點。',
    output: '顯示偏移、漂移、對齊後殘差與缺資料區段。合成 ground truth 可測假警報與漏報；真實資料僅在確認共同來源後評估。',
    needs: '依賴 02 與 04 的合成訊號。' },
  { id: '06', slug: '06-real-data-browser', status: 'partial', tool: 'inspector',
    done: 'Research Lab V0.1 檢查站：本機選檔、格式辨識、SHA-256、來源／時間基準／單位保留、未知格式回報具體欄位。',
    missing: '尚未提供：依日期／肌肉／用途篩選的資料索引、與 143 筆資產索引的雜湊比對、重複副本追查。', target: 'v0.3', short: '真實實驗數據瀏覽', en: 'Real-Data Browser',
    purpose: '依日期、肌肉、用途、韌體及品質篩選；使用者本機選檔，與索引 SHA-256 比對。',
    output: '呈現來源、重複副本、資料格式與回合摘要。索引檔與原始資料分開；未知格式回報具體欄位錯誤。',
    needs: '需要資料索引（143 筆資產／25 個回合）與經授權的本機資料；V0.1 不載入任何真實人體量測資料。' },
  { id: '07', slug: '07-quality-analysis', status: 'partial', tool: 'inspector',
    done: 'Research Lab V0.1 檢查站：缺值、時間重置、漏序、時間缺口、近端點、基準變化、通道缺失、差值與 MAV/RMS 一致性；逐段定位、可用占比；警示／不一致／無法評估分開顯示；參數有版次。',
    missing: '尚未提供：停更與重貼的進階判定、跨回合品質彙總、門檻設定檔管理。', target: 'v0.3', short: '訊號品質分析', en: 'Signal Quality',
    purpose: '檢查時間、序號、近端點、基準、缺值、停更、完整性；檢查門檻可配置且有版次。',
    output: '各旗標逐段定位、可用時間占比及排除原因。警示、不可分析和未評估分別顯示。',
    needs: '需要 06 的匯入層與品質旗標資料契約。' },
  { id: '08', slug: '08-statistics-features', status: 'partial', tool: 'analysis',
    done: 'Research Lab V0.1 分析頁：人工選取動作／休息區間（與提示時間分開保存）、依格式可得的描述統計、同肌肉同配置回合比較、CSV／JSON／SVG 匯出與可列印報告。',
    missing: '尚未提供：滑動窗特徵工程、窗重疊設定、兩路時序特徵、特徵定義檔匯出。', target: 'v0.3', short: '描述統計與特徵工程', en: 'Statistics & Features',
    purpose: '已選肌肉／動作下取窗與分層，分析均值、中位數、標準差、IQR、範圍、MAV／RMS 與兩路時序特徵。',
    output: '匯出特徵定義、樣本數、窗重疊、缺樣政策及來源。原始點 RMS、窗 RMS 平均值分欄；資料量不足或摘要檔無法計算的特徵拒算。',
    needs: '需要 06 的匯入層；V0.1 的 01 號模組已示範單一數列的同類計算。' },
  { id: '09', slug: '09-thresholds', status: 'planned', target: 'v0.4', short: '固定與個人化門檻', en: 'Fixed vs Personalised Thresholds',
    purpose: '同一肌肉／配置比較固定門檻、個人靜止基準及重貼校正，調整門檻並觀察候選區段。',
    output: '校正回合和測試回合分離，門檻只由訓練／校正推得。顯示召回、特異度、假警報、拒判和適用條件；無影片真值時只顯示候選與分布。',
    needs: '需要有影片對應的人工標註與獨立回合；目前尚無可核對的人工真值，不提供任何門檻或姿勢評分。' },
  { id: '10', slug: '10-model-comparison', status: 'planned', target: 'v0.5', short: '機器學習模型比較', en: 'Model Comparison',
    purpose: '固定 feature set、分組切分與 seed，比較規則、Logistic Regression、Random Forest，資料足夠後再加入 CNN。',
    output: '以 Session 或受試者分組，縮放及調參只用訓練。匯出切分 ID、混淆矩陣、每類召回、macro F1、拒判、模型及版本。缺標註先顯示無可訓練資料。',
    needs: '需要分組且已標註的資料；目前無可核對的人工真值，不宣稱任何分類效能。' },
]);

export const byId = id => MODULES.find(m => m.id === id) ?? null;
export const availableCount = () => MODULES.filter(m => m.status === 'available').length;
export const partialCount = () => MODULES.filter(m => m.status === 'partial').length;

/** Research Lab V0.1 研究工具（不屬於 10 個教學模組編號）。 */
export const TOOLS = Object.freeze([
  { id: 'inspector', version: 'V0.1', slug: 'research/inspector/index.html', short: '實驗資料檢查站', en: 'Data Inspector', status: 'available',
    purpose: '匯入舊版 EMG、新版 MAV/RMS、IMU 三欄／九欄與 LiftSync Session JSON；檢查缺值、時間重置、漏序、近端點、基準變化與通道缺失，列出觸發條件與問題時段。',
    output: '檢查報告 JSON／CSV（含檔案雜湊、時間基準、單位與參數版次）。缺少必要欄位時顯示「無法評估」。' },
  { id: 'analysis', version: 'V0.1', slug: 'research/analysis/index.html', short: '實驗分析頁', en: 'Experiment Analysis', status: 'available',
    purpose: '顯示 EMG 與 IMU 時序圖，人工選取動作與休息區間，計算該格式可得的描述統計，比較同肌肉、同配置的不同回合。',
    output: '統計 CSV、分析設定 JSON、圖表 SVG 與可列印成 PDF 的分析報告。人工觀察與提示時間分開保存。' },
  { id: 'replay', slug: 'replay/index.html', short: '歷史數據回放與警示分析', en: 'Historical Replay & Warning Analysis', status: 'available', version: 'V0.2',
    purpose: '匯入歷史實驗 ZIP，依日期與測量回放 EMG 與 IMU 時序，顯示每次划船的動作區段，並以 LiftSync Warning Rules V0.1（Roll ±20° 持續 0.3 s；EMG active 對 rest P95）標出警示時間；點選警示即可跳轉，影片可人工設定偏移後並排播放。',
    output: '各次測量警示統計 CSV／JSON、三張分析圖 SVG、資料品質與限制報告。同步狀態一律標示為人工設定、未驗證。' },
  { id: 'results', slug: 'results/index.html', short: '訓練成果回放', en: 'Training Results Replay', status: 'available', version: 'V0.4.1',
    purpose: '以 LiftSync 原站「訓練成果」頁的三欄版面回放歷史實驗：左側人體感測位置、裝置傾角與動作階段；中央 EMG RMS 與 IMU Pitch／Roll／加速度／角速度共用時間軸；右側即時數值、資料品質與目前警示狀態；底部播放控制與每次划船區段。依日期與測量時間（取自 metadata）選擇實驗，並套用 Warning Rules V0.1。',
    output: '警示時間清單（點選跳到該時刻）、每次動作的 active_median／rest_median／rest_P95／ratio、可選影片（人工偏移，一律標示未驗證）。公開網站只含合成示範，真實資料只在本機瀏覽器處理。' },
  { id: 'validation', slug: 'validation/index.html', short: '歷史實驗數據驗證', en: 'Historical Data Validation', status: 'available', version: 'V0.3.1',
    purpose: '把每個警示還原成實際量測數值：原始 Pitch／Roll、baseline 修正後的相對 Roll、超標區間（正式警示與暫態分開標示）、EMG RMS 動作 vs 休息的統計；可調角度門檻與持續時間即時重算，並點選任一時間點追溯到原始檔案名稱、列號與 serial_raw 封包。',
    output: '六次實驗並排比較（V0.1 與自訂參數並列）CSV／JSON／SVG、影片人工標註 CSV。沒有人工標註或可靠時間對應時，姿勢解讀一律標示「未驗證」。' },
]);
export const PHASE_ROADMAP = Object.freeze({ 'v0.1': '01、03 教學入口＋研究工具（檢查站、分析頁）', 'v0.2': '02、04、05 模擬器', 'v0.3': '06、07、08 真實資料', 'v0.4': '09 門檻', 'v0.5': '10 模型比較', 'v1.0': '研究版本整理' });
