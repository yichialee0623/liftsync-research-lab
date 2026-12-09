// 實驗資料檢查站頁面。
import { h, $, clear, onWidth } from '../../core/dom.mjs';
import { mountChrome, syntheticBadge, researchBadge } from '../../core/site.mjs';
import { lineChart } from '../../core/chart.mjs';
import { FORMATS, TIME_BASIS_ZH, PARSER_VERSION } from '../formats.mjs';
import { DEFAULT_PARAMS, QC_VERSION, runChecks } from '../quality.mjs';
import { metricsFor, metricValues } from '../analysis.mjs';
import { qcReport, qcCsvRows, QC_CSV_HEADERS } from '../project.mjs';
import { readFile, fetchExample, fetchManifest, processFile, statusChip, summaryChips, verdictZh, kindBadge, sourceKindField, purposeField, sourceList, checksTable, download, downloadCSV, stamp, fmt } from '../ui.mjs';

mountChrome({ active: 'inspector', mode: 'research' });
$('#tags').replaceChildren(h('span', { class: 'badge available' }, '可用 · V0.1'), researchBadge('研究狀態：工程品質檢查 · 非動作判定'), h('span', { class: 'badge' }, `${QC_VERSION}`), h('span', { class: 'badge' }, PARSER_VERSION));

const state = { items: [], params: { ...DEFAULT_PARAMS } };
const say = (msg, err = false) => { const s = $('#status'); s.textContent = msg; s.classList.toggle('err', err); };

// ─── 格式說明 ──────────────────────────────────────────────────────────
const TIME_HINT = {
  emg_features_usb_v1: `device_ms → ${TIME_BASIS_ZH.device_clock_ms}`, emg_features_session_v1: `t → ${TIME_BASIS_ZH.host_receive_shared_s}`, emg_features_generic: 'device_ms ＞ time_ms ＞ t',
  emg_samples_v1: `device_ms → ${TIME_BASIS_ZH.device_clock_ms}`, emg_legacy_4col: `time_ms → ${TIME_BASIS_ZH.file_relative_time}`, emg_legacy_generic: 'device_ms ＞ time_ms ＞ t',
  imu_raw_3col: `第 1 欄 device_ms → ${TIME_BASIS_ZH.device_clock_ms}`, imu_raw_9col: `第 1 欄 device_ms → ${TIME_BASIS_ZH.device_clock_ms}`, imu_csv_session_v1: `PC_receive_s → ${TIME_BASIS_ZH.host_receive_shared_s}`,
  imu_csv_generic: 'PC_receive_s ＞ device_ms ＞ time_ms ＞ t', session_json_v1: `t → ${TIME_BASIS_ZH.host_receive_shared_s}`, markers_csv_v1: 'time_s（Session 時間軸）',
};
$('#formats-help').replaceChildren(
  h('div', { class: 'table-wrap' }, h('table', {}, h('caption', {}, '可辨識的格式（依標題列自動判斷；無法辨識時列出找到的欄位）'),
    h('thead', {}, h('tr', {}, h('th', {}, '代碼'), h('th', {}, '說明'), h('th', {}, '時間欄與基準'))),
    h('tbody', {}, ...Object.entries(FORMATS).map(([id, f]) => h('tr', {}, h('td', { class: 'mono' }, id), h('td', {}, f.zh), h('td', {}, TIME_HINT[id] ?? '—')))))),
  h('p', {}, '不支援：integrated.csv（0.1 秒窗平均，沒有逐筆品質欄位）、LED events.csv、metadata.json、上游標註專案 JSON、Excel 活頁簿。時間欄只寫 time 而沒有單位時，本工具不猜測，請改名為 time_ms 或 time_s。'));
// ─── 參數 ─────────────────────────────────────────────────────────────
const PARAM_UI = [['rail_low', '近下端點 ≤（ADC）', 0, 1023, 1], ['rail_high', '近上端點 ≥（ADC）', 0, 1023, 1], ['gap_factor', '時間缺口：> k × 中位數間隔', 1.5, 100, 0.5], ['mav_rms_tolerance', 'MAV ≤ RMS ＋ 容差', 0, 10, 0.001], ['imu_angle_limit', 'IMU |角度| 上限（°）', 1, 3600, 1]];
$('#params').replaceChildren(...PARAM_UI.map(([k, label, min, max, step]) => h('div', { class: 'field' },
  h('label', { for: 'p-' + k }, label), h('input', { type: 'number', id: 'p-' + k, min, max, step, value: DEFAULT_PARAMS[k], inputmode: 'decimal' }),
  h('span', { class: 'hint' }, `預設 ${DEFAULT_PARAMS[k]}（沿用上游韌體／協定）`))));
$('#recheck').addEventListener('click', () => {
  const p = {}; const bad = [];
  for (const [k, label, min, max] of PARAM_UI) { const el = $('#p-' + k); const v = Number(el.value); const okv = el.value.trim() !== '' && Number.isFinite(v) && v >= min && v <= max; el.setAttribute('aria-invalid', okv ? 'false' : 'true'); if (okv) p[k] = v; else bad.push(label); }
  if (p.rail_low >= p.rail_high) bad.push('近下端點必須小於近上端點');
  if (bad.length) { say('參數無效：' + bad.join('、'), true); return; }
  state.params = { ...DEFAULT_PARAMS, ...p };
  state.items = state.items.map(it => (it.error ? it : { ...it, qc: processAgain(it) }));
  render(); say(`已以新參數重新檢查 ${state.items.filter(i => !i.error).length} 個檔案（參數記錄在報告中）。`);
});
const processAgain = it => runChecks(it.dataset, state.params);

// ─── 匯入 ─────────────────────────────────────────────────────────────
async function addFiles(list) {
  if (!list.length) return;
  say(`處理中：${list.length} 個檔案…`);
  await new Promise(r => setTimeout(r, 0));
  let ok = 0, bad = 0, dup = 0;
  for (const f of list) {
    const it = processFile(f, state.params);
    const sha = it.dataset?.source.sha256 ?? it.sha256;
    if (state.items.some(x => (x.dataset?.source.sha256 ?? x.sha256) === sha)) { dup++; continue; }
    state.items.push(it); it.error ? bad++ : ok++;
  }
  render();
  say(`完成：${ok} 個檔案已檢查${bad ? `、${bad} 個無法辨識` : ''}${dup ? `、${dup} 個重複內容已略過（SHA-256 相同）` : ''}。`, bad > 0 && ok === 0);
}
$('#file-in').addEventListener('change', async e => { const files = [...e.target.files]; e.target.value = ''; try { await addFiles(await Promise.all(files.map(readFile))); } catch (err) { say('讀取失敗：' + err.message, true); } });
const dz = $('#dropzone');
dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('over'); });
dz.addEventListener('dragleave', () => dz.classList.remove('over'));
dz.addEventListener('drop', async e => { e.preventDefault(); dz.classList.remove('over'); try { await addFiles(await Promise.all([...e.dataTransfer.files].map(readFile))); } catch (err) { say('讀取失敗：' + err.message, true); } });
$('#load-examples').addEventListener('click', async () => {
  try { say('載入合成範例…'); const m = await fetchManifest(); await addFiles(await Promise.all(m.files.map(f => fetchExample(f.file)))); }
  catch (err) { say(err.message, true); }
});
$('#clear-all').addEventListener('click', () => { state.items = []; render(); say('已清除。'); });

// ─── 輸出 ─────────────────────────────────────────────────────────────
const good = () => state.items.filter(i => !i.error);
$('#export-json').addEventListener('click', () => {
  const rep = qcReport(good(), { sourceKindOf: it => it.source_kind });
  rep.created_at = new Date().toISOString();
  rep.unrecognized_files = state.items.filter(i => i.error).map(i => ({ file_name: i.file_name, bytes: i.bytes, sha256: i.sha256, error: i.error }));
  download(`${rep.source_kind === 'synthetic' ? 'SYNTHETIC_' : 'PRIVATE_'}qc_report_${stamp()}.json`, 'application/json', JSON.stringify(rep, null, 2));
});
$('#export-csv').addEventListener('click', () => {
  const kinds = new Set(good().map(i => i.source_kind));
  downloadCSV(`${kinds.size === 1 && kinds.has('synthetic') ? 'SYNTHETIC_' : 'PRIVATE_'}qc_checks_${stamp()}.csv`, QC_CSV_HEADERS, qcCsvRows(good(), it => it.source_kind));
});

// ─── 畫面 ─────────────────────────────────────────────────────────────
function render() {
  const items = state.items;
  $('#export-json').disabled = $('#export-csv').disabled = !good().length;
  const sum = $('#summary');
  if (!items.length) { sum.replaceChildren(h('p', { class: 'muted' }, '尚未選取檔案。')); clear($('#details')); return; }
  sum.replaceChildren(h('div', { class: 'table-wrap' }, h('table', { id: 'summary-table' }, h('caption', {}, `${items.length} 個檔案 · 檢查版次 ${QC_VERSION}`),
    h('thead', {}, h('tr', {}, ...['檔案', '格式', '來源標記', '結論', '各狀態數', '未標旗列占比'].map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, ...items.map(it => it.error
      ? h('tr', { 'data-file': it.file_name, 'data-verdict': 'error' }, h('td', {}, h('a', { href: '#' + it.id }, it.file_name)), h('td', { colspan: '5' }, statusChip('fail', '無法辨識'), ' ', it.error))
      : h('tr', { 'data-file': it.dataset.source.file_name, 'data-verdict': it.qc.verdict },
        h('td', {}, h('a', { href: '#' + it.id }, it.dataset.source.file_name)), h('td', {}, h('code', {}, it.dataset.format.id)), h('td', {}, kindBadge(it.source_kind)),
        h('td', {}, statusChip(it.qc.verdict, verdictZh(it.qc.verdict, it.qc))), h('td', {}, summaryChips(it.qc)),
        h('td', { class: 'num' }, Object.entries(it.qc.usable).map(([k, u]) => `${k.toUpperCase()} ${fmt(100 * u.unflagged_fraction, 4)}%`).join(' · ') || '—')))))),
  h('p', { class: 'faint' }, '「未標旗列占比」= 沒有被任何警示或不一致檢查標記的列數／總列數；只描述資料完整度，不代表訊號品質已驗證。'));
  $('#details').replaceChildren(...items.map(card));
}

function card(it) {
  if (it.error) return h('details', { class: 'file-card', id: it.id, open: true, 'data-file': it.file_name },
    h('summary', {}, statusChip('fail', '無法辨識'), h('span', { class: 'fname' }, it.file_name)),
    h('div', { class: 'body' }, h('div', { class: 'notice danger' }, it.error),
      h('dl', { class: 'src' }, h('dt', {}, '大小'), h('dd', {}, `${it.bytes} bytes`), h('dt', {}, 'SHA-256'), h('dd', { class: 'sha' }, it.sha256),
        it.detail?.headers ? [h('dt', {}, '找到的欄位'), h('dd', { class: 'mono' }, it.detail.headers.join(', '))] : null)));
  const ds = it.dataset;
  const body = h('div', { class: 'body' });
  const head = h('div', { class: 'controls' },
    sourceKindField(`sk-${it.id}`, it.source_kind, v => { it.source_kind = v; render(); }),
    purposeField(`pp-${it.id}`, it.purpose, v => { it.purpose = v; }));
  body.append(head, it.source_kind === 'synthetic' ? h('div', { class: 'notice synthetic' }, syntheticBadge(), ' 合成資料：非人體量測，結果只用於驗證工具本身。') : null,
    sourceList(ds), checksTable(it.qc, `${ds.source.file_name} 的檢查結果（依嚴重度排序）`));
  for (const ch of [ds.channels.emg, ds.channels.imu].filter(Boolean)) body.append(miniChart(it, ch));
  return h('details', { class: 'file-card', id: it.id, open: state.items.length <= 3 ? true : null, 'data-file': ds.source.file_name, 'data-format': ds.format.id },
    h('summary', {}, statusChip(it.qc.verdict, verdictZh(it.qc.verdict, it.qc)), h('span', { class: 'fname' }, ds.source.file_name), h('code', {}, ds.format.id), summaryChips(it.qc)), body);
}

function miniChart(it, ch) {
  const metric = ch.id === 'emg' ? (metricsFor(ch).find(m => m.key === 'rms_adc') ?? metricsFor(ch).find(m => m.key === 'emg_adc')) : metricsFor(ch).find(m => m.key === 'pitch');
  const fig = h('figure', { class: 'chart', 'data-chart': `${it.id}-${ch.id}` });
  if (!metric) { fig.append(h('figcaption', {}, `${ch.id.toUpperCase()}：沒有可繪製的數值。`)); return fig; }
  const xs = ch.time.t, ys = metricValues(ch, metric.key);
  let xMin = Infinity, xMax = -Infinity;
  for (const x of xs) if (x !== null) { if (x < xMin) xMin = x; if (x > xMax) xMax = x; }
  const bands = [];
  for (const c of it.qc.checks) if ((c.status === 'warn' || c.status === 'fail') && c.channel === ch.id) for (const s of c.spans) {
    if (s.t_from === null) continue; const a = Math.min(s.t_from, s.t_to ?? s.t_from), b = Math.max(s.t_from, s.t_to ?? s.t_from);
    bands.push({ x0: a, x1: Math.max(b, a + (xMax - xMin) / 400), color: c.status === 'fail' ? '#ff6b6b' : '#f5c542', opacity: .3 });
  }
  const second = ch.id === 'imu' && metricsFor(ch).some(m => m.key === 'roll') ? [{ name: 'roll', color: '#b8a4f3', xs, values: metricValues(ch, 'roll') }] : [];
  const cap = h('figcaption', {}, `${ch.id.toUpperCase()} · ${metric.zh}（${metric.unit}）對 ${ch.time.source_key} 秒數；黃色＝警示時段、紅色＝不一致時段。${ch.time.rezeroed ? '時間以第一列為 0。' : ''}縮圖只供定位，數值請看表格。`);
  const legend = h('div', { class: 'legend' }, h('span', {}, h('i', { class: `sw ${ch.id}` }), metric.zh), second.length ? h('span', {}, h('i', { class: 'sw roll' }), 'roll') : null, h('span', {}, h('i', { class: 'sw flag-warn' }), '警示'), h('span', {}, h('i', { class: 'sw flag-fail' }), '不一致'));
  fig.append(legend);
  const host = h('div', {}); fig.append(host, cap);
  onWidth(host, w => host.replaceChildren(lineChart({ width: w, height: 180, xMin: Number.isFinite(xMin) ? xMin : 0, xMax: Number.isFinite(xMax) && xMax > xMin ? xMax : 1,
    series: [{ name: metric.key, color: ch.id === 'emg' ? '#ff7a1a' : '#6ab0ff', xs, values: ys, width: 1.1 }, ...second], bands,
    title: `${it.dataset.source.file_name} ${metric.zh}`, desc: `${ch.n} 筆；標記 ${bands.length} 個問題時段`, xLabel: '秒', yLabel: metric.unit })));
  return fig;
}
render();
