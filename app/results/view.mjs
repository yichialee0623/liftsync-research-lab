// 訓練成果回放頁的畫面元件（DOM）：人體肌肉示意、裝置傾角卡、讀值卡。不含計算；數值全來自 model.mjs。
import { h, svg } from '../core/dom.mjs';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
export const f = (v, d = 1) => (isNum(v) ? v.toFixed(d) : '—');
export const signed = (v, d = 1) => (isNum(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}` : '—');

/**
 * 背面人體示意（本專案自繪的簡化圖，不是解剖圖）：紅色區域只是肌群位置示意，不是各肌肉的即時量測值。
 * 感測器圓點位置是示意；實際貼片位置以實驗紀錄為準（本頁不假設）。
 */
export function bodyFigure() {
  const skin = '#3a4558', muscle = '#c0392b';
  const g = svg('g');
  g.append(
    svg('circle', { cx: 100, cy: 34, r: 20, fill: skin }),
    svg('rect', { x: 91, y: 52, width: 18, height: 14, rx: 6, fill: skin }),
    svg('path', { d: 'M52 80 Q60 64 100 64 Q140 64 148 80 L156 150 L146 154 L138 104 L132 176 L128 254 L72 254 L68 176 L62 104 L54 154 L44 150 Z', fill: skin }),
    // 斜方肌／菱形肌／闊背肌的位置示意
    svg('path', { d: 'M100 66 L70 82 L84 112 L100 124 L116 112 L130 82 Z', fill: muscle, opacity: 0.85 }),
    svg('path', { d: 'M84 114 L66 108 L68 170 L92 186 L100 128 Z', fill: muscle, opacity: 0.55 }),
    svg('path', { d: 'M116 114 L134 108 L132 170 L108 186 L100 128 Z', fill: muscle, opacity: 0.55 }),
    svg('path', { d: 'M100 66 L100 190', stroke: '#1d2430', 'stroke-width': 1.4, fill: 'none', opacity: 0.7 }),
  );
  const puck = svg('g', { class: 'rs-puck' }, svg('circle', { cx: 100, cy: 108, r: 11, fill: '#caff32' }), svg('circle', { cx: 96, cy: 106, r: 2, fill: '#202b12' }), svg('circle', { cx: 104, cy: 106, r: 2, fill: '#202b12' }));
  return svg('svg', { viewBox: '0 0 200 262', role: 'img', 'aria-label': '背面人體肌群位置示意與感測器位置示意；紅色不是各肌肉的即時量測值', focusable: 'false' }, g, puck);
}

/** 裝置傾角示意：圓盤＋指針，指針依 Δ Roll（相對 baseline）旋轉。純示意，不代表人體姿勢。 */
export function orientationSymbol() {
  const pointer = svg('g', { class: 'rs-pointer', transform: 'rotate(0 50 50)' }, svg('rect', { x: 32, y: 43, width: 36, height: 14, rx: 5, fill: '#3b4d66', stroke: '#68c7ee', 'stroke-width': 2 }), svg('path', { d: 'M50 50 L76 50', stroke: '#68c7ee', 'stroke-width': 2.4, fill: 'none' }));
  const root = svg('svg', { viewBox: '0 0 100 100', 'aria-hidden': 'true', focusable: 'false' }, svg('circle', { cx: 50, cy: 50, r: 40, fill: 'none', stroke: '#4b5b74', 'stroke-width': 2 }), svg('path', { d: 'M12 50h76M50 12v76', stroke: '#3a4c65', 'stroke-width': 1.4, fill: 'none' }), pointer);
  return { root, set(deltaDeg) { const a = isNum(deltaDeg) ? Math.max(-45, Math.min(45, deltaDeg)) : 0; pointer.setAttribute('transform', `rotate(${a} 50 50)`); pointer.style.opacity = isNum(deltaDeg) ? '1' : '0.3'; } };
}

/** 讀值格：{ el, set(text) }。 */
export function cell(label, unit = null, id = null) {
  const v = h('strong', { id }, '—');
  const el = h('div', { class: 'rs-cell' }, h('span', {}, label, unit ? h('small', {}, ' ' + unit) : null), v);
  return { el, v, set(t) { if (v.textContent !== t) v.textContent = t; } };
}

/** 警示狀態標籤（顏色＋符號＋文字；不只靠顏色）。 */
export function stateChip(state, text = null) {
  return h('span', { class: 'rs-chip', 'data-tone': state.tone, 'data-state': state.code }, h('b', { 'aria-hidden': 'true' }, state.mark), ' ', text ?? state.zh);
}
