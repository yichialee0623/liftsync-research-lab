// 回放頁的畫面元件（DOM）。不含狀態；由 main.mjs 組裝。
// 色彩不單獨傳達資訊：每個狀態都有文字與符號。SVG 文字顏色以 CSSOM 設定（CSP 禁止 inline style 屬性）。
import { h, svg } from '../core/dom.mjs';
import { lineChart } from '../core/chart.mjs';
import { SPEC_PARAMS, IMPL_PARAMS, RULES_VERSION, FORMULAS, DISCLAIMERS_ZH, FINAL_STATUS_ZH, IMU_STATUS_ZH, EMG_STATUS_ZH } from './rules.mjs';
import { SEGMENT_SOURCE_ZH, ROLE_ZH, ROLES } from './segments.mjs';
import { fmt } from '../analysis/stats.mjs';

const DATE_SOURCE_ZH = { manual_override: '手動指定', last_modified: '檔案修改時間（不可靠）', path: '檔案路徑', zip_name: 'ZIP 檔名' };
export const COLORS = { emg: '#ff7a1a', imu: '#6ab0ff', ok: '#3ecf8e', warn: '#f5c542', danger: '#ff6b6b', muted: '#a3adc0', baseline: '#6ab0ff', cursor: '#ffffff', rest: '#3ecf8e', action: '#ff7a1a' };
export const FINAL_STYLE = {
  none: { color: COLORS.ok, mark: '○', zh: '未觸發警示' },
  imu_alert: { color: COLORS.danger, mark: '▲', zh: 'IMU 角度偏移提醒' },
  emg_weak: { color: COLORS.warn, mark: '◆', zh: 'EMG 活動差異提醒' },
  both: { color: COLORS.danger, mark: '▲◆', zh: '雙項警示' },
  insufficient: { color: COLORS.muted, mark: '？', zh: '資料不足' },
};
const num = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d));
const ctext = (attrs, content, color) => { const t = svg('text', attrs, content); if (color) t.style.fill = color; return t; };
export const statusChip = (final, text) => { const st = FINAL_STYLE[final]; const c = h('span', { class: 'chip final', 'data-final': final }, `${st.mark} ${text ?? st.zh}`); c.style.color = st.color; return c; };

/** 圖幾何（由 lineChart 寫在根節點的 data-*）。 */
export function geometry(el) {
  const g = k => Number(el.getAttribute('data-' + k));
  return { w: g('w'), l: g('l'), iw: g('iw'), t: g('t'), ih: g('ih'), xmin: g('xmin'), xmax: g('xmax'), ymin: el.hasAttribute('data-ymin') ? g('ymin') : null, ymax: el.hasAttribute('data-ymax') ? g('ymax') : null };
}
export const mapper = (el, yDomain) => { const G = geometry(el); const [lo, hi] = yDomain ?? [0, 1]; return { G, X: x => G.l + ((x - G.xmin) / (G.xmax - G.xmin || 1)) * G.iw, Y: y => G.t + (1 - (y - lo) / (hi - lo || 1)) * G.ih, T: px => G.xmin + ((px - G.l) / (G.iw || 1)) * (G.xmax - G.xmin) }; };

/** 播放游標：以 <line> 疊在圖上；回傳 { setT }。 */
export function addCursor(root) {
  const G = geometry(root);
  const line = svg('line', { class: 'cursor', x1: G.l, x2: G.l, y1: G.t, y2: G.t + G.ih, stroke: COLORS.cursor, 'stroke-width': 1.5 });
  const dot = svg('circle', { class: 'cursor-dot', cx: G.l, cy: G.t, r: 3.5, fill: COLORS.cursor });
  root.append(line, dot);
  return { setT(t) { const x = G.l + ((Math.min(G.xmax, Math.max(G.xmin, t)) - G.xmin) / (G.xmax - G.xmin || 1)) * G.iw; line.setAttribute('x1', x); line.setAttribute('x2', x); dot.setAttribute('cx', x); }, geometry: G };
}

function strokeStrips(run) {
  const out = [];
  const bw = run.segmentation.baseline_window; if (bw) out.push({ x0: bw.start, x1: bw.end, color: COLORS.baseline, row: 0 });
  for (const s of run.result.strokes) { out.push({ x0: s.action.start, x1: s.action.end, color: COLORS.action, row: 0 }); if (s.rest) out.push({ x0: s.rest.start, x1: s.rest.end, color: COLORS.rest, row: 0 }); }
  for (const q of run.segmentation.quality_labels ?? []) out.push({ x0: q.start, x1: q.end, color: /偏差|擺動/.test(q.label ?? '') ? COLORS.danger : COLORS.muted, row: 1 });
  return out;
}
const strokeLabels = (root, run, M, y) => { for (const s of run.result.strokes) root.append(ctext({ x: M.X((s.action.start + s.action.end) / 2), y, 'text-anchor': 'middle', class: 'stroke-lbl' }, `S${s.index}`, COLORS.muted)); };

/** 圖 1：IMU 相對 Roll（roll − baseline）。±20° 門檻線、超標區間底色、baseline 視窗。 */
export function rollChart(run, series, { width, height = 250, xMax }) {
  const base = run.result.imu.baseline;
  const hasBase = base?.status === 'ok';
  const r = series.roll;
  const vals = r ? r.v.map(v => (v === null ? null : hasBase ? v - base.value : v)) : [];
  const peak = Math.max(30, ...vals.filter(v => v !== null).map(Math.abs));
  const lim = Math.ceil((peak * 1.1) / 10) * 10; const yDomain = [-lim, lim];
  const th = SPEC_PARAMS.roll_threshold_deg;
  const bands = [];
  const bw = run.segmentation.baseline_window; if (bw) bands.push({ x0: bw.start, x1: bw.end, color: COLORS.baseline, opacity: 0.10 });
  for (const e of run.result.imu.episodes ?? []) bands.push({ x0: e.t_from, x1: Math.max(e.t_to, e.t_from + (xMax ?? 70) / 400), color: e.triggered ? COLORS.danger : COLORS.warn, opacity: e.triggered ? 0.30 : 0.22 });
  for (const g of run.result.imu.gaps ?? []) bands.push({ x0: g.t_from, x1: g.t_to, color: COLORS.muted, opacity: 0.25 });
  const hLines = hasBase ? [{ y: th, label: `+${th}°`, color: COLORS.danger }, { y: -th, label: `−${th}°`, color: COLORS.danger }, { y: 0, label: 'baseline', color: COLORS.baseline, dash: '2 3' }] : [];
  const root = lineChart({ width, height, series: [{ name: 'Roll', color: COLORS.imu, values: vals, xs: r?.t ?? [], width: 1.5 }], xMin: 0, xMax, yDomain, hLines, bands, strips: strokeStrips(run),
    title: '圖 1：IMU 相對 Roll', desc: hasBase ? `Roll 減去初始靜止區間中位數 ${num(base.value)}°；±${th}° 為提醒門檻。` : '沒有可用 baseline，顯示原始 Roll。', xLabel: '資料時間（s）', yLabel: hasBase ? 'Δroll = roll − baseline（°）' : 'roll（°）' });
  const M = mapper(root, yDomain); strokeLabels(root, run, M, M.G.t + 20);
  if (hasBase) root.append(ctext({ x: M.X(bw?.start ?? 0) + 4, y: M.G.t + 20 }, `baseline ${num(base.value)}°（n=${base.n}）`, COLORS.baseline));
  root.setAttribute('data-kind', 'roll'); return { root, yDomain };
}

/** 圖 2：EMG RMS。動作／休息底色，逐次顯示 active_median 與 rest_P95 水平線與比值。 */
export function rmsChart(run, series, { width, height = 250, xMax }) {
  const r = series.rms;
  const vals = r?.v ?? [];
  const finite = vals.filter(v => v !== null);
  const top = Math.max(1, ...finite, ...run.result.strokes.map(s => s.emg.rest_p95 ?? 0)) * 1.12;
  const yDomain = [0, top];
  const bands = [];
  for (const s of run.result.strokes) { bands.push({ x0: s.action.start, x1: s.action.end, color: COLORS.action, opacity: 0.10 }); if (s.rest) bands.push({ x0: s.rest.start, x1: s.rest.end, color: COLORS.rest, opacity: 0.10 }); }
  const root = lineChart({ width, height, series: [{ name: 'RMS', color: COLORS.emg, values: vals, xs: r?.t ?? [], width: 1.2 }], xMin: 0, xMax, yDomain, bands, strips: strokeStrips(run),
    title: '圖 2：EMG RMS（ADC counts）', desc: '橘色底為動作區段，綠色底為休息區段；水平線為各次 active_median 與 rest_P95。', xLabel: '資料時間（s）', yLabel: 'RMS（ADC counts）' });
  const M = mapper(root, yDomain);
  for (const s of run.result.strokes) {
    if (s.emg.status === 'insufficient') { root.append(ctext({ x: M.X((s.action.start + s.action.end) / 2), y: M.Y(top * 0.5), 'text-anchor': 'middle' }, '資料不足', COLORS.muted)); continue; }
    const col = s.emg.status === 'clear' ? COLORS.ok : COLORS.warn;
    root.append(svg('line', { x1: M.X(s.action.start), x2: M.X(s.action.end), y1: M.Y(s.emg.active_median), y2: M.Y(s.emg.active_median), stroke: '#ffffff', 'stroke-width': 2 }));
    root.append(svg('line', { x1: M.X(s.action.start), x2: M.X(s.rest?.end ?? s.action.end), y1: M.Y(s.emg.rest_p95), y2: M.Y(s.emg.rest_p95), stroke: col, 'stroke-width': 1.6, 'stroke-dasharray': '5 3' }));
    root.append(ctext({ x: M.X((s.action.start + s.action.end) / 2), y: M.G.t + 26, 'text-anchor': 'middle' }, `S${s.index} ${s.emg.ratio !== null ? '×' + num(s.emg.ratio, 1) : ''} ${s.emg.status === 'clear' ? '✓' : '⚠'}`, col));
  }
  root.setAttribute('data-kind', 'rms'); return { root, yDomain };
}

/** 圖 3：逐次綜合警示。EMG active_median vs rest_P95、比值；IMU 最大 |Δroll|、超標時間；最終狀態。 */
export function combinedFigure(run, { width }) {
  const strokes = run.result.strokes; const n = Math.max(1, strokes.length);
  const L = 128, R = 10, T = 8, rowA = 130, rowB = 96, rowC = 44, gapY = 18;
  const W = Math.max(480, width), H = T + rowA + gapY + rowB + gapY + rowC + 22;
  const iw = W - L - R, colW = iw / n;
  const g = svg('g');
  const emgMax = Math.max(1, ...strokes.flatMap(s => [s.emg.active_median ?? 0, s.emg.rest_p95 ?? 0])) * 1.2;
  const imuMax = Math.max(30, ...strokes.map(s => s.imu.max_abs_delta ?? 0)) * 1.15;
  const yA = v => T + rowA - (v / emgMax) * rowA, yB = v => T + rowA + gapY + rowB - (v / imuMax) * rowB;
  const label = (x, y, t, o = {}, color = COLORS.muted) => g.append(ctext({ x, y, class: o.cls ?? '', 'text-anchor': o.anchor ?? 'start' }, t, color));
  label(4, T + 12, 'EMG RMS'); label(4, T + 26, '（ADC counts）'); label(4, T + 44, '■ active_median', {}, COLORS.emg); label(4, T + 58, '■ rest_P95', {}, COLORS.rest); label(4, T + 72, '比值＝active/rest');
  label(4, T + rowA + gapY + 12, 'IMU |Δroll| 最大'); label(4, T + rowA + gapY + 26, '（°，動作區段內）'); label(4, T + rowA + gapY + 44, '紅線 = 20°', {}, COLORS.danger); label(4, T + rowA + gapY + 58, '下方：超標時間（s）');
  label(4, T + rowA + gapY + rowB + gapY + 16, '最終狀態');
  g.append(svg('line', { class: 'axis', x1: L, x2: L, y1: T, y2: T + rowA }), svg('line', { class: 'axis', x1: L, x2: L + iw, y1: T + rowA, y2: T + rowA }));
  g.append(svg('line', { class: 'axis', x1: L, x2: L, y1: T + rowA + gapY, y2: T + rowA + gapY + rowB }), svg('line', { class: 'axis', x1: L, x2: L + iw, y1: T + rowA + gapY + rowB, y2: T + rowA + gapY + rowB }));
  g.append(svg('line', { x1: L, x2: L + iw, y1: yB(SPEC_PARAMS.roll_threshold_deg), y2: yB(SPEC_PARAMS.roll_threshold_deg), stroke: COLORS.danger, 'stroke-width': 1.2, 'stroke-dasharray': '6 4' }));
  g.append(ctext({ x: L + iw - 2, y: yB(SPEC_PARAMS.roll_threshold_deg) - 3, 'text-anchor': 'end' }, `${SPEC_PARAMS.roll_threshold_deg}°`, COLORS.danger));
  g.append(ctext({ x: L - 4, y: T + 10, 'text-anchor': 'end' }, num(emgMax, 0), COLORS.muted), ctext({ x: L - 4, y: T + rowA, 'text-anchor': 'end' }, '0', COLORS.muted));
  g.append(ctext({ x: L - 4, y: T + rowA + gapY + 10, 'text-anchor': 'end' }, num(imuMax, 0), COLORS.muted), ctext({ x: L - 4, y: T + rowA + gapY + rowB, 'text-anchor': 'end' }, '0', COLORS.muted));
  strokes.forEach((s, i) => {
    const cx = L + colW * i + colW / 2, bw = Math.min(26, colW / 3.2);
    g.append(svg('line', { class: 'grid', x1: L + colW * i, x2: L + colW * i, y1: T, y2: T + rowA + gapY + rowB + gapY + rowC }));
    label(cx, H - 6, `第 ${s.index} 次`, { anchor: 'middle' });
    if (s.emg.status === 'insufficient') g.append(ctext({ x: cx, y: T + rowA / 2, 'text-anchor': 'middle' }, 'EMG 資料不足', COLORS.muted));
    else {
      g.append(svg('rect', { x: cx - bw - 2, y: yA(s.emg.active_median), width: bw, height: Math.max(1, T + rowA - yA(s.emg.active_median)), fill: COLORS.emg }));
      g.append(svg('rect', { x: cx + 2, y: yA(s.emg.rest_p95), width: bw, height: Math.max(1, T + rowA - yA(s.emg.rest_p95)), fill: COLORS.rest }));
      g.append(ctext({ x: cx, y: Math.max(T + 12, yA(Math.max(s.emg.active_median, s.emg.rest_p95)) - 5), 'text-anchor': 'middle' }, `${s.emg.ratio !== null ? '×' + num(s.emg.ratio, 1) : '—'} ${s.emg.status === 'clear' ? '✓' : '⚠'}`, s.emg.status === 'clear' ? COLORS.ok : COLORS.warn));
    }
    if (s.imu.max_abs_delta === null || s.imu.max_abs_delta === undefined) g.append(ctext({ x: cx, y: T + rowA + gapY + rowB / 2, 'text-anchor': 'middle' }, 'IMU 資料不足', COLORS.muted));
    else {
      const col = s.imu.status === 'alert' ? COLORS.danger : s.imu.status === 'insufficient' ? COLORS.muted : COLORS.imu;
      g.append(svg('rect', { x: cx - bw / 2, y: yB(s.imu.max_abs_delta), width: bw, height: Math.max(1, T + rowA + gapY + rowB - yB(s.imu.max_abs_delta)), fill: col, opacity: s.imu.status === 'insufficient' ? 0.45 : 1 }));
      g.append(ctext({ x: cx, y: Math.max(T + rowA + gapY + 12, yB(s.imu.max_abs_delta) - 4), 'text-anchor': 'middle' }, `${num(s.imu.max_abs_delta, 1)}°`, col));
      g.append(ctext({ x: cx, y: T + rowA + gapY + rowB + 12, 'text-anchor': 'middle' }, `${num(s.imu.exceed_duration_s, 2)} s${s.imu.status === 'insufficient' ? ' ？' : ''}`, COLORS.muted));
    }
    const st = FINAL_STYLE[s.final];
    const y0 = T + rowA + gapY + rowB + gapY + 14;
    g.append(svg('rect', { x: cx - colW / 2 + 4, y: y0, width: colW - 8, height: 26, rx: 4, fill: 'none', stroke: st.color, 'stroke-width': 1.4, 'stroke-dasharray': s.final === 'insufficient' ? '4 3' : null }));
    g.append(ctext({ x: cx, y: y0 + 17, 'text-anchor': 'middle' }, `${st.mark} ${st.zh}`, st.color));
  });
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': '圖 3：逐次綜合警示', focusable: 'false', 'data-kind': 'combined' },
    svg('title', {}, '圖 3：逐次綜合警示'), svg('desc', {}, 'EMG active_median 與 rest_P95、比值，IMU 最大 |Δroll| 與超標時間，及最終警示狀態。'), g);
  return root;
}

/** 左側姿態面板：Roll 相對 baseline 的半圓儀表（±45°）與 Pitch（僅顯示）。 */
export function poseGauge() {
  const R = 78, cx = 100, cy = 100;
  const pt = (deg, r = R) => { const a = (deg - 90) * Math.PI / 180; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; };
  const arc = (a0, a1, r) => { const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r); return `M${x0.toFixed(1)},${y0.toFixed(1)}A${r},${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} 1 ${x1.toFixed(1)},${y1.toFixed(1)}`; };
  const S = 2; // 度數 → 儀表角度：±45° 映射到 ±90°
  const g = svg('g');
  g.append(svg('path', { d: arc(-90, 90, R), fill: 'none', stroke: '#2a3142', 'stroke-width': 10 }));
  g.append(svg('path', { d: arc(-20 * S, 20 * S, R), fill: 'none', stroke: '#2f5a45', 'stroke-width': 10 }));
  for (const d of [-45, -20, 0, 20, 45]) { const [x0, y0] = pt(d * S, R - 8), [x1, y1] = pt(d * S, R + 9), [tx, ty] = pt(d * S, R + 22); g.append(svg('line', { x1: x0, y1: y0, x2: x1, y2: y1, stroke: Math.abs(d) === 20 ? COLORS.danger : '#7d889e', 'stroke-width': Math.abs(d) === 20 ? 2 : 1 }), ctext({ x: tx, y: ty + 4, 'text-anchor': 'middle' }, `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)}°`, Math.abs(d) === 20 ? COLORS.danger : COLORS.muted)); }
  const needle = svg('g', { class: 'needle', transform: `rotate(0 ${cx} ${cy})` }, svg('line', { x1: cx, y1: cy, x2: cx, y2: cy - R + 4, stroke: COLORS.imu, 'stroke-width': 3, 'stroke-linecap': 'round' }), svg('circle', { cx, cy, r: 6, fill: COLORS.imu }));
  g.append(needle);
  const val = ctext({ x: cx, y: cy + 34, 'text-anchor': 'middle', class: 'gauge-val' }, '—', '#e8eaf0');
  const sub = ctext({ x: cx, y: cy + 52, 'text-anchor': 'middle' }, 'Δroll（相對 baseline）', COLORS.muted);
  g.append(val, sub);
  const root = svg('svg', { viewBox: '0 0 200 168', width: 200, height: 168, role: 'img', 'aria-label': 'Roll 相對 baseline 儀表（裝置相對角度，±20° 為提醒門檻）', focusable: 'false' }, svg('title', {}, 'Roll 相對 baseline 儀表'), g);
  return { root, set(delta) {
    if (delta === null || !Number.isFinite(delta)) { needle.setAttribute('transform', `rotate(0 ${cx} ${cy})`); val.textContent = '—'; needle.style.opacity = '0.25'; return; }
    needle.style.opacity = '1'; const c = Math.max(-45, Math.min(45, delta)) * S; needle.setAttribute('transform', `rotate(${c} ${cx} ${cy})`);
    val.textContent = `${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}°`; val.style.fill = Math.abs(delta) > SPEC_PARAMS.roll_threshold_deg ? COLORS.danger : '#e8eaf0';
  } };
}

// ─── 表格與說明 ─────────────────────────────────────────────────────────
const th = (...c) => h('th', { scope: 'col' }, ...c);
export function strokeTable(run, { onJump } = {}) {
  const rows = run.result.strokes.map(s => h('tr', { 'data-stroke': s.index },
    h('th', { scope: 'row' }, onJump ? h('button', { class: 'linkbtn', type: 'button', 'data-jump': s.action.start, onclick: () => onJump(s.action.start) }, `第 ${s.index} 次`) : `第 ${s.index} 次`),
    h('td', { class: 'num' }, `${num(s.action.start, 1)}–${num(s.action.end, 1)}`), h('td', { class: 'num' }, s.rest ? `${num(s.rest.start, 1)}–${num(s.rest.end, 1)}` : '—'),
    h('td', { class: 'num' }, num(s.emg.active_median)), h('td', { class: 'num' }, num(s.emg.rest_median)), h('td', { class: 'num' }, num(s.emg.rest_p95)), h('td', { class: 'num' }, s.emg.ratio === null ? '—' : num(s.emg.ratio, 2)),
    h('td', {}, EMG_STATUS_ZH[s.emg.status], s.emg.reasons.length ? h('div', { class: 'faint small' }, s.emg.reasons.map(r => r.zh).join('；')) : null),
    h('td', { class: 'num' }, num(s.imu.max_abs_delta, 1)), h('td', { class: 'num' }, num(s.imu.exceed_duration_s, 2)),
    h('td', {}, IMU_STATUS_ZH[s.imu.status], s.imu.reasons.length ? h('div', { class: 'faint small' }, s.imu.reasons.map(r => r.zh).join('；')) : null),
    h('td', {}, statusChip(s.final, s.final_label_zh))));
  return h('div', { class: 'table-wrap' }, h('table', { id: 'stroke-table' }, h('caption', {}, `逐次判斷（${run.name}）。EMG 單位 ADC counts；IMU 為相對 baseline 的 Roll（度）。`),
    h('thead', {}, h('tr', {}, th('次數'), th('動作區間 s'), th('休息區間 s'), th('active_median'), th('rest_median'), th('rest_P95'), th('active/rest'), th('EMG 判定'), th('最大 |Δroll| °'), th('超標時間 s'), th('IMU 判定'), th('最終狀態'))), h('tbody', {}, rows)));
}
export const kindBadge = r => r.synthetic ? h('span', { class: 'badge synthetic', title: '合成資料：非人體量測' }, 'SYNTHETIC') : h('span', { class: 'badge real', title: '真實實驗資料（使用者提供；本機處理，不上傳、不保存）' }, 'REAL EXPERIMENT');
export const STATUS_ZH = { ok: '已匯入', review: '待確認', excluded: '無法匯入' };
export const catalogText = c => [c.label ? `標籤：${c.label}（人工指定）` : c.tags?.length ? `建議標籤：${c.tags.join('、')}（規則結果推得，未經人工確認）` : null, STATUS_ZH[c.status] ?? c.status].filter(Boolean).join('｜');
/** 原始資料索引：每個檔案的位元組、SHA-256 與核對結果。 */
export function rawIndexPanel(cat, verify) {
  if (!cat) return null;
  const rows = cat.data_files.map(f => { const v = verify.get(f.path); return h('tr', {}, h('th', { scope: 'row' }, h('code', {}, f.path.split('/').slice(1).join('/'))), h('td', { class: 'num' }, String(f.bytes)), h('td', {}, h('code', {}, f.sha256)), h('td', { class: v?.ok ? 'sha-ok' : 'sha-bad' }, v ? (v.ok ? '✓ 一致' : '✖ 不一致') : '未核對')); });
  const dc = cat.date_check;
  return h('div', { class: 'raw-index' }, h('h3', {}, '原始資料索引與 SHA-256 核對'),
    h('p', { class: 'faint small' }, `來源 ZIP：${cat.archive.name}（SHA-256 `, h('code', {}, cat.archive.sha256), '）。原始檔案唯讀保存，未改檔名與欄位名。'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'compact' }, h('caption', {}, `${cat.id}：資料檔 SHA-256（瀏覽器載入時重新計算並與索引比對）`), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '檔案'), h('th', { scope: 'col' }, '位元組'), h('th', { scope: 'col' }, 'SHA-256'), h('th', { scope: 'col' }, '核對'))), h('tbody', {}, rows))),
    h('p', {}, `日期核對：${{ match: '資料內容與預期相符', unverified: '未能由資料內容確認', mismatch_date: '日期與預期不符', mismatch_time: '時間與預期差距過大' }[dc.status] ?? dc.status}`, dc.reasons.length ? `（${dc.reasons.join('；')}）` : ''),
    cat.status_reasons.length ? h('ul', { class: 'plain' }, cat.status_reasons.map(x => h('li', {}, x))) : null);
}
export function runsTable(runs, selectedId, { onSelect }) {
  const body = runs.map(r => {
    const c = r.result.counts;
    return h('tr', { 'data-run': r.id, 'aria-current': r.id === selectedId ? 'true' : null },
      h('td', {}, r.date ?? '？', h('div', { class: 'faint small' }, DATE_SOURCE_ZH[r.date_source] ?? r.date_source ?? '')), h('td', { class: 'num' }, r.measured_at ?? '—'),
      h('th', { scope: 'row' }, h('button', { class: 'linkbtn', type: 'button', onclick: () => onSelect(r.id) }, r.name), kindBadge(r), r.catalog ? h('div', { class: 'faint small' }, catalogText(r.catalog)) : null),
      h('td', {}, validityText(r.validity.emg)), h('td', {}, validityText(r.validity.imu)),
      h('td', { class: 'reasons' }, r.exclusions.length ? h('ul', { class: 'plain' }, r.exclusions.map(x => h('li', {}, h('span', { class: 'faint' }, `[${x.scope}] `), x.zh))) : '無'),
      h('td', { class: 'num strong' }, String(c.imu_alerts)), h('td', { class: 'num strong' }, String(c.emg_weak_strokes)),
      h('td', {}, h('div', { class: 'chip-row' }, ...r.result.strokes.map(s => { const ch = statusChip(s.final, `${s.index}`); ch.setAttribute('title', `第 ${s.index} 次：${s.final_label_zh}`); ch.setAttribute('aria-label', `第 ${s.index} 次：${s.final_label_zh}`); return ch; }))));
  });
  return h('div', { class: 'table-wrap' }, h('table', { id: 'runs-table' }, h('caption', {}, '各次測量的警示統計（LiftSync Warning Rules V0.1）。數字＝次數；右側為逐次最終狀態（○未觸發 ▲IMU ◆EMG ▲◆雙項 ？資料不足）。'),
    h('thead', {}, h('tr', {}, th('日期'), th('測量時間'), th('測量'), th('EMG 有效性'), th('IMU 有效性'), th('排除／警示原因'), th('IMU 警示次數'), th('EMG 提醒次數'), th('逐次判斷'))), h('tbody', {}, body)));
}
export const validityText = v => ({ valid: '有效', valid_with_warnings: '有效（有警告）', invalid: '無效', missing: '無此通道' }[v.status] ?? v.status);

export function validityPanel(run) {
  const list = (items, empty) => items.length ? h('ul', { class: 'plain' }, items.map(x => h('li', {}, h('span', { class: `chip st-${x.kind === 'excluded' ? 'fail' : 'warn'}` }, x.kind === 'excluded' ? '不可用／不足' : '警告'), ' ', h('span', { class: 'faint' }, `[${x.scope}]`), ' ', x.zh))) : h('p', { class: 'faint' }, empty);
  const f = run.files;
  const file = (k, label) => f[k] ? h('li', {}, `${label}：`, h('code', {}, f[k].path), f[k].format_zh ? h('span', { class: 'faint' }, `（${f[k].format_zh}）`) : null) : h('li', { class: 'faint' }, `${label}：無`);
  return h('div', { class: 'validity' },
    h('div', { class: 'chip-row' }, h('span', { class: 'badge' }, `EMG：${validityText(run.validity.emg)}`), h('span', { class: 'badge' }, `IMU：${validityText(run.validity.imu)}`), h('span', { class: 'badge' }, `分段：${run.segmentation.source_zh ?? '無'}`), h('span', { class: 'badge' }, `日期來源：${run.date_source ?? '無'}`)),
    h('h3', {}, '排除／警示原因'), list(run.exclusions, '沒有排除或警告項目。'),
    h('h3', {}, '使用的檔案'), h('ul', { class: 'plain' }, file('emg', 'EMG'), file('imu', 'IMU'), file('session', 'Session JSON'), file('events', 'LED events'), file('metadata', 'metadata'), file('integrated', 'integrated'),
      h('li', {}, `影片：${run.videos?.length ? run.videos.map(v => v.path).join('、') : '無（僅偵測壓縮檔內的影片檔名）'}`), h('li', {}, `標註：${run.label_comparison.length || run.segmentation.source === 'annotation' ? '有' : '無'}`)),
    h('h3', {}, '時間軸'), h('p', {}, run.axis.sync_zh, h('span', { class: 'faint' }, `　EMG：${run.axis.emg_basis_zh ?? '—'}；IMU：${run.axis.imu_basis_zh ?? '—'}`)),
    run.notes.length ? [h('h3', {}, '備註'), h('ul', { class: 'plain' }, run.notes.map(n => h('li', {}, n)))] : null);
}

export function rulesPanel() {
  const row = (k, v, note) => h('tr', {}, h('th', { scope: 'row' }, h('code', {}, k)), h('td', { class: 'num' }, String(v)), h('td', {}, note));
  return h('div', {},
    h('p', {}, h('strong', {}, RULES_VERSION), '：獨立於畫面的規則引擎（', h('code', {}, 'app/replay/rules.mjs'), '），每個判斷都帶輸入範圍、公式與參數，可追溯到原始檔的列號／行號。'),
    h('h3', {}, '規則 1　IMU Roll 角度偏移提醒'),
    h('ul', {}, h('li', {}, FORMULAS.roll_baseline), h('li', {}, FORMULAS.delta_roll), h('li', {}, FORMULAS.roll_trigger), h('li', {}, '+20° 與 −20° 都會觸發；短暫尖峰（< 0.3 s）不觸發；缺值或資料中斷不會被當成正常（該區段標示「資料不足」）。'), h('li', {}, 'Pitch 只顯示，不是警示輸入。Roll 是裝置相對角度；穿戴位置與座標對應確認前，不稱為軀幹傾斜角。')),
    h('h3', {}, '規則 2　EMG 活動差異'),
    h('ul', {}, h('li', {}, FORMULAS.emg_active), h('li', {}, FORMULAS.emg_rest), h('li', {}, FORMULAS.emg_decision), h('li', {}, FORMULAS.emg_ratio), h('li', {}, 'RMS 單位為 ADC counts，不是肌肉力量。有效樣本不足時標示「資料不足」，不判為正常。若原始資料已有人工標註的動作區段，優先使用，不覆蓋。')),
    h('h3', {}, '綜合判定'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'compact' }, h('caption', {}, '綜合判定表'), h('thead', {}, h('tr', {}, th('IMU'), th('EMG'), th('結果'))), h('tbody', {},
      ...[['無警示', '明顯差異', 'none'], ['有警示', '明顯差異', 'imu_alert'], ['無警示', '不明顯', 'emg_weak'], ['有警示', '不明顯', 'both'], ['資料不足', '任意', 'insufficient'], ['無警示', '資料不足', 'insufficient'], ['有警示', '資料不足', 'imu_alert']].map(([a, b, f], i) => h('tr', {}, h('td', {}, a), h('td', {}, b), h('td', {}, statusChip(f), i > 4 ? h('span', { class: 'faint' }, '（規格未列；本版解讀，見文件）') : null)))))),
    h('h3', {}, '參數'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'compact' }, h('caption', {}, 'SPEC＝規格指定，不可調整；IMPL＝為了讓規則可判定而補上的實作參數，已在回測前固定'), h('thead', {}, h('tr', {}, th('參數'), th('值'), th('說明'))), h('tbody', {},
      row('roll_threshold_deg', SPEC_PARAMS.roll_threshold_deg, 'SPEC：|Δroll| 嚴格大於此值'), row('roll_min_duration_s', SPEC_PARAMS.roll_min_duration_s, 'SPEC：持續時間 ≥ 此值'), row('emg_metric', SPEC_PARAMS.emg_metric, 'SPEC：RMS（ADC counts）'), row('emg_rest_percentile', SPEC_PARAMS.emg_rest_percentile, 'SPEC：rest 的百分位數（R-7 線性插值）'),
      row('baseline_statistic', IMPL_PARAMS.baseline_statistic, 'IMPL：baseline 取初始靜止區間的中位數'), row('baseline_min_samples', IMPL_PARAMS.baseline_min_samples, 'IMPL：baseline 至少需要的有效樣本數'), row('gap_factor', IMPL_PARAMS.gap_factor, 'IMPL：相鄰有效樣本間隔 > 此倍數 × 中位數間隔 → 資料中斷'),
      row('emg_min_valid_samples', IMPL_PARAMS.emg_min_valid_samples, 'IMPL：動作與休息區段各自至少需要的有效 RMS 樣本數'), row('emg_min_coverage', IMPL_PARAMS.emg_min_coverage, 'IMPL：有效樣本涵蓋區段長度的比例下限')))),
    h('div', { class: 'notice warn', role: 'note' }, h('ul', { class: 'plain' }, DISCLAIMERS_ZH.map(d => h('li', {}, d)))));
}
export { fmt, num, SEGMENT_SOURCE_ZH, ROLE_ZH, ROLES, FINAL_STATUS_ZH };
