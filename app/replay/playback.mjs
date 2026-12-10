// 回放狀態計算（純函式）：某一時刻的即時數值、動作階段、警示狀態，以及警示／動作間跳轉。
// 時間單位皆為「資料時間軸」秒。缺值或資料中斷時回傳 null，不內插、不補 0。
import { nominalDt } from './rules.mjs';
const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** 二分搜尋：t 為遞增（可含 null；回放用的序列已通過時間重置檢查者才保證遞增）時，最接近 x 的索引。 */
export function nearestIndex(ts, x) {
  let lo = 0, hi = ts.length - 1, best = -1;
  // 略過 null：以線性回退處理（序列中 null 極少）
  while (lo <= hi) { const mid = (lo + hi) >> 1; let k = mid; while (k <= hi && !isNum(ts[k])) k++; if (k > hi) { hi = mid - 1; continue; } if (ts[k] < x) lo = k + 1; else hi = mid - 1; }
  let a = lo; while (a < ts.length && !isNum(ts[a])) a++;
  let b = lo - 1; while (b >= 0 && !isNum(ts[b])) b--;
  const cands = [a, b].filter(i => i >= 0 && i < ts.length);
  for (const i of cands) if (best < 0 || Math.abs(ts[i] - x) < Math.abs(ts[best] - x)) best = i;
  return best;
}
/** 取 t 時刻最接近的有效樣本；距離超過 maxGap 視為資料中斷 → null。 */
export function sampleAt(series, t, maxGap) {
  if (!series) return null;
  const i = nearestIndex(series.t, t);
  if (i < 0 || !isNum(series.v[i])) return null;
  if (maxGap !== null && maxGap !== undefined && Math.abs(series.t[i] - t) > maxGap) return null;
  return { index: i, t: series.t[i], v: series.v[i], line: series.lines?.[i] ?? null };
}
export const gapThresholdOf = (series, factor = 3) => { const dt = series ? nominalDt(series) : null; return dt === null ? null : dt * factor; };

/** 動作階段：still（baseline 視窗）／action 第 n 次／rest 第 n 次／none。 */
export function phaseAt(seg, t) {
  const bw = seg?.baseline_window;
  for (const s of seg?.strokes ?? []) {
    if (t >= s.action.start && t < s.action.end) return { phase: 'action', stroke: s.index, zh: `第 ${s.index} 次動作` };
    if (s.rest && t >= s.rest.start && t < s.rest.end) return { phase: 'rest', stroke: s.index, zh: `第 ${s.index} 次休息` };
  }
  if (bw && t >= bw.start && t < bw.end) return { phase: 'baseline', stroke: null, zh: '初始靜止（Roll baseline 區間）' };
  return { phase: 'none', stroke: null, zh: '區間外' };
}

/** 即時值。series = {rms, roll, pitch}（已套用 IMU 偏移）。 */
export function liveAt(run, series, t) {
  const imu = run.result.imu;
  const gapR = gapThresholdOf(series.roll), gapE = gapThresholdOf(series.rms);
  const roll = sampleAt(series.roll, t, gapR), pitch = sampleAt(series.pitch, t, gapR), rms = sampleAt(series.rms, t, gapE);
  const base = imu.baseline?.status === 'ok' ? imu.baseline.value : null;
  const delta = roll && base !== null ? roll.v - base : null;
  const ph = phaseAt(run.segmentation, t);
  const inEpisode = (imu.episodes ?? []).find(e => e.triggered && t >= e.t_from && t <= e.t_to) ?? null;
  const stroke = ph.stroke ? run.result.strokes.find(s => s.index === ph.stroke) : null;
  let imuState;
  if (base === null) imuState = { code: 'no_baseline', zh: '無 Roll baseline，無法判斷' };
  else if (!roll) imuState = { code: 'no_data', zh: '此刻沒有 IMU 資料（中斷或超出範圍）' };
  else if (inEpisode) imuState = { code: 'alert', zh: `IMU 角度偏移提醒（${inEpisode.direction === 'positive' ? '+' : '−'}方向）` };
  else if (Math.abs(delta) > 20) imuState = { code: 'over_pending', zh: '已超過 ±20°，尚未持續 0.3 s（不構成提醒）' };
  else imuState = { code: 'not_in_alert', zh: '此刻不在觸發區段（不代表姿勢正確）' };
  return { t, phase: ph, roll: roll?.v ?? null, roll_line: roll?.line ?? null, pitch: pitch?.v ?? null, delta, baseline: base, rms: rms?.v ?? null, rms_line: rms?.line ?? null, imu_state: imuState, in_episode: inEpisode?.id ?? null,
    stroke: stroke ? { index: stroke.index, emg: stroke.emg.status, imu: stroke.imu.status, final: stroke.final, final_zh: stroke.final_label_zh, active_median: stroke.emg.active_median, rest_p95: stroke.emg.rest_p95, ratio: stroke.emg.ratio } : null };
}

/** 下一個／上一個警示（以起點時間；容許 0.05 s 以避免卡在目前警示上）。 */
/** 警示跳轉時間：警示起點前 JUMP_LEAD_S 秒（讓使用者看到觸發前的狀態）。 */
export const JUMP_LEAD_S = 0.3;
export const jumpTarget = a => Math.max(0, a.t - JUMP_LEAD_S);
/** 上／下一個警示的「跳轉目標」（以跳轉目標而非警示起點比較，否則跳到警示前 0.3 s 後再按下一個會停在原地）。 */
export function stepAlert(alerts, t, dir) {
  const ts = alerts.map(jumpTarget).sort((a, b) => a - b);
  if (dir > 0) return ts.find(x => x > t + 0.05) ?? null;
  return [...ts].reverse().find(x => x < t - 0.05) ?? null;
}
export function stepStroke(run, t, dir) {
  const ts = run.result.strokes.map(s => s.action.start).sort((a, b) => a - b);
  if (dir > 0) return ts.find(x => x > t + 0.05) ?? null;
  return [...ts].reverse().find(x => x < t - 0.05) ?? null;
}
export const clamp = (t, lo, hi) => Math.min(hi, Math.max(lo, t));

/** 套用 IMU 偏移後的檢視用序列（不修改測量資料）。 */
export function viewSeries(m, run) {
  const d = (run.axis.imu_offset_s ?? 0) - (m.axis.imu_offset_s ?? 0);
  const sh = s => (s && d ? { ...s, t: s.t.map(t => (isNum(t) ? t + d : null)) } : s);
  return { rms: m.series.rms, roll: sh(m.series.roll), pitch: sh(m.series.pitch) };
}
/** 資料時間軸總長（秒）。 */
export function runDuration(series, run) {
  const ends = [series.rms, series.roll].filter(Boolean).flatMap(s => s.t.filter(isNum));
  const segEnd = [...(run.segmentation.strokes ?? []).map(s => s.rest?.end ?? s.action.end)];
  return Math.max(0, ...ends, ...segEnd.filter(x => x <= Math.max(0, ...ends) + 5));
}
