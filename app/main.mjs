import { h, $ } from './core/dom.mjs';
import { mountChrome, moduleHref, toolHref, syntheticBadge } from './core/site.mjs';
import { MODULES, TOOLS, availableCount, partialCount, PHASE_ROADMAP } from './domain/modules.mjs';
import { APP_VERSION } from './domain/provenance.mjs';

mountChrome({ active: 'home' });

$('#hero-meta').replaceChildren(
  h('span', { class: 'badge available' }, `v${APP_VERSION}`),
  h('span', { class: 'badge' }, '研究用途'),
  h('span', { class: 'badge' }, '繁體中文 · 專業術語英文'),
  syntheticBadge());

$('#tool-cards').replaceChildren(...TOOLS.map(t => h('li', { class: 'card available tool', 'data-tool': t.id, 'data-status': 'available' },
  h('div', { class: 'top' }, h('span', { class: 'no', 'aria-hidden': 'true' }, t.id === 'inspector' ? '◎' : t.id === 'replay' ? '▶' : t.id === 'validation' ? '✓' : t.id === 'results' ? '◉' : '◆'), h('span', { class: 'badge available' }, `可用 · ${t.version ?? 'V0.1'}`)),
  h('h3', {}, h('a', { href: toolHref(t) }, h('span', { class: 'visually-hidden' }, '研究工具：'), t.short)),
  h('span', { class: 'en' }, t.en), h('p', {}, t.purpose), h('p', {}, t.output), h('div', { class: 'foot' }, '開啟工具 →'))));

$('#modules-summary').textContent = `可用 ${availableCount()} 個（01、03）；部分可用 ${partialCount()} 個（06、07、08，由研究工具提供部分範圍）；其餘 ${MODULES.length - availableCount() - partialCount()} 個為開發中，只有導覽與待開發說明。`;

$('#module-cards').replaceChildren(...MODULES.map(m => {
  const available = m.status === 'available';
  return h('li', { class: `card ${m.status}`, 'data-module': m.id, 'data-status': m.status },
    h('div', { class: 'top' }, h('span', { class: 'no', 'aria-hidden': 'true' }, m.id),
      h('span', { class: `badge ${m.status}` }, available ? '可用' : m.status === 'partial' ? `部分可用 · 完整版 ${m.target}` : `開發中 · ${m.target}`)),
    h('h3', {}, h('a', { href: moduleHref(m) }, h('span', { class: 'visually-hidden' }, `模組 ${m.id}：`), m.short)),
    h('span', { class: 'en' }, m.en),
    h('p', {}, m.purpose),
    h('div', { class: 'foot' }, available ? '開啟教學 →' : m.status === 'partial' ? '查看已提供範圍 →' : '查看待開發說明 →'));
}));

$('#roadmap').replaceChildren(...Object.entries(PHASE_ROADMAP).map(([v, t]) =>
  h('li', { class: v === `v${APP_VERSION.split('.').slice(0, 2).join('.')}` ? 'now' : '' }, h('b', {}, v), ' ', t, v === 'v0.1' ? '（目前）' : '')));
