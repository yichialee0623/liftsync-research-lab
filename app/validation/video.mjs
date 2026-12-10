// 影片人工標註與「姿勢解讀是否已驗證」的狀態判斷（純函式）。
// 時間映射沿用 replay/sync.mjs（video_t = offset + scale × data_t）。本檔不新增任何同步演算法。
// 原則：沒有人工標註、或沒有「使用者已確認」的可靠時間對應時，一律不得宣稱姿勢解讀已驗證；
// 即使兩者都有，本頁也只提供「描述性重疊比對」，不計算準確率、靈敏度或特異度，更不宣稱「已驗證」。
import { SYNC_STATUS, toVideo } from '../replay/sync.mjs';
import { compareAlertsToLabels } from '../replay/segments.mjs';

const isNum = v => typeof v === 'number' && Number.isFinite(v);

export const POSTURE_LABELS = Object.freeze(['可接受', '軀幹擺動偏差', '其他偏差']);
export const ANNOTATION_HEADERS = ['source', 'experiment', 'id', 'label', 'data_start_s', 'data_end_s', 'video_start_s', 'video_end_s', 'sync_status', 'sync_confirmed', 'note'];

/** 建立一筆人工標註（資料時間軸秒）。 */
export function makeAnnotation({ id, start, end, label, note = '' }) {
  if (!isNum(start) || !isNum(end)) throw new Error('標註的開始與結束時間必須是數字。');
  if (!(end > start)) throw new Error('標註結束時間必須大於開始時間。');
  const lab = String(label ?? '').trim();
  if (!lab) throw new Error('請選擇或輸入姿勢標籤。');
  return { id: id ?? `A${Date.now()}`, start, end, label: lab, note: String(note ?? '').slice(0, 200), reviewed: true };
}

/**
 * 狀態：
 *   none        沒有人工標註
 *   unmapped    有標註，但沒有「使用者已確認」的可靠時間對應（只有人工偏移、或未確認）
 *   descriptive 有標註，且有錨點校正並由使用者確認 → 可做描述性重疊比對
 * can_claim_validated 永遠為 false。
 */
export function validationStatus({ annotations = [], sync, confirmed = false }) {
  const anchored = [SYNC_STATUS.anchor_1, SYNC_STATUS.anchor_2, SYNC_STATUS.annotation_confirmed].includes(sync?.status);
  const base = { can_claim_validated: false, n_annotations: annotations.length, anchored, confirmed: !!confirmed };
  if (!annotations.length) return { ...base, level: 'none', zh: '沒有人工標註：姿勢解讀「未驗證」。警示只是依感測器數值算出的工程旗標，不能說明姿勢好壞。' };
  if (!anchored || !confirmed) return { ...base, level: 'unmapped', zh: `有 ${annotations.length} 筆人工標註，但${!anchored ? '影片與資料之間只有人工偏移或尚未校正（未驗證的時間對應）' : '尚未勾選「我已核對時間對應」'}：姿勢解讀仍「未驗證」，不顯示警示與標註的重疊比對。` };
  return { ...base, level: 'descriptive', zh: `有 ${annotations.length} 筆人工標註與已確認的錨點時間對應：下方只提供「描述性」的警示／標註重疊比對。這不等於姿勢解讀已驗證，也不能據此計算準確率、靈敏度或特異度。` };
}

/** 標註 vs 正式警示（沿用 replay 的比對；只回報重疊，不評分）。 */
export function compareToAlerts(annotations, episodes) {
  return compareAlertsToLabels(episodes, annotations.map(a => ({ id: a.id, start: a.start, end: a.end, label: a.label, quality: null, reviewed: a.reviewed })));
}

export function annotationRows(annotations, { sync, confirmed, source, experiment }) {
  return annotations.map(a => ({ source, experiment, id: a.id, label: a.label, data_start_s: Number(a.start.toFixed(3)), data_end_s: Number(a.end.toFixed(3)),
    video_start_s: Number(toVideo(sync, a.start).toFixed(3)), video_end_s: Number(toVideo(sync, a.end).toFixed(3)), sync_status: sync.status, sync_confirmed: !!confirmed, note: a.note }));
}
