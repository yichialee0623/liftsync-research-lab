// 研究用圖表（純函式；不含 DOM、不讀檔）。回傳「節點樹」{tag, attrs, children}，
// 可序列化成獨立 SVG 檔（serialize，供 CLI 輸出）或用頁面的 svg() 建立 DOM 元素（toDOM；不使用 innerHTML）。
// 圖表只呈現描述性統計；不含準確率、靈敏度或特異度，也不標示「最佳」門檻。
import { quantile } from '../analysis/stats.mjs';

export const CHARTS_VERSION = 'charts-svg-0.1.0';
export const n = (tag, attrs = {}, ...children) => ({ tag, attrs, children: children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false) });
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmtNum = v => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2))));

export function serialize(node, { xmlns = true } = {}) {
  if (typeof node === 'string' || typeof node === 'number') return esc(node);
  const attrs = { ...(xmlns && node.tag === 'svg' ? { xmlns: 'http://www.w3.org/2000/svg' } : {}), ...node.attrs };
  const a = Object.entries(attrs).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => ` ${k}="${esc(typeof v === 'number' ? fmtNum(v) : v)}"`).join('');
  return node.children.length ? `<${node.tag}${a}>${node.children.map(c => serialize(c, { xmlns: false })).join('')}</${node.tag}>` : `<${node.tag}${a}/>`;
}
/** svgFn 為 core/dom.mjs 的 svg(tag, attrs, ...children)。 */
export function toDOM(node, svgFn) {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  const attrs = Object.fromEntries(Object.entries(node.attrs).filter(([, v]) => v !== null && v !== undefined));
  return svgFn(node.tag, attrs, ...node.children.map(c => toDOM(c, svgFn)));
}

export const THEMES = Object.freeze({
  light: { bg: '#ffffff', fg: '#1f2937', muted: '#6b7280', grid: '#d1d5db', axis: '#6b7280', cell0: [241, 245, 249], cell1: [29, 78, 216], roll: '#2563eb', emg: '#ea580c', danger: '#dc2626', ok: '#16a34a', warn: '#b45309', box: '#93c5fd', box2: '#fdba74', pct: ['#9ecae1', '#6baed6', '#3182bd', '#08519c'] },
  dark: { bg: '#0f1624', fg: '#e6ebf5', muted: '#a3adc0', grid: '#2a3446', axis: '#a3adc0', cell0: [27, 35, 48], cell1: [106, 176, 255], roll: '#6ab0ff', emg: '#ff7a1a', danger: '#ff6b6b', ok: '#3ecf8e', warn: '#f5c542', box: '#3b6aa8', box2: '#a85a1a', pct: ['#4a6a8c', '#5f8dc0', '#6ab0ff', '#b9d9ff'] },
});
const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const mix = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
const rgb = c => `rgb(${c[0]},${c[1]},${c[2]})`;
const textOn = (c, th) => { const L = lum(c); return L > 0.35 ? '#111827' : '#ffffff'; };
const text = (x, y, s, o = {}) => n('text', { x, y, 'font-size': o.size ?? 11, 'text-anchor': o.anchor ?? 'start', fill: o.fill, 'font-weight': o.weight ?? null, transform: o.rotate ? `rotate(${o.rotate} ${x} ${y})` : null, 'font-family': 'system-ui, "Noto Sans TC", sans-serif' }, String(s));
const frame = (W, H, th, title, desc, kind, body) => n('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': title, 'data-kind': kind }, n('title', {}, title), n('desc', {}, desc),
  n('rect', { x: 0, y: 0, width: W, height: H, fill: th.bg }), ...body);
const niceTicks = (lo, hi, k = 5) => { const span = hi - lo || 1; const raw = span / k; const mag = 10 ** Math.floor(Math.log10(raw)); const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) ?? raw; const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(10))); return out; };

/** 熱度圖：rows × cols 矩陣；cell = {label, sub?, value, mark?}；mark = V0.1 基準格（加粗外框）。 */
export function heatmap({ title, desc, rowLabels, colLabels, cells, rowTitle, colTitle, theme = 'light', cellW = 128, cellH = 54, vmax = null, note = null }) {
  const th = THEMES[theme];
  const noteLines = note ? [].concat(note) : [];
  const L = 96, T = 70, W = Math.max(L + colLabels.length * cellW + 24, 560), H = T + rowLabels.length * cellH + 40 + noteLines.length * 16;
  const vals = cells.flat().map(c => c?.value).filter(v => typeof v === 'number');
  const max = vmax ?? Math.max(1, ...vals);
  const body = [text(W / 2, 22, title, { anchor: 'middle', size: 14, weight: 700, fill: th.fg })];
  body.push(text(L + (colLabels.length * cellW) / 2, 44, colTitle, { anchor: 'middle', fill: th.muted }));
  body.push(text(14, T + (rowLabels.length * cellH) / 2, rowTitle, { anchor: 'middle', fill: th.muted, rotate: -90 }));
  colLabels.forEach((c, j) => body.push(text(L + j * cellW + cellW / 2, T - 8, c, { anchor: 'middle', fill: th.fg })));
  rowLabels.forEach((r, i) => body.push(text(L - 8, T + i * cellH + cellH / 2 + 4, r, { anchor: 'end', fill: th.fg })));
  cells.forEach((row, i) => row.forEach((c, j) => {
    const x = L + j * cellW, y = T + i * cellH;
    if (!c || c.value === null || c.value === undefined) { body.push(n('rect', { x, y, width: cellW - 2, height: cellH - 2, fill: 'none', stroke: th.grid, 'stroke-dasharray': '4 3' }), text(x + cellW / 2, y + cellH / 2 + 4, '—', { anchor: 'middle', fill: th.muted })); return; }
    const col = mix(th.cell0, th.cell1, Math.min(1, c.value / max));
    body.push(n('rect', { x, y, width: cellW - 2, height: cellH - 2, fill: rgb(col), stroke: c.mark ? th.fg : c.hl ? th.warn : th.grid, 'stroke-width': c.mark || c.hl ? 3 : 1, 'stroke-dasharray': c.hl && !c.mark ? '6 3' : null }));
    const tc = textOn(col, th);
    body.push(text(x + (cellW - 2) / 2, y + (c.sub ? 22 : 31), c.label ?? String(c.value), { anchor: 'middle', size: 15, weight: 700, fill: tc }));
    if (c.sub) body.push(text(x + (cellW - 2) / 2, y + 40, c.sub, { anchor: 'middle', size: 10.5, fill: tc }));
  }));
  const ly = T + rowLabels.length * cellH + 22;
  body.push(text(L, ly, `色階：0 → ${fmtNum(max)}（越深＝數值越大；粗實線框＝V0.1 基準 20°／0.3 s${cells.flat().some(c => c?.hl) ? '；虛線框＝目前沙盒參數' : ''}）`, { fill: th.muted, size: 10.5 }));
  noteLines.forEach((ln, i) => body.push(text(L, ly + 16 * (i + 1), ln, { fill: th.muted, size: 10.5 })));
  return frame(W, H, th, title, desc ?? title, 'heatmap', body);
}

/** 箱型圖：groups[{label, boxes:[{name, color, values}]}]。Tukey 1.5×IQR 鬚線；離群值以點顯示（不刪除）。 */
export function boxplot({ title, desc, groups, yLabel, hLines = [], theme = 'light', width = 720, height = 320, yMax = null, yMin = 0, note = null }) {
  const th = THEMES[theme];
  const L = 56, R = 16, T = 40, B = 58 + (note ? 16 : 0), iw = width - L - R, ih = height - T - B;
  const stats = groups.map(g => g.boxes.map(b => { const v = b.values.filter(Number.isFinite).sort((a, c) => a - c); if (v.length < 2) return { ...b, n: v.length }; const q1 = quantile(v, 0.25).value, q2 = quantile(v, 0.5).value, q3 = quantile(v, 0.75).value, iqr = q3 - q1;
    const lo = v.find(x => x >= q1 - 1.5 * iqr), hi = [...v].reverse().find(x => x <= q3 + 1.5 * iqr); return { ...b, n: v.length, q1, q2, q3, lo, hi, out: v.filter(x => x < lo || x > hi), max: v.at(-1), min: v[0] }; }));
  const top = yMax ?? Math.max(1, ...stats.flat().map(s => s.max ?? 0), ...hLines.map(h => h.y)) * 1.08;
  const Y = v => T + ih - ((v - yMin) / (top - yMin || 1)) * ih;
  const body = [text(width / 2, 20, title, { anchor: 'middle', size: 14, weight: 700, fill: th.fg }), text(14, T + ih / 2, yLabel, { anchor: 'middle', fill: th.muted, rotate: -90 })];
  for (const t of niceTicks(yMin, top)) body.push(n('line', { x1: L, x2: L + iw, y1: Y(t), y2: Y(t), stroke: th.grid, 'stroke-width': 1 }), text(L - 6, Y(t) + 4, fmtNum(t), { anchor: 'end', fill: th.muted, size: 10.5 }));
  body.push(n('line', { x1: L, x2: L, y1: T, y2: T + ih, stroke: th.axis }), n('line', { x1: L, x2: L + iw, y1: T + ih, y2: T + ih, stroke: th.axis }));
  for (const h of hLines) body.push(n('line', { x1: L, x2: L + iw, y1: Y(h.y), y2: Y(h.y), stroke: h.color ?? th.danger, 'stroke-dasharray': h.dash ?? '6 4', 'stroke-width': 1.2 }), text(L + iw - 2, Y(h.y) - 3, h.label ?? '', { anchor: 'end', fill: h.color ?? th.danger, size: 10.5 }));
  const gw = iw / Math.max(1, groups.length);
  groups.forEach((g, gi) => {
    const nb = g.boxes.length, bw = Math.min(30, (gw * 0.7) / nb), x0 = L + gi * gw + gw / 2 - (nb * bw + (nb - 1) * 6) / 2;
    stats[gi].forEach((s, bi) => {
      const x = x0 + bi * (bw + 6), cx = x + bw / 2, col = s.color ?? th.box;
      if (s.n < 2) { body.push(text(cx, T + ih - 6, 'n<2', { anchor: 'middle', fill: th.muted, size: 10 })); return; }
      body.push(n('line', { x1: cx, x2: cx, y1: Y(s.hi), y2: Y(s.lo), stroke: th.fg, 'stroke-width': 1.2 }), n('line', { x1: x + 4, x2: x + bw - 4, y1: Y(s.hi), y2: Y(s.hi), stroke: th.fg }), n('line', { x1: x + 4, x2: x + bw - 4, y1: Y(s.lo), y2: Y(s.lo), stroke: th.fg }),
        n('rect', { x, y: Y(s.q3), width: bw, height: Math.max(1, Y(s.q1) - Y(s.q3)), fill: col, stroke: th.fg, 'stroke-width': 1.2 }), n('line', { x1: x, x2: x + bw, y1: Y(s.q2), y2: Y(s.q2), stroke: th.fg, 'stroke-width': 2.4 }));
      for (const o of s.out.slice(0, 60)) body.push(n('circle', { cx, cy: Y(o), r: 2, fill: 'none', stroke: th.fg, 'stroke-width': 1 }));
    });
    body.push(text(L + gi * gw + gw / 2, T + ih + 16, g.label, { anchor: 'middle', fill: th.fg, size: 11 }));
  });
  const names = []; for (const b of groups[0]?.boxes ?? []) names.push(b);
  names.forEach((b, i) => { const lx = L + i * 150; body.push(n('rect', { x: lx, y: height - B + 34, width: 12, height: 12, fill: b.color ?? th.box, stroke: th.fg }), text(lx + 17, height - B + 44, b.name, { fill: th.fg, size: 11 })); });
  if (note) body.push(text(L, height - 8, note, { fill: th.muted, size: 10 }));
  return frame(width, height, th, title, desc ?? title, 'boxplot', body);
}

/** 時間序列：series[{name,color,xs,ys,width}]；bands[{x0,x1,color,opacity,label}]；hLines[{y,label,color,dash}]；marks[{x,label,color}]。 */
export function timeSeries({ title, desc, series, bands = [], hLines = [], marks = [], xLabel = '資料時間（s）', yLabel, yDomain, xMax, theme = 'light', width = 820, height = 300, note = null }) {
  const th = THEMES[theme];
  const L = 58, R = 16, T = 38, iw = width - L - R;
  const legend = series.filter(s => s.legend !== false);
  const perRow = Math.max(1, Math.floor(iw / 125)), legRows = Math.ceil(legend.length / perRow);
  const B = 50 + legRows * 16 + (note ? 16 : 0), ih = height - T - B;
  const all = series.flatMap(s => s.ys.filter(Number.isFinite));
  const lo = yDomain?.[0] ?? Math.min(0, ...all), hi = yDomain?.[1] ?? Math.max(1, ...all) * 1.08;
  const xm = Number.isFinite(xMax) && xMax > 0 ? xMax : Math.max(1, ...series.flatMap(s => s.xs.filter(Number.isFinite)));
  const X = v => L + (v / xm) * iw, Y = v => T + ih - ((v - lo) / (hi - lo || 1)) * ih;
  const body = [text(width / 2, 20, title, { anchor: 'middle', size: 14, weight: 700, fill: th.fg }), text(14, T + ih / 2, yLabel, { anchor: 'middle', fill: th.muted, rotate: -90 }), text(L + iw / 2, height - B + 34, xLabel, { anchor: 'middle', fill: th.muted })];
  for (const b of bands) body.push(n('rect', { x: X(b.x0), y: T, width: Math.max(1.5, X(b.x1) - X(b.x0)), height: ih, fill: b.color, opacity: b.opacity ?? 0.15, stroke: b.stroke ?? null, 'stroke-width': b.stroke ? 1.2 : null, 'stroke-dasharray': b.dash ?? null }));
  for (const t of niceTicks(lo, hi)) body.push(n('line', { x1: L, x2: L + iw, y1: Y(t), y2: Y(t), stroke: th.grid }), text(L - 6, Y(t) + 4, fmtNum(t), { anchor: 'end', fill: th.muted, size: 10.5 }));
  for (const t of niceTicks(0, xm, 8)) body.push(n('line', { x1: X(t), x2: X(t), y1: T + ih, y2: T + ih + 4, stroke: th.axis }), text(X(t), T + ih + 16, fmtNum(t), { anchor: 'middle', fill: th.muted, size: 10.5 }));
  body.push(n('line', { x1: L, x2: L, y1: T, y2: T + ih, stroke: th.axis }), n('line', { x1: L, x2: L + iw, y1: T + ih, y2: T + ih, stroke: th.axis }));
  for (const h of hLines) if (h.y >= lo && h.y <= hi) body.push(n('line', { x1: L, x2: L + iw, y1: Y(h.y), y2: Y(h.y), stroke: h.color ?? th.danger, 'stroke-dasharray': h.dash ?? '6 4', 'stroke-width': h.width ?? 1.2 }), text(h.left ? L + 4 : L + iw - 2, Y(h.y) - 3, h.label ?? '', { anchor: h.left ? 'start' : 'end', fill: h.color ?? th.danger, size: 10 }));
  for (const s of series) {
    let d = '', pen = false;
    s.xs.forEach((x, i) => { const y = s.ys[i]; if (!Number.isFinite(x) || !Number.isFinite(y)) { pen = false; return; } d += `${pen ? 'L' : 'M'}${X(x).toFixed(1)},${Y(Math.max(lo, Math.min(hi, y))).toFixed(1)}`; pen = true; });
    body.push(n('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width ?? 1.4, 'stroke-linejoin': 'round', 'stroke-dasharray': s.dash ?? null }));
  }
  for (const m of marks) body.push(n('line', { x1: X(m.x), x2: X(m.x), y1: T, y2: T + ih, stroke: m.color ?? th.danger, 'stroke-width': 1.6 }), text(X(m.x) + 3, T + 12, m.label ?? '', { fill: m.color ?? th.danger, size: 10 }));
  legend.forEach((s, i) => { const lx = L + (i % perRow) * 125, ly = T + ih + 54 + Math.floor(i / perRow) * 16; body.push(n('line', { x1: lx, x2: lx + 18, y1: ly, y2: ly, stroke: s.color, 'stroke-width': 2.4, 'stroke-dasharray': s.dash ?? null }), text(lx + 23, ly + 4, s.name, { fill: th.fg, size: 11 })); });
  if (note) body.push(text(L, height - 6, note, { fill: th.muted, size: 10 }));
  const node = frame(width, height, th, title, desc ?? title, 'timeseries', body);
  node.attrs['data-plot'] = `${L},${T},${iw},${ih},${xm}`; // 繪圖區（左,上,寬,高,x 最大值）：供頁面把點擊位置換算回資料時間
  return node;
}

/** 群組長條圖（比例 0–1）。groups[{label, bars:[{name, value, color, text?}]}]。 */
export function groupedBars({ title, desc, groups, yLabel, theme = 'light', width = 760, height = 320, yMax = 1, note = null, pct = true }) {
  const th = THEMES[theme];
  const L = 56, R = 16, T = 40, B = 62 + (note ? 16 : 0), iw = width - L - R, ih = height - T - B;
  const Y = v => T + ih - (v / yMax) * ih;
  const body = [text(width / 2, 20, title, { anchor: 'middle', size: 14, weight: 700, fill: th.fg }), text(14, T + ih / 2, yLabel, { anchor: 'middle', fill: th.muted, rotate: -90 })];
  for (const t of niceTicks(0, yMax)) body.push(n('line', { x1: L, x2: L + iw, y1: Y(t), y2: Y(t), stroke: th.grid }), text(L - 6, Y(t) + 4, pct ? `${Math.round(t * 100)}%` : fmtNum(t), { anchor: 'end', fill: th.muted, size: 10.5 }));
  body.push(n('line', { x1: L, x2: L, y1: T, y2: T + ih, stroke: th.axis }), n('line', { x1: L, x2: L + iw, y1: T + ih, y2: T + ih, stroke: th.axis }));
  const gw = iw / Math.max(1, groups.length);
  groups.forEach((g, gi) => {
    const nb = g.bars.length, bw = Math.min(26, (gw * 0.8) / nb), x0 = L + gi * gw + gw / 2 - (nb * bw) / 2;
    g.bars.forEach((b, bi) => {
      const x = x0 + bi * bw;
      if (b.value === null || b.value === undefined) { body.push(text(x + bw / 2, T + ih - 4, '—', { anchor: 'middle', fill: th.muted, size: 10 })); return; }
      body.push(n('rect', { x: x + 1, y: Y(b.value), width: bw - 2, height: Math.max(1, T + ih - Y(b.value)), fill: b.color, stroke: th.fg, 'stroke-width': 0.8 }), text(x + bw / 2, Y(b.value) - 3, b.text ?? (pct ? `${Math.round(b.value * 100)}` : fmtNum(b.value)), { anchor: 'middle', fill: th.fg, size: 9.5 }));
    });
    body.push(text(L + gi * gw + gw / 2, T + ih + 15, g.label, { anchor: 'middle', fill: th.fg, size: 10.5 }));
  });
  (groups[0]?.bars ?? []).forEach((b, i) => { const lx = L + i * 110, ly = height - B + 32; body.push(n('rect', { x: lx, y: ly, width: 12, height: 12, fill: b.color, stroke: th.fg }), text(lx + 17, ly + 10, b.name, { fill: th.fg, size: 11 })); });
  if (note) body.push(text(L, height - 8, note, { fill: th.muted, size: 10 }));
  return frame(width, height, th, title, desc ?? title, 'bars', body);
}
