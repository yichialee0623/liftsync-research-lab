// 原始資料追溯（純函式）：時間點 → 最近的 EMG／IMU 樣本 → 原始檔案名稱與列號 → 各項判定與計算依據。
// 另含原始 CSV 列與 serial_raw.jsonl 封包的解析（文字進、結構出；不讀檔、不碰 DOM）。
// 原則：不內插、不補值；資料中斷時回報「此刻沒有資料」；EMG 與 IMU 的時間差一律標示，不假裝硬體同步。
import { nearestIndex, phaseAt } from '../replay/playback.mjs';
import { nominalDt, FINAL_STATUS_ZH, RULE_PARAMS } from '../replay/rules.mjs';
import { evaluateSandbox } from '../replay/sandbox.mjs';
import { validationParams, isV01Params, V01, emgBasisZh, valuesIn } from './metrics.mjs';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const f = (v, d = 3) => (isNum(v) ? Number(v.toFixed(d)).toString() : '—');

// ─── 樣本查詢 ────────────────────────────────────────────────────────

/** t 時刻最近的樣本索引；距離超過 maxGap（預設 3×nominal dt）視為資料中斷（gap=true，仍回報最近列供檢查）。 */
export function sampleNear(series, t, factor = RULE_PARAMS.gap_factor) {
  if (!series) return null;
  const i = nearestIndex(series.t, t);
  if (i < 0) return null;
  const dt = nominalDt(series), dist = Math.abs(series.t[i] - t);
  return { index: i, t: series.t[i], distance_s: dist, gap: dt !== null && dist > factor * dt, line: series.lines?.[i] ?? null, dt };
}

const hz = dt => (isNum(dt) && dt > 0 ? 1 / dt : null);

/** EMG 與 IMU 最近樣本之間的時間差說明（兩者取樣率不同；不是硬體同步）。 */
export function offsetInfo(entry, emgS, imuS) {
  const m = entry.m;
  const dEmg = emgS?.dt ?? null, dImu = imuS?.dt ?? null;
  const delta = emgS && imuS ? imuS.t - emgS.t : null;
  const parts = [];
  if (emgS) parts.push(`EMG 取樣約 ${f(hz(dEmg), 1)} Hz（間隔約 ${f(dEmg * 1000, 0)} ms）`);
  if (imuS) parts.push(`IMU 取樣約 ${f(hz(dImu), 1)} Hz（間隔約 ${f(dImu * 1000, 0)} ms）`);
  const zh = `${parts.join('；')}。${delta === null ? '' : `此刻最近的兩筆樣本相差 ${f(delta * 1000, 0)} ms（IMU − EMG）。`}兩者以「${m.axis?.sync_zh ?? '時間軸對齊方式未知'}」對齊，不是硬體同步；這個差距不是同步誤差的估計值。`;
  return { delta_s: delta, emg_dt_s: dEmg, imu_dt_s: dImu, emg_hz: hz(dEmg), imu_hz: hz(dImu), sync: m.axis?.sync ?? null, sync_zh: m.axis?.sync_zh ?? null, hardware_synchronized: false, zh };
}

// ─── 判定與計算依據 ──────────────────────────────────────────────────

function imuJudgement(res, t, rollVal, label) {
  const base = res.imu.baseline, p = res.params, thr = p.roll_threshold_deg, minD = p.roll_min_duration_s;
  if (base?.status !== 'ok') return { rule: 'IMU', state: 'insufficient', zh: `無法判斷：${base?.reason_zh ?? '沒有 Roll baseline'}。` };
  if (!isNum(rollVal)) return { rule: 'IMU', state: 'no_data', zh: '此刻沒有 IMU 資料（資料中斷或超出範圍）。' };
  const delta = rollVal - base.value, over = Math.abs(delta) > thr;
  const calc = `relative Roll = Roll − baseline = ${f(rollVal)} − ${f(base.value)} = ${f(delta)}°；|${f(delta)}| ${over ? '>' : '≤'} ${thr}°`;
  const ep = res.imu.episodes.find(e => t >= e.t_from - 1e-9 && t <= e.t_to + 1e-9) ?? null;
  if (!over) return { rule: 'IMU', state: 'within', delta, over, calc, zh: `${calc} → 此刻未超過門檻（不代表姿勢正確）。` };
  if (!ep) return { rule: 'IMU', state: 'over_isolated', delta, over, calc, zh: `${calc} → 此刻超過門檻，但最近的 IMU 樣本不屬於已記錄的超標區間（資料間隔造成）。` };
  const dur = ep.duration_s;
  return ep.triggered
    ? { rule: 'IMU', state: 'triggered', delta, over, episode: ep.id, calc, zh: `${calc}；所屬超標區間 ${ep.id} 持續 ${f(dur)} s ≥ 最短 ${minD} s → 正式警示（${label}）。` }
    : { rule: 'IMU', state: 'transient', delta, over, episode: ep.id, calc, zh: `${calc}；所屬超標區間 ${ep.id} 只持續 ${f(dur)} s < 最短 ${minD} s → 暫態超標，不構成警示（${label}）。` };
}

function emgJudgement(res, entry, phase, p) {
  if (!phase.stroke) return { rule: 'EMG', state: 'outside', zh: `此刻在「${phase.zh}」：不屬於動作或休息區段，沒有 EMG 判定。` };
  const s = res.strokes.find(x => x.index === phase.stroke);
  if (!s) return { rule: 'EMG', state: 'outside', zh: '找不到對應的划船區段。' };
  const rms = entry.inputs.rms;
  const nA = rms ? valuesIn(rms, [s.action]).length : 0, nR = rms && s.rest ? valuesIn(rms, [s.rest]).length : 0;
  return { rule: 'EMG', state: s.emg_status, stroke: s.index, segment: phase.phase, zh: `第 ${s.index} 次（目前在${phase.phase === 'action' ? '動作' : '休息'}區段）：${emgBasisZh(s, p, nA, nR)}` };
}

// 同一筆測量、同一組參數的評估結果只算一次（拖曳時間軸時每個時刻都要查）。
const memo = new WeakMap();
export function evaluated(entry, p) {
  let m = memo.get(entry.inputs); if (!m) memo.set(entry.inputs, (m = new Map()));
  const key = JSON.stringify(p); let r = m.get(key);
  if (!r) { r = evaluateSandbox(entry.inputs, p, { withV01: false }); m.set(key, r); }
  return r;
}

/** 以一組參數對 t 時刻做完整判定。 */
export function judgeAt(entry, t, params, rollVal, label) {
  const p = validationParams(params);
  const res = evaluated(entry, p);
  const phase = phaseAt(entry.inputs.segmentation, t);
  const imu = imuJudgement({ ...res, params: p }, t, rollVal, label);
  const emg = emgJudgement(res, entry, phase, p);
  const stroke = phase.stroke ? res.strokes.find(s => s.index === phase.stroke) : null;
  const final = stroke ? { state: stroke.final, zh: `第 ${stroke.index} 次整體判定：${FINAL_STATUS_ZH[stroke.final]}（IMU ${stroke.imu_status}、EMG ${stroke.emg_status}；依 Warning Rules V0.1 綜合表）` } : { state: null, zh: '此刻不在任何一次划船的動作／休息區段，沒有整體判定。' };
  return { label, params: p, is_v01: isV01Params(p), imu, emg, final };
}

/**
 * 時間點追溯。回傳該時刻最近的 EMG／IMU 樣本（含原始檔案、列號）、baseline、相對角度、RMS/MAV、
 * 所屬區間與判定依據（V0.1，以及自訂參數若不同）。
 */
export function traceAt(entry, t, customParams) {
  const m = entry.m, S = entry.series;
  const emgS = sampleNear(S.rms ?? S.emg_adc, t), imuS = sampleNear(S.roll ?? S.pitch, t);
  const at = (s, i) => (s && isNum(s.v[i]) ? s.v[i] : null);
  const emg = emgS && {
    ...emgS, file: m.files.emg?.name ?? null, path: m.files.emg?.path ?? null, data_available: !emgS.gap,
    rms: at(S.rms, emgS.index), mav: at(S.mav, emgS.index), emg_adc: at(S.emg_adc, emgS.index), difference: at(S.difference, emgS.index),
  };
  const roll = imuS && S.roll ? at(S.roll, imuS.index) : null;
  const imu = imuS && {
    ...imuS, file: m.files.imu?.name ?? null, path: m.files.imu?.path ?? null, data_available: !imuS.gap,
    roll, pitch: at(S.pitch, imuS.index),
  };
  const v01 = judgeAt(entry, t, V01, imu?.data_available ? roll : null, 'V0.1');
  const baseline = evaluated(entry, validationParams(V01)).imu.baseline;
  if (imu) { imu.baseline = baseline?.status === 'ok' ? baseline.value : null; imu.relative = imu.baseline !== null && isNum(roll) ? roll - imu.baseline : null; }
  const custom = customParams && !isV01Params(validationParams(customParams)) ? judgeAt(entry, t, customParams, imu?.data_available ? roll : null, '自訂參數') : null;
  return { t, phase: phaseAt(entry.inputs.segmentation, t), emg, imu, offset: offsetInfo(entry, emgS, imuS), v01, custom };
}

// ─── 原始 CSV ────────────────────────────────────────────────────────

/** 一列 CSV 轉成儲存格（支援雙引號）。 */
export function parseCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}
/** 以換行切開（保留列號 = 檔案行號，1 起算；第 1 行是表頭）。 */
export const splitLines = text => String(text).replace(/^﻿/, '').split(/\r?\n/);

/** 檔案第 line 行（1 起算）→ {line, header, cells:{欄位:值}}；超出範圍回傳 null。無表頭的檔案（舊格式）傳 {header:false}，欄位以「欄 1、欄 2…」命名。 */
export function rawRowAt(lines, line, { header: hasHeader = true } = {}) {
  const first = hasHeader ? 2 : 1;
  if (!lines.length || !Number.isInteger(line) || line < first || line > lines.length || lines[line - 1] === '') return null;
  const vals = parseCsvLine(lines[line - 1]);
  const header = hasHeader ? parseCsvLine(lines[0]) : vals.map((_, i) => `欄 ${i + 1}`);
  return { line, header, values: vals, cells: Object.fromEntries(header.map((h, i) => [h, vals[i] ?? ''])), headerless: !hasHeader };
}
/** 目標列前後各 radius 列（含表頭），供「展開原始 CSV 表格」使用。 */
export function csvWindow(lines, line, radius = 8, { header: hasHeader = true } = {}) {
  const first = hasHeader ? 2 : 1;
  const lo = Math.max(first, line - radius), hi = Math.min(lines.length, line + radius);
  const rows = []; for (let n = lo; n <= hi; n++) if (lines[n - 1] !== '') rows.push({ line: n, values: parseCsvLine(lines[n - 1]), target: n === line });
  const header = hasHeader ? parseCsvLine(lines[0] ?? '') : parseCsvLine(lines[lo - 1] ?? '').map((_, i) => `欄 ${i + 1}`);
  return { header, rows, total_lines: lines.length, from: lo, to: hi, headerless: !hasHeader };
}
/** 原始列中「看起來是時間」的欄位（供「原始時間戳」顯示）。 */
export const TIME_COLUMN_RE = /^(t|time|time_s|device_ms|board_time_original|pc_receive_s|host_rx_monotonic_ms|host_receive_ms|timestamp|t_ms|rx_ms)$/i;
export function rawTimeFields(row) { return row ? row.header.map((h, i) => [h, row.values[i]]).filter(([h]) => TIME_COLUMN_RE.test(h)) : []; }

// ─── serial_raw.jsonl ───────────────────────────────────────────────

const EMG_D = ['seq', 'device_ms', 'emg_adc', 'baseline', 'difference'];
const EMG_F = ['seq', 'device_ms', 'mav_adc', 'rms_adc', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000'];
const IMU_P = ['seq', 'Board_time_original', 'relative_pitch_deg', 'relative_roll_deg', 'zero_id', null, null, 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps'];

/** 解析單一封包文字。EMG：'D,…'（取樣）或 'F,…'（特徵）；IMU：JSON {packet:[…]}。無法解析時 fields=null 並附原因（不丟出）。 */
export function decodePacket(kind, line) {
  if (kind === 'emg') {
    const parts = String(line).split(','), tag = parts[0];
    const names = tag === 'D' ? EMG_D : tag === 'F' ? EMG_F : null;
    if (!names) return { tag, fields: null, seq: null, reason: `未知的 EMG 封包類型「${tag}」` };
    const vals = parts.slice(1).map(Number);
    if (vals.length < names.length || vals.some(v => !Number.isFinite(v))) return { tag, fields: null, seq: null, reason: `欄位數量或數值不符（預期 ${names.length} 欄）` };
    return { tag, fields: Object.fromEntries(names.map((n, i) => [n, vals[i]])), seq: vals[0], extra: vals.slice(names.length), reason: null };
  }
  try {
    const o = JSON.parse(line); const pk = o?.packet;
    if (!Array.isArray(pk)) return { tag: 'packet', fields: null, seq: null, reason: 'JSON 內沒有 packet 陣列' };
    const fields = {}; pk.forEach((v, i) => { fields[IMU_P[i] ?? `packet[${i}]（CSV 未輸出，意義未確認）`] = v; });
    return { tag: 'packet', fields, seq: Number.isFinite(pk[0]) ? pk[0] : null, meta: { transport: o.transport ?? null, boot: o.boot ?? null }, reason: null };
  } catch (e) { return { tag: 'packet', fields: null, seq: null, reason: `不是有效的 JSON（${e.message}）` }; }
}

/** 整份 jsonl → 記錄陣列（n = jsonl 行號，1 起算）。壞行保留並標示原因，不略過。 */
export function parseSerialJsonl(text, kind) {
  const out = [];
  splitLines(text).forEach((ln, i) => {
    if (!ln.trim()) return;
    let o; try { o = JSON.parse(ln); } catch (e) { out.push({ n: i + 1, kind, error: `行不是有效的 JSON：${e.message}`, raw: ln.slice(0, 200) }); return; }
    const d = decodePacket(kind, o.line ?? '');
    out.push({ n: i + 1, kind, host_rx_monotonic_ms: o.host_rx_monotonic_ms ?? null, PC_receive_s: o.PC_receive_s ?? null, device_epoch: o.device_epoch ?? null, line: o.line ?? null, tag: d.tag, seq: d.seq, fields: d.fields, reason: d.reason, meta: d.meta ?? null });
  });
  return out;
}
/** 依 seq 找封包：回傳符合 seq 的記錄（EMG 通常有 D 與 F 兩筆）與前後各 radius 筆上下文。 */
export function serialNear(records, seq, radius = 4) {
  if (!isNum(seq)) return { matches: [], context: [], first: -1 };
  const idx = []; records.forEach((r, i) => { if (r.seq === seq) idx.push(i); });
  if (!idx.length) return { matches: [], context: [], first: -1 };
  const lo = Math.max(0, idx[0] - radius), hi = Math.min(records.length - 1, idx.at(-1) + radius);
  return { matches: idx.map(i => records[i]), context: records.slice(lo, hi + 1).map(r => ({ ...r, hit: r.seq === seq })), first: idx[0] };
}

/**
 * 原始 CSV 列與封包的一致性（只比對兩邊都有的欄位；不一致時列出，不修正）。
 * 供追溯面板顯示「CSV 這一列確實對應到這個序列埠封包」。
 */
export function crossCheckPacket(kind, rowCells, matches) {
  const pairs = kind === 'emg'
    ? [['emg_adc', 'D', 'emg_adc'], ['baseline', 'D', 'baseline'], ['difference', 'D', 'difference'], ['mav_adc', 'F', 'mav_adc'], ['rms_adc', 'F', 'rms_adc']]
    : [['relative_pitch_deg', 'packet', 'relative_pitch_deg'], ['relative_roll_deg', 'packet', 'relative_roll_deg'], ['Board_time_original', 'packet', 'Board_time_original']];
  const out = [];
  for (const [col, tag, fld] of pairs) {
    const pk = matches.find(x => x.tag === tag); if (!pk?.fields || !(col in rowCells)) continue;
    const a = Number(rowCells[col]), b = pk.fields[fld];
    if (Number.isFinite(a) && Number.isFinite(b)) out.push({ column: col, csv: a, packet: b, equal: Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)) });
  }
  return out;
}
