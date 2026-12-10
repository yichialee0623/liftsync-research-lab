// 歷史實驗數據驗證頁：匯入 → 選實驗 → 調整規則 → 圖表／追溯／跨實驗／影片。
// 狀態只存在記憶體；不使用 IndexedDB／Web Storage；檔案與影片不上傳。計算全在 metrics／trace／figures（純函式）。
import { h, svg, $, clear } from '../core/dom.mjs';
import { mountChrome, researchBadge } from '../core/site.mjs';
import { openZip, ZipError } from '../replay/zip.mjs';
import { analyzeArchive } from '../replay/sources.mjs';
import { suggestRoleMap } from '../replay/segments.mjs';
import { RULES_VERSION } from '../replay/rules.mjs';
import { nearestIndex } from '../replay/playback.mjs';
import * as sync from '../replay/sync.mjs';
import { toDOM, serialize } from '../replay/charts-svg.mjs';
import { download, downloadCSV, stamp } from '../research/ui.mjs';
import * as M from './metrics.mjs';
import * as T from './trace.mjs';
import * as V from './video.mjs';
import * as F from './figures.mjs';

mountChrome({ active: 'validation', mode: 'research' });
$('#tags').replaceChildren(h('span', { class: 'badge available' }, '可用 · V0.3.1'), researchBadge('研究狀態：探索性 · 未驗證'), h('span', { class: 'badge' }, RULES_VERSION), h('span', { class: 'badge' }, M.VALIDATION_VERSION));
$('#v-notes').replaceChildren(...M.VALIDATION_NOTES_ZH.map(n => h('li', {}, n)));

// ─── 狀態 ────────────────────────────────────────────────────────────
const S = { sources: [], owner: new Map(), arch: null, entries: [], sel: null, t: 0, P: { ...M.V01 }, tz: 'Asia/Taipei', lines: new Map(), serial: new Map(), cursors: [], figs: null, ann: new Map(), pending: null, token: 0,
  v: { url: null, map: sync.unsynced(), confirmed: false, follow: false, raf: 0 } };
const say = (msg, err = false) => { const el = $('#v-status'); el.textContent = msg; el.classList.toggle('err', err); };
const cur = () => S.entries.find(e => e.id === S.sel) ?? null;
const f1 = v => (Number.isFinite(v) ? v.toFixed(1) : '—'), f2 = v => (Number.isFinite(v) ? v.toFixed(2) : '—'), f3 = v => (Number.isFinite(v) ? v.toFixed(3) : '—');
const pct = v => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—');
const prefix = () => (!S.entries.length || S.entries.every(e => e.synthetic) ? 'SYNTHETIC_' : S.entries.some(e => e.synthetic) ? 'MIXED_' : 'REAL_');
const mimeOf = p => ({ mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' })[p.split('.').pop().toLowerCase()] ?? 'video/mp4';
const bytesText = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`);

// ─── 匯入 ────────────────────────────────────────────────────────────
async function addSource(file, { demo = false } = {}) {
  const name = file.name;
  if (/\.zip$/i.test(name)) {
    const z = await openZip(file);
    const map = new Map(z.entries.map(e => [`${name}/${e.path}`, e]));
    S.sources.push({ name, demo, kind: 'zip', size: file.size, skipped: z.skipped ?? [], entries: [...map.entries()].map(([path, e]) => ({ path, size: e.size, last_modified: null })), read: p => z.read(map.get(p)) });
  } else {
    S.sources.push({ name, demo, kind: 'file', size: file.size, skipped: [], entries: [{ path: file.name, size: file.size, last_modified: file.lastModified ?? null }], read: async () => new Uint8Array(await file.arrayBuffer()) });
  }
}
async function importFiles(files) {
  if (!files.length) return;
  say(`讀取 ${files.length} 個檔案…`);
  try { for (const f of files) await addSource(f); await analyze(); }
  catch (e) { say(`匯入失敗：${e instanceof ZipError ? e.message : String(e.message ?? e)}`, true); }
}
async function analyze() {
  const entries = S.sources.flatMap(s => s.entries);
  S.owner = new Map(S.sources.flatMap(s => s.entries.map(e => [e.path, s])));
  S.lines.clear(); S.serial.clear();
  const prevKey = cur()?.m.key ?? null;
  const arch = await analyzeArchive({ entries, read: p => S.owner.get(p).read(p), zipName: S.sources.map(s => s.name).join(', '), tz: S.tz });
  S.arch = arch;
  S.entries = arch.measurements.map(m => M.makeEntry({ id: m.id, m, opts: { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) } }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time ?? '~').localeCompare(String(b.time ?? '~')) || a.id.localeCompare(b.id));
  $('#v-body').hidden = !S.entries.length;
  renderArchive();
  if (!S.entries.length) { say(realErrors(arch.errors).length ? `沒有可解析的 EMG／IMU 資料；${realErrors(arch.errors).length} 個檔案無法解析。` : '沒有找到可解析的 EMG／IMU 資料。', true); return; }
  const bad = realErrors(arch.errors);
  say(`找到 ${S.entries.length} 次測量、${new Set(S.entries.map(e => e.date)).size} 個日期。${bad.length ? `${bad.length} 個檔案無法解析。` : ''}`);
  renderSelectors();
  const keep = prevKey ? S.entries.find(e => e.m.key === prevKey)?.id : null;
  selectEntry(keep ?? S.entries[0].id);
}
const isModelOutput = p => /(^|\/)cnn_predictions\.json$/.test(p);
const realErrors = errs => errs.filter(e => !isModelOutput(e.path));
function renderArchive() {
  const box = $('#v-archive'); clear(box);
  const serial = S.entries.filter(e => hasSerial(e, 'emg') || hasSerial(e, 'imu')).length;
  box.append(h('div', { class: 'archive-grid' },
    h('div', { class: 'card-lite' }, h('h4', {}, '已匯入'), h('span', {}, `${S.sources.length} 個檔案／ZIP（${bytesText(S.sources.reduce((a, s) => a + s.size, 0))}）`)),
    h('div', { class: 'card-lite' }, h('h4', {}, '可切換的實驗'), h('span', {}, `${S.entries.length} 次（${S.entries.filter(e => e.synthetic).length} 次合成）`)),
    h('div', { class: 'card-lite' }, h('h4', {}, '含 serial_raw.jsonl'), h('span', {}, serial ? `${serial} 次` : '沒有'))));
  const bad = realErrors(S.arch.errors), skipped = S.arch.errors.filter(e => isModelOutput(e.path));
  if (bad.length) box.append(h('div', { class: 'notice danger', role: 'alert' }, h('strong', {}, '無法解析的檔案：'), h('ul', { class: 'plain' }, bad.slice(0, 20).map(e => h('li', {}, h('code', {}, e.path), '：', e.message)))));
  if (skipped.length) box.append(h('p', { class: 'muted small', id: 'v-skipped' }, `已略過 ${skipped.length} 個 cnn_predictions.json：它不是 LiftSync Session 量測檔（EMG／IMU 時間序列），本頁不使用也不解讀。`));
}

// ─── 選取 ────────────────────────────────────────────────────────────
function renderSelectors() {
  const ds = $('#v-date'); clear(ds);
  const dates = [...new Set(S.entries.map(e => e.date ?? '（日期不明）'))];
  for (const d of dates) ds.append(h('option', { value: d }, `${d}（${S.entries.filter(e => (e.date ?? '（日期不明）') === d).length} 次）`));
}
function renderRunSelect(date) {
  const rs = $('#v-run'); clear(rs);
  for (const e of S.entries.filter(x => (x.date ?? '（日期不明）') === date)) rs.append(h('option', { value: e.id }, `${e.time ?? e.m.stem ?? e.id} · ${e.synthetic ? '合成' : '真實'}`));
}
$('#v-date').addEventListener('change', ev => { renderRunSelect(ev.target.value); selectEntry($('#v-run').value); });
$('#v-run').addEventListener('change', ev => selectEntry(ev.target.value));
$('#v-tz').addEventListener('change', async ev => { S.tz = ev.target.value; if (S.sources.length) await analyze(); });

function selectEntry(id) {
  const prev = S.sel; S.sel = id; const e = cur(); if (!e) return;
  const date = e.date ?? '（日期不明）';
  $('#v-date').value = date; renderRunSelect(date); $('#v-run').value = id;
  S.t = 0; S.pending = null; S.figs = null;
  if (prev && prev !== id) unloadVideo();
  const sc = $('#v-scrub'); sc.max = String(e.span.toFixed(2)); $('#v-t').max = String(e.span.toFixed(2));
  renderBadges(e); renderAnn(); schedule(true);
}
function renderBadges(e) {
  const q = M.qualityOf(e.m);
  $('#v-badges').replaceChildren(
    h('span', { class: `badge ${e.synthetic ? 'synthetic' : 'real'}` }, e.synthetic ? 'SYNTHETIC 合成' : 'REAL EXPERIMENT 真實實驗'),
    h('span', { class: 'badge', title: q.warnings.join('\n') || '沒有警告' }, `EMG：${q.emg}`), h('span', { class: 'badge', title: q.warnings.join('\n') || '沒有警告' }, `IMU：${q.imu}`),
    h('span', { class: 'badge' }, `分段：${e.inputs.segmentation?.source ?? '無'}`), h('span', { class: 'badge' }, `${e.m.rows.emg} EMG 列／${e.m.rows.imu} IMU 列`),
    ...(q.warnings.length ? [h('span', { class: 'badge research', title: q.warnings.join('\n') }, `${q.warnings.length} 項資料警告`)] : []));
}

// ─── 參數 ────────────────────────────────────────────────────────────
function bindNum(numId, rangeId, key, lo, hi) {
  const num = $('#' + numId), rng = rangeId ? $('#' + rangeId) : null;
  const apply = v => { S.P[key] = v; if (rng) rng.value = String(v); schedule(); };
  num.addEventListener('input', () => { const n = Number(num.value); if (num.value !== '' && Number.isFinite(n) && n >= lo - 1e-9 && n <= hi + 1e-9) { num.removeAttribute('aria-invalid'); apply(n); } else num.setAttribute('aria-invalid', 'true'); });
  rng?.addEventListener('input', () => { num.value = rng.value; num.removeAttribute('aria-invalid'); apply(Number(rng.value)); });
}
bindNum('v-th', 'v-th-range', 'roll_threshold_deg', ...M.LIMITS.threshold_deg);
bindNum('v-dur', 'v-dur-range', 'roll_min_duration_s', ...M.LIMITS.duration_s);
bindNum('v-head', null, 'rest_head_trim_s', ...M.LIMITS.trim_s);
bindNum('v-tail', null, 'rest_tail_trim_s', ...M.LIMITS.trim_s);
$('#v-pct').addEventListener('change', ev => { S.P.emg_rest_percentile = Number(ev.target.value); schedule(); });
$('#v-reset').addEventListener('click', () => {
  S.P = { ...M.V01 };
  for (const [id, v] of [['v-th', S.P.roll_threshold_deg], ['v-th-range', S.P.roll_threshold_deg], ['v-dur', S.P.roll_min_duration_s], ['v-dur-range', S.P.roll_min_duration_s], ['v-head', 0], ['v-tail', 0]]) { $('#' + id).value = String(v); $('#' + id).removeAttribute('aria-invalid'); }
  $('#v-pct').value = String(S.P.emg_rest_percentile); schedule(); say('已還原為 Warning Rules V0.1 的參數（20°、0.3 s、休息 P95、不排除轉場）。');
});

let pendingFrame = 0, full = false;
function schedule(fullRender = false) {
  full ||= fullRender;
  if (pendingFrame) return;
  pendingFrame = requestAnimationFrame(() => { pendingFrame = 0; const f = full; full = false; render(f); });
}
window.addEventListener('resize', () => { clearTimeout(window.__vt); window.__vt = setTimeout(() => cur() && schedule(true), 150); });

// ─── 計算與繪製 ──────────────────────────────────────────────────────
const base = new Map(); // V0.1 固定結果（每個實驗只算一次）
const v01Of = e => { let b = base.get(e.inputs); if (!b) base.set(e.inputs, (b = { iv: M.imuValidation(e, M.V01), ev: M.emgValidation(e, M.V01) })); return b; };
function render() {
  const e = cur(); if (!e) return;
  let iv, ev;
  try { iv = M.imuValidation(e, S.P); ev = M.emgValidation(e, S.P); } catch (err) { say(String(err.message), true); return; }
  S.calc = { iv, ev };
  renderMetrics(e, iv, ev); renderCharts(e, iv, ev); renderTables(e, iv, ev); renderCross(); setT(S.t, { keep: true }); renderAnnCompare();
}
function renderMetrics(e, iv, ev) {
  const { iv: iv0, ev: ev0 } = v01Of(e), p = S.P, isV01 = M.isV01Params(p);
  $('#v-rules-note').textContent = isV01 ? '目前使用 Warning Rules V0.1 原始規則（20°、0.3 s、休息 P95、不排除轉場）。' : `實驗規則（非 V0.1）：門檻 ${p.roll_threshold_deg}°、最短 ${p.roll_min_duration_s} s、休息 P${p.emg_rest_percentile}、排除休息開頭 ${p.rest_head_trim_s} s／結尾 ${p.rest_tail_trim_s} s。V0.1 結果固定並列顯示，不會被修改。`;
  const stat = (id, k, v, c, changed) => h('div', { class: `stat${changed ? ' changed' : ''}`, id }, h('span', { class: 'k' }, k), h('span', { class: 'v' }, v), h('span', { class: 'c' }, c));
  const ins = iv.status === 'insufficient';
  $('#v-metrics').replaceChildren(
    stat('m-alerts', 'IMU 正式警示數', ins ? '資料不足' : String(iv.alert_count), `V0.1：${iv0.status === 'insufficient' ? '資料不足' : iv0.alert_count}`, iv.alert_count !== iv0.alert_count),
    stat('m-transient', '暫態超標區間數', ins ? '—' : String(iv.transient_count), `V0.1：${iv0.transient_count}`, iv.transient_count !== iv0.transient_count),
    stat('m-alert-time', '警示總時間（s）', ins ? '—' : f2(iv.alert_time_s), `V0.1：${f2(iv0.alert_time_s)}`, Math.abs(iv.alert_time_s - iv0.alert_time_s) > 1e-9),
    stat('m-strokes', '涉及的動作次數', ins ? '—' : `${iv.strokes_involved}/${iv.strokes_total}`, iv.stroke_indices.length ? `第 ${iv.stroke_indices.join('、')} 次` : '沒有', iv.strokes_involved !== iv0.strokes_involved),
    stat('m-ratio', '超標時間占比（全程）', ins ? '—' : pct(iv.exceed_all.ratio), `動作區段內：${pct(iv.exceed_in_action.ratio)}｜V0.1：${pct(iv0.exceed_all.ratio)}`, Math.abs((iv.exceed_all.ratio ?? 0) - (iv0.exceed_all.ratio ?? 0)) > 1e-9),
    stat('m-emg-weak', 'EMG 差異不明顯次數', ev.available ? `${ev.counts.weak}/${ev.counts.strokes}` : '資料不足', `V0.1：${ev0.available ? `${ev0.counts.weak}/${ev0.counts.strokes}` : '資料不足'}`, ev.counts.weak !== ev0.counts.weak));
  $('#v-metrics-note').textContent = ins ? `IMU 資料不足：${iv.reasons?.[0]?.zh ?? iv.baseline?.reason_zh ?? '無法計算'}。不判定為無警示。` : '超標時間占比＝|相對 Roll| 超過門檻的有效時間 ÷ 有效時間（以樣本間隔加權；資料中斷不計）。這是描述性數值，不是準確率。';
}

const THEME = 'dark';
const toEl = (node, label) => {
  const el = toDOM(node, svg);
  for (const t of el.querySelectorAll('text')) { const fl = t.getAttribute('fill'), fs = t.getAttribute('font-size'), fw = t.getAttribute('font-weight'); if (fl) t.style.fill = fl; if (fs) t.style.fontSize = `${fs}px`; if (fw) t.style.fontWeight = fw; }
  el.setAttribute('aria-label', label ?? el.getAttribute('aria-label')); return el;
};
const FIG_HOSTS = { pitch: 'fig-pitch', roll: 'fig-roll', rel: 'fig-rel', boxRaw: 'fig-box-raw', boxRel: 'fig-box-rel', raw: 'fig-emg-raw', rms: 'fig-rms', mav: 'fig-mav', box: 'fig-box-emg' };
function chartWidth() { return Math.max(320, Math.min(1000, Math.round($('#fig-rel').clientWidth || $('#main').clientWidth || 800))); }
function renderCharts(e, iv, ev) {
  const width = chartWidth();
  S.figs = theme => ({ ...F.imuFigures(e, iv, { theme, width }), ...F.emgFigures(e, ev, { theme, width }) });
  const figs = S.figs(THEME);
  S.cursors = [];
  for (const [key, id] of Object.entries(FIG_HOSTS)) {
    const host = $('#' + id); clear(host); host.hidden = !figs[key];
    if (!figs[key]) continue;
    const node = figs[key];
    // 箱型圖在窄螢幕上固定以容器寬度顯示（viewBox 縮放），時間序列圖才綁定點擊定位
    const el = toEl(node); host.append(el);
    if (node.attrs['data-plot']) bindPlot(el, node.attrs['data-plot']);
    host.append(h('div', { class: 'fig-actions' }, h('button', { class: 'btn', type: 'button', 'data-export': key, onclick: () => exportFig(key) }, '匯出此圖 SVG')));
  }
}
function exportFig(key) {
  const e = cur(); if (!e || !S.figs) return;
  const node = S.figs('light')[key]; if (!node) return;
  download(`${prefix()}validation_${key}_${stamp()}.svg`, 'image/svg+xml', serialize(node));
}
function bindPlot(el, plot) {
  const [L, Tp, iw, ih, xm] = plot.split(',').map(Number);
  const line = svg('line', { class: 'v-cursor', x1: L, x2: L, y1: Tp, y2: Tp + ih, stroke: '#facc15', 'stroke-width': 1.6, 'pointer-events': 'none' });
  el.append(line); S.cursors.push({ line, L, iw, xm });
  el.setAttribute('tabindex', '0'); el.setAttribute('data-clickable', 'true');
  el.addEventListener('click', ev => {
    const r = el.getBoundingClientRect(), vb = el.viewBox.baseVal;
    const x = (ev.clientX - r.left) * (vb.width / r.width), t = ((x - L) / iw) * xm;
    if (t < -0.01 || t > xm + 0.01) return; setT(Math.max(0, Math.min(xm, t)));
  });
  el.addEventListener('keydown', ev => { if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); setT(S.t + (ev.key === 'ArrowLeft' ? -1 : 1) * (ev.shiftKey ? 1 : 0.1)); } });
}
const moveCursors = t => { for (const c of S.cursors) { const x = c.L + (Math.max(0, Math.min(c.xm, t)) / c.xm) * c.iw; c.line.setAttribute('x1', x); c.line.setAttribute('x2', x); } };

// ─── 表格 ────────────────────────────────────────────────────────────
const table = (head, rows, { caption = null, cls = 'compact' } = {}) => h('div', { class: 'table-wrap' }, h('table', { class: cls }, caption ? h('caption', {}, caption) : null,
  h('thead', {}, h('tr', {}, ...head.map(x => h('th', { scope: 'col', class: x.num ? 'num' : null }, x.t ?? x)))), h('tbody', {}, ...rows)));
const td = (v, o = {}) => h('td', { class: o.num ? 'num' : null, 'data-k': o.k ?? null }, v);
const locate = (t, label = '定位') => h('button', { class: 'btn', type: 'button', onclick: () => setT(Math.max(0, t)), 'aria-label': `跳到 ${f2(t)} s` }, label);
const IMU_ZH = { alert: '警示', none: '無警示', insufficient: '資料不足' }, EMG_ZH = { weak: '差異不明顯', clear: '差異明顯', insufficient: '資料不足' };

function renderTables(e, iv, ev) {
  const p = S.P, file = e.m.files.imu?.name ?? 'IMU 檔';
  $('#v-imu-summary').replaceChildren(h('p', { class: 'faint' }, iv.baseline?.status === 'ok'
    ? `Roll baseline = ${f2(iv.baseline.value)}°（初始靜止區間 ${f1(iv.baseline.window.start)}–${f1(iv.baseline.window.end)} s 的 Roll 中位數，n=${iv.baseline.n}）；上界 = baseline + ${p.roll_threshold_deg}° = ${f2(iv.bounds.upper_raw)}°、下界 = baseline − ${p.roll_threshold_deg}° = ${f2(iv.bounds.lower_raw)}°。`
    : `沒有 Roll baseline：${iv.baseline?.reason_zh ?? iv.reasons?.[0]?.zh ?? '資料不足'}。無法計算相對 Roll，也不判定為無警示。`));
  const eps = iv.episodes;
  $('#v-episodes').replaceChildren(eps.length ? table(['編號', '狀態', '方向', { t: '開始（s）', num: 1 }, { t: '結束（s）', num: 1 }, { t: '持續（s）', num: 1 }, { t: '峰值相對 Roll（°）', num: 1 }, `${file} 列號`, ''],
    eps.map(x => h('tr', { 'data-ep': x.id, 'data-state': x.triggered ? 'triggered' : 'transient' }, td(x.id), td(h('span', { class: x.triggered ? 'tag-alert' : 'tag-transient' }, x.triggered ? '正式警示' : '暫態超標（時間不足）')), td(x.direction === 'positive' ? '＋' : '−'),
      td(f2(x.t_from), { num: 1 }), td(f2(x.t_to), { num: 1 }), td(f2(x.duration_s), { num: 1 }), td(f1(x.peak_delta), { num: 1 }), td(`${x.line_from ?? '—'}–${x.line_to ?? '—'}`), td(locate(x.t_from))))) : h('p', { class: 'faint' }, iv.status === 'insufficient' ? '資料不足，沒有超標區間可列。' : `在 ±${p.roll_threshold_deg}° 門檻下沒有任何超標區間（不代表姿勢正確）。`));
  $('#v-imu-strokes').replaceChildren(iv.per_stroke.length ? table(['次', '動作區間（s）', { t: '最大 |相對 Roll|（°）', num: 1 }, { t: '峰值（含正負）', num: 1 }, { t: '超標時間（s）', num: 1 }, 'IMU 判定', ''],
    iv.per_stroke.map(s => h('tr', {}, td(`第 ${s.index} 次`), td(`${f1(s.action.start)}–${f1(s.action.end)}`), td(f1(s.max_abs_delta), { num: 1 }), td(f1(s.peak_signed), { num: 1 }), td(f2(s.exceed_duration_s), { num: 1 }), td(IMU_ZH[s.status]), td(locate(s.action.start))))) : h('p', { class: 'faint' }, '沒有動作區段。'));

  $('#v-emg-summary').replaceChildren(h('p', { class: 'faint' }, ev.available ? `${ev.reference}。動作 n 與休息 n 是用於統計的有效 RMS 樣本數。` : `EMG 資料不可用於判定：${ev.unavailable_zh}。`));
  $('#v-emg-table').replaceChildren(ev.strokes.length ? table(['次', '判定', { t: '動作 n', num: 1 }, { t: '動作 RMS 中位數', num: 1 }, { t: '動作 P25–P75', num: 1 }, { t: '休息 n', num: 1 }, { t: '休息 RMS 中位數', num: 1 }, { t: `休息 P${p.emg_rest_percentile}（參考）`, num: 1 }, { t: '動作中位數 − 參考', num: 1 }, { t: '動作中位數 ÷ 參考', num: 1 }, ...(ev.has_mav ? [{ t: 'MAV 中位數 動作／休息', num: 1 }] : []), ''],
    ev.strokes.map(s => h('tr', { 'data-stroke': s.index, 'data-state': s.status }, td(`第 ${s.index} 次`), td(EMG_ZH[s.status]), td(String(s.rms.action.n), { num: 1 }), td(f2(s.rms.action.median), { num: 1 }), td(`${f2(s.rms.action.p25)}–${f2(s.rms.action.p75)}`, { num: 1 }),
      td(String(s.rms.rest.n), { num: 1 }), td(f2(s.rms.rest.median), { num: 1 }), td(f2(s.rms.rest_ref_value), { num: 1 }), td(f2(s.rms.margin), { num: 1 }), td(f2(s.rms.ratio_to_ref), { num: 1 }), ...(ev.has_mav ? [td(`${f2(s.mav?.action.median)} ／ ${f2(s.mav?.rest.median)}`, { num: 1 })] : []), td(locate(s.action.start))))) : h('p', { class: 'faint' }, '沒有動作區段。'));
  $('#v-emg-basis').replaceChildren(...ev.strokes.map(s => h('li', { 'data-state': s.status, 'data-stroke': s.index }, h('strong', {}, `第 ${s.index} 次（${EMG_ZH[s.status]}）：`), s.basis_zh)));
}

function renderCross() {
  const rows = M.crossRows(S.entries, S.P);
  S.crossRows = rows;
  const head2 = (t, n = 2) => h('th', { scope: 'colgroup', colspan: String(n) }, t);
  const sub = ['V0.1', '自訂'];
  const thead = h('thead', {}, h('tr', {}, h('th', { scope: 'col', rowspan: '2' }, '實驗'), head2('IMU 警示數'), head2('IMU 警示時間（s）'), head2('涉及動作次數'), h('th', { scope: 'col', rowspan: '2' }, '最大 |相對 Roll|（°）每次'), h('th', { scope: 'col', rowspan: '2' }, '動作 RMS 中位數 每次'),
    head2('休息 RMS P50／P75', 2), head2('休息 RMS P90／P95', 2), head2('EMG 不明顯次數'), h('th', { scope: 'col', rowspan: '2' }, '資料品質'), h('th', { scope: 'col', rowspan: '2' }, '')),
    h('tr', {}, ...[0, 1, 2].flatMap(() => sub.map(s => h('th', { scope: 'col' }, s))), ...['P50', 'P75', 'P90', 'P95'].map(s => h('th', { scope: 'col' }, s)), ...sub.map(s => h('th', { scope: 'col' }, s))));
  const body = rows.map((r, i) => h('tr', { 'data-exp': S.entries[i].id },
    td(h('span', {}, `${r.experiment}`, h('br'), h('span', { class: 'faint small' }, r.source === 'SYNTHETIC' ? '合成' : '真實'))),
    td(String(r.v01_imu_alerts), { num: 1, k: 'v01_alerts' }), td(String(r.custom_imu_alerts), { num: 1, k: 'custom_alerts' }), td(f2(r.v01_imu_alert_s), { num: 1 }), td(f2(r.custom_imu_alert_s), { num: 1 }), td(String(r.v01_imu_strokes_involved), { num: 1 }), td(String(r.custom_imu_strokes_involved), { num: 1 }),
    td(r.max_abs_rel_roll_per_stroke_deg || '—'), td(r.action_rms_median_per_stroke || '—'),
    td(f2(r.rest_rms_p50), { num: 1 }), td(f2(r.rest_rms_p75), { num: 1 }), td(f2(r.rest_rms_p90), { num: 1 }), td(f2(r.rest_rms_p95), { num: 1 }),
    td(String(r.v01_emg_weak), { num: 1, k: 'v01_weak' }), td(String(r.custom_emg_weak), { num: 1, k: 'custom_weak' }),
    td(h('span', { title: r.quality_warnings }, r.quality_status === 'valid' ? '有效' : r.quality_status === 'valid_with_warnings' ? '有效（有警告）' : '通道不可用')),
    td(h('button', { class: 'btn', type: 'button', onclick: () => selectEntry(S.entries[i].id) }, '檢視'))));
  $('#v-cross-table').replaceChildren(h('div', { class: 'table-wrap cross-wrap' }, h('table', { class: 'compact' }, h('caption', {}, `各次實驗並排（${S.entries.length} 次；自訂＝${M.isV01Params(S.P) ? 'V0.1（尚未調整）' : `${S.P.roll_threshold_deg}°／${S.P.roll_min_duration_s} s／休息 P${S.P.emg_rest_percentile}`}）；休息 RMS 百分位為各次休息區段合併後的描述統計`), thead, h('tbody', {}, ...body))));
  const host = $('#fig-cross'); clear(host); host.append(toEl(F.crossFigure(rows, { theme: THEME }), '各次實驗 IMU 警示與 EMG 差異不明顯次數'));
}
$('#cross-csv').addEventListener('click', () => { if (S.crossRows) downloadCSV(`${prefix()}validation_cross_${stamp()}.csv`, M.CROSS_HEADERS, S.crossRows.map(r => M.CROSS_HEADERS.map(k => r[k] ?? null))); });
$('#cross-json').addEventListener('click', () => { if (S.entries.length) download(`${prefix()}validation_cross_${stamp()}.json`, 'application/json', JSON.stringify(M.crossJson(S.entries, S.P, { generatedAt: new Date().toISOString() }), null, 2) + '\n'); });
$('#cross-svg').addEventListener('click', () => { if (S.crossRows) download(`${prefix()}validation_cross_${stamp()}.svg`, 'image/svg+xml', serialize(F.crossFigure(S.crossRows, { theme: 'light' }))); });

// ─── 時間軸與追溯 ────────────────────────────────────────────────────
function setT(t, { keep = false, fromVideo = false } = {}) {
  const e = cur(); if (!e) return;
  S.t = Math.max(0, Math.min(e.span, Number.isFinite(t) ? t : 0));
  $('#v-t').value = S.t.toFixed(2); $('#v-scrub').value = String(S.t);
  moveCursors(S.t); renderTrace(); if (!fromVideo) seekVideo();
}
$('#v-t').addEventListener('change', ev => { const n = Number(ev.target.value); if (Number.isFinite(n)) setT(n); });
$('#v-scrub').addEventListener('input', ev => setT(Number(ev.target.value)));
function stepSample(dir) {
  const e = cur(); if (!e) return;
  const s = e.series.roll ?? e.series.rms ?? e.series.emg_adc; if (!s) return;
  const i = nearestIndex(s.t, S.t); const j = Math.max(0, Math.min(s.t.length - 1, i + dir));
  setT(Number.isFinite(s.t[j]) ? s.t[j] : S.t);
}
$('#v-prev').addEventListener('click', () => stepSample(-1)); $('#v-next').addEventListener('click', () => stepSample(1));
function stepEpisode(dir) {
  const eps = S.calc?.iv.episodes ?? []; if (!eps.length) { say('目前參數下沒有超標區間。'); return; }
  const tgt = dir > 0 ? eps.find(x => x.t_from > S.t + 0.05) : [...eps].reverse().find(x => x.t_from < S.t - 0.05);
  if (tgt) setT(tgt.t_from); else say(dir > 0 ? '已經是最後一個超標區間。' : '已經是第一個超標區間。');
}
$('#v-prev-ep').addEventListener('click', () => stepEpisode(-1)); $('#v-next-ep').addEventListener('click', () => stepEpisode(1));

const roleFile = (e, role) => e.m.files[role] ?? null;
async function linesOf(e, role) {
  const f = roleFile(e, role); if (!f || !/\.(csv|txt)$/i.test(f.path)) return null;
  if (!S.lines.has(f.path)) { const src = S.owner.get(f.path); S.lines.set(f.path, src ? T.splitLines(new TextDecoder().decode(await src.read(f.path))) : null); }
  return S.lines.get(f.path);
}
async function rawRow(e, role, line) { const lines = await linesOf(e, role); return lines && line ? T.rawRowAt(lines, line, { header: !!roleFile(e, role).header }) : null; }
const serialPath = (e, role) => { const f = roleFile(e, role); if (!f) return null; return f.path.slice(0, f.path.lastIndexOf('/') + 1) + `${role}_serial_raw.jsonl`; };
const hasSerial = (e, role) => { const p = serialPath(e, role); return !!p && S.owner.has(p); };
async function serialOf(e, role) {
  const p = serialPath(e, role); if (!p || !S.owner.has(p)) return null;
  if (!S.serial.has(p)) S.serial.set(p, T.parseSerialJsonl(new TextDecoder().decode(await S.owner.get(p).read(p)), role));
  return S.serial.get(p);
}
const dd = (k, v, id) => [h('dt', {}, k), h('dd', { id: id ?? null }, v)];
const rawTime = row => (row ? T.rawTimeFields(row).map(([k, v]) => `${k} = ${v}`).join('；') || '（此列沒有可辨識的時間欄）' : null);

function renderTrace() {
  const e = cur(); if (!e) return;
  const tr = T.traceAt(e, S.t, S.P), token = ++S.token;
  const gapNote = s => (s && s.gap ? h('p', { class: 'faint small', role: 'note' }, `⚠ 最近的樣本距離 ${f3(s.distance_s)} s，超過 3 倍取樣間隔：此刻視為沒有資料，不內插。`) : null);
  const emg = tr.emg, imu = tr.imu, ph = tr.phase;
  const card = (title, ...kids) => h('div', { class: 'trace-card' }, h('h4', {}, title), ...kids);
  const emgCard = emg ? card('EMG 最近樣本', h('dl', { class: 'kv' }, ...dd('原始檔案', h('code', {}, emg.file ?? '—')), ...dd('檔案列號', emg.line === null ? '（非逐列檔案）' : String(emg.line), 'tr-emg-line'), ...dd('原始時間戳', '讀取中…', 'tr-emg-raw'), ...dd('序列號 seq', '—', 'tr-emg-seq'),
    ...dd('分析時間軸 t（s）', `${f3(emg.t)}（與選取時間差 ${f3(emg.distance_s * 1000)} ms）`), ...dd('RMS', emg.data_available ? f2(emg.rms) : '—', 'tr-rms'), ...dd('MAV', emg.data_available ? f2(emg.mav) : (e.series.mav ? '—' : '（此檔案沒有 MAV）')), ...dd('emg_adc', emg.data_available ? f2(emg.emg_adc) : '—')), gapNote(emg))
    : card('EMG 最近樣本', h('p', { class: 'faint' }, '這次測量沒有 EMG 資料。'));
  const imuCard = imu ? card('IMU 最近樣本', h('dl', { class: 'kv' }, ...dd('原始檔案', h('code', {}, imu.file ?? '—')), ...dd('檔案列號', imu.line === null ? '（非逐列檔案）' : String(imu.line), 'tr-imu-line'), ...dd('原始時間戳', '讀取中…', 'tr-imu-raw'), ...dd('序列號 seq', '—', 'tr-imu-seq'),
    ...dd('分析時間軸 t（s）', `${f3(imu.t)}（與選取時間差 ${f3(imu.distance_s * 1000)} ms）`), ...dd('原始 Pitch（°）', imu.data_available ? f2(imu.pitch) : '—', 'tr-pitch'), ...dd('原始 Roll（°）', imu.data_available ? f2(imu.roll) : '—', 'tr-roll'),
    ...dd('baseline（°）', imu.baseline === null ? '無法計算' : f2(imu.baseline), 'tr-base'), ...dd('相對角度 = Roll − baseline（°）', imu.relative === null || !imu.data_available ? '—' : f2(imu.relative), 'tr-rel')), gapNote(imu))
    : card('IMU 最近樣本', h('p', { class: 'faint' }, '這次測量沒有 IMU 資料。'));
  const seg = card('所屬區間', h('p', { id: 'tr-phase' }, `${f2(S.t)} s：${ph.zh}`), h('p', { class: 'faint small' }, `分段來源：${e.inputs.segmentation?.source ?? '無'}（${e.inputs.segmentation?.source === 'markers' ? '提示排程，不是實際觀察到的動作' : '見回放頁說明'}）。`));
  const li = j => h('li', { 'data-rule': j.rule, 'data-state': j.state ?? j.rule }, h('strong', {}, `${j.rule}：`), j.zh);
  const group = (title, j) => h('div', {}, h('h5', {}, title), h('ul', { class: 'plain' }, li(j.imu), li(j.emg), h('li', { 'data-rule': 'FINAL', 'data-state': j.final.state ?? 'none' }, h('strong', {}, '整體：'), j.final.zh)));
  const judge = h('div', { class: 'trace-card wide', id: 'tr-judge' }, h('h4', {}, '判定與計算依據'), group('Warning Rules V0.1', tr.v01), tr.custom ? group(`自訂參數（${tr.custom.params.roll_threshold_deg}°、${tr.custom.params.roll_min_duration_s} s、休息 P${tr.custom.params.emg_rest_percentile}）— 實驗規則，非 V0.1`, tr.custom) : null);
  const off = h('div', { class: 'trace-card wide', id: 'tr-offset' }, h('h4', {}, 'EMG 與 IMU 的時間差'), h('p', {}, tr.offset.zh));
  $('#v-trace').replaceChildren(emgCard, imuCard, seg, judge, off);
  const q = tr.imu?.data_available ? `Roll ${f1(tr.imu.roll)}°（Δ ${f1(tr.imu.relative)}°）` : 'Roll —';
  $('#v-cursor-line').textContent = `t = ${f2(S.t)} s · ${ph.zh} · ${q} · RMS ${tr.emg?.data_available ? f2(tr.emg.rms) : '—'} · IMU ${tr.v01.imu.state}｜EMG ${tr.v01.emg.state}`;
  fillRaw(e, tr, token);
}
async function fillRaw(e, tr, token) {
  const fill = (id, v) => { if (token === S.token) { const el = $('#' + id); if (el) el.textContent = v; } };
  const tasks = [];
  for (const [role, s, pre] of [['emg', tr.emg, 'tr-emg'], ['imu', tr.imu, 'tr-imu']]) {
    if (!s?.line) { fill(`${pre}-raw`, '（此資料不是逐列 CSV，無原始列）'); fill(`${pre}-seq`, '—'); continue; }
    tasks.push(rawRow(e, role, s.line).then(row => {
      fill(`${pre}-raw`, row ? rawTime(row) : '（無法讀取原始列）'); fill(`${pre}-seq`, row?.cells.seq !== undefined && row.cells.seq !== '' ? row.cells.seq : '（此檔案沒有 seq 欄）');
      return [role, s, row];
    }));
  }
  const got = await Promise.all(tasks);
  if (token !== S.token) return;
  for (const [role, s, row] of got) { await fillTable(e, role, s, row); await fillSerial(e, role, row); }
}
async function fillTable(e, role, s, row) {
  const det = $(`#raw-${role}`), body = $('.raw-body', det);
  det.querySelector('summary').textContent = `展開 ${role.toUpperCase()} 原始 CSV 表格（${roleFile(e, role)?.name ?? '無檔案'}，第 ${s?.line ?? '—'} 列附近）`;
  if (!det.open) { det.dataset.dirty = '1'; det._ctx = { e, role, s }; return; }
  await drawTable(e, role, s, body);
}
async function drawTable(e, role, s, body) {
  const lines = await linesOf(e, role); clear(body);
  if (!lines || !s?.line) { body.append(h('p', { class: 'faint' }, '沒有可顯示的原始 CSV 列。')); return; }
  const w = T.csvWindow(lines, s.line, 8, { header: !!roleFile(e, role).header });
  body.append(h('p', { class: 'faint small' }, `${roleFile(e, role).name}：顯示第 ${w.from}–${w.to} 行（共 ${w.total_lines} 行；第 ${s.line} 行 = 追溯的樣本${w.headerless ? '；此舊格式沒有表頭，欄位依序命名' : ''}）。`),
    h('table', { class: 'compact' }, h('thead', {}, h('tr', {}, h('th', {}, '行'), ...w.header.map(x => h('th', {}, x)))), h('tbody', {}, ...w.rows.map(r => h('tr', { 'data-target': r.target ? 'true' : null, 'aria-current': r.target ? 'true' : null }, h('td', {}, String(r.line)), ...r.values.map(v => h('td', {}, v)))))));
}
async function fillSerial(e, role, row) {
  const det = $(`#ser-${role}`), body = $('.raw-body', det);
  const file = `${role}_serial_raw.jsonl`;
  det.querySelector('summary').textContent = `${file} 封包檢視（依 seq 對應）`;
  if (!det.open) { det._ctx = { e, role, row }; det.dataset.dirty = '1'; return; }
  await drawSerial(e, role, row, body);
}
async function drawSerial(e, role, row, body) {
  clear(body); const file = `${role}_serial_raw.jsonl`;
  const recs = await serialOf(e, role);
  if (!recs) { body.append(h('p', { class: 'faint' }, `這次測量的 ZIP 沒有 ${file}（公開示範以外的真實匯出才附帶；較舊的匯出也沒有）。`)); return; }
  const seq = row ? Number(row.cells.seq) : NaN;
  body.append(h('p', { class: 'faint small' }, `${file}：共 ${recs.length} 筆封包；${recs.filter(r => r.error || r.reason).length} 筆無法解碼（保留並標示，不略過）。`));
  if (!Number.isFinite(seq)) { body.append(h('p', { class: 'faint' }, 'CSV 該列沒有可用的 seq，無法對應封包。')); return; }
  const near = T.serialNear(recs, seq, 4);
  if (!near.matches.length) { body.append(h('p', { class: 'notice warn' }, `在 ${file} 找不到 seq = ${seq} 的封包。`)); return; }
  const cc = row ? T.crossCheckPacket(role, row.cells, near.matches) : [];
  body.append(h('p', { id: `ser-${role}-check` }, cc.length ? `與 CSV 第 ${row.line} 列比對：` + cc.map(c => `${c.column} ${c.equal ? '✓ 相同' : `✗ CSV ${c.csv} ≠ 封包 ${c.packet}`}`).join('；') : '沒有可比對的共同欄位。'));
  const cols = [...new Set(near.context.flatMap(r => Object.keys(r.fields ?? {})))];
  body.append(h('table', { class: 'compact' }, h('thead', {}, h('tr', {}, h('th', {}, 'jsonl 行'), h('th', {}, '類型'), h('th', {}, 'PC_receive_s'), ...cols.map(c => h('th', {}, c)))),
    h('tbody', {}, ...near.context.map(r => h('tr', { 'data-hit': r.hit ? 'true' : null }, h('td', {}, String(r.n)), h('td', {}, r.tag ?? '—'), h('td', {}, r.PC_receive_s === null || r.PC_receive_s === undefined ? '—' : String(r.PC_receive_s)), ...cols.map(c => h('td', {}, r.fields && c in r.fields ? String(r.fields[c]) : r.reason ?? '')))))));
}
for (const id of ['raw-emg', 'raw-imu', 'ser-emg', 'ser-imu']) $('#' + id).addEventListener('toggle', async ev => {
  const det = ev.target; if (!det.open || !det._ctx) return; const c = det._ctx, body = $('.raw-body', det);
  if (id.startsWith('raw')) await drawTable(c.e, c.role, c.s, body); else await drawSerial(c.e, c.role, c.row, body);
});

// ─── 影片與人工標註 ──────────────────────────────────────────────────
const vid = $('#vid');
$('#ann-label').replaceChildren(...V.POSTURE_LABELS.map(l => h('option', { value: l }, l)));
function unloadVideo() { cancelAnimationFrame(S.v.raf); vid.pause(); vid.removeAttribute('src'); vid.load(); if (S.v.url) URL.revokeObjectURL(S.v.url); S.v.url = null; $('#vid-msg').hidden = false; $('#vid-msg').textContent = '尚未載入影片'; S.v.map = sync.unsynced(); S.v.confirmed = false; $('#vid-confirm').checked = false; $('#vid-offset').value = '0'; S.v.follow = false; $('#vid-follow').setAttribute('aria-pressed', 'false'); renderSync(); }
$('#vid-file').addEventListener('change', ev => {
  const file = ev.target.files?.[0]; if (!file) return;
  if (S.v.url) URL.revokeObjectURL(S.v.url);
  S.v.url = URL.createObjectURL(new Blob([file], { type: file.type || mimeOf(file.name) })); vid.src = S.v.url; $('#vid-msg').textContent = '載入影片…'; $('#vid-msg').hidden = false;
  vid.addEventListener('loadedmetadata', () => { $('#vid-msg').hidden = true; seekVideo(); }, { once: true });
  vid.addEventListener('error', () => { $('#vid-msg').hidden = false; $('#vid-msg').textContent = '瀏覽器無法播放這個影片格式（可改用 MP4/H.264 或 WebM）。'; }, { once: true });
  renderSync();
});
function setMap(m) { S.v.map = m; $('#vid-offset').value = String(Number(m.offset.toFixed(3))); S.v.confirmed = false; $('#vid-confirm').checked = false; renderSync(); seekVideo(); renderAnn(); }
$('#vid-offset').addEventListener('change', ev => { try { setMap(sync.manualOffset(Number(ev.target.value))); } catch (err) { say(err.message, true); } });
for (const b of document.querySelectorAll('[data-nudge]')) b.addEventListener('click', () => { try { setMap(sync.manualOffset(Number((S.v.map.offset + Number(b.dataset.nudge)).toFixed(3)))); } catch (err) { say(err.message, true); } });
$('#vid-anchor').addEventListener('click', () => { if (!S.v.url) { say('請先選擇影片。', true); return; } try { setMap(sync.fromAnchor(S.t, vid.currentTime)); say(`已把資料時間 ${f2(S.t)} s 對應到影片時間 ${f2(vid.currentTime)} s（單一錨點；仍屬人工對齊）。`); } catch (err) { say(err.message, true); } });
$('#vid-confirm').addEventListener('change', ev => { S.v.confirmed = ev.target.checked; renderSync(); renderAnn(); });
$('#vid-follow').addEventListener('click', () => { S.v.follow = !S.v.follow; $('#vid-follow').setAttribute('aria-pressed', String(S.v.follow)); });
function renderSync() { const l = sync.syncLabel(S.v.map); $('#vid-sync').textContent = `${l.zh}${S.v.confirmed ? '；使用者已確認' : '；尚未確認'}。` + (S.v.url ? '' : '（尚未載入影片）'); }
function seekVideo() {
  if (!S.v.url || !Number.isFinite(vid.duration)) return;
  const a = sync.videoAvailability(S.v.map, S.t, vid.duration);
  if (a.available && sync.needsSeek(vid.currentTime, a.video_t, 0.05) && vid.paused) vid.currentTime = a.video_t;
  const msg = $('#vid-msg'); msg.hidden = a.available; if (!a.available) msg.textContent = a.zh ?? '此時刻沒有對應的影片畫面';
}
vid.addEventListener('play', () => { const tick = () => { if (S.v.follow && !vid.paused) setT(sync.toSensor(S.v.map, vid.currentTime), { fromVideo: true }); S.v.raf = requestAnimationFrame(tick); }; cancelAnimationFrame(S.v.raf); tick(); });
vid.addEventListener('pause', () => cancelAnimationFrame(S.v.raf));
vid.addEventListener('seeked', () => { if (S.v.follow && vid.paused) setT(sync.toSensor(S.v.map, vid.currentTime), { fromVideo: true }); });

const annsOf = () => { const e = cur(); if (!e) return []; if (!S.ann.has(e.id)) S.ann.set(e.id, []); return S.ann.get(e.id); };
$('#ann-start').addEventListener('click', () => { S.pending = S.t; renderAnn(); });
$('#ann-end').addEventListener('click', () => {
  if (S.pending === null) { say('請先按「標記開始」。', true); return; }
  try { const a = V.makeAnnotation({ id: `A${annsOf().length + 1}`, start: Math.min(S.pending, S.t), end: Math.max(S.pending, S.t), label: $('#ann-label').value, note: $('#ann-note').value }); annsOf().push(a); S.pending = null; $('#ann-note').value = ''; say(`已新增標註 ${a.id}：${a.label}（${f2(a.start)}–${f2(a.end)} s）。`); renderAnn(); }
  catch (err) { say(err.message, true); }
});
$('#ann-csv').addEventListener('click', () => { const e = cur(); if (!e || !annsOf().length) { say('目前沒有標註可匯出。', true); return; } downloadCSV(`${prefix()}annotations_${stamp()}.csv`, V.ANNOTATION_HEADERS, V.annotationRows(annsOf(), { sync: S.v.map, confirmed: S.v.confirmed, source: e.source, experiment: e.label }).map(r => V.ANNOTATION_HEADERS.map(k => r[k] ?? null))); });
function renderAnn() {
  const list = annsOf(), host = $('#ann-list');
  $('#ann-pending').textContent = S.pending === null ? '' : `標記開始：t = ${f2(S.pending)} s；移到結束時間後按「標記結束並新增」。`;
  host.replaceChildren(list.length ? table(['編號', '標籤', { t: '開始（s）', num: 1 }, { t: '結束（s）', num: 1 }, '備註', ''], list.map((a, i) => h('tr', { 'data-ann': a.id }, td(a.id), td(a.label), td(f2(a.start), { num: 1 }), td(f2(a.end), { num: 1 }), td(a.note || '—'),
    td(h('span', {}, locate(a.start), ' ', h('button', { class: 'btn', type: 'button', onclick: () => { list.splice(i, 1); renderAnn(); } }, '刪除'))))), { caption: '人工標註（資料時間軸；只存在記憶體）' }) : h('p', { class: 'faint' }, '還沒有標註。'));
  const st = V.validationStatus({ annotations: list, sync: S.v.map, confirmed: S.v.confirmed });
  const box = $('#vid-valid'); box.textContent = st.zh; box.dataset.level = st.level; box.classList.toggle('none', st.level === 'none');
  renderAnnCompare();
}
function renderAnnCompare() {
  const host = $('#ann-compare'); const list = annsOf(); const st = V.validationStatus({ annotations: list, sync: S.v.map, confirmed: S.v.confirmed });
  if (st.level !== 'descriptive' || !S.calc) { host.replaceChildren(); return; }
  const cmp = V.compareToAlerts(list, S.calc.iv.episodes);
  host.replaceChildren(table(['標註', '標籤', '開始–結束（s）', '重疊的正式警示'], cmp.map(c => h('tr', {}, td(c.clip_id), td(c.label), td(`${f2(c.start)}–${f2(c.end)}`), td(c.alert_overlap ? c.alert_episode_ids.join('、') : '沒有'))), { caption: `描述性重疊（目前參數；暫態超標不計）。不是準確率、靈敏度或特異度。` }));
}

// ─── 匯入入口 ────────────────────────────────────────────────────────
const dz = $('#dropzone');
$('#v-file').addEventListener('change', ev => { importFiles([...ev.target.files]); ev.target.value = ''; });
for (const t of ['dragenter', 'dragover']) dz.addEventListener(t, ev => { ev.preventDefault(); dz.classList.add('over'); });
for (const t of ['dragleave', 'drop']) dz.addEventListener(t, ev => { ev.preventDefault(); dz.classList.remove('over'); });
dz.addEventListener('drop', ev => importFiles([...(ev.dataTransfer?.files ?? [])]));
$('#v-clear').addEventListener('click', () => { S.sources = []; S.entries = []; S.sel = null; S.arch = null; S.owner.clear(); S.lines.clear(); S.serial.clear(); S.ann.clear(); unloadVideo(); $('#v-body').hidden = true; clear($('#v-archive')); say('已清除全部資料。'); });
$('#v-demo').addEventListener('click', async () => {
  say('載入合成示範…');
  try {
    S.sources = S.sources.filter(s => !s.demo);
    for (const [rel, name] of [['../data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip', 'SYNTHETIC_replay_demo_v0.2.zip'], ['../data/synthetic/validation/SYNTHETIC_validation_demo_v0.3.1.zip', 'SYNTHETIC_validation_demo_v0.3.1.zip']]) {
      const res = await fetch(new URL(rel, import.meta.url)); if (!res.ok) throw new Error(`HTTP ${res.status}（${name}）`);
      await addSource(new File([await res.blob()], name, { type: 'application/zip' }), { demo: true });
    }
    await analyze();
  } catch (err) { say(`載入示範失敗：${err.message}`, true); }
});
