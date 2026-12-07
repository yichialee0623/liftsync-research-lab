// 描述統計與 EMG 幅度摘要（純函式，Node 與瀏覽器共用，無 DOM / 無 I/O）。
// 約定（詳見 docs/MATH_CONVENTIONS.md）：
//   * 缺值（null/undefined/NaN）不補 0；只對有效值計算，並回報 n_valid / n_missing。
//   * 樣本標準差 ddof=1；n<2 → 不可得（null，附原因），不回傳 0 或 NaN。
//   * 分位數 / IQR 採線性插值（R-7；等同 NumPy 'linear'、Excel QUARTILE.INC），版次 IQR_METHOD。
//   * MAV = mean(|x_i|)，RMS = sqrt(mean(x_i²))，x_i = 相對基準值（ADC counts）。
//   * 無法計算時回傳 {value:null, reason}，不拋例外、不回傳 NaN。

export const IQR_METHOD = 'linear_r7_v1';
export const STD_DDOF = 1;
export const STATS_VERSION = 'datalab-stats-0.1.0';

export const REASONS = Object.freeze({
  NO_VALID: 'no_valid_samples',
  NEED_TWO: 'need_at_least_2_valid_samples',
  NON_FINITE: 'non_finite_result',
  NO_BASELINE: 'baseline_missing_or_invalid',
});

const ok = value => ({ value, reason: null });
const na = reason => ({ value: null, reason });
const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** 取出有效值並計數。非有限數視為缺值（不當作 0）。 */
export function splitValid(values) {
  const valid = [];
  let missing = 0;
  for (const v of values ?? []) (isNum(v) ? valid.push(v) : missing++);
  return { valid, n_total: valid.length + missing, n_valid: valid.length, n_missing: missing };
}

function finalize(v) { return Number.isFinite(v) ? ok(v) : na(REASONS.NON_FINITE); }

export function mean(values) {
  const { valid } = splitValid(values);
  if (!valid.length) return na(REASONS.NO_VALID);
  // 先以最大值縮放，避免極大值加總溢位；對一般值結果與直接加總相同（容差見文件）。
  let sum = 0;
  for (const v of valid) sum += v;
  if (!Number.isFinite(sum)) {
    const scale = Math.max(...valid.map(Math.abs));
    let s2 = 0;
    for (const v of valid) s2 += v / scale;
    return finalize((s2 / valid.length) * scale);
  }
  return ok(sum / valid.length);
}

export function sortedValid(values) { return splitValid(values).valid.slice().sort((a, b) => a - b); }

export function median(values) {
  const s = sortedValid(values);
  if (!s.length) return na(REASONS.NO_VALID);
  const m = s.length >> 1;
  return ok(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}

/** 樣本標準差（ddof=1）。n_valid<2 → 不可得。兩段式（先求均值再求離差平方和）。 */
export function sampleStd(values) {
  const { valid } = splitValid(values);
  if (valid.length === 0) return na(REASONS.NO_VALID);
  if (valid.length < 2) return na(REASONS.NEED_TWO);
  const m = mean(valid).value;
  if (m === null) return na(REASONS.NON_FINITE);
  const scale = Math.max(...valid.map(v => Math.abs(v - m)));
  if (scale === 0) return ok(0);
  let ss = 0;
  for (const v of valid) { const d = (v - m) / scale; ss += d * d; }
  return finalize(scale * Math.sqrt(ss / (valid.length - STD_DDOF)));
}

/** 分位數，線性插值（R-7）：h=(n-1)p，q = s[⌊h⌋] + (h-⌊h⌋)(s[⌈h⌉]-s[⌊h⌋])。p∈[0,1]。 */
export function quantile(values, p) {
  if (!(isNum(p) && p >= 0 && p <= 1)) return na('p_out_of_range');
  const s = sortedValid(values);
  if (!s.length) return na(REASONS.NO_VALID);
  const h = (s.length - 1) * p;
  const lo = Math.floor(h), hi = Math.ceil(h);
  return finalize(lo === hi ? s[lo] : s[lo] + (h - lo) * (s[hi] - s[lo]));
}

/** IQR = Q3 − Q1（同上插值法）。n_valid<2 → 不可得（單點無離散度可言）。 */
export function iqr(values) {
  const { n_valid } = splitValid(values);
  if (n_valid === 0) return na(REASONS.NO_VALID);
  if (n_valid < 2) return na(REASONS.NEED_TWO);
  const q1 = quantile(values, 0.25), q3 = quantile(values, 0.75);
  if (q1.value === null || q3.value === null) return na(REASONS.NON_FINITE);
  return finalize(q3.value - q1.value);
}

/** 相對基準值：x_i = v_i − baseline（缺值維持缺值）。 */
export function relativeToBaseline(values, baseline) {
  return values.map(v => (isNum(v) ? v - baseline : null));
}

/** MAV = mean(|x_i|)，x_i 已為相對基準值。 */
export function mav(x) {
  const { valid } = splitValid(x);
  if (!valid.length) return na(REASONS.NO_VALID);
  return mean(valid.map(Math.abs));
}

/** RMS = sqrt(mean(x_i²))。以最大絕對值縮放避免平方溢位。 */
export function rms(x) {
  const { valid } = splitValid(x);
  if (!valid.length) return na(REASONS.NO_VALID);
  const scale = Math.max(...valid.map(Math.abs));
  if (scale === 0) return ok(0);
  let s = 0;
  for (const v of valid) { const r = v / scale; s += r * r; }
  return finalize(scale * Math.sqrt(s / valid.length));
}

export function minMax(values) {
  const s = sortedValid(values);
  return s.length ? { min: s[0], max: s[s.length - 1] } : { min: null, max: null };
}

/**
 * 小型數列計算器的完整摘要。
 * @param {(number|null)[]} values 輸入值（缺值=null）
 * @param {{mode:'relative'|'adc', baseline?:number|null}} opts
 *   mode='relative'：輸入本身就是 x_i（相對基準值），baseline 不使用。
 *   mode='adc'：輸入是 ADC counts，x_i = v_i − baseline；baseline 缺少時 MAV/RMS 不可得。
 */
export function summarize(values, { mode = 'relative', baseline = null } = {}) {
  const { n_total, n_valid, n_missing } = splitValid(values);
  const warnings = [];
  const out = {
    stats_version: STATS_VERSION,
    input_semantics: mode === 'adc' ? 'adc_counts_with_baseline' : 'relative_to_baseline_x_i',
    iqr_method: IQR_METHOD,
    std_ddof: STD_DDOF,
    n_total, n_valid, n_missing,
    baseline_used: null,
    mean: mean(values), median: median(values), std_sample: sampleStd(values),
    q1: quantile(values, 0.25), q3: quantile(values, 0.75), iqr: iqr(values),
    min: null, max: null,
    mean_x: null, mav: null, rms: null,
    warnings,
  };
  const mm = minMax(values); out.min = mm.min; out.max = mm.max;
  let x;
  if (mode === 'adc') {
    if (!isNum(baseline)) {
      out.mean_x = na(REASONS.NO_BASELINE); out.mav = na(REASONS.NO_BASELINE); out.rms = na(REASONS.NO_BASELINE);
      return out;
    }
    out.baseline_used = baseline;
    x = relativeToBaseline(values, baseline);
    if (values.some(v => isNum(v) && (v < 0 || v > 1023))) warnings.push('adc_value_outside_0_1023_protocol_range');
  } else {
    out.baseline_used = 0;
    x = values.map(v => (isNum(v) ? v : null));
  }
  out.x = x;
  out.mean_x = mean(x); out.mav = mav(x); out.rms = rms(x);
  return out;
}

/** 數值顯示：最多 sig 位有效數字，去除多餘 0；null → '—'（不顯示為 0）。 */
export function fmt(v, sig = 8) {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return '0';
  const s = Number(v.toPrecision(sig));
  const abs = Math.abs(s);
  return (abs >= 1e9 || abs < 1e-6) ? s.toExponential(Math.max(0, sig - 1)).replace(/\.?0+e/, 'e') : String(s);
}
