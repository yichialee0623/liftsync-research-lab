// 實驗資料格式辨識與解析（純函式，Node 與瀏覽器共用）。
// 原則：
//   * 不猜測。欄名不符合已知格式時回報找到的欄位與需要的欄位，不強行解讀。
//   * 缺值與非數值都記為 null（不補 0），並分別保留列號，供品質檢查定位。
//   * 每個通道明示「時間欄、單位、時間基準」。不同檔案的時間軸不會被假定為已同步。
//   * 原始欄名保留在 source_key，匯出時可追查。
// 格式依據：上游 serial.mjs（NanoRecorder.exportFiles）與 dual-core.mjs（IMUProtocol、exportSessionFiles）。
// 這兩個檔案在 d8d2519 與 6347c8f 的 Git blob 完全相同（見 docs/SOURCE_COMMITS.md）。

export const PARSER_VERSION = 'research-formats-0.1.0';
export const MAX_BYTES = 50 * 1024 * 1024;
export const MAX_ROWS = 500000;

/** 時間基準列舉。 */
export const TIME_BASIS = Object.freeze({
  DEVICE: 'device_clock_ms',                 // 板端開機毫秒（device_ms）
  FILE_RELATIVE: 'file_relative_time',       // 檔案自帶的相對時間（舊檔 time_ms；語意依檔案）
  HOST_SHARED: 'host_receive_shared_s',      // 上游 Session：瀏覽器接收時間扣 Session 起點（兩通道共用，非硬體同步）
});
export const TIME_BASIS_ZH = Object.freeze({
  [TIME_BASIS.DEVICE]: '板端時鐘 device_ms（各板獨立）',
  [TIME_BASIS.FILE_RELATIVE]: '檔案相對時間（來源未說明起點）',
  [TIME_BASIS.HOST_SHARED]: '瀏覽器接收時間（Session 共用軸，非硬體同步）',
});

/** 已知格式。family 決定可用檢查與指標。 */
export const FORMATS = Object.freeze({
  emg_features_usb_v1: { family: 'emg', zh: '新版 EMG 特徵 CSV（MAV/RMS，USB 記錄器匯出）', generation: 'new' },
  emg_features_session_v1: { family: 'emg', zh: '新版 EMG 特徵 CSV（MAV/RMS，Session 匯出）', generation: 'new' },
  emg_features_generic: { family: 'emg', zh: '新版 EMG 特徵 CSV（含 MAV/RMS，欄位組合非上游標準）', generation: 'new' },
  emg_samples_v1: { family: 'emg', zh: 'EMG samples.csv（D 行：平均 ADC／基準／差值，無 MAV/RMS）', generation: 'samples' },
  emg_legacy_4col: { family: 'emg', zh: '舊版 EMG CSV（time_ms, emg_adc, baseline, difference）', generation: 'legacy' },
  emg_legacy_generic: { family: 'emg', zh: '舊版 EMG CSV（平均 ADC，欄位組合非標準）', generation: 'legacy' },
  imu_raw_3col: { family: 'imu', zh: 'IMU 三欄（device_ms, pitch, roll；無標題列）', generation: '3col' },
  imu_raw_9col: { family: 'imu', zh: 'IMU 九欄（device_ms, pitch, roll, 加速度×3, 角速度×3；無標題列）', generation: '9col' },
  imu_csv_session_v1: { family: 'imu', zh: 'IMU CSV（Session 匯出 imu.csv）', generation: 'csv' },
  imu_csv_generic: { family: 'imu', zh: 'IMU CSV（具標題列）', generation: 'csv' },
  session_json_v1: { family: 'session', zh: 'LiftSync Session JSON（rowcue_dual_v1）', generation: 'session' },
  markers_csv_v1: { family: 'markers', zh: '標記 CSV（Session 匯出 markers.csv）', generation: 'markers' },
});

export class FormatError extends Error {
  constructor(message, detail = {}) { super(message); this.name = 'FormatError'; this.detail = detail; }
}

// ─── CSV ──────────────────────────────────────────────────────────────
/** RFC 4180 風格解析：支援引號、雙引號跳脫、CRLF/LF；去除 UTF-8 BOM。空白列略過但保留原行號。 */
export function parseCSV(text) {
  const src = String(text).replace(/^﻿/, '');
  const rows = []; let row = [], cell = '', quoted = false, line = 1, rowLine = 1;
  const endRow = () => { row.push(cell); cell = ''; if (row.some(v => v.trim() !== '')) rows.push({ cells: row, line: rowLine }); row = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else { if (c === '\n') line++; cell += c; }
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' || c === '\n') { if (c === '\r' && src[i + 1] === '\n') i++; endRow(); line++; rowLine = line; }
    else cell += c;
  }
  if (quoted) throw new FormatError('CSV 引號未結束（檔案可能被截斷）。');
  if (cell !== '' || row.length) endRow();
  return rows;
}

const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
/** 字串 → 數值；空字串 → {missing}；非數值 → {invalid}。 */
export function toNumber(s) {
  const t = String(s ?? '').trim();
  if (t === '' || /^(nan|null|na|none|undefined)$/i.test(t)) return { v: null, missing: true };
  if (!NUM_RE.test(t)) return { v: null, invalid: true };
  const v = Number(t);
  return Number.isFinite(v) ? { v } : { v: null, invalid: true };
}

// 欄名別名（小寫比對）。只收錄上游已出現或語意無歧義的名稱。
const ALIASES = {
  seq: ['seq', 'sequence'],
  device_ms: ['device_ms', 'board_time_original', 'board_ms'],
  time_ms: ['time_ms', 'timestamp_ms'],
  time_s: ['time_s', 't'],
  pc_receive_s: ['pc_receive_s'],
  host_rx_ms: ['host_rx_monotonic_ms', 'host_receive_ms'],
  feature_host_rx_ms: ['feature_host_rx_monotonic_ms'],
  emg_adc: ['emg_adc', 'adc'],
  baseline: ['baseline'],
  difference: ['difference', 'diff'],
  mav_adc: ['mav_adc', 'mav'],
  rms_adc: ['rms_adc', 'rms'],
  raw_min: ['raw_min'], raw_max: ['raw_max'],
  count_le10: ['count_le10'], count_ge1000: ['count_ge1000'],
  device_epoch: ['device_epoch'],
  pitch: ['pitch', 'relative_pitch_deg', 'pitch_deg'],
  roll: ['roll', 'relative_roll_deg', 'roll_deg'],
  ax_g: ['ax_g'], ay_g: ['ay_g'], az_g: ['az_g'],
  gx_dps: ['gx_dps'], gy_dps: ['gy_dps'], gz_dps: ['gz_dps'],
  zero_id: ['zero_id'],
  session_id: ['session_id'],
  timing_basis: ['timing_basis'],
};
const STRING_COLS = new Set(['zero_id', 'session_id', 'timing_basis']);
const AMBIGUOUS_TIME = ['time', 'timestamp', 'ms', 'seconds'];

export const UNITS = Object.freeze({
  seq: 'count', device_ms: 'ms', time_ms: 'ms', time_s: 's', pc_receive_s: 's', host_rx_ms: 'ms', feature_host_rx_ms: 'ms',
  emg_adc: 'ADC counts', baseline: 'ADC counts', difference: 'ADC counts', mav_adc: 'ADC counts', rms_adc: 'ADC counts',
  raw_min: 'ADC counts', raw_max: 'ADC counts', count_le10: 'count (每 32 讀值)', count_ge1000: 'count (每 32 讀值)', device_epoch: 'id',
  pitch: 'deg（裝置相對傾角）', roll: 'deg（裝置相對傾角）', ax_g: 'g', ay_g: 'g', az_g: 'g', gx_dps: 'deg/s', gy_dps: 'deg/s', gz_dps: 'deg/s',
});

/** 欄位語意（顯示與匯出用）。 */
export const SEMANTICS = Object.freeze({
  emg_adc: '每筆為板端 32 次讀值的平均 ADC（新舊格式皆然），不是逐點原始波形',
  difference: '平均 ADC − baseline 的帶符號差；正負波動可能互相抵銷',
  mav_adc: '板端每 32 讀值窗：mean(|raw − baseline|)；公式見韌體宣告，網頁端未重算',
  rms_adc: '板端每 32 讀值窗：sqrt(mean((raw − baseline)²))；公式見韌體宣告，網頁端未重算',
  baseline: '板端開機握手提供的基準值（新格式）；舊檔來源依檔案',
  pitch: '裝置相對 pitch（韌體計算，非關節角或軀幹角）',
  roll: '裝置相對 roll（韌體計算，非關節角或軀幹角）',
});

function headerIndex(headers) {
  const lower = headers.map(h => h.trim().toLowerCase());
  const idx = {}, used = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    for (const n of names) { const i = lower.indexOf(n); if (i >= 0) { idx[key] = i; used[key] = headers[i].trim(); break; } }
  }
  return { idx, used, lower };
}

function readColumns(rows, idx, nCols) {
  const cols = {};
  for (const key of Object.keys(idx)) cols[key] = { values: new Array(rows.length).fill(null), missing_rows: [], invalid_rows: [] };
  const badRows = [];
  rows.forEach((r, i) => {
    if (r.cells.length !== nCols) badRows.push(i);
    for (const [key, ci] of Object.entries(idx)) {
      const raw = r.cells[ci];
      if (STRING_COLS.has(key)) { const s = (raw ?? '').trim(); cols[key].values[i] = s === '' ? null : s; if (s === '') cols[key].missing_rows.push(i); continue; }
      const { v, missing, invalid } = toNumber(raw);
      cols[key].values[i] = v;
      if (missing) cols[key].missing_rows.push(i); else if (invalid) cols[key].invalid_rows.push(i);
    }
  });
  return { cols, badRows };
}

/** 依時間欄建立分析用秒數軸。rezero=true 時以第一個有效值為 0。 */
function buildTime(values, factor, rezero) {
  const first = values.find(v => v !== null);
  const origin = rezero && first !== undefined ? first : 0;
  return { t: values.map(v => (v === null ? null : (v - origin) * factor)), origin: first === undefined ? null : origin };
}

function channel(id, rows, idx, nCols, { timeKey, factor, basis, rezero, sourceKeys }) {
  const { cols, badRows } = readColumns(rows, idx, nCols);
  const { t, origin } = buildTime(cols[timeKey].values, factor, rezero);
  const columns = {};
  for (const [k, c] of Object.entries(cols)) columns[k] = { ...c, source_key: sourceKeys[k], unit: UNITS[k] ?? null };
  return {
    id, n: rows.length,
    time: { key: timeKey, source_key: sourceKeys[timeKey], unit: factor === 1 ? 's' : 'ms', basis, basis_zh: TIME_BASIS_ZH[basis], rezeroed: rezero, origin_raw: origin, t },
    cols: columns,
    row_lines: rows.map(r => r.line),
    field_count_mismatch_rows: badRows,
  };
}

// ─── 偵測 ─────────────────────────────────────────────────────────────
function looksNumericLine(cells) { return cells.length > 0 && cells.every(c => NUM_RE.test(c.trim())); }

function detectCSV(rows) {
  if (!rows.length) throw new FormatError('檔案沒有資料列。');
  const first = rows[0].cells;
  if (looksNumericLine(first)) {
    if (first.length === 3) return { id: 'imu_raw_3col', header: null };
    if (first.length === 9) return { id: 'imu_raw_9col', header: null };
    throw new FormatError(`無標題列的數值檔有 ${first.length} 欄；只支援 IMU 三欄或九欄。EMG 檔需有標題列。`, { found: first.length });
  }
  const headers = first.map(h => h.trim());
  const { idx, lower } = headerIndex(headers);
  const has = k => k in idx;
  if (['time_start_s', 'time_end_s', 'quality'].every(k => lower.includes(k)))
    throw new FormatError('這是 integrated.csv（0.1 秒窗平均摘要）。它不保留逐筆時間與品質欄位，本工具不以它做品質檢查；請改用同回合的 emg_features.csv／imu.csv 或 session.json。', { headers });
  if (lower.includes('label') && lower.includes('kind') && (lower.includes('time_s')) && !has('emg_adc') && !has('pitch'))
    return { id: 'markers_csv_v1', header: headers };
  if (lower.includes('event_id') && lower.includes('led_state'))
    throw new FormatError('這是 LED events.csv（同步事件），不是感測資料。V0.1 不以它做檢查；請匯入同回合 emg_features.csv。', { headers });
  const ambiguous = lower.filter(h => AMBIGUOUS_TIME.includes(h));
  if (has('emg_adc')) {
    const newGen = has('mav_adc') && has('rms_adc');
    const tKey = has('device_ms') ? 'device_ms' : has('time_ms') ? 'time_ms' : has('time_s') ? 'time_s' : null;
    if (!tKey) throw new FormatError(ambiguous.length ? `時間欄「${ambiguous.join('、')}」單位不明。請改名為 time_ms（毫秒）或 time_s（秒）後再匯入。` : '找不到時間欄（device_ms、time_ms 或 t）。', { headers });
    if (newGen) {
      const usb = ['time_ms', 'seq', 'device_ms', 'host_rx_ms', 'feature_host_rx_ms', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000'].every(has);
      const ses = lower[0] === 't' && ['device_ms', 'seq', 'device_epoch', 'raw_min'].every(has);
      return { id: usb ? 'emg_features_usb_v1' : ses ? 'emg_features_session_v1' : 'emg_features_generic', header: headers };
    }
    if (has('session_id') && has('seq') && has('device_ms')) return { id: 'emg_samples_v1', header: headers };
    const legacy4 = headers.length === 4 && lower.join(',') === 'time_ms,emg_adc,baseline,difference';
    return { id: legacy4 ? 'emg_legacy_4col' : 'emg_legacy_generic', header: headers };
  }
  if (has('pitch') && has('roll')) {
    const ses = lower[0] === 'pc_receive_s' && lower.includes('board_time_original');
    return { id: ses ? 'imu_csv_session_v1' : 'imu_csv_generic', header: headers };
  }
  if (has('mav_adc') || has('rms_adc')) throw new FormatError('有 MAV/RMS 欄但缺少 emg_adc（平均 ADC）。請匯入完整的 emg_features.csv。', { headers });
  throw new FormatError('無法辨識格式。EMG 需要 emg_adc 與時間欄；IMU 需要 pitch、roll 與時間欄。', { headers });
}

// ─── 各格式解析 ───────────────────────────────────────────────────────
function parseEMG(rows, formatId, headers) {
  const { idx, used } = headerIndex(headers);
  const data = rows.slice(1);
  let timeKey, factor, basis, rezero;
  if (formatId === 'emg_features_session_v1' || (!('device_ms' in idx) && !('time_ms' in idx) && 'time_s' in idx)) {
    timeKey = 'time_s'; factor = 1; basis = formatId === 'emg_features_session_v1' ? TIME_BASIS.HOST_SHARED : TIME_BASIS.FILE_RELATIVE; rezero = basis !== TIME_BASIS.HOST_SHARED;
  } else if ('device_ms' in idx) { timeKey = 'device_ms'; factor = 1e-3; basis = TIME_BASIS.DEVICE; rezero = true; }
  else { timeKey = 'time_ms'; factor = 1e-3; basis = TIME_BASIS.FILE_RELATIVE; rezero = true; }
  return channel('emg', data, idx, headers.length, { timeKey, factor, basis, rezero, sourceKeys: used });
}

function parseIMUcsv(rows, formatId, headers) {
  const { idx, used } = headerIndex(headers);
  const data = rows.slice(1);
  let timeKey, factor, basis, rezero;
  if ('pc_receive_s' in idx) { timeKey = 'pc_receive_s'; factor = 1; basis = TIME_BASIS.HOST_SHARED; rezero = false; }
  else if ('device_ms' in idx) { timeKey = 'device_ms'; factor = 1e-3; basis = TIME_BASIS.DEVICE; rezero = true; }
  else if ('time_ms' in idx) { timeKey = 'time_ms'; factor = 1e-3; basis = TIME_BASIS.FILE_RELATIVE; rezero = true; }
  else if ('time_s' in idx) { timeKey = 'time_s'; factor = 1; basis = TIME_BASIS.FILE_RELATIVE; rezero = true; }
  else {
    const amb = headers.filter(h => AMBIGUOUS_TIME.includes(h.trim().toLowerCase()));
    throw new FormatError(amb.length ? `時間欄「${amb.join('、')}」單位不明。請改名為 time_ms 或 time_s。` : 'IMU 檔找不到時間欄（device_ms、time_ms、PC_receive_s 或 t）。', { headers });
  }
  return channel('imu', data, idx, headers.length, { timeKey, factor, basis, rezero, sourceKeys: used });
}

function parseIMUraw(rows, nCols) {
  const keys = nCols === 9 ? ['device_ms', 'pitch', 'roll', 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps'] : ['device_ms', 'pitch', 'roll'];
  const idx = Object.fromEntries(keys.map((k, i) => [k, i]));
  const sourceKeys = Object.fromEntries(keys.map((k, i) => [k, `第 ${i + 1} 欄`]));
  return channel('imu', rows, idx, nCols, { timeKey: 'device_ms', factor: 1e-3, basis: TIME_BASIS.DEVICE, rezero: true, sourceKeys });
}

// 上游 70 秒提示的標記文字（rowing-cues.mjs ROW_PLAN）。上游重新匯入 Session 時會把提示標記改寫成 manual_cue，
// 因此以文字辨識提示來源，並在 basis_note 中說明是推論。
const CUE_LABEL = /^(開始：靜止不動|第\d+次：划船動作|第\d+次：休息|五次循環完成：靜止不動|全部完成|拉回 \d+)/;
export function phaseFromLabel(label) {
  if (/划船動作|拉回/.test(label)) return 'action';
  if (/休息/.test(label)) return 'rest';
  if (/靜止/.test(label)) return 'still';
  if (/全部完成/.test(label)) return 'complete';
  return null;
}
/** 標記分類：提示（cue）與人工觀察分開；來源不明者不升級為人工觀察。 */
export function classifyMarker(m) {
  const label = String(m.label ?? '').slice(0, 120);
  const phase = m.phase ?? phaseFromLabel(label);
  if (m.kind === 'protocol_cue_not_observed_action') return { basis: 'scheduled_cue', phase, basis_note: '上游 70 秒提示協議（提示時間，非觀察到的動作）' };
  if (m.kind === 'synthetic_cue') return { basis: 'scheduled_cue', phase, basis_note: '上游示意資料的合成提示', synthetic: true };
  if (CUE_LABEL.test(label)) return { basis: 'scheduled_cue', phase, basis_note: `標記類型為 ${m.kind ?? '未填'}，但文字與上游提示協議相符，推論為提示時間（上游重新匯入會把提示改寫為 manual_cue）` };
  return { basis: 'unknown_marker', phase, basis_note: `標記類型 ${m.kind ?? '未填'}；無法確認是人工觀察或提示，不納入人工觀察` };
}

function sessionRowsToChannel(id, rows, fields) {
  const cols = {};
  for (const k of fields) {
    if (k === 't') continue;
    const values = rows.map(r => (typeof r?.[k] === 'number' && Number.isFinite(r[k]) ? r[k] : null));
    if (values.every(v => v === null)) continue;
    const missing_rows = [], invalid_rows = [];
    rows.forEach((r, i) => { if (values[i] === null) (r?.[k] === undefined || r?.[k] === null || r?.[k] === '' ? missing_rows : invalid_rows).push(i); });
    cols[k === 'host_rx_monotonic_ms' ? 'host_rx_ms' : k] = { values, missing_rows, invalid_rows, source_key: k, unit: UNITS[k === 'host_rx_monotonic_ms' ? 'host_rx_ms' : k] ?? null };
  }
  const t = rows.map(r => (typeof r?.t === 'number' && Number.isFinite(r.t) ? r.t : null));
  cols.time_s = { values: t, missing_rows: t.flatMap((v, i) => (v === null ? [i] : [])), invalid_rows: [], source_key: 't', unit: 's' };
  return { id, n: rows.length, time: { key: 'time_s', source_key: 't', unit: 's', basis: TIME_BASIS.HOST_SHARED, basis_zh: TIME_BASIS_ZH[TIME_BASIS.HOST_SHARED], rezeroed: false, origin_raw: 0, t }, cols, row_lines: rows.map((_, i) => i + 1), field_count_mismatch_rows: [] };
}

function parseSessionJSON(obj) {
  if (obj?.schema === 'musclementor_annotations_v1') throw new FormatError('這是上游標註專案 JSON（musclementor_annotations_v1）。V0.1 只支援 Session JSON（rowcue_dual_v1）；請在上游工作台匯出單一 Session 或匯入原始 CSV。');
  if (obj?.schema !== 'rowcue_dual_v1') throw new FormatError(`JSON schema 為「${String(obj?.schema ?? '未填').slice(0, 60)}」，不是 LiftSync Session（rowcue_dual_v1）。`);
  if (!Array.isArray(obj.emg) || !Array.isArray(obj.imu)) throw new FormatError('Session JSON 缺少 emg 或 imu 陣列。');
  if (obj.emg.length > MAX_ROWS || obj.imu.length > MAX_ROWS) throw new FormatError(`資料筆數超過上限 ${MAX_ROWS}。`);
  const emgFields = ['t', 'seq', 'device_ms', 'host_rx_monotonic_ms', 'emg_adc', 'baseline', 'difference', 'mav_adc', 'rms_adc', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000', 'device_epoch'];
  const imuFields = ['t', 'seq', 'device_ms', 'host_rx_monotonic_ms', 'pitch', 'roll', 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps', 'device_epoch'];
  const markers = (Array.isArray(obj.markers) ? obj.markers : []).filter(m => typeof m?.t === 'number' && Number.isFinite(m.t)).map(m => ({
    t_s: m.t, label: String(m.label ?? '').slice(0, 120), kind: m.kind ?? null, planned_t: Number.isFinite(m.planned_t) ? m.planned_t : null, repetition: Number.isFinite(m.repetition) ? m.repetition : null, ...classifyMarker(m), source: 'session_json',
  }));
  const kind = String(obj.kind ?? '');
  const sources = obj.sources && typeof obj.sources === 'object' ? { emg: String(obj.sources.emg ?? ''), imu: String(obj.sources.imu ?? '') } : { emg: '', imu: '' };
  return {
    channels: {
      emg: obj.emg.length ? sessionRowsToChannel('emg', obj.emg, emgFields) : null,
      imu: obj.imu.length ? sessionRowsToChannel('imu', obj.imu, imuFields) : null,
    },
    markers,
    session: {
      id: String(obj.id ?? '').slice(0, 120), kind, started_at: String(obj.started_at ?? '').slice(0, 40), duration_s: Number.isFinite(obj.duration) ? obj.duration : null,
      emg_metric: obj.emgMetric ?? null, alignment: String(obj.alignment ?? '').slice(0, 120), sources,
      cue_protocol: obj.cue_protocol && typeof obj.cue_protocol === 'object' ? { name: String(obj.cue_protocol.name ?? '').slice(0, 80), meaning: String(obj.cue_protocol.meaning ?? '').slice(0, 80) } : null,
      faults: Array.isArray(obj.faults) ? obj.faults.length : 0,
      led_events: Array.isArray(obj.events) ? obj.events.filter(e => e?.kind === 'event').length : 0,
      synthetic: kind === 'demo' || kind === 'mixed_import' || sources.emg === 'simulated' || sources.imu === 'simulated' || sources.emg === 'simulation_possible',
    },
  };
}

function parseMarkersCSV(rows, headers) {
  const lower = headers.map(h => h.trim().toLowerCase());
  const ti = lower.indexOf('time_s'), li = lower.indexOf('label'), ki = lower.indexOf('kind');
  return rows.slice(1).map(r => ({ t_s: toNumber(r.cells[ti]).v, label: String(r.cells[li] ?? '').slice(0, 120), kind: (r.cells[ki] ?? '').trim() || null }))
    .filter(m => m.t_s !== null).map(m => ({ ...m, ...classifyMarker(m), planned_t: null, repetition: null, source: 'markers_csv' }));
}

/**
 * 解析一個檔案。
 * @param {{name:string, bytes:Uint8Array, lastModified?:number, sha256:string}} file
 * @returns 標準化資料集（見檔頭說明）
 */
export function parseFile({ name, bytes, lastModified = null, sha256 }) {
  if (!(bytes instanceof Uint8Array)) throw new FormatError('內部錯誤：需要位元組資料。');
  if (bytes.length > MAX_BYTES) throw new FormatError(`檔案超過 ${MAX_BYTES / 1024 / 1024} MB 上限。`);
  if (!bytes.length) throw new FormatError('檔案是空的（0 bytes）。');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new FormatError('檔案不是 UTF-8 文字（可能是 Excel 活頁簿或其他二進位格式）。請匯出為 CSV（UTF-8）。'); }
  const source = {
    file_name: String(name ?? '').slice(0, 200), bytes: bytes.length, sha256,
    last_modified: Number.isFinite(lastModified) ? new Date(lastModified).toISOString() : null,
    encoding: 'utf-8', has_bom: text.charCodeAt(0) === 0xfeff, line_ending: /\r\n/.test(text.slice(0, 4096)) ? 'CRLF' : 'LF',
    parser_version: PARSER_VERSION,
  };
  const trimmed = text.replace(/^﻿/, '').trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let obj; try { obj = JSON.parse(trimmed); } catch (e) { throw new FormatError('JSON 解析失敗：' + String(e.message).slice(0, 120)); }
    if (obj?.session_id && obj?.firmware && obj?.averaging) throw new FormatError('這是 USB 記錄器的 metadata.json（不含逐筆資料）。請匯入同資料夾的 emg_features.csv；metadata 的宣告可另行人工核對。');
    const s = parseSessionJSON(obj);
    return { format: { id: 'session_json_v1', ...FORMATS.session_json_v1 }, source: { ...source, header: null, data_rows: (obj.emg?.length ?? 0) + (obj.imu?.length ?? 0) }, ...s };
  }
  const rows = parseCSV(text);
  if (rows.length > MAX_ROWS + 1) throw new FormatError(`資料列超過上限 ${MAX_ROWS}。`);
  const det = detectCSV(rows);
  const fmt = { id: det.id, ...FORMATS[det.id] };
  const header = det.header;
  const base = { format: fmt, source: { ...source, header, data_rows: header ? rows.length - 1 : rows.length }, markers: [], session: null };
  if (det.id === 'markers_csv_v1') return { ...base, channels: { emg: null, imu: null }, markers: parseMarkersCSV(rows, header) };
  if (header && rows.length < 2) throw new FormatError('只有標題列，沒有資料列。');
  if (fmt.family === 'emg') return { ...base, channels: { emg: parseEMG(rows, det.id, header), imu: null } };
  if (det.id === 'imu_raw_3col' || det.id === 'imu_raw_9col') return { ...base, channels: { emg: null, imu: parseIMUraw(rows, det.id === 'imu_raw_9col' ? 9 : 3) } };
  return { ...base, channels: { emg: null, imu: parseIMUcsv(rows, det.id, header) } };
}

/** 方便測試：從文字建立（自動計算雜湊需呼叫端提供 sha256 函式）。 */
export function parseText(name, text, sha256Fn) {
  const bytes = new TextEncoder().encode(text);
  return parseFile({ name, bytes, sha256: sha256Fn ? sha256Fn(bytes) : null });
}
