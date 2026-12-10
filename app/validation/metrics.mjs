// 歷史數據驗證：把「判定結果」還原成「量測數值」的純函式（不含 DOM、不讀檔）。
// 全部重用 V0.3 的 sandbox.mjs（它再呼叫 Warning Rules V0.1 的規則引擎）；本檔只做：
//   · 參數範圍（頁面專用，比沙盒窄）
//   · 以「相對 Roll」「RMS 區段」描述判定依據的數值（超標區間、超標時間占比、各次最大相對 Roll、動作／休息統計）
//   · 六次實驗的並排比較列
// 這些都是描述性統計：不計算準確率、靈敏度或特異度，也不判斷哪個門檻「最好」。
import { analysisInputs } from '../replay/report.mjs';
import { evaluateSandbox, V01_SANDBOX_PARAMS, sandboxParams } from '../replay/sandbox.mjs';
import { nominalDt, RULE_PARAMS, FINAL_STATUS_ZH } from '../replay/rules.mjs';
import { quantile, median } from '../analysis/stats.mjs';

export const VALIDATION_VERSION = 'validation-0.3.1';
export const LIMITS = Object.freeze({ threshold_deg: [5, 40], duration_s: [0.1, 1.0], trim_s: [0, 2], percentiles: [50, 75, 90, 95] });
export const V01 = V01_SANDBOX_PARAMS;
const EPS = 1e-9;
const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** 頁面參數 → 沙盒參數；超出頁面範圍（5–40°、0.1–1.0 s、休息排除 0–2 s、P50/75/90/95）一律丟出錯誤，不默默修正。 */
export function validationParams(over = {}) {
  const p = sandboxParams(over);
  const chk = (k, [lo, hi], name) => { if (p[k] < lo - EPS || p[k] > hi + EPS) throw new Error(`${name} 需介於 ${lo} 與 ${hi}（收到 ${p[k]}）。`); };
  chk('roll_threshold_deg', LIMITS.threshold_deg, 'IMU 角度門檻（°）');
  chk('roll_min_duration_s', LIMITS.duration_s, '最短持續時間（s）');
  chk('rest_head_trim_s', LIMITS.trim_s, '休息開頭排除（s）');
  chk('rest_tail_trim_s', LIMITS.trim_s, '休息結尾排除（s）');
  if (!LIMITS.percentiles.includes(p.emg_rest_percentile)) throw new Error(`休息參考百分位只能是 ${LIMITS.percentiles.map(x => 'P' + x).join('／')}（收到 ${p.emg_rest_percentile}）。`);
  return p;
}
export const isV01Params = p => Object.keys(V01).every(k => Math.abs((p[k] ?? V01[k]) - V01[k]) < EPS);

// ─── 測量條目 ────────────────────────────────────────────────────────

const shift = (s, d) => (s && d ? { ...s, t: s.t.map(t => (isNum(t) ? t + d : null)) } : s);

/**
 * 把一次測量（replay 的 analyzeArchive 結果 m）包成驗證頁使用的條目。
 * series 是「分析時間軸」上的原始序列（IMU 已套用既有 imu_offset，預設 0；與規則引擎看到的完全相同）。
 */
export function makeEntry({ id, m, opts = {}, source = null }) {
  const inputs = analysisInputs(m, opts);
  const d = (inputs.imuOffset ?? 0) - (inputs.baseOffset ?? 0);
  const series = { rms: m.series.rms, mav: m.series.mav, emg_adc: m.series.emg_adc, difference: m.series.difference, roll: shift(m.series.roll, d), pitch: shift(m.series.pitch, d) };
  const times = [series.rms, series.emg_adc, series.roll, series.pitch].filter(Boolean).flatMap(s => s.t.filter(isNum));
  const dataEnd = times.length ? Math.max(...times) : 0;
  const segEnd = (inputs.segmentation?.strokes ?? []).map(s => s.rest?.end ?? s.action.end).filter(x => x <= dataEnd + 5);
  const label = [m.date?.date, m.measured_at].filter(Boolean).join(' ') || m.stem || id;
  return { id, m, opts, inputs, series, span: Math.max(1, dataEnd, ...segEnd), label, date: m.date?.date ?? null, time: m.measured_at ?? null, synthetic: !!m.synthetic,
    source: source ?? (m.synthetic ? 'SYNTHETIC' : 'REAL EXPERIMENT') };
}

// ─── IMU ────────────────────────────────────────────────────────────

/** 以樣本間隔加權的有效時間（間隔超過 gap_factor×dt 視為中斷，只計一個 dt 以內）。回傳每個樣本的權重；無效樣本權重 0。 */
function weights(series, dt) {
  const w = new Array(series.t.length).fill(0);
  const cap = dt === null ? 0 : RULE_PARAMS.gap_factor * dt;
  let prev = -1;
  for (let i = 0; i < series.t.length; i++) {
    if (!isNum(series.t[i]) || !isNum(series.v[i])) continue;
    if (prev >= 0 && series.t[i] > series.t[prev]) w[prev] = Math.min(series.t[i] - series.t[prev], cap);
    prev = i;
  }
  if (prev >= 0 && dt !== null) w[prev] = Math.max(w[prev], dt);
  return w;
}

/**
 * 超標時間占比：|相對 Roll| > 門檻 的有效時間 ÷ 有效時間（嚴格大於，與規則引擎相同）。
 * windows 給定時只計落在這些區段內（[start,end)）的樣本。
 */
export function exceedStats(rel, thr, windows = null) {
  if (!rel) return { valid_time_s: 0, exceed_time_s: 0, ratio: null, n_valid: 0, n_exceed: 0 };
  const w = weights(rel, nominalDt(rel));
  let vt = 0, et = 0, n = 0, k = 0;
  for (let i = 0; i < rel.t.length; i++) {
    const t = rel.t[i], v = rel.v[i];
    if (!isNum(t) || !isNum(v)) continue;
    if (windows && !windows.some(x => t >= x.start && t < x.end)) continue;
    vt += w[i]; n++;
    if (Math.abs(v) > thr) { et += w[i]; k++; }
  }
  return { valid_time_s: vt, exceed_time_s: et, ratio: vt > 0 ? et / vt : null, n_valid: n, n_exceed: k };
}

/** baseline 修正後的相對 Roll（= roll − baseline）；沒有 baseline 或沒有 Roll 時回傳 null。 */
export function relativeRoll(roll, baseline) {
  if (!roll || baseline?.status !== 'ok') return null;
  return { t: roll.t, v: roll.v.map(v => (isNum(v) ? v - baseline.value : null)), lines: roll.lines };
}

/** 序列在區段內的有效值。 */
export function valuesIn(series, wins) {
  if (!series) return [];
  const out = [];
  for (let i = 0; i < series.t.length; i++) { const t = series.t[i], v = series.v[i]; if (isNum(t) && isNum(v) && wins.some(w => t >= w.start && t < w.end)) out.push(v); }
  return out;
}

/** IMU 驗證數值：所有超標區間（含暫態）、正式警示、各次最大相對 Roll、超標時間占比。 */
export function imuValidation(entry, params) {
  const p = validationParams(params);
  const res = evaluateSandbox(entry.inputs, p, { withV01: false });
  const baseline = res.imu.baseline;
  const rel = relativeRoll(entry.inputs.roll, baseline);
  const strokes = entry.inputs.segmentation?.strokes ?? [];
  const actionWins = strokes.map(s => s.action);
  const eps = res.imu.episodes;
  const triggered = eps.filter(e => e.triggered), transient = eps.filter(e => !e.triggered);
  const perStroke = res.strokes.map((s, i) => {
    const vals = rel ? valuesIn(rel, [strokes[i].action]) : [];
    let peak = null; for (const v of vals) if (peak === null || Math.abs(v) > Math.abs(peak)) peak = v;
    return { index: s.index, action: s.action, status: s.imu_status, max_abs_delta: s.imu_max_abs_delta, peak_signed: peak, exceed_duration_s: s.imu_exceed_duration_s, n_valid: vals.length };
  });
  const all = exceedStats(rel, p.roll_threshold_deg), inAction = exceedStats(rel, p.roll_threshold_deg, actionWins);
  return {
    params: p, status: res.imu.status, reasons: res.imu.reasons, baseline, rel,
    bounds: baseline?.status === 'ok' ? { upper_rel: p.roll_threshold_deg, lower_rel: -p.roll_threshold_deg, upper_raw: baseline.value + p.roll_threshold_deg, lower_raw: baseline.value - p.roll_threshold_deg } : null,
    episodes: eps, triggered, transient,
    alert_count: res.imu.alert_count, transient_count: res.imu.transient_count, alert_time_s: res.imu.total_duration_s, longest_s: res.imu.longest_s,
    strokes_involved: res.imu.strokes_involved, stroke_indices: res.strokes.filter(s => s.imu_status === 'alert').map(s => s.index), strokes_total: res.strokes.length,
    exceed_all: all, exceed_in_action: inAction, per_stroke: perStroke,
    max_abs_rel_roll: perStroke.reduce((m, s) => (isNum(s.max_abs_delta) && (m === null || s.max_abs_delta > m) ? s.max_abs_delta : m), null),
    nominal_dt_s: nominalDt(entry.inputs.roll ?? { t: [], v: [] }),
  };
}

// ─── EMG ────────────────────────────────────────────────────────────

const sorted = vals => vals.filter(isNum).slice().sort((a, b) => a - b);
/** 一組數值的描述統計（線性內插分位數，與規則引擎同一個 quantile）。n=0 時全部為 null。 */
export function describe(vals) {
  const s = sorted(vals);
  if (!s.length) return { n: 0, min: null, p25: null, median: null, mean: null, p75: null, p90: null, p95: null, max: null };
  const q = p => quantile(s, p).value;
  return { n: s.length, min: s[0], p25: q(0.25), median: median(s).value, mean: s.reduce((a, b) => a + b, 0) / s.length, p75: q(0.75), p90: q(0.9), p95: q(0.95), max: s.at(-1) };
}
export const restPercentiles = vals => { const s = sorted(vals); return Object.fromEntries(LIMITS.percentiles.map(p => [`p${p}`, s.length ? quantile(s, p / 100).value : null])); };

const f3 = v => (isNum(v) ? Number(v.toPrecision(4)).toString() : '—');

/** 「EMG 活動差異不明顯」的判讀依據（逐次）。文字只描述數值關係，不推論肌肉出力。 */
export function emgBasisZh(s, p, nAction, nRest) {
  const ref = `休息 RMS 的 P${p.emg_rest_percentile}`;
  if (s.emg_status === 'insufficient') return `資料不足：動作區段有效 RMS 樣本 ${nAction}、休息區段 ${nRest}（規則要求各至少 ${RULE_PARAMS.emg_min_valid_samples} 個，且時間涵蓋率 ≥ ${RULE_PARAMS.emg_min_coverage * 100}%；或沒有對應的休息區段／EMG 資料不可用）。不判定。`;
  const rel = s.emg_status === 'clear' ? '>' : '≤';
  const head = `動作 RMS 中位數 ${f3(s.emg_active_median)} ${rel} ${ref} ${f3(s.emg_rest_ref)}（差 ${f3(s.emg_margin)} ADC counts；動作 n=${nAction}、休息 n=${nRest}）`;
  return s.emg_status === 'clear'
    ? `${head} → 動作區段的 RMS 高於休息區段所選百分位。`
    : `${head} → 依規則歸類為「EMG 活動差異不明顯」：只表示動作區段的 RMS 中位數沒有高於休息區段的 P${p.emg_rest_percentile}；不代表肌肉沒有出力（RMS 也受電極位置、增益、動作方式與休息區段本身的活動程度影響）。`;
}

/** EMG 驗證數值：每次動作／休息的描述統計、休息參考百分位、判定依據；另含合併後的動作／休息分佈。 */
export function emgValidation(entry, params) {
  const p = validationParams(params);
  const res = evaluateSandbox(entry.inputs, p, { withV01: false });
  const rms = entry.inputs.rms, mav = entry.inputs.rms ? entry.series.mav : null;
  const strokes = res.strokes.map(s => {
    const a = s.action, r = s.rest;
    const av = rms ? valuesIn(rms, [a]) : [], rv = rms && r ? valuesIn(rms, [r]) : [];
    const am = mav ? valuesIn(mav, [a]) : [], rm = mav && r ? valuesIn(mav, [r]) : [];
    return { index: s.index, status: s.emg_status, action: a, rest: r,
      rms: { action: describe(av), rest: describe(rv), rest_ref: restPercentiles(rv), active_median: s.emg_active_median, rest_ref_value: s.emg_rest_ref, ratio_to_ref: s.emg_ratio_to_ref, margin: s.emg_margin },
      mav: mav ? { action: describe(am), rest: describe(rm) } : null,
      basis_zh: emgBasisZh(s, p, av.length, rv.length) };
  });
  const allAction = strokes.flatMap(s => (rms ? valuesIn(rms, [s.action]) : [])), allRest = strokes.flatMap(s => (rms && s.rest ? valuesIn(rms, [s.rest]) : []));
  return { params: p, available: !!rms, unavailable_zh: rms ? null : (entry.inputs.emg_validity?.reason ?? 'EMG 資料不可用'), has_mav: !!entry.series.mav, strokes,
    pooled: { action: describe(allAction), rest: describe(allRest), rest_ref: restPercentiles(allRest), action_values: allAction, rest_values: allRest },
    counts: { weak: res.emg.weak, clear: res.emg.clear, insufficient: res.emg.insufficient, strokes: strokes.length }, reference: res.emg.reference };
}

// ─── 六次實驗並排 ────────────────────────────────────────────────────

const joinPairs = (arr, f) => arr.map(f).join('｜');
const r2 = v => (isNum(v) ? Number(v.toFixed(2)) : null);
const r3 = v => (isNum(v) ? Number(v.toFixed(3)) : null);

/** 資料品質狀態：通道有效性＋警告數。 */
export function qualityOf(m) {
  const ve = m.validity.emg, vi = m.validity.imu;
  const warn = [...(ve.warnings ?? []).map(w => `EMG：${w.zh}`), ...(vi.warnings ?? []).map(w => `IMU：${w.zh}`)];
  const bad = !ve.usable || !vi.usable;
  const status = bad ? 'unusable_channel' : warn.length ? 'valid_with_warnings' : 'valid';
  return { status, emg: ve.status, imu: vi.status, warnings: warn, zh: { valid: '資料有效', valid_with_warnings: `有效，但有 ${warn.length} 項警告`, unusable_channel: '有通道不可用' }[status] };
}

export const CROSS_HEADERS = ['source', 'experiment', 'date', 'measured_at', 'rules_custom_is_v01',
  'v01_imu_alerts', 'custom_imu_alerts', 'v01_imu_transient', 'custom_imu_transient', 'v01_imu_alert_s', 'custom_imu_alert_s', 'v01_imu_strokes_involved', 'custom_imu_strokes_involved',
  'max_abs_rel_roll_deg', 'max_abs_rel_roll_per_stroke_deg', 'v01_exceed_time_ratio', 'custom_exceed_time_ratio',
  'action_rms_median_of_strokes', 'action_rms_median_per_stroke', 'rest_rms_p50', 'rest_rms_p75', 'rest_rms_p90', 'rest_rms_p95', 'custom_rest_rms_p50', 'custom_rest_rms_p75', 'custom_rest_rms_p90', 'custom_rest_rms_p95',
  'v01_emg_weak', 'custom_emg_weak', 'v01_emg_clear', 'custom_emg_clear', 'v01_emg_insufficient', 'custom_emg_insufficient', 'strokes',
  'v01_final_none', 'custom_final_none', 'quality_status', 'emg_validity', 'imu_validity', 'quality_warnings'];

/** 單次實驗在 V0.1 與使用者自訂參數下的並排列（扁平，可直接輸出 CSV）。 */
export function crossRow(entry, customParams) {
  const custom = validationParams(customParams ?? V01);
  const iv0 = imuValidation(entry, V01), ivC = imuValidation(entry, custom);
  const ev0 = emgValidation(entry, V01), evC = emgValidation(entry, custom);
  const q = qualityOf(entry.m);
  const sb0 = evaluateSandbox(entry.inputs, V01, { withV01: false }), sbC = evaluateSandbox(entry.inputs, custom, { withV01: false });
  const actMed = ev0.strokes.map(s => s.rms.active_median).filter(isNum);
  return {
    source: entry.source, experiment: entry.label, date: entry.date, measured_at: entry.time, rules_custom_is_v01: isV01Params(custom),
    v01_imu_alerts: iv0.alert_count, custom_imu_alerts: ivC.alert_count, v01_imu_transient: iv0.transient_count, custom_imu_transient: ivC.transient_count,
    v01_imu_alert_s: r3(iv0.alert_time_s), custom_imu_alert_s: r3(ivC.alert_time_s), v01_imu_strokes_involved: iv0.strokes_involved, custom_imu_strokes_involved: ivC.strokes_involved,
    max_abs_rel_roll_deg: r2(iv0.max_abs_rel_roll), max_abs_rel_roll_per_stroke_deg: joinPairs(iv0.per_stroke, s => `S${s.index}:${isNum(s.max_abs_delta) ? s.max_abs_delta.toFixed(1) : '—'}`),
    v01_exceed_time_ratio: r3(iv0.exceed_all.ratio), custom_exceed_time_ratio: r3(ivC.exceed_all.ratio),
    action_rms_median_of_strokes: actMed.length ? r3(median(actMed).value) : null, action_rms_median_per_stroke: joinPairs(ev0.strokes, s => `S${s.index}:${isNum(s.rms.active_median) ? s.rms.active_median.toFixed(2) : '—'}`),
    rest_rms_p50: r3(ev0.pooled.rest_ref.p50), rest_rms_p75: r3(ev0.pooled.rest_ref.p75), rest_rms_p90: r3(ev0.pooled.rest_ref.p90), rest_rms_p95: r3(ev0.pooled.rest_ref.p95),
    custom_rest_rms_p50: r3(evC.pooled.rest_ref.p50), custom_rest_rms_p75: r3(evC.pooled.rest_ref.p75), custom_rest_rms_p90: r3(evC.pooled.rest_ref.p90), custom_rest_rms_p95: r3(evC.pooled.rest_ref.p95),
    v01_emg_weak: ev0.counts.weak, custom_emg_weak: evC.counts.weak, v01_emg_clear: ev0.counts.clear, custom_emg_clear: evC.counts.clear, v01_emg_insufficient: ev0.counts.insufficient, custom_emg_insufficient: evC.counts.insufficient,
    strokes: sb0.strokes.length, v01_final_none: sb0.counts.final_none, custom_final_none: sbC.counts.final_none,
    quality_status: q.status, emg_validity: q.emg, imu_validity: q.imu, quality_warnings: q.warnings.join('；'),
  };
}
export const crossRows = (entries, customParams) => entries.map(e => crossRow(e, customParams));

/** 匯出 JSON 的結構（含參數、版本與說明；不含原始樣本）。 */
export function crossJson(entries, customParams, { generatedAt = null } = {}) {
  const custom = validationParams(customParams ?? V01);
  return { schema: 'liftsync-historical-validation-v0.3.1', version: VALIDATION_VERSION, generated_at: generatedAt, rules_baseline: 'Warning Rules V0.1', v01_params: V01, custom_params: custom, custom_is_v01: isV01Params(custom),
    notes_zh: VALIDATION_NOTES_ZH, experiments: crossRows(entries, custom) };
}

export const FINAL_ZH = FINAL_STATUS_ZH;

export const VALIDATION_NOTES_ZH = Object.freeze([
  '本頁把每個警示還原成實際量測數值（相對 Roll、RMS 區段統計）；所有數字都是描述性統計。',
  '沒有影片人工標註或其他獨立標準答案時，不計算準確率、靈敏度或特異度；也不因警示比例較低就說某個門檻較好。',
  'Roll 是裝置相對角度，不是人體後仰角度；在座標軸向確認前不可解讀為姿勢。',
  '「EMG 活動差異不明顯」只代表動作區段 RMS 中位數沒有高於休息區段所選百分位；不代表肌肉沒有出力。',
  'EMG 與 IMU 使用瀏覽器接收時間軸對齊，不是硬體同步；兩者取樣率不同，最近樣本之間有時間差。',
  '分段（動作／休息）來自 markers 的提示排程，不是實際觀察到的動作；沒有影片標註前不可說某一刻「正在划船」。',
]);
