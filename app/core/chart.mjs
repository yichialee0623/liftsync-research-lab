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
 * @param {{name:string,color:string,values?:(number|null)[],segments?:{x0:number,x1:number,v:number|null}[],x0?:number,dx?:number,width?:number,dash?:string}[]} o.series
 * @param {number} o.xMin, o.xMax  資料 x 範圍（預設 0..n）
 * @param {[number,number]} [o.yDomain]
 * @param {{y:number,label:string,color:string,dash?:string}[]} [o.hLines]
 * @param {{x0:number,x1:number,color:string,label?:string,opacity?:number}[]} [o.bands]  x 方向區間底色
 * @param {{y0:number,y1:number,color:string,opacity?:number}[]} [o.yBands]
 * @param {number[]} [o.vLines]
 * @param {string} o.title, o.desc, o.xLabel, o.yLabel
 */
export function lineChart(o) {
  const W = Math.max(280, o.width), H = o.height ?? 240, m = { l: 52, r: 12, t: 12, b: 34 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const n = Math.max(...o.series.map(s => (s.values ?? s.segments ?? []).length));
  const xMin = o.xMin ?? 0, xMax = o.xMax ?? Math.max(1, n - 1);
  const all = o.series.flatMap(s => (s.segments ? s.segments.map(g => g.v) : s.values).filter(v => v !== null && Number.isFinite(v)));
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
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.title, focusable: 'false' }, svg('title', {}, o.title), svg('desc', {}, o.desc ?? ''), g);
  return root;
}
