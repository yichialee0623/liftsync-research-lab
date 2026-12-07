// 資料來源 / 用途 / 匯出權限的列舉，對應 Phase 1 資料字典（source_kind、export_permission）。
// V0.1 只有兩類資料：合成固定範例（synthetic）與使用者在計算器輸入的數值（user_entered）。
// V0.1 不載入任何真實人體量測資料。
export const SOURCE_KIND = Object.freeze({
  SYNTHETIC: 'synthetic',            // 本專案以固定種子/公式產生，非任何人體量測
  USER_ENTERED: 'user_entered',      // 使用者在畫面手動輸入；來源與真實性未驗證
});
export const EXPORT_PERMISSION = Object.freeze({
  SYNTHETIC: 'synthetic',
  PRIVATE: 'private',
});
export const SYNTHETIC_NOTICE_ZH = '合成教學資料（SYNTHETIC）— 非人體量測，不可作為研究資料或動作標準。';
export const USER_ENTERED_NOTICE_ZH = '使用者輸入數值（USER-ENTERED）— 來源與真實性未驗證。';
export const APP_VERSION = '0.1.0';
export const SCHEMA_VERSION = 'liftsync-datalab-export-v0.1';

/** 產生所有匯出共用的來源標記區塊。 */
export function provenanceBlock(kind, extra = {}) {
  return {
    schema_version: SCHEMA_VERSION,
    app: 'LiftSync Data Lab',
    app_version: APP_VERSION,
    source_kind: kind,
    export_permission: kind === SOURCE_KIND.SYNTHETIC ? EXPORT_PERMISSION.SYNTHETIC : EXPORT_PERMISSION.PRIVATE,
    contains_human_measurement: false,
    notice: kind === SOURCE_KIND.SYNTHETIC ? SYNTHETIC_NOTICE_ZH : USER_ENTERED_NOTICE_ZH,
    ...extra,
  };
}
