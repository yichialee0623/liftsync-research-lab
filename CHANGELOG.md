# Changelog

格式參考 Keep a Changelog；版本依 Phase 1 路線（v0.1 為教學入口，完整模擬器為 v0.2）。

## [0.1.0] — 2026-12-07 · Phase 2

### Added
- 首頁：LiftSync Data Lab／Sensor Analytics & Engineering Validation、版本、研究用途、10 個模組卡片（可用／開發中）、版本路線、資料界線。
- **01 EMG 基礎教學**：ADC counts／baseline／difference／MAV／RMS 公式與單位；取樣、輸出、畫面頻率對照；5 個固定合成波形（靜止、出力、正負互抵、近端點、缺樣）與可調窗長的窗摘要（[start,end)、partial、覆蓋率、近端點計數）；「窗 RMS 平均」與「整段原始點 RMS」對照；小型數列計算器（均值、中位數、樣本標準差 ddof=1、IQR〔R-7 線性插值，`linear_r7_v1`〕、MAV、RMS，含計算過程、缺值政策、輸入語意切換）；CSV／JSON 匯出。
- **03 IMU 基礎教學**：加速度／角速度／pitch／roll／yaw 說明；互動姿態線框（含「只改 yaw，加速度不變」）；零點校正（原值不覆蓋、`zero_id`）；角速度積分漂移；三欄／九欄解析器；單腕 IMU 等效姿態示意（裝置姿態 vs 關節角 vs 軀幹角）。
- 02、04、05、06、07、08、09、10：導覽與待開發說明頁（明示版本與前置條件，無任何功能）。
- 純函式分析層（`app/analysis/`）、有種子的固定合成範例與生成器、來源標記（`source_kind`／`export_permission`）、CSV 公式注入防護。
- 零依賴靜態伺服器（支援 base path）、上游完整性驗證、一鍵驗證、雜湊清單與可攜發佈腳本。
- 測試：數學／契約／靜態單元測試；Playwright 端到端（根路徑與子路徑、360／390／768／1440 px、鍵盤、下載、截圖）。

### Notes
- 範圍僅限 V0.1。未實作 v0.2–v1.0 功能；未載入任何真實人體資料；未推送、未建立 PR、未部署。
- IMU 座標為教學慣例，尚未對上游韌體驗證。
