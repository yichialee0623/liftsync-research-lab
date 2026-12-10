// 本機私有匯入（scripts/import-real-data.mjs）測試。使用「格式替身」（tests/lib/standin.mjs：由合成範例改名而成，不是人體量測）。
// 重點：原始資料不被修改／覆蓋、SHA-256 索引正確、日期以資料內容為準（不只看檔名）、規則結果與直接評估相同、私有資料夾必須被 git 忽略。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, rmSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findExpectation, checkDate, suggestTags } from '../scripts/import-real-data.mjs';
import { standinZip, SYN_ZIP } from './lib/standin.mjs';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { evaluateRun } from '../app/replay/report.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts/import-real-data.mjs');
const sha = b => createHash('sha256').update(b).digest('hex');
const run = (...a) => spawnSync('node', [SCRIPT, ...a], { encoding: 'utf8' });
const tmp = () => mkdtempSync(join(tmpdir(), 'liftsync-real-'));
const walk = (d, out = []) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };

test('checkDate：以資料內容（metadata started_at）為準；檔名只是旁證；矛盾與不符會標示', () => {
  const content = { date: '2026-12-08', time: '17:29:10', source: 'metadata.started_at', source_zh: 'metadata', conflict: false, candidates: [{ date: '2026-12-08', time: '17:29:10', source: 'metadata.started_at' }, { date: '2026-12-08', source: 'zip_name' }] };
  assert.equal(checkDate(content, '2026-12-08T17:28').status, 'match');
  assert.equal(checkDate(content, '2026/12/08T17:28').status, 'match', '接受 / 分隔');
  const far = checkDate({ ...content, time: '17:58:00' }, '2026-12-08T17:28'); assert.equal(far.status, 'mismatch_time'); assert.ok(far.time_diff_min > 29);
  const wrongDay = checkDate({ ...content, date: '2026-12-04' }, '2026-12-08T17:28'); assert.equal(wrongDay.status, 'mismatch_date');
  assert.equal(checkDate(content, null).status, 'unverified');
  const nameOnly = checkDate({ date: '2026-12-08', time: null, source: 'zip_name', source_zh: 'ZIP 檔名', conflict: false, candidates: [{ date: '2026-12-08', source: 'zip_name' }] }, '2026-12-08T17:28');
  assert.equal(nameOnly.status, 'unverified', '只有檔名時不能算核對通過'); assert.match(nameOnly.reasons.join(), /不是資料內容/);
  const conflict = checkDate({ ...content, conflict: true, candidates: [{ date: '2026-12-08', source: 'metadata.started_at' }, { date: '2026-12-01', source: 'zip_name' }] }, '2026-12-08T17:28');
  assert.notEqual(conflict.status, 'match'); assert.match(conflict.reasons.join(), /矛盾/);
  assert.equal(checkDate({ date: null, candidates: [] }, '2026-12-08').status, 'unverified');
});

test('findExpectation：ZIP 檔名片段或 sha256 前綴；不分大小寫；沒有 catalog 時為 null', () => {
  const cat = { entries: [{ match: '1728', expected: 'A' }, { match: 'sha256:ab12', expected: 'B' }] };
  assert.equal(findExpectation(cat, { zipName: 'exp_1728.zip', zipSha256: 'ff', dir: '' }).expected, 'A');
  assert.equal(findExpectation(cat, { zipName: 'x.zip', zipSha256: 'AB12cd'.toLowerCase(), dir: '' }).expected, 'B');
  assert.equal(findExpectation(cat, { zipName: 'x.zip', zipSha256: 'ff', dir: '' }), null); assert.equal(findExpectation(null, { zipName: 'x', zipSha256: 'y' }), null);
});

test('suggestTags：只由 V0.1 規則結果機械推得，不新增門檻；「姿態變化案例」不會自動建議', () => {
  const mk = (c, emg = 'valid', imu = 'valid') => ({ result: { counts: { strokes: 5, imu_alerts: 0, emg_weak_strokes: 0, final_none: 5, final_insufficient: 0, ...c } }, validity: { emg: { status: emg }, imu: { status: imu } }, date_conflict: false });
  assert.deepEqual(suggestTags(mk({})), ['穩定參考案例']);
  assert.deepEqual(suggestTags(mk({ imu_alerts: 1, final_none: 4 })), ['IMU 角度偏移案例']);
  assert.deepEqual(suggestTags(mk({ emg_weak_strokes: 1, final_none: 4 })), ['EMG 活動差異不明顯案例']);
  assert.ok(suggestTags(mk({ final_insufficient: 1, final_none: 4 })).includes('資料品質異常案例'));
  assert.ok(suggestTags(mk({}, 'valid_with_warnings')).includes('資料品質異常案例') && !suggestTags(mk({}, 'valid_with_warnings')).includes('穩定參考案例'));
  for (const c of [{}, { imu_alerts: 2 }, { emg_weak_strokes: 2 }]) assert.ok(!suggestTags(mk(c)).includes('姿態變化案例'));
});

test('匯入：原始資料原樣保存（唯讀、原檔名）、SHA-256 索引與獨立計算一致、sha256sum -c 相容、--verify 通過', async () => {
  const d = tmp(), priv = join(d, 'priv'); const zip = join(d, 'exp_2026-12-08_1728.zip'); const bytes = await standinZip(['run1', 'run2']); writeFileSync(zip, bytes);
  const before = sha(readFileSync(zip));
  const r = run('--input', zip, '--private', priv); assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(sha(readFileSync(zip)), before, '來源 ZIP 未被改動');
  const idx = JSON.parse(readFileSync(join(priv, 'raw-index.json'), 'utf8')); assert.equal(idx.archives.length, 1); const a = idx.archives[0];
  assert.equal(a.sha256, before); const z = await openZip(new Uint8Array(bytes)); assert.equal(a.files.length, z.entries.length);
  for (const e of z.entries) { const f = a.files.find(x => x.path === e.path); assert.ok(f, `索引缺 ${e.path}`); assert.equal(f.sha256, sha(await z.read(e)), e.path); const p = join(priv, f.stored_path); assert.ok(existsSync(p)); assert.equal(sha(readFileSync(p)), f.sha256); assert.equal(statSync(p).mode & 0o222, 0, '原始檔唯讀'); }
  const sums = readFileSync(join(priv, 'raw-SHA256SUMS.txt'), 'utf8').trim().split('\n'); assert.equal(sums.length, a.files.length);
  const chk = spawnSync('sha256sum', ['-c', 'raw-SHA256SUMS.txt'], { cwd: priv, encoding: 'utf8' }); assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  assert.equal(run('--verify', '--private', priv).status, 0);
  // 欄位名稱未被改寫：保存的 CSV 標題列與 ZIP 內相同
  const emg = a.files.find(f => f.path.endsWith('run1/emg_features.csv')); assert.equal(readFileSync(join(priv, emg.stored_path), 'utf8').split('\n')[0], new TextDecoder().decode(await z.read(z.entries.find(e => e.path === emg.path))).split('\n')[0]);
  rmSync(d, { recursive: true, force: true });
});

test('匯入：日期以資料內容為準——檔名寫 12/08 但 metadata 是 11/21 → 標示不符並列為待確認；規則結果與直接評估相同', async () => {
  const d = tmp(), priv = join(d, 'priv'), zip = join(d, 'exp_2026-12-08_1728.zip'), catf = join(d, 'catalog.json'); const bytes = await standinZip(['run1', 'run2']); writeFileSync(zip, bytes);
  writeFileSync(catf, JSON.stringify({ entries: [{ match: '1728', expected: '2026-12-08T17:28', category: 'main', label: '穩定參考案例' }] }));
  const r = run('--input', zip, '--catalog', catf, '--private', priv); assert.equal(r.status, 0, r.stdout + r.stderr);
  const cat = JSON.parse(readFileSync(join(priv, 'replay-catalog.json'), 'utf8')); assert.equal(cat.measurements.length, 2);
  for (const m of cat.measurements) {
    assert.equal(m.kind, 'REAL EXPERIMENT'); assert.equal(m.date, '2026-11-21', '日期取自 metadata，不是檔名'); assert.equal(m.date_check.status, 'mismatch_date'); assert.equal(m.status, 'review');
    assert.equal(m.assigned_label, '穩定參考案例', '人工標籤保留'); assert.ok(m.date_check.reasons.some(x => /矛盾|不符/.test(x)));
    assert.ok(m.inventory.emg.fs_hz > 50 && m.inventory.imu.fs_hz > 5, '有取樣頻率'); assert.ok(m.inventory.emg.header.length > 3, '保留原欄位名'); assert.ok(m.data_files.every(f => /^[0-9a-f]{64}$/.test(f.sha256)));
  }
  // 規則不變：與直接以同樣資料呼叫 evaluateRun 的結果一致
  const z = await openZip(new Uint8Array(bytes)), map = new Map(z.entries.map(e => [`exp_2026-12-08_1728.zip/${e.path}`, e]));
  const arch = await analyzeArchive({ entries: [...map.keys()].map(p => ({ path: p, size: 1 })), read: p => z.read(map.get(p)), zipName: 'exp_2026-12-08_1728.zip' });
  const direct = arch.measurements.map(m => evaluateRun(m, { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) }).result.counts);
  assert.deepEqual(cat.measurements.map(m => { const { imu_transient_spikes, ...rest } = m.counts; return rest; }), direct);
  const prov = JSON.parse(readFileSync(join(priv, 'provenance.json'), 'utf8')); assert.equal(prov.rule_changes, 'none'); assert.equal(prov.spec_params.roll_threshold_deg, 20); assert.equal(prov.spec_params.roll_min_duration_s, 0.3);
  const rep = readFileSync(join(priv, 'import-report.md'), 'utf8'); for (const k of ['真實實驗資料匯入報告', '欄位、時間基準與取樣頻率', '資料品質', '警示統計', '無法匯入', 'mismatch_date']) assert.ok(rep.includes(k), k);
  rmSync(d, { recursive: true, force: true });
});

test('匯入：預期相符時標示 match；SYNTHETIC 內容一律標 SYNTHETIC（即使 catalog 說是真實）', async () => {
  const d = tmp(), priv = join(d, 'priv'), zip = join(d, 'exp_2026-11-21.zip'), catf = join(d, 'c.json'); writeFileSync(zip, await standinZip(['run1']));
  writeFileSync(catf, JSON.stringify({ entries: [{ match: 'exp_', expected: '2026-11-21T09:03' }] }));
  assert.equal(run('--input', zip, '--catalog', catf, '--private', priv).status, 0);
  const m = JSON.parse(readFileSync(join(priv, 'replay-catalog.json'), 'utf8')).measurements[0]; assert.equal(m.date_check.status, 'match'); assert.equal(m.status, 'ok'); assert.equal(m.date_check.time_diff_min, -3);
  const d2 = tmp(), priv2 = join(d2, 'priv'); writeFileSync(join(d2, 'c.json'), JSON.stringify({ entries: [{ match: 'SYNTHETIC', expected: '2026-12-08T17:28' }] }));
  assert.equal(run('--input', SYN_ZIP, '--catalog', join(d2, 'c.json'), '--private', priv2).status, 0);
  const c2 = JSON.parse(readFileSync(join(priv2, 'replay-catalog.json'), 'utf8')); assert.ok(c2.measurements.every(x => x.kind === 'SYNTHETIC')); assert.ok(c2.measurements.some(x => x.status_reasons.some(r => /SYNTHETIC/.test(r))));
  rmSync(d, { recursive: true, force: true }); rmSync(d2, { recursive: true, force: true });
});

test('匯入：不覆蓋原始資料——已存在檔案內容不同時停止；重複匯入同一 ZIP 為冪等；被竄改的保存檔由 --verify 抓出', async () => {
  const d = tmp(), priv = join(d, 'priv'), zip = join(d, 'a.zip'); writeFileSync(zip, await standinZip(['run1']));
  assert.equal(run('--input', zip, '--private', priv).status, 0); const idx1 = readFileSync(join(priv, 'raw-index.json'), 'utf8');
  assert.equal(run('--input', zip, '--private', priv).status, 0, '重複匯入成功'); assert.equal(readFileSync(join(priv, 'raw-index.json'), 'utf8'), idx1, '冪等：索引不變');
  const stored = walk(join(priv, 'raw')).find(p => p.endsWith('imu_raw.csv')); const orig = readFileSync(stored);
  chmodSync(stored, 0o644); writeFileSync(stored, Buffer.concat([orig, Buffer.from('999,1,2\n')]));
  const v = run('--verify', '--private', priv); assert.equal(v.status, 1); assert.match(v.stdout, /雜湊不符/);
  const again = run('--input', zip, '--private', priv); assert.equal(again.status, 3, '內容不同 → 停止，不覆蓋'); assert.match(again.stderr, /不會覆蓋/);
  assert.equal(sha(readFileSync(stored)), sha(Buffer.concat([orig, Buffer.from('999,1,2\n')])), '沒有被工具覆蓋');
  rmSync(d, { recursive: true, force: true });
});

test('匯入：無法匯入的原因被列出——損壞 ZIP、非 ZIP、不存在、沒有可解析資料；其他檔案不受影響', async () => {
  const d = tmp(), priv = join(d, 'priv'); const good = join(d, 'good.zip'); writeFileSync(good, await standinZip(['run1']));
  writeFileSync(join(d, 'bad.zip'), 'this is not a zip'); writeFileSync(join(d, 'note.txt'), 'hello');
  const { makeZip } = await import('../scripts/lib/zip-writer.mjs'); writeFileSync(join(d, 'empty.zip'), makeZip([{ path: 'readme.txt', data: 'hi' }]));
  const r = run('--input', good, join(d, 'bad.zip'), join(d, 'note.txt'), join(d, 'missing.zip'), join(d, 'empty.zip'), '--private', priv); assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = JSON.parse(readFileSync(join(priv, 'replay-catalog.json'), 'utf8')); assert.equal(c.measurements.length, 1);
  const why = c.problems.map(p => `${p.input}:${p.reason}`).join('\n'); assert.match(why, /bad\.zip.*ZIP 無法讀取/); assert.match(why, /note\.txt.*不是 ZIP/); assert.match(why, /missing\.zip.*找不到/); assert.match(why, /empty\.zip.*沒有找到可解析|無法解析/);
  rmSync(d, { recursive: true, force: true });
});

test('隱私：私有資料夾在 repo 內但未被 git 忽略 → 拒絕；data-private/ 被忽略；repo 不含任何 data-private 內容', async t => {
  // 解壓後的發佈包沒有 .git：此檢查只在 git 工作樹內有意義（匯入工具在無 git 時也會略過同一項檢查）
  if (spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() !== 'true') return t.skip('不在 git 工作樹內（例如解壓後的發佈包）');
  const bad = join(ROOT, 'tmp-not-ignored-private'); mkdirSync(bad, { recursive: true });
  try { const d = tmp(); writeFileSync(join(d, 'a.zip'), await standinZip(['run1'])); const r = run('--input', join(d, 'a.zip'), '--private', bad); assert.equal(r.status, 2); assert.match(r.stderr, /未被 \.gitignore/); assert.deepEqual(readdirSync(bad), [], '沒有寫入任何檔案'); rmSync(d, { recursive: true, force: true }); }
  finally { rmSync(bad, { recursive: true, force: true }); }
  assert.equal(spawnSync('git', ['check-ignore', '-q', join(ROOT, 'data-private') + '/'], { cwd: ROOT }).status, 0);
  const tracked = spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n'); assert.ok(!tracked.some(f => f.startsWith('data-private/')));
});

test('伺服器 --private：只讀、只在 /__private__/ 之下、拒絕路徑穿越；未啟用時 404；只能綁本機位址', async () => {
  const { createServer } = await import('../scripts/serve.mjs'); const http = await import('node:http');
  const d = tmp(), priv = join(d, 'priv'); mkdirSync(priv); writeFileSync(join(priv, 'replay-catalog.json'), '{"ok":1}'); writeFileSync(join(d, 'secret.txt'), 'outside');
  const get = (srv, path, method = 'GET') => new Promise(res => { const port = srv.address().port; const rq = http.request({ host: '127.0.0.1', port, path, method }, r => { let b = ''; r.on('data', c => (b += c)); r.on('end', () => res({ status: r.statusCode, body: b, headers: r.headers })); }); rq.end(); });
  const on = createServer({ root: join(ROOT, 'app'), base: '/', privateDir: priv }), off = createServer({ root: join(ROOT, 'app'), base: '/' });
  await Promise.all([new Promise(r => on.listen(0, '127.0.0.1', r)), new Promise(r => off.listen(0, '127.0.0.1', r))]);
  try {
    const ok = await get(on, '/__private__/replay-catalog.json'); assert.equal(ok.status, 200); assert.equal(ok.body, '{"ok":1}'); assert.equal(ok.headers['cache-control'], 'no-store');
    for (const bad of ['/__private__/../secret.txt', '/__private__/%2e%2e/secret.txt', '/__private__/..%2fsecret.txt', '/__private__/']) { const r = await get(on, bad); assert.ok([403, 404].includes(r.status) && !r.body.includes('outside'), `${bad} → ${r.status}`); }
    assert.equal((await get(on, '/__private__/replay-catalog.json', 'POST')).status, 405);
    assert.equal((await get(off, '/__private__/replay-catalog.json')).status, 404, '未啟用 --private 時不提供');
    assert.equal((await get(on, '/replay/index.html')).status, 200);
  } finally { on.close(); off.close(); rmSync(d, { recursive: true, force: true }); }
  const r = spawnSync('node', [join(ROOT, 'scripts/serve.mjs'), '--root', 'app', '--port', '0', '--private', 'x', '--host', '0.0.0.0'], { cwd: ROOT, encoding: 'utf8' }); assert.equal(r.status, 2); assert.match(r.stderr, /127\.0\.0\.1/);
});

test('匯入：Session 匯出的伴隨檔（cnn_predictions.json、*_serial_raw.jsonl）保留並列入索引，不當作錯誤；短暫尖峰次數寫入 counts', async () => {
  const d = tmp(), priv = join(d, 'priv'); const { makeZip } = await import('../scripts/lib/zip-writer.mjs');
  const z = await openZip(new Uint8Array(await standinZip(['run1']))); const files = []; for (const e of z.entries) files.push({ path: e.path.replace(/^exp_run1\//, ''), data: await z.read(e) });
  files.push({ path: 'cnn_predictions.json', data: JSON.stringify({ config: { label_status: 'candidate_not_observed_action' }, predictions: [] }) }, { path: 'emg_serial_raw.jsonl', data: '{"line":"D,1,2,3,4,5"}\n' }, { path: 'imu_serial_raw.jsonl', data: '{"line":"{}"}\n' });
  writeFileSync(join(d, '1208_1728.zip'), makeZip(files));
  const r = run('--input', join(d, '1208_1728.zip'), '--private', priv); assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = JSON.parse(readFileSync(join(priv, 'replay-catalog.json'), 'utf8')); assert.equal(c.problems.length, 0, JSON.stringify(c.problems)); assert.equal(c.measurements.length, 1);
  const m = c.measurements[0]; assert.deepEqual(m.other_files.map(o => o.role).sort(), ['cnn_predictions', 'emg_serial_raw', 'imu_serial_raw']); assert.ok(m.other_files.every(o => /^[0-9a-f]{64}$/.test(o.sha256)));
  assert.equal(typeof m.counts.imu_transient_spikes, 'number');
  const idx = JSON.parse(readFileSync(join(priv, 'raw-index.json'), 'utf8')); assert.ok(idx.archives[0].files.some(f => f.path === 'cnn_predictions.json'), '伴隨檔也在 SHA-256 索引內');
  assert.match(readFileSync(join(priv, 'import-report.md'), 'utf8'), /已保留但 V0\.1 規則不使用的檔案/);
  rmSync(d, { recursive: true, force: true });
});
