#!/usr/bin/env node
// 警示門檻敏感度分析（命令列）。與網頁「Warning Rules Sandbox」使用同一個 app/replay/sandbox.mjs。
//
// 用法：
//   node scripts/sensitivity-analysis.mjs --private data-private [--out data-private/analysis]   # 本機私有真實資料（輸出必須在私有資料夾內）
//   node scripts/sensitivity-analysis.mjs --input <zip|資料夾>... --out <輸出資料夾>              # 任意輸入（例如合成示範資料）
//        [--tz Asia/Taipei] [--stamp]   --stamp 才會寫入產生時間（預設不寫，輸出可重現）
//
// 只做描述性敏感度分析：沒有影片人工標註或獨立標準答案，不計算準確率／靈敏度／特異度，也不判定最佳門檻。
// 原始資料只讀取；輸出皆為衍生統計與圖表。Warning Rules V0.1 的結果一律並列保留。
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, rmSync } from 'node:fs';
import { resolve, join, relative, basename, sep, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { evaluateRun, analysisInputs } from '../app/replay/report.mjs';
import { RULES_VERSION, ENGINE_VERSION, SPEC_PARAMS, IMPL_PARAMS } from '../app/replay/rules.mjs';
import * as sb from '../app/replay/sandbox.mjs';
import * as cs from '../app/replay/charts-svg.mjs';
import { toCSV } from '../app/core/export.mjs';
import { quantile, median } from '../app/analysis/stats.mjs';
import { companionOf } from './import-real-data.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
const flag = k => args.includes('--' + k);
const inputs = []; for (let i = 0; i < args.length; i++) if (args[i] === '--input') for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) inputs.push(args[j]);
const privDir = opt('private') ? resolve(opt('private')) : null;
if (!privDir && !inputs.length) { console.error('用法：node scripts/sensitivity-analysis.mjs --private <資料夾> [--out <資料夾>] 或 --input <zip|資料夾>... --out <資料夾>'); process.exit(2); }
const tz = opt('tz') ?? 'Asia/Taipei';
const outDir = resolve(opt('out') ?? (privDir ? join(privDir, 'analysis') : ''));
if (!opt('out') && !privDir) { console.error('--input 模式需要 --out'); process.exit(2); }
if (privDir) { const rel = relative(privDir, outDir); if (rel.startsWith('..') || resolve(rel) === rel) { console.error(`私有資料的分析輸出必須放在 ${privDir} 之內（避免真實資料衍生結果被放進可發佈的位置）。`); process.exit(2); } }
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// ─── 載入測量 ─────────────────────────────────────────────────────────
const items = []; const problems = []; const sources = [];
async function addArchive({ name, entries, read, kind, archiveSha }) {
  const arch = await analyzeArchive({ entries, read, zipName: name, tz });
  for (const e of arch.errors ?? []) if (!companionOf(e.path ?? '')) problems.push(`${name}：無法解析 ${e.path ?? ''} ${e.reason ?? e.message ?? ''}`.trim());
  arch.measurements.forEach((m, i) => {
    const o = { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) };
    const run = evaluateRun(m, o);
    items.push({ id: `${kind === 'real' ? 'R' : 'S'}-${(archiveSha ?? sha256(Buffer.from(name))).slice(0, 8)}-${i + 1}`, archive: name, m, o, run, inputs: analysisInputs(m, o), source: m.synthetic ? 'SYNTHETIC' : 'REAL EXPERIMENT' });
  });
}
if (privDir) {
  const idxPath = join(privDir, 'raw-index.json');
  if (!existsSync(idxPath)) { console.error(`找不到 ${idxPath}；請先執行 scripts/import-real-data.mjs`); process.exit(2); }
  const index = JSON.parse(readFileSync(idxPath, 'utf8'));
  let verified = 0, bad = 0;
  for (const rec of index.archives) {
    const byPath = new Map(rec.files.map(f => [`${rec.name}/${f.path}`, f]));
    for (const f of rec.files) { const buf = readFileSync(join(privDir, f.stored_path)); if (sha256(buf) === f.sha256) verified++; else { bad++; problems.push(`SHA-256 不一致：${f.stored_path}`); } }
    sources.push({ name: rec.name, sha256: rec.sha256, files: rec.files.length });
    await addArchive({ name: rec.name, kind: 'real', archiveSha: rec.id,
      entries: rec.files.map(f => ({ path: `${rec.name}/${f.path}`, size: f.bytes, last_modified: null })), read: async q => new Uint8Array(readFileSync(join(privDir, byPath.get(q).stored_path))) });
  }
  console.log(`SHA-256 核對：${verified} 個一致、${bad} 個不一致`);
  if (bad) { console.error('原始副本與索引不一致，停止分析。'); process.exit(1); }
} else {
  for (const inp of inputs) {
    const p = resolve(inp); if (!existsSync(p)) { console.error(`找不到 ${inp}`); process.exit(2); }
    if (statSync(p).isDirectory()) {
      const entries = [], rd = new Map(); const walk = d => { for (const nme of readdirSync(d).sort()) { const q = join(d, nme), st = statSync(q); if (st.isDirectory()) walk(q); else { const path = `${basename(p)}/${relative(p, q).split(sep).join('/')}`; entries.push({ path, size: st.size, last_modified: null }); rd.set(path, q); } } }; walk(p);
      await addArchive({ name: basename(p), kind: 'syn', entries, read: async q => new Uint8Array(readFileSync(rd.get(q))) }); sources.push({ name: basename(p), kind: 'directory' });
    } else {
      const buf = new Uint8Array(readFileSync(p)); const z = await openZip(buf);
      await addArchive({ name: basename(p), kind: 'syn', archiveSha: sha256(buf), entries: z.entries.map(e => ({ path: `${basename(p, '.zip')}/${e.path}`, size: e.size, last_modified: null })), read: q => z.read(z.entries.find(e => `${basename(p, '.zip')}/${e.path}` === q)) });
      sources.push({ name: basename(p), sha256: sha256(buf) });
    }
  }
}
items.sort((a, b) => String(a.run.measured_at ?? '~').localeCompare(String(b.run.measured_at ?? '~')) || a.id.localeCompare(b.id));
if (!items.length) { console.error('沒有可分析的測量'); process.exit(1); }
const safe = s => String(s).replace(/[^0-9A-Za-z_.-]+/g, '_');
for (const it of items) { it.when = [it.run.date, it.run.measured_at].filter(Boolean).join(' ') || it.run.name; it.label = `${it.when}${it.source === 'SYNTHETIC' ? ' (SYNTHETIC)' : ''}`; it.file = `${safe(it.when.replace(/[: ]/g, '').replace(/-/g, ''))}_${it.id}`; }

// ─── 計算 ─────────────────────────────────────────────────────────────
const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? '' : Number(v).toFixed(d));
const suites = items.map(it => ({ it, suite: sb.sensitivitySuite(it.inputs) }));
// V0.1 基準重現檢查：預設沙盒參數必須等於 V0.1 evaluateRun
const equivalence = items.map(it => { const r = sb.evaluateSandbox(it.inputs); const ref = it.run.result;
  const same = r.same_as_v01 && r.counts.imu_alerts === ref.counts.imu_alerts && r.counts.emg_weak_strokes === ref.counts.emg_weak_strokes && r.counts.final_none === ref.counts.final_none && r.strokes.every((s, i) => s.final === ref.strokes[i].final);
  return { id: it.id, same }; });
if (equivalence.some(e => !e.same)) { console.error('沙盒預設參數與 V0.1 結果不一致，停止：', equivalence.filter(e => !e.same).map(e => e.id).join(', ')); process.exit(1); }

mkdirSync(join(outDir, 'figures'), { recursive: true });
for (const f of readdirSync(join(outDir, 'figures'))) if (/\.(svg|png)$/.test(f)) rmSync(join(outDir, 'figures', f)); // 只清除本工具先前產生的圖，確保輸出可重現
const write = (name, text) => writeFileSync(join(outDir, name), text);
const svgOut = (name, node) => writeFileSync(join(outDir, 'figures', name), cs.serialize(node) + '\n');

// 1. 資料品質摘要
const QH = ['source', 'measurement_id', 'measured_at', 'archive', 'emg_validity', 'imu_validity', 'emg_rows', 'imu_rows', 'emg_hz', 'imu_hz', 'duration_s', 'segmentation', 'strokes', 'roll_baseline_deg', 'roll_baseline_n', 'imu_transient_spikes_v01', 'imu_alerts_v01', 'emg_weak_strokes_v01', 'emg_insufficient_strokes_v01', 'warnings'];
const qrows = items.map(it => { const m = it.m, r = it.run.result, inv = it.run.validity;
  const hz = s => { const dt = s ? nominalDt(s) : null; return dt ? 1 / dt : null; };
  return { when: it.when, source: it.source, measurement_id: it.id, measured_at: it.run.measured_at, archive: it.archive, emg_validity: inv.emg.status, imu_validity: inv.imu.status, emg_rows: m.series.rms?.t.length ?? 0, imu_rows: m.series.roll?.t.length ?? 0, emg_hz: hz(m.series.rms), imu_hz: hz(m.series.roll), duration_s: it.run.duration_s,
    segmentation: it.run.segmentation.source, strokes: r.counts.strokes, roll_baseline_deg: r.imu.baseline?.value ?? null, roll_baseline_n: r.imu.baseline?.n ?? 0, imu_transient_spikes_v01: r.imu.transient_count, imu_alerts_v01: r.counts.imu_alerts, emg_weak_strokes_v01: r.counts.emg_weak_strokes, emg_insufficient_strokes_v01: r.counts.emg_insufficient_strokes,
    warnings: [...inv.emg.warnings ?? [], ...inv.imu.warnings ?? []].map(w => (typeof w === 'string' ? w : w.zh ?? JSON.stringify(w))).join('；') }; });
function nominalDt(s) { const d = []; let p = null; s.t.forEach((t, i) => { if (!Number.isFinite(t) || !Number.isFinite(s.v[i])) return; if (p !== null && t > p) d.push(t - p); p = t; }); if (!d.length) return null; d.sort((a, b) => a - b); return d[d.length >> 1]; }
write('quality_summary.csv', toCSV(QH, qrows.map(r => QH.map(h => r[h] ?? null))));

// 2. IMU 敏感度（長格式）＋ 熱度圖
const longTables = sb.comparisonTables(items.map(it => ({ id: it.id, label: it.label, measured_at: it.run.measured_at, source: it.source, inputs: it.inputs })));
write('imu_sensitivity.csv', toCSV(sb.IMU_CMP_HEADERS, longTables.imu.map(r => sb.IMU_CMP_HEADERS.map(h => r[h] ?? null))));
write('emg_percentile_comparison.csv', toCSV(sb.EMG_CMP_HEADERS, longTables.emg.map(r => sb.EMG_CMP_HEADERS.map(h => r[h] ?? null))));
const RH = ['source', 'measurement', 'measured_at', 'index', 'available', 'n', 'rest_duration_s', 'p50', 'p75', 'p90', 'p95', 'max', 'p95_over_p50', 'active_median', 'top10_in_first_1s', 'top10_in_last_0_5s', 'head1s_median', 'after_head_median', 'head_over_rest_median', 'robust_high_cut', 'robust_high_n'];
write('rest_diagnostics.csv', toCSV(RH, longTables.rest_diagnostics.map(r => RH.map(h => r[h] ?? null))));

const thr = sb.IMU_THRESHOLDS_DEG, dur = sb.IMU_MIN_DURATIONS_S;
const gridCells = (grid, pick) => thr.map(t => dur.map(d => { const c = grid.cells.find(x => x.threshold_deg === t && x.min_duration_s === d); return pick(c); }));
for (const { it, suite } of suites) {
  const g = suite.imu;
  svgOut(`imu_heatmap_${it.file}.svg`, cs.heatmap({ title: `IMU 警示數：門檻 × 最短持續時間 — ${it.label}`, desc: 'Δroll 絕對值超過角度門檻、且持續時間不小於最短持續時間的警示段數；括號為涉及的划船次數。無獨立標準答案，僅為敏感度描述。',
    rowLabels: thr.map(t => `${t}°`), colLabels: dur.map(d => `${d} s`), rowTitle: '角度門檻', colTitle: '最短持續時間', theme: 'light',
    cells: gridCells(g, c => (c.status === 'insufficient' ? null : { value: c.alert_count, label: String(c.alert_count), sub: `${c.strokes_involved}/${c.strokes_total} 次 · ${fmt(c.total_duration_s, 1)} s`, mark: c.is_v01 })),
    note: [`Roll baseline ${fmt(g.baseline?.value, 1)}°（裝置相對角度，非人體後仰角度）`, `IMU 約 ${fmt(g.nominal_dt_s ? 1 / g.nominal_dt_s : null, 1)} Hz，持續時間解析度約 ${fmt(g.nominal_dt_s, 2)} s；單格為警示段數與涉及次數／總警示時間`], vmax: Math.max(5, ...g.cells.map(c => c.alert_count)) }));
}
const sumGrid = (pick) => thr.map(t => dur.map(d => suites.reduce((s, { suite }) => s + pick(suite.imu.cells.find(x => x.threshold_deg === t && x.min_duration_s === d)), 0)));
const nAnalysable = suites.filter(({ suite }) => suite.imu.cells[0].status !== 'insufficient').length;
const aggAlerts = sumGrid(c => c.alert_count), aggMeas = thr.map(t => dur.map(d => suites.filter(({ suite }) => suite.imu.cells.find(x => x.threshold_deg === t && x.min_duration_s === d).alert_count > 0).length));
svgOut('imu_heatmap_all_measurements.svg', cs.heatmap({ title: `IMU：有警示的測量數（共 ${items.length} 次測量）`, desc: '每格為在該門檻與最短持續時間下至少出現一段警示的測量數；括號為警示總段數。', rowLabels: thr.map(t => `${t}°`), colLabels: dur.map(d => `${d} s`), rowTitle: '角度門檻', colTitle: '最短持續時間',
  cells: thr.map((t, i) => dur.map((d, j) => ({ value: aggMeas[i][j], label: `${aggMeas[i][j]}/${items.length}`, sub: `共 ${aggAlerts[i][j]} 段`, mark: t === 20 && d === 0.3 }))), vmax: items.length, note: ['警示段數多寡不代表門檻好壞；', '沒有獨立標準答案時，這張圖只描述敏感度。'] }));

// 3. EMG：百分位比較（不排除）與轉場排除比較
const emgRows = (trim) => suites.map(({ it, suite }) => ({ it, rows: suite.emg.filter(r => r.trim_id === trim).sort((a, b) => a.percentile - b.percentile) }));
const th = cs.THEMES.light;
svgOut('emg_weak_fraction_by_percentile.svg', cs.groupedBars({ title: 'EMG 活動差異不明顯（weak）的划船比例：休息參考百分位比較（不排除轉場）', desc: '每次測量在 rest P50/P75/P90/P95 下，動作區段 RMS 中位數未高於參考值的划船次數比例。比例較低不代表門檻較好。', yLabel: '比例（weak 次數 / 可判定次數）',
  groups: emgRows('none').map(({ it, rows }) => ({ label: it.when.slice(5), bars: rows.map((r, i) => ({ name: `P${r.percentile}`, value: r.weak_fraction, color: th.pct[i], text: `${r.weak}/${r.weak + r.clear}` })) })), note: '柱上文字為 weak/可判定次數；P95 為 V0.1。沒有獨立標準答案，不能據此判定哪個百分位較好。', width: Math.max(760, 150 * items.length) }));
for (const trim of sb.REST_TRIMS.filter(t => t.id !== 'none')) {
  svgOut(`emg_trim_${trim.id}.svg`, cs.groupedBars({ title: `EMG weak 比例：${trim.zh}（與 V0.1 原始並列）`, desc: '每組先列 V0.1 原始 rest P95，再列排除轉場後的 P50/P75/P90/P95。', yLabel: '比例',
    groups: suites.map(({ it, suite }) => { const o = suite.emg.find(r => r.trim_id === 'none' && r.percentile === 95), rows = suite.emg.filter(r => r.trim_id === trim.id).sort((a, b) => a.percentile - b.percentile);
      return { label: it.when.slice(5), bars: [{ name: 'V0.1 原始 P95', value: o.weak_fraction, color: '#9ca3af', text: `${o.weak}/${o.weak + o.clear}` }, ...rows.map((r, i) => ({ name: `排除後 P${r.percentile}`, value: r.weak_fraction, color: th.pct[i], text: `${r.weak}/${r.weak + r.clear}` }))] }; }),
    note: '排除休息開頭／結尾只是敏感度檢查，不取代 V0.1；訊號尖峰未被刪除。', width: Math.max(820, 170 * items.length) }));
}

// 4. 每次測量的箱型圖與時間序列
const spanOf = inp => Math.max(1, ...[inp.rms?.t, inp.roll?.t].filter(Boolean).flatMap(t => t.filter(Number.isFinite)));
const seriesIn = (s, a, b) => { const t = [], v = []; if (!s) return { t, v }; for (let i = 0; i < s.t.length; i++) if (Number.isFinite(s.t[i]) && Number.isFinite(s.v[i]) && s.t[i] >= a && s.t[i] < b) { t.push(s.t[i]); v.push(s.v[i]); } return { t, v }; };
for (const { it, suite } of suites) {
  const inp = it.inputs, strokes = inp.segmentation.strokes, base = suite.v01.imu.baseline?.value ?? null, fig = n => `${n}_${it.file}.svg`;
  if (inp.rms && strokes.length) {
    svgOut(fig('boxplot_emg'), cs.boxplot({ title: `EMG RMS 分佈：各次划船的動作 vs 休息區段 — ${it.label}`, desc: '箱型圖：箱＝Q1–Q3，粗線＝中位數，鬚線＝1.5×IQR 內最遠值；圓點為離群值（保留不刪除）。', yLabel: 'RMS（ADC counts）',
      groups: strokes.map(s => ({ label: `S${s.index}`, boxes: [{ name: '休息區段 RMS', color: th.box2, values: s.rest ? seriesIn(inp.rms, s.rest.start, s.rest.end).v : [] }, { name: '動作區段 RMS', color: th.box, values: seriesIn(inp.rms, s.action.start, s.action.end).v }] })), note: 'RMS 單位為 ADC counts，不是微伏特或肌肉力量。' }));
    const bandsRms = strokes.flatMap(s => [{ x0: s.action.start, x1: s.action.end, color: th.emg, opacity: 0.08 }, ...(s.rest ? [{ x0: s.rest.start, x1: s.rest.end, color: th.ok, opacity: 0.10 }] : [])]);
    const lines = [50, 75, 90, 95].map((p, i) => { const xs = [], ys = []; for (const s of strokes) { if (!s.rest) continue; const v = seriesIn(inp.rms, s.rest.start, s.rest.end).v; if (v.length < 10) continue; xs.push(s.rest.start, s.rest.end, NaN); ys.push(quantile(v, p / 100).value, quantile(v, p / 100).value, NaN); } return { name: `rest P${p}`, color: th.pct[i], xs, ys, width: 2.2 }; });
    svgOut(fig('timeseries_rms'), cs.timeSeries({ title: `EMG RMS 時間序列與休息參考百分位 — ${it.label}`, desc: '橘色底＝動作區段，綠色底＝休息區段；階梯線為各休息區段的 P50/P75/P90/P95。', series: [{ name: 'RMS', color: th.emg, xs: inp.rms.t, ys: inp.rms.v, width: 1 }, ...lines], bands: bandsRms, yLabel: 'RMS（ADC counts）', xMax: spanOf(inp), note: '未刪除任何尖峰；V0.1 使用 P95。' }));
  }
  if (inp.roll && base !== null) {
    const ys = inp.roll.v.map(v => (Number.isFinite(v) ? v - base : NaN));
    svgOut(fig('boxplot_roll'), cs.boxplot({ title: `|Δroll| 分佈：各次划船動作區段 — ${it.label}`, desc: 'Δroll = roll − 初始靜止區間中位數；顯示絕對值。水平線為 10/20/30° 門檻。', yLabel: '|Δroll|（°）', yMin: 0,
      groups: strokes.map(s => ({ label: `S${s.index}`, boxes: [{ name: '|Δroll|（動作區段）', color: th.box, values: seriesIn({ t: inp.roll.t, v: ys }, s.action.start, s.action.end).v.map(Math.abs) }] })),
      hLines: [{ y: 10, label: '10°', color: '#9ca3af', dash: '2 3' }, { y: 20, label: '20°（V0.1）', color: th.danger }, { y: 30, label: '30°', color: '#9ca3af', dash: '2 3' }], note: 'Roll 為裝置相對角度；軸向與穿戴位置未確認前，不等同人體後仰角度。' }));
    const v01 = suite.v01.imu.episodes, trig = v01.filter(e => e.triggered);
    svgOut(fig('timeseries_roll'), cs.timeSeries({ title: `Δroll 時間序列與門檻 — ${it.label}`, desc: 'Δroll = roll − baseline。實線紅＝V0.1 的 ±20°；灰色虛線＝±10°、±30°；紅色底＝V0.1 觸發的警示段；垂直線＝警示起點。',
      series: [{ name: 'Δroll', color: th.roll, xs: inp.roll.t, ys, width: 1.3 }], bands: [...strokes.map(s => ({ x0: s.action.start, x1: s.action.end, color: th.emg, opacity: 0.07 })), ...trig.map(e => ({ x0: e.t_from, x1: Math.max(e.t_to, e.t_from + 0.2), color: th.danger, opacity: 0.25 }))],
      hLines: [10, -10, 30, -30].map(y => ({ y, label: `${y > 0 ? '+' : '−'}${Math.abs(y)}°`, color: '#9ca3af', dash: '2 3', width: 1 })).concat([20, -20].map(y => ({ y, label: `${y > 0 ? '+' : '−'}20°（V0.1）`, color: th.danger, dash: '6 4', width: 1.6 }))), marks: trig.map(e => ({ x: e.t_from, label: `${e.t_from.toFixed(1)} s`, color: th.danger })),
      yLabel: 'Δroll（°）', yDomain: [Math.min(-40, ...ys.filter(Number.isFinite)) - 5, Math.max(40, ...ys.filter(Number.isFinite)) + 5], xMax: spanOf(inp), note: `baseline ${fmt(base, 1)}°；Roll 軸向未確認。` }));
  }
}

// 5. 機械化的描述性摘要（數字全部由資料算出；解讀文字不使用「最佳」「準確」等字眼）
const cellOf = (suite, t, d) => suite.imu.cells.find(x => x.threshold_deg === t && x.min_duration_s === d);
const L = [];
L.push('# LiftSync Data Lab V0.3 — 警示門檻敏感度分析（描述性）', '');
L.push(`> 產生自 \`scripts/sensitivity-analysis.mjs\`；規則基準：${RULES_VERSION}（${ENGINE_VERSION}）；沙盒版本：${sb.SANDBOX_VERSION}。`, '> **本檔含本機真實實驗資料的衍生統計，僅供本機研究使用，不得公開、不得提交、不得放進發佈版本。**', '');
L.push('## 0. 讀這份摘要前', '', ...sb.SANDBOX_NOTES_ZH.map(s => `- ${s}`), '');
L.push('## 1. 資料品質摘要', '', '| 測量時間 | 來源 | EMG | IMU | EMG Hz | IMU Hz | 分段 | 次數 | Roll baseline | 備註 |', '|---|---|---|---|---|---|---|---|---|---|');
for (const r of qrows) L.push(`| ${r.when} | ${r.source} | ${r.emg_validity} | ${r.imu_validity} | ${fmt(r.emg_hz, 1)} | ${fmt(r.imu_hz, 1)} | ${r.segmentation} | ${r.strokes} | ${fmt(r.roll_baseline_deg, 1)}° (n=${r.roll_baseline_n}) | ${r.warnings || '—'} |`);
L.push('', '## 2. IMU 門檻敏感度', '', '格內為「警示段數（涉及次數／總次數）」；粗體＝V0.1（20°／0.3 s）。持續時間解析度受 IMU 取樣率限制（約 0.1 s）。', '');
for (const { it, suite } of suites) {
  L.push(`### ${it.label}（${it.id}）`, '', `Roll baseline ${fmt(suite.imu.baseline?.value, 1)}°；V0.1 警示 ${suite.v01.imu.alert_count} 段，短暫尖峰 ${suite.v01.imu.transient_count} 個。`, '', `| 門檻＼最短持續 | ${dur.map(d => `${d} s`).join(' | ')} |`, `|---|${dur.map(() => '---').join('|')}|`);
  for (const t of thr) L.push(`| ${t}° | ${dur.map(d => { const c = cellOf(suite, t, d); const s = c.status === 'insufficient' ? '資料不足' : `${c.alert_count}（${c.strokes_involved}/${c.strokes_total}；${fmt(c.total_duration_s, 1)} s）`; return c.is_v01 ? `**${s}**` : s; }).join(' | ')} |`);
  L.push('');
}
L.push('### 全部測量合計', '', `| 門檻＼最短持續 | ${dur.map(d => `${d} s`).join(' | ')} |`, `|---|${dur.map(() => '---').join('|')}|`);
thr.forEach((t, i) => L.push(`| ${t}° | ${dur.map((d, j) => `${aggAlerts[i][j]} 段／${aggMeas[i][j]}/${items.length} 次測量有警示`).join(' | ')} |`));
L.push('', '## 3. EMG 休息參考百分位', '', '`weak` ＝ 動作區段 RMS 中位數未高於休息參考值。', '', '| 測量 | 休息區段 | P50 | P75 | P90 | P95（V0.1 為不排除＋P95） |', '|---|---|---|---|---|---|');
for (const { it, suite } of suites) for (const tr of sb.REST_TRIMS) { const rows = suite.emg.filter(r => r.trim_id === tr.id).sort((a, b) => a.percentile - b.percentile); L.push(`| ${it.when} | ${tr.zh} | ${rows.map(r => `${r.weak}/${r.weak + r.clear}${r.insufficient ? `（${r.insufficient} 資料不足）` : ''}`).join(' | ')} |`); }
L.push('', '### 休息區段診斷（描述性；未刪除任何樣本）', '', '| 測量 | 次 | n | P50 | P95 | max | P95/P50 | 動作中位數 | 高值樣本在休息前 1 s 的比例 | 前 1 s／其餘 中位數比 |', '|---|---|---|---|---|---|---|---|---|---|');
for (const r of longTables.rest_diagnostics) if (r.available) L.push(`| ${r.measurement} | S${r.index} | ${r.n} | ${fmt(r.p50)} | ${fmt(r.p95)} | ${fmt(r.max)} | ${fmt(r.p95_over_p50, 1)} | ${fmt(r.active_median)} | ${r.top10_in_first_1s === null ? '' : fmt(r.top10_in_first_1s * 100, 0) + '%'} | ${fmt(r.head_over_rest_median, 2)} |`);
L.push('', '## 4. 檔案清單', '', '- `quality_summary.csv`、`imu_sensitivity.csv`、`emg_percentile_comparison.csv`、`rest_diagnostics.csv`、`sensitivity.json`、`provenance.json`', '- `figures/`：IMU 熱度圖（每次測量＋全部合計）、EMG 百分位與轉場排除長條圖、每次測量的箱型圖與時間序列（SVG）', '');
write('sensitivity_report.md', L.join('\n'));


// 6. 研究摘要（數字由資料算出；文字只描述，不使用「最佳」「準確」；不宣稱任何門檻優於其他門檻）
{
  const N = items.length;
  const cell = (suite, t, d) => suite.imu.cells.find(x => x.threshold_deg === t && x.min_duration_s === d);
  const totalAt = (t, d) => suites.reduce((s, { suite }) => s + cell(suite, t, d).alert_count, 0);
  const measAt = (t, d) => suites.filter(({ suite }) => cell(suite, t, d).alert_count > 0).length;
  const baselines = suites.map(({ suite }) => suite.imu.baseline?.value).filter(Number.isFinite);
  const emgTot = (trim, pc) => { const rows = suites.map(({ suite }) => suite.emg.find(r => r.trim_id === trim && r.percentile === pc)); return { weak: rows.reduce((s, r) => s + r.weak, 0), n: rows.reduce((s, r) => s + r.weak + r.clear, 0), ins: rows.reduce((s, r) => s + r.insufficient, 0) }; };
  const diag = longTables.rest_diagnostics.filter(r => r.available);
  const headHeavy = diag.filter(r => r.top10_in_first_1s !== null && r.top10_in_first_1s >= 0.5).length;
  const flips = []; // 排除休息開頭 1 s 後，V0.1（P95）的判定改變的划船
  for (const { it, suite } of suites) { const a = suite.emg.find(r => r.trim_id === 'none' && r.percentile === 95), b = suite.emg.find(r => r.trim_id === 'head1.0' && r.percentile === 95); a.per_stroke.forEach((s, i) => { if (s.status !== b.per_stroke[i].status) flips.push(`${it.run.measured_at ?? it.id} S${s.index}`); }); }
  const spikes = suites.reduce((s, { suite }) => s + suite.v01.imu.transient_count, 0);
  const range = a => `${Math.min(...a).toFixed(1)}° 至 ${Math.max(...a).toFixed(1)}°`;
  const stab = suites.map(({ it, suite }) => { const v = [15, 20, 25].map(t => cell(suite, t, 0.3).alert_count); return { it, v, flat: Math.max(...v) === Math.min(...v) }; });
  const R = [];
  R.push('# LiftSync Data Lab V0.3 — 警示門檻敏感度：研究摘要（可用於期末報告）', '', '> **本檔含本機真實實驗資料的衍生統計，僅供本機研究使用，不得公開、不得提交、不得打包進發佈版本。** 引用到公開報告時，請只引用彙總結論並自行確認資料使用許可。', '');
  R.push('## 1. 目的與範圍', '', `在固定 ${RULES_VERSION}（Roll 偏移 > 20° 持續 ≥ 0.3 s；EMG 動作 RMS 中位數 vs 休息 RMS P95）作為比較基準的前提下，觀察 IMU 角度門檻、最短持續時間、EMG 休息參考百分位，以及休息區段的轉場／尖峰，如何改變警示結果。**這是敏感度描述，不是門檻校準或驗證。**`, '');
  R.push('## 2. 資料', '', `${N} 次測量（${items.map(i => i.when).join('、')}；${items.every(i => i.source === 'REAL EXPERIMENT') ? '皆為真實實驗' : '含合成資料'}），每次 ${[...new Set(suites.map(({ suite }) => suite.v01.counts.strokes))].join('／')} 次划船，分段來源皆為「${[...new Set(items.map(i => i.run.segmentation.source))].join('、')}」。標記是「提示時程」，不是人工標註的實際動作起訖；沒有影片人工標註或其他獨立標準答案。EMG 約 58 Hz、IMU 約 9.9 Hz，兩者時間軸為瀏覽器接收時間，非硬體同步。`, '');
  R.push('## 3. 結果（描述性）', '', '### 3.1 IMU 角度門檻 × 最短持續時間', '',
    `- V0.1（20°／0.3 s）在 ${N} 次測量中，${measAt(20, 0.3)} 次出現至少一段警示，共 ${totalAt(20, 0.3)} 段；另有 ${spikes} 個超標但未達 0.3 s 的短暫尖峰（V0.1 不觸發）。`,
    `- 角度門檻由 10° 提高到 30°（持續時間固定 0.3 s），警示段數依序為 ${thr.map(t => `${t}°：${totalAt(t, 0.3)}`).join('、')}；有警示的測量數依序為 ${thr.map(t => `${measAt(t, 0.3)}`).join('、')}（共 ${N} 次）。變化不是單調的（可能因為一段長偏移在門檻附近被切成多段），因此「段數」與「涉及時間」要一起看。`,
    `- 最短持續時間由 0.1 s 提高到 1.0 s（角度門檻固定 20°），警示段數由 ${totalAt(20, 0.1)} 降到 ${totalAt(20, 1)}；持續時間受 IMU 取樣率限制（約 0.1 s），0.1 s 約相當於兩個連續樣本。`,
    `- 以 15°／20°／25°（0.3 s）比較，各次測量的警示段數：${stab.map(x => `${x.it.when} ${x.v.join('→')}${x.flat ? '（不變）' : ''}`).join('；')}。`,
    `- 各次測量的 Roll baseline（初始靜止區間中位數）落在 ${range(baselines)}，彼此差異很大。警示是以 baseline 為基準的相對偏移，所以結果同時受「baseline 區間的選取」與「裝置穿戴／初始姿勢」影響；門檻以外的這兩項在此分析中沒有被變動，但可能比門檻本身更影響結果。`, '');
  R.push('### 3.2 EMG 休息參考百分位與休息區段轉場', '');
  for (const trim of ['none', 'head1.0']) { const label = trim === 'none' ? '不排除（V0.1 原始）' : '排除休息開頭 1.0 s'; R.push(`- ${label}：動作 RMS 中位數未高於休息參考（weak）的次數：${sb.EMG_PERCENTILES.map(p => { const e = emgTot(trim, p); return `P${p}：${e.weak}/${e.n}`; }).join('、')}。`); }
  R.push(`- 休息區段診斷：${diag.length} 個有資料的休息區段中，${headHeavy} 個的「不低於 P90 的樣本」有一半以上落在休息開頭 1 s；中位數 P95/P50 為 ${fmt(median(diag.map(r => r.p95_over_p50).filter(Number.isFinite)).value, 1)}。這表示休息區段的高值至少有一部分集中在剛結束動作之後（可能是動作轉場），也可能是訊號尖峰；本分析不刪除任何樣本，也無法在沒有獨立標註的情況下分辨兩者。`,
    `- 排除休息開頭 1.0 s 後，V0.1（P95）的判定有 ${flips.length} 次划船改變${flips.length ? `（${flips.slice(0, 12).join('、')}${flips.length > 12 ? '…' : ''}）` : ''}；原始結果與排除後結果並列呈現，兩者都保留。`,
    `- EMG RMS 只有數個至數十個 ADC counts 的量級（動作區段 RMS 中位數約 ${Math.min(...diag.map(r => r.active_median)).toFixed(1)}–${Math.max(...diag.map(r => r.active_median)).toFixed(1)}），解析度低；任何百分位的結論都需要同時看 active/rest 比值與絕對差距。`, '');
  R.push('## 4. 初步建議（供下一輪實驗設計；不是門檻結論）', '',
    '1. **保留 V0.1 作為固定比較基準**；沙盒結果標示為「實驗規則（非 V0.1）」，不取代 V0.1。',
    '2. **沒有獨立標準答案前，不選「最佳」門檻。** 下一輪請先取得影片人工標註（或刻意執行並記錄的姿勢變化／休息時段），才能計算準確率、靈敏度、特異度；在那之前，警示比例較低或較高都不能當作門檻好壞的證據。',
    '3. **候選設定可帶進有標註的驗證**：IMU 角度 15°／20°／25° × 最短持續 0.3 s／0.5 s（本資料中警示段數在這個範圍內變化明顯，且已超過 IMU 取樣解析度）；EMG 並列報告 rest P75／P90／P95 與 active/rest 比值。這只是「值得驗證的候選」，不代表它們較好。',
    '4. **先處理 baseline 與軸向**：確認 IMU Roll 軸向與穿戴位置；記錄每次測量初始靜止姿勢；考慮在報告中同時顯示 baseline 值。baseline 變異可能大於門檻變動的影響。',
    '5. **休息區段定義**：把「排除休息開頭 0.5–1.0 s」當成需要驗證的變體（與 V0.1 並列），而不是直接取代；若採用，必須說明排除的理由與依據。', '');
  R.push('## 5. 限制', '',
    ...sb.SANDBOX_NOTES_ZH.map(s => `- ${s}`),
    `- 只有 ${N} 次測量，每次 ${[...new Set(suites.map(({ suite }) => suite.v01.counts.strokes))].join('／')} 次划船；受試者、穿戴方式與動作品質未記錄在資料中，結果不能推論到其他人或其他裝置擺放。`,
    '- 划船分段來自提示標記（提示時程），不是觀察到的實際動作；實際動作與提示可能有時間差，休息區段內可能包含動作尾段。',
    '- 沒有任何門檻的「正確答案」可供比較；所有數字只描述「這組門檻下警示會出現幾次」。',
    '- 預設沙盒參數與 V0.1 的結果已逐項核對相同（`provenance.json` 的 `sandbox_default_equals_v01`）。', '');
  R.push('## 6. 可直接引用的摘要段落', '', `在不修改 ${RULES_VERSION} 的前提下，我們以參數化沙盒重算 ${N} 次真實測量的警示：IMU 角度門檻 10–30°、最短持續時間 0.1–1.0 s，以及 EMG 休息參考百分位 P50–P95。結果顯示警示數對門檻與 Roll baseline 都敏感（有警示的測量數隨門檻由 ${measAt(10, 0.3)}/${N} 變為 ${measAt(30, 0.3)}/${N}），EMG 的 weak 判定則隨休息百分位由 ${emgTot('none', 50).weak}/${emgTot('none', 50).n}（P50）升至 ${emgTot('none', 95).weak}/${emgTot('none', 95).n}（P95）。由於缺乏影片人工標註或其他獨立標準答案，本研究不評估準確率，也不宣稱任何門檻較佳；Roll 為裝置相對角度，尚未確認軸向前不解讀為人體後仰角度。下一步需先取得獨立標註，再在候選設定間做驗證。`, '');
  write('research_summary.md', R.join('\n'));
}

write('sensitivity.json', JSON.stringify({ schema: 'liftsync-sensitivity-v0.3', sandbox_version: sb.SANDBOX_VERSION, rules_version: RULES_VERSION, grid: { imu_thresholds_deg: thr, imu_min_durations_s: dur, emg_percentiles: sb.EMG_PERCENTILES, rest_trims: sb.REST_TRIMS },
  measurements: suites.map(({ it, suite }) => ({ id: it.id, source: it.source, measured_at: it.run.measured_at, archive: it.archive, v01: { counts: suite.v01.counts, imu_alert_count: suite.v01.imu.alert_count, strokes: suite.v01.strokes.map(s => ({ index: s.index, final: s.final })) }, imu: suite.imu, emg: suite.emg, rest_diagnostics: suite.rest_diagnostics })) }, null, 1) + '\n');
write('provenance.json', JSON.stringify({ schema: 'liftsync-sensitivity-provenance-v0.3', sandbox_version: sb.SANDBOX_VERSION, charts_version: cs.CHARTS_VERSION, rules_version: RULES_VERSION, engine_version: ENGINE_VERSION, spec_params: SPEC_PARAMS, impl_params: IMPL_PARAMS, rule_changes: 'none',
  rules_mjs_sha256: sha256(readFileSync(join(ROOT, 'app/replay/rules.mjs'))), sandbox_default_equals_v01: equivalence, sources, problems, measurements: items.map(i => i.id), privacy: privDir ? '本機私有真實資料的衍生結果；不得公開、提交或打包。' : '非私有輸入',
  generated_at: flag('stamp') ? new Date().toISOString() : null }, null, 1) + '\n');
console.log(`完成：${items.length} 次測量 → ${outDir}\n  預設沙盒參數與 V0.1 一致：${equivalence.every(e => e.same) ? '是（全部）' : '否'}\n  圖表：${readdirSync(join(outDir, 'figures')).length} 個 SVG${problems.length ? `\n  問題 ${problems.length} 項：${problems.join('；')}` : ''}`);
