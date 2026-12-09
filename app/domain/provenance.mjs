// 資料來源 / 用途 / 匯出權限的列舉，對應 Phase 1 資料字典（source_kind、export_permission）。
// 教學模組（01、03）只有兩類資料：合成固定範例（synthetic）與使用者在計算器輸入的數值（user_entered）。
// Research Lab 的檢查站與分析頁讀取使用者在本機選取的檔案；檔案不上傳、不寫入伺服器或瀏覽器資料庫。
export const SOURCE_KIND = Object.freeze({
  SYNTHETIC: 'synthetic',            // 本專案以固定種子/公式產生，非任何人體量測
  USER_ENTERED: 'user_entered',      // 使用者在畫面手動輸入；來源與真實性未驗證
  REAL_DECLARED: 'real_declared',    // 使用者宣告為真實量測（未經本工具驗證）
  UNKNOWN: 'unknown',                // 來源不明
});
export const EXPORT_PERMISSION = Object.freeze({
  SYNTHETIC: 'synthetic',
  PRIVATE: 'private',
});
export const SYNTHETIC_NOTICE_ZH = '合成教學資料（SYNTHETIC）— 非人體量測，不可作為研究資料或動作標準。';
export const USER_ENTERED_NOTICE_ZH = '使用者輸入數值（USER-ENTERED）— 來源與真實性未驗證。';
export const LOCAL_FILE_NOTICE_ZH = '使用者本機選取的檔案衍生結果 — 預設 private；未經同意與去識別審核不得公開。';

export const APP_NAME = 'LiftSync Research Lab';
export const APP_VERSION = '0.1.0';
export const SCHEMA_VERSION = 'liftsync-research-lab-export-v0.1';

/** 本版的來源 commit（延續關係與上游參考）。 */
export const SOURCE_COMMITS = Object.freeze({
  datalab_base: { name: 'LiftSync Data Lab v0.1.0', commit: 'd8f58a2bd0bebed61873b690440cce0562d7a15a', note: 'Research Lab V0.1 由此延續（教學模組 01、03 與共用統計、圖表、匯出元件）' },
  upstream_pinned: { repo: 'janet20030402-hue/Muscle-Mentor', commit: 'd8d25190e1e2e69d2a576d924f7cc4c30dedfe2b', note: 'Data Lab 固定基準（唯讀）' },
  upstream_inspected: { repo: 'janet20030402-hue/Muscle-Mentor', commit: '6347c8f69e8a6c10dbc13fd198ef58c85255e232', date: '2026-12-08', note: '格式比對用的最新 main（唯讀）；serial.mjs、dual-core.mjs 與固定基準 blob 相同' },
});

/** 產生所有匯出共用的來源標記區塊。 */
export function provenanceBlock(kind, extra = {}) {
  const notice = kind === SOURCE_KIND.SYNTHETIC ? SYNTHETIC_NOTICE_ZH : kind === SOURCE_KIND.USER_ENTERED ? USER_ENTERED_NOTICE_ZH : LOCAL_FILE_NOTICE_ZH;
  return {
    schema_version: SCHEMA_VERSION,
    app: APP_NAME,
    app_version: APP_VERSION,
    source_kind: kind,
    export_permission: kind === SOURCE_KIND.SYNTHETIC ? EXPORT_PERMISSION.SYNTHETIC : EXPORT_PERMISSION.PRIVATE,
    contains_human_measurement: kind === SOURCE_KIND.REAL_DECLARED ? 'declared_by_user' : kind === SOURCE_KIND.UNKNOWN ? 'unknown' : false,
    notice,
    ...extra,
  };
}
