// Warning Rules Sandbox 的畫面（DOM）。計算全部在 sandbox.mjs；本檔只負責控制項、圖表與匯出。
// 重要：這裡的結果一律標示為「實驗規則（非 V0.1）」；V0.1 的結果固定並列顯示。資料只在記憶體中處理。
import { h, svg, clear, onWidth } from '../core/dom.mjs';
import { analysisInputs } from './report.mjs';
import { RULES_VERSION, FINAL_STATUS_ZH } from './rules.mjs';
import * as sb from './sandbox.mjs';
import * as cs from './charts-svg.mjs';
import { downloadCSV, download } from '../research/ui.mjs';

const f1 = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(1));
const f2 = v => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(2));
const IMU_ZH = { alert: '警示', none: '無警示', insufficient: '資料不足' };
const EMG_ZH = { weak: '差異不明顯', clear: '差異明顯', insufficient: '資料不足' };
const when = r => [r.run.date, r.run.measured_at].filter(Boolean).join(' ') || r.run.name;
const srcOf = r => (r.run.synthetic ? 'SYNTHETIC' : 'REAL EXPERIMENT');

export const CURRENT_HEADERS = ['source', 'measurement', 'rules_baseline', 'sandbox_label', 'roll_threshold_deg', 'roll_min_duration_s', 'emg_rest_percentile', 'rest_head_trim_s', 'rest_tail_trim_s', 'stroke',
  'v01_imu', 'sandbox_imu', 'v01_emg', 'sandbox_emg', 'emg_active_median', 'v01_rest_p95', 'sandbox_rest_ref', 'v01_final', 'sandbox_final', 'changed_vs_v01'];

/** 目前參數相對 V0.1 的逐次比較列（匯出與測試用；純函式）。 */
export function currentRows(entries, params) {
  const rows = [];
  for (const e of entries) {
    const r = sb.evaluateSandbox(e.inputs, params);
    r.strokes.forEach((s, i) => { const b = r.v01.strokes[i]; const v = sb.evaluateSandbox(e.inputs, sb.V01_SANDBOX_PARAMS, { withV01: false }).strokes[i];
      rows.push({ source: e.source, measurement: e.label, rules_baseline: RULES_VERSION, sandbox_label: r.label_zh, roll_threshold_deg: r.params.roll_threshold_deg, roll_min_duration_s: r.params.roll_min_duration_s, emg_rest_percentile: r.params.emg_rest_percentile, rest_head_trim_s: r.params.rest_head_trim_s, rest_tail_trim_s: r.params.rest_tail_trim_s,
        stroke: s.index, v01_imu: b.imu_status, sandbox_imu: s.imu_status, v01_emg: b.emg_status, sandbox_emg: s.emg_status, emg_active_median: s.emg_active_median === null ? null : Number(s.emg_active_median.toFixed(4)), v01_rest_p95: v.emg_rest_ref === null ? null : Number(v.emg_rest_ref.toFixed(4)), sandbox_rest_ref: s.emg_rest_ref === null ? null : Number(s.emg_rest_ref.toFixed(4)),
        v01_final: b.final, sandbox_final: s.final, changed_vs_v01: b.final !== s.final }); });
  }
  return rows;
}

export function initSandbox(host, { getRuns, getCurrentId, fname, say = () => {} }) {
  const P = { ...sb.V01_SANDBOX_PARAMS };
  let scope = 'single';
  const cache = new WeakMap();
  const info = r => { let c = cache.get(r.run); if (!c) { c = { inputs: analysisInputs(r.m, r.opts) }; cache.set(r.run, c); } return c; };
  const entryOf = r => ({ id: r.id, label: when(r), measured_at: r.run.measured_at, source: srcOf(r), inputs: info(r).inputs, r });
  const grid = r => { const c = info(r); return (c.grid ??= sb.imuGrid(c.inputs)); };

  // ─── 控制項 ────────────────────────────────────────────────────────
  const num = (id, label, min, max, step, key, hint) => {
    const out = h('input', { type: 'number', id, min, max, step, value: String(P[key]), inputmode: 'decimal' });
    const rng = h('input', { type: 'range', id: id + '-range', min, max, step, value: String(P[key]), 'aria-label': `${label}（滑桿）` });
    const apply = v => { const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) { out.setAttribute('aria-invalid', 'true'); return; } out.removeAttribute('aria-invalid'); P[key] = n; out.value = String(n); rng.value = String(n); render(); };
    out.addEventListener('input', () => { const n = Number(out.value); if (out.value !== '' && Number.isFinite(n) && n >= min && n <= max) { out.removeAttribute('aria-invalid'); P[key] = n; rng.value = String(n); render(); } else out.setAttribute('aria-invalid', 'true'); });
    rng.addEventListener('input', () => apply(rng.value));
    return { field: h('div', { class: 'field' }, h('label', { for: id }, label), out, rng, h('span', { class: 'hint' }, hint)), set: v => { out.value = String(v); rng.value = String(v); out.removeAttribute('aria-invalid'); } };
  };
  const th = num('sb-th', 'IMU 角度門檻（°）', 5, 45, 1, 'roll_threshold_deg', 'V0.1 = 20°；超過門檻才計為偏移（嚴格大於）');
  const du = num('sb-dur', '最短警示持續時間（s）', 0, 2, 0.05, 'roll_min_duration_s', 'V0.1 = 0.3 s；IMU 約 10 Hz，解析度約 0.1 s');
  const pct = h('select', { id: 'sb-pct' }, ...sb.EMG_PERCENTILES.map(p => h('option', { value: String(p), selected: p === P.emg_rest_percentile ? '' : null }, `rest P${p}${p === 95 ? '（V0.1）' : ''}`)));
  pct.addEventListener('change', () => { P.emg_rest_percentile = Number(pct.value); render(); });
  const trim = h('select', { id: 'sb-trim' }, ...sb.REST_TRIMS.map(t => h('option', { value: t.id }, t.zh)));
  trim.addEventListener('change', () => { const t = sb.REST_TRIMS.find(x => x.id === trim.value); P.rest_head_trim_s = t.head_s; P.rest_tail_trim_s = t.tail_s; render(); });
  const scopeR = (val, label) => { const i = h('input', { type: 'radio', name: 'sb-scope', id: `sb-scope-${val}`, value: val, checked: val === scope ? '' : null }); i.addEventListener('change', () => { if (i.checked) { scope = val; render(); } }); return h('label', { class: 'inline', for: `sb-scope-${val}` }, i, ` ${label}`); };
  const reset = h('button', { class: 'btn primary', type: 'button', id: 'sb-reset' }, '還原 V0.1 規則');
  reset.addEventListener('click', () => { Object.assign(P, sb.V01_SANDBOX_PARAMS); th.set(P.roll_threshold_deg); du.set(P.roll_min_duration_s); pct.value = String(P.emg_rest_percentile); trim.value = 'none'; render(); say('已還原為 Warning Rules V0.1 參數。'); });

  const banner = h('div', { class: 'notice warn', id: 'sb-banner', role: 'note' });
  const status = h('p', { class: 'status-line', id: 'sb-status', role: 'status', 'aria-live': 'polite' });
  const result = h('div', { id: 'sb-result' });
  const exports = h('div', { class: 'btn-row' },
    h('button', { class: 'btn', type: 'button', id: 'sb-dl-current', onclick: () => { const es = (scope === 'single' ? [cur()] : getRuns()).filter(Boolean).map(entryOf); downloadCSV(fname('sandbox_current', 'csv'), CURRENT_HEADERS, currentRows(es, P).map(r => CURRENT_HEADERS.map(k => r[k] ?? null))); } }, '匯出目前參數比較（CSV）'),
    h('button', { class: 'btn', type: 'button', id: 'sb-dl-imu', onclick: () => { const t = sb.comparisonTables(entriesFor()); downloadCSV(fname('sandbox_imu_sensitivity', 'csv'), sb.IMU_CMP_HEADERS, t.imu.map(r => sb.IMU_CMP_HEADERS.map(k => r[k] ?? null))); } }, '匯出 IMU 門檻敏感度（CSV）'),
    h('button', { class: 'btn', type: 'button', id: 'sb-dl-emg', onclick: () => { const t = sb.comparisonTables(entriesFor()); downloadCSV(fname('sandbox_emg_percentiles', 'csv'), sb.EMG_CMP_HEADERS, t.emg.map(r => sb.EMG_CMP_HEADERS.map(k => r[k] ?? null))); } }, '匯出 EMG 百分位比較（CSV）'),
    h('button', { class: 'btn', type: 'button', id: 'sb-dl-json', onclick: () => { const es = entriesFor(); download(fname('sandbox', 'json'), 'application/json', JSON.stringify({ schema: 'liftsync-sandbox-export-v0.3', experimental: true, label: sb.SANDBOX_LABEL_ZH, rules_baseline: RULES_VERSION, sandbox_version: sb.SANDBOX_VERSION, params: P, notes: sb.SANDBOX_NOTES_ZH,
      measurements: es.map(e => ({ measurement: e.label, source: e.source, current: sb.evaluateSandbox(e.inputs, P), grid: sb.imuGrid(e.inputs), emg: sb.emgGrid(e.inputs).map(({ per_stroke, ...r }) => r), rest_diagnostics: sb.restDiagnostics(e.inputs) })) }, null, 1)); } }, '匯出完整 JSON'));

  host.replaceChildren(
    banner,
    h('div', { class: 'controls' }, th.field, du.field,
      h('div', { class: 'field' }, h('label', { for: 'sb-pct' }, 'EMG 休息參考百分位'), pct, h('span', { class: 'hint' }, '動作 RMS 中位數 vs 休息 RMS 的此百分位')),
      h('div', { class: 'field' }, h('label', { for: 'sb-trim' }, '休息區段轉場排除（敏感度檢查）'), trim, h('span', { class: 'hint' }, '只截掉休息區段的開頭／結尾；不刪除任何尖峰')),
      h('fieldset', { class: 'field scope' }, h('legend', {}, '比較範圍'), scopeR('single', '單次測量（目前選取）'), scopeR('all', '全部測量比較'))),
    h('div', { class: 'btn-row' }, reset), status, result, exports);

  const cur = () => getRuns().find(r => r.id === getCurrentId()) ?? null;
  const entriesFor = () => (scope === 'single' ? [cur()] : getRuns()).filter(Boolean).map(entryOf);

  // ─── 圖表 ──────────────────────────────────────────────────────────
  const D = cs.THEMES.dark;
  const wrapSvg = (node, kind, label) => { const el = cs.toDOM(node, svg);
    // 站內 CSS 會覆蓋 SVG 的 fill／font-size 屬性（同其他圖表），改以 CSSOM 設定（CSP 允許；不使用 inline style 屬性字串）。
    for (const t of el.querySelectorAll('text')) { const fl = t.getAttribute('fill'), fs = t.getAttribute('font-size'), fw = t.getAttribute('font-weight'); if (fl) t.style.fill = fl; if (fs) t.style.fontSize = `${fs}px`; if (fw) t.style.fontWeight = fw; }
    el.setAttribute('data-kind', kind); el.setAttribute('aria-label', label); el.classList.add('sb-svg'); return el; };
  const strokesOf = e => e.inputs.segmentation?.strokes ?? [];

  function rollFigure(e, res, width) {
    const inp = e.inputs, base = res.imu.baseline?.status === 'ok' ? res.imu.baseline.value : null;
    if (!inp.roll || base === null) return h('p', { class: 'faint' }, '這次測量沒有可用的 Roll baseline，無法繪製 Δroll 與門檻。');
    const ys = inp.roll.v.map(v => (Number.isFinite(v) ? v - base : NaN));
    const fin = ys.filter(Number.isFinite), lim = Math.ceil(Math.max(40, P.roll_threshold_deg + 10, ...fin.map(Math.abs)) * 1.05 / 10) * 10;
    const t = P.roll_threshold_deg, v01 = sb.V01_SANDBOX_PARAMS.roll_threshold_deg;
    const eps = res.imu.episodes;
    const hLines = [{ y: t, label: `+${t}°（沙盒）`, color: D.danger, dash: '6 3', width: 1.8 }, { y: -t, label: `−${t}°（沙盒）`, color: D.danger, dash: '6 3', width: 1.8 }, { y: 0, label: 'baseline', color: D.muted, dash: '2 3', width: 1 }];
    if (Math.abs(t - v01) > 1e-9) hLines.push({ y: v01, label: '+20°（V0.1）', color: D.muted, dash: '2 4', width: 1.2, left: true }, { y: -v01, label: '−20°（V0.1）', color: D.muted, dash: '2 4', width: 1.2, left: true });
    const node = cs.timeSeries({ title: `Δroll 與沙盒門檻 — ${e.label}`, desc: `Δroll = roll − baseline（${f1(base)}°）；紅色虛線＝沙盒門檻 ±${t}°；紅底＝觸發的警示段；黃底＝超標但未達 ${P.roll_min_duration_s} s 的短暫尖峰；垂直線＝警示起點。`, theme: 'dark', width, height: 280,
      series: [{ name: 'Δroll', color: D.roll, xs: inp.roll.t, ys, width: 1.4 }], yDomain: [-lim, lim], yLabel: 'Δroll（°）', xMax: Math.max(1, ...inp.roll.t.filter(Number.isFinite)),
      bands: [...strokesOf(e).map(s => ({ x0: s.action.start, x1: s.action.end, color: D.emg, opacity: 0.07 })), ...eps.map(x => ({ x0: x.t_from, x1: Math.max(x.t_to, x.t_from + 0.15), color: x.triggered ? D.danger : D.warn, opacity: x.triggered ? 0.32 : 0.25 }))],
      hLines, marks: eps.filter(x => x.triggered).map(x => ({ x: x.t_from, label: `${x.t_from.toFixed(1)} s`, color: D.danger })), note: 'Roll 為裝置相對角度；軸向未確認前不是人體後仰角度。' });
    return wrapSvg(node, 'sandbox-roll', `Δroll 與沙盒門檻（${e.label}）`);
  }
  function rmsFigure(e, res, width) {
    const inp = e.inputs, strokes = strokesOf(e);
    if (!inp.rms || !strokes.length) return h('p', { class: 'faint' }, '這次測量沒有可用的 RMS 或分段。');
    const step = (pick, col, name, w, filter = () => true) => { const xs = [], ys = []; res.strokes.forEach((s, i) => { const v = pick(s, i); if (v === null || v === undefined || !filter(s) || !s.rest) return; xs.push(s.rest.start, s.rest.end, NaN); ys.push(v, v, NaN); }); return { name, color: col, xs, ys, width: w }; };
    const act = { name: '動作 RMS 中位數', color: '#ffffff', xs: [], ys: [], width: 2 }; res.strokes.forEach(s => { if (s.emg_active_median === null) return; act.xs.push(s.action.start, s.action.end, NaN); act.ys.push(s.emg_active_median, s.emg_active_median, NaN); });
    const v01 = sb.evaluateSandbox(e.inputs, sb.V01_SANDBOX_PARAMS, { withV01: false });
    const series = [{ name: 'RMS', color: D.emg, xs: inp.rms.t, ys: inp.rms.v, width: 1 }, act, step(s => s.emg_rest_ref, D.pct[2], `沙盒 rest P${P.emg_rest_percentile}`, 2.6)];
    if (!res.is_v01) { const xs = [], ys = []; v01.strokes.forEach((s, i) => { const rest = strokes[i]?.rest; if (s.emg_rest_ref === null || !rest) return; xs.push(rest.start, rest.end, NaN); ys.push(s.emg_rest_ref, s.emg_rest_ref, NaN); }); series.push({ name: 'V0.1 rest P95', color: D.muted, xs, ys, width: 1.6 }); }
    const bands = strokes.flatMap((s, i) => [{ x0: s.action.start, x1: s.action.end, color: D.emg, opacity: 0.07 }, ...(s.rest ? [{ x0: s.rest.start, x1: s.rest.end, color: D.ok, opacity: 0.08 }] : []), ...(res.strokes[i]?.rest && s.rest ? [{ x0: res.strokes[i].rest.start, x1: res.strokes[i].rest.end, color: D.ok, opacity: 0.12 }] : [])]);
    const top = Math.max(5, ...res.strokes.map(s => s.emg_rest_ref ?? 0), ...inp.rms.v.filter(Number.isFinite)) * 1.05;
    const node = cs.timeSeries({ title: `EMG RMS 與沙盒休息參考 — ${e.label}`, desc: `橘底＝動作區段；綠底＝休息區段（較深＝排除轉場後實際使用的範圍）；白線＝動作 RMS 中位數；${res.emg.reference}。`, theme: 'dark', width, height: 280, series, bands, yDomain: [0, top], yLabel: 'RMS（ADC counts）', xMax: Math.max(1, ...inp.rms.t.filter(Number.isFinite)), note: '未刪除任何尖峰；RMS 單位為 ADC counts。' });
    return wrapSvg(node, 'sandbox-rms', `EMG RMS 與沙盒休息參考（${e.label}）`);
  }
  const compareTable = (rows, headers, { cap } = {}) => h('div', { class: 'table-wrap' }, h('table', { class: 'compact' }, cap ? h('caption', {}, cap) : null, h('thead', {}, h('tr', {}, ...headers.map(x => h('th', { scope: 'col' }, x)))), h('tbody', {}, ...rows.map(r => h('tr', { class: r.changed ? 'changed' : null }, ...r.cells.map((c, i) => (i === 0 ? h('th', { scope: 'row' }, c) : h('td', {}, c))))))));

  function singleView(e, width) {
    const res = sb.evaluateSandbox(e.inputs, P), b = res.v01;
    const eps = res.imu.episodes.filter(x => x.triggered);
    const rows = [
      { cells: ['IMU 警示段數', String(b.imu_alert_count), String(res.imu.alert_count), res.diff_vs_v01.imu_alert_count ? `${res.diff_vs_v01.imu_alert_count > 0 ? '+' : ''}${res.diff_vs_v01.imu_alert_count}` : '0'], changed: res.diff_vs_v01.imu_alert_count !== 0 },
      { cells: ['涉及的划船次數', String(b.counts.imu_alert_strokes), String(res.imu.strokes_involved), String(res.diff_vs_v01.imu_strokes_involved)], changed: res.diff_vs_v01.imu_strokes_involved !== 0 },
      { cells: ['警示總持續時間（s）', f1(b.imu_total_duration_s), f1(res.imu.total_duration_s), f1(res.imu.total_duration_s - b.imu_total_duration_s)], changed: Math.abs(res.imu.total_duration_s - b.imu_total_duration_s) > 1e-9 },
      { cells: ['EMG 差異不明顯（weak）次數', String(b.counts.emg_weak_strokes), String(res.emg.weak), String(res.diff_vs_v01.emg_weak)], changed: res.diff_vs_v01.emg_weak !== 0 },
      { cells: ['最終判定與 V0.1 不同的次數', '—', String(res.diff_vs_v01.changed_strokes.length), res.diff_vs_v01.changed_strokes.length ? `第 ${res.diff_vs_v01.changed_strokes.join('、')} 次` : '無'], changed: res.diff_vs_v01.changed_strokes.length > 0 }];
    const strokeRowsT = res.strokes.map((s, i) => { const v = b.strokes[i]; return { changed: s.final !== v.final, cells: [`第 ${s.index} 次`, `${IMU_ZH[v.imu_status]} → ${IMU_ZH[s.imu_status]}`, `${f1(s.imu_max_abs_delta)}°`, `${EMG_ZH[v.emg_status]} → ${EMG_ZH[s.emg_status]}`, `${f2(s.emg_active_median)} vs ${f2(s.emg_rest_ref)}`, `${FINAL_STATUS_ZH[v.final]} → ${FINAL_STATUS_ZH[s.final]}${s.final !== v.final ? ' ≠' : ''}`] }; });
    return h('div', { id: 'sb-single' },
      h('h3', {}, e.label, ' ', h('span', { class: `badge ${e.source === 'SYNTHETIC' ? 'synthetic' : 'real'}` }, e.source)),
      compareTable(rows, ['指標', 'V0.1（固定）', '實驗規則', '差異'], { cap: '實驗規則 vs V0.1（同一次測量）' }),
      h('figure', { class: 'chart' }, rollFigure(e, res, width), h('figcaption', {}, eps.length ? `實驗規則觸發的警示時間：${eps.map(x => `${x.t_from.toFixed(2)}–${x.t_to.toFixed(2)} s（${x.duration_s.toFixed(2)} s）`).join('、')}。` : '實驗規則下沒有觸發警示。', res.imu.transient_count ? ` 另有 ${res.imu.transient_count} 個超標但未達最短持續時間的短暫尖峰。` : '')),
      h('figure', { class: 'chart' }, rmsFigure(e, res, width), h('figcaption', {}, `休息參考：${res.emg.reference}；V0.1 為不排除轉場的 rest P95。`)),
      compareTable(strokeRowsT, ['划船', 'IMU（V0.1 → 實驗）', '最大 |Δroll|', 'EMG（V0.1 → 實驗）', '動作中位數 vs 休息參考', '最終判定（V0.1 → 實驗）'], { cap: '逐次判斷' }));
  }

  function allView(es, width) {
    const results = es.map(e => ({ e, res: sb.evaluateSandbox(e.inputs, P) }));
    const rows = results.map(({ e, res }) => ({ changed: !res.same_as_v01, cells: [e.label, `${res.v01.imu_alert_count}`, `${res.imu.alert_count}`, `${res.imu.strokes_involved}/${res.counts.strokes}`, `${res.v01.counts.emg_weak_strokes}/${res.counts.strokes}`, `${res.emg.weak}/${res.counts.strokes}`, res.diff_vs_v01.changed_strokes.length ? `第 ${res.diff_vs_v01.changed_strokes.join('、')} 次不同` : '相同'] }));
    const tot = results.reduce((a, { res }) => ({ v: a.v + res.v01.imu_alert_count, s: a.s + res.imu.alert_count, wv: a.wv + res.v01.counts.emg_weak_strokes, ws: a.ws + res.emg.weak, n: a.n + res.counts.strokes }), { v: 0, s: 0, wv: 0, ws: 0, n: 0 });
    rows.push({ cells: ['合計', String(tot.v), String(tot.s), '', `${tot.wv}/${tot.n}`, `${tot.ws}/${tot.n}`, ''] });
    // 全部測量：IMU 門檻×持續時間熱度圖（快取格點，不隨滑桿重算）
    const thr = sb.IMU_THRESHOLDS_DEG, dur = sb.IMU_MIN_DURATIONS_S, grids = es.map(e => grid(e.r));
    const cellsHM = thr.map(t => dur.map(d => { const cs_ = grids.map(g => g.cells.find(c => c.threshold_deg === t && c.min_duration_s === d)); const withAlert = cs_.filter(c => c.alert_count > 0).length; return { value: withAlert, label: `${withAlert}/${es.length}`, sub: `共 ${cs_.reduce((s, c) => s + c.alert_count, 0)} 段`, mark: t === 20 && d === 0.3, hl: t === P.roll_threshold_deg && d === P.roll_min_duration_s }; }));
    const hm = wrapSvg(cs.heatmap({ title: `IMU：有警示的測量數（共 ${es.length} 次）`, desc: '每格為在該門檻與最短持續時間下至少出現一段警示的測量數，與共計警示段數。僅描述敏感度，沒有獨立標準答案。', theme: 'dark', rowLabels: thr.map(t => `${t}°`), colLabels: dur.map(d => `${d} s`), rowTitle: '角度門檻', colTitle: '最短持續時間', cells: cellsHM, vmax: es.length,
      note: ['警示多寡不代表門檻好壞；沒有獨立標準答案時只描述敏感度。', '沙盒滑桿的參數若不在網格上，不會有虛線框（比較表仍會即時更新）。'] }), 'sandbox-heatmap', 'IMU 門檻敏感度熱度圖');
    // EMG：各百分位 weak 次數（目前選取的休息轉場排除）
    const t0 = sb.REST_TRIMS.find(t => t.head_s === P.rest_head_trim_s && t.tail_s === P.rest_tail_trim_s) ?? sb.REST_TRIMS[0];
    const emgT = es.map(e => ({ e, rows: sb.EMG_PERCENTILES.map(p => sb.evaluateSandbox(e.inputs, { emg_rest_percentile: p, rest_head_trim_s: P.rest_head_trim_s, rest_tail_trim_s: P.rest_tail_trim_s }, { withV01: false })) }));
    const emgRows = emgT.map(({ e, rows: rs }) => ({ cells: [e.label, ...rs.map(r => `${r.emg.weak}/${r.counts.strokes}`)] }));
    return h('div', { id: 'sb-all' },
      compareTable(rows, ['測量', 'V0.1 IMU 警示', '實驗 IMU 警示', '實驗涉及次數', 'V0.1 EMG weak', '實驗 EMG weak', '最終判定 vs V0.1'], { cap: `全部測量（${es.length} 次）：V0.1 vs 實驗規則` }),
      h('figure', { class: 'chart' }, hm, h('figcaption', {}, '熱度圖列出整個網格（10–30° × 0.1–1.0 s）；粗實線框為 V0.1，虛線框為目前沙盒參數（若在網格上）。')),
      compareTable(emgRows, ['測量', ...sb.EMG_PERCENTILES.map(p => `rest P${p}`)], { cap: `EMG weak 次數（動作 RMS 中位數未高於休息參考）：${t0.zh}` }),
      h('p', { class: 'faint small' }, '比例較低或較高都不代表門檻較好：沒有影片人工標註或其他獨立標準答案，這裡只比較「警示會出現幾次」。'));
  }

  function render() {
    const runs = getRuns();
    const changed = sb.changedFromV01(P), same = !changed.length;
    banner.replaceChildren(h('strong', {}, `${sb.SANDBOX_LABEL_ZH}　`), same ? '目前參數與 Warning Rules V0.1 相同，結果等同 V0.1。' : '此處的警示是以調整後的參數重新計算的實驗結果，不是 V0.1 的警示結果，也不是新的警示標準；V0.1 的結果固定並列顯示。',
      h('ul', { class: 'small' }, ...sb.SANDBOX_NOTES_ZH.slice(1, 3).map(t => h('li', {}, t))));
    banner.className = `notice ${same ? 'info' : 'warn'}`;
    status.textContent = same ? '目前參數 = V0.1（20°／0.3 s／rest P95／不排除轉場）。' : `已更改：${changed.map(k => ({ roll_threshold_deg: `角度門檻 ${P.roll_threshold_deg}°`, roll_min_duration_s: `最短持續 ${P.roll_min_duration_s} s`, emg_rest_percentile: `休息 P${P.emg_rest_percentile}`, rest_head_trim_s: `排除休息開頭 ${P.rest_head_trim_s} s`, rest_tail_trim_s: `排除休息結尾 ${P.rest_tail_trim_s} s` }[k])).join('、')}（V0.1：20°／0.3 s／P95／不排除）。`;
    status.dataset.v01 = same ? 'true' : 'false';
    reset.disabled = same;
    if (!runs.length) { result.replaceChildren(h('p', { class: 'faint' }, '載入測量後即可使用。')); return; }
    const width = Math.max(320, Math.round(result.clientWidth || host.clientWidth || 640));
    try {
      if (scope === 'single') { const r = cur(); result.replaceChildren(r ? singleView(entryOf(r), width) : h('p', { class: 'faint' }, '請先在上方選一次測量。')); }
      else result.replaceChildren(allView(runs.map(entryOf), width));
    } catch (err) { result.replaceChildren(h('p', { class: 'notice warn', role: 'alert' }, `沙盒計算失敗：${err.message}`)); }
  }
  onWidth(host, () => render());
  render();
  return { render, params: () => ({ ...P }), reset: () => reset.click() };
}
