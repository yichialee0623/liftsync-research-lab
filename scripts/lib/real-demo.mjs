// 去識別化展示資料（V0.4.1）的純函式：產生最小 ZIP、白名單稽核。不讀寫檔案、不連網，可用合成資料測試。
//
// 原則：公開展示資料只含「重現 Warning Rules V0.1 結果所必需」的檔案，其餘全部不放：
//   放：emg_features.csv、imu.csv（逐位元組與原始檔相同；只含數值感測欄位）、markers.csv（提示標記）、
//       metadata.json（最小：展示編號＋四捨五入到分鐘的開始時間）。
//   不放：session.json、metadata.json 原檔、integrated.csv、events.csv（LED／裝置時間）、*_serial_raw.jsonl（序列埠原文）、
//       cnn_predictions.json、影片、備註文字、session id、韌體／連接埠／裝置資訊、原 ZIP 檔名（含上傳雜湊）。
// 稽核採「白名單」：每個檔案的檔名、欄位標頭、每個儲存格都必須符合預期形狀；任何文字、路徑、電子郵件、長十六進位字串都會被拒絕。
import { makeZip } from './zip-writer.mjs';

export const DEMO_VERSION = 'real-demo-0.4.1';
export const EMG_HEADER = ['t', 'device_ms', 'host_rx_monotonic_ms', 'seq', 'emg_adc', 'baseline', 'difference', 'mav_adc', 'rms_adc', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000', 'device_epoch'];
export const IMU_HEADER = ['PC_receive_s', 'Board_time_original', 'relative_pitch_deg', 'relative_roll_deg', 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps', 'seq', 'zero_id', 'host_receive_ms', 'timing_basis'];
export const MARKER_HEADER = ['time_s', 'label', 'kind'];
export const IMU_TIMING_BASIS = 'first_receive_anchor_plus_device_clock_not_hardware_sync';
export const MARKER_KIND = 'protocol_cue_not_observed_action';
export const DEMO_FILES = Object.freeze(['emg_features.csv', 'imu.csv', 'markers.csv', 'metadata.json']);
const META_KEYS = ['schema', 'session_id', 'source', 'started_at', 'time_precision', 'deidentified', 'alignment'];
export const ALIGNMENT = 'shared_browser_host_receive_time_not_hardware_sync';
/** 提示標記標籤的固定形狀（協議文字：不含任何個人資訊）。 */
const MARKER_LABEL = /^(開始：靜止不動\d+秒|第\d+次：(?:划船動作|休息)\d+秒|五次循環完成：靜止不動\d+秒|全部完成)$/;
const NUM = /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/;
const SUSPECT = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, '電子郵件'], [/(?:[A-Za-z]:\\|\/(?:home|Users|root|mnt|tmp|dev|etc)\/)/, '檔案路徑'], [/\b(?:COM\d+|tty(?:USB|ACM)\w*|cu\.\w+)\b/i, '序列埠名稱'],
  [/\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b/i, 'MAC 位址'], [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, 'UUID'], [/\b(?=[0-9]*[a-f])[0-9a-f]{16,}\b/i, '長十六進位字串（可能是雜湊或序號）'],
  [/\b(?:firmware|serial|mac|imei|uuid|token|password)\b/i, '裝置／憑證相關字樣'], [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, 'IP 位址'],
];

/** 開始時間四捨五入（捨去）到分鐘：'2026-12-01T13:00:27.984Z' → '2026-12-01T13:00:00.000Z'。 */
export function floorToMinuteIso(iso) {
  const ms = Date.parse(iso); if (!Number.isFinite(ms)) throw new Error('開始時間無法解析');
  return new Date(Math.floor(ms / 60000) * 60000).toISOString();
}
export function minimalMetadata({ id, startedAt }) {
  return { schema: 'liftsync-deidentified-demo-v1', session_id: id, source: 'deidentified_demo', started_at: floorToMinuteIso(startedAt), time_precision: 'minute', deidentified: true, alignment: ALIGNMENT };
}

const lines = text => text.replace(/^﻿/, '').split(/\r?\n/).filter((l, i, a) => !(l === '' && i === a.length - 1));
const cellsOf = line => line.split(',');
const hasSuspect = s => SUSPECT.find(([re]) => re.test(s))?.[1] ?? null;

/** 數值型 CSV：標頭必須與預期完全相同；每格必須是數字（唯一允許的文字欄是常數 timing_basis）。 */
export function auditNumericCsv(text, header, { textColumns = {} } = {}) {
  const problems = []; const L = lines(text);
  if (!L.length) return ['檔案是空的'];
  const h = cellsOf(L[0]);
  if (h.join(',') !== header.join(',')) return [`標頭與預期不符：${h.join(',').slice(0, 120)}`];
  const bad = new Map(); let n = 0;
  for (let i = 1; i < L.length; i++) {
    const c = cellsOf(L[i]); n++;
    if (c.length !== header.length) { bad.set('欄位數不符', (bad.get('欄位數不符') ?? 0) + 1); continue; }
    c.forEach((v, j) => {
      const allowed = textColumns[header[j]];
      if (allowed !== undefined) { if (v !== allowed) bad.set(`${header[j]} 不是預期常數`, (bad.get(`${header[j]} 不是預期常數`) ?? 0) + 1); }
      else if (!NUM.test(v)) bad.set(`${header[j]} 不是數字`, (bad.get(`${header[j]} 不是數字`) ?? 0) + 1);
    });
  }
  for (const [k, v] of bad) problems.push(`${k}（${v} 列）`);
  if (n < 20) problems.push(`資料列太少（${n}）`);
  return problems;
}
export function auditMarkersCsv(text) {
  const problems = []; const L = lines(text);
  if (!L.length || cellsOf(L[0]).join(',') !== MARKER_HEADER.join(',')) return ['markers.csv 標頭與預期不符'];
  for (const l of L.slice(1)) {
    const c = cellsOf(l);
    if (c.length !== 3) { problems.push(`欄位數不符：${l.slice(0, 60)}`); continue; }
    if (!NUM.test(c[0])) problems.push('time_s 不是數字');
    if (!MARKER_LABEL.test(c[1])) problems.push(`標籤不符合固定協議文字：${c[1].slice(0, 40)}`);
    if (c[2] !== MARKER_KIND) problems.push('kind 不是預期常數');
  }
  return problems;
}
export function auditMetadata(obj) {
  const problems = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return ['metadata 不是物件'];
  const keys = Object.keys(obj);
  for (const k of keys) if (!META_KEYS.includes(k)) problems.push(`不允許的欄位：${k}`);
  for (const k of META_KEYS) if (!(k in obj)) problems.push(`缺少欄位：${k}`);
  if (!/^demo-real-\d{2}$/.test(String(obj.session_id ?? ''))) problems.push('session_id 必須是展示編號 demo-real-NN');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(String(obj.started_at ?? ''))) problems.push('started_at 必須是整分鐘的 UTC ISO 時間');
  if (obj.time_precision !== 'minute' || obj.deidentified !== true || obj.source !== 'deidentified_demo' || obj.schema !== 'liftsync-deidentified-demo-v1' || obj.alignment !== ALIGNMENT) problems.push('metadata 常數欄位不符');
  const s = JSON.stringify(obj); const sus = hasSuspect(s); if (sus) problems.push(`疑似${sus}`);
  return problems;
}
/** 整包稽核：檔名白名單、各檔白名單、全文可疑字樣。回傳 {ok, problems:[{file,problem}]}。 */
export function auditDemoFiles(files) {
  const out = []; const add = (file, problems) => problems.forEach(p => out.push({ file, problem: p }));
  const names = files.map(f => f.path);
  if (names.slice().sort().join('|') !== [...DEMO_FILES].sort().join('|')) add('(ZIP)', [`檔案清單必須恰為 ${DEMO_FILES.join('、')}；實際：${names.join('、')}`]);
  const text = f => new TextDecoder('utf-8', { fatal: true }).decode(f.data);
  for (const f of files) {
    let t; try { t = typeof f.data === 'string' ? f.data : text(f); } catch { add(f.path, ['不是 UTF-8 文字']); continue; }
    if (f.path === 'emg_features.csv') add(f.path, auditNumericCsv(t, EMG_HEADER));
    else if (f.path === 'imu.csv') add(f.path, auditNumericCsv(t, IMU_HEADER, { textColumns: { timing_basis: IMU_TIMING_BASIS } }));
    else if (f.path === 'markers.csv') add(f.path, auditMarkersCsv(t));
    else if (f.path === 'metadata.json') { try { add(f.path, auditMetadata(JSON.parse(t))); } catch { add(f.path, ['不是有效 JSON']); } }
    // 全文再掃一次（markers／metadata 為主；數值 CSV 已逐格驗證為數字）
    if (f.path === 'markers.csv' || f.path === 'metadata.json') { const sus = hasSuspect(t); if (sus) add(f.path, [`疑似${sus}`]); }
  }
  return { ok: out.length === 0, problems: out };
}

/** 由三個資料檔（位元組）與開始時間組出展示 ZIP。稽核不通過就丟出錯誤，不產生 ZIP。 */
export function buildDemoZip({ id, emg, imu, markers, startedAt }) {
  const meta = minimalMetadata({ id, startedAt });
  const files = [
    { path: 'emg_features.csv', data: emg }, { path: 'imu.csv', data: imu }, { path: 'markers.csv', data: markers },
    { path: 'metadata.json', data: JSON.stringify(meta, null, 2) + '\n' },
  ];
  const audit = auditDemoFiles(files);
  if (!audit.ok) throw new Error('去識別化稽核未通過：' + audit.problems.map(p => `${p.file}：${p.problem}`).join('；'));
  return { zip: makeZip(files), files, metadata: meta, audit };
}
