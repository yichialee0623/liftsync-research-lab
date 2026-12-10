// 訓練成果回放頁（V0.4）的資料層（純函式；不碰 DOM／fetch）。
// 不含任何規則數學：警示判定全部來自 replay/report.evaluateRun（Warning Rules V0.1，與「歷史數據回放」頁同一條管線）；
// 這裡只負責把「某一時刻」的原始量測值、動作階段與警示狀態整理成畫面要顯示的欄位。
import { evaluateRun, alertList } from '../replay/report.mjs';
import { viewSeries, runDuration, liveAt, sampleAt, gapThresholdOf, stepAlert, stepStroke, clamp } from '../replay/playback.mjs';
import { suggestRoleMap } from '../replay/segments.mjs';
import { nominalDt, SPEC_PARAMS, RULES_VERSION } from '../replay/rules.mjs';

export const RESULTS_VERSION = 'results-0.4.0';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
export { alertList, stepAlert, stepStroke, clamp, RULES_VERSION, SPEC_PARAMS };

/** 警示狀態 → 顏色與文字。綠＝未觸發；黃＝EMG 活動差異提醒；紅＝IMU 角度偏移；紅（雙標記）＝兩項同時；灰＝資料不足；outside＝不在動作區段。 */
export const STATE = Object.freeze({
  none: { code: 'none', tone: 'green', mark: '○', zh: '未觸發警示' },
  emg_weak: { code: 'emg_weak', tone: 'yellow', mark: '◆', zh: 'EMG 活動差異提醒' },
  imu_alert: { code: 'imu_alert', tone: 'red', mark: '▲', zh: 'IMU 角度偏移提醒' },
  both: { code: 'both', tone: 'red-double', mark: '▲◆', zh: '雙項警示（IMU 角度偏移＋EMG 活動差異）' },
  insufficient: { code: 'insufficient', tone: 'gray', mark: '？', zh: '資料不足' },
  outside: { code: 'outside', tone: 'idle', mark: '·', zh: '不在動作區段（無逐次判定）' },
});

/** 由已解析的一次測量（analyzeArchive 的 m）建立回放用物件。opts 與「歷史數據回放」頁相同（預設）。 */
export function prepareRun(m, opts = null) {
  const o = opts ?? { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) };
  const run = evaluateRun(m, o);
  const series = viewSeries(m, run);
  const d = (run.axis.imu_offset_s ?? 0) - (m.axis.imu_offset_s ?? 0);
  const sh = s => (s && d ? { ...s, t: s.t.map(t => (isNum(t) ? t + d : null)) } : s ?? null);
  const S = m.series;
  const extra = { mav: S.mav, adc: S.emg_adc, ebase: S.emg_baseline, diff: S.difference, rmin: S.raw_min, rmax: S.raw_max, le10: S.count_le10, ge1000: S.count_ge1000,
    ax: sh(S.ax), ay: sh(S.ay), az: sh(S.az), gx: sh(S.gx), gy: sh(S.gy), gz: sh(S.gz) };
  const dur = runDuration(series, run);
  const label = [run.date, run.measured_at ? run.measured_at.slice(0, 5) : null].filter(Boolean).join(' ') || run.name;
  const pr = { id: m.id, m, opts: o, run, series, extra, dur: Math.max(1, dur), label, date: run.date, time: run.measured_at ? run.measured_at.slice(0, 5) : null, synthetic: !!m.synthetic,
    source: m.synthetic ? 'SYNTHETIC' : 'REAL EXPERIMENT', alerts: alertList(run) };
  pr.strokes = (run.result.strokes ?? []).map(s => ({ index: s.index, id: s.id, start: s.action.start, end: s.action.end, rest: s.rest, final: s.final, state: STATE[s.final] ?? STATE.insufficient, emg: s.emg, imu: s.imu }));
  pr.rates = { emg: nominalDt(series.rms ?? { t: [], v: [] }), imu: nominalDt(series.roll ?? { t: [], v: [] }) };
  pr.quality = qualityOf(pr);
  pr.summary = summaryOf(pr);
  return pr;
}

/** 整次測量的警示摘要（只計數；不評分）。 */
export function summaryOf(pr) {
  const r = pr.run.result, c = k => pr.strokes.filter(s => s.final === k).length;
  const n = pr.strokes.length;
  const imuState = r.imu.status;
  const overall = !n ? 'insufficient' : c('both') ? 'both' : c('imu_alert') ? 'imu_alert' : c('emg_weak') ? 'emg_weak' : c('insufficient') === n ? 'insufficient' : 'none';
  return { n_strokes: n, none: c('none'), imu_alert: c('imu_alert'), emg_weak: c('emg_weak'), both: c('both'), insufficient: c('insufficient'), imu_episodes: r.imu.alert_count ?? 0, imu_transient: r.imu.transient_count ?? 0, imu_status: imuState, overall, state: STATE[overall] };
}

/** 資料品質狀態：EMG／IMU 各自有效性、Roll baseline、分段來源、時間基準。 */
export function qualityOf(pr) {
  const v = pr.m.validity, items = [];
  const zh = { valid: '有效', valid_with_warnings: '有效（有警告）', invalid: '無效', missing: '無此通道' };
  for (const [k, name] of [['emg', 'EMG'], ['imu', 'IMU']]) { const x = v[k]; items.push({ key: k, name, status: x.status, zh: zh[x.status] ?? x.status, level: x.status === 'valid' ? 'ok' : x.status === 'valid_with_warnings' ? 'warn' : 'bad', reasons: (x.reasons ?? []).map(r => r.zh) }); }
  const bl = pr.run.result.imu.baseline;
  items.push({ key: 'baseline', name: 'Roll baseline', status: bl?.status ?? 'unavailable', zh: bl?.status === 'ok' ? `${bl.value.toFixed(1)}°` : '無法建立', level: bl?.status === 'ok' ? 'ok' : 'bad', reasons: bl?.status === 'ok' ? [] : [bl?.reason_zh ?? '沒有可用的初始靜止視窗'] });
  const seg = pr.run.segmentation;
  items.push({ key: 'segmentation', name: '動作分段', status: seg.source, zh: { markers: '依 Session 標記（提示時程）', annotation: '依人工標註', manual: '依人工指定', template: '70 秒模板（未核對）' }[seg.source] ?? String(seg.source), level: seg.source === 'template' ? 'warn' : 'ok', reasons: seg.notes ?? [] });
  const sync = pr.run.axis?.sync_zh ?? pr.m.axis?.sync_zh ?? null;
  items.push({ key: 'axis', name: 'EMG／IMU 時間軸', status: pr.run.axis?.sync ?? 'unknown', zh: sync ?? '未知', level: 'note', reasons: ['EMG 與 IMU 是兩條獨立序列，時間差不是硬體同步（此項為固定說明，不計入資料品質等級）'] });
  const level = items.some(i => i.level === 'bad') ? 'bad' : items.some(i => i.level === 'warn') ? 'warn' : 'ok';
  const exclusions = pr.run.exclusions ?? [];
  return { level, items, exclusions, zh: { ok: '資料品質：正常', warn: '資料品質：有警告（請看說明）', bad: '資料品質：有缺漏，部分判定資料不足' }[level] };
}

/** t 時刻的畫面讀值。缺值或資料中斷一律 null（不內插、不補 0）。 */
export function readoutAt(pr, t) {
  const L = liveAt(pr.run, pr.series, t);
  const g = k => { const s = pr.extra[k]; return s ? (sampleAt(s, t, gapThresholdOf(s))?.v ?? null) : null; };
  const stroke = L.phase.stroke ? pr.strokes.find(s => s.index === L.phase.stroke) : null;
  const live = pr.run.result.imu.episodes.find(e => e.triggered && t >= e.t_from && t <= e.t_to) ?? null;
  const r = pr.run.result.strokes.find(s => s.index === L.phase.stroke) ?? null;
  let state;
  if (!stroke) state = STATE.outside; else state = stroke.state;
  return { ...L, mav: g('mav'), adc: g('adc'), ebase: g('ebase'), diff: g('diff'), rmin: g('rmin'), rmax: g('rmax'), le10: g('le10'), ge1000: g('ge1000'),
    imu: { ax: g('ax'), ay: g('ay'), az: g('az'), gx: g('gx'), gy: g('gy'), gz: g('gz') },
    live_imu_alert: live ? { id: live.id, direction: live.direction, from: live.t_from, to: live.t_to } : null,
    state, stroke_detail: r ? { index: r.index, emg_status: r.emg.status, imu_status: r.imu.status, final: r.final, active_median: r.emg.active_median, rest_median: r.emg.rest_median, rest_p95: r.emg.rest_p95, ratio: r.emg.ratio, ratio_reason: r.emg.ratio_reason ?? null, margin: r.emg.margin ?? null,
      max_abs_delta: r.imu.max_abs_delta, peak_delta: r.imu.peak_delta, exceed_s: r.imu.exceed_duration_s, emg_explain: r.emg.explain_zh ?? null, reasons: [...(r.emg.reasons ?? []), ...(r.imu.reasons ?? [])].map(x => x.zh) } : null };
}

/** 一次測量中，t 時刻之後（或之前）的第 n 個警示跳轉目標；沒有時回傳 null。 */
export const nextAlert = (pr, t, dir) => stepAlert(pr.alerts, t, dir);

/** 日期 → 該日測量（依時間排序）。用於日期／回合選單。 */
export function groupByDate(runs) {
  const m = new Map();
  for (const r of runs) { const d = r.date ?? '日期不明'; if (!m.has(d)) m.set(d, []); m.get(d).push(r); }
  for (const v of m.values()) v.sort((a, b) => String(a.time ?? '~').localeCompare(String(b.time ?? '~')) || a.id.localeCompare(b.id));
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

export const fmtClock = t => { if (!isNum(t)) return '—'; const m = Math.floor(t / 60), s = t - m * 60; return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`; };
