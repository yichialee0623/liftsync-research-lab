#!/usr/bin/env node
// 本機私有匯入：把真實實驗 ZIP／資料夾「原樣」保存到 data-private/（已被 .gitignore 排除、不進發佈包），
// 建立 SHA-256 原始資料索引，盤點每筆測量（檔案、欄位、時間基準、取樣頻率、日期是否與預期相符），
// 以現有 LiftSync Warning Rules V0.1 回測（不調整任何門檻），並寫出回放頁「本機真實範例」選單用的 replay-catalog.json。
//
//   node scripts/import-real-data.mjs --input <實驗.zip | 資料夾>... [--catalog catalog.json] [--private data-private]
//                                     [--tz Asia/Taipei] [--tolerance-min 10]
//   node scripts/import-real-data.mjs --verify [--private data-private]     重新計算 SHA-256 並與索引核對
//
// 原則：不修改、不覆蓋、不重新命名原始資料（已存在且雜湊相同則略過；雜湊不同則停止）；不上傳；不連網。
// catalog.json（選用，只存在本機）：{ "entries": [ { "match": "ZIP 檔名片段｜sha256:前綴", "expected": "2026-12-08T17:28",
//   "category": "main|check_first|extra", "label": "穩定參考案例", "note": "" } ] }
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { resolve, join, relative, basename, dirname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { evaluateRun, runRow, strokeRows, dateSummary, qualityReportMarkdown, runsForExport, RUN_HEADERS, STROKE_HEADERS } from '../app/replay/report.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { nominalDt, RULES_VERSION, ENGINE_VERSION, SPEC_PARAMS, IMPL_PARAMS } from '../app/replay/rules.mjs';
import { toCSV } from '../app/core/export.mjs';

export const IMPORT_VERSION = 'real-import-0.3.0';
/** 已知的伴隨檔案：保留並納入 SHA-256 索引，但 V0.1 規則不使用（不是錯誤）。 */
export const COMPANION_FILES = [
  { re: /(^|\/)cnn_predictions\.json$/i, role: 'cnn_predictions', zh: 'CNN 模型預測（標籤狀態 candidate_not_observed_action，不是觀察到的動作）；V0.1 規則不使用' },
  { re: /(^|\/)emg_serial_raw\.jsonl$/i, role: 'emg_serial_raw', zh: 'EMG 序列埠原始行；emg_features.csv 已涵蓋，保留供追溯；V0.1 規則不使用' },
  { re: /(^|\/)imu_serial_raw\.jsonl$/i, role: 'imu_serial_raw', zh: 'IMU 封包原始行；imu.csv 已涵蓋，保留供追溯；V0.1 規則不使用' },
];
export const companionOf = path => COMPANION_FILES.find(c => c.re.test(path)) ?? null;
export const KIND_REAL = 'REAL EXPERIMENT', KIND_SYNTHETIC = 'SYNTHETIC';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

// ─── 純函式（測試用）────────────────────────────────────────────────
/** 以 catalog.json 的 match 規則找出預期資訊。match：ZIP 檔名片段（不分大小寫）或 sha256:前綴。 */
export function findExpectation(catalog, { zipName, zipSha256, dir }) {
  for (const e of catalog?.entries ?? []) {
    const m = String(e.match ?? ''); if (!m) continue;
    if (m.toLowerCase().startsWith('sha256:') ? zipSha256.startsWith(m.slice(7).toLowerCase()) : (zipName.toLowerCase().includes(m.toLowerCase()) || (dir ?? '').toLowerCase().includes(m.toLowerCase()))) return e;
  }
  return null;
}
const minutesOf = hhmm => { const [h, m, s] = String(hhmm ?? '').split(':').map(Number); return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m + (Number.isFinite(s) ? s / 60 : 0) : null; };
/** 日期／時間核對：只信內容（metadata／Session 的 started_at），ZIP 檔名與路徑只是旁證。 */
export function checkDate(date, expected, toleranceMin = 10) {
  const cands = (date.candidates ?? []).map(c => ({ date: c.date, time: c.time ?? null, source: c.source, source_zh: c.source_zh }));
  const content = cands.filter(c => c.source !== 'path' && c.source !== 'zip_name' && c.source !== 'last_modified');
  const out = { expected: expected ?? null, detected: { date: date.date, time: date.time, source: date.source, source_zh: date.source_zh }, candidates: cands, conflict: !!date.conflict, content_based: !!content.length && date.source === content[0]?.source, status: 'unverified', reasons: [] };
  if (!date.date) { out.reasons.push('資料內找不到可判定的日期'); return out; }
  if (!out.content_based) out.reasons.push(`日期只來自「${date.source_zh}」，不是資料內容（metadata／Session started_at）；不可靠`);
  if (date.conflict) out.reasons.push('檔名／路徑／metadata 的日期互相矛盾：' + [...new Set(cands.map(c => c.date))].join(' vs '));
  if (!expected) { out.reasons.push('未提供預期日期時間，無法核對'); return out; }
  const [ed, et] = String(expected).split('T'); const edate = ed?.replaceAll('/', '-');
  out.expected = { date: edate, time: et ?? null };
  if (edate !== date.date) { out.status = 'mismatch_date'; out.reasons.push(`預期日期 ${edate}，資料內容為 ${date.date}`); return out; }
  if (et && date.time) {
    const diff = minutesOf(date.time) - minutesOf(et); out.time_diff_min = Number(diff.toFixed(1));
    if (Math.abs(diff) > toleranceMin) { out.status = 'mismatch_time'; out.reasons.push(`預期 ${et}，資料內容 ${date.time}（差 ${diff.toFixed(1)} 分鐘，超過回報容差 ${toleranceMin} 分；此容差只用於提示，不是規則）`); return out; }
  } else if (et) out.reasons.push('資料內沒有時間，只核對了日期');
  out.status = out.content_based && !date.conflict ? 'match' : 'unverified';
  return out;
}
/** 由規則結果機械推得的標籤建議（不新增任何門檻）。「姿態變化案例」無對應規則，只能人工指定。 */
export function suggestTags(run) {
  const c = run.result.counts, tags = [];
  const channelsClean = run.validity.emg.status === 'valid' && run.validity.imu.status === 'valid';
  if (!channelsClean || c.final_insufficient > 0 || run.date_conflict) tags.push('資料品質異常案例');
  if (c.imu_alerts > 0) tags.push('IMU 角度偏移案例');
  if (c.emg_weak_strokes > 0) tags.push('EMG 活動差異不明顯案例');
  if (channelsClean && c.final_none > 0 && c.final_none === (c.strokes ?? c.final_none) && !c.imu_alerts && !c.emg_weak_strokes && !c.final_insufficient) tags.push('穩定參考案例');
  return tags;
}
const rate = s => { const dt = s ? nominalDt(s) : null; return dt ? { dt_median_s: Number(dt.toFixed(6)), fs_hz: Number((1 / dt).toFixed(3)) } : { dt_median_s: null, fs_hz: null }; };
const span = s => { const t = (s?.t ?? []).filter(Number.isFinite); return t.length ? { first_s: Number(t[0].toFixed(3)), last_s: Number(t[t.length - 1].toFixed(3)), n: t.length } : null; };

// ─── 驗證 ───────────────────────────────────────────────────────────
function verify(priv) {
  const idxPath = join(priv, 'raw-index.json');
  if (!existsSync(idxPath)) { console.error('找不到 raw-index.json'); return 2; }
  const idx = JSON.parse(readFileSync(idxPath, 'utf8')); let ok = 0, bad = 0; const lines = [];
  for (const a of idx.archives) for (const f of a.files) {
    const p = join(priv, f.stored_path);
    if (!existsSync(p)) { bad++; lines.push(`✖ 缺檔 ${f.stored_path}`); continue; }
    const h = sha256(readFileSync(p)); if (h === f.sha256) ok++; else { bad++; lines.push(`✖ 雜湊不符 ${f.stored_path}\n    索引 ${f.sha256}\n    實際 ${h}`); }
  }
  console.log(`SHA-256 核對：${ok} 個一致、${bad} 個不一致`); lines.forEach(l => console.log(l));
  return bad ? 1 : 0;
}

// ─── 主程式 ─────────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2), opt = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : undefined; };
  const priv = resolve(opt('private') ?? join(ROOT, 'data-private'));
  if (args.includes('--verify')) process.exit(verify(priv));
  const inputs = []; for (let i = 0; i < args.length; i++) if (args[i] === '--input') for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) inputs.push(args[j]);
  if (!inputs.length) { console.error('用法：node scripts/import-real-data.mjs --input <zip|資料夾>... [--catalog catalog.json] [--private data-private] [--tz Asia/Taipei] [--tolerance-min 10]\n      node scripts/import-real-data.mjs --verify [--private data-private]'); process.exit(2); }
  // 安全：私有資料夾若位於本 repo 內，必須已被 git 忽略（避免真實資料被提交或打包）
  const inGit = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' });   // 由發佈包解壓的資料夾沒有 .git：此時沒有可提交的東西，不強制檢查
  if ((priv + sep).startsWith(ROOT + sep) && inGit.status === 0 && inGit.stdout.trim() === 'true') {
    const r = spawnSync('git', ['check-ignore', '-q', priv + '/'], { cwd: ROOT });
    if (r.status !== 0) { console.error(`拒絕：${priv} 在 repo 內但未被 .gitignore 排除，真實資料可能被提交。請改用 repo 外的資料夾，或使用 data-private/。`); process.exit(2); }
  }
  const tz = opt('tz') ?? 'Asia/Taipei', tolerance = Number(opt('tolerance-min') ?? 10);
  const catalog = opt('catalog') ? JSON.parse(readFileSync(resolve(opt('catalog')), 'utf8')) : null;
  mkdirSync(join(priv, 'raw'), { recursive: true });
  const idxPath = join(priv, 'raw-index.json');
  const index = existsSync(idxPath) ? JSON.parse(readFileSync(idxPath, 'utf8')) : { schema: 'liftsync-raw-index-v1', note: '原始實驗資料的 SHA-256 索引。僅本機使用；不得上傳、推送或放入發佈包。', archives: [] };
  const problems = [];   // 無法匯入的原因
  const archiveRecords = [];

  for (const inp of inputs) {
    const p = resolve(inp);
    if (!existsSync(p)) { problems.push({ input: inp, reason: '找不到檔案或資料夾' }); continue; }
    let name, kind, files = [], skipped = [], zipSha = null, zipBytes = 0;
    if (statSync(p).isDirectory()) {
      name = basename(p); kind = 'directory';
      const walk = d => { for (const n of readdirSync(d).sort()) { const q = join(d, n), st = statSync(q); if (st.isDirectory()) walk(q); else files.push({ path: relative(p, q).split(sep).join('/'), read: async () => new Uint8Array(readFileSync(q)) }); } }; walk(p);
      const lines = []; for (const f of files) { f.bytes = await f.read(); f.sha256 = sha256(f.bytes); lines.push(`${f.path}\t${f.sha256}`); }
      zipSha = sha256(Buffer.from(lines.join('\n')));
    } else if (/\.zip$/i.test(p)) {
      const buf = new Uint8Array(readFileSync(p)); name = basename(p); kind = 'zip'; zipSha = sha256(buf); zipBytes = buf.length;
      try { const z = await openZip(buf); skipped = z.skipped ?? []; for (const e of z.entries) files.push({ path: e.path, read: () => z.read(e) }); }
      catch (e) { problems.push({ input: inp, zip_sha256: zipSha, reason: `ZIP 無法讀取：${e.message}` }); continue; }
    } else { problems.push({ input: inp, reason: '不是 ZIP 或資料夾（請先把單一檔案放進資料夾）' }); continue; }
    const id = zipSha.slice(0, 12), dest = join(priv, 'raw', id);
    const rec = { id, name, kind, sha256: zipSha, bytes: zipBytes, tz_note: '時間以 metadata 為準，不採用 ZIP 檔名', stored_dir: `raw/${id}`, files: [], skipped };
    for (const f of files) {
      const bytes = f.bytes ?? await f.read(); const h = f.sha256 ?? sha256(bytes), target = join(dest, ...f.path.split('/'));
      if (existsSync(target)) {
        if (sha256(readFileSync(target)) !== h) { console.error(`停止：${target} 已存在且內容與來源不同。不會覆蓋原始資料。`); process.exit(3); }
      } else { mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, bytes); chmodSync(target, 0o444); }
      rec.files.push({ path: f.path, stored_path: `raw/${id}/${f.path}`, bytes: bytes.length, sha256: h });
    }
    for (const s of skipped) problems.push({ input: name, zip_sha256: zipSha, reason: `條目被略過：${s.path ?? ''} ${s.reason ?? ''}`.trim() });
    archiveRecords.push(rec);
    const at = index.archives.findIndex(a => a.id === id); if (at >= 0) index.archives[at] = rec; else index.archives.push(rec);
  }
  index.archives.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  writeFileSync(idxPath, JSON.stringify(index, null, 1) + '\n');
  writeFileSync(join(priv, 'raw-SHA256SUMS.txt'), index.archives.flatMap(a => a.files.map(f => `${f.sha256}  ${f.stored_path}`)).join('\n') + '\n');

  // ─── 分析（讀取保存的原始副本）─────────────────────────────────
  const measurements = [], runs = [], excluded = [], parseErrors = [];
  for (const rec of archiveRecords) {
    const entries = rec.files.map(f => ({ path: `${rec.name}/${f.path}`, size: f.bytes, last_modified: null })), byPath = new Map(rec.files.map(f => [`${rec.name}/${f.path}`, f]));
    const arch = await analyzeArchive({ entries, read: async q => new Uint8Array(readFileSync(join(priv, byPath.get(q).stored_path))), zipName: rec.name, tz });
    for (const e of arch.errors ?? []) { if (companionOf(e.path ?? '')) continue; parseErrors.push({ archive: rec.name, ...e }); problems.push({ input: rec.name, zip_sha256: rec.sha256, reason: `無法解析：${e.path ?? ''} ${e.reason ?? e.message ?? ''}`.trim() }); }
    for (const v of arch.unmatched_videos ?? []) problems.push({ input: rec.name, zip_sha256: rec.sha256, reason: `影片未配對到任何測量：${v.path ?? v}` });
    rec.other_files = rec.files.map(f => ({ f, c: companionOf(f.path) })).filter(x => x.c).map(({ f, c }) => ({ path: `${rec.name}/${f.path}`, bytes: f.bytes, sha256: f.sha256, role: c.role, note: c.zh }));
    arch.measurements.forEach((m, i) => {
      const run = evaluateRun(m, { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) });
      const exp = findExpectation(catalog, { zipName: rec.name, zipSha256: rec.sha256, dir: m.dir });
      const dc = checkDate(m.date, exp?.expected ?? null, tolerance);
      const kind = m.synthetic ? KIND_SYNTHETIC : KIND_REAL;
      const reasons = [];
      if (!m.validity.emg.usable && !m.validity.imu.usable) reasons.push('EMG 與 IMU 都沒有可用資料');
      const usable = m.validity.emg.usable || m.validity.imu.usable;
      let status = !usable ? 'excluded' : 'ok';
      if (usable && (dc.status.startsWith('mismatch') || dc.status === 'unverified' && exp)) { status = 'review'; reasons.push('日期／時間未能由資料內容確認：' + dc.reasons.join('；')); }
      if (usable && exp?.category === 'check_first') { status = 'review'; reasons.push('指定為「先檢查資料品質，再決定是否納入」：請先閱讀品質報告'); }
      if (usable && (m.validity.emg.status !== 'valid' || m.validity.imu.status !== 'valid')) reasons.push('至少一個通道有警告或無效，見 validity');
      if (m.synthetic && exp) reasons.push('內容標示為 SYNTHETIC，與 catalog 指定的真實實驗不符，一律以 SYNTHETIC 處理');
      const dataRoles = ['emg', 'imu', 'session', 'metadata', 'events', 'integrated'];
      const dataFiles = [...new Set([...dataRoles.map(r => m.files[r]?.path).filter(Boolean), ...['emg', 'imu'].flatMap(r => (m.alternatives?.[r] ?? []).map(a => a.path ?? a))])];
      const fileRec = rel => rec.files.find(f => `${rec.name}/${f.path}` === rel || f.path === rel);
      const files = dataFiles.map(pth => fileRec(pth)).filter(Boolean).map(f => ({ path: `${rec.name}/${f.path}`, stored_path: f.stored_path, bytes: f.bytes, sha256: f.sha256 }));
      const videos = (m.videos ?? []).map(v => { const f = fileRec(v.path ?? v); return f ? { path: `${rec.name}/${f.path}`, stored_path: f.stored_path, bytes: f.bytes, sha256: f.sha256 } : null; }).filter(Boolean);
      const item = {
        id: `R-${rec.id.slice(0, 8)}-${i + 1}`, kind, dir: m.dir, archive: { id: rec.id, name: rec.name, sha256: rec.sha256 },
        category: exp?.category ?? null, assigned_label: exp?.label ?? null, note: exp?.note ?? null, suggested_tags: suggestTags(run), suggested_tags_note: '由 V0.1 規則結果機械推得，未經人工確認；「姿態變化案例」無對應規則，只能人工指定',
        status, status_reasons: reasons, date: run.date, measured_at: run.measured_at, date_check: dc,
        inventory: {
          emg: m.files.emg ? { file: m.files.emg.path, format: m.files.emg.format, header: m.files.emg.header, rows: m.rows?.emg ?? null, time_basis: m.axis.emg_basis, time_basis_zh: m.axis.emg_basis_zh, ...rate(m.series.rms ?? m.series.emg_adc), span: span(m.series.rms ?? m.series.emg_adc), has_rms: !!m.series.rms } : null,
          imu: m.files.imu ? { file: m.files.imu.path, format: m.files.imu.format, header: m.files.imu.header, rows: m.rows?.imu ?? null, time_basis: m.axis.imu_basis, time_basis_zh: m.axis.imu_basis_zh, ...rate(m.series.roll), span: span(m.series.roll) } : null,
          session: m.files.session ? { file: m.files.session.path, format: m.files.session.format } : null,
          metadata: m.files.metadata ? { file: m.files.metadata.path, started_at: m.metadata?.started_at ?? null, session_id: m.metadata?.session_id ?? null, schema: m.metadata?.schema ?? null } : null,
          events: m.files.events ? { file: m.files.events.path, n: m.files.events.n ?? null, led_groups_complete: m.led?.n_complete ?? 0 } : null,
          integrated: m.files.integrated ? { file: m.files.integrated.path, n: m.files.integrated.n ?? null } : null,
          videos: videos.map(v => v.path), axis: m.axis, duration_s: m.duration_s ?? null,
        },
        validity: { emg: { status: m.validity.emg.status, usable: m.validity.emg.usable, reasons: m.validity.emg.reasons.map(r => r.zh), warnings: m.validity.emg.warnings.map(r => r.zh ?? r), n_valid: m.validity.emg.n_valid ?? null }, imu: { status: m.validity.imu.status, usable: m.validity.imu.usable, reasons: m.validity.imu.reasons.map(r => r.zh), warnings: m.validity.imu.warnings.map(r => r.zh ?? r), n_valid: m.validity.imu.n_valid ?? null } },
        counts: { ...run.result.counts, imu_transient_spikes: run.result.imu.transient_count ?? 0 }, other_files: rec.other_files, data_files: files, videos,
      };
      (status === 'excluded' ? excluded : measurements).push(item); if (status !== 'excluded') runs.push(run);
      if (status === 'excluded') problems.push({ input: rec.name, zip_sha256: rec.sha256, reason: `測量 ${m.dir} 無法匯入：${reasons.join('；')}` });
    });
    if (!arch.measurements.length) problems.push({ input: rec.name, zip_sha256: rec.sha256, reason: '沒有找到可解析的 EMG／IMU 資料' });
  }
  measurements.sort((a, b) => `${a.date ?? '~'} ${a.measured_at ?? ''}`.localeCompare(`${b.date ?? '~'} ${b.measured_at ?? ''}`));

  // ─── 輸出 ───────────────────────────────────────────────────────
  const stamp = new Date().toISOString();
  writeFileSync(join(priv, 'replay-catalog.json'), JSON.stringify({ schema: 'liftsync-replay-catalog-v1', import_version: IMPORT_VERSION, rules_version: RULES_VERSION, generated_at: stamp, privacy: '僅本機使用；不得上傳、推送、部署或放入發佈包', measurements, excluded, problems }, null, 1) + '\n');
  const rep = join(priv, 'report'); mkdirSync(rep, { recursive: true });
  writeFileSync(join(rep, 'runs.csv'), toCSV(RUN_HEADERS, runs.map(r => { const row = runRow(r); return RUN_HEADERS.map(k => row[k] ?? null); })));
  writeFileSync(join(rep, 'strokes.csv'), toCSV(STROKE_HEADERS, runs.flatMap(strokeRows).map(r => STROKE_HEADERS.map(k => r[k] ?? null))));
  writeFileSync(join(rep, 'runs.json'), JSON.stringify({ schema: 'liftsync-backtest-v0.2', rules_version: RULES_VERSION, runs: runsForExport(runs) }, null, 2) + '\n');
  writeFileSync(join(rep, 'quality_report.md'), qualityReportMarkdown(runs, { generatedAt: stamp, archive: { name: archiveRecords.map(a => a.name).join(', '), sha256: archiveRecords.map(a => a.sha256.slice(0, 12)).join(', ') } }));
  writeFileSync(join(priv, 'provenance.json'), JSON.stringify({ import_version: IMPORT_VERSION, rules_version: RULES_VERSION, engine_version: ENGINE_VERSION, spec_params: SPEC_PARAMS, impl_params: IMPL_PARAMS, tz, tolerance_min: tolerance, node: process.version, rule_changes: 'none' }, null, 2) + '\n');
  writeFileSync(join(priv, 'import-report.md'), importReport({ measurements, excluded, problems, archives: archiveRecords, stamp }));
  const vr = verify(priv);
  console.log(`\n匯入 ${measurements.length} 筆測量（${measurements.filter(x => x.status === 'review').length} 筆待確認）；無法匯入 ${excluded.length} 筆；問題 ${problems.length} 項\n報告：${join(priv, 'import-report.md')}`);
  for (const x of measurements) console.log(`  ${x.id} [${x.kind}] ${x.date ?? '？'} ${x.measured_at ?? ''} ${x.status}  EMG ${x.validity.emg.status}｜IMU ${x.validity.imu.status}｜IMU 警示 ${x.counts.imu_alerts}｜EMG 不明顯 ${x.counts.emg_weak_strokes}  ${x.assigned_label ?? ''}`);
  process.exit(vr);
}

function importReport({ measurements, excluded, problems, archives, stamp }) {
  const L = [];
  L.push('# 真實實驗資料匯入報告（本機私有；請勿上傳）', '', `- 產生：${stamp}　匯入工具：${IMPORT_VERSION}　規則：**${RULES_VERSION}**（未調整任何門檻；規格參數 20°／0.3 s／RMS／P95）`, `- 成功匯入 ${measurements.length} 筆測量；無法匯入 ${excluded.length} 筆；問題／略過 ${problems.length} 項`, '- 原始資料保存於 `raw/<id>/`（唯讀、原檔名與原欄位名），SHA-256 索引在 `raw-index.json`／`raw-SHA256SUMS.txt`（可用 `sha256sum -c raw-SHA256SUMS.txt` 核對）', '');
  L.push('## 1. 來源 ZIP', '', '| ZIP／資料夾 | SHA-256 | 位元組 | 檔案數 | 略過 |', '|---|---|---|---|---|', ...archives.map(a => `| ${a.name} | \`${a.sha256}\` | ${a.bytes} | ${a.files.length} | ${a.skipped.length} |`), '');
  L.push('## 2. 各筆測量', '', '| ID | 類別 | 日期 時間（資料內容） | 預期核對 | 狀態 | EMG | IMU | 標籤 |', '|---|---|---|---|---|---|---|---|',
    ...measurements.map(x => `| ${x.id} | ${x.kind} | ${x.date ?? '？'} ${x.measured_at ?? ''} | ${x.date_check.status}${x.date_check.expected ? `（預期 ${x.date_check.expected.date} ${x.date_check.expected.time ?? ''}）` : ''} | ${x.status} | ${x.validity.emg.status} | ${x.validity.imu.status} | ${x.assigned_label ?? '—'}${x.suggested_tags.length ? '；建議：' + x.suggested_tags.join('、') : ''} |`), '');
  L.push('## 3. 欄位、時間基準與取樣頻率', '');
  for (const x of measurements) {
    L.push(`### ${x.id}　${x.date ?? '？'} ${x.measured_at ?? ''}`, '');
    for (const ch of ['emg', 'imu']) { const c = x.inventory[ch]; L.push(c ? `- **${ch.toUpperCase()}**：\`${c.file}\`（${c.format}），${c.rows ?? '?'} 筆；時間基準：${c.time_basis_zh ?? c.time_basis}；中位數取樣間隔 ${c.dt_median_s ?? '—'} s（約 ${c.fs_hz ?? '—'} Hz）；欄位：${(c.header ?? []).join(', ') || '（JSON）'}` : `- **${ch.toUpperCase()}**：無此通道檔案`); }
    L.push(`- metadata：${x.inventory.metadata ? `started_at=${x.inventory.metadata.started_at ?? '—'}` : '無'}；events：${x.inventory.events ? `${x.inventory.events.n ?? '?'} 筆（完整 LED 群組 ${x.inventory.events.led_groups_complete}）` : '無'}；integrated：${x.inventory.integrated ? `${x.inventory.integrated.n ?? '?'} 筆` : '無'}；影片：${x.inventory.videos.length}`);
    L.push(`- 日期核對：${x.date_check.status}；偵測 ${x.date_check.detected.date ?? '—'} ${x.date_check.detected.time ?? ''}（來源：${x.date_check.detected.source_zh}）${x.date_check.reasons.length ? '；' + x.date_check.reasons.join('；') : ''}`, '');
  }
  L.push('## 4. 資料品質（各通道獨立標示）', '', '| ID | EMG | EMG 原因／警告 | IMU | IMU 原因／警告 |', '|---|---|---|---|---|', ...measurements.map(x => `| ${x.id} | ${x.validity.emg.status} | ${[...x.validity.emg.reasons, ...x.validity.emg.warnings].join('；') || '—'} | ${x.validity.imu.status} | ${[...x.validity.imu.reasons, ...x.validity.imu.warnings].join('；') || '—'} |`), '');
  L.push('## 5. 警示統計（LiftSync Warning Rules V0.1）', '', '| ID | IMU 警示 | 短暫尖峰 | EMG 不明顯 | EMG 明顯 | 未觸發 | IMU 提醒 | EMG 提醒 | 雙項 | 資料不足 |', '|---|---|---|---|---|---|---|---|---|---|', ...measurements.map(x => { const c = x.counts; return `| ${x.id} | ${c.imu_alerts} | ${c.imu_transient_spikes} | ${c.emg_weak_strokes} | ${c.emg_clear_strokes} | ${c.final_none} | ${c.final_imu_alert} | ${c.final_emg_weak} | ${c.final_both} | ${c.final_insufficient} |`; }), '');
  L.push('> 「未觸發警示」不代表姿勢正確；「EMG 活動差異不明顯」不代表肌肉沒有出力；EMG RMS 為 ADC counts；這些不是醫療診斷或姿勢錯誤判定。', '');
  L.push('## 6a. 已保留但 V0.1 規則不使用的檔案', '', ...(archives.flatMap(a => a.other_files ?? []).length ? archives.flatMap(a => a.other_files ?? []).map(o => `- \`${o.path}\`（${o.bytes} B，SHA-256 \`${o.sha256.slice(0, 16)}…\`）：${o.note}`) : ['（無）']), '');
  L.push('## 6. 無法匯入／被略過的項目', '', ...(problems.length ? problems.map(p => `- ${p.input}：${p.reason}`) : ['（無）']), '');
  L.push('## 7. 待確認項目', '', ...(measurements.filter(x => x.status === 'review').length ? measurements.filter(x => x.status === 'review').map(x => `- ${x.id}：${x.status_reasons.join('；')}`) : ['（無）']), '');
  return L.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
