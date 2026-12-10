// LiftSync Warning Rules V0.1 — 規則引擎（純函式；不含 DOM、不讀檔、不修改輸入）。
//
// 這些是「工程警示」，不是姿勢正誤判定、醫療診斷或肌肉力量評估：
//   * 「未觸發警示」不代表姿勢正確。
//   * 「EMG 活動差異不明顯」不代表肌肉沒有出力。
//   * Roll 是 IMU 裝置相對 roll，在確認穿戴位置與座標對應之前，不稱為軀幹傾斜角。
//
// 參數分兩類（見 docs/WARNING_RULES_V0.1.md）：
//   SPEC_PARAMS  使用者指定的規則條件。V0.1 回測完成前不得調整，引擎也不接受覆寫。
//   IMPL_PARAMS  為了讓規則「可判定」而必須補上的實作參數（基準統計量、缺口判定、最少樣本數）。
//                已在回測前固定並公開；可在測試中覆寫以驗證行為，但覆寫會被記錄在結果中。
// 所有結果都帶有輸入範圍（列號、檔案行號、秒數）、公式與使用的參數，以便追溯。
import { median, quantile, splitValid } from '../analysis/stats.mjs';

export const RULES_VERSION = 'LiftSync Warning Rules V0.1';
export const RULES_ID = 'liftsync-warning-rules-v0.1';
export const ENGINE_VERSION = 'replay-engine-0.2.0';

export const SPEC_PARAMS = Object.freeze({
  roll_threshold_deg: 20,        // |delta_roll| > 20°
  roll_min_duration_s: 0.3,      // 並且持續至少 0.3 秒
  emg_metric: 'rms_adc',         // EMG RMS（ADC counts）
  emg_rest_percentile: 95,       // rest_p95
});
export const IMPL_PARAMS = Object.freeze({
  baseline_statistic: 'median',  // roll_baseline = 初始靜止區間 roll 的中位數（規格未指定統計量；中位數對短暫擾動較穩健）
  baseline_min_samples: 20,      // 初始靜止區間至少需要的有效 roll 樣本數
  gap_factor: 3,                 // 相鄰有效樣本間隔 > gap_factor × 中位數間隔 → 視為資料中斷（同 V0.1 檢查站）
  emg_min_valid_samples: 30,     // 動作區段與休息區段各自至少需要的有效 RMS 樣本數
  emg_min_coverage: 0.8,         // 有效樣本涵蓋區段長度的比例下限
});
export const RULE_PARAMS = Object.freeze({ ...SPEC_PARAMS, ...IMPL_PARAMS });
const EPS = 1e-9;

export const FORMULAS = Object.freeze({
  roll_baseline: 'roll_baseline = median(roll[i]) ，i 屬於初始靜止區間且 roll[i] 有效',
  delta_roll: 'delta_roll[i] = roll[i] − roll_baseline',
  roll_trigger: '連續有效樣本滿足 |delta_roll| > 20° 且正負號相同，且 (t_last − t_first) ≥ 0.3 s → 觸發；有缺值或相鄰間隔 > 3×中位數間隔 → 該連續段中斷',
  emg_active: 'active_median = median(RMS[i]) ，i 屬於動作區段 [start, end)',
  emg_rest: 'rest_median = median(RMS[i]) ；rest_p95 = P95(RMS[i])（線性插值 R-7），i 屬於對應休息區段',
  emg_decision: 'active_median > rest_p95 → 偵測到明顯動作／休息訊號差異；否則 → EMG 活動差異不明顯',
  emg_ratio: 'active/rest ratio = active_median / rest_median（rest_median ≤ 0 時不計算）',
});

export const IMU_STATUS_ZH = Object.freeze({ alert: '角度偏移提醒', none: '無警示', insufficient: '資料不足' });
export const EMG_STATUS_ZH = Object.freeze({ clear: '偵測到明顯動作／休息訊號差異', weak: 'EMG 活動差異不明顯', insufficient: '資料不足' });
export const FINAL_STATUS_ZH = Object.freeze({
  none: '未觸發警示', imu_alert: 'IMU 角度偏移提醒', emg_weak: 'EMG 活動差異提醒', both: '雙項警示', insufficient: '資料不足',
});
export const DISCLAIMERS_ZH = Object.freeze([
  '「未觸發警示」不代表姿勢正確。',
  '「EMG 活動差異不明顯」不代表肌肉沒有出力。',
  'EMG RMS 單位為 ADC counts，不是微伏特，也不是肌肉力量。',
  'IMU Roll 為裝置相對角度；在確認穿戴位置與座標對應前，不等同於軀幹傾斜角。',
  '這些是工程警示規則，不是醫療診斷，也不是運動姿勢錯誤判定。',
]);

/** 合併參數：只允許覆寫實作參數；規格參數固定（V0.1 回測前不得調整）。 */
export function resolveParams(overrides = {}) {
  const out = { ...RULE_PARAMS };
  const changed = {};
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (k in SPEC_PARAMS) throw new Error(`規格參數 ${k} 在 ${RULES_VERSION} 不可覆寫。`);
    if (!(k in IMPL_PARAMS)) throw new Error(`未知參數 ${k}。`);
    if (typeof v !== typeof IMPL_PARAMS[k] || (typeof v === 'number' && !Number.isFinite(v))) throw new Error(`參數 ${k} 的型別或數值無效。`);
    out[k] = v; if (v !== IMPL_PARAMS[k]) changed[k] = { default: IMPL_PARAMS[k], used: v };
  }
  return { params: out, overridden: changed };
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/**
 * 時間序列：{ t:(number|null)[], v:(number|null)[], lines?:number[] }（與檔案列一一對應；缺值為 null）。
 * 中位數取樣間隔：只計時間嚴格遞增的相鄰有效樣本。
 */
export function nominalDt(series) {
  const d = []; let prev = null;
  series.t.forEach((t, i) => {
    if (!isNum(t) || !isNum(series.v[i])) return;
    if (prev !== null && t > prev) d.push(t - prev);
    prev = t;
  });
  if (!d.length) return null;
  d.sort((a, b) => a - b);
  return d[d.length >> 1];
}

/** 視窗內的有效樣本索引（t 在 [start, end)，t 與 v 皆有效）。 */
function inWindow(series, start, end) {
  const out = [];
  for (let i = 0; i < series.t.length; i++) { const t = series.t[i]; if (isNum(t) && isNum(series.v[i]) && t >= start && t < end) out.push(i); }
  return out;
}

/** 資料中斷：視窗內相鄰有效樣本間隔 > gapThr，以及視窗頭尾沒有資料的部分。 */
export function findGaps(series, start, end, gapThr) {
  const idx = inWindow(series, start, end);
  const gaps = [];
  if (!idx.length) return { gaps: [{ t_from: start, t_to: end, length_s: end - start, kind: 'no_data', row_before: null, row_after: null }], idx };
  const t0 = series.t[idx[0]], tN = series.t[idx.at(-1)];
  if (gapThr !== null) {
    if (t0 - start > gapThr + EPS) gaps.push({ t_from: start, t_to: t0, length_s: t0 - start, kind: 'head', row_before: null, row_after: idx[0] });
    for (let k = 1; k < idx.length; k++) {
      const a = series.t[idx[k - 1]], b = series.t[idx[k]];
      if (b - a > gapThr + EPS) gaps.push({ t_from: a, t_to: b, length_s: b - a, kind: 'interior', row_before: idx[k - 1], row_after: idx[k] });
    }
    if (end - tN > gapThr + EPS) gaps.push({ t_from: tN, t_to: end, length_s: end - tN, kind: 'tail', row_before: idx.at(-1), row_after: null });
  }
  return { gaps, idx };
}

// ─── Rule 1：IMU Roll ─────────────────────────────────────────────────

/** 初始靜止區間的 roll 基準。window = {start, end}（秒，右開）。 */
export function rollBaseline(roll, window, params = RULE_PARAMS) {
  const base = { window: window ? { start: window.start, end: window.end, source: window.source ?? null, label: window.label ?? null } : null, statistic: params.baseline_statistic, formula: FORMULAS.roll_baseline };
  if (!window) return { ...base, status: 'unavailable', value: null, n: 0, reason: 'no_initial_still_interval', reason_zh: '找不到初始靜止區間，無法計算 Roll baseline' };
  const idx = inWindow(roll, window.start, window.end);
  const vals = idx.map(i => roll.v[i]);
  if (vals.length < params.baseline_min_samples) return { ...base, status: 'unavailable', value: null, n: vals.length, reason: 'baseline_samples_insufficient', reason_zh: `初始靜止區間只有 ${vals.length} 個有效 Roll 樣本（至少需要 ${params.baseline_min_samples}）` };
  const m = median(vals).value;
  const sd = (() => { const mean = vals.reduce((s, x) => s + x, 0) / vals.length; return vals.length > 1 ? Math.sqrt(vals.reduce((s, x) => s + (x - mean) ** 2, 0) / (vals.length - 1)) : null; })();
  return { ...base, status: 'ok', value: m, n: vals.length, sd, min: Math.min(...vals), max: Math.max(...vals), row_from: idx[0], row_to: idx.at(-1), line_from: roll.lines?.[idx[0]] ?? null, line_to: roll.lines?.[idx.at(-1)] ?? null, reason: null, reason_zh: null };
}

/**
 * 連續超標段偵測。
 * 規則：|delta| > threshold（嚴格大於）；同一段內正負號相同；缺值、時間倒退或間隔 > gapThr 會中斷連續段。
 * 持續時間 = 該段第一個與最後一個超標樣本的時間差（取樣點之間的下限，不假設樣本之間的值）。
 */
export function rollEpisodes(roll, baseline, range, gapThr, params = RULE_PARAMS) {
  const episodes = []; let cur = null; let prevT = null; let timeReset = [];
  const close = () => { if (cur) { episodes.push(cur); cur = null; } };
  for (let i = 0; i < roll.t.length; i++) {
    const t = roll.t[i], v = roll.v[i];
    if (!isNum(t)) { close(); prevT = null; continue; }
    if (t < range.start || t >= range.end) continue;
    if (prevT !== null && t <= prevT) { timeReset.push(i); close(); }
    const valid = isNum(v);
    const delta = valid ? v - baseline : null;
    const sign = valid && Math.abs(delta) > params.roll_threshold_deg ? Math.sign(delta) : 0;
    if (valid && prevT !== null && t > prevT && gapThr !== null && t - prevT > gapThr + EPS) close();
    if (!valid) { close(); prevT = t; continue; }
    if (sign === 0) { close(); }
    else if (cur && cur.sign === sign) { cur.t_to = t; cur.row_to = i; cur.n++; if (Math.abs(delta) > Math.abs(cur.peak_delta)) { cur.peak_delta = delta; cur.peak_t = t; cur.peak_row = i; } }
    else { close(); cur = { sign, t_from: t, t_to: t, row_from: i, row_to: i, n: 1, peak_delta: delta, peak_t: t, peak_row: i }; }
    prevT = t;
  }
  close();
  const out = episodes.map((e, k) => {
    const duration_s = e.t_to - e.t_from;
    const triggered = duration_s >= params.roll_min_duration_s - EPS;
    return { id: `E${k + 1}`, direction: e.sign > 0 ? 'positive' : 'negative', ...e, duration_s, triggered, status: triggered ? 'triggered' : 'transient',
      line_from: roll.lines?.[e.row_from] ?? null, line_to: roll.lines?.[e.row_to] ?? null,
      explain_zh: triggered ? `${e.sign > 0 ? '正' : '負'}向 |delta_roll| > ${params.roll_threshold_deg}° 持續 ${duration_s.toFixed(3)} s（≥ ${params.roll_min_duration_s} s）` : `${e.sign > 0 ? '正' : '負'}向超過 ${params.roll_threshold_deg}° 但只持續 ${duration_s.toFixed(3)} s（< ${params.roll_min_duration_s} s），視為短暫尖峰，不觸發` };
  });
  return { episodes: out, time_reset_rows: timeReset };
}

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * 評估 Rule 1。
 * @param roll {t, v, lines?} Roll（度），時間已換算到分析時間軸
 * @param o.baselineWindow 初始靜止區間 {start,end,...}
 * @param o.range 評估範圍 {start,end}（預設整段資料）
 * @param o.windows 逐次划船的動作區段 [{id,start,end}]
 * @returns session 層級結果＋逐窗結果；任何「無法確認正常」的狀況回傳 insufficient，絕不回傳 none。
 */
export function evaluateRoll(roll, { baselineWindow = null, range = null, windows = [] } = {}, params = RULE_PARAMS) {
  const finite = roll.t.filter(isNum);
  const dataRange = finite.length ? { start: Math.min(...finite), end: Math.max(...finite) + EPS } : null;
  const rg = range ?? dataRange;
  const dt = nominalDt(roll);
  const gapThr = dt === null ? null : params.gap_factor * dt;
  const baseline = rollBaseline(roll, baselineWindow, params);
  const res = { rule: 'imu_roll', rules_version: RULES_VERSION, formulas: { baseline: FORMULAS.roll_baseline, delta: FORMULAS.delta_roll, trigger: FORMULAS.roll_trigger },
    params: { threshold_deg: params.roll_threshold_deg, min_duration_s: params.roll_min_duration_s, gap_factor: params.gap_factor, baseline_min_samples: params.baseline_min_samples },
    nominal_dt_s: dt, gap_threshold_s: gapThr, range: rg, baseline, episodes: [], gaps: [], time_reset_rows: [], windows: [], reasons: [] };
  if (!rg || dt === null) { res.status = 'insufficient'; res.reasons.push({ code: 'no_valid_roll', zh: '沒有可用的 Roll 樣本' }); res.windows = windows.map(w => ({ id: w.id, window: { start: w.start, end: w.end }, status: 'insufficient', max_abs_delta: null, exceed_duration_s: 0, episode_ids: [], gap_count: 0, n_valid: 0, coverage: 0, reasons: [{ code: 'no_valid_roll', zh: '沒有可用的 Roll 樣本' }] })); return res; }
  const ep = baseline.status === 'ok' ? rollEpisodes(roll, baseline.value, rg, gapThr, params) : { episodes: [], time_reset_rows: [] };
  res.episodes = ep.episodes; res.time_reset_rows = ep.time_reset_rows;
  const g = findGaps(roll, rg.start, rg.end, gapThr); res.gaps = g.gaps.map((x, k) => ({ id: `G${k + 1}`, ...x }));
  const nValid = g.idx.length;
  res.samples = { n_valid: nValid, n_rows_in_range: roll.t.filter(t => isNum(t) && t >= rg.start && t < rg.end).length };
  const triggered = ep.episodes.filter(e => e.triggered);
  if (baseline.status !== 'ok') res.reasons.push({ code: baseline.reason, zh: baseline.reason_zh });
  if (ep.time_reset_rows.length) res.reasons.push({ code: 'time_reset', zh: `Roll 時間軸倒退或重複（${ep.time_reset_rows.length} 處），時間判斷不可靠` });
  if (res.gaps.length) res.reasons.push({ code: 'data_gap', zh: `Roll 資料中斷 ${res.gaps.length} 處（相鄰有效樣本間隔 > ${(gapThr).toFixed(3)} s）` });
  res.status = triggered.length ? 'alert' : res.reasons.length ? 'insufficient' : 'none';
  res.alert_count = triggered.length; res.transient_count = ep.episodes.length - triggered.length;

  for (const w of windows) {
    const wr = { id: w.id, window: { start: w.start, end: w.end }, reasons: [] };
    const idx = inWindow(roll, w.start, w.end);
    wr.n_valid = idx.length;
    const dur = w.end - w.start;
    const gw = findGaps(roll, w.start, w.end, gapThr);
    wr.gap_count = gw.gaps.length;
    const gapLen = gw.gaps.reduce((s, x) => s + x.length_s, 0);
    wr.coverage = dur > 0 ? Math.max(0, Math.min(1, 1 - gapLen / dur)) : 0;
    wr.baseline_status = baseline.status;
    if (baseline.status === 'ok') {
      let best = null; for (const i of idx) { const d = roll.v[i] - baseline.value; if (best === null || Math.abs(d) > Math.abs(best.delta)) best = { delta: d, t: roll.t[i], row: i }; }
      wr.max_abs_delta = best ? Math.abs(best.delta) : null; wr.peak_delta = best?.delta ?? null; wr.peak_t = best?.t ?? null; wr.peak_row = best?.row ?? null;
    } else { wr.max_abs_delta = null; wr.peak_delta = null; wr.peak_t = null; wr.peak_row = null; }
    const eps = triggered.filter(e => overlap(e.t_from, e.t_to + EPS, w.start, w.end) > 0 || (e.t_from >= w.start && e.t_from < w.end));
    wr.episode_ids = eps.map(e => e.id);
    wr.exceed_duration_s = eps.reduce((s, e) => s + overlap(e.t_from, e.t_to, w.start, w.end), 0);
    if (baseline.status !== 'ok') wr.reasons.push({ code: baseline.reason, zh: baseline.reason_zh });
    if (gw.gaps.length) wr.reasons.push({ code: 'data_gap', zh: `此區段內 Roll 資料中斷 ${gw.gaps.length} 處` });
    if (!idx.length) wr.reasons.push({ code: 'no_valid_roll', zh: '此區段沒有有效 Roll 樣本' });
    if (ep.time_reset_rows.some(i => isNum(roll.t[i]) && roll.t[i] >= w.start && roll.t[i] < w.end)) wr.reasons.push({ code: 'time_reset', zh: '此區段內 Roll 時間軸倒退或重複' });
    wr.status = eps.length ? 'alert' : wr.reasons.length ? 'insufficient' : 'none';
    res.windows.push(wr);
  }
  return res;
}

// ─── Rule 2：EMG 活動差異 ─────────────────────────────────────────────

function segmentStats(emg, seg, dt, params) {
  const idx = inWindow(emg, seg.start, seg.end);
  const vals = idx.map(i => emg.v[i]);
  const dur = seg.end - seg.start;
  const expected = dt ? Math.max(1, Math.round(dur / dt)) : null;
  // 涵蓋率以「實際時間缺口」計算（不是樣本數 × dt），避免樣本集中在區段一小段時被誤判為充足。
  const gapThr = dt ? params.gap_factor * dt : null;
  const gp = findGaps(emg, seg.start, seg.end, gapThr);
  const gapLen = gp.gaps.reduce((a, g) => a + g.length_s, 0);
  const coverage = dur > 0 && vals.length ? Math.max(0, Math.min(1, 1 - gapLen / dur)) : 0;
  const out = { start: seg.start, end: seg.end, duration_s: dur, n_valid: vals.length, n_expected: expected, coverage, gap_count: vals.length ? gp.gaps.length : 1, median: null, p95: null, row_from: idx[0] ?? null, row_to: idx.at(-1) ?? null, line_from: emg.lines?.[idx[0]] ?? null, line_to: emg.lines?.[idx.at(-1)] ?? null };
  if (vals.length) { out.median = median(vals).value; out.p95 = quantile(vals, params.emg_rest_percentile / 100).value; out.min = Math.min(...vals); out.max = Math.max(...vals); }
  return out;
}

/**
 * 評估單次划船的 EMG。
 * @param emg {t, v, lines?} RMS（ADC counts）
 * @param stroke {action:{start,end}, rest:{start,end}|null}
 */
export function evaluateEmgStroke(emg, stroke, params = RULE_PARAMS, ctx = {}) {
  const dt = ctx.dt ?? nominalDt(emg);
  const res = { rule: 'emg_activity', rules_version: RULES_VERSION, metric: params.emg_metric, unit: 'ADC counts', formulas: { active: FORMULAS.emg_active, rest: FORMULAS.emg_rest, decision: FORMULAS.emg_decision, ratio: FORMULAS.emg_ratio },
    params: { rest_percentile: params.emg_rest_percentile, min_valid_samples: params.emg_min_valid_samples, min_coverage: params.emg_min_coverage, gap_factor: params.gap_factor }, reasons: [], nominal_dt_s: dt };
  if (ctx.unavailable) { res.status = 'insufficient'; res.reasons.push(ctx.unavailable); res.active = null; res.rest = null; res.active_median = res.rest_median = res.rest_p95 = res.ratio = null; return res; }
  res.active = segmentStats(emg, stroke.action, dt, params);
  res.rest = stroke.rest ? segmentStats(emg, stroke.rest, dt, params) : null;
  const low = (s, name) => { if (s.n_valid < params.emg_min_valid_samples) res.reasons.push({ code: `${name}_samples_insufficient`, zh: `${name === 'active' ? '動作' : '休息'}區段只有 ${s.n_valid} 個有效 RMS 樣本（至少需要 ${params.emg_min_valid_samples}）` }); else if (s.coverage < params.emg_min_coverage - EPS) res.reasons.push({ code: `${name}_coverage_low`, zh: `${name === 'active' ? '動作' : '休息'}區段有效樣本只涵蓋 ${(100 * s.coverage).toFixed(0)}%（至少需要 ${(100 * params.emg_min_coverage).toFixed(0)}%）` }); };
  low(res.active, 'active');
  if (!res.rest) res.reasons.push({ code: 'no_rest_segment', zh: '找不到對應的休息區段' }); else low(res.rest, 'rest');
  res.active_median = res.active.median; res.rest_median = res.rest?.median ?? null; res.rest_p95 = res.rest?.p95 ?? null;
  res.ratio = null; res.ratio_reason = null;
  if (res.active_median !== null && res.rest_median !== null) { if (res.rest_median > 0) res.ratio = res.active_median / res.rest_median; else res.ratio_reason = 'rest_median ≤ 0，比值不計算'; }
  if (res.reasons.length) { res.status = 'insufficient'; return res; }
  res.status = res.active_median > res.rest_p95 ? 'clear' : 'weak';
  res.margin = res.active_median - res.rest_p95;
  res.explain_zh = res.status === 'clear' ? `active_median ${fmt(res.active_median)} > rest_p95 ${fmt(res.rest_p95)}` : `active_median ${fmt(res.active_median)} ≤ rest_p95 ${fmt(res.rest_p95)}`;
  return res;
}
const fmt = v => (v === null || v === undefined ? '—' : Number(v.toPrecision(5)).toString());

// ─── 綜合警示 ─────────────────────────────────────────────────────────

/**
 * 綜合判定表（規格）：
 *   IMU 無警示 + EMG 明顯差異 → 未觸發警示        IMU 有警示 + EMG 明顯差異 → 角度偏移提醒
 *   IMU 無警示 + EMG 不明顯   → EMG 活動差異提醒   IMU 有警示 + EMG 不明顯   → 雙項警示
 *   IMU 資料不足 + 任意       → 資料不足
 * 規格沒有列出的組合（解讀，已寫入文件）：
 *   EMG 資料不足 + IMU 無警示 → 資料不足（不得判為正常）
 *   EMG 資料不足 + IMU 有警示 → 角度偏移提醒（已觸發的警示不被隱藏；EMG 資料不足另行標註）
 */
export function combine(imu, emg) {
  if (imu === 'insufficient') return 'insufficient';
  if (emg === 'insufficient') return imu === 'alert' ? 'imu_alert' : 'insufficient';
  if (imu === 'none') return emg === 'clear' ? 'none' : 'emg_weak';
  return emg === 'clear' ? 'imu_alert' : 'both';
}
export function finalLabel(stroke) {
  const base = FINAL_STATUS_ZH[stroke.final];
  return stroke.final === 'imu_alert' && stroke.emg?.status === 'insufficient' ? `${base}（EMG 資料不足）` : base;
}

// ─── 整次測量 ─────────────────────────────────────────────────────────

/**
 * 評估一次測量。
 * @param m.roll  Roll 序列（分析時間軸，秒）或 null（沒有 IMU）
 * @param m.rms   RMS 序列（分析時間軸，秒）或 null
 * @param m.segmentation {baseline_window, strokes:[{id,index,action,rest,source,label}], source, notes}
 * @param m.emg_validity  {valid:boolean, reason?} EMG 通道整體是否可用（例如舊格式沒有 RMS、時間重置）
 */
export function evaluateMeasurement(m, overrides = {}) {
  const { params, overridden } = resolveParams(overrides);
  const seg = m.segmentation ?? { baseline_window: null, strokes: [], source: null, notes: [] };
  const strokes = seg.strokes ?? [];
  const imu = m.roll ? evaluateRoll(m.roll, { baselineWindow: seg.baseline_window, windows: strokes.map(s => ({ id: s.id, start: s.action.start, end: s.action.end })) }, params)
    : { rule: 'imu_roll', status: 'insufficient', reasons: [{ code: 'no_imu_channel', zh: '沒有 IMU 通道' }], episodes: [], gaps: [], alert_count: 0, transient_count: 0, baseline: { status: 'unavailable', value: null },
      windows: strokes.map(s => ({ id: s.id, window: { start: s.action.start, end: s.action.end }, status: 'insufficient', max_abs_delta: null, peak_delta: null, exceed_duration_s: 0, episode_ids: [], gap_count: 0, n_valid: 0, coverage: 0, reasons: [{ code: 'no_imu_channel', zh: '沒有 IMU 通道' }] })) };
  const dt = m.rms ? nominalDt(m.rms) : null;
  const emgUnavailable = !m.rms ? { code: 'no_rms_channel', zh: '沒有 RMS 資料（沒有 EMG 通道，或舊格式沒有 MAV／RMS 欄位；不從平均 ADC 推算）' } : m.emg_validity && m.emg_validity.valid === false ? { code: m.emg_validity.code ?? 'emg_invalid', zh: m.emg_validity.reason } : null;
  const out = strokes.map((s, k) => {
    const emg = evaluateEmgStroke(m.rms ?? { t: [], v: [] }, s, params, { dt, unavailable: emgUnavailable });
    const iw = imu.windows[k];
    const final = combine(iw.status, emg.status);
    return { id: s.id, index: s.index, label: s.label ?? null, segment_source: s.source, action: s.action, rest: s.rest, imu: iw, emg, final, final_zh: FINAL_STATUS_ZH[final] };
  });
  for (const s of out) s.final_label_zh = finalLabel(s);
  const count = k => out.filter(s => s.final === k).length;
  return {
    rules_version: RULES_VERSION, rules_id: RULES_ID, engine_version: ENGINE_VERSION, params, params_overridden: overridden, spec_params: SPEC_PARAMS,
    disclaimers_zh: DISCLAIMERS_ZH, segmentation: { source: seg.source, baseline_window: seg.baseline_window, notes: seg.notes ?? [] },
    imu, emg: { status: emgUnavailable ? 'insufficient' : out.some(s => s.emg.status === 'weak') ? 'weak' : out.length && out.every(s => s.emg.status === 'clear') ? 'clear' : 'insufficient', reason: emgUnavailable },
    strokes: out,
    counts: { strokes: out.length, imu_alerts: imu.alert_count ?? 0, imu_alert_strokes: out.filter(s => s.imu.status === 'alert').length, imu_insufficient_strokes: out.filter(s => s.imu.status === 'insufficient').length,
      emg_weak_strokes: out.filter(s => s.emg.status === 'weak').length, emg_clear_strokes: out.filter(s => s.emg.status === 'clear').length, emg_insufficient_strokes: out.filter(s => s.emg.status === 'insufficient').length,
      final_none: count('none'), final_imu_alert: count('imu_alert'), final_emg_weak: count('emg_weak'), final_both: count('both'), final_insufficient: count('insufficient') },
  };
}

export { splitValid };
