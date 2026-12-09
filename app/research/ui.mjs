// 研究工具共用 UI（需要 DOM）。純邏輯在 formats／quality／analysis／project。
import { h } from '../core/dom.mjs';
import { fmt } from '../analysis/stats.mjs';
import { downloadText, toCSV, safeFilename } from '../core/export.mjs';
import { svgForExport } from '../core/chart.mjs';
import { parseFile, FormatError } from './formats.mjs';
import { runChecks, STATUS_ZH } from './quality.mjs';
import { sha256Hex } from './sha256.mjs';
import { SOURCE_KIND_ZH, PURPOSE_ZH } from './analysis.mjs';

export const EXAMPLES_BASE = new URL('../data/synthetic/research/', import.meta.url);

/** 瀏覽器 File → {name, bytes, lastModified}。 */
export async function readFile(file) {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), lastModified: file.lastModified };
}
/** 讀取內建合成範例（同源、相對路徑）。 */
export async function fetchExample(name) {
  const res = await fetch(new URL(encodeURIComponent(name), EXAMPLES_BASE));
  if (!res.ok) throw new Error(`範例 ${name} 無法讀取（HTTP ${res.status}）`);
  return { name, bytes: new Uint8Array(await res.arrayBuffer()), lastModified: null, example: true };
}
export async function fetchManifest() {
  const res = await fetch(new URL('manifest.json', EXAMPLES_BASE));
  if (!res.ok) throw new Error('範例清單無法讀取');
  return res.json();
}

let itemSeq = 0;
/** 解析＋雜湊＋檢查。失敗時回傳 {error}，不拋例外（讓其他檔案繼續處理）。 */
export function processFile(f, qcParams = {}) {
  const sha256 = sha256Hex(f.bytes);
  const id = `f${++itemSeq}`;
  try {
    const dataset = parseFile({ name: f.name, bytes: f.bytes, lastModified: f.lastModified, sha256 });
    const synthetic = !!f.example || !!dataset.session?.synthetic;
    return { id, dataset, qc: runChecks(dataset, qcParams), source_kind: synthetic ? 'synthetic' : 'unknown', purpose: synthetic ? 'experiment' : 'unverified', example: !!f.example };
  } catch (e) {
    return { id, error: e instanceof FormatError ? e.message : `無法處理：${e.message}`, detail: e.detail ?? null, file_name: f.name, bytes: f.bytes.length, sha256 };
  }
}

export const statusChip = (status, text) => h('span', { class: `chip st-${status}`, 'data-status': status }, text ?? STATUS_ZH[status]);
export function summaryChips(qc) {
  return h('span', { class: 'chip-row' }, ...['fail', 'warn', 'na', 'info', 'pass'].filter(s => qc.summary[s]).map(s => statusChip(s, `${STATUS_ZH[s]} ${qc.summary[s]}`)));
}
export const verdictZh = (v, qc = null) => (v === 'pass' && qc?.summary?.na ? `未發現問題 · ${qc.summary.na} 項無法評估` : { fail: '有不一致', warn: '有警示', pass: '未發現問題' }[v] ?? v);
export const kindBadge = kind => h('span', { class: `badge ${kind === 'synthetic' ? 'synthetic' : kind === 'real_declared' ? 'private' : ''}`, 'data-source-kind': kind }, kind === 'synthetic' ? 'SYNTHETIC 合成' : SOURCE_KIND_ZH[kind] ?? kind);

export function selectField({ id, label, value, options, onchange, hint }) {
  const sel = h('select', { id }, ...Object.entries(options).map(([v, t]) => h('option', { value: v, selected: v === value ? true : null }, t)));
  sel.addEventListener('change', () => onchange(sel.value));
  return h('div', { class: 'field' }, h('label', { for: id }, label), sel, hint ? h('span', { class: 'hint' }, hint) : null);
}
export const sourceKindField = (id, value, onchange) => selectField({ id, label: '資料來源（使用者標記）', value, options: SOURCE_KIND_ZH, onchange, hint: '本工具無法驗證來源；「真實量測」只代表你的宣告。' });
export const purposeField = (id, value, onchange) => selectField({ id, label: '用途', value, options: PURPOSE_ZH, onchange });

/** 資料來源定義列表（檔名、位元組、雜湊、格式、時間基準、單位）。 */
export function sourceList(ds) {
  const rows = [
    ['檔名', ds.source.file_name], ['大小', `${ds.source.bytes.toLocaleString('en-US')} bytes`], ['SHA-256', h('span', { class: 'sha', 'data-sha': ds.source.sha256 }, ds.source.sha256)],
    ['最後修改', ds.source.last_modified ?? '—（範例或瀏覽器未提供）'], ['格式', `${ds.format.zh}`], ['格式代碼', h('code', {}, ds.format.id)],
    ['編碼／換行', `${ds.source.encoding}${ds.source.has_bom ? '（含 BOM）' : ''} · ${ds.source.line_ending}`],
    ['標題列', ds.source.header ? h('span', { class: 'mono' }, ds.source.header.join(', ')) : '無（依欄位數辨識）'], ['資料列', String(ds.source.data_rows)],
  ];
  for (const ch of [ds.channels.emg, ds.channels.imu].filter(Boolean)) {
    const units = Object.entries(ch.cols).filter(([k]) => k !== ch.time.key).map(([k, c]) => `${c.source_key ?? k}${c.unit ? ` [${c.unit}]` : ''}`).join('、');
    rows.push([`${ch.id.toUpperCase()} 時間基準`, `${ch.time.source_key}（${ch.time.unit}）· ${ch.time.basis_zh}${ch.time.rezeroed ? `；以第一列（${fmt(ch.time.origin_raw)} ${ch.time.unit}）為 0 s` : ''}`]);
    rows.push([`${ch.id.toUpperCase()} 欄位與單位`, units]);
  }
  if (ds.session) rows.push(['Session', `id ${ds.session.id || '—'} · kind ${ds.session.kind || '—'} · 來源 EMG=${ds.session.sources.emg || '—'}／IMU=${ds.session.sources.imu || '—'} · 對齊：${ds.session.alignment || '—'}`]);
  if (ds.markers?.length) rows.push(['標記', `${ds.markers.length} 個（提示 ${ds.markers.filter(m => m.basis === 'scheduled_cue').length}、來源不明 ${ds.markers.filter(m => m.basis !== 'scheduled_cue').length}）`]);
  return h('dl', { class: 'src' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

export function spanText(s) {
  const rows = s.row_from === s.row_to ? `列 ${s.row_from}` : `列 ${s.row_from}–${s.row_to}`;
  const t = s.t_from === null ? '' : s.t_from === s.t_to ? ` · ${fmt(s.t_from, 6)} s` : ` · ${fmt(s.t_from, 6)}–${fmt(s.t_to, 6)} s`;
  return rows + t + (s.line_from ? `（檔案第 ${s.line_from}${s.line_to !== s.line_from ? `–${s.line_to}` : ''} 行）` : '');
}

/** 檢查結果表格。 */
export function checksTable(qc, caption) {
  const tr = c => h('tr', { 'data-check': c.id, 'data-status': c.status },
    h('td', {}, statusChip(c.status)),
    h('td', {}, h('b', {}, c.title_zh), h('div', { class: 'faint mono' }, c.id)),
    h('td', { class: 'trigger' }, c.trigger_zh),
    h('td', { class: 'num' }, c.status === 'na' || c.status === 'info' ? (c.count ? String(c.count) : '—') : `${c.count}${c.denominator !== null ? ` / ${c.denominator}` : ''}`),
    h('td', {}, c.spans?.length ? h('div', { class: 'spans' }, ...c.spans.slice(0, 6).map(s => h('span', {}, spanText(s))), c.total_spans > 6 ? h('span', {}, `…共 ${c.total_spans} 段`) : null) : h('span', { class: 'na' }, '—')),
    h('td', { class: 'detail' }, c.na_reason_zh ?? c.detail_zh));
  return h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': caption + '（可捲動）' },
    h('table', { class: 'qc' }, h('caption', {}, caption),
      h('thead', {}, h('tr', {}, ...['狀態', '檢查', '觸發條件', '受影響／分母', '問題所在時段', '說明'].map(t => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, ...qc.checks.map(tr))));
}

export function download(name, mime, text) { downloadText(safeFilename(name), mime, text); }
export function downloadCSV(name, headers, rows) { download(name, 'text/csv', '﻿' + toCSV(headers, rows)); }
export function downloadSVG(name, svgEl) { download(name, 'image/svg+xml', svgForExport(svgEl, { theme: 'light' })); }
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
export { fmt };
