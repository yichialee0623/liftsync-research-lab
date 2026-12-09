// 實驗資料檢查站：品質檢查（純函式）。
// 狀態：
//   pass 通過 · warn 警示（資料可看，但分析時需注意）· fail 不一致（違反格式／協定，該列不可信）
//   na 無法評估（缺少必要欄位；不是通過）· info 資訊（非錯誤，例如此檔不含另一通道）
// 每項檢查保留：觸發條件（含參數值）、受影響列數／分母、問題所在時段（列號、原始行號、秒數）。
// 門檻是「工程警示設定」，沿用上游韌體／協定的值，不是經驗證的電極接觸、削波或動作標準。
import { TIME_BASIS } from './formats.mjs';

export const QC_VERSION = 'research-qc-0.1.0';
export const DEFAULT_PARAMS = Object.freeze({
  rail_low: 10,                 // 平均 ADC 或 raw_min ≤ 此值：近下端點（沿用上游韌體 count_le10 定義）
  rail_high: 1000,              // 平均 ADC 或 raw_max ≥ 此值：近上端點（沿用 count_ge1000 定義）
  gap_factor: 3,                // 相鄰時間差 > gap_factor × 中位數間隔：時間缺口
  mav_rms_tolerance: 0.002,     // MAV ≤ RMS + 容差（沿用上游 serial.mjs）
  diff_tolerance: 1e-6,         // |difference − (emg_adc − baseline)| 容許誤差
  imu_angle_limit: 720,         // |pitch|、|roll| 上限（沿用上游 IMUProtocol）
  max_spans: 50,                // 每項最多列出的時段數（其餘以總數表示）
});

export const STATUS_ZH = Object.freeze({ pass: '通過', warn: '警示', fail: '不一致', na: '無法評估', info: '資訊' });
const ORDER = { fail: 0, warn: 1, na: 2, info: 3, pass: 4 };

/** 列索引 → 連續區段（含列號、原始行號與秒數）。 */
export function toSpans(rows, ch, maxSpans = DEFAULT_PARAMS.max_spans) {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const spans = [];
  for (const i of sorted) {
    const last = spans.at(-1);
    if (last && i === last.row_to + 1) { last.row_to = i; last.n++; } else spans.push({ row_from: i, row_to: i, n: 1 });
  }
  const t = ch?.time?.t ?? [];
  const nearT = (i, dir) => { for (let k = i; k >= 0 && k < t.length; k += dir) if (t[k] !== null) return t[k]; return null; };
  const out = spans.map(s => ({
    row_from: s.row_from + 1, row_to: s.row_to + 1, n: s.n,       // 1 起算的資料列號
    line_from: ch?.row_lines?.[s.row_from] ?? null, line_to: ch?.row_lines?.[s.row_to] ?? null, // 原始檔行號
    t_from: t[s.row_from] ?? nearT(s.row_from, -1), t_to: t[s.row_to] ?? nearT(s.row_to, 1),
  }));
  return { spans: out.slice(0, maxSpans), total_spans: out.length, truncated: out.length > maxSpans, rows: sorted };
}

function check(base) { return { status: 'pass', count: 0, denominator: null, spans: [], total_spans: 0, truncated: false, detail_zh: '', na_reason_zh: null, rows: [], ...base }; }
function withRows(c, rows, ch, P, status) {
  const s = toSpans(rows, ch, P.max_spans);
  return { ...c, status: s.rows.length ? status : 'pass', count: s.rows.length, spans: s.spans, total_spans: s.total_spans, truncated: s.truncated, rows: s.rows };
}
const has = (ch, k) => !!ch?.cols?.[k] && ch.cols[k].values.some(v => v !== null);
const present = (ch, k) => !!ch?.cols?.[k];
const v = (ch, k) => ch.cols[k].values;
const na = (c, reason) => ({ ...c, status: 'na', na_reason_zh: reason });
const fmt = x => (x === null || x === undefined ? '—' : Number.isInteger(x) ? String(x) : Number(x.toPrecision(6)).toString());

function median(arr) { const s = arr.filter(Number.isFinite).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

// ─── 通用檢查 ──────────────────────────────────────────────────────────
function missingCheck(ch, required, optional, P) {
  const c = check({ id: `${ch.id}.missing`, channel: ch.id, title_zh: '缺值', trigger_zh: `必要欄（${required.join(', ')}）或已存在的數值欄出現空白、NaN、非數值，或該列欄位數與標題不符`, params: {} });
  const cols = [...required, ...optional.filter(k => present(ch, k))];
  const rows = [...ch.field_count_mismatch_rows];
  const per = [];
  for (const k of cols) {
    const col = ch.cols[k]; if (!col) continue;
    const bad = [...col.missing_rows, ...col.invalid_rows];
    if (bad.length) per.push(`${col.source_key ?? k}：空白或 NaN ${col.missing_rows.length}、非數值 ${col.invalid_rows.length}`);
    rows.push(...bad);
  }
  if (ch.field_count_mismatch_rows.length) per.push(`欄位數不符 ${ch.field_count_mismatch_rows.length} 列`);
  const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, 'warn');
  r.detail_zh = per.length ? per.join('；') + '。缺值不補 0，統計時排除並計數。' : `檢查 ${cols.length} 欄，無缺值。`;
  return r;
}

function deviceTimeKey(ch) { return present(ch, 'device_ms') ? 'device_ms' : ch.time.key; }

function timeResetCheck(ch, P) {
  const key = deviceTimeKey(ch);
  const c = check({ id: `${ch.id}.time_reset`, channel: ch.id, title_zh: '時間重置／倒退', trigger_zh: `${ch.cols[key]?.source_key ?? key}[i] ≤ 前一個有效值（時間未嚴格遞增）；或 device_epoch 改變（裝置重新連線）`, params: { time_column: ch.cols[key]?.source_key ?? key } });
  const vals = ch.cols[key]?.values ?? [];
  const rows = []; let prev = null;
  vals.forEach((x, i) => { if (x === null) return; if (prev !== null && x <= prev) rows.push(i); prev = x; });
  const notes = [];
  if (present(ch, 'device_epoch')) {
    const ep = v(ch, 'device_epoch'); let pe = null;
    ep.forEach((x, i) => { if (x === null) return; if (pe !== null && x !== pe) { rows.push(i); notes.push(`第 ${i + 1} 列 device_epoch ${pe}→${x}`); } pe = x; });
  }
  if (key !== ch.time.key && ch.time.basis === TIME_BASIS.HOST_SHARED) {
    let p2 = null, back = 0; ch.time.t.forEach(x => { if (x === null) return; if (p2 !== null && x < p2) back++; p2 = x; });
    if (back) notes.push(`主機接收時間倒退 ${back} 次`);
  }
  const r = withRows({ ...c, denominator: Math.max(0, vals.filter(x => x !== null).length - 1) }, rows, ch, P, 'fail');
  r.detail_zh = r.count ? `重置／倒退 ${r.count} 處。${notes.length ? notes.slice(0, 5).join('；') + '。' : ''}重置後的時間不可與前段直接相接。` : `以 ${c.params.time_column} 檢查，時間嚴格遞增。`;
  return r;
}

function seqCheck(ch, P) {
  const c = check({ id: `${ch.id}.seq_gap`, channel: ch.id, title_zh: '漏序（序號缺口）', trigger_zh: 'seq[i] − seq[i−1] > 1 為漏序（缺 seq 差−1 筆）；≤ 0 為序號重置', params: {} });
  if (!has(ch, 'seq')) return na(c, ch.id === 'emg' ? '此格式沒有 seq 欄（舊版 EMG 或部分匯出），無法判斷是否漏包；可參考「時間缺口」。' : '此 IMU 資料沒有 seq（三欄／九欄韌體不輸出序號；Session 匯出的 seq 欄為空），無法判斷漏序；可參考「時間缺口」。');
  const s = v(ch, 'seq'); const gapRows = [], resetRows = []; let missing = 0, prev = null;
  s.forEach((x, i) => { if (x === null) return; if (prev !== null) { const d = x - prev; if (d > 1) { gapRows.push(i); missing += d - 1; } else if (d <= 0) resetRows.push(i); } prev = x; });
  const r = withRows({ ...c, denominator: s.filter(x => x !== null).length }, [...gapRows, ...resetRows], ch, P, resetRows.length ? 'fail' : 'warn');
  r.detail_zh = r.count ? `缺口 ${gapRows.length} 處、估計缺 ${missing} 筆；序號重置 ${resetRows.length} 處。` : '序號連續。';
  r.metrics = { gaps: gapRows.length, missing_records: missing, resets: resetRows.length };
  return r;
}

function gapCheck(ch, P) {
  const t = ch.time.t, dts = [];
  let prev = null; const pairs = [];
  t.forEach((x, i) => { if (x === null) return; if (prev !== null && x > prev.x) { dts.push(x - prev.x); pairs.push([i, x - prev.x]); } prev = { x, i }; });
  const med = median(dts);
  const c = check({ id: `${ch.id}.time_gap`, channel: ch.id, title_zh: '時間缺口／停更', trigger_zh: `相鄰時間差 > ${P.gap_factor} × 中位數間隔${med !== null ? `（${fmt(med * 1000)} ms → 門檻 ${fmt(P.gap_factor * med * 1000)} ms）` : ''}`, params: { gap_factor: P.gap_factor, median_interval_ms: med === null ? null : med * 1000 } });
  if (med === null) return na(c, '有效時間點少於 2 個，無法估計間隔。');
  const rows = pairs.filter(([, d]) => d > P.gap_factor * med).map(([i]) => i);
  const r = withRows({ ...c, denominator: dts.length }, rows, ch, P, 'warn');
  // 以正向間隔總和估計（時間重置後的倒退段不計入），避免重置造成速率失真。
  const dur = dts.reduce((a, b) => a + b, 0);
  r.metrics = { median_interval_ms: med * 1000, output_rate_hz: dur > 0 ? dts.length / dur : null, duration_s: dur };
  r.detail_zh = `中位數間隔 ${fmt(med * 1000)} ms；輸出節奏約 ${fmt(r.metrics.output_rate_hz)} 筆/秒（描述檔案的輸出節奏，不是感測器取樣頻率）。` + (r.count ? `超過門檻 ${r.count} 處，最大間隔 ${fmt(Math.max(...pairs.map(p => p[1])) * 1000)} ms。` : '');
  return r;
}

// ─── EMG ──────────────────────────────────────────────────────────────
function emgChecks(ch, fmtId, generation, P) {
  const out = [];
  out.push(missingCheck(ch, [ch.time.key, 'emg_adc'], ['seq', 'device_ms', 'baseline', 'difference', 'mav_adc', 'rms_adc', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000'], P));
  out.push(timeResetCheck(ch, P));
  out.push(seqCheck(ch, P));
  out.push(gapCheck(ch, P));
  // 近端點（平均 ADC）
  {
    const c = check({ id: 'emg.rail_mean', channel: 'emg', title_zh: '近端點（平均 ADC）', trigger_zh: `emg_adc ≤ ${P.rail_low} 或 ≥ ${P.rail_high}（ADC 0–1023）`, params: { rail_low: P.rail_low, rail_high: P.rail_high } });
    const a = v(ch, 'emg_adc'); const rows = []; a.forEach((x, i) => { if (x !== null && (x <= P.rail_low || x >= P.rail_high)) rows.push(i); });
    const r = withRows({ ...c, denominator: a.filter(x => x !== null).length }, rows, ch, P, 'warn');
    r.detail_zh = (r.count ? `${r.count} 列（${fmt(100 * r.count / r.denominator)}%）平均 ADC 近端點。` : '平均 ADC 未近端點。') + '這是工程警示，不是已驗證的電極脫落或削波判定。平均值未近端點不代表 32 次讀值都未碰端點。';
    out.push(r);
  }
  // 近端點（板端原始窗）
  {
    const c = check({ id: 'emg.rail_raw', channel: 'emg', title_zh: '近端點（板端 32 讀值窗）', trigger_zh: `raw_min ≤ ${P.rail_low}、raw_max ≥ ${P.rail_high}、count_le10 > 0 或 count_ge1000 > 0`, params: { rail_low: P.rail_low, rail_high: P.rail_high } });
    const need = ['raw_min', 'raw_max', 'count_le10', 'count_ge1000'].filter(k => !has(ch, k));
    if (need.length) out.push(na(c, `缺少 ${need.join('、')}。${generation === 'legacy' || generation === 'samples' ? '舊版／samples 只有平均 ADC，無法推回 32 讀值內是否碰端點。' : ''}`));
    else {
      const [mn, mx, lo, hi] = ['raw_min', 'raw_max', 'count_le10', 'count_ge1000'].map(k => v(ch, k)); const rows = [];
      mn.forEach((_, i) => { if ((mn[i] !== null && mn[i] <= P.rail_low) || (mx[i] !== null && mx[i] >= P.rail_high) || (lo[i] ?? 0) > 0 || (hi[i] ?? 0) > 0) rows.push(i); });
      const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, 'warn');
      r.detail_zh = r.count ? `${r.count} 列（${fmt(100 * r.count / ch.n)}%）板端原始窗有近端點讀值。工程警示，未驗證為削波或接觸不良。` : '板端原始窗未出現近端點讀值。';
      out.push(r);
    }
  }
  // 基準變化
  {
    const c = check({ id: 'emg.baseline_change', channel: 'emg', title_zh: '基準變化', trigger_zh: 'baseline 與第一個有效值不同（同一回合基準應固定；新格式由開機握手給定）', params: {} });
    if (!has(ch, 'baseline')) out.push(na(c, '沒有 baseline 欄，無法確認基準是否改變；MAV／差值的參考點不明。'));
    else {
      const b = v(ch, 'baseline'); const ref = b.find(x => x !== null); const rows = []; const counts = new Map();
      b.forEach((x, i) => { if (x === null) return; counts.set(x, (counts.get(x) ?? 0) + 1); if (x !== ref) rows.push(i); });
      const r = withRows({ ...c, denominator: b.filter(x => x !== null).length, params: { reference_baseline: ref } }, rows, ch, P, 'warn');
      const list = [...counts.entries()].slice(0, 10).map(([k, n]) => `${fmt(k)}（${n} 列）`).join('、');
      r.detail_zh = r.count ? `出現 ${counts.size} 個基準值：${list}${counts.size > 10 ? '…' : ''}。基準改變後的差值、MAV、RMS 不可與前段直接比較。` : `基準固定為 ${fmt(ref)}。`;
      r.metrics = { reference: ref, distinct: counts.size };
      out.push(r);
    }
  }
  // 差值一致性
  {
    const c = check({ id: 'emg.difference_consistency', channel: 'emg', title_zh: '差值一致性', trigger_zh: `|difference − (emg_adc − baseline)| > ${P.diff_tolerance}`, params: { diff_tolerance: P.diff_tolerance } });
    const need = ['baseline', 'difference'].filter(k => !has(ch, k));
    if (need.length) out.push(na(c, `缺少 ${need.join('、')}。`));
    else {
      const a = v(ch, 'emg_adc'), b = v(ch, 'baseline'), d = v(ch, 'difference'); const rows = [];
      a.forEach((x, i) => { if (x !== null && b[i] !== null && d[i] !== null && Math.abs(d[i] - (x - b[i])) > P.diff_tolerance) rows.push(i); });
      const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, generation === 'legacy' ? 'warn' : 'fail');
      r.detail_zh = r.count ? `${r.count} 列差值與 emg_adc − baseline 不符。${generation === 'legacy' ? '舊檔可能有四捨五入或不同算法，請向資料提供者確認。' : '新格式協定要求完全相等，這些列不可信。'}` : '差值皆等於 emg_adc − baseline。';
      out.push(r);
    }
  }
  // MAV/RMS 一致性
  {
    const c = check({ id: 'emg.mav_rms_consistency', channel: 'emg', title_zh: 'MAV／RMS 一致性', trigger_zh: `mav_adc < 0、rms_adc < 0、rms_adc > 1023 或 mav_adc > rms_adc + ${P.mav_rms_tolerance}（同一組數 MAV ≤ RMS）`, params: { mav_rms_tolerance: P.mav_rms_tolerance } });
    if (!has(ch, 'mav_adc') || !has(ch, 'rms_adc')) out.push(na(c, generation === 'legacy' || generation === 'samples' ? '此格式沒有板端 MAV/RMS。不能從平均 ADC 還原 MAV／RMS。' : '缺少 mav_adc 或 rms_adc。'));
    else {
      const m = v(ch, 'mav_adc'), r2 = v(ch, 'rms_adc'); const rows = [];
      m.forEach((x, i) => { const y = r2[i]; if (x === null || y === null) return; if (x < 0 || y < 0 || y > 1023 || x > y + P.mav_rms_tolerance) rows.push(i); });
      const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, 'fail');
      r.detail_zh = r.count ? `${r.count} 列違反 MAV ≤ RMS 或範圍，這些列不可信。` : 'MAV ≤ RMS，且數值在範圍內。';
      out.push(r);
    }
  }
  // 常數訊號
  {
    const a = v(ch, 'emg_adc').filter(x => x !== null);
    const c = check({ id: 'emg.constant_signal', channel: 'emg', title_zh: '常數訊號', trigger_zh: '所有有效 emg_adc 都相同（例如接地對照或未接電極）', params: {} });
    if (a.length < 2) out.push(na(c, '有效值少於 2 筆。'));
    else if (a.every(x => x === a[0])) out.push({ ...c, status: 'warn', count: a.length, denominator: a.length, detail_zh: `全部 ${a.length} 筆皆為 ${fmt(a[0])}。可能是接地對照、未接電極或通道未連線，不應當作肌肉活動資料。` });
    else out.push({ ...c, detail_zh: `範圍 ${fmt(Math.min(...a))}–${fmt(Math.max(...a))} ADC。` });
  }
  return out;
}

// ─── IMU ──────────────────────────────────────────────────────────────
const SIX = ['ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps'];
function imuChecks(ch, fmtId, P) {
  const out = [];
  const sixPresent = SIX.filter(k => present(ch, k));
  out.push(missingCheck(ch, [ch.time.key, 'pitch', 'roll'], ['device_ms', ...SIX], P));
  out.push(timeResetCheck(ch, P));
  out.push(seqCheck(ch, P));
  out.push(gapCheck(ch, P));
  {
    const c = check({ id: 'imu.angle_range', channel: 'imu', title_zh: '角度範圍', trigger_zh: `|pitch| 或 |roll| > ${P.imu_angle_limit}°（上游 IMUProtocol 視為無效）`, params: { imu_angle_limit: P.imu_angle_limit } });
    const p = v(ch, 'pitch'), r2 = v(ch, 'roll'); const rows = [];
    p.forEach((x, i) => { if ((x !== null && Math.abs(x) > P.imu_angle_limit) || (r2[i] !== null && Math.abs(r2[i]) > P.imu_angle_limit)) rows.push(i); });
    const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, 'fail');
    r.detail_zh = r.count ? `${r.count} 列超出範圍。` : '角度在協定範圍內。範圍合理不代表軸向或零點正確。';
    out.push(r);
  }
  {
    const c = check({ id: 'imu.six_axis', channel: 'imu', title_zh: '六軸欄位', trigger_zh: '九欄格式應有 ax/ay/az (g) 與 gx/gy/gz (°/s)', params: {} });
    if (fmtId === 'imu_raw_3col' || !sixPresent.some(k => has(ch, k))) out.push({ ...na(c, '三欄格式（或六軸欄全空），沒有加速度與角速度；只能分析 pitch/roll。'), status: 'na' });
    else {
      const rows = []; for (const k of SIX) if (present(ch, k)) rows.push(...ch.cols[k].missing_rows, ...ch.cols[k].invalid_rows);
      const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, 'warn');
      r.detail_zh = r.count ? `${r.count} 列六軸有缺值。` : '六軸欄位完整。加速度含重力與否依韌體，未確認。';
      out.push(r);
    }
  }
  {
    const c = check({ id: 'imu.zero_identity', channel: 'imu', title_zh: '零點身份', trigger_zh: 'zero_id 欄存在且有值；同回合內改變表示重新歸零', params: {} });
    if (!has(ch, 'zero_id')) out.push(na(c, '沒有 zero_id（上游目前不輸出），無法確認 pitch/roll 的零點與歸零時刻。角度只能視為裝置相對值。'));
    else {
      const z = v(ch, 'zero_id'); const ref = z.find(x => x !== null); const rows = []; z.forEach((x, i) => { if (x !== null && x !== ref) rows.push(i); });
      const r = withRows({ ...c, denominator: ch.n }, rows, ch, P, 'warn');
      r.detail_zh = r.count ? '零點身份在回合中改變；改變前後的角度不可直接比較。' : `零點身份固定（${ref}）。`;
      out.push(r);
    }
  }
  return out;
}

// ─── 資料集層級 ────────────────────────────────────────────────────────
function datasetChecks(ds) {
  const out = [];
  const { emg, imu } = ds.channels;
  const fam = ds.format.family;
  const c = check({ id: 'dataset.channels', channel: 'dataset', title_zh: '通道缺失', trigger_zh: 'Session JSON：EMG 或 IMU 陣列為空、或來源宣告 missing；單一通道檔：另一通道未提供（資訊）', params: {} });
  if (fam === 'session') {
    const miss = [];
    if (!emg) miss.push('EMG 無資料'); else if (ds.session?.sources?.emg === 'missing') miss.push('EMG 來源宣告 missing');
    if (!imu) miss.push('IMU 無資料'); else if (ds.session?.sources?.imu === 'missing') miss.push('IMU 來源宣告 missing');
    out.push(miss.length ? { ...c, status: 'warn', count: miss.length, denominator: 2, detail_zh: miss.join('；') + '。缺少的通道不參與分析，也不補值。' } : { ...c, detail_zh: 'EMG 與 IMU 皆有資料。' });
  } else if (fam === 'emg') out.push({ ...c, status: 'info', detail_zh: '此檔只含 EMG；IMU 未提供（非錯誤）。若需聯合分析，請另匯入同回合 IMU，並注意兩檔時間軸未經同步驗證。' });
  else if (fam === 'imu') out.push({ ...c, status: 'info', detail_zh: '此檔只含 IMU；EMG 未提供（非錯誤）。' });
  for (const ch of [emg, imu].filter(Boolean)) {
    const main = ch.id === 'emg' ? ['emg_adc'] : ['pitch', 'roll'];
    if (main.every(k => !has(ch, k))) out.push({ ...check({ id: `${ch.id}.no_valid_values`, channel: ch.id, title_zh: '通道無有效值', trigger_zh: `${main.join('、')} 全部缺值`, params: {} }), status: 'fail', count: ch.n, denominator: ch.n, detail_zh: '通道存在但沒有任何有效數值。' });
  }
  if (emg || imu) {
  const t = check({ id: 'dataset.time_basis', channel: 'dataset', title_zh: '時間基準', trigger_zh: '列出各通道時間欄與基準；不同檔案或不同板的時間軸不視為已同步', params: {} });
  const parts = [emg, imu].filter(Boolean).map(ch => `${ch.id.toUpperCase()}：${ch.time.source_key}（${ch.time.basis_zh}${ch.time.rezeroed ? '，以第一列為 0' : ''}）`);
  out.push({ ...t, status: 'info', detail_zh: parts.join('；') + (fam === 'session' ? '。兩通道共用瀏覽器接收時間，USB 緩衝與排程延遲未校正，非硬體同步。' : '。') });
  }
  if (ds.session?.synthetic) out.push({ ...check({ id: 'dataset.synthetic_source', channel: 'dataset', title_zh: '資料來源', trigger_zh: 'Session kind 為 demo／mixed_import，或來源宣告 simulated', params: {} }), status: 'warn', detail_zh: '此 Session 含示意或模擬資料，不可當作人體量測。' });
  if (ds.markers?.length) {
    const cue = ds.markers.filter(m => m.basis === 'scheduled_cue').length, unk = ds.markers.filter(m => m.basis === 'unknown_marker').length;
    out.push({ ...check({ id: 'dataset.markers', channel: 'dataset', title_zh: '標記來源', trigger_zh: '提示標記與人工觀察分開；類型不明者不升級為人工觀察', params: {} }), status: unk ? 'warn' : 'info', count: ds.markers.length, detail_zh: `提示標記 ${cue} 個、來源不明 ${unk} 個。提示時間是預定指令，不是觀察到的動作起訖。` });
  }
  return out;
}

/** 執行全部檢查。回傳 {qc_version, params, checks[], summary, flagged_rows:{emg:Set,imu:Set}}。 */
export function runChecks(ds, params = {}) {
  const P = { ...DEFAULT_PARAMS, ...params };
  const checks = [...datasetChecks(ds)];
  if (ds.channels.emg) checks.push(...emgChecks(ds.channels.emg, ds.format.id, ds.format.generation, P));
  if (ds.channels.imu) checks.push(...imuChecks(ds.channels.imu, ds.format.id, P));
  checks.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  const summary = { pass: 0, warn: 0, fail: 0, na: 0, info: 0 };
  for (const c of checks) summary[c.status]++;
  const flagged = { emg: new Set(), imu: new Set() };
  for (const c of checks) if ((c.status === 'warn' || c.status === 'fail') && flagged[c.channel] && !c.id.endsWith('constant_signal')) for (const i of c.rows) flagged[c.channel].add(i);
  const usable = {};
  for (const id of ['emg', 'imu']) { const ch = ds.channels[id]; if (ch) usable[id] = { rows: ch.n, flagged_rows: flagged[id].size, unflagged_fraction: ch.n ? (ch.n - flagged[id].size) / ch.n : null }; }
  const verdict = summary.fail ? 'fail' : summary.warn ? 'warn' : 'pass';
  return { qc_version: QC_VERSION, params: P, checks, summary, verdict, flagged_rows: flagged, usable };
}

/** 匯出用：去除大型列陣列。 */
export function checksForExport(qc) {
  return qc.checks.map(({ rows, ...c }) => c);
}
