// 共用外框：頂部列、模組選單、狀態橫幅、頁尾。
// 所有網址由本檔位置推算（import.meta.url），因此可部署在根路徑、子路徑或本機任何靜態伺服器下。
import { h, $ } from './dom.mjs';
import { MODULES, TOOLS } from '../domain/modules.mjs';
import { APP_VERSION, APP_NAME, SOURCE_COMMITS } from '../domain/provenance.mjs';

export const ROOT = new URL('../', import.meta.url);               // app/ 根
export const href = path => new URL(path, ROOT).href;
export const moduleHref = m => href(m.status === 'available' ? `modules/${m.slug}/index.html` : `modules/pending.html?id=${m.id}`);
export const toolHref = t => href((typeof t === 'string' ? TOOLS.find(x => x.id === t) : t).slug);
const STATUS_LABEL = { available: '可用', partial: '部分可用', planned: '開發中' };
export const statusLabel = s => STATUS_LABEL[s] ?? s;
export const homeHref = () => href('index.html');

export const UPSTREAM = Object.freeze({ repo: SOURCE_COMMITS.upstream_pinned.repo, commit: SOURCE_COMMITS.upstream_pinned.commit, inspected: SOURCE_COMMITS.upstream_inspected.commit });

function menu(activeId) {
  const panel = h('div', { class: 'panel', id: 'module-menu-panel' },
    h('a', { href: homeHref(), 'aria-current': activeId === 'home' ? 'page' : null }, h('span', { class: 'num' }, '⌂'), '首頁'),
    h('div', { class: 'menu-group' }, '研究工具'),
    ...TOOLS.map(t => h('a', { href: toolHref(t), 'aria-current': activeId === t.id ? 'page' : null, 'data-tool': t.id },
      h('span', { class: 'num' }, t.id === 'inspector' ? '◎' : t.id === 'replay' ? '▶' : t.id === 'validation' ? '✓' : t.id === 'results' ? '◉' : '◆'), h('span', {}, t.short), h('span', { class: 'badge st available' }, '可用'))),
    h('div', { class: 'menu-group' }, '10 個教學與規劃模組'),
    ...MODULES.map(m => h('a', { href: moduleHref(m), 'aria-current': activeId === m.id ? 'page' : null },
      h('span', { class: 'num' }, m.id), h('span', {}, m.short),
      h('span', { class: `badge st ${m.status}` }, statusLabel(m.status)))));
  const details = h('details', { class: 'menu' }, h('summary', { 'aria-controls': 'module-menu-panel' }, '模組選單'), panel);
  details.addEventListener('keydown', e => { if (e.key === 'Escape' && details.open) { details.open = false; $('summary', details).focus(); } });
  document.addEventListener('click', e => { if (details.open && !details.contains(e.target)) details.open = false; });
  return details;
}

export function mountChrome({ active = 'home', mode = 'teaching' } = {}) {
  enhanceTables();
  const header = $('#site-header');
  if (header) {
    header.className = 'site-header';
    header.replaceChildren(h('div', { class: 'bar' },
      h('a', { class: 'brand', href: homeHref(), 'aria-label': `${APP_NAME} 首頁` }, h('i', { class: 'mark', 'aria-hidden': 'true' }), h('strong', {}, APP_NAME), h('span', { class: 'sub' }, 'V' + APP_VERSION.split('.').slice(0, 2).join('.'))),
      h('nav', { 'aria-label': '模組導覽' }, menu(active))),
      h('div', { class: 'banner' }, h('div', { class: 'inner' },
        h('span', {}, h('b', {}, '研究用途'), ' · 非醫療器材'),
        mode === 'research'
          ? h('span', {}, h('b', {}, '資料：'), '你在本機選取的檔案；只在此分頁記憶體中處理，不上傳、不保存')
          : h('span', {}, h('b', {}, '資料：'), '合成教學資料與使用者輸入；不含真實人體量測'),
        h('span', {}, '不評分姿勢、不提供任何動作標準'))));
  }
  const footer = $('#site-footer');
  if (footer) {
    footer.className = 'site-footer';
    footer.replaceChildren(h('div', { class: 'inner' },
      h('div', {}, `${APP_NAME} v${APP_VERSION} · 獨立教學、數據分析及工程驗證平台，不接手正式產品維護。延續 LiftSync Data Lab v0.1.0（${SOURCE_COMMITS.datalab_base.commit.slice(0, 7)}）。`),
      h('div', { class: 'faint' }, `上游參考：${UPSTREAM.repo} 固定基準 @ ${UPSTREAM.commit.slice(0, 7)}；格式比對 main @ ${UPSTREAM.inspected.slice(0, 7)}（皆唯讀，本站不引用其程式碼、不連線其服務）。`),
      h('div', { class: 'faint' }, '所有運算在瀏覽器本機完成；不上傳資料、不使用 USB、不使用 IndexedDB 或 Web Storage。')));
  }
}

/** 橫向捲動的表格容器：可用鍵盤聚焦捲動，並以 caption 作為區域名稱（a11y）。 */
function enhanceTables() {
  for (const w of document.querySelectorAll('.table-wrap')) {
    if (!w.hasAttribute('tabindex')) w.setAttribute('tabindex', '0');
    if (!w.hasAttribute('role')) w.setAttribute('role', 'region');
    if (!w.hasAttribute('aria-label')) w.setAttribute('aria-label', (w.querySelector('caption')?.textContent ?? '表格') + '（可捲動）');
  }
}
export function researchBadge(text = '研究狀態：探索性 · 未驗證') { return h('span', { class: 'badge research', title: '描述性結果，不是門檻、姿勢判定或分類效能' }, text); }
export function syntheticBadge() { return h('span', { class: 'badge synthetic', title: '合成資料：非人體量測' }, 'SYNTHETIC 合成'); }
export function userBadge() { return h('span', { class: 'badge user', title: '使用者輸入：來源未驗證' }, 'USER-ENTERED 使用者輸入'); }
