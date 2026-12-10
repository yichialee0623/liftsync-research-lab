// Warning Rules Sandbox（V0.3 實驗規則）— 純函式；不含 DOM、不讀檔、不修改輸入。
//
// 這「不是」新的警示標準。Warning Rules V0.1（rules.mjs）保持不變，作為固定比較基準；
// 沙盒只是以「明確傳入的參數」呼叫 V0.1 引擎的同一組底層函式（evaluateRoll／evaluateEmgStroke），
// 觀察結果如何隨門檻變動。預設參數 = V0.1，且結果必須與 evaluateMeasurement 完全相同（測試保證）。
//
// 解讀限制（沒有影片人工標註或其他獨立標準答案）：
//   * 這裡只回報「警示比例會怎麼變」，不計算準確率、靈敏度、特異度，也不判定哪個門檻最好。
//   * 警示比例較低不代表門檻較好；比例較高也不代表較好。
//   * Roll 是裝置相對角度，在確認軸向與穿戴位置前，不是人體後仰角度。
//   * 休息區段排除轉場（trim）只是敏感度檢查：原始 V0.1 結果與排除後結果並列呈現，不取代；
//     訊號尖峰（spike）不會被刪除，只做描述性診斷。
import { RULE_PARAMS, SPEC_PARAMS, evaluateRoll, evaluateEmgStroke, nominalDt, combine, FINAL_STATUS_ZH } from './rules.mjs';
import { median, quantile } from '../analysis/stats.mjs';

export const SANDBOX_VERSION = 'sandbox-0.1.0';
export const SANDBOX_LABEL_ZH = '實驗規則（非 V0.1）';

export const IMU_THRESHOLDS_DEG = Object.freeze([10, 15, 20, 25, 30]);
export const IMU_MIN_DURATIONS_S = Object.freeze([0.1, 0.3, 0.5, 1.0]);
export const EMG_PERCENTILES = Object.freeze([50, 75, 90, 95]);
/** 休息區段轉場排除（只截掉休息區段開頭／結尾；0/0 = 原始 V0.1 區段）。 */
export const REST_TRIMS = Object.freeze([
  { id: 'none', head_s: 0, tail_s: 0, zh: '不排除（V0.1 原始休息區段）' },
  { id: 'head0.5', head_s: 0.5, tail_s: 0, zh: '排除休息開頭 0.5 s' },
  { id: 'head1.0', head_s: 1.0, tail_s: 0, zh: '排除休息開頭 1.0 s' },
  { id: 'head1.0_tail0.5', head_s: 1.0, tail_s: 0.5, zh: '排除休息開頭 1.0 s 與結尾 0.5 s' },
]);

/** V0.1 的四個規格參數 + 預設不排除轉場。由 SPEC_PARAMS 衍生，避免兩處定義不同步。 */
export const V01_SANDBOX_PARAMS = Object.freeze({
  roll_threshold_deg: SPEC_PARAMS.roll_threshold_deg,
  roll_min_duration_s: SPEC_PARAMS.roll_min_duration_s,
  emg_rest_percentile: SPEC_PARAMS.emg_rest_percentile,
  rest_head_trim_s: 0,
  rest_tail_trim_s: 0,
});
const RANGES = {
  roll_threshold_deg: [1, 90], roll_min_duration_s: [0, 10], emg_rest_percentile: [1, 99.9], rest_head_trim_s: [0, 2], rest_tail_trim_s: [0, 2],
};
const NAMES_ZH = { roll_threshold_deg: 'IMU 角度門檻（°）', roll_min_duration_s: '最短持續時間（s）', emg_rest_percentile: 'EMG 休息參考百分位', rest_head_trim_s: '排除休息開頭（s）', rest_tail_trim_s: '排除休息結尾（s）' };

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const EPS = 1e-9;

/** 驗證並補齊沙盒參數；無效值丟出錯誤（不默默修正）。 */
export function sandboxParams(over = {}) {
  const p = { ...V01_SANDBOX_PARAMS };
  for (const [k, v] of Object.entries(over ?? {})) {
    if (!(k in V01_SANDBOX_PARAMS)) throw new Error(`未知的沙盒參數 ${k}。`);
    if (!isNum(v)) throw new Error(`${NAMES_ZH[k]} 必須是有限數字。`);
    const [lo, hi] = RANGES[k];
    if (v < lo || v > hi) throw new Error(`${NAMES_ZH[k]} 需介於 ${lo} 與 ${hi}（收到 ${v}）。`);
    p[k] = v;
  }
  return p;
}
export const isV01 = params => Object.keys(V01_SANDBOX_PARAMS).every(k => Math.abs((params[k] ?? V01_SANDBOX_PARAMS[k]) - V01_SANDBOX_PARAMS[k]) < EPS);
export const changedFromV01 = params => Object.keys(V01_SANDBOX_PARAMS).filter(k => Math.abs((params[k] ?? V01_SANDBOX_PARAMS[k]) - V01_SANDBOX_PARAMS[k]) >= EPS);

const engineParams = p => ({ ...RULE_PARAMS, roll_threshold_deg: p.roll_threshold_deg, roll_min_duration_s: p.roll_min_duration_s, emg_rest_percentile: p.emg_rest_percentile });

/** 與 evaluateMeasurement 相同的「沒有 IMU」替代結果。 */
function noImu(strokes) {
  return { rule: 'imu_roll', status: 'insufficient', reasons: [{ code: 'no_imu_channel', zh: '沒有 IMU 通道' }], episodes: [], gaps: [], alert_count: 0, transient_count: 0, baseline: { status: 'unavailable', value: null },
    windows: strokes.map(s => ({ id: s.id, window: { start: s.action.start, end: s.action.end }, status: 'insufficient', max_abs_delta: null, peak_delta: null, exceed_duration_s: 0, episode_ids: [], gap_count: 0, n_valid: 0, coverage: 0, reasons: [{ code: 'no_imu_channel', zh: '沒有 IMU 通道' }] })) };
}
function emgUnavailable(inputs) {
  if (!inputs.rms) return { code: 'no_rms_channel', zh: '沒有 RMS 資料（沒有 EMG 通道，或舊格式沒有 MAV／RMS 欄位；不從平均 ADC 推算）' };
  if (inputs.emg_validity && inputs.emg_validity.valid === false) return { code: inputs.emg_validity.code ?? 'emg_invalid', zh: inputs.emg_validity.reason };
  return null;
}
const trimRest = (rest, head, tail) => {
  if (!rest) return null;
  const start = rest.start + head, end = rest.end - tail;
  return end - start > EPS ? { ...rest, start, end } : null;
};

/**
 * 以沙盒參數評估一次測量。
 * @param inputs {roll, rms, segmentation, emg_validity}（report.analysisInputs 的輸出）
 * @returns 與 V0.1 結果同結構的精簡摘要（imu／emg／strokes／counts）＋ 與 V0.1 的差異。
 */
export function evaluateSandbox(inputs, params = {}, { withV01 = true } = {}) {
  const p = sandboxParams(params);
  const seg = inputs.segmentation ?? { baseline_window: null, strokes: [] };
  const strokes = seg.strokes ?? [];
  const ep = engineParams(p);
  const imu = inputs.roll
    ? evaluateRoll(inputs.roll, { baselineWindow: seg.baseline_window, windows: strokes.map(s => ({ id: s.id, start: s.action.start, end: s.action.end })) }, ep)
    : noImu(strokes);
  const dt = inputs.rms ? nominalDt(inputs.rms) : null;
  const unavailable = emgUnavailable(inputs);
  const out = strokes.map((s, k) => {
    const emg = evaluateEmgStroke(inputs.rms ?? { t: [], v: [] }, { ...s, rest: trimRest(s.rest, p.rest_head_trim_s, p.rest_tail_trim_s) }, ep, { dt, unavailable });
    const iw = imu.windows[k];
    const final = combine(iw.status, emg.status);
    return { index: s.index, action: s.action, rest: emg.rest ? { start: emg.rest.start, end: emg.rest.end } : null, imu_status: iw.status, imu_max_abs_delta: iw.max_abs_delta ?? null, imu_exceed_duration_s: iw.exceed_duration_s ?? 0,
      emg_status: emg.status, emg_active_median: emg.active_median ?? null, emg_rest_median: emg.rest_median ?? null, emg_rest_ref: emg.rest_p95 ?? null, emg_margin: emg.margin ?? null, emg_ratio_to_ref: emg.rest_p95 > 0 && emg.active_median !== null ? emg.active_median / emg.rest_p95 : null, emg_rest_n: emg.rest?.n_valid ?? 0,
      final, final_zh: FINAL_STATUS_ZH[final] };
  });
  const count = f => out.filter(s => f(s)).length;
  const triggered = (imu.episodes ?? []).filter(e => e.triggered);
  const res = {
    version: SANDBOX_VERSION, label_zh: isV01(p) ? 'V0.1 原始規則（沙盒參數＝V0.1）' : SANDBOX_LABEL_ZH, params: p, is_v01: isV01(p), changed: changedFromV01(p),
    imu: { status: imu.status, baseline: imu.baseline, episodes: imu.episodes ?? [], gaps: imu.gaps ?? [], alert_count: imu.alert_count ?? 0, transient_count: imu.transient_count ?? 0,
      total_duration_s: triggered.reduce((s, e) => s + e.duration_s, 0), longest_s: triggered.reduce((m, e) => Math.max(m, e.duration_s), 0),
      strokes_involved: count(s => s.imu_status === 'alert'), strokes_insufficient: count(s => s.imu_status === 'insufficient'), reasons: imu.reasons ?? [] },
    emg: { weak: count(s => s.emg_status === 'weak'), clear: count(s => s.emg_status === 'clear'), insufficient: count(s => s.emg_status === 'insufficient'), reference: `rest P${p.emg_rest_percentile}${p.rest_head_trim_s || p.rest_tail_trim_s ? `（排除休息開頭 ${p.rest_head_trim_s} s／結尾 ${p.rest_tail_trim_s} s）` : ''}` },
    strokes: out,
    counts: { strokes: out.length, imu_alerts: imu.alert_count ?? 0, imu_alert_strokes: count(s => s.imu_status === 'alert'), emg_weak_strokes: count(s => s.emg_status === 'weak'), emg_clear_strokes: count(s => s.emg_status === 'clear'), emg_insufficient_strokes: count(s => s.emg_status === 'insufficient'),
      final_none: count(s => s.final === 'none'), final_imu_alert: count(s => s.final === 'imu_alert'), final_emg_weak: count(s => s.final === 'emg_weak'), final_both: count(s => s.final === 'both'), final_insufficient: count(s => s.final === 'insufficient') },
  };
  if (withV01) {
    const base = res.is_v01 ? res : evaluateSandbox(inputs, V01_SANDBOX_PARAMS, { withV01: false });
    res.v01 = { counts: base.counts, imu_alert_count: base.imu.alert_count, imu_total_duration_s: base.imu.total_duration_s, strokes: base.strokes.map(s => ({ index: s.index, final: s.final, imu_status: s.imu_status, emg_status: s.emg_status })) };
    res.diff_vs_v01 = {
      imu_alert_count: res.imu.alert_count - base.imu.alert_count,
      imu_strokes_involved: res.imu.strokes_involved - base.imu.strokes_involved,
      emg_weak: res.emg.weak - base.emg.weak,
      changed_strokes: out.filter((s, i) => s.final !== base.strokes[i].final).map(s => s.index),
    };
    res.same_as_v01 = res.diff_vs_v01.imu_alert_count === 0 && res.diff_vs_v01.imu_strokes_involved === 0 && res.diff_vs_v01.emg_weak === 0 && !res.diff_vs_v01.changed_strokes.length
      && Math.abs(res.imu.total_duration_s - base.imu.total_duration_s) < EPS;
  }
  return res;
}

// ─── IMU 敏感度：門檻 × 最短持續時間 ─────────────────────────────────

/** 動作區段內，|Δroll| > 門檻的有效樣本比例（與最短持續時間無關；描述性）。 */
function exceedFraction(roll, baseline, strokes, thr) {
  if (!roll || baseline?.status !== 'ok') return null;
  let n = 0, k = 0;
  for (const s of strokes) for (let i = 0; i < roll.t.length; i++) { const t = roll.t[i], v = roll.v[i]; if (isNum(t) && isNum(v) && t >= s.action.start && t < s.action.end) { n++; if (Math.abs(v - baseline.value) > thr) k++; } }
  return n ? k / n : null;
}

export function imuGrid(inputs, { thresholds = IMU_THRESHOLDS_DEG, durations = IMU_MIN_DURATIONS_S } = {}) {
  const cells = []; let baseline = null; let nominal = null;
  const strokes = inputs.segmentation?.strokes ?? [];
  for (const th of thresholds) {
    for (const d of durations) {
      const r = evaluateSandbox(inputs, { roll_threshold_deg: th, roll_min_duration_s: d }, { withV01: false });
      baseline = r.imu.baseline;
      cells.push({ threshold_deg: th, min_duration_s: d, status: r.imu.status, alert_count: r.imu.alert_count, transient_count: r.imu.transient_count, total_duration_s: r.imu.total_duration_s, longest_s: r.imu.longest_s,
        strokes_involved: r.imu.strokes_involved, strokes_total: r.counts.strokes, exceed_fraction_action: exceedFraction(inputs.roll, r.imu.baseline, strokes, th),
        is_v01: th === SPEC_PARAMS.roll_threshold_deg && d === SPEC_PARAMS.roll_min_duration_s });
    }
  }
  nominal = inputs.roll ? nominalDt(inputs.roll) : null;
  return { baseline: baseline ? { status: baseline.status, value: baseline.value ?? null, n: baseline.n ?? 0 } : null, nominal_dt_s: nominal, thresholds: [...thresholds], durations: [...durations], cells };
}

// ─── EMG 敏感度：參考百分位 ×（可選）休息轉場排除 ────────────────────

export function emgGrid(inputs, { percentiles = EMG_PERCENTILES, trims = REST_TRIMS } = {}) {
  const rows = [];
  for (const tr of trims) for (const pc of percentiles) {
    const r = evaluateSandbox(inputs, { emg_rest_percentile: pc, rest_head_trim_s: tr.head_s, rest_tail_trim_s: tr.tail_s }, { withV01: false });
    const n = r.emg.weak + r.emg.clear;
    rows.push({ trim_id: tr.id, trim_zh: tr.zh, head_s: tr.head_s, tail_s: tr.tail_s, percentile: pc, strokes_total: r.counts.strokes, weak: r.emg.weak, clear: r.emg.clear, insufficient: r.emg.insufficient, weak_fraction: n ? r.emg.weak / n : null,
      is_v01: tr.id === 'none' && pc === SPEC_PARAMS.emg_rest_percentile,
      per_stroke: r.strokes.map(s => ({ index: s.index, status: s.emg_status, active_median: s.emg_active_median, rest_ref: s.emg_rest_ref, margin: s.emg_margin })) });
  }
  return rows;
}

// ─── EMG 休息區段診斷（描述性；不刪除任何樣本，不用於判定） ───────────

const seriesIn = (s, a, b) => { const t = [], v = []; if (!s) return { t, v }; for (let i = 0; i < s.t.length; i++) if (isNum(s.t[i]) && isNum(s.v[i]) && s.t[i] >= a && s.t[i] < b) { t.push(s.t[i]); v.push(s.v[i]); } return { t, v }; };
const q = (vals, p) => (vals.length ? quantile(vals, p).value : null);
const med = vals => (vals.length ? median(vals).value : null);

/**
 * 每次划船的休息區段診斷：
 *   * 分位數 P50／P75／P90／P95 與最大值、P95/P50；
 *   * 休息區段不低於 P90 的樣本（約最高 10%）落在「開頭 1 s／結尾 0.5 s」的比例（如果集中在開頭，可能受動作轉場影響；僅為線索）；
 *   * 開頭 1 s 與其餘部分的中位數比；
 *   * 以穩健離群規則（> median + 5×1.4826×MAD）標出的高值樣本數（只是描述，不刪除、不影響任何判定）。
 */
export function restDiagnostics(inputs) {
  const strokes = inputs.segmentation?.strokes ?? [];
  const rows = [];
  for (const s of strokes) {
    if (!s.rest || !inputs.rms) { rows.push({ index: s.index, available: false }); continue; }
    const { t, v } = seriesIn(inputs.rms, s.rest.start, s.rest.end);
    if (v.length < 10) { rows.push({ index: s.index, available: false, n: v.length }); continue; }
    const act = seriesIn(inputs.rms, s.action.start, s.action.end).v;
    const m = med(v), p90 = q(v, 0.9);
    const headEnd = s.rest.start + 1.0, tailStart = s.rest.end - 0.5;
    const top = v.map((x, i) => ({ x, t: t[i] })).filter(o => o.x >= p90);
    const frac = pred => (top.length ? top.filter(o => pred(o.t)).length / top.length : null);
    const headVals = v.filter((x, i) => t[i] < headEnd), restVals = v.filter((x, i) => t[i] >= headEnd);
    const mad = med(v.map(x => Math.abs(x - m)));
    const robustSigma = mad === null ? null : 1.4826 * mad;
    const highCut = robustSigma && robustSigma > 0 ? m + 5 * robustSigma : null;
    const high = highCut === null ? null : v.map((x, i) => ({ x, t: t[i] })).filter(o => o.x > highCut);
    rows.push({ index: s.index, available: true, n: v.length, rest_duration_s: s.rest.end - s.rest.start,
      p50: m, p75: q(v, 0.75), p90, p95: q(v, 0.95), max: Math.max(...v), p95_over_p50: m > 0 ? q(v, 0.95) / m : null, active_median: med(act),
      top10_in_first_1s: frac(x => x < headEnd), top10_in_last_0_5s: frac(x => x >= tailStart),
      head1s_median: med(headVals), after_head_median: med(restVals), head_over_rest_median: headVals.length && restVals.length && med(restVals) > 0 ? med(headVals) / med(restVals) : null,
      robust_high_cut: highCut, robust_high_n: high ? high.length : null, robust_high_times_s: high ? high.slice(0, 12).map(o => Number(o.t.toFixed(3))) : null });
  }
  return rows;
}

/** 一次測量的完整敏感度套件（供 CLI／匯出使用）。 */
export function sensitivitySuite(inputs) {
  return { version: SANDBOX_VERSION, v01: evaluateSandbox(inputs, V01_SANDBOX_PARAMS, { withV01: false }), imu: imuGrid(inputs), emg: emgGrid(inputs), rest_diagnostics: restDiagnostics(inputs) };
}

// ─── 匯出：門檻比較（單次或多次測量） ─────────────────────────────────

export const IMU_CMP_HEADERS = ['source', 'measurement', 'measured_at', 'threshold_deg', 'min_duration_s', 'is_v01', 'status', 'alert_count', 'transient_count', 'total_alert_duration_s', 'longest_alert_s', 'strokes_involved', 'strokes_total', 'exceed_fraction_in_action', 'roll_baseline_deg'];
export const EMG_CMP_HEADERS = ['source', 'measurement', 'measured_at', 'rest_trim', 'percentile', 'is_v01', 'strokes_total', 'weak', 'clear', 'insufficient', 'weak_fraction'];

/** entries: [{ id, label, measured_at, source ('REAL EXPERIMENT'|'SYNTHETIC'), inputs }] */
const r4 = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(4)) : v]));
export function comparisonTables(entries) {
  const imuRows = [], emgRows = [], diag = [];
  for (const e of entries) {
    const g = imuGrid(e.inputs);
    for (const c of g.cells) imuRows.push({ source: e.source, measurement: e.label, measured_at: e.measured_at ?? null, threshold_deg: c.threshold_deg, min_duration_s: c.min_duration_s, is_v01: c.is_v01, status: c.status, alert_count: c.alert_count, transient_count: c.transient_count,
      total_alert_duration_s: c.total_duration_s, longest_alert_s: c.longest_s, strokes_involved: c.strokes_involved, strokes_total: c.strokes_total, exceed_fraction_in_action: c.exceed_fraction_action, roll_baseline_deg: g.baseline?.value ?? null });
    for (const r of emgGrid(e.inputs)) emgRows.push({ source: e.source, measurement: e.label, measured_at: e.measured_at ?? null, rest_trim: r.trim_id, percentile: r.percentile, is_v01: r.is_v01, strokes_total: r.strokes_total, weak: r.weak, clear: r.clear, insufficient: r.insufficient, weak_fraction: r.weak_fraction });
    for (const d of restDiagnostics(e.inputs)) diag.push({ source: e.source, measurement: e.label, measured_at: e.measured_at ?? null, ...d });
  }
  return { imu: imuRows.map(r4), emg: emgRows.map(r4), rest_diagnostics: diag.map(r4) };
}

export const SANDBOX_NOTES_ZH = Object.freeze([
  '沙盒是「實驗規則」，不是新的警示標準；V0.1 結果固定保留作為比較基準。',
  '沒有影片人工標註或其他獨立標準答案，因此不計算準確率、靈敏度或特異度；警示比例較低不代表門檻較好。',
  'Roll 為裝置相對角度；在確認軸向與穿戴位置前，不能直接解讀為人體後仰角度。',
  '持續時間以相鄰有效樣本的時間差計（IMU 約 10 Hz，解析度約 0.1 s；單一樣本的超標持續時間為 0 s）。',
  '休息區段轉場排除只是敏感度檢查；訊號尖峰不會被刪除，原始結果與排除後結果並列呈現。',
]);
