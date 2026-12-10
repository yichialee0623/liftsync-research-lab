// 影片 ↔ 感測資料時間映射（純函式）。
//   video_t = offset + scale · data_t        （與上游標註工具 mapping/toVideo 相同的定義；scale 預設 1）
// 原則：沒有可靠的時間對應時，一律標示「未同步」；使用者設定的偏移只代表「人工設定、未驗證」，
// 絕不顯示為「精確同步」。LED 三閃校正只提供「感測資料端」的錨點時間，影片端仍需人工在畫面上找出對應閃光。
export const SYNC_STATUS = Object.freeze({ unsynced: 'unsynced', manual_offset: 'manual_offset', anchor_1: 'anchor_1', anchor_2: 'anchor_2', annotation_confirmed: 'annotation_confirmed' });
export const SYNC_ZH = Object.freeze({
  unsynced: '未同步（沒有可靠的時間對應；影片只是並排播放，不代表同一時刻）',
  manual_offset: '人工設定偏移（未驗證）',
  anchor_1: '單一錨點校正（人工對齊一個事件；未驗證其餘時間）',
  anchor_2: '兩錨點校正（人工對齊兩個事件；中間為線性內插，未驗證）',
  annotation_confirmed: '沿用標註專案中人工確認的映射（來自上游標註工具；本工具未重新驗證）',
});
export const SCALE_RANGE = Object.freeze([0.9, 1.1]);
export const DRIFT_TOLERANCE_S = 0.25; // 播放中影片時間與預期相差超過此值才校正（避免每個畫面都 seek）
const isNum = v => typeof v === 'number' && Number.isFinite(v);

export const unsynced = () => ({ status: SYNC_STATUS.unsynced, offset: 0, scale: 1, anchors: [], note: null });

export function manualOffset(offsetS) {
  if (!isNum(offsetS) || Math.abs(offsetS) > 3600) throw new Error('偏移必須是 ±3600 秒內的數字。');
  return { status: offsetS === 0 ? SYNC_STATUS.unsynced : SYNC_STATUS.manual_offset, offset: offsetS, scale: 1, anchors: [], note: null };
}
/** 單錨點：資料時間 a 對應影片時間 v。 */
export function fromAnchor(a, v) {
  if (!isNum(a) || !isNum(v) || v < 0) throw new Error('錨點需為數字，影片時間不可為負。');
  return { status: SYNC_STATUS.anchor_1, offset: v - a, scale: 1, anchors: [{ data_t: a, video_t: v }], note: null };
}
/** 雙錨點：(a→v) 與 (b→w)；scale 必須在 0.9–1.1。 */
export function fromTwoAnchors(a, v, b, w) {
  if (![a, v, b, w].every(isNum) || v < 0 || w < 0) throw new Error('錨點需為數字，影片時間不可為負。');
  if (b <= a || w <= v) throw new Error('第二錨點必須晚於第一錨點。');
  const scale = (w - v) / (b - a);
  if (scale < SCALE_RANGE[0] || scale > SCALE_RANGE[1]) throw new Error(`比例 ${scale.toFixed(4)} 超出 ${SCALE_RANGE[0]}～${SCALE_RANGE[1]}，請檢查同步點。`);
  return { status: SYNC_STATUS.anchor_2, offset: v - scale * a, scale, anchors: [{ data_t: a, video_t: v }, { data_t: b, video_t: w }], note: null };
}
/** 標註專案已確認的映射（confirmed:true、有限且 scale>0）。 */
export function fromAnnotationSync(sync) {
  if (!sync?.confirmed || !isNum(sync.offset) || !isNum(sync.scale) || sync.scale <= 0) return null;
  return { status: SYNC_STATUS.annotation_confirmed, offset: sync.offset, scale: sync.scale, anchors: [], note: sync.method ?? null };
}
export const toVideo = (map, t) => map.offset + map.scale * t;
export const toSensor = (map, t) => (t - map.offset) / map.scale;

/** 顯示用說明。precise 永遠為 false：本工具不宣稱精確同步。 */
export function syncLabel(map) {
  const base = SYNC_ZH[map.status];
  const detail = map.status === SYNC_STATUS.unsynced ? '' : `（video_t = ${map.offset >= 0 ? '' : '−'}${Math.abs(map.offset).toFixed(3)} + ${map.scale.toFixed(5)} × data_t）`;
  return { status: map.status, zh: base + detail, precise: false, warn: true };
}

/** 影片目前時間是否需要校正：播放中只在漂移超過容許值時 seek。 */
export function needsSeek(videoCurrent, expected, tol = DRIFT_TOLERANCE_S) { return !isNum(videoCurrent) || !isNum(expected) || Math.abs(videoCurrent - expected) > tol; }

/** 資料時間 t 在影片中的可用性：影片時間落在 [0, duration] 才可顯示。 */
export function videoAvailability(map, t, videoDuration) {
  const v = toVideo(map, t);
  if (!isNum(videoDuration)) return { video_t: v, available: v >= 0, reason: v < 0 ? 'before_video_start' : null };
  if (v < 0) return { video_t: v, available: false, reason: 'before_video_start', zh: '此時刻早於影片開頭' };
  if (v > videoDuration) return { video_t: v, available: false, reason: 'after_video_end', zh: '此時刻晚於影片結尾' };
  return { video_t: v, available: true, reason: null };
}

/**
 * LED 三閃在「感測資料時間軸」上的時刻（第一個亮起事件）。需要把板端 device_ms 換到資料時間：
 * data_t = (device_ms − device_origin_ms) / 1000，device_origin_ms 為該資料時間軸 t=0 對應的 device_ms。
 * 結果只是感測端錨點；影片端的閃光時刻仍須人工在畫面上確認後輸入 fromAnchor/fromTwoAnchors。
 */
export function ledSensorTimes(ledGroupsSummary, deviceOriginMs) {
  if (!isNum(deviceOriginMs)) return { ok: false, zh: '資料沒有 device_ms 時間原點，無法把 LED 事件換算到資料時間軸', anchors: [] };
  const complete = (ledGroupsSummary?.groups ?? []).filter(g => g.complete);
  return { ok: complete.length > 0, anchors: complete.map(g => ({ group: g.index, data_t: (g.first_rising_device_ms - deviceOriginMs) / 1000 })), zh: complete.length ? null : '沒有完整的三閃群組（每組 6 個事件，亮滅交替）' };
}
