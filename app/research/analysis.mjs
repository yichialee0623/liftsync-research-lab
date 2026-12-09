// 實驗分析：區間描述統計、回合彙總、同肌肉同配置比較（純函式）。
// 原則：
//   * 人工觀察區間（manual_observation）與提示時間區間（scheduled_cue）分開保存、分開計算，不互相轉換。
//   * 只計算該格式可取得的指標；舊格式沒有 MAV/RMS，不從平均 ADC 推算。
//   * 不同肌肉一律分組，不放在同一比較表；同肌肉但配置不同也不比較。
//   * 統計沿用 stats.mjs：缺值不補 0、樣本標準差 ddof=1、IQR 為 R-7 線性插值、區間採左閉右開 [start, end)。
//   * 比值與差值只是描述，不是門檻，也不是動作正確性判定。
import { summarize, mean as meanOf, fmt } from '../analysis/stats.mjs';

export const ANALYSIS_VERSION = 'research-analysis-0.1.0';

export const KIND_ZH = Object.freeze({ action: '動作', rest: '休息' });
export const BASIS = Object.freeze({ MANUAL: 'manual_observation', CUE: 'scheduled_cue' });
export const BASIS_ZH = Object.freeze({ manual_observation: '人工觀察（自訊號圖選取，未經影片核對）', scheduled_cue: '提示時間（預定指令，非觀察到的動作）' });
export const SOURCE_KIND_ZH = Object.freeze({ real_declared: '真實量測（使用者宣告，未驗證）', synthetic: '合成（SYNTHETIC）', unknown: '來源不明' });
export const PURPOSE_ZH = Object.freeze({ experiment: '實驗', background: '背景／對照', troubleshooting: '異常排查', unverified: '用途未確認' });

/** 上游 70 秒提示協議（rowing-cues.mjs ROW_PLAN）。這是預定指令時程，不是觀察到的動作。 */
export const PROTOCOL_70S = Object.freeze({
  name: 'rowing_still10_5x7s_3s_still10_v2',
  segments: Object.freeze([
    { start: 0, end: 10, kind: 'rest', label: '開始靜止' },
    ...Array.from({ length: 5 }, (_, i) => [
      { start: 10 + i * 10, end: 17 + i * 10, kind: 'action', label: `第${i + 1}次動作` },
      { start: 17 + i * 10, end: 20 + i * 10, kind: 'rest', label: `第${i + 1}次休息` }]).flat(),
    { start: 60, end: 70, kind: 'rest', label: '結束靜止' },
  ]),
});

// ─── 指標 ─────────────────────────────────────────────────────────────
const METRIC_DEFS = {
  emg: [
    { key: 'rms_adc', zh: 'RMS（板端窗值）', unit: 'ADC counts', amplitude: true, note: '每筆是板端 32 讀值窗的 RMS；區間平均是「窗 RMS 的平均」，不是把區間內逐點重算 RMS' },
    { key: 'mav_adc', zh: 'MAV（板端窗值）', unit: 'ADC counts', amplitude: true, note: '每筆是板端 32 讀值窗的 MAV' },
    { key: 'abs_difference', zh: '|difference|（平均 ADC 差值的絕對值）', unit: 'ADC counts', amplitude: true, derived: true, note: '由 |emg_adc − baseline| 計算；每筆 emg_adc 已是 32 讀值平均，正負互抵後再取絕對值，不等於 MAV' },
    { key: 'difference', zh: 'difference（帶符號）', unit: 'ADC counts', amplitude: false, note: '平均 ADC − baseline；動作時可能接近 0（正負互抵）' },
    { key: 'emg_adc', zh: '平均 ADC', unit: 'ADC counts', amplitude: false, note: '每筆 32 讀值平均' },
  ],
  imu: [
    { key: 'pitch', zh: 'pitch（裝置相對）', unit: 'deg', amplitude: false, note: '裝置相對傾角；非關節角或軀幹角' },
    { key: 'roll', zh: 'roll（裝置相對）', unit: 'deg', amplitude: false, note: '裝置相對傾角；非關節角或軀幹角' },
    { key: 'ax_g', zh: '加速度 X', unit: 'g', amplitude: false, note: '含重力與否依韌體' }, { key: 'ay_g', zh: '加速度 Y', unit: 'g', amplitude: false, note: '含重力與否依韌體' }, { key: 'az_g', zh: '加速度 Z', unit: 'g', amplitude: false, note: '含重力與否依韌體' },
    { key: 'gx_dps', zh: '角速度 X', unit: 'deg/s', amplitude: false, note: '角速度不是角度' }, { key: 'gy_dps', zh: '角速度 Y', unit: 'deg/s', amplitude: false, note: '角速度不是角度' }, { key: 'gz_dps', zh: '角速度 Z', unit: 'deg/s', amplitude: false, note: '角速度不是角度' },
  ],
};
const hasVals = (ch, k) => !!ch?.cols?.[k]?.values?.some(v => v !== null);

/** 此通道可取得的指標（依實際有值的欄位決定）。 */
export function metricsFor(ch) {
  if (!ch) return [];
  return METRIC_DEFS[ch.id].filter(m => (m.key === 'abs_difference' ? hasVals(ch, 'difference') || (hasVals(ch, 'emg_adc') && hasVals(ch, 'baseline')) : hasVals(ch, m.key))).map(m => ({ ...m, channel: ch.id }));
}
export function metricDef(key) { for (const [channel, list] of Object.entries(METRIC_DEFS)) { const m = list.find(x => x.key === key); if (m) return { ...m, channel }; } return null; }

/** 取指標數列（衍生指標即時計算；缺值保持 null）。 */
export function metricValues(ch, key) {
  if (key === 'abs_difference') {
    if (hasVals(ch, 'difference')) return ch.cols.difference.values.map(v => (v === null ? null : Math.abs(v)));
    const a = ch.cols.emg_adc.values, b = ch.cols.baseline.values;
    return a.map((v, i) => (v === null || b[i] === null ? null : Math.abs(v - b[i])));
  }
  return ch.cols[key]?.values ?? [];
}

// ─── 區間 ─────────────────────────────────────────────────────────────
let seq = 0;
export function newIntervalId(prefix = 'iv') { seq = (seq + 1) % 1e6; return `${prefix}_${Date.now().toString(36)}_${seq.toString(36)}`; }

/** 驗證單一區間。回傳錯誤訊息字串陣列（空 = 通過）。 */
export function validateInterval(iv, { min = -Infinity, max = Infinity } = {}) {
  const e = [];
  if (!['action', 'rest'].includes(iv?.kind)) e.push('類別必須是「動作」或「休息」');
  if (![BASIS.MANUAL, BASIS.CUE].includes(iv?.basis)) e.push('依據必須是人工觀察或提示時間');
  if (!Number.isFinite(iv?.start_s) || !Number.isFinite(iv?.end_s)) e.push('起訖必須是數字（秒）');
  else {
    if (iv.end_s <= iv.start_s) e.push('終點必須大於起點');
    if (iv.start_s < min - 1e-9 || iv.end_s > max + 1e-9) e.push(`起訖需位於資料範圍 ${fmt(min, 6)}–${fmt(max, 6)} 秒內`);
  }
  return e;
}
/** 同一依據內的區間不可重疊（不同依據可重疊，因為提示與觀察本來就是兩回事）。 */
export function findOverlap(list, iv) {
  return list.find(o => o.id !== iv.id && o.basis === iv.basis && iv.start_s < o.end_s && iv.end_s > o.start_s) ?? null;
}

/** 由提示標記建立提示區間：每個提示到下一個提示為止。靜止歸為休息類別但保留原文字。 */
export function cueIntervalsFromMarkers(markers, { endS = null } = {}) {
  const cues = (markers ?? []).filter(m => m.basis === 'scheduled_cue' && m.phase).sort((a, b) => a.t_s - b.t_s);
  const out = [];
  cues.forEach((m, i) => {
    if (m.phase === 'complete') return;
    const next = cues[i + 1]?.t_s ?? endS;
    if (!Number.isFinite(next) || next <= m.t_s) return;
    out.push({ id: newIntervalId('cue'), basis: BASIS.CUE, kind: m.phase === 'action' ? 'action' : 'rest', start_s: m.t_s, end_s: next, label: m.label, source: m.source ?? 'markers', basis_note: m.basis_note ?? '' });
  });
  return out;
}
/** 由 70 秒提示協議模板建立提示區間（使用者指定協議起點在資料時間軸的秒數）。 */
export function cueIntervalsFromTemplate(startS) {
  if (!Number.isFinite(startS)) throw new Error('協議起點必須是數字（秒）');
  return PROTOCOL_70S.segments.map(s => ({ id: newIntervalId('cue'), basis: BASIS.CUE, kind: s.kind, start_s: startS + s.start, end_s: startS + s.end, label: s.label + '（模板）', source: 'template_70s', basis_note: `依 ${PROTOCOL_70S.name} 模板，起點 ${fmt(startS, 6)} s；只代表預定指令時程` }));
}

// ─── 統計 ─────────────────────────────────────────────────────────────
function medianDt(t) { const d = []; let p = null; for (const x of t) { if (x === null) continue; if (p !== null && x > p) d.push(x - p); p = x; } d.sort((a, b) => a - b); return d.length ? d[d.length >> 1] : null; }

/**
 * 單一區間、單一指標的描述統計。
 * @param ch 通道；@param key 指標；@param iv 區間（run 時間軸，秒）
 * @param opts.offset_s 通道時間 → run 時間的偏移（IMU 分檔時使用）；opts.exclude Set（列索引，排除品質旗標列）
 */
export function intervalStats(ch, key, iv, { offset_s = 0, exclude = null } = {}) {
  const t = ch.time.t, vals = metricValues(ch, key);
  const tt = t.map(x => (x === null ? null : x + offset_s));
  let first = null, last = null;
  for (const x of tt) if (x !== null) { if (first === null || x < first) first = x; if (last === null || x > last) last = x; }
  const inRows = []; let excluded = 0, timeMissing = 0;
  tt.forEach((x, i) => {
    if (x === null) { timeMissing++; return; }
    if (x >= iv.start_s && x < iv.end_s) { if (exclude?.has(i)) excluded++; else inRows.push(i); }
  });
  const values = inRows.map(i => vals[i]);
  const s = summarize(values, { mode: 'relative' });
  const dur = iv.end_s - iv.start_s, dt = medianDt(tt);
  const partial = first === null || iv.start_s < first - (dt ?? 0) || iv.end_s > last + (dt ?? 0);
  return {
    metric: key, channel: ch.id, interval_id: iv.id, kind: iv.kind, basis: iv.basis, start_s: iv.start_s, end_s: iv.end_s, duration_s: dur,
    n_rows: inRows.length + excluded, n_valid: s.n_valid, n_missing: s.n_missing, n_excluded_flagged: excluded,
    expected_rows: dt ? Math.round(dur / dt) : null, coverage: dt && dur > 0 ? Math.min(1, (s.n_valid * dt) / dur) : null, partial,
    mean: s.mean.value, median: s.median.value, sd: s.std_sample.value, q1: s.q1.value, q3: s.q3.value, iqr: s.iqr.value, min: s.min, max: s.max,
    range: s.min === null ? null : s.max - s.min,
    reasons: { mean: s.mean.reason, sd: s.std_sample.reason, iqr: s.iqr.reason },
    _values: values,
  };
}

/**
 * 回合彙總：每個類別（動作／休息）的逐區間統計、合併樣本統計、區間平均的平均（等權）。
 * @returns {{per_interval:[], by_kind:{action,rest}, contrast}}
 */
export function runSummary(run, key, basis, { excludeFlagged = false } = {}) {
  const def = metricDef(key); if (!def) throw new Error('未知指標 ' + key);
  const src = def.channel === 'emg' ? run.emg : run.imu;
  const intervals = (basis === BASIS.MANUAL ? run.manual_intervals : run.cue_intervals) ?? [];
  if (!src?.channel) return { available: false, reason: `此回合沒有 ${def.channel.toUpperCase()} 通道`, per_interval: [], by_kind: {}, contrast: null };
  if (!metricsFor(src.channel).some(m => m.key === key)) return { available: false, reason: `此格式沒有 ${def.zh}`, per_interval: [], by_kind: {}, contrast: null };
  const offset_s = def.channel === 'imu' ? (run.imu_offset_s ?? 0) : 0;
  const exclude = excludeFlagged ? src.qc?.flagged_rows?.[def.channel] ?? null : null;
  const per = intervals.slice().sort((a, b) => a.start_s - b.start_s).map(iv => intervalStats(src.channel, key, iv, { offset_s, exclude }));
  const by_kind = {};
  for (const kind of ['action', 'rest']) {
    const list = per.filter(p => p.kind === kind);
    const pooled = summarize(list.flatMap(p => p._values), { mode: 'relative' });
    const means = list.map(p => p.mean);
    const mom = meanOf(means);
    by_kind[kind] = {
      n_intervals: list.length, n_intervals_with_mean: means.filter(m => m !== null).length,
      pooled: { n_valid: pooled.n_valid, n_missing: pooled.n_missing, mean: pooled.mean.value, median: pooled.median.value, sd: pooled.std_sample.value, iqr: pooled.iqr.value, min: pooled.min, max: pooled.max, sd_reason: pooled.std_sample.reason },
      mean_of_interval_means: mom.value,
      sd_of_interval_means: summarize(means, { mode: 'relative' }).std_sample.value,
    };
  }
  const a = by_kind.action?.mean_of_interval_means, r = by_kind.rest?.mean_of_interval_means;
  let contrast = null;
  if (a !== null && a !== undefined && r !== null && r !== undefined) {
    contrast = { difference: a - r, ratio: def.amplitude && r > 0 ? a / r : null, ratio_reason: def.amplitude ? (r > 0 ? null : '休息平均 ≤ 0，比值無意義') : '非幅度指標（角度、帶符號值）不計比值，只列差值' };
  }
  return { available: true, metric: key, basis, offset_s, exclude_flagged: excludeFlagged, per_interval: per, by_kind, contrast };
}

// ─── 比較 ─────────────────────────────────────────────────────────────
const norm = s => String(s ?? '').trim().replace(/\s+/g, ' ');
export const groupKey = run => `${norm(run.muscle)}｜${norm(run.configuration)}`;

/**
 * 同肌肉、同配置的回合比較。不同肌肉或不同配置分在不同組，組間不比較。
 * @returns {{groups:[{muscle, configuration, runs:[{run_id,label,summary,format_ids}], notes:[]}], excluded:[{run_id,label,reason}]}}
 */
export function compareRuns(runs, key, basis, opts = {}) {
  const groups = new Map(), excluded = [];
  for (const run of runs) {
    if (!norm(run.muscle)) { excluded.push({ run_id: run.id, label: run.label, reason: '未填肌肉，不納入比較' }); continue; }
    if (!norm(run.configuration)) { excluded.push({ run_id: run.id, label: run.label, reason: '未填配置（貼點／裝置／負重等），不納入比較' }); continue; }
    const s = runSummary(run, key, basis, opts);
    if (!s.available) { excluded.push({ run_id: run.id, label: run.label, reason: s.reason }); continue; }
    if (!s.by_kind.action?.n_intervals && !s.by_kind.rest?.n_intervals) { excluded.push({ run_id: run.id, label: run.label, reason: `沒有${BASIS_ZH[basis].split('（')[0]}區間` }); continue; }
    const k = groupKey(run);
    if (!groups.has(k)) groups.set(k, { key: k, muscle: norm(run.muscle), configuration: norm(run.configuration), runs: [], notes: [] });
    const def = metricDef(key); const src = def.channel === 'emg' ? run.emg : run.imu;
    groups.get(k).runs.push({ run_id: run.id, label: run.label, source_kind: run.source_kind, purpose: run.purpose, format_id: src.dataset.format.id, time_basis: src.channel.time.basis, summary: s });
  }
  const out = [...groups.values()].sort((a, b) => a.key.localeCompare(b.key, 'zh-Hant'));
  for (const g of out) {
    const fmts = new Set(g.runs.map(r => r.format_id)), kinds = new Set(g.runs.map(r => r.source_kind));
    if (fmts.size > 1) g.notes.push(`組內格式不同（${[...fmts].join('、')}）：輸出節奏與欄位定義可能不同，比較前請確認韌體版本。`);
    if (kinds.size > 1) g.notes.push(`組內資料來源類別不同（${[...kinds].map(k => SOURCE_KIND_ZH[k] ?? k).join('、')}）：合成與真實資料不可混合下結論。`);
    if (g.runs.length < 2) g.notes.push('此組只有 1 個回合，無法比較回合間差異。');
    if (g.runs.length >= 2) {
      const am = g.runs.map(r => r.summary.by_kind.action?.mean_of_interval_means ?? null);
      const s = summarize(am, { mode: 'relative' });
      g.between_runs = { action_mean_of_means: { n: s.n_valid, mean: s.mean.value, sd: s.std_sample.value, cv: s.mean.value && s.std_sample.value !== null ? s.std_sample.value / Math.abs(s.mean.value) : null } };
    }
  }
  const muscles = new Set(out.map(g => g.muscle));
  return { metric: key, basis, groups: out, excluded, muscles: [...muscles], separated_by_muscle: muscles.size > 1 };
}

// ─── 匯出列 ───────────────────────────────────────────────────────────
export const STATS_HEADERS = ['scope', 'run_id', 'run_label', 'muscle', 'configuration', 'source_kind', 'purpose', 'channel', 'metric', 'unit', 'basis', 'kind', 'interval_id', 'interval_label',
  'start_s', 'end_s', 'duration_s', 'n_rows', 'n_valid', 'n_missing', 'n_excluded_flagged', 'coverage', 'partial', 'mean', 'median', 'sd_ddof1', 'q1', 'q3', 'iqr_r7', 'min', 'max', 'range',
  'n_intervals', 'mean_of_interval_means', 'sd_of_interval_means', 'contrast_difference', 'contrast_ratio', 'exclude_flagged', 'time_basis', 'format_id', 'file_sha256', 'analysis_version'];

/** 產生統計 CSV 列（逐區間 + 類別合併 + 類別區間平均）。 */
export function statsRows(runs, metricKeys, bases, opts = {}) {
  const rows = [];
  for (const run of runs) for (const key of metricKeys) for (const basis of bases) {
    const s = runSummary(run, key, basis, opts); if (!s.available || !s.per_interval.length) continue;
    const def = metricDef(key), src = def.channel === 'emg' ? run.emg : run.imu;
    const ivMap = new Map(((basis === BASIS.MANUAL ? run.manual_intervals : run.cue_intervals) ?? []).map(i => [i.id, i]));
    const base = { run_id: run.id, run_label: run.label, muscle: run.muscle, configuration: run.configuration, source_kind: run.source_kind, purpose: run.purpose, channel: def.channel, metric: key, unit: def.unit, basis, exclude_flagged: !!opts.excludeFlagged, time_basis: src.channel.time.basis, format_id: src.dataset.format.id, file_sha256: src.dataset.source.sha256, analysis_version: ANALYSIS_VERSION };
    for (const p of s.per_interval) rows.push({ ...base, scope: 'interval', kind: p.kind, interval_id: p.interval_id, interval_label: ivMap.get(p.interval_id)?.label ?? '', start_s: p.start_s, end_s: p.end_s, duration_s: p.duration_s, n_rows: p.n_rows, n_valid: p.n_valid, n_missing: p.n_missing, n_excluded_flagged: p.n_excluded_flagged, coverage: p.coverage, partial: p.partial, mean: p.mean, median: p.median, sd_ddof1: p.sd, q1: p.q1, q3: p.q3, iqr_r7: p.iqr, min: p.min, max: p.max, range: p.range });
    for (const kind of ['action', 'rest']) {
      const k = s.by_kind[kind]; if (!k?.n_intervals) continue;
      rows.push({ ...base, scope: 'kind_pooled', kind, n_valid: k.pooled.n_valid, n_missing: k.pooled.n_missing, mean: k.pooled.mean, median: k.pooled.median, sd_ddof1: k.pooled.sd, iqr_r7: k.pooled.iqr, min: k.pooled.min, max: k.pooled.max, n_intervals: k.n_intervals });
      rows.push({ ...base, scope: 'kind_mean_of_interval_means', kind, n_intervals: k.n_intervals_with_mean, mean_of_interval_means: k.mean_of_interval_means, sd_of_interval_means: k.sd_of_interval_means });
    }
    if (s.contrast) rows.push({ ...base, scope: 'action_vs_rest', contrast_difference: s.contrast.difference, contrast_ratio: s.contrast.ratio });
  }
  return rows;
}
export const rowsToArrays = rows => rows.map(r => STATS_HEADERS.map(h => r[h] ?? null));
