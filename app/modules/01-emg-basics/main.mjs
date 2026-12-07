import { h, $, $$, debounce, onWidth } from '../../core/dom.mjs';
import { mountChrome } from '../../core/site.mjs';
import { lineChart } from '../../core/chart.mjs';
import { toCSV, downloadText } from '../../core/export.mjs';
import { provenanceBlock, SOURCE_KIND, APP_VERSION } from '../../domain/provenance.mjs';
import { summarize, fmt, REASONS, IQR_METHOD } from '../../analysis/stats.mjs';
import { parseSeries } from '../../analysis/parse-series.mjs';
import { explainSummary } from '../../analysis/explain.mjs';
import { summarizeWindows, windowCoverage, rmsDefinitionsCompared, durationMs, RAIL_LOW_ADC, RAIL_HIGH_ADC } from '../../analysis/emg.mjs';

mountChrome({ active: '01' });

const REASON_ZH = {
  [REASONS.NO_VALID]: '沒有有效數值', [REASONS.NEED_TWO]: '至少需要 2 個有效值',
  [REASONS.NON_FINITE]: '結果超出可表示範圍', [REASONS.NO_BASELINE]: '需要 baseline',
};
const C = { raw: '#6ab0ff', mav: '#ff7a1a', rms: '#f5c542', diff: '#b8a4f3', base: '#ff7a1a', rail: '#ff6b6b', gap: '#7d889e', sel: '#ff7a1a' };

/* ═════════ 3. 原始波形與窗摘要（合成範例）═════════ */
const wf = { data: null, ex: null, size: 32, baseline: 512, fs: 1000, pick: 0, wins: [] };
const el = id => document.getElementById(id);
const numOr = (v, d) => { const n = Number(v); return v !== '' && Number.isFinite(n) ? n : d; };

async function loadExamples() {
  const res = await fetch(new URL('../../data/synthetic/emg_examples.json', import.meta.url));
  if (!res.ok) throw new Error('無法載入合成範例（' + res.status + '）');
  wf.data = await res.json();
  const sel = el('ex-select');
  sel.replaceChildren(...wf.data.examples.map(e => h('option', { value: e.id }, `${e.title}`)));
  selectExample(wf.data.examples[0].id);
}
function selectExample(id) {
  wf.ex = wf.data.examples.find(e => e.id === id) ?? wf.data.examples[0];
  el('ex-select').value = wf.ex.id;
  wf.baseline = wf.ex.baseline; el('baseline').value = String(wf.baseline);
  wf.pick = 0;
  renderWaveform();
}
function readWfInputs() {
  const err = [];
  const size = Number(el('win-size').value);
  if (Number.isInteger(size) && size >= 1 && size <= 250) wf.size = size; else err.push('窗長必須是 1–250 的整數；已沿用上一個有效值 ' + wf.size + '。');
  const b = el('baseline').value.trim();
  if (b !== '' && Number.isFinite(Number(b)) && Number(b) >= 0 && Number(b) <= 1023) wf.baseline = Number(b); else err.push('baseline 必須是 0–1023 的數字；已沿用上一個有效值 ' + wf.baseline + '。');
  const fs = el('fs').value.trim();
  if (fs !== '' && Number(fs) > 0 && Number.isFinite(Number(fs))) wf.fs = Number(fs); else err.push('假設取樣頻率必須大於 0；已沿用上一個有效值 ' + wf.fs + ' Hz。');
  el('wf-error').textContent = err.join(' ');
  for (const [id, bad] of [['win-size', err.some(e => e.startsWith('窗長'))], ['baseline', err.some(e => e.startsWith('baseline'))], ['fs', err.some(e => e.startsWith('假設'))]]) el(id).setAttribute('aria-invalid', String(bad));
}

const legendItem = (text, color) => { const i = h('i'); i.style.background = color; return h('span', {}, i, text); };
const stat = (k, v, u = '', why = '') => h('div', { class: 'stat' + (v === '—' ? ' na' : ''), 'data-stat': k }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), u ? h('div', { class: 'u' }, u) : null, why ? h('div', { class: 'why' }, why) : null);

function renderWaveform() {
  if (!wf.ex) return;
  readWfInputs();
  const { samples } = wf.ex, n = samples.length;
  wf.wins = summarizeWindows(samples, wf.size, wf.baseline);
  wf.pick = Math.min(wf.pick, wf.wins.length - 1);
  const pickEl = el('win-pick'), pickNum = el('win-pick-num');
  for (const p of [pickEl, pickNum]) { p.max = String(wf.wins.length - 1); p.value = String(wf.pick); }
  const cov = windowCoverage(n, wf.size), missing = samples.filter(v => v === null).length;
  const dur = durationMs(wf.size, wf.fs);
  el('wf-desc').replaceChildren(h('p', {}, h('b', {}, wf.ex.title), '：', wf.ex.description, ' ', h('span', { class: 'faint' }, `（${wf.ex.notes} seed=${wf.ex.seed}）`)));
  el('baseline-hint').textContent = `此合成範例的基準為 ${wf.ex.baseline}；改成別的值可看到「基準取錯」對 MAV/RMS 的影響。`;
  el('wf-stats').replaceChildren(
    stat('樣本數', String(n), 'samples', missing ? `其中缺值 ${missing}` : ''), stat('窗數', String(cov.windows), 'windows', `完整 ${cov.full_windows} · partial ${cov.partial_windows}`),
    stat('覆蓋率', fmt(cov.coverage * 100, 4) + '%', '', cov.partial_windows ? `最後一窗 ${fmt(cov.last_window_coverage * 100, 4)}%` : '無 partial 窗'),
    stat('每窗時間', dur === null ? '—' : fmt(dur, 5), 'ms（假設 ' + wf.fs + ' Hz）'));

  // 圖 1：原始點
  const bands = [];
  let runStart = null;
  samples.forEach((v, i) => { if (v === null && runStart === null) runStart = i; if ((v !== null || i === n - 1) && runStart !== null) { bands.push({ x0: runStart, x1: v === null ? n : i, color: C.gap, opacity: .35 }); runStart = null; } });
  const w = Math.max(280, el('chart1').clientWidth || el('chart1').parentElement.clientWidth - 20 || 600);
  const sel = wf.wins[wf.pick];
  bands.push({ x0: sel.start, x1: sel.end, color: C.sel, opacity: .16 });
  const vLines = wf.wins.length <= 40 ? wf.wins.map(x => x.start).filter(x => x > 0) : [];
  el('chart1').replaceChildren(lineChart({ width: w, height: 250, series: [{ name: 'ADC counts', color: C.raw, values: samples, width: 1.2 }], xMin: 0, xMax: n,
    hLines: [{ y: wf.baseline, label: 'baseline ' + wf.baseline, color: C.base }], yBands: [{ y0: RAIL_HIGH_ADC, y1: 1023, color: C.rail, opacity: .22 }, { y0: 0, y1: RAIL_LOW_ADC, color: C.rail, opacity: .22 }],
    bands, vLines, xLabel: 'sample index（灰色＝缺值，橘色＝被選窗，紅色帶＝近端點區）', yLabel: 'ADC counts',
    title: `合成範例「${wf.ex.title}」的原始 ADC 波形`, desc: '原始點折線、baseline 虛線、近端點區與窗邊界' }));
  const vals = samples.filter(v => v !== null);
  el('chart1-legend').replaceChildren(legendItem('ADC counts（合成）', C.raw), legendItem('baseline（虛線）', C.base), legendItem(`紅色帶：≤${RAIL_LOW_ADC}／≥${RAIL_HIGH_ADC}（工程警示，非品質判定）`, C.rail));
  el('chart1-cap').textContent = `文字摘要：「${wf.ex.title}」共 ${n} 點（缺值 ${missing}），最小 ${Math.min(...vals)}、最大 ${Math.max(...vals)} counts，baseline ${wf.baseline}；窗長 ${wf.size} 共 ${cov.windows} 窗。`;

  // 圖 2：窗摘要
  const seg = key => wf.wins.map(x => ({ x0: x.start, x1: x.start + wf.size, v: x[key].value }));
  el('chart2').replaceChildren(lineChart({ width: w, height: 220, series: [{ name: 'MAV', color: C.mav, segments: seg('mav_adc'), width: 2 }, { name: 'RMS', color: C.rms, segments: seg('rms_adc'), width: 2 }, { name: 'difference', color: C.diff, segments: seg('difference'), width: 1.6, dash: '5 3' }],
    xMin: 0, xMax: n, hLines: [{ y: 0, color: '#3b445a', dash: '2 3' }], bands: [{ x0: sel.start, x1: sel.end, color: C.sel, opacity: .16 }], xLabel: 'sample index（每條水平線＝一個窗）', yLabel: 'ADC counts',
    title: `合成範例「${wf.ex.title}」的窗 MAV、RMS 與 difference`, desc: '每個窗一個水平線段' }));
  el('chart2-legend').replaceChildren(...[['MAV', C.mav], ['RMS', C.rms], ['difference（帶符號，虛線）', C.diff]].map(([t, c]) => legendItem(t, c)));
  const mm = key => { const a = wf.wins.map(x => x[key].value).filter(v => v !== null); return a.length ? `${fmt(Math.min(...a), 4)}–${fmt(Math.max(...a), 4)}` : '—'; };
  el('chart2-cap').textContent = `文字摘要：窗 MAV 範圍 ${mm('mav_adc')}、窗 RMS 範圍 ${mm('rms_adc')}、窗 difference 範圍 ${mm('difference')}（ADC counts，相對 baseline ${wf.baseline}）。`;

  renderDetail(sel);
  const cmp = rmsDefinitionsCompared(samples, wf.size, wf.baseline);
  el('wf-compare').replaceChildren(h('strong', {}, '兩種「RMS」不是同一個統計量。'), ` 各窗 RMS 的平均（各窗等權）= ${fmt(cmp.mean_of_window_rms, 6)}；整段 ${n - missing} 個有效點重算 RMS = ${fmt(cmp.rms_over_all_points, 6)}${cmp.difference === null ? '' : `（差 ${fmt(cmp.difference, 4)}）`} ADC counts。板端資料只有前者的來源（窗摘要），無法重算後者。`);
  renderTable();
}

function renderDetail(sel) {
  const seg = wf.ex.samples.slice(sel.start, sel.end), x = seg.map(v => (v === null ? null : v - wf.baseline)), xv = x.filter(v => v !== null);
  const lst = a => (a.length > 24 ? a.slice(0, 24).map(v => (v === null ? '∅' : fmt(v, 6))).join(', ') + `, …（共 ${a.length} 個）` : a.map(v => (v === null ? '∅' : fmt(v, 6))).join(', '));
  const sumAbs = xv.reduce((a, v) => a + Math.abs(v), 0), sumSq = xv.reduce((a, v) => a + v * v, 0), N = xv.length;
  el('wf-detail').replaceChildren(
    h('p', {}, h('b', {}, `窗 #${sel.index}`), ` = [${sel.start}, ${sel.end})，樣本 ${sel.sample_count}／預期 ${sel.expected_count}${sel.partial ? '（partial，覆蓋率 ' + fmt(sel.coverage * 100, 4) + '%）' : ''}，有效 ${sel.n_valid}、缺值 ${sel.n_missing}`),
    h('pre', { class: 'proc formula' },
      `adc_i（counts）: ${lst(seg)}\n` + `x_i = adc_i − ${wf.baseline}: ${lst(x)}\n` + (N ? `difference = Σx_i / N = ${fmt(xv.reduce((a, v) => a + v, 0), 8)} / ${N} = ${fmt(sel.difference.value, 8)}\n` + `MAV = Σ|x_i| / N = ${fmt(sumAbs, 8)} / ${N} = ${fmt(sel.mav_adc.value, 8)}\n` + `RMS = √(Σx_i² / N) = √(${fmt(sumSq, 8)} / ${N}) = ${fmt(sel.rms_adc.value, 8)}\n` + `raw_min = ${sel.raw_min}, raw_max = ${sel.raw_max}, count_le10 = ${sel.count_le10}, count_ge1000 = ${sel.count_ge1000}` : '此窗沒有有效值：difference／MAV／RMS 不可得（不是 0）。')));
}

function renderTable() {
  const na = r => (r.value === null ? h('span', { class: 'na', title: REASON_ZH[r.reason] ?? r.reason }, '—') : fmt(r.value, 6));
  const rows = wf.wins.map(x => h('tr', { class: (x.index === wf.pick ? 'sel ' : '') + (x.partial ? 'partial' : ''), 'data-index': x.index, title: '點選以檢視此窗' },
    h('td', { class: 'num' }, String(x.index)), h('td', { class: 'num' }, `[${x.start}, ${x.end})`), h('td', { class: 'num' }, `${x.n_valid}/${x.sample_count}`),
    h('td', { class: 'num' }, na(x.mean_adc)), h('td', { class: 'num' }, na(x.difference)), h('td', { class: 'num' }, na(x.mav_adc)), h('td', { class: 'num' }, na(x.rms_adc)),
    h('td', { class: 'num' }, x.raw_min ?? '—'), h('td', { class: 'num' }, x.raw_max ?? '—'),
    h('td', { class: 'num' + (x.count_le10 ? ' warn' : '') }, String(x.count_le10)), h('td', { class: 'num' + (x.count_ge1000 ? ' warn' : '') }, String(x.count_ge1000))));
  const th = (t, cls = '') => h('th', { scope: 'col', class: cls }, t);
  el('wf-table').replaceChildren(h('caption', {}, `窗長 ${wf.size}、baseline ${wf.baseline}；單位 ADC counts；SYNTHETIC 合成資料`),
    h('thead', {}, h('tr', {}, th('#', 'num'), th('[start,end)', 'num'), th('有效/樣本', 'num'), th('mean ADC', 'num'), th('difference', 'num'), th('MAV', 'num'), th('RMS', 'num'), th('min', 'num'), th('max', 'num'), th('≤10', 'num'), th('≥1000', 'num'))),
    h('tbody', {}, ...rows));
  for (const tr of $$('tbody tr', el('wf-table'))) tr.addEventListener('click', () => { wf.pick = Number(tr.dataset.index); renderWaveform(); });
}

function exportWindows() {
  const head = ['source_kind', 'export_permission', 'example_id', 'seed', 'baseline_adc', 'window_size', 'window_index', 'start_inclusive', 'end_exclusive', 'sample_count', 'expected_count', 'partial', 'coverage', 'n_valid', 'n_missing', 'mean_adc', 'difference', 'mav_adc', 'rms_adc', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000', 'unit'];
  const rows = wf.wins.map(x => ['synthetic', 'synthetic', wf.ex.id, wf.ex.seed, wf.baseline, wf.size, x.index, x.start, x.end, x.sample_count, x.expected_count, x.partial, x.coverage, x.n_valid, x.n_missing, x.mean_adc.value, x.difference.value, x.mav_adc.value, x.rms_adc.value, x.raw_min, x.raw_max, x.count_le10, x.count_ge1000, 'ADC counts']);
  downloadText(`SYNTHETIC_emg_${wf.ex.id}_windows_w${wf.size}.csv`, 'text/csv', toCSV(head, rows));
}
function exportRaw() {
  const head = ['source_kind', 'export_permission', 'example_id', 'seed', 'sample_index', 'adc_counts', 'value_status', 'unit'];
  downloadText(`SYNTHETIC_emg_${wf.ex.id}_raw.csv`, 'text/csv', toCSV(head, wf.ex.samples.map((v, i) => ['synthetic', 'synthetic', wf.ex.id, wf.ex.seed, i, v, v === null ? 'missing' : 'present', 'ADC counts'])));
}

/* ═════════ 5. 數列計算器 ═════════ */
const calc = { summary: null, values: [], text: '', mode: 'relative', baseline: null };
const EXAMPLES = [
  { label: '[1, −1]（規格範例）', text: '1, -1', mode: 'relative' },
  { label: '2,4,4,4,5,5,7,9', text: '2, 4, 4, 4, 5, 5, 7, 9', mode: 'relative' },
  { label: '含缺值 1,,−1', text: '1,,-1', mode: 'relative' },
  { label: '單點 5', text: '5', mode: 'relative' },
  { label: 'ADC：512 附近', text: '512, 515, 509, 520, 505, 518', mode: 'adc', baseline: '512' },
  { label: '清空', text: '', mode: 'relative' },
];
function setupCalc() {
  el('examples-row').replaceChildren(...EXAMPLES.map(e => h('button', { class: 'btn', type: 'button', 'data-example': e.label, onclick: () => { el('series-in').value = e.text; $(`input[name=mode][value=${e.mode}]`).checked = true; el('calc-baseline').value = e.baseline ?? ''; runCalc(); el('series-in').focus(); } }, e.label)));
  const run = debounce(runCalc, 60);
  el('series-in').addEventListener('input', run); el('calc-baseline').addEventListener('input', run);
  for (const r of $$('input[name=mode]')) r.addEventListener('change', runCalc);
  el('export-calc-json').addEventListener('click', exportCalcJSON); el('export-calc-csv').addEventListener('click', exportCalcCSV);
  runCalc();
}
function runCalc() {
  const mode = $('input[name=mode]:checked').value, text = el('series-in').value;
  const bEl = el('calc-baseline'); bEl.disabled = mode !== 'adc';
  const bRaw = bEl.value.trim(), baseline = bRaw !== '' && Number.isFinite(Number(bRaw)) ? Number(bRaw) : null;
  const { values, errors, missingCount } = parseSeries(text);
  const errEl = el('series-err'), inEl = el('series-in');
  Object.assign(calc, { text, mode, baseline, values });
  if (errors.length) {
    inEl.setAttribute('aria-invalid', 'true');
    errEl.textContent = `無法解析 ${errors.length} 個項目：` + errors.slice(0, 5).map(e => `第 ${e.line} 行「${e.token}」（第 ${e.index + 1} 個值）`).join('、') + (errors.length > 5 ? '…' : '') + '。請改為十進位數字，或留空／填 NA 代表缺值。';
    calc.summary = null; el('calc-stats').replaceChildren(); el('calc-steps').replaceChildren(); el('calc-notes').replaceChildren(); return;
  }
  inEl.setAttribute('aria-invalid', 'false'); errEl.textContent = '';
  bEl.setAttribute('aria-invalid', String(mode === 'adc' && bRaw !== '' && baseline === null));
  const s = summarize(values, { mode, baseline });
  calc.summary = s;
  const card = (key, label, r, unit) => {
    const v = r === null ? '—' : r.value === null ? '—' : fmt(r.value, 8);
    return h('div', { class: 'stat' + (v === '—' ? ' na' : ''), 'data-stat': key }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, v), unit ? h('div', { class: 'u' }, unit) : null, r?.reason ? h('div', { class: 'why' }, REASON_ZH[r.reason] ?? r.reason) : null);
  };
  const unit = mode === 'adc' ? 'ADC counts' : '';
  el('calc-stats').replaceChildren(
    h('div', { class: 'stat', 'data-stat': 'n' }, h('div', { class: 'k' }, '有效 / 總數'), h('div', { class: 'v' }, `${s.n_valid} / ${s.n_total}`), h('div', { class: 'u' }, `缺值 ${s.n_missing}`)),
    card('mean', '均值 mean', s.mean, unit), card('median', '中位數 median', s.median, unit), card('std', '樣本標準差（ddof=1）', s.std_sample, unit),
    card('iqr', 'IQR（Q3−Q1）', s.iqr, unit), card('mav', 'MAV（對 x_i）', s.mav, 'ADC counts'), card('rms', 'RMS（對 x_i）', s.rms, 'ADC counts'),
    card('mean_x', 'difference 均值 mean(x_i)', s.mean_x, 'ADC counts（帶符號）'));
  const notes = [];
  if (missingCount) notes.push(h('div', { class: 'notice info' }, `有 ${missingCount} 個缺值：不當作 0，不進入計算。`));
  if (s.warnings.includes('adc_value_outside_0_1023_protocol_range')) notes.push(h('div', { class: 'notice warn' }, '有數值超出上游協定的 ADC 範圍 0–1023；仍會計算，但這些輸入不像有效的 ADC counts。'));
  if (mode === 'adc' && s.baseline_used === null) notes.push(h('div', { class: 'notice warn' }, '尚未輸入 baseline：MAV、RMS 與 difference 不可得（不會預設為 0）。均值、中位數、標準差與 IQR 仍可計算。'));
  if (s.n_valid === 1) notes.push(h('div', { class: 'notice info' }, '只有 1 個有效值：樣本標準差與 IQR 不可得（不是 0）。'));
  if (s.n_valid > 0 && s.mean_x.value !== null && Math.abs(s.mean_x.value) < 1e-12 && s.mav.value > 0) notes.push(h('div', { class: 'notice accent' }, `difference（帶符號平均）為 0，但 MAV = ${fmt(s.mav.value, 6)}：正負偏移互抵了，這就是不能只看 difference 的原因。`));
  el('calc-notes').replaceChildren(...notes);
  el('calc-steps').replaceChildren(...explainSummary(values, s).map(e => h('details', { class: 'step', 'data-step': e.key }, h('summary', {}, h('span', {}, e.title), h('span', { class: 'val' }, e.value === null ? '—' : fmt(e.value, 8) + (e.unit ? ' ' + e.unit : ''))), h('div', { class: 'body' }, e.lines.join('\n')))));
}
function calcExportBody() {
  const s = calc.summary; if (!s) return null;
  const r = k => ({ value: s[k].value, reason: s[k].reason });
  return { ...provenanceBlock(SOURCE_KIND.USER_ENTERED, { module: '01-emg-basics', exported_at_note: '未寫入時間戳記，以利可重現比對' }),
    input: { raw_text: calc.text, values: calc.values, semantics: s.input_semantics, baseline: calc.mode === 'adc' ? calc.baseline : null, missing_policy: 'missing_values_are_not_zero' },
    conventions: { std_ddof: s.std_ddof, iqr_method: s.iqr_method, mav: 'mean(abs(x_i))', rms: 'sqrt(mean(x_i^2))', x_i: s.input_semantics === 'adc_counts_with_baseline' ? 'input - baseline' : 'input', unit_mav_rms: 'ADC counts' },
    counts: { n_total: s.n_total, n_valid: s.n_valid, n_missing: s.n_missing },
    results: { mean: r('mean'), median: r('median'), std_sample: r('std_sample'), q1: r('q1'), q3: r('q3'), iqr: r('iqr'), mean_x: r('mean_x'), mav: r('mav'), rms: r('rms') }, warnings: s.warnings };
}
function exportCalcJSON() { const b = calcExportBody(); if (b) downloadText('USER_ENTERED_emg_calculator_result.json', 'application/json', JSON.stringify(b, null, 2) + '\n'); }
function exportCalcCSV() {
  const b = calcExportBody(); if (!b) return;
  const unitOf = k => (['mav', 'rms', 'mean_x'].includes(k) ? 'ADC counts' : calc.mode === 'adc' ? 'ADC counts' : 'as_entered');
  const rows = Object.entries(b.results).map(([k, v]) => [b.source_kind, b.export_permission, k, v.value, unitOf(k), v.value === null ? 'unavailable' : 'ok', v.reason, b.conventions.iqr_method, b.conventions.std_ddof]);
  downloadText('USER_ENTERED_emg_calculator_result.csv', 'text/csv', toCSV(['source_kind', 'export_permission', 'metric', 'value', 'unit', 'status', 'reason', 'iqr_method', 'std_ddof'], rows));
}

/* ═════════ 啟動 ═════════ */
for (const id of ['win-size', 'baseline', 'fs']) el(id).addEventListener('input', debounce(renderWaveform, 120));
el('ex-select').addEventListener('change', e => selectExample(e.target.value));
for (const b of $$('[data-load]')) b.addEventListener('click', () => { selectExample(b.dataset.load); el('waveform').scrollIntoView({ block: 'start' }); el('ex-select').focus({ preventScroll: true }); });
el('win-pick').addEventListener('input', e => { wf.pick = Number(e.target.value); renderWaveform(); });
el('win-pick-num').addEventListener('input', e => { const v = Number(e.target.value); if (Number.isInteger(v) && v >= 0 && v < wf.wins.length) { wf.pick = v; renderWaveform(); } });
el('export-win').addEventListener('click', exportWindows); el('export-raw').addEventListener('click', exportRaw);
setupCalc();
loadExamples().then(() => onWidth(el('chart1').parentElement, () => renderWaveform())).catch(e => { el('wf-error').textContent = e.message; });
