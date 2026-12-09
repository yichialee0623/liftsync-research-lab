// 輕量 SVG 圖表（無外部依賴）。每張圖提供 <title>/<desc> 與文字摘要（由呼叫端放在 figcaption）。
// 圖寬依容器實際像素決定，字級不會被縮放。缺值（null）斷線並以淡色標示，不補 0。
import { svg } from './dom.mjs';

/** 有色文字：以 CSSOM 設色（樣式表的 svg text 規則優先於 fill 屬性；也不使用 inline style 屬性以符合 CSP）。 */
const ctext = (attrs, content, color) => { const t = svg('text', attrs, content); if (color) t.style.fill = color; return t; };

const nice = (lo, hi, ticks = 5) => {
  if (lo === hi) { lo -= 1; hi += 1; }
  const raw = (hi - lo) / ticks, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, out = [];
  for (let v = a; v <= b + step / 2; v += step) out.push(Number(v.toPrecision(12)));
  return out;
};

/**
 * @param {object} o
 * @param {number} o.width 像素寬
 * @param {number} [o.height]
 * @param {{name:string,color:string,values?:(number|null)[],xs?:(number|null)[],segments?:{x0:number,x1:number,v:number|null}[],x0?:number,dx?:number,width?:number,dash?:string}[]} o.series
 *   xs：不等間距的 x（與 values 等長）。點數遠多於像素時以「每像素欄 min/max」抽樣，保留峰值與缺值斷線。
 * @param {number} o.xMin, o.xMax  資料 x 範圍（預設 0..n）
 * @param {[number,number]} [o.yDomain]
 * @param {{y:number,label:string,color:string,dash?:string}[]} [o.hLines]
 * @param {{x0:number,x1:number,color:string,label?:string,opacity?:number}[]} [o.bands]  x 方向區間底色
 * @param {{y0:number,y1:number,color:string,opacity?:number}[]} [o.yBands]
 * @param {number[]} [o.vLines]
 * @param {{x:number,color:string,dash?:string,label?:string}[]} [o.vMarks]  有色標線（例如提示時間）
 * @param {{x0:number,x1:number,color:string,row?:number,label?:string}[]} [o.strips]  圖頂細條（例如提示區間）
 * @param {string} o.title, o.desc, o.xLabel, o.yLabel
 */
export function lineChart(o) {
  const W = Math.max(280, o.width), H = o.height ?? 240, m = { l: 52, r: 12, t: 12, b: 34 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const n = Math.max(...o.series.map(s => (s.values ?? s.segments ?? []).length));
  const xMin = o.xMin ?? 0, xMax = o.xMax ?? Math.max(1, n - 1);
  const inX = (s, i) => !s.xs || (s.xs[i] !== null && s.xs[i] >= xMin && s.xs[i] <= xMax);
  const all = o.series.flatMap(s => (s.segments ? s.segments.map(g => g.v) : s.values.filter((v, i) => inX(s, i))).filter(v => v !== null && Number.isFinite(v)));
  let [lo, hi] = o.yDomain ?? (all.length ? [Math.min(...all), Math.max(...all)] : [0, 1]);
  if (!o.yDomain) { const pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad; }
  const yt = nice(lo, hi, Math.max(2, Math.floor(ih / 44)));
  if (!o.yDomain) { lo = Math.min(lo, yt[0]); hi = Math.max(hi, yt.at(-1)); } else { lo = o.yDomain[0]; hi = o.yDomain[1]; }
  const X = x => m.l + ((x - xMin) / (xMax - xMin || 1)) * iw, Y = y => m.t + (1 - (y - lo) / (hi - lo || 1)) * ih;
  const g = svg('g');
  for (const b of o.bands ?? []) g.append(svg('rect', { x: X(b.x0), y: m.t, width: Math.max(1, X(b.x1) - X(b.x0)), height: ih, fill: b.color, opacity: b.opacity ?? .18 }));
  for (const b of o.yBands ?? []) g.append(svg('rect', { x: m.l, y: Y(Math.min(hi, b.y1)), width: iw, height: Math.max(0, Y(Math.max(lo, b.y0)) - Y(Math.min(hi, b.y1))), fill: b.color, opacity: b.opacity ?? .14 }));
  for (const v of yt) if (v >= lo && v <= hi) {
    g.append(svg('line', { class: 'grid', x1: m.l, x2: m.l + iw, y1: Y(v), y2: Y(v) }), svg('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, String(v)));
  }
  const xt = nice(xMin, xMax, Math.max(2, Math.floor(iw / 90)));
  for (const v of xt) if (v >= xMin && v <= xMax) g.append(svg('line', { class: 'axis', x1: X(v), x2: X(v), y1: m.t + ih, y2: m.t + ih + 4 }), svg('text', { x: X(v), y: m.t + ih + 17, 'text-anchor': 'middle' }, String(v)));
  g.append(svg('line', { class: 'axis', x1: m.l, x2: m.l, y1: m.t, y2: m.t + ih }), svg('line', { class: 'axis', x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih }));
  for (const v of o.vMarks ?? []) if (v.x >= xMin && v.x <= xMax) g.append(svg('line', { x1: X(v.x), x2: X(v.x), y1: m.t, y2: m.t + ih, stroke: v.color, 'stroke-width': 1, 'stroke-dasharray': v.dash ?? '3 3' }));
  for (const st of o.strips ?? []) { const a = Math.max(xMin, st.x0), b = Math.min(xMax, st.x1); if (b > a) g.append(svg('rect', { x: X(a), y: m.t + 1 + (st.row ?? 0) * 7, width: Math.max(1, X(b) - X(a) - 1), height: 5, fill: st.color, opacity: .9 })); }
  for (const x of o.vLines ?? []) g.append(svg('line', { x1: X(x), x2: X(x), y1: m.t, y2: m.t + ih, stroke: '#3b445a', 'stroke-width': 1 }));
  for (const l of o.hLines ?? []) if (l.y >= lo && l.y <= hi) g.append(svg('line', { x1: m.l, x2: m.l + iw, y1: Y(l.y), y2: Y(l.y), stroke: l.color, 'stroke-width': 1.2, 'stroke-dasharray': l.dash ?? '6 4' }),
    l.label ? ctext({ x: m.l + iw - 4, y: Y(l.y) - 4, 'text-anchor': 'end' }, l.label, l.color) : null);
  for (const s of o.series) {
    let d = '';
    if (s.segments) {                                   // 窗摘要：每段 [x0,x1) 為一條水平線；值為 null 的段落留空
      for (const seg of s.segments) {
        if (seg.v === null || !Number.isFinite(seg.v)) continue;
        d += `M${X(seg.x0).toFixed(1)},${Y(seg.v).toFixed(1)}L${X(Math.min(seg.x1, xMax)).toFixed(1)},${Y(seg.v).toFixed(1)}`;
      }
    } else if (s.xs) {                                  // 不等間距；必要時每像素欄取 min/max
      d = xyPath(s.xs, s.values, X, Y, xMin, xMax, iw);
    } else {
      const dx = s.dx ?? 1, x0 = s.x0 ?? 0;
      let pen = false;
      s.values.forEach((v, i) => {
        if (v === null || !Number.isFinite(v)) { pen = false; return; }   // 缺值斷線，不補 0
        d += `${pen ? 'L' : 'M'}${X(x0 + i * dx).toFixed(1)},${Y(v).toFixed(1)}`; pen = true;
      });
    }
    if (d) g.append(svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width ?? 1.4, 'stroke-dasharray': s.dash ?? null, 'stroke-linejoin': 'round' }));
  }
  for (const b of o.bands ?? []) if (b.label) g.append(ctext({ x: X(b.x0) + 3, y: m.t + 11 }, b.label, b.color));
  if (o.xLabel) g.append(svg('text', { x: m.l + iw / 2, y: H - 4, 'text-anchor': 'middle' }, o.xLabel));
  if (o.yLabel) g.append(svg('text', { x: 12, y: m.t + ih / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${m.t + ih / 2})` }, o.yLabel));
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.title, focusable: 'false',
    'data-w': W, 'data-l': m.l, 'data-iw': iw, 'data-t': m.t, 'data-ih': ih, 'data-xmin': xMin, 'data-xmax': xMax }, svg('title', {}, o.title), svg('desc', {}, o.desc ?? ''), g);
  return root;
}

/** 不等間距折線路徑。點數 > 3×像素寬時，每像素欄輸出 min 與 max（依出現順序），缺值斷線。 */
function xyPath(xs, ys, X, Y, xMin, xMax, iw) {
  let d = '', pen = false;
  const n = xs.length, dense = n > iw * 3;
  if (!dense) {
    for (let i = 0; i < n; i++) {
      const x = xs[i], y = ys[i];
      if (x === null || y === null || !Number.isFinite(y) || x < xMin || x > xMax) { if (x === null || y === null || !Number.isFinite(y)) pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`; pen = true;
    }
    return d;
  }
  let col = null, lo = null, hi = null, loI = 0, hiI = 0;
  const flush = () => {
    if (col === null) return;
    const pts = loI <= hiI ? [lo, hi] : [hi, lo];
    for (const v of pts) { d += `${pen ? 'L' : 'M'}${col.toFixed(1)},${Y(v).toFixed(1)}`; pen = true; }
    col = null;
  };
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    if (x === null || y === null || !Number.isFinite(y)) { flush(); pen = false; continue; }
    if (x < xMin || x > xMax) continue;
    const c = Math.round(X(x));
    if (c !== col) { flush(); col = c; lo = hi = y; loI = hiI = i; }
    else { if (y < lo) { lo = y; loI = i; } if (y > hi) { hi = y; hiI = i; } }
  }
  flush();
  return d;
}

/** 匯出用 SVG：內嵌樣式（不依賴頁面 CSS）、加白／深背景。回傳字串。 */
export function svgForExport(el, { theme = 'light' } = {}) {
  const c = el.cloneNode(true);
  c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  const dark = theme === 'dark';
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = `text{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;fill:${dark ? '#a3adc0' : '#333'}} .axis{stroke:${dark ? '#3b445a' : '#666'}} .grid{stroke:${dark ? '#2a3142' : '#ddd'};stroke-dasharray:2 4}`;
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', dark ? '#151922' : '#ffffff');
  c.insertBefore(style, c.firstChild); c.insertBefore(bg, style.nextSibling);
  for (const t of c.querySelectorAll('text')) if (t.style.fill) { t.setAttribute('fill', t.style.fill); t.style.removeProperty('fill'); }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(c);
}

/** 回合比較點圖：每組類別（x）×回合（點），y 為數值；附誤差線（±SD）。 */
export function dotPlot(o) {
  const W = Math.max(280, o.width), H = o.height ?? 240, m = { l: 52, r: 12, t: 14, b: 44 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const vals = o.points.flatMap(p => [p.y, p.lo, p.hi]).filter(v => v !== null && v !== undefined && Number.isFinite(v));
  let lo = Math.min(0, ...vals), hi = vals.length ? Math.max(...vals) : 1; const pad = (hi - lo) * 0.08 || 1; hi += pad; if (lo < 0) lo -= pad;
  const yt = nice(lo, hi, Math.max(2, Math.floor(ih / 44))); lo = Math.min(lo, yt[0]); hi = Math.max(hi, yt.at(-1));
  const Y = y => m.t + (1 - (y - lo) / (hi - lo || 1)) * ih;
  const cats = o.categories, band = iw / Math.max(1, cats.length);
  const g = svg('g');
  for (const v of yt) if (v >= lo && v <= hi) g.append(svg('line', { class: 'grid', x1: m.l, x2: m.l + iw, y1: Y(v), y2: Y(v) }), svg('text', { x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, String(v)));
  g.append(svg('line', { class: 'axis', x1: m.l, x2: m.l, y1: m.t, y2: m.t + ih }), svg('line', { class: 'axis', x1: m.l, x2: m.l + iw, y1: m.t + ih, y2: m.t + ih }));
  cats.forEach((c, i) => g.append(svg('text', { x: m.l + band * (i + .5), y: m.t + ih + 16, 'text-anchor': 'middle' }, c)));
  const per = new Map();
  for (const p of o.points) {
    const ci = cats.indexOf(p.cat); if (ci < 0 || p.y === null || !Number.isFinite(p.y)) continue;
    const k = per.get(ci) ?? 0; per.set(ci, k + 1);
    const nIn = o.points.filter(q => q.cat === p.cat).length;
    const x = m.l + band * ci + band * (k + 1) / (nIn + 1);
    if (Number.isFinite(p.lo) && Number.isFinite(p.hi)) g.append(svg('line', { x1: x, x2: x, y1: Y(p.lo), y2: Y(p.hi), stroke: p.color, 'stroke-width': 1.4 }));
    g.append(svg('circle', { cx: x, cy: Y(p.y), r: 4.5, fill: p.color, stroke: '#0e1014', 'stroke-width': 1 }));
    g.append(ctext({ x, y: m.t + ih + 32, 'text-anchor': 'middle' }, p.label, p.color));
  }
  if (o.yLabel) g.append(svg('text', { x: 12, y: m.t + ih / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${m.t + ih / 2})` }, o.yLabel));
  return svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.title, focusable: 'false' }, svg('title', {}, o.title), svg('desc', {}, o.desc ?? ''), g);
}
