// V0.4.1：去識別化展示資料——建置、白名單稽核、公開守門、核准閘門、本機預覽伺服器。
// 全部用「合成」資料；不讀 data-private，真實資料的一致性由 scripts/check-real-demo.mjs（本機）負責。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { prepareRun } from '../app/results/model.mjs';
import { buildDemoZip, auditDemoFiles, auditNumericCsv, auditMarkersCsv, auditMetadata, floorToMinuteIso, minimalMetadata, EMG_HEADER, IMU_HEADER, IMU_TIMING_BASIS, DEMO_FILES } from '../scripts/lib/real-demo.mjs';
import { checkPublicDemo, strayZips } from '../scripts/check-public-demo.mjs';
import { createServer } from '../scripts/serve.mjs';
import { synth, candidateTree } from './lib/real-demo-fixture.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = b => createHash('sha256').update(b).digest('hex');
const tmp = () => mkdtempSync(join(tmpdir(), 'rd-'));
const enc = s => new TextEncoder().encode(s);

async function analyzeZipBytes(name, bytes) {
  const z = await openZip(bytes);
  return analyzeArchive({ entries: z.entries.map(e => ({ path: `${name}/${e.path}`, size: e.size })), read: p => z.read(z.entries.find(e => `${name}/${e.path}` === p)), zipName: name });
}
const sig = pr => JSON.stringify({ strokes: pr.strokes.map(s => [s.start, s.end, s.final, s.emg.active_median, s.emg.rest_p95, s.emg.status]), alerts: pr.alerts.map(a => [a.kind, a.t, a.t_end, a.stroke, a.detail_zh]), base: pr.run.result.imu.baseline, q: pr.quality.items.map(i => [i.id, i.level]) });

test('floorToMinuteIso／minimalMetadata：只留到整分鐘，不含其他欄位', () => {
  assert.equal(floorToMinuteIso('2026-10-01T13:00:27.984Z'), '2026-10-01T13:00:00.000Z');
  assert.equal(floorToMinuteIso('2026-10-05T03:15:59.999Z'), '2026-10-05T03:15:00.000Z');
  assert.throws(() => floorToMinuteIso('nope'));
  const m = minimalMetadata({ id: 'demo-real-04', startedAt: '2026-10-05T03:15:42.123Z' });
  assert.deepEqual(Object.keys(m).sort(), ['alignment', 'deidentified', 'schema', 'session_id', 'source', 'started_at', 'time_precision']);
  assert.equal(m.started_at, '2026-10-05T03:15:00.000Z');
  assert.deepEqual(auditMetadata(m), []);
});

test('去識別化 ZIP：恰好四個檔案；三個資料檔與原始位元組相同；解析後的分段、基線、警示、品質與完整版相同', async () => {
  const s = synth();
  const built = buildDemoZip({ id: 'demo-real-01', emg: s.emg, imu: s.imu, markers: s.markers, startedAt: s.startedAt });
  const z = await openZip(built.zip);
  assert.deepEqual(z.entries.map(e => e.path).sort(), [...DEMO_FILES].sort());
  for (const [name, orig] of [['emg_features.csv', s.emg], ['imu.csv', s.imu], ['markers.csv', s.markers]]) assert.equal(sha(await z.read(z.entries.find(e => e.path === name))), sha(orig), `${name} 應與原始檔逐位元組相同`);
  // 「完整版」＝多了備註、session id、LED 事件等會被拿掉的內容
  const fullMeta = JSON.stringify({ session_id: 'liftsync_20261005031542123', source: 'usb', firmware: 'x', started_at: s.startedAt, alignment: 'shared_browser_host_receive_time_not_hardware_sync', notes: '受測者備註' });
  const fullEntries = [['emg_features.csv', s.emg], ['imu.csv', s.imu], ['markers.csv', s.markers], ['metadata.json', enc(fullMeta)], ['events.csv', enc('event_id,device_ms,led_state\n0,1,1\n')]];
  const full = await analyzeArchive({ entries: fullEntries.map(([n, b]) => ({ path: `full.zip/${n}`, size: b.length })), read: async p => fullEntries.find(([n]) => `full.zip/${n}` === p)[1], zipName: 'full.zip' });
  const demo = await analyzeZipBytes('demo-real-01.zip', built.zip);
  assert.equal(full.measurements.length, 1); assert.equal(demo.measurements.length, 1); assert.equal(demo.errors.length, 0);
  const A = prepareRun(full.measurements[0]), B = prepareRun(demo.measurements[0]);
  assert.ok(A.alerts.some(a => a.kind === 'imu_roll') && A.alerts.some(a => a.kind === 'emg_weak'), '測試資料要同時有 IMU 與 EMG 警示，比較才有意義');
  assert.equal(sig(B), sig(A));
  assert.equal(B.synthetic, false, '展示資料不得被標成合成');
  assert.equal(demo.measurements[0].axis.sync, 'shared_host_clock', 'metadata 宣告共用瀏覽器接收時間時，不應顯示為「不同板端時鐘」');
  assert.equal(demo.measurements[0].measured_at, '11:15:00', '時間只到分鐘（Asia/Taipei）');
  assert.equal(demo.measurements[0].date.date, '2026-10-05');
});

test('白名單稽核：文字儲存格、電子郵件、路徑、序列埠、MAC、UUID、長十六進位、多餘檔案、錯誤標頭、非整分鐘時間都會被擋下', () => {
  const s = synth(), meta = minimalMetadata({ id: 'demo-real-01', startedAt: s.startedAt });
  const ok = [{ path: 'emg_features.csv', data: s.emg }, { path: 'imu.csv', data: s.imu }, { path: 'markers.csv', data: s.markers }, { path: 'metadata.json', data: JSON.stringify(meta) }];
  assert.equal(auditDemoFiles(ok).ok, true);
  const withRow = (data, f) => { const L = new TextDecoder().decode(data).split('\n'); L[5] = f(L[5]); return enc(L.join('\n')); };
  const swap = (path, data) => ok.map(f => (f.path === path ? { path, data } : f));
  const bad = (files, re) => { const r = auditDemoFiles(files); assert.equal(r.ok, false); assert.match(JSON.stringify(r.problems), re); };
  bad(swap('emg_features.csv', withRow(s.emg, l => l.replace(/^[^,]+/, 'Alice'))), /不是數字/);
  bad(swap('emg_features.csv', withRow(s.emg, l => `${l},extra`)), /欄位數不符/);
  bad(swap('emg_features.csv', enc(new TextDecoder().decode(s.emg).replace('t,device_ms', 'time,device_ms'))), /標頭/);
  bad(swap('imu.csv', withRow(s.imu, l => l.replace(IMU_TIMING_BASIS, 'C:\\Users\\x\\a.csv'))), /不是預期常數/);
  bad(swap('markers.csv', enc(new TextDecoder().decode(s.markers) + '12.5,王小明的備註,protocol_cue_not_observed_action\n')), /固定協議文字/);
  bad(swap('markers.csv', enc(new TextDecoder().decode(s.markers).replace('protocol_cue_not_observed_action', 'note').replace('\n0.04', '\n0.04'))), /kind/);
  bad(swap('metadata.json', JSON.stringify({ ...meta, notes: '受測者備註' })), /不允許的欄位/);
  bad(swap('metadata.json', JSON.stringify({ ...meta, started_at: '2026-10-05T03:15:42.123Z' })), /整分鐘/);
  bad(swap('metadata.json', JSON.stringify({ ...meta, session_id: 'liftsync_20261005031542123' })), /展示編號/);
  bad([...ok, { path: 'session.json', data: '{}' }], /檔案清單/);
  bad(ok.filter(f => f.path !== 'markers.csv'), /檔案清單/);
  for (const probe of ['someone@example.com', '/home/user/x', 'COM3', 'aa:bb:cc:dd:ee:ff', '123e4567-e89b-12d3-a456-426614174000', 'deadbeefdeadbeefdeadbeef', '192.168.0.1']) bad(swap('metadata.json', JSON.stringify({ ...meta, schema: probe })), /./);
  // 純數字長串（例如 17 位小數）不是十六進位雜湊
  assert.deepEqual(auditMarkersCsv('time_s,label,kind\n0.04060000014305115,開始：靜止不動10秒,protocol_cue_not_observed_action\n'), []);
  assert.ok(auditNumericCsv('a,b\n1,2\n', ['a', 'b']).some(p => /資料列太少/.test(p)));
  assert.throws(() => buildDemoZip({ id: 'demo-real-01', emg: enc('t\n1\n'), imu: s.imu, markers: s.markers, startedAt: s.startedAt }), /稽核未通過/);
});

// ─── 公開守門與核准閘門 ─────────────────────────────────────────────────
const publish = (args, cwd = ROOT) => spawnSync(process.execPath, [join(ROOT, 'scripts/publish-real-demo.mjs'), ...args], { cwd, encoding: 'utf8' });

test('公開守門：預設（未核准）只允許空的 catalog；repo 目前的 app/data/real-demo 通過', async () => {
  assert.deepEqual(await checkPublicDemo(join(ROOT, 'app/data/real-demo')), []);
  assert.deepEqual(strayZips(join(ROOT, 'app')), [], 'app/ 內不得有 SYNTHETIC_* 與核准展示 ZIP 以外的 ZIP');
  const d = tmp(); mkdirSync(join(d, 'files'), { recursive: true });
  writeFileSync(join(d, 'catalog.json'), JSON.stringify({ schema: 'liftsync-real-demo-v1', status: 'not_published', measurements: [] }));
  assert.deepEqual(await checkPublicDemo(d), []);
  writeFileSync(join(d, 'files/demo-real-01.zip'), 'x');
  assert.match((await checkPublicDemo(d)).join('|'), /尚未核准，不得有其他檔案/);
  writeFileSync(join(d, 'catalog.json'), JSON.stringify({ schema: 'liftsync-real-demo-v1', status: 'candidate_not_approved', measurements: [] }));
  assert.match((await checkPublicDemo(d)).join('|'), /status 必須是/);
  rmSync(d, { recursive: true });
});

test('核准閘門：沒有同意確認文字、稽核或一致性報告不齊全就拒絕；齊全才複製，並寫入 APPROVAL.json；之後公開守門通過、竄改會被抓到', async () => {
  const root = tmp(), dest = join(tmp(), 'dest');
  const { tree } = candidateTree(root);
  const base = ['--candidate', tree, '--dest', dest];
  let r = publish(base); assert.equal(r.status, 2); assert.match(r.stderr, /consent-confirmed/); assert.equal(existsSync(dest), false, '被拒絕時不得建立目的資料夾');
  r = publish([...base, '--consent-confirmed', '好']); assert.equal(r.status, 2);
  const noCons = candidateTree(tmp(), { consistency: false }); r = publish(['--candidate', noCons.tree, '--dest', dest, '--consent-confirmed', '團隊與受測者已於測試中書面同意公開']); assert.equal(r.status, 2); assert.match(r.stderr, /consistency\.md/);
  const noAudit = candidateTree(tmp(), { audit: false }); r = publish(['--candidate', noAudit.tree, '--dest', dest, '--consent-confirmed', '團隊與受測者已於測試中書面同意公開']); assert.equal(r.status, 2); assert.match(r.stderr, /稽核未通過/);
  assert.equal(existsSync(dest), false);
  r = publish([...base, '--consent-confirmed', '測試：團隊與受測者已確認同意公開（合成資料）']); assert.equal(r.status, 0, r.stderr);
  const ap = JSON.parse(readFileSync(join(dest, 'APPROVAL.json'), 'utf8'));
  assert.equal(ap.approved, true); assert.match(ap.consent_text, /同意公開/); assert.equal(ap.files.length, 1);
  assert.equal(JSON.parse(readFileSync(join(dest, 'catalog.json'), 'utf8')).status, 'approved_for_public_demo');
  assert.deepEqual(readdirSync(dest).sort(), ['APPROVAL.json', 'catalog.json', 'files']);
  assert.deepEqual(await checkPublicDemo(dest), []);
  // 竄改
  const z = join(dest, 'files/demo-real-01.zip'), orig = readFileSync(z);
  writeFileSync(z, Buffer.concat([orig, Buffer.from('x')])); assert.match((await checkPublicDemo(dest)).join('|'), /SHA-256|大小/);
  writeFileSync(z, orig); assert.deepEqual(await checkPublicDemo(dest), []);
  writeFileSync(join(dest, 'files/extra.txt'), 'x'); assert.match((await checkPublicDemo(dest)).join('|'), /不允許的檔案/); rmSync(join(dest, 'files/extra.txt'));
  rmSync(join(dest, 'APPROVAL.json')); assert.match((await checkPublicDemo(dest)).join('|'), /缺少 APPROVAL\.json/);
  // 候選資料比一致性報告新 → 要求重跑
  const stale = candidateTree(tmp()); const now = new Date(Date.now() + 5000); const fs = await import('node:fs'); fs.utimesSync(join(stale.tree, 'catalog.json'), now, now);
  r = publish(['--candidate', stale.tree, '--dest', join(tmp(), 'd2'), '--consent-confirmed', '團隊與受測者已於測試中書面同意公開']); assert.equal(r.status, 2); assert.match(r.stderr, /比候選資料舊/);
});

test('核准失敗時還原預設的「尚未公開」catalog', async () => {
  const root = tmp(), dest = tmp(); const { tree } = candidateTree(root);
  const placeholder = JSON.stringify({ schema: 'liftsync-real-demo-v1', status: 'not_published', measurements: [] });
  writeFileSync(join(dest, 'catalog.json'), placeholder);
  // 讓 ZIP 與 catalog 的 SHA 不符 → 複製後守門失敗
  const c = JSON.parse(readFileSync(join(tree, 'catalog.json'), 'utf8')); c.measurements[0].sha256 = '0'.repeat(64); writeFileSync(join(tree, 'catalog.json'), JSON.stringify(c));
  const fs = await import('node:fs'); const later = new Date(Date.now() + 5000); fs.utimesSync(join(root, '_review/consistency.md'), later, later);
  const r = publish(['--candidate', tree, '--dest', dest, '--consent-confirmed', '團隊與受測者已於測試中書面同意公開']);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.equal(readFileSync(join(dest, 'catalog.json'), 'utf8'), placeholder);
  assert.deepEqual(readdirSync(dest), ['catalog.json']);
});

// ─── 本機預覽伺服器 ─────────────────────────────────────────────────────
const get = (port, path) => new Promise(res => http.get({ host: '127.0.0.1', port, path }, r => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(c) })); }));
test('--candidate 預覽：以 /data/real-demo/ 提供候選資料並把 catalog 狀態改為 local_preview；擋路徑穿越；沒有此選項時不提供', async () => {
  const root = tmp(); const { tree } = candidateTree(root);
  const on = createServer({ root: join(ROOT, 'app'), candidateDir: tree }), off = createServer({ root: join(ROOT, 'app') });
  await Promise.all([new Promise(r => on.listen(0, '127.0.0.1', r)), new Promise(r => off.listen(0, '127.0.0.1', r))]);
  try {
    const pOn = on.address().port, pOff = off.address().port;
    const cat = JSON.parse((await get(pOn, '/data/real-demo/catalog.json')).body.toString());
    assert.equal(cat.status, 'local_preview'); assert.equal(cat.measurements.length, 1);
    const z = await get(pOn, '/data/real-demo/files/demo-real-01.zip'); assert.equal(z.status, 200); assert.equal(sha(z.body), cat.measurements[0].sha256);
    assert.notEqual((await get(pOn, '/data/real-demo/..%2F..%2Fetc%2Fpasswd')).status, 200);
    const catOff = JSON.parse((await get(pOff, '/data/real-demo/catalog.json')).body.toString());
    assert.equal(catOff.status, 'approved_for_public_demo', '沒有 --candidate 時只提供 repo 內已核准公開的 catalog（不會被改成 local_preview）');
    assert.equal(catOff.measurements.length, 6);
    assert.equal((await get(pOff, '/data/real-demo/files/demo-real-99.zip')).status, 404);
  } finally { on.close(); off.close(); }
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/serve.mjs'), '--root', 'app', '--port', '0', '--host', '0.0.0.0', '--candidate', tree], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 2); assert.match(r.stderr, /本機位址/);
});

test('頁面端：只在 catalog 為 approved_for_public_demo／local_preview 時才顯示真實範例；載入時核對 SHA-256；沒有私有路徑、沒有儲存 API', () => {
  const src = readFileSync(join(ROOT, 'app/results/main.mjs'), 'utf8');
  assert.match(src, /approved_for_public_demo/); assert.match(src, /local_preview/);
  assert.match(src, /SHA-256 與索引不一致，已拒絕載入/);
  assert.match(src, /\/\^demo-real-\\d\{2\}\$\//, 'catalog 項目要驗證 id 格式');
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB/);
  const html = readFileSync(join(ROOT, 'app/results/index.html'), 'utf8');
  assert.match(html, /id="rs-example"/); assert.match(html, /id="rs-demo"/, '保留原本的合成範例按鈕'); assert.match(html, /id="rs-file"/, '保留本機匯入 ZIP');
});
