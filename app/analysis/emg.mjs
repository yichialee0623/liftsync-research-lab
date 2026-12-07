// EMG 窗口摘要（純函式）。所有幅度單位為 ADC counts。
// Window 約定：起訖 [start,end)（左閉右開，以 sample index 計）；最後不足窗保留為 partial，
// 並記錄 sample_count、expected_count、coverage。缺值不補 0。
import { mean, mav, rms, splitValid, minMax, relativeToBaseline } from './stats.mjs';

// 韌體警示設定（來源：Phase 0 §5；為工程警示，不是品質判定標準）
export const RAIL_LOW_ADC = 10;     // ≤10  近下端點
export const RAIL_HIGH_ADC = 1000;  // ≥1000 近上端點
export const ADC_PROTOCOL_MAX = 1023; // 上游協定接受 0–1023 counts（解析度位元數與參考電壓未記錄）

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/**
 * 將樣本切成窗口。
 * @param {(number|null)[]} samples ADC counts（缺值 null）
 * @param {number} size 窗長（樣本數，正整數）
 * @param {number} [step=size] 步進（正整數；=size 為不重疊）
 */
export function windowize(samples, size, step = size) {
  if (!Number.isInteger(size) || size < 1) throw new RangeError('size 必須為正整數');
  if (!Number.isInteger(step) || step < 1) throw new RangeError('step 必須為正整數');
  const n = samples.length, wins = [];
  for (let start = 0; start < n; start += step) {
    const end = Math.min(start + size, n);          // [start,end)
    wins.push({ index: wins.length, start, end, expected_count: size, sample_count: end - start,
      partial: end - start < size, coverage: (end - start) / size });
    if (end === n) break; // 已涵蓋到尾端，不再產生只含重複尾巴的窗
  }
  return wins;
}

/** 單窗摘要：相對 baseline 的 difference / MAV / RMS，以及極值與近端點計數。 */
export function summarizeWindow(samples, win, baseline) {
  const seg = samples.slice(win.start, win.end);
  const { n_valid, n_missing } = splitValid(seg);
  const x = relativeToBaseline(seg, baseline);
  const valid = seg.filter(isNum);
  const mm = minMax(seg);
  return {
    ...win,
    n_valid, n_missing,
    valid_fraction: win.sample_count ? n_valid / win.sample_count : null,
    mean_adc: mean(seg),
    difference: mean(x),          // 帶符號：正負可互抵
    mav_adc: mav(x),
    rms_adc: rms(x),
    raw_min: mm.min, raw_max: mm.max,
    count_le10: valid.filter(v => v <= RAIL_LOW_ADC).length,
    count_ge1000: valid.filter(v => v >= RAIL_HIGH_ADC).length,
  };
}

export function summarizeWindows(samples, size, baseline, step = size) {
  return windowize(samples, size, step).map(w => summarizeWindow(samples, w, baseline));
}

/** 窗長改變後的筆數 / 覆蓋率摘要（S01）。covered_samples 為窗口區間聯集的樣本數。 */
export function windowCoverage(sampleCount, size, step = size) {
  const wins = windowize(new Array(sampleCount).fill(0), size, step);
  let covered = 0, reach = 0;
  for (const w of wins) { covered += Math.max(0, w.end - Math.max(w.start, reach)); reach = Math.max(reach, w.end); }
  const full = wins.filter(w => !w.partial).length;
  return {
    sample_count: sampleCount, window_size: size, step,
    windows: wins.length, full_windows: full, partial_windows: wins.length - full,
    covered_samples: covered, coverage: sampleCount ? covered / sampleCount : null,
    last_window_coverage: wins.length ? wins.at(-1).coverage : null,
  };
}

/**
 * 「窗 RMS 的平均」與「整段原始點重算 RMS」是不同的統計量（Phase 0 §5）。
 * 回傳兩者與差值，供教學對照。窗 RMS 平均採各窗等權。
 */
export function rmsDefinitionsCompared(samples, size, baseline) {
  const wins = summarizeWindows(samples, size, baseline);
  const winRms = wins.map(w => w.rms_adc.value).filter(isNum);
  const meanOfWindowRms = winRms.length ? winRms.reduce((a, b) => a + b, 0) / winRms.length : null;
  const whole = rms(relativeToBaseline(samples, baseline)).value;
  return { window_count: wins.length, mean_of_window_rms: meanOfWindowRms, rms_over_all_points: whole,
    difference: meanOfWindowRms !== null && whole !== null ? whole - meanOfWindowRms : null };
}

/** 時間換算僅用於教學：duration_ms = sampleCount / fs × 1000。fs 非正數 → null。 */
export function durationMs(sampleCount, fsHz) {
  return isNum(fsHz) && fsHz > 0 ? (sampleCount / fsHz) * 1000 : null;
}
