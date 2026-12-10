#!/usr/bin/env node
// 驗證頁（V0.3.1）的數值 ↔ 先前 CLI（sensitivity-analysis／report）結果的一致性檢查。
// 做法：用「驗證頁用的同一組模組」（app/validation/*）直接讀 ZIP，與 data-private/analysis 與 data-private/report 內已產生的 CSV 逐格比對。
// 用法：node scripts/check-validation-consistency.mjs --private data-private --zip <zip>...  [--out data-private/analysis/validation_crosscheck.md]
// 隱私：只在本機執行；報告只寫在私有資料夾內（拒絕寫到其外）；標準輸出只列「比對格數／不一致格數」，不列任何實驗數值。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, relative, join } from 'node:path';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import * as M from '../app/validation/metrics.mjs';
import * as sb from '../app/replay/sandbox.mjs';
import { parseCsvLine, splitLines } from '../app/validation/trace.mjs';

const a = process.argv.slice(2);
const opt = k => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : null; };
const priv = resolve(opt('private') ?? 'data-private');
const zips = []; for (let i = 0; i < a.length; i++) if (a[i] === '--zip') { for (let j = i + 1; j < a.length && !a[j].startsWith('--'); j++) zips.push(resolve(a[j])); }
const out = resolve(opt('out') ?? join(priv, 'analysis/validation_crosscheck.md'));
const rel = relative(priv, out); if (rel.startsWith('..')) { console.error('報告必須寫在私有資料夾內。'); process.exit(2); }
if (!zips.length) { console.error('需要 --zip <檔案>…'); process.exit(2); }
const csv = p => { const l = splitLines(readFileSync(p, 'utf8')).filter(x => x !== ''); const h = parseCsvLine(l[0]); return l.slice(1).map(r => Object.fromEntries(parseCsvLine(r).map((v, i) => [h[i], v]))); };
const need = f => { const p = join(priv, f); if (!existsSync(p)) { console.error(`找不到 ${p}`); process.exit(2); } return p; };
const imuCli = csv(need('analysis/imu_sensitivity.csv')), emgCli = csv(need('analysis/emg_percentile_comparison.csv')), strokesCli = csv(need('report/strokes.csv')), runsCli = csv(need('report/runs.csv'));

const entries = [];
for (const zp of zips) {
  const z = await openZip(new Uint8Array(readFileSync(zp)));
  const name = zp.split('/').pop();
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: `${name}/${e.path}`, size: e.size })), read: p => z.read(z.entries.find(e => `${name}/${e.path}` === p)), zipName: name });
  for (const m of arch.measurements) entries.push(M.makeEntry({ id: `${name}:${m.id}`, m, opts: { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) }, source: m.synthetic ? 'SYNTHETIC' : 'REAL EXPERIMENT' }));
}
const lines = []; let total = 0, bad = 0;
const near = (x, y, tol) => (x === null || x === '' || y === null ? x === y || (x === '' && y === null) : Math.abs(Number(x) - y) <= tol);
const cmp = (exp, field, cliVal, webVal, tol, ctx) => { total++; const okv = (cliVal === '' || cliVal === undefined) ? (webVal === null || webVal === undefined) : (webVal !== null && webVal !== undefined && Math.abs(Number(cliVal) - webVal) <= tol); if (!okv) { bad++; lines.push(`- ✗ ${exp} ${ctx} ${field}: CLI=${cliVal} 網頁=${webVal}`); } };
const label = e => e.label;
const matched = new Set();
for (const e of entries) {
  const imuRows = imuCli.filter(r => r.measurement === label(e)), emgRows = emgCli.filter(r => r.measurement === label(e));
  if (!imuRows.length) { lines.push(`- ⚠ ${label(e)}：CLI 結果中沒有這次測量（略過）`); continue; }
  matched.add(label(e));
  for (const r of imuRows) {
    const iv = M.imuValidation(e, { roll_threshold_deg: Number(r.threshold_deg), roll_min_duration_s: Number(r.min_duration_s) });
    const ctx = `${r.threshold_deg}°/${r.min_duration_s}s`;
    // 注意：CLI 網格含 10–30°／0.1–1.0 s，都在頁面範圍內
    total++; if (r.status !== iv.status) { bad++; lines.push(`- ✗ ${label(e)} ${ctx} status: CLI=${r.status} 網頁=${iv.status}`); }
    cmp(label(e), 'alert_count', r.alert_count, iv.alert_count, 0, ctx); cmp(label(e), 'transient_count', r.transient_count, iv.transient_count, 0, ctx);
    cmp(label(e), 'total_alert_duration_s', r.total_alert_duration_s, iv.alert_time_s, 0.0006, ctx); cmp(label(e), 'longest_alert_s', r.longest_alert_s, iv.longest_s, 0.0006, ctx);
    cmp(label(e), 'strokes_involved', r.strokes_involved, iv.strokes_involved, 0, ctx); cmp(label(e), 'strokes_total', r.strokes_total, iv.strokes_total, 0, ctx);
    const frac = iv.exceed_in_action.n_valid ? iv.exceed_in_action.n_exceed / iv.exceed_in_action.n_valid : null;
    cmp(label(e), 'exceed_fraction_in_action', r.exceed_fraction_in_action, frac, 0.00006, ctx);
    cmp(label(e), 'roll_baseline_deg', r.roll_baseline_deg, iv.baseline?.status === 'ok' ? iv.baseline.value : null, 0.00006, ctx);
  }
  for (const r of emgRows) {
    const t = sb.REST_TRIMS.find(x => x.id === r.rest_trim); const ev = M.emgValidation(e, { emg_rest_percentile: Number(r.percentile), rest_head_trim_s: t.head_s, rest_tail_trim_s: t.tail_s });
    const ctx = `${r.rest_trim}/P${r.percentile}`;
    cmp(label(e), 'weak', r.weak, ev.counts.weak, 0, ctx); cmp(label(e), 'clear', r.clear, ev.counts.clear, 0, ctx); cmp(label(e), 'insufficient', r.insufficient, ev.counts.insufficient, 0, ctx); cmp(label(e), 'strokes_total', r.strokes_total, ev.counts.strokes, 0, ctx);
  }
  // 逐次（V0.2 report）：EMG 動作中位數、休息 P95、IMU 最大 |Δ|
  const sr = strokesCli.filter(r => `${r.date} ${r.measured_at}` === label(e));
  const iv0 = M.imuValidation(e, M.V01), ev0 = M.emgValidation(e, M.V01);
  for (const r of sr) {
    const k = Number(r.stroke) - 1, ctx = `stroke ${r.stroke}`;
    cmp(label(e), 'emg_active_median', r.emg_active_median, ev0.strokes[k]?.rms.active_median ?? null, 1e-9, ctx);
    cmp(label(e), 'emg_rest_p95', r.emg_rest_p95, ev0.strokes[k]?.rms.rest_ref_value ?? null, 1e-9, ctx);
    cmp(label(e), 'imu_max_abs_delta_deg', r.imu_max_abs_delta_deg, iv0.per_stroke[k]?.max_abs_delta ?? null, 1e-9, ctx);
    cmp(label(e), 'imu_peak_delta_deg', r.imu_peak_delta_deg, iv0.per_stroke[k]?.peak_signed ?? null, 1e-9, ctx);
    total++; if (r.imu_status !== iv0.per_stroke[k]?.status) { bad++; lines.push(`- ✗ ${label(e)} ${ctx} imu_status: CLI=${r.imu_status} 網頁=${iv0.per_stroke[k]?.status}`); }
    total++; if (r.emg_status !== ev0.strokes[k]?.status) { bad++; lines.push(`- ✗ ${label(e)} ${ctx} emg_status: CLI=${r.emg_status} 網頁=${ev0.strokes[k]?.status}`); }
  }
  const rr = runsCli.find(r => `${r.date} ${r.measured_at}` === label(e));
  if (rr) { const ctx = 'V0.1 run'; cmp(label(e), 'imu_alert_count', rr.imu_alert_count, iv0.alert_count, 0, ctx); cmp(label(e), 'imu_transient_spikes', rr.imu_transient_spikes, iv0.transient_count, 0, ctx); cmp(label(e), 'emg_weak_strokes', rr.emg_weak_strokes, ev0.counts.weak, 0, ctx); cmp(label(e), 'emg_insufficient_strokes', rr.emg_insufficient_strokes, ev0.counts.insufficient, 0, ctx); }
}
const missing = entries.filter(e => !matched.has(label(e))).length;
const md = [`# 驗證頁 ↔ CLI 一致性檢查（私有，勿發佈）`, '', `- 測量數：${entries.length}（CLI 有對應結果：${matched.size}）`, `- 比對格數：${total}`, `- 不一致：${bad}`, '', ...(lines.length ? lines : ['（沒有不一致）']), ''].join('\n');
writeFileSync(out, md);
console.log(`測量 ${entries.length} 次（對應到 CLI 結果 ${matched.size} 次）；比對 ${total} 格；不一致 ${bad} 格。報告：${relative(process.cwd(), out)}（私有）`);
process.exit(bad || missing ? 1 : 0);
