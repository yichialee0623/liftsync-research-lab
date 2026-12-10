#!/usr/bin/env node
// 歷史資料回測（命令列）。與網頁「歷史數據回放與警示分析」使用同一組解析層與規則引擎（app/replay/*），
// 因此同一份資料在網頁與命令列得到相同結果。可重現：同樣的輸入與參數 → 位元組相同的輸出（不含時間戳）。
//
// 用法：
//   node scripts/historical-backtest.mjs --input <實驗.zip | 資料夾 | 檔案>... --out <輸出資料夾>
//        [--template-start 0] [--role-map map.json] [--tz Asia/Taipei] [--date-override 2026-12-01] [--prefer annotation|manual|markers|template]
//        [--stamp]   在報告中加上產生時間（預設不加，以保持輸出可重現）
//
// 輸出（皆為衍生統計；不複製原始量測資料或影片）：
//   runs.csv  strokes.csv  date_summary.csv  runs.json  quality_report.md  provenance.json
// 規則參數：規格參數（20°、0.3 s、RMS、P95）不可由命令列覆寫。
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative, basename, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive, SOURCES_VERSION } from '../app/replay/sources.mjs';
import { evaluateRun, runRow, strokeRows, dateSummary, qualityReportMarkdown, alertList, RUN_HEADERS, STROKE_HEADERS, REPORT_VERSION } from '../app/replay/report.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { RULES_VERSION, ENGINE_VERSION, SPEC_PARAMS, IMPL_PARAMS } from '../app/replay/rules.mjs';
import { toCSV } from '../app/core/export.mjs';

const args = process.argv.slice(2);
const flag = k => args.includes('--' + k);
const opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
const inputs = []; for (let i = 0; i < args.length; i++) if (args[i] === '--input') { for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) inputs.push(args[j]); }
const outDir = opt('out');
if (!inputs.length || !outDir) { console.error('用法：node scripts/historical-backtest.mjs --input <zip|資料夾|檔案>... --out <輸出資料夾> [--template-start 0] [--role-map map.json] [--tz Asia/Taipei] [--date-override YYYY-MM-DD] [--prefer annotation|manual|markers|template] [--stamp]'); process.exit(2); }
const sha256 = buf => createHash('sha256').update(buf).digest('hex');
const tz = opt('tz') ?? 'Asia/Taipei';
const templateStart = opt('template-start') === undefined ? 0 : Number(opt('template-start'));
if (!Number.isFinite(templateStart)) { console.error('--template-start 需為數字（秒）'); process.exit(2); }
const userRoleMap = opt('role-map') ? JSON.parse(readFileSync(resolve(opt('role-map')), 'utf8')) : null;

// 收集條目
const entries = []; const readers = new Map(); const archives = [];
const walk = (root, dir, base) => { for (const n of readdirSync(dir).sort()) { const p = join(dir, n); const st = statSync(p); if (st.isDirectory()) walk(root, p, base); else { const rel = (base ? base + '/' : '') + relative(root, p).split(sep).join('/'); entries.push({ path: rel, size: st.size, last_modified: st.mtimeMs }); readers.set(rel, async () => new Uint8Array(readFileSync(p))); } } };
for (const inp of inputs) {
  const p = resolve(inp);
  if (!existsSync(p)) { console.error(`找不到 ${inp}`); process.exit(2); }
  const st = statSync(p);
  if (st.isDirectory()) { walk(p, p, basename(p)); archives.push({ name: basename(p), kind: 'directory' }); continue; }
  const buf = new Uint8Array(readFileSync(p));
  if (/\.zip$/i.test(p)) {
    const z = await openZip(buf);
    for (const e of z.entries) { const path = `${basename(p, '.zip')}/${e.path}`; entries.push({ path, size: e.size, last_modified: null }); readers.set(path, () => z.read(e)); }
    if (z.skipped?.length) console.warn(`${basename(p)}：略過 ${z.skipped.length} 個條目（${z.skipped.slice(0, 3).map(s => s.reason ?? s.path).join('、')}…）`);
    archives.push({ name: basename(p), kind: 'zip', bytes: buf.length, sha256: sha256(buf), entries: z.entries.length, skipped: z.skipped ?? [] });
  } else { entries.push({ path: basename(p), size: st.size, last_modified: st.mtimeMs }); readers.set(basename(p), async () => buf); archives.push({ name: basename(p), kind: 'file', bytes: buf.length, sha256: sha256(buf) }); }
}
const arch = await analyzeArchive({ entries, read: async p => readers.get(p)(), zipName: archives.map(a => a.name).join(', '), tz });
const runs = arch.measurements.map(m => {
  const roleMap = userRoleMap ?? suggestRoleMap(m.annotation_matches?.[0]?.labels);
  return evaluateRun(m, { templateStartS: templateStart, roleMap, prefer: opt('prefer') ?? null, dateOverride: opt('date-override') ?? null });
});

mkdirSync(outDir, { recursive: true });
const write = (name, text) => writeFileSync(join(outDir, name), text);
write('runs.csv', toCSV(RUN_HEADERS, runs.map(r => { const row = runRow(r); return RUN_HEADERS.map(h => row[h] ?? null); })));
write('strokes.csv', toCSV(STROKE_HEADERS, runs.flatMap(strokeRows).map(r => STROKE_HEADERS.map(h => r[h] ?? null))));
const ds = dateSummary(runs);
const DS_H = ['date', 'runs', 'runs_imu_analysable', 'runs_emg_analysable', 'strokes', 'imu_alerts', 'emg_weak_strokes', 'emg_clear_strokes', 'final_none', 'final_imu_alert', 'final_emg_weak', 'final_both', 'final_insufficient'];
write('date_summary.csv', toCSV(DS_H, ds.map(r => DS_H.map(h => r[h]))));
const slim = runs.map(r => ({ id: r.id, date: r.date, date_source: r.date_source, measured_at: r.measured_at, dir: r.dir, files: r.files, validity: { emg: { status: r.validity.emg.status, reasons: r.validity.emg.reasons, warnings: r.validity.emg.warnings }, imu: { status: r.validity.imu.status, reasons: r.validity.imu.reasons, warnings: r.validity.imu.warnings } }, exclusions: r.exclusions, segmentation: r.segmentation, axis: r.axis, alerts: alertList(r), result: r.result, label_comparison: r.label_comparison }));
write('runs.json', JSON.stringify({ schema: 'liftsync-backtest-v0.2', rules_version: RULES_VERSION, runs: slim }, null, 2) + '\n');
write('quality_report.md', qualityReportMarkdown(runs, { generatedAt: flag('stamp') ? new Date().toISOString() : null, archive: archives.length === 1 ? archives[0] : { name: archives.map(a => a.name).join(', '), sha256: archives.map(a => a.sha256 ?? '—').join(', ') } }) + '\n');
write('provenance.json', JSON.stringify({ schema: 'liftsync-backtest-provenance-v0.2', rules_version: RULES_VERSION, engine_version: ENGINE_VERSION, sources_version: SOURCES_VERSION, report_version: REPORT_VERSION, spec_params: SPEC_PARAMS, impl_params: IMPL_PARAMS, options: { tz, template_start_s: templateStart, role_map: userRoleMap ? 'file' : 'suggested', date_override: opt('date-override') ?? null, prefer: opt('prefer') ?? null },
  inputs: archives, parse_errors: arch.errors, notes: arch.notes, unmatched_videos: arch.unmatched_videos, node: process.version }, null, 2) + '\n');

console.log(`${runs.length} 次測量 → ${resolve(outDir)}`);
for (const r of runs) { const c = r.result.counts; console.log(`  ${r.id} ${r.date ?? '？'} ${r.name}  IMU 警示 ${c.imu_alerts}｜EMG 不明顯 ${c.emg_weak_strokes}｜未觸發 ${c.final_none} IMU ${c.final_imu_alert} EMG ${c.final_emg_weak} 雙項 ${c.final_both} 資料不足 ${c.final_insufficient}`); }
if (arch.errors.length) console.warn(`${arch.errors.length} 個檔案無法解析（見 provenance.json）`);
