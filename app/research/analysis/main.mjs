// 實驗分析頁：回合 → 時序圖 → 人工／提示區間 → 描述統計 → 同肌肉同配置比較 → 匯出與報告。
// 人工觀察區間與提示時間區間分開保存、分開計算；不同肌肉或不同配置的回合不放在同一比較組。
import { h, svg, $, clear, debounce } from '../../core/dom.mjs';
import { mountChrome, syntheticBadge, researchBadge } from '../../core/site.mjs';
import { lineChart, dotPlot } from '../../core/chart.mjs';
import { APP_NAME, APP_VERSION, SOURCE_COMMITS } from '../../domain/provenance.mjs';
import { DEFAULT_PARAMS } from '../quality.mjs';
import { ANALYSIS_VERSION, KIND_ZH, BASIS, BASIS_ZH, SOURCE_KIND_ZH, PURPOSE_ZH, PROTOCOL_70S, metricsFor, metricDef, metricValues, newIntervalId, cueIntervalsFromMarkers, cueIntervalsFromTemplate, runSummary, compareRuns, STATS_HEADERS, statsRows, rowsToArrays } from '../analysis.mjs';
import { newRun, attachToRun, alignmentOf, addInterval, removeInterval, runRange, analysisConfig, restoreConfig, VERSIONS, CONFIG_SCHEMA } from '../project.mjs';
import { readFile, fetchExample, processFile, statusChip, summaryChips, verdictZh, kindBadge, selectField, sourceKindField, purposeField, download, downloadCSV, downloadSVG, stamp, fmt } from '../ui.mjs';

mountChrome({ active: 'analysis', mode: 'research' });
$('#tags').replaceChildren(h('span', { class: 'badge available' }, '可用 · V0.1'), researchBadge('研究狀態：探索性描述 · 未驗證'), h('span', { class: 'badge' }, ANALYSIS_VERSION));

const COLORS = { manualAction: '#ff7a1a', manualRest: '#3ecf8e', cueAction: '#6ab0ff', cueRest: '#8f9bb3', warn: '#f5c542', fail: '#ff6b6b', emg: '#ff7a1a', imu: '#6ab0ff' };
const RUN_COLORS = ['#ff7a1a', '#6ab0ff', '#3ecf8e', '#b8a4f3', '#f5c542', '#ff6b9a', '#4dd4d4', '#c9a26b'];
const state = { runs: [], current: null, views: new Map(), emgMetric: null, imuMetric: null, basis: BASIS.MANUAL, metric: null, excludeFlagged: false, showFlags: true, selection: null };
const say = (msg, err = false) => { const s = $('#status'); s.textContent = msg; s.classList.toggle('err', err); };
const cur = () => state.runs.find(r => r.id === state.current) ?? null;
const f3 = v => (v === null || v === undefined ? '—' : fmt(v, 6));
const sigil = v => fmt(v, 5);
const timeText = ch => (ch.time.basis_zh.includes(ch.time.source_key) ? ch.time.basis_zh : `${ch.time.source_key} · ${ch.time.basis_zh}`) + `（${ch.time.unit}）`;
const runColor = run => RUN_COLORS[Math.max(0, state.runs.indexOf(run)) % RUN_COLORS.length];
const allSynthetic = () => state.runs.length > 0 && state.runs.every(r => r.source_kind === 'synthetic');
const filePrefix = () => (allSynthetic() ? 'SYNTHETIC_' : 'PRIVATE_');

// ─── 回合 ─────────────────────────────────────────────────────────────
function addRun(fields = {}) { const r = newRun(fields); state.runs.push(r); state.current = r.id; return r; }
$('#add-run').addEventListener('click', () => { const r = addRun(); renderAll(); say(`已新增「${r.label}」。請填寫肌肉與配置，並加入資料檔。`); $('#run-label')?.focus(); });

function detach(run, what) {
  if (what === 'markers') { run.marker_files = []; run.markers = run.markers.filter(m => [run.emg, run.imu].some(x => x?.dataset.source.sha256 === m.file_sha256)); }
  else {
    const sha = run[what]?.dataset.source.sha256; run[what] = null;
    if (sha && ![run.emg, run.imu].some(x => x?.dataset.source.sha256 === sha)) run.markers = run.markers.filter(m => m.file_sha256 !== sha);
  }
  run.alignment = alignmentOf(run); state.views.delete(run.id);
}

async function attachFiles(run, files) {
  const msgs = []; let bad = false;
  for (const f of files) {
    const it = processFile(f, DEFAULT_PARAMS);
    if (it.error) { msgs.push(`${it.file_name}：${it.error}`); bad = true; continue; }
    if (it.example && run.source_kind === 'unknown') run.source_kind = 'synthetic';
    const res = attachToRun(run, it);
    if (!res.ok) { msgs.push(...res.errors); bad = true; }
    else if (res.duplicate) msgs.push(`${it.dataset.source.file_name}：已在此回合（SHA-256 相同），略過`);
    else msgs.push(`${it.dataset.source.file_name} → ${res.attached.map(a => a.toUpperCase()).join('＋')}`);
  }
  state.views.delete(run.id);
  return { msg: msgs.join('；'), bad };
}

// 合成示範：A（USB features＋IMU 九欄）、B（Session JSON）、C（前臂）、D（同 A 肌肉配置）。
const DEMO = [
  { label: 'SYN-A', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', side: '右', files: ['SYN_A_biceps_emg_features.csv', 'SYN_A_imu_9col.csv'], cue: 'template' },
  { label: 'SYN-B', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', side: '右', files: ['SYN_B_biceps_session.json'], cue: 'markers' },
  { label: 'SYN-C', muscle: '前臂屈肌（合成）', configuration: 'SYN-cfg2 前臂掌側', side: '右', files: ['SYN_C_forearm_emg_features.csv'], cue: 'template' },
  { label: 'SYN-D', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', side: '右', files: ['SYN_D_biceps_emg_features.csv'], cue: 'template' },
];
$('#load-demo').addEventListener('click', async () => {
  try {
    say('載入合成示範…');
    const loaded = await Promise.all(DEMO.map(async d => ({ d, files: await Promise.all(d.files.map(fetchExample)) })));
    for (const { d, files } of loaded) {
      const run = addRun({ label: d.label, muscle: d.muscle, configuration: d.configuration, side: d.side, source_kind: 'synthetic', purpose: 'experiment', notes: '合成示範資料（非人體量測）' });
      await attachFiles(run, files);
      const range = runRange(run);
      const cues = d.cue === 'markers' ? cueIntervalsFromMarkers(run.markers, { endS: range.max }) : cueIntervalsFromTemplate(0);
      for (const iv of cues) addInterval(run, iv, range);
      // 示範用的「人工觀察」區間：由示範程式預填，明確標示不是真人觀察。真實使用時請自行從圖上選取。
      for (let i = 0; i < 5; i++) {
        const base = (d.cue === 'markers' ? (cues.find(c => c.kind === 'action')?.start_s ?? 10) - 10 : 0) + 10 + i * 10;
        addInterval(run, { id: newIntervalId('man'), basis: BASIS.MANUAL, kind: 'action', start_s: base + 1.5, end_s: base + 5.5, label: `示範第${i + 1}次動作`, note: '示範預填（合成資料，非真人觀察）', source: 'demo_prefill_not_observed', created_at: new Date().toISOString() }, range);
        addInterval(run, { id: newIntervalId('man'), basis: BASIS.MANUAL, kind: 'rest', start_s: base + 7.5, end_s: base + 9.5, label: `示範第${i + 1}次休息`, note: '示範預填（合成資料，非真人觀察）', source: 'demo_prefill_not_observed', created_at: new Date().toISOString() }, range);
      }
    }
    state.current = state.runs.at(-DEMO.length)?.id ?? state.current;
    renderAll();
    say(`已載入 ${DEMO.length} 個合成回合（SYNTHETIC）。示範的「人工觀察」區間是程式預填，不是真人觀察；提示區間來自 Session 標記或 70 秒模板。`);
  } catch (err) { say('示範載入失敗：' + err.message, true); }
});

function renderTabs() {
  const tabs = $('#run-tabs');
  if (!state.runs.length) { tabs.replaceChildren(h('p', { class: 'muted' }, '尚無回合。按「新增回合」後加入資料檔，或載入合成示範。')); return; }
  tabs.replaceChildren(...state.runs.map(r => {
    const b = h('button', { class: 'btn', type: 'button', 'aria-pressed': r.id === state.current ? 'true' : 'false', 'data-run': r.id },
      h('span', { class: 'sw-dot' }), `${r.label}`, r.muscle ? h('span', { class: 'faint' }, ` · ${r.muscle}`) : null, r.source_kind === 'synthetic' ? h('span', { class: 'badge synthetic' }, 'SYN') : null);
    b.firstChild.style.background = runColor(r);
    b.addEventListener('click', () => { state.current = r.id; state.selection = null; renderAll(); });
    return b;
  }));
}

function textField(id, label, value, onchange, attrs = {}) {
  const inp = h('input', { type: 'text', id, value: value ?? '', maxlength: attrs.maxlength ?? 80, list: attrs.list ?? null, placeholder: attrs.placeholder ?? null });
  inp.addEventListener('change', () => onchange(inp.value.trim()));
  return h('div', { class: 'field' }, h('label', { for: id }, label), inp, attrs.hint ? h('span', { class: 'hint' }, attrs.hint) : null);
}

function renderEditor() {
  const run = cur(), ed = $('#run-editor');
  if (!run) { clear(ed); return; }
  const refreshLight = () => { renderTabs(); renderStats(); renderCompare(); };
  const fileInput = h('input', { type: 'file', id: 'run-files', multiple: true, accept: '.csv,.txt,.json,text/csv,application/json' });
  fileInput.addEventListener('change', async () => {
    const files = [...fileInput.files]; fileInput.value = '';
    if (!files.length) return;
    say(`處理 ${files.length} 個檔案…`);
    try { const r = await attachFiles(run, await Promise.all(files.map(readFile))); renderAll(); say(r.msg, r.bad); }
    catch (err) { say('讀取失敗：' + err.message, true); }
  });
  const fileRows = [];
  for (const k of ['emg', 'imu']) if (run[k]) {
    const x = run[k], ds = x.dataset, ch = x.channel;
    const rm = h('button', { class: 'btn', type: 'button', 'data-remove': k }, `移除 ${k.toUpperCase()}`);
    rm.addEventListener('click', () => { detach(run, k); renderAll(); say(`已移除 ${k.toUpperCase()} 檔（區間保留）。`); });
    fileRows.push(h('tr', { 'data-channel': k, 'data-format': ds.format.id },
      h('td', {}, k.toUpperCase()), h('td', {}, ds.source.file_name, h('div', { class: 'faint mono sha', title: ds.source.sha256 }, ds.source.sha256.slice(0, 16) + '…')),
      h('td', {}, ds.format.zh, h('div', {}, h('code', {}, ds.format.id))),
      h('td', {}, timeText(ch)),
      h('td', {}, statusChip(x.qc.verdict, verdictZh(x.qc.verdict, x.qc)), h('div', {}, summaryChips(x.qc))), h('td', {}, rm)));
  }
  if (run.marker_files.length) {
    const rm = h('button', { class: 'btn', type: 'button', 'data-remove': 'markers' }, '移除標記檔');
    rm.addEventListener('click', () => { detach(run, 'markers'); renderAll(); });
    fileRows.push(h('tr', { 'data-channel': 'markers' }, h('td', {}, '標記'), h('td', {}, run.marker_files.map(f => f.file_name).join('、')), h('td', {}, h('code', {}, 'markers_csv_v1')), h('td', {}, 'time_s（Session 時間軸）'), h('td', {}, `${run.markers.length} 個`), h('td', {}, rm)));
  }
  const cueN = run.markers.filter(m => m.basis === 'scheduled_cue').length, unkN = run.markers.length - cueN;
  const al = run.alignment ?? alignmentOf(run);
  const offset = h('input', { type: 'number', id: 'imu-offset', step: '0.001', value: run.imu_offset_s ?? 0, inputmode: 'decimal', disabled: al.status === 'independent_files_unverified' ? null : true });
  offset.addEventListener('change', () => {
    const v = Number(offset.value);
    if (offset.value.trim() === '' || !Number.isFinite(v) || Math.abs(v) > 3600) { offset.setAttribute('aria-invalid', 'true'); say('IMU 偏移必須是 −3600～3600 之間的秒數。', true); return; }
    offset.setAttribute('aria-invalid', 'false'); run.imu_offset_s = v; run.alignment = alignmentOf(run); state.views.delete(run.id); renderAll(); say(`IMU 偏移設為 ${v} s（人工設定，未經同步驗證）。`);
  });
  const del = h('button', { class: 'btn', type: 'button', id: 'delete-run' }, '刪除此回合');
  del.addEventListener('click', () => {
    if (!confirm(`確定刪除「${run.label}」？此回合的區間設定會一併移除（原始檔案不受影響）。`)) return;
    state.runs = state.runs.filter(r => r !== run); state.views.delete(run.id); state.current = state.runs[0]?.id ?? null; renderAll(); say(`已刪除「${run.label}」。`);
  });
  ed.replaceChildren(h('div', { class: 'panel-box', 'data-run-editor': run.id },
    h('div', { class: 'controls' },
      textField('run-label', '回合名稱', run.label, v => { run.label = v || run.id; refreshLight(); }),
      textField('run-muscle', '肌肉（必填才可比較）', run.muscle, v => { run.muscle = v; refreshLight(); }, { list: 'muscles', hint: '不同肌肉一律分開分析' }),
      textField('run-config', '配置（貼點／裝置／負重等）', run.configuration, v => { run.configuration = v; refreshLight(); }, { maxlength: 160, hint: '只有肌肉與配置都相同的回合才比較' }),
      textField('run-side', '側別', run.side, v => { run.side = v; }, { maxlength: 40 }),
      sourceKindField('run-source', run.source_kind, v => { run.source_kind = v; renderAll(); }),
      purposeField('run-purpose', run.purpose, v => { run.purpose = v; renderStats(); }),
      textField('run-notes', '回合備註', run.notes, v => { run.notes = v; }, { maxlength: 500 })),
    run.source_kind === 'synthetic' ? h('div', { class: 'notice synthetic' }, syntheticBadge(), ' 此回合為合成資料：非人體量測，只用於驗證工具。') : null,
    run.source_kind === 'real_declared' ? h('div', { class: 'notice info' }, '你宣告此回合為真實量測。工具無法驗證來源；匯出檔一律標為 private，未經同意與去識別審核不得公開。') : null,
    h('div', { class: 'field' }, h('label', { for: 'run-files' }, '加入資料檔（EMG CSV、IMU 檔、Session JSON、markers.csv）'), fileInput,
      h('span', { class: 'hint' }, '每個回合最多一個 EMG 與一個 IMU 來源。Session JSON 同時提供兩者。完整品質檢查請用「實驗資料檢查站」。')),
    fileRows.length ? h('div', { class: 'table-wrap' }, h('table', { id: 'run-files-table' }, h('caption', {}, `${run.label} 的資料檔`),
      h('thead', {}, h('tr', {}, ...['通道', '檔案與 SHA-256', '格式', '時間欄與基準', '品質檢查', ''].map(t => h('th', { scope: 'col' }, t)))), h('tbody', {}, ...fileRows)))
      : h('p', { class: 'muted' }, '此回合還沒有資料檔。'),
    h('div', { class: 'kv' }, h('span', {}, '對齊：', h('b', { 'data-alignment': al.status }, al.zh)), h('span', {}, '提示標記：', h('b', {}, `${cueN} 個`)), unkN ? h('span', {}, '來源不明標記：', h('b', {}, `${unkN} 個（不視為人工觀察）`)) : null),
    h('div', { class: 'controls' }, h('div', { class: 'field' }, h('label', { for: 'imu-offset' }, 'IMU 時間偏移（s，加到 IMU 時間）'), offset,
      h('span', { class: 'hint' }, al.status === 'independent_files_unverified' ? '分檔 EMG／IMU 各自從首列歸零，偏移只能人工設定；不是同步。' : '只有 EMG 與 IMU 來自不同檔且時間軸獨立時才可設定。'))),
    h('div', { class: 'btn-row' }, del)));
}

// ─── 圖表 ─────────────────────────────────────────────────────────────
function viewOf(run) {
  const r = runRange(run);
  if (!state.views.has(run.id)) state.views.set(run.id, { start: r.min, end: r.max > r.min ? r.max : r.min + 1 });
  return state.views.get(run.id);
}
function fillMetricSelect(sel, list, value) {
  sel.replaceChildren(...list.map(m => h('option', { value: m.key, selected: m.key === value ? true : null }, `${m.zh}（${m.unit}）`)));
  sel.disabled = !list.length;
  if (!list.length) sel.append(h('option', { value: '' }, '無可用指標'));
}
function renderControls() {
  const run = cur();
  const em = metricsFor(run?.emg?.channel), im = metricsFor(run?.imu?.channel);
  if (!em.some(m => m.key === state.emgMetric)) state.emgMetric = em[0]?.key ?? null;
  if (!im.some(m => m.key === state.imuMetric)) state.imuMetric = im[0]?.key ?? null;
  fillMetricSelect($('#emg-metric'), em, state.emgMetric); fillMetricSelect($('#imu-metric'), im, state.imuMetric);
  const all = [...em, ...im];
  if (!all.some(m => m.key === state.metric)) state.metric = all[0]?.key ?? null;
  fillMetricSelect($('#metric'), all.map(m => ({ ...m, zh: `${m.channel.toUpperCase()} · ${m.zh}` })), state.metric);
  if (run) { const v = viewOf(run); $('#view-start').value = +v.start.toFixed(3); $('#view-end').value = +v.end.toFixed(3); }
  $('#basis').value = state.basis; $('#exclude-flags').checked = state.excludeFlagged; $('#show-flags').checked = state.showFlags;
}
$('#emg-metric').addEventListener('change', e => { state.emgMetric = e.target.value; drawCharts(); });
$('#imu-metric').addEventListener('change', e => { state.imuMetric = e.target.value; drawCharts(); });
$('#show-flags').addEventListener('change', e => { state.showFlags = e.target.checked; drawCharts(); });
$('#view-apply').addEventListener('click', () => {
  const run = cur(); if (!run) return;
  const a = Number($('#view-start').value), b = Number($('#view-end').value);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) { say('檢視範圍：終點必須大於起點。', true); return; }
  state.views.set(run.id, { start: a, end: b }); drawCharts(); say(`檢視 ${a}–${b} s。`);
});
$('#view-all').addEventListener('click', () => { const run = cur(); if (!run) return; state.views.delete(run.id); renderControls(); drawCharts(); });

function intervalDecor(run, offsetForChannel = 0) {
  const bands = run.manual_intervals.map(iv => ({ x0: iv.start_s, x1: iv.end_s, color: iv.kind === 'action' ? COLORS.manualAction : COLORS.manualRest, opacity: .2 }));
  const strips = run.cue_intervals.map(iv => ({ x0: iv.start_s, x1: iv.end_s, color: iv.kind === 'action' ? COLORS.cueAction : COLORS.cueRest, row: 0 }));
  const vMarks = run.markers.filter(m => m.basis === 'scheduled_cue').map(m => ({ x: m.t_s, color: COLORS.cueAction, dash: '2 4' }));
  return { bands, strips, vMarks, offsetForChannel };
}
function flagBands(x, chId, offset, span) {
  if (!state.showFlags) return [];
  const out = [];
  for (const c of x.qc.checks) if ((c.status === 'warn' || c.status === 'fail') && c.channel === chId) for (const s of c.spans) {
    if (s.t_from === null) continue;
    const a = Math.min(s.t_from, s.t_to ?? s.t_from) + offset, b = Math.max(s.t_from, s.t_to ?? s.t_from) + offset;
    out.push({ x0: a, x1: Math.max(b, a + span / 300), color: c.status === 'fail' ? COLORS.fail : COLORS.warn, opacity: .35 });
  }
  return out;
}

/** 一張通道圖（分析頁與報告共用）。 */
function channelChart(run, chId, metricKey, { width, height = 230, view = null } = {}) {
  const x = run[chId]; if (!x || !metricKey) return null;
  const ch = x.channel, def = metricDef(metricKey), off = chId === 'imu' ? run.imu_offset_s ?? 0 : 0;
  const xs = off ? ch.time.t.map(t => (t === null ? null : t + off)) : ch.time.t;
  const r = runRange(run), v = view ?? { start: r.min, end: r.max };
  const d = intervalDecor(run);
  const bands = [...flagBands(x, chId, off, v.end - v.start), ...d.bands];
  const series = [{ name: metricKey, color: chId === 'emg' ? COLORS.emg : COLORS.imu, xs, values: metricValues(ch, metricKey), width: 1.1 }];
  return lineChart({ width, height, xMin: v.start, xMax: v.end > v.start ? v.end : v.start + 1, series, bands, strips: d.strips, vMarks: d.vMarks,
    title: `${run.label} ${chId.toUpperCase()} ${def.zh}`, desc: `${ch.n} 筆，${fmt(v.start, 6)}–${fmt(v.end, 6)} s；人工區間 ${run.manual_intervals.length}、提示區間 ${run.cue_intervals.length}`,
    xLabel: chId === 'imu' && off ? `秒（IMU 已加偏移 ${off} s）` : '秒', yLabel: def.unit });
}
function caption(run, chId, metricKey) {
  const x = run[chId]; const def = metricDef(metricKey);
  return `${run.label} · ${chId.toUpperCase()} · ${def.zh}（${def.unit}）。${def.note}。時間：${x.channel.time.source_key}，${x.channel.time.basis_zh}${x.channel.time.rezeroed ? '（以首列為 0 s）' : ''}。`;
}

const chartHost = id => $(id);
function drawCharts() {
  const run = cur();
  for (const [chId, host, cap, metric] of [['emg', '#emg-chart', '#emg-cap', state.emgMetric], ['imu', '#imu-chart', '#imu-cap', state.imuMetric]]) {
    const el = chartHost(host), w = Math.round(el.clientWidth) || 640;
    if (!run || !run[chId] || !metric) { el.replaceChildren(h('p', { class: 'muted chart-empty' }, run ? `此回合沒有 ${chId.toUpperCase()} 資料。` : '請先建立回合並加入資料檔。')); $(cap).textContent = ''; continue; }
    const s = channelChart(run, chId, metric, { width: w, view: viewOf(run) });
    el.replaceChildren(s); $(cap).textContent = caption(run, chId, metric);
  }
  const L = (cls, t) => h('span', {}, h('i', { class: `sw ${cls}` }), t);
  $('#chart-legend').replaceChildren(L('manual-action', '人工觀察：動作（底色）'), L('manual-rest', '人工觀察：休息（底色）'), L('cue-action', '提示：動作（頂部細條）'), L('cue-rest', '提示：休息／靜止（頂部細條）'), L('cue-mark', '提示標記時間（虛線）'),
    ...(state.showFlags ? [L('flag-warn', '警示時段'), L('flag-fail', '不一致時段')] : []));
}
let lastW = 0, dragging = false;
new ResizeObserver(debounce(() => { const w = Math.round($('#emg-chart').clientWidth); if (w && w !== lastW && !dragging) { lastW = w; drawCharts(); } }, 100)).observe($('#emg-fig'));

// 拖曳選取：以 svg 上的 data-* 幾何換算秒數。
function attachBrush(hostSel) {
  const host = $(hostSel); let drag = null;
  // 幾何在按下時快照，拖曳中即使版面變動也不受影響。
  const geom = svgEl => { const r = svgEl.getBoundingClientRect(); return { left: r.left, k: +svgEl.dataset.w / (r.width || 1), l: +svgEl.dataset.l, iw: +svgEl.dataset.iw, a: +svgEl.dataset.xmin, b: +svgEl.dataset.xmax }; };
  const toX = (g, clientX) => { const px = (clientX - g.left) * g.k; return { x: g.a + Math.min(1, Math.max(0, (px - g.l) / g.iw)) * (g.b - g.a), px: Math.min(g.l + g.iw, Math.max(g.l, px)) }; };
  host.addEventListener('pointerdown', e => {
    const s = host.querySelector('svg'); if (!s || e.button !== 0 || !s.dataset.iw) return;
    const g = geom(s), p = toX(g, e.clientX);
    const rect = svg('rect', { class: 'brush', x: p.px, y: +s.dataset.t, width: 0, height: +s.dataset.ih, fill: '#ffffff', opacity: .18, stroke: '#ffffff', 'stroke-dasharray': '3 2' });
    s.append(rect); drag = { g, x0: p.x, px0: p.px, rect }; dragging = true; host.setPointerCapture(e.pointerId); e.preventDefault();
  });
  host.addEventListener('pointermove', e => {
    if (!drag) return; const p = toX(drag.g, e.clientX);
    drag.rect.setAttribute('x', Math.min(drag.px0, p.px)); drag.rect.setAttribute('width', Math.abs(p.px - drag.px0)); drag.x1 = p.x;
  });
  const end = () => {
    if (!drag) return; const d = drag; drag = null; dragging = false;
    if (d.x1 === undefined || Math.abs(d.x1 - d.x0) < 1e-3) { d.rect.remove(); return; }
    const a = Math.min(d.x0, d.x1), b = Math.max(d.x0, d.x1);
    state.selection = { start: +a.toFixed(3), end: +b.toFixed(3) };
    $('#iv-start').value = state.selection.start; $('#iv-end').value = state.selection.end;
    say(`已選取 ${state.selection.start}–${state.selection.end} s，已填入「新增人工觀察區間」。選好類別後按「新增人工觀察區間」。`);
  };
  host.addEventListener('pointerup', end); host.addEventListener('pointercancel', () => { if (drag) { drag.rect.remove(); drag = null; dragging = false; } });
}
attachBrush('#emg-chart'); attachBrush('#imu-chart');

// ─── 區間 ─────────────────────────────────────────────────────────────
$('#add-manual').addEventListener('click', () => {
  const run = cur(), err = $('#iv-error');
  if (!run) { err.textContent = '請先建立回合。'; return; }
  if (!run.emg && !run.imu) { err.textContent = '此回合還沒有資料檔，無法確認時間範圍。'; return; }
  const kind = document.querySelector('input[name="iv-kind"]:checked')?.value ?? 'action';
  const iv = { id: newIntervalId('man'), basis: BASIS.MANUAL, kind, start_s: $('#iv-start').value.trim() === '' ? NaN : Number($('#iv-start').value), end_s: $('#iv-end').value.trim() === '' ? NaN : Number($('#iv-end').value),
    label: $('#iv-label').value.trim(), note: $('#iv-note').value.trim(), source: state.selection && Number($('#iv-start').value) === state.selection.start ? 'manual_chart_brush' : 'manual_numeric_input', created_at: new Date().toISOString() };
  const res = addInterval(run, iv, runRange(run));
  for (const id of ['#iv-start', '#iv-end']) $(id).setAttribute('aria-invalid', res.ok ? 'false' : 'true');
  if (!res.ok) { err.textContent = res.errors.join('；'); return; }
  err.textContent = ''; $('#iv-label').value = ''; state.selection = null;
  renderIntervals(); drawCharts(); renderStats(); renderCompare();
  say(`已新增人工觀察${KIND_ZH[kind]}區間 ${fmt(iv.start_s, 6)}–${fmt(iv.end_s, 6)} s。`);
});
for (const id of ['#iv-start', '#iv-end']) $(id).addEventListener('input', () => { $('#iv-error').textContent = ''; $(id).setAttribute('aria-invalid', 'false'); });

function setCues(run, list, what) {
  run.cue_intervals = []; const errs = []; const range = runRange(run);
  for (const iv of list) { const r = addInterval(run, iv, range); if (!r.ok) errs.push(`${iv.label}：${r.errors.join('、')}`); }
  renderIntervals(); drawCharts(); renderStats(); renderCompare();
  say(`${what}：建立 ${run.cue_intervals.length} 個提示區間${errs.length ? `；${errs.length} 個超出資料範圍未建立（${errs.slice(0, 2).join('；')}${errs.length > 2 ? '…' : ''}）` : ''}。`, errs.length > 0 && !run.cue_intervals.length);
}
$('#cue-from-markers').addEventListener('click', () => {
  const run = cur(); if (!run) return;
  const list = cueIntervalsFromMarkers(run.markers, { endS: runRange(run).max });
  if (!list.length) { say('此回合沒有可辨識的提示標記（需 Session JSON 或 markers.csv，且標籤可判讀為動作／休息／靜止）。', true); return; }
  setCues(run, list, '由提示標記');
});
$('#cue-from-template').addEventListener('click', () => {
  const run = cur(); if (!run) return;
  const v = Number($('#tpl-start').value);
  if ($('#tpl-start').value.trim() === '' || !Number.isFinite(v)) { say('協議起點必須是秒數。', true); return; }
  setCues(run, cueIntervalsFromTemplate(v), `70 秒模板（起點 ${v} s）`);
});
$('#cue-clear').addEventListener('click', () => { const run = cur(); if (!run) return; run.cue_intervals = []; renderIntervals(); drawCharts(); renderStats(); renderCompare(); say('已清除提示區間（人工觀察區間不受影響）。'); });

function intervalTable(run, list, basis) {
  if (!list.length) return h('p', { class: 'muted' }, basis === BASIS.MANUAL ? '尚無人工觀察區間。從圖上拖曳選取或輸入秒數後新增。' : '尚無提示區間。可由檔案提示標記或 70 秒模板建立。');
  return h('div', { class: 'table-wrap' }, h('table', { 'data-basis': basis }, h('caption', {}, `${BASIS_ZH[basis]} · ${list.length} 個`),
    h('thead', {}, h('tr', {}, ...['類別', '起點 s', '終點 s', '長度 s', '標籤', basis === BASIS.MANUAL ? '備註／來源' : '來源', ''].map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, ...list.map(iv => {
      const rm = h('button', { class: 'btn', type: 'button', 'aria-label': `刪除 ${iv.label || KIND_ZH[iv.kind]} ${fmt(iv.start_s, 6)} s` }, '刪除');
      rm.addEventListener('click', () => { removeInterval(run, iv.id); renderIntervals(); drawCharts(); renderStats(); renderCompare(); });
      return h('tr', { 'data-interval': iv.id, 'data-kind': iv.kind },
        h('td', {}, h('i', { class: `sw ${basis === BASIS.MANUAL ? 'manual' : 'cue'}-${iv.kind}` }), KIND_ZH[iv.kind]), h('td', { class: 'num' }, f3(iv.start_s)), h('td', { class: 'num' }, f3(iv.end_s)), h('td', { class: 'num' }, f3(iv.end_s - iv.start_s)),
        h('td', {}, iv.label || '—'), h('td', { class: 'faint' }, basis === BASIS.MANUAL ? [iv.note || '—', h('div', { class: 'mono' }, iv.source)] : [iv.source, iv.basis_note ? h('div', {}, iv.basis_note) : null]), h('td', {}, rm));
    }))));
}
function renderIntervals() {
  const run = cur();
  $('#manual-list').replaceChildren(run ? intervalTable(run, run.manual_intervals, BASIS.MANUAL) : h('p', { class: 'muted' }, '—'));
  $('#cue-list').replaceChildren(run ? intervalTable(run, run.cue_intervals, BASIS.CUE) : h('p', { class: 'muted' }, '—'));
}

// ─── 統計 ─────────────────────────────────────────────────────────────
$('#basis').addEventListener('change', e => { state.basis = e.target.value; renderStats(); renderCompare(); });
$('#metric').addEventListener('change', e => { state.metric = e.target.value; renderStats(); renderCompare(); });
$('#exclude-flags').addEventListener('change', e => { state.excludeFlagged = e.target.checked; renderStats(); renderCompare(); });

function statsBlock(run, key, basis, { compact = false } = {}) {
  const def = metricDef(key);
  const s = runSummary(run, key, basis, { excludeFlagged: state.excludeFlagged });
  const head = h('p', { class: 'kv' }, h('span', {}, '指標：', h('b', {}, `${def.channel.toUpperCase()} · ${def.zh}（${def.unit}）`)), h('span', {}, '依據：', h('b', { 'data-basis': basis }, BASIS_ZH[basis])),
    h('span', {}, '品質旗標列：', h('b', {}, state.excludeFlagged ? '已排除' : '保留（未排除）')), def.channel === 'imu' && s.offset_s ? h('span', {}, 'IMU 偏移：', h('b', {}, `${s.offset_s} s`)) : null);
  if (!s.available) return h('div', { 'data-stats': 'unavailable' }, head, h('p', { class: 'notice warn' }, `無法評估：${s.reason}。`));
  if (!s.per_interval.length) return h('div', { 'data-stats': 'empty' }, head, h('p', { class: 'muted' }, `此回合沒有${basis === BASIS.MANUAL ? '人工觀察' : '提示時間'}區間。`));
  const kindRow = kind => {
    const k = s.by_kind[kind];
    if (!k?.n_intervals) return h('tr', { 'data-kind': kind }, h('th', { scope: 'row' }, KIND_ZH[kind]), h('td', { colspan: '9', class: 'na' }, '無此類別區間'));
    return h('tr', { 'data-kind': kind }, h('th', { scope: 'row' }, KIND_ZH[kind]), h('td', { class: 'num' }, String(k.n_intervals)), h('td', { class: 'num' }, `${k.pooled.n_valid}${k.pooled.n_missing ? ` (+${k.pooled.n_missing} 缺)` : ''}`),
      h('td', { class: 'num', 'data-stat': 'mean' }, sigil(k.pooled.mean)), h('td', { class: 'num' }, sigil(k.pooled.median)), h('td', { class: 'num' }, sigil(k.pooled.sd)), h('td', { class: 'num' }, sigil(k.pooled.iqr)),
      h('td', { class: 'num' }, `${sigil(k.pooled.min)}–${sigil(k.pooled.max)}`), h('td', { class: 'num', 'data-stat': 'mom' }, sigil(k.mean_of_interval_means)), h('td', { class: 'num' }, sigil(k.sd_of_interval_means)));
  };
  const c = s.contrast;
  const out = h('div', { 'data-stats': 'ok', 'data-metric': key, 'data-basis': basis }, head,
    h('div', { class: 'table-wrap' }, h('table', { class: 'stats-kind' }, h('caption', {}, `${run.label}：依類別彙總（合併樣本＋區間平均的平均）`),
      h('thead', {}, h('tr', {}, ...['類別', '區間數', '有效筆數', '平均', '中位數', 'SD（ddof=1）', 'IQR（R-7）', '最小–最大', '區間平均的平均', '區間平均的 SD'].map(t => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, kindRow('action'), kindRow('rest')))),
    h('p', { class: 'kv', 'data-contrast': c ? 'yes' : 'no' }, c ? [h('span', {}, '動作－休息（區間平均的平均）差值：', h('b', {}, `${sigil(c.difference)} ${def.unit}`)), h('span', {}, '比值：', h('b', {}, c.ratio !== null ? sigil(c.ratio) : '—'), c.ratio_reason ? h('span', { class: 'faint' }, `（${c.ratio_reason}）`) : null)] : h('span', {}, '需同時有動作與休息區間才計算對照。')),
    h('p', { class: 'faint' }, `${def.note}。差值與比值只是描述，不是門檻，也不代表動作正確與否。`));
  if (compact) return out;
  out.append(h('div', { class: 'table-wrap' }, h('table', { class: 'stats-intervals' }, h('caption', {}, '逐區間描述統計（左閉右開 [起點, 終點)）'),
    h('thead', {}, h('tr', {}, ...['類別', '起–訖 s', '筆數', '有效', '排除', '覆蓋率', '平均', '中位數', 'SD', 'IQR', '最小', '最大'].map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, ...s.per_interval.map(p => h('tr', { 'data-interval': p.interval_id, 'data-kind': p.kind },
      h('td', {}, KIND_ZH[p.kind], p.partial ? h('span', { class: 'chip st-warn', title: '區間超出資料範圍' }, '部分') : null), h('td', { class: 'num' }, `${f3(p.start_s)}–${f3(p.end_s)}`), h('td', { class: 'num' }, String(p.n_rows)),
      h('td', { class: 'num' }, String(p.n_valid)), h('td', { class: 'num' }, String(p.n_excluded_flagged)), h('td', { class: 'num' }, p.coverage === null ? '—' : `${fmt(100 * p.coverage, 3)}%`),
      h('td', { class: 'num' }, sigil(p.mean)), h('td', { class: 'num' }, sigil(p.median)), h('td', { class: 'num', title: p.reasons.sd ?? '' }, sigil(p.sd)), h('td', { class: 'num', title: p.reasons.iqr ?? '' }, sigil(p.iqr)),
      h('td', { class: 'num' }, sigil(p.min)), h('td', { class: 'num' }, sigil(p.max))))))));
  return out;
}
function staleReport() {
  if (!$('#report').classList.contains('ready')) return;
  $('#report').classList.remove('ready'); clear($('#report')); document.body.classList.remove('has-report'); $('#print-report').disabled = true;
  say('設定已變更，先前產生的報告已清除；請重新產生報告。');
}
function renderStats() {
  staleReport();
  const run = cur(), out = $('#stats-out');
  if (!run) { out.replaceChildren(h('p', { class: 'muted' }, '請先建立回合。')); return; }
  if (!state.metric) { out.replaceChildren(h('p', { class: 'notice warn' }, '無法評估：此回合沒有可計算的指標（尚未加入資料檔，或檔案沒有有效數值）。')); return; }
  out.replaceChildren(h('div', { class: 'chip-row' }, kindBadge(run.source_kind), h('span', { class: 'badge' }, PURPOSE_ZH[run.purpose] ?? run.purpose), h('span', { class: 'badge' }, run.muscle || '肌肉未填'), h('span', { class: 'badge' }, run.configuration || '配置未填')),
    statsBlock(run, state.metric, state.basis));
}

// ─── 比較 ─────────────────────────────────────────────────────────────
let lastCompareSvg = null;
function compareView(width) {
  if (!state.metric) return { node: h('p', { class: 'muted' }, '尚無可比較的指標。'), svgs: [] };
  const cmp = compareRuns(state.runs, state.metric, state.basis, { excludeFlagged: state.excludeFlagged });
  const def = metricDef(state.metric), svgs = [];
  const node = h('div', { 'data-compare': state.metric });
  if (cmp.separated_by_muscle) node.append(h('div', { class: 'notice info' }, `共有 ${cmp.muscles.length} 種肌肉（${cmp.muscles.join('、')}），已分開成不同組，組間不比較。`));
  if (!cmp.groups.length) node.append(h('p', { class: 'muted' }, '沒有可比較的回合。每個回合都需要填肌肉與配置、有此指標、且有所選依據的區間。'));
  for (const g of cmp.groups) {
    const sec = h('div', { class: 'panel-box', 'data-group': g.key }, h('h3', {}, `${g.muscle} ｜ ${g.configuration}`, h('span', { class: 'faint' }, ` · ${g.runs.length} 個回合`)));
    for (const n of g.notes) sec.append(h('p', { class: 'notice warn' }, n));
    sec.append(h('div', { class: 'table-wrap' }, h('table', { class: 'compare' }, h('caption', {}, `${def.channel.toUpperCase()} · ${def.zh}（${def.unit}）· ${BASIS_ZH[state.basis].split('（')[0]}`),
      h('thead', {}, h('tr', {}, ...['回合', '來源', '格式', '動作區間數', '動作：區間平均的平均', '休息：區間平均的平均', '差值', '比值'].map(t => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, ...g.runs.map(r => {
        const a = r.summary.by_kind.action, re = r.summary.by_kind.rest, c = r.summary.contrast;
        return h('tr', { 'data-run': r.run_id }, h('th', { scope: 'row' }, r.label), h('td', {}, kindBadge(r.source_kind)), h('td', {}, h('code', {}, r.format_id)), h('td', { class: 'num' }, String(a?.n_intervals ?? 0)),
          h('td', { class: 'num' }, `${sigil(a?.mean_of_interval_means)} ± ${sigil(a?.sd_of_interval_means)}`), h('td', { class: 'num' }, `${sigil(re?.mean_of_interval_means)} ± ${sigil(re?.sd_of_interval_means)}`),
          h('td', { class: 'num' }, sigil(c?.difference)), h('td', { class: 'num' }, c?.ratio != null ? sigil(c.ratio) : '—'));
      })))));
    if (g.between_runs) { const b = g.between_runs.action_mean_of_means; sec.append(h('p', { class: 'kv' }, h('span', {}, '回合間（動作區間平均的平均）：', h('b', {}, `n=${b.n}，平均 ${sigil(b.mean)}，SD ${sigil(b.sd)}，CV ${b.cv === null ? '—' : fmt(100 * b.cv, 3) + '%'}`)))); }
    const pts = g.runs.flatMap(r => ['action', 'rest'].map(kind => { const k = r.summary.by_kind[kind]; const m = k?.mean_of_interval_means ?? null, sd = k?.sd_of_interval_means ?? null;
      const run = state.runs.find(x => x.id === r.run_id); return { cat: KIND_ZH[kind], y: m, lo: m !== null && sd !== null ? m - sd : null, hi: m !== null && sd !== null ? m + sd : null, color: runColor(run), label: r.label }; }));
    const p = dotPlot({ width, height: 260, categories: [KIND_ZH.action, KIND_ZH.rest], points: pts, title: `${g.muscle} ${g.configuration} 回合比較`, desc: `${g.runs.length} 個回合的區間平均的平均 ± 區間平均的 SD`, yLabel: def.unit });
    svgs.push(p);
    sec.append(h('figure', { class: 'chart' }, p, h('figcaption', {}, `點＝各回合「區間平均的平均」，線＝± 區間平均的 SD。只描述此組回合，不代表族群或標準。`)));
    node.append(sec);
  }
  if (cmp.excluded.length) node.append(h('div', { class: 'panel-box', 'data-excluded': cmp.excluded.length }, h('h3', {}, '未納入比較的回合'), h('ul', {}, ...cmp.excluded.map(e => h('li', {}, h('b', {}, e.label), `：${e.reason}`)))));
  return { node, svgs, cmp };
}
function renderCompare() {
  const out = $('#compare-out'), w = Math.min(760, Math.round(out.clientWidth) || 640);
  const v = compareView(w); out.replaceChildren(v.node); lastCompareSvg = v.svgs[0] ?? null;
}

// ─── 匯出 ─────────────────────────────────────────────────────────────
const allMetricKeys = () => [...new Set(state.runs.flatMap(r => [...metricsFor(r.emg?.channel), ...metricsFor(r.imu?.channel)].map(m => m.key)))];
$('#export-stats').addEventListener('click', () => {
  if (!state.runs.length) { say('沒有回合可匯出。', true); return; }
  const rows = statsRows(state.runs, allMetricKeys(), [BASIS.MANUAL, BASIS.CUE], { excludeFlagged: state.excludeFlagged });
  if (!rows.length) { say('沒有可匯出的統計（需要至少一個區間）。', true); return; }
  downloadCSV(`${filePrefix()}stats_${stamp()}.csv`, STATS_HEADERS, rowsToArrays(rows));
  say(`已匯出 ${rows.length} 列統計（所有回合 × 可用指標 × 兩種依據，分列保存）。`);
});
$('#export-config').addEventListener('click', () => {
  if (!state.runs.length) { say('沒有回合可匯出。', true); return; }
  const cfg = analysisConfig(state.runs, { metric: state.metric, basis: state.basis, excludeFlagged: state.excludeFlagged, qcParams: DEFAULT_PARAMS });
  download(`${filePrefix()}analysis_config_${stamp()}.json`, 'application/json', JSON.stringify(cfg, null, 2));
  say('已匯出分析設定 JSON（只含雜湊與人工設定，不含量測數值）。');
});
const exportChart = (sel, name) => { const s = $(sel)?.querySelector('svg') ?? (sel === 'cmp' ? lastCompareSvg : null); if (!s) { say('目前沒有可匯出的圖。', true); return; } downloadSVG(`${filePrefix()}${name}_${stamp()}.svg`, s); };
$('#export-emg-svg').addEventListener('click', () => exportChart('#emg-chart', `${cur()?.label ?? 'run'}_emg`));
$('#export-imu-svg').addEventListener('click', () => exportChart('#imu-chart', `${cur()?.label ?? 'run'}_imu`));
$('#export-cmp-svg').addEventListener('click', () => exportChart('cmp', 'compare'));

$('#restore-in').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  try {
    const read = await Promise.all(files.map(readFile));
    let config = null; const data = [];
    for (const f of read) {
      if (/\.json$/i.test(f.name) || f.bytes[0] === 0x7b) { try { const j = JSON.parse(new TextDecoder().decode(f.bytes)); if (j?.schema === CONFIG_SCHEMA) { config = j; continue; } } catch { /* 不是 JSON，交給解析器 */ } }
      data.push(f);
    }
    if (!config) { say(`沒有找到分析設定 JSON（schema ${CONFIG_SCHEMA}）。`, true); return; }
    const items = data.map(f => processFile(f, DEFAULT_PARAMS)).filter(it => !it.error);
    const res = restoreConfig(config, items);
    state.runs = res.runs; state.views.clear(); state.current = res.runs[0]?.id ?? null;
    if (config.settings?.basis) state.basis = config.settings.basis;
    if (config.settings?.metric) state.metric = config.settings.metric;
    state.excludeFlagged = !!config.settings?.exclude_flagged;
    renderAll();
    const parts = [`已還原 ${res.runs.length} 個回合`];
    if (res.missing.length) parts.push(`缺少 ${res.missing.length} 個檔案（${res.missing.slice(0, 3).map(m => m.file_name).join('、')}${res.missing.length > 3 ? '…' : ''}）`);
    if (res.warnings.length) parts.push(`${res.warnings.length} 項警告：${res.warnings.slice(0, 2).join('；')}`);
    say(parts.join('；') + '。', res.missing.length > 0);
  } catch (err) { say('還原失敗：' + err.message, true); }
});

// ─── 報告 ─────────────────────────────────────────────────────────────
const REPORT_W = 680;
function reportTable(caption, headers, rows) {
  return h('div', { class: 'table-wrap' }, h('table', {}, h('caption', {}, caption), h('thead', {}, h('tr', {}, ...headers.map(t => h('th', { scope: 'col' }, t)))), h('tbody', {}, ...rows.map(r => h('tr', {}, ...r.map(c => h('td', {}, c)))))));
}
function buildReport() {
  const now = new Date(), rep = $('#report');
  const kinds = new Set(state.runs.map(r => r.source_kind));
  const srcLine = allSynthetic() ? '全部為合成資料（SYNTHETIC）：非人體量測，只用於驗證工具。' : kinds.has('synthetic') ? '混合合成與非合成資料：合成回合不可與真實回合合併下結論。' : kinds.has('real_declared') ? '含使用者宣告的真實量測（未驗證）：本報告為 private，未經同意與去識別審核不得公開。' : '資料來源未標記：請先確認來源與授權。';
  const nodes = [
    h('h1', {}, `${APP_NAME} 分析報告`),
    h('p', { class: 'report-meta' }, `產生時間 ${now.toISOString()} · ${APP_NAME} v${APP_VERSION} · ${ANALYSIS_VERSION} · stats ${VERSIONS.stats}（SD ddof=${VERSIONS.std_ddof}、IQR ${VERSIONS.iqr_method}）`),
    h('p', { class: 'report-meta' }, `延續 Data Lab ${SOURCE_COMMITS.datalab_base.commit.slice(0, 7)} · 上游格式參考 ${SOURCE_COMMITS.upstream_pinned.commit.slice(0, 7)}／${SOURCE_COMMITS.upstream_inspected.commit.slice(0, 7)}（唯讀）`),
    h('div', { class: 'notice warn' }, h('strong', {}, '研究狀態：探索性描述，未驗證。'), '數值不是門檻、姿勢正誤判定或分類效能。人工觀察區間為自訊號圖選取，未經影片核對；提示時間為預定指令，不代表實際動作。兩者分開計算。'),
    h('div', { class: allSynthetic() ? 'notice synthetic' : 'notice info' }, h('strong', {}, '資料來源：'), srcLine),
    h('h2', {}, '分析設定'),
    h('p', { class: 'kv' }, h('span', {}, '比較指標：', h('b', {}, state.metric ? `${metricDef(state.metric).zh}（${metricDef(state.metric).unit}）` : '—')), h('span', {}, '區間依據：', h('b', {}, BASIS_ZH[state.basis])), h('span', {}, '品質旗標列：', h('b', {}, state.excludeFlagged ? '排除' : '保留'))),
  ];
  for (const run of state.runs) {
    nodes.push(h('h2', {}, `回合：${run.label}`), h('p', { class: 'kv' }, h('span', {}, '肌肉：', h('b', {}, run.muscle || '未填')), h('span', {}, '配置：', h('b', {}, run.configuration || '未填')), h('span', {}, '側別：', h('b', {}, run.side || '—')),
      h('span', {}, '來源：', h('b', {}, SOURCE_KIND_ZH[run.source_kind])), h('span', {}, '用途：', h('b', {}, PURPOSE_ZH[run.purpose])), run.notes ? h('span', {}, '備註：', h('b', {}, run.notes)) : null));
    const files = ['emg', 'imu'].filter(k => run[k]).map(k => [k.toUpperCase(), run[k].dataset.source.file_name, run[k].dataset.format.id, timeText(run[k].channel), h('span', { class: 'sha' }, run[k].dataset.source.sha256), verdictZh(run[k].qc.verdict, run[k].qc)]);
    for (const f of run.marker_files) files.push(['標記', f.file_name, f.format_id, 'time_s', h('span', { class: 'sha' }, f.sha256), '—']);
    nodes.push(files.length ? reportTable('資料檔（原始來源、時間基準、雜湊、品質檢查結論）', ['通道', '檔名', '格式', '時間基準', 'SHA-256', '品質檢查'], files) : h('p', {}, '無資料檔。'));
    nodes.push(h('p', { class: 'kv' }, h('span', {}, '對齊：', h('b', {}, (run.alignment ?? alignmentOf(run)).zh))));
    for (const chId of ['emg', 'imu']) {
      const key = chId === 'emg' ? (metricsFor(run.emg?.channel).some(m => m.key === state.emgMetric) ? state.emgMetric : metricsFor(run.emg?.channel)[0]?.key) : (metricsFor(run.imu?.channel).some(m => m.key === state.imuMetric) ? state.imuMetric : metricsFor(run.imu?.channel)[0]?.key);
      const c = key ? channelChart(run, chId, key, { width: REPORT_W, height: 200 }) : null;
      if (c) nodes.push(h('figure', { class: 'chart' }, c, h('figcaption', {}, caption(run, chId, key) + ' 底色＝人工觀察區間（橘動作、綠休息）；頂部細條＝提示區間（藍動作、灰休息）；黃／紅＝品質旗標時段。')));
    }
    for (const [list, basis] of [[run.manual_intervals, BASIS.MANUAL], [run.cue_intervals, BASIS.CUE]]) {
      nodes.push(list.length ? reportTable(`${BASIS_ZH[basis]}：${list.length} 個`, ['類別', '起點 s', '終點 s', '標籤', basis === BASIS.MANUAL ? '備註／來源' : '來源'],
        list.map(iv => [KIND_ZH[iv.kind], f3(iv.start_s), f3(iv.end_s), iv.label || '—', basis === BASIS.MANUAL ? `${iv.note || '—'}（${iv.source}）` : iv.source])) : h('p', { class: 'faint' }, `${BASIS_ZH[basis]}：無。`));
    }
    const keys = [...metricsFor(run.emg?.channel), ...metricsFor(run.imu?.channel)].map(m => m.key);
    const k = keys.includes(state.metric) ? state.metric : keys[0];
    if (k) for (const basis of [BASIS.MANUAL, BASIS.CUE]) nodes.push(h('h3', {}, `描述統計 · ${BASIS_ZH[basis].split('（')[0]}`), statsBlock(run, k, basis, { compact: true }));
  }
  nodes.push(h('h2', {}, '回合比較（同肌肉、同配置）'));
  const cv = compareView(REPORT_W); nodes.push(cv.node);
  nodes.push(h('h2', {}, '限制與注意事項'), h('ul', {}, ...[
    '分檔 EMG 與 IMU 的時間軸各自從首列歸零；IMU 偏移為人工設定，未經硬體同步驗證。Session JSON 的兩通道共用瀏覽器接收時間，仍含傳輸延遲。',
    'RMS／MAV 為板端 32 讀值窗值；區間平均是窗值的平均，不是逐點重算。舊版四欄格式沒有 MAV／RMS，不從平均 ADC 推算。',
    '|difference| 由平均 ADC 與基準計算，正負互抵後再取絕對值，不等於 MAV。',
    'IMU pitch／roll 為裝置相對傾角，不是關節角或軀幹角。',
    '統計：缺值不補 0；SD 為樣本標準差（ddof=1）；IQR 為 R-7 線性插值；區間左閉右開。',
    '本報告不含任何門檻、姿勢評分或分類結果。',
  ].map(t => h('li', {}, t))));
  rep.replaceChildren(...nodes);
  rep.classList.add('ready'); document.body.classList.add('has-report');
  rep.dataset.generatedAt = now.toISOString(); rep.dataset.runs = String(state.runs.length);
  $('#print-report').disabled = false;
}
$('#make-report').addEventListener('click', () => {
  if (!state.runs.length) { say('沒有回合可產生報告。', true); return; }
  buildReport(); $('#report').scrollIntoView({ block: 'start' }); say('報告已產生於頁面下方。按「列印／另存 PDF」以瀏覽器另存為 PDF（列印時只輸出報告）。');
});
$('#print-report').addEventListener('click', () => window.print());

// ─── 全部重畫 ─────────────────────────────────────────────────────────
function renderAll() {
  renderTabs(); renderEditor(); renderControls(); drawCharts(); renderIntervals(); renderStats(); renderCompare();
  const has = state.runs.length > 0;
  for (const id of ['#export-stats', '#export-config', '#make-report']) $(id).disabled = !has;
}
// 報告產生後若再修改設定（renderStats 會被呼叫），報告會被清除，避免列印出過時內容。
renderAll();
