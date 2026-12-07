// 小型 DOM 工具（避免 innerHTML 注入：一律以 textContent / createElement 建立節點）。
const SVG_NS = 'http://www.w3.org/2000/svg';
function make(el, attrs, children) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  return append(el, children);
}
/** 建立 HTML 元素。 */
export function h(tag, attrs = {}, ...children) { return make(document.createElement(tag), attrs, children); }
/** 建立 SVG 元素（命名空間正確）。 */
export function svg(tag, attrs = {}, ...children) { return make(document.createElementNS(SVG_NS, tag), attrs, children); }
export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function debounce(fn, ms = 120) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
/** 監看容器寬度變化（圖表需依實際像素寬重畫，字級才不會被縮放）。 */
export function onWidth(el, fn) {
  let last = 0;
  const run = () => { const w = Math.round(el.clientWidth); if (w && w !== last) { last = w; fn(w); } };
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(debounce(run, 80)).observe(el);
  run();
}
