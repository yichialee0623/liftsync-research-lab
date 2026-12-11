#!/usr/bin/env node
// 去識別化展示資料 ↔ 原始資料／先前 CLI 回測 的一致性檢查（V0.4.1）。只在本機執行。
//   node scripts/check-real-demo.mjs [--private data-private] [--candidate data-private/public-candidate/real-demo]
//                                    [--report data-private/public-candidate/_review/consistency.md]
// 做法：
//   A. 展示 ZIP 的 SHA-256／大小與 catalog 相符；ZIP 內檔案再跑一次白名單稽核；
//   B. 以「網頁使用的同一組模組」讀展示 ZIP 與原始資料夾（data-private/raw），逐項比較：EMG RMS／IMU Roll／Pitch 序列、
//      分段、基線、每次動作的 EMG／IMU 判定與數值、警示清單（種類、時間、次序、說明）、資料品質項目；
//   C. 與先前 CLI 回測輸出（data-private/report/runs.csv、strokes.csv）逐欄比對（路徑／檔名類欄位除外）。
// 標準輸出只列「比對格數／不一致格數」，不列實驗數值。報告寫在私有資料夾內。
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { runRow, strokeRows } from '../app/replay/report.mjs';
import { SPEC_PARAMS, RULES_VERSION } from '../app/replay/rules.mjs';
import { prepareRun } from '../app/results/model.mjs';
import { auditDemoFiles } from './lib/real-demo.mjs';
import { parseCsvLine, splitLines } from '../app/validation/trace.mjs';

const a = process.argv.slice(2);
const opt = (k, d = null) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : d; };
const priv = resolve(opt('private', 'data-private'));
const cand = resolve(opt('candidate', join(priv, 'public-candidate/real-demo')));
const reportPath = resolve(opt('report', join(priv, 'public-candidate/_review/consistency.md')));
if (relative(priv, reportPath).startsWith('..')) { console.error('報告必須寫在私有資料夾內。'); process.exit(2); }
const sha = b => createHash('sha256').update(b).digest('hex');
const need = p => { if (!existsSync(p)) { console.error(`找不到 ${p}`); process.exit(2); } return p; };
const csv = p => { const l = splitLines(readFileSync(need(p), 'utf8')).filter(x => x !== ''); const h = parseCsvLine(l[0]); return l.slice(1).map(r => Object.fromEntries(parseCsvLine(r).map((v, i) => [h[i], v]))); };

const catalog = JSON.parse(readFileSync(need(join(cand, 'catalog.json')), 'utf8'));
const priCat = JSON.parse(readFileSync(need(join(priv, 'replay-catalog.json')), 'utf8'));
const runsCli = csv(join(priv, 'report/runs.csv')), strokesCli = csv(join(priv, 'report/strokes.csv'));
const prov = JSON.parse(readFileSync(need(join(priv, 'provenance.json')), 'utf8'));

let total = 0, bad = 0; const lines = [];
const note = s => lines.push(s);
const eq = (what, x, y) => { total++; if (JSON.stringify(x) !== JSON.stringify(y)) { bad++; note(`- ✗ ${what}`); } };
const same = (what, ok) => { total++; if (!ok) { bad++; note(`- ✗ ${what}`); } };
const csvVal = (cv, v) => { if (v === null || v === undefined) return cv === '' || cv === undefined; if (cv === '' || cv === undefined) return false; const n = Number(cv); if (typeof v === 'number' && Number.isFinite(n)) return Math.abs(n - v) <= 1e-9 * Math.max(1, Math.abs(v)); return String(v) === cv; };

// 規則版本與規格參數必須與先前回測相同（不調整任何門檻）
eq('Warning Rules 版本', RULES_VERSION, prov.rules_version);
eq('規格參數（Roll 20°／0.3 s／rms_adc／P95）', { ...SPEC_PARAMS }, prov.spec_params);

const origRuns = new Map(); // 以日期＋分鐘配對原始測量
for (const m of priCat.measurements.filter(x => x.kind === 'REAL EXPERIMENT')) {
  const name = m.archive.name, dir = join(priv, 'raw', m.archive.id);
  const files = readdirSync(dir);
  const arch = await analyzeArchive({ entries: files.map(f => ({ path: `${name}/${f}`, size: readFileSync(join(dir, f)).length })), read: async p => new Uint8Array(readFileSync(join(dir, p.slice(name.length + 1)))), zipName: name });
  origRuns.set(`${m.date} ${String(m.measured_at).slice(0, 5)}`, { m: arch.measurements[0], name });
}
const roleOpts = { templateStartS: 0, roleMap: suggestRoleMap(null) };
const sigOf = pr => ({
  segmentation: pr.run.segmentation.source,
  strokes: pr.strokes.map(s => ({ i: s.index, start: s.start, end: s.end, rest: s.rest, final: s.final, state: s.state, emg: s.emg, imu: s.imu })),
  alerts: pr.alerts.map(x => ({ kind: x.kind, t: x.t, t_end: x.t_end, stroke: x.stroke, detail_zh: x.detail_zh })),
  baseline: pr.run.result.imu.baseline, counts: pr.run.result.counts, imu_alert_count: pr.run.result.imu.alert_count, transient: pr.run.result.imu.transient_count,
  quality: pr.quality.items.map(i => [i.id, i.level]), quality_level: pr.quality.level, summary: pr.summary.state.id ?? pr.summary.state.zh,
});

for (const e of catalog.measurements) {
  const tag = `${e.id}（${e.label}）`;
  const zipBytes = new Uint8Array(readFileSync(need(join(cand, e.file))));
  same(`${tag}：ZIP SHA-256／大小與 catalog 相同`, sha(zipBytes) === e.sha256 && zipBytes.length === e.bytes);
  const z = await openZip(zipBytes);
  const files = []; for (const en of z.entries) files.push({ path: en.path, data: await z.read(en) });
  const au = auditDemoFiles(files); same(`${tag}：白名單稽核通過`, au.ok); au.problems.forEach(p => note(`  - ${p.file}：${p.problem}`));
  const arch = await analyzeArchive({ entries: z.entries.map(en => ({ path: `${e.id}.zip/${en.path}`, size: en.size })), read: p => z.read(z.entries.find(en => `${e.id}.zip/${en.path}` === p)), zipName: `${e.id}.zip` });
  const m2 = arch.measurements[0]; same(`${tag}：恰好 1 次測量、無解析錯誤`, arch.measurements.length === 1 && arch.errors.length === 0);
  const o = origRuns.get(`${e.date} ${e.time}`); same(`${tag}：找得到對應的原始測量`, !!o); if (!o) continue;
  // 序列逐點相同
  for (const k of ['rms', 'roll', 'pitch', 'mav', 'emg_adc', 'ax', 'ay', 'az', 'gx', 'gy', 'gz']) eq(`${tag}：序列 ${k} 逐點相同`, o.m.series[k] && { t: o.m.series[k].t, v: o.m.series[k].v }, m2.series[k] && { t: m2.series[k].t, v: m2.series[k].v });
  const A = prepareRun(o.m, roleOpts), B = prepareRun(m2, roleOpts);
  eq(`${tag}：分段／基線／每次判定／警示清單／資料品質 與原始資料相同`, sigOf(A), sigOf(B));
  same(`${tag}：沒有使用合成資料標記`, !B.synthetic && !m2.synthetic);
  same(`${tag}：EMG／IMU 通道可用`, m2.validity.emg.usable && m2.validity.imu.usable);
  // 與先前 CLI 輸出逐欄比對
  const key = `${e.date} ${e.time}`;
  const rr = runsCli.find(r => `${r.date} ${r.measured_at.slice(0, 5)}` === key); same(`${tag}：CLI runs.csv 有此測量`, !!rr);
  if (rr) { const row = runRow(B.run); for (const k of Object.keys(rr)) { if (['date_source', 'measured_at', 'run_id', 'run_name', 'emg_file', 'imu_file', 'exclusion_warning_reasons', 'source'].includes(k)) continue; total++; if (!csvVal(rr[k], row[k])) { bad++; note(`- ✗ ${tag} runs.csv ${k}`); } } }
  const sr = strokesCli.filter(r => `${r.date} ${r.measured_at.slice(0, 5)}` === key); same(`${tag}：CLI strokes.csv 有 ${B.strokes.length} 次動作`, sr.length === B.strokes.length && sr.length === 5);
  const rows2 = strokeRows(B.run);
  for (const r of sr) { const k = Number(r.stroke) - 1, row = rows2[k]; if (!row) { total++; bad++; note(`- ✗ ${tag} strokes.csv 第 ${r.stroke} 次不存在`); continue; } for (const c of Object.keys(r)) { if (['date', 'measured_at', 'run_id', 'run_name'].includes(c)) continue; total++; if (!csvVal(r[c], row[c])) { bad++; note(`- ✗ ${tag} strokes.csv #${r.stroke} ${c}`); } } }
}
const expectedLabels = priCat.measurements.filter(x => x.kind === 'REAL EXPERIMENT').map(m => `${m.date.replaceAll('-', '/')} ${String(m.measured_at).slice(0, 5)}`).sort();
same('catalog 恰為先前已驗證的六筆真實測量（日期時間與私有索引一致；沒有多、沒有少、沒有合成）', expectedLabels.length === 6 && catalog.measurements.map(e => e.label).sort().join('|') === expectedLabels.join('|'));

writeFileSync(reportPath, ['# 去識別化展示資料 ↔ 原始資料／先前 CLI 回測 一致性檢查（私有，勿發佈）', '', `- 測量數：${catalog.measurements.length}`, `- 比對格數：${total}`, `- 不一致：${bad}`, '', ...(lines.length ? lines : ['（沒有不一致）']), ''].join('\n'));
console.log(`展示 ZIP ${catalog.measurements.length} 筆；比對 ${total} 格；不一致 ${bad} 格。報告：${relative(process.cwd(), reportPath)}（私有）`);
process.exit(bad ? 1 : 0);
