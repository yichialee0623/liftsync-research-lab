// 待開發模組的說明頁：只顯示規格摘要與依賴條件，沒有任何可操作的分析功能。
import { h, $ } from '../core/dom.mjs';
import { mountChrome, homeHref, moduleHref, toolHref } from '../core/site.mjs';
import { byId, MODULES } from '../domain/modules.mjs';

const id = new URLSearchParams(location.search).get('id');
const m = byId(id);
mountChrome({ active: m?.id ?? 'home' });
const main = $('#main');

if (!m) {
  document.title = '找不到模組 — LiftSync Research Lab';
  main.replaceChildren(h('h1', {}, '找不到這個模組'), h('p', {}, '網址中的模組編號不存在。請從首頁選擇 10 個模組之一。'), h('a', { class: 'btn primary', href: homeHref() }, '回到首頁'));
} else if (m.status === 'available') {
  location.replace(moduleHref(m)); // 已可用的模組導向其教學頁
} else if (m.status === 'partial') {
  document.title = `${m.id} ${m.short}（部分可用）— LiftSync Research Lab`;
  main.replaceChildren(
    h('nav', { class: 'crumbs', 'aria-label': '路徑' }, h('a', { href: homeHref() }, '首頁'), ' / ', `模組 ${m.id}`),
    h('div', { class: 'page-head' },
      h('h1', {}, `${m.id} ${m.short}`),
      h('div', { class: 'tags' }, h('span', { class: 'badge partial' }, `部分可用 · 完整版規劃於 ${m.target}`), h('span', { class: 'badge' }, m.en)),
      h('div', { class: 'notice info', role: 'note' }, h('strong', {}, '部分功能已在研究工具中提供。'), '此頁只列出已完成與未完成的範圍；實際操作請開啟研究工具。')),
    h('section', { class: 'section', 'aria-labelledby': 'done-h' }, h('h2', { id: 'done-h' }, '已提供'), h('p', { class: 'prose' }, m.done),
      h('a', { class: 'btn primary', href: toolHref(m.tool), 'data-tool-link': m.tool }, m.tool === 'inspector' ? '開啟實驗資料檢查站' : '開啟實驗分析頁')),
    h('section', { class: 'section', 'aria-labelledby': 'miss-h' }, h('h2', { id: 'miss-h' }, '尚未提供'), h('p', { class: 'prose' }, m.missing), h('p', { class: 'prose muted' }, m.needs ?? '')),
    h('section', { class: 'section', 'aria-labelledby': 'spec-h' }, h('h2', { id: 'spec-h' }, '完整模組規格（規劃）'), h('p', { class: 'prose' }, m.purpose), h('p', { class: 'prose' }, m.output)),
    h('div', { class: 'btn-row' }, h('a', { class: 'btn', href: homeHref() }, '回到首頁')));
} else {
  document.title = `${m.id} ${m.short}（開發中）— LiftSync Research Lab`;
  main.replaceChildren(
    h('nav', { class: 'crumbs', 'aria-label': '路徑' }, h('a', { href: homeHref() }, '首頁'), ' / ', `模組 ${m.id}`),
    h('div', { class: 'page-head' },
      h('h1', {}, `${m.id} ${m.short}`),
      h('div', { class: 'tags' }, h('span', { class: 'badge planned' }, `開發中 · 規劃於 ${m.target}`), h('span', { class: 'badge' }, m.en)),
      h('div', { class: 'notice warn', role: 'note' }, h('strong', {}, '尚未開發。'), `此模組規劃於 ${m.target}，V0.1 沒有任何可操作的分析功能；以下是規格摘要，不代表已實作。`)),
    h('section', { class: 'section', 'aria-labelledby': 'purpose-h' },
      h('h2', { id: 'purpose-h' }, '使用目的、輸入與操作（規劃）'), h('p', { class: 'prose' }, m.purpose)),
    h('section', { class: 'section', 'aria-labelledby': 'out-h' },
      h('h2', { id: 'out-h' }, '輸出與驗收（規劃）'), h('p', { class: 'prose' }, m.output)),
    h('section', { class: 'section', 'aria-labelledby': 'need-h' },
      h('h2', { id: 'need-h' }, '前置條件與界線'), h('p', { class: 'prose' }, m.needs ?? '—'),
      h('p', { class: 'prose muted' }, '共同要求：帶出來源、肌肉位置、單位、時基及參數；合成資料在畫面及匯出持續標記；缺資料呈現缺值與原因；所有推論標示研究狀態與適用範圍。')),
    h('div', { class: 'btn-row' }, h('a', { class: 'btn primary', href: homeHref() }, '回到首頁'),
      ...MODULES.filter(x => x.status === 'available').map(x => h('a', { class: 'btn', href: moduleHref(x) }, `開啟 ${x.id} ${x.short}`))));
}
