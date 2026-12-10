// Replay V0.2：ZIP 讀取、解析層、分段、影片同步、整條流程（合成 ZIP 對標準答案）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip, ZipError, crc32 } from '../app/replay/zip.mjs';
import { makeZip } from '../scripts/lib/zip-writer.mjs';
import { classifyName, sniffText, parseEvents, ledGroups, parseMetadata, parseIntegrated, parseAnnotationProject, isoToLocal, dateFromText, detectDate, groupEntries, analyzeArchive, rebuildMeasurement } from '../app/replay/sources.mjs';
import { buildSegmentation, clipsToIntervals, suggestRoleMap, pairStrokes, compareAlertsToLabels, DEFAULT_LABEL_ROLES } from '../app/replay/segments.mjs';
import * as sync from '../app/replay/sync.mjs';
import { evaluateRun, alertList, strokeRows, runRow, dateSummary, researchEvidence, qualityReportMarkdown, RUN_HEADERS } from '../app/replay/report.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, '../app/data/synthetic/replay');
const enc = s => new TextEncoder().encode(s);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

// ─── ZIP ───────────────────────────────────────────────────────────────
test('ZIP：stored 與 deflate 條目可讀，內容與 CRC 一致；macOS 垃圾檔略過', async () => {
  const zip = makeZip([{ path: 'a/x.csv', data: 'hello,world\n1,2\n', method: 8 }, { path: 'a/y.bin', data: new Uint8Array([1, 2, 3]), method: 0 }, { path: '__MACOSX/a/._x.csv', data: 'junk' }, { path: 'a/.DS_Store', data: 'junk' }]);
  const z = await openZip(zip);
  assert.deepEqual(z.entries.map(e => e.path).sort(), ['a/x.csv', 'a/y.bin']);
  assert.equal(new TextDecoder().decode(await z.read(z.entries.find(e => e.path === 'a/x.csv'))), 'hello,world\n1,2\n');
  assert.deepEqual([...await z.read(z.entries.find(e => e.path === 'a/y.bin'))], [1, 2, 3]);
  assert.equal(crc32(enc('123456789')), 0xcbf43926);
});
test('ZIP：路徑穿越（zip-slip）與絕對路徑的條目被略過並列出原因，不中止', async () => {
  const z = await openZip(makeZip([{ path: '../evil.txt', data: 'x' }, { path: '/abs/evil.txt', data: 'x' }, { path: 'ok/a.csv', data: 'a' }]));
  assert.deepEqual(z.entries.map(e => e.path), ['ok/a.csv']); assert.equal(z.skipped.length, 2);
});
test('ZIP：加密條目被略過；內容被竄改（CRC 不符）會拒絕讀取', async () => {
  const z = await openZip(makeZip([{ path: 'enc.csv', data: 'secret', flags: 1 }, { path: 'a.csv', data: 'hello world hello world', method: 0 }]));
  assert.deepEqual(z.entries.map(e => e.path), ['a.csv']); assert.ok(z.skipped.some(s => /加密|encrypt/i.test(JSON.stringify(s))));
  const bytes = makeZip([{ path: 'a.csv', data: 'hello world hello world', method: 0 }]);
  const i = bytes.indexOf(0x77); bytes[i] ^= 0xff; // 竄改資料區
  const z2 = await openZip(bytes);
  await assert.rejects(() => z2.read(z2.entries[0]), /CRC|完整|損毀/);
});
test('ZIP：解壓炸彈防護——超過單一條目上限即中止', async () => {
  const big = 'A'.repeat(200000);
  const z = await openZip(makeZip([{ path: 'big.csv', data: big }]), { max_entry_bytes: 50000 });
  if (z.entries.length) await assert.rejects(() => z.read(z.entries[0]), /上限|過大|limit/i); else assert.ok(z.skipped.length === 1);
});
test('ZIP：不是 ZIP 的檔案 → ZipError', async () => { await assert.rejects(() => openZip(enc('not a zip file at all, definitely')), ZipError); });

// ─── 解析層 ────────────────────────────────────────────────────────────
test('檔案角色辨識：檔名與內容雙重確認', () => {
  assert.equal(classifyName('a/emg_features.csv'), 'emg'); assert.equal(classifyName('a/imu.csv'), 'imu'); assert.equal(classifyName('a/events.csv'), 'events');
  assert.equal(classifyName('a/metadata.json'), 'metadata'); assert.equal(classifyName('a/integrated.csv'), 'integrated'); assert.equal(classifyName('a/run.MP4'), 'video');
  assert.equal(classifyName('a/serial_raw.jsonl'), 'other'); assert.equal(classifyName('a/markers.csv'), 'markers');
  assert.equal(sniffText('{"schema":"musclementor_annotations_v1","sessions":[],"labels":[]}').role, 'annotation');
  assert.equal(sniffText('{"schema":"rowcue_dual_v1","emg":[],"imu":[]}').role, 'session');
  assert.equal(sniffText('{"schema":"rowcue_dual_v1","id":"x"}').role, 'metadata', 'Session 匯出的 metadata.json 沒有 emg/imu 陣列');
  assert.equal(sniffText('{"session_id":"a","firmware":"f"}').role, 'metadata');
  assert.equal(sniffText('Time_start_s,Time_end_s\n0,0.1').role, 'integrated');
  assert.equal(sniffText('session_id,event_id,device_ms,host_rx_monotonic_ms,led_state\n').role, 'events');
});
test('events.csv 與 LED 三閃群組', () => {
  const rows = ['event_id,device_ms,led_state']; let id = 0;
  for (const base of [5030, 65030]) for (let f = 0; f < 6; f++) rows.push(`${id++},${base + f * 200},${f % 2 === 0 ? 1 : 0}`);
  const ev = parseEvents(rows.join('\n') + '\n');
  assert.equal(ev.events.length, 12); assert.equal(ev.issues.length, 0);
  const g = ledGroups(ev.events); assert.equal(g.n_complete, 2); assert.equal(g.groups[0].first_rising_device_ms, 5030);
  assert.throws(() => parseEvents('a,b\n1,2\n'), /device_ms/);
  assert.equal(ledGroups(parseEvents('event_id,device_ms,led_state\n0,100,1\n1,300,0\n').events).n_complete, 0);
});
test('日期：started_at（UTC）換算到 Asia/Taipei；路徑日期；來源與衝突皆記錄', () => {
  assert.equal(isoToLocal('2026-12-01T16:30:00.000Z').date, '2026-12-02', 'UTC 16:30 = 台北隔天 00:30');
  assert.equal(isoToLocal('2026-11-30T23:30:00.000Z').date, '2026-12-01');
  assert.deepEqual(dateFromText('data/2026-12-04/run1'), ['2026-12-04']); assert.deepEqual(dateFromText('x_20261208_a.csv'), ['2026-12-08']);
  assert.deepEqual(dateFromText('run_1201'), [], '沒有年份的 MMDD 不猜'); assert.deepEqual(dateFromText('2026-13-45'), []);
  const d = detectDate({ startedAt: [{ source: 'metadata.started_at', value: '2026-11-30T23:30:00.000Z' }], paths: ['a/2026-11-30/run1/emg.csv'] });
  assert.equal(d.date, '2026-12-01'); assert.equal(d.source, 'metadata.started_at'); assert.equal(d.conflict, true);
  const d2 = detectDate({ paths: [], zipName: 'x', lastModified: Date.parse('2026-12-08T04:00:00Z') }); assert.equal(d2.source, 'last_modified'); assert.equal(d2.date, '2026-12-08');
  assert.equal(detectDate({}).date, null);
});
test('分組：同資料夾同 stem；恰好各一組 EMG-only 與 IMU-only 才推測配對；影片僅為候選', () => {
  const e = p => ({ path: p, size: 1 });
  const g1 = groupEntries([e('d/run1/emg_features.csv'), e('d/run1/events.csv'), e('d/run1/metadata.json'), e('d/run1/imu_raw.csv'), e('d/run1/session.mp4'), e('d/run2/emg_features.csv')]);
  assert.equal(g1.groups.length, 2);
  const run1 = g1.groups.find(g => g.dir === 'd/run1'); assert.ok(run1.inferred_pairing); assert.equal(run1.files.length, 4); assert.equal(run1.videos.length, 1); assert.equal(run1.videos[0].match, 'same_directory_only');
  const g2 = groupEntries([e('d/a_emg.csv'), e('d/b_emg.csv'), e('d/a_imu.csv')]);
  assert.equal(g2.groups.length, 2, '兩個 EMG-only 組 → 不猜配對'); assert.ok(g2.groups.every(g => !g.inferred_pairing));
  const g3 = groupEntries([e('d/x.mp4')]); assert.equal(g3.unmatched_videos.length, 1);
});
test('標註專案：解析 sessions／clips／sync；標籤預設是品質標籤，不當作分段', () => {
  const p = parseAnnotationProject({ schema: 'musclementor_annotations_v1', labels: ['可接受', '動作'], sessions: [{ id: 's', duration: 10, role: 'train', source: 'real', emg: [{ t: 0 }], imu: [], clips: [{ id: 'c', start: 1, end: 2, label: '可接受', quality: 'usable', reviewed: true }, { id: 'bad', start: 3 }], sync: { confirmed: true, offset: 2, scale: 1, method: 'manual_one_anchor' } }] });
  assert.equal(p.sessions[0].clips.length, 1); assert.equal(p.sessions[0].sync.confirmed, true);
  assert.deepEqual(suggestRoleMap(['可接受', '軀幹擺動偏差', '動作', '休息', '靜止', '神秘標籤']), { 可接受: 'quality', 軀幹擺動偏差: 'quality', 動作: 'action', 休息: 'rest', 靜止: 'still', 神秘標籤: null });
  assert.throws(() => parseAnnotationProject({ schema: 'x' }), /標註專案/);
});

// ─── 分段 ──────────────────────────────────────────────────────────────
test('分段優先順序：標註 > 人工 > 標記 > 模板；品質標籤不分段', () => {
  const clips = [{ id: 'a', start: 5, end: 12, label: '動作' }, { id: 'r', start: 12, end: 15, label: '休息' }, { id: 's', start: 0, end: 5, label: '靜止' }, { id: 'q', start: 6, end: 9, label: '可接受' }];
  const roleMap = suggestRoleMap(['動作', '休息', '靜止', '可接受']);
  const s = buildSegmentation({ annotation: { clips, roleMap }, manual: [{ kind: 'action', start_s: 1, end_s: 2 }], templateStartS: 0 });
  assert.equal(s.source, 'annotation'); assert.equal(s.strokes.length, 1); assert.deepEqual(s.strokes[0].rest, { start: 12, end: 15, id: 'r' });
  assert.deepEqual([s.baseline_window.start, s.baseline_window.end], [0, 5]); assert.equal(s.quality_labels.length, 1);
  assert.equal(buildSegmentation({ annotation: { clips: [{ id: 'q', start: 1, end: 2, label: '可接受' }], roleMap: {} }, templateStartS: 3 }).source, 'template', '只有品質標籤 → 不用於分段，退到模板');
  const t = buildSegmentation({ templateStartS: 2 });
  assert.equal(t.strokes.length, 5); assert.deepEqual(t.strokes[0].action, { start: 12, end: 19, id: null }); assert.deepEqual([t.baseline_window.start, t.baseline_window.end], [2, 12]);
  assert.equal(buildSegmentation({}).source, null); assert.equal(buildSegmentation({}).strokes.length, 0);
  assert.equal(buildSegmentation({ manual: [{ kind: 'action', start_s: 1, end_s: 2 }], templateStartS: 0, prefer: 'template' }).source, 'template', '使用者可指定來源');
});
test('配對：休息取動作之後、下一次動作之前的第一個；找不到休息 → rest=null；第一個動作前沒有靜止 → 不虛構 baseline', () => {
  const p = pairStrokes([{ kind: 'action', start: 0, end: 5 }, { kind: 'action', start: 10, end: 15 }, { kind: 'rest', start: 5, end: 8 }]);
  assert.equal(p.strokes[0].rest.start, 5); assert.equal(p.strokes[1].rest, null); assert.equal(p.baseline_window, null);
  assert.ok(p.notes.some(n => /baseline/.test(n)) && p.notes.some(n => /休息/.test(n)));
  assert.deepEqual(pairStrokes([{ kind: 'action', start: 5, end: 8 }], { baseline: { start: 0, end: 4 } }).baseline_window, { start: 0, end: 4, source: 'explicit', label: null });
});
test('警示 vs 人工標籤比對（研究問題 4 的資料）', () => {
  const ep = [{ id: 'E1', triggered: true, t_from: 33.5, t_to: 35 }, { id: 'E2', triggered: false, t_from: 43, t_to: 43.2 }];
  const r = compareAlertsToLabels(ep, [{ id: 'q3', start: 30.5, end: 36, label: '軀幹擺動偏差' }, { id: 'q4', start: 41, end: 46, label: '可接受' }]);
  assert.deepEqual(r.map(x => x.alert_overlap), [true, false]); assert.deepEqual(r[0].alert_episode_ids, ['E1']);
});

// ─── 影片同步 ──────────────────────────────────────────────────────────
test('影片同步：預設未同步；偏移／錨點映射正確；永不宣稱精確同步', () => {
  const u = sync.unsynced(); assert.equal(u.status, 'unsynced'); assert.equal(sync.toVideo(u, 12.5), 12.5); assert.equal(sync.syncLabel(u).precise, false);
  const m = sync.manualOffset(1.25); assert.equal(m.status, 'manual_offset'); close(sync.toVideo(m, 10), 11.25); close(sync.toSensor(m, 11.25), 10); assert.match(sync.syncLabel(m).zh, /未驗證/);
  assert.equal(sync.manualOffset(0).status, 'unsynced');
  const a1 = sync.fromAnchor(10, 12); close(a1.offset, 2); assert.equal(a1.status, 'anchor_1');
  const a2 = sync.fromTwoAnchors(10, 12, 70, 72.06); close(a2.scale, 1.001); close(sync.toVideo(a2, 40), 42.03); assert.equal(sync.syncLabel(a2).precise, false);
  assert.throws(() => sync.fromTwoAnchors(10, 12, 70, 100), /比例/); assert.throws(() => sync.fromTwoAnchors(10, 12, 5, 20), /晚於/); assert.throws(() => sync.manualOffset(1e6));
  assert.equal(sync.fromAnnotationSync({ confirmed: false, offset: 1, scale: 1 }), null); assert.equal(sync.fromAnnotationSync({ confirmed: true, offset: 1, scale: 1 }).status, 'annotation_confirmed');
  assert.equal(sync.needsSeek(10, 10.2), false); assert.equal(sync.needsSeek(10, 10.4), true);
  assert.equal(sync.videoAvailability(sync.manualOffset(-5), 3, 60).available, false); assert.equal(sync.videoAvailability(sync.unsynced(), 70, 60).reason, 'after_video_end');
  const led = sync.ledSensorTimes({ groups: [{ index: 0, complete: true, first_rising_device_ms: 5030 }, { index: 1, complete: true, first_rising_device_ms: 65030 }] }, 5000);
  close(led.anchors[0].data_t, 0.03); close(led.anchors[1].data_t, 60.03); assert.equal(sync.ledSensorTimes({ groups: [] }, null).ok, false);
});

// ─── 整條流程：合成 ZIP 對標準答案 ───────────────────────────────────────
const zipBytes = new Uint8Array(readFileSync(join(FIX, 'SYNTHETIC_replay_demo_v0.2.zip')));
const expected = JSON.parse(readFileSync(join(FIX, 'expected.json'), 'utf8'));
async function loadArchive() {
  const z = await openZip(zipBytes);
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: e.path, size: e.size })), read: p => z.read(z.entries.find(e => e.path === p)), zipName: 'SYNTHETIC_replay_demo_v0.2.zip' });
  const runs = arch.measurements.map(m => evaluateRun(m, { roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) }));
  return { arch, runs };
}
const archP = loadArchive();

test('合成 ZIP：每個情境的逐次結果都等於產生器注入的標準答案', async () => {
  const { arch, runs } = await archP;
  assert.equal(arch.errors.length, 0, JSON.stringify(arch.errors));
  for (const sc of expected.scenarios.filter(x => !x.annotation)) {
    const run = runs.find(r => r.dir.endsWith(sc.dir));
    assert.ok(run, `找不到 ${sc.dir}`); assert.equal(run.date, sc.date);
    for (const exp of sc.strokes) {
      const s = run.result.strokes[exp.stroke - 1]; assert.ok(s, `${sc.dir} stroke ${exp.stroke}`);
      if (exp.imu) assert.equal(s.imu.status, exp.imu, `${sc.dir} S${exp.stroke} imu`);
      if (exp.emg) assert.equal(s.emg.status, exp.emg, `${sc.dir} S${exp.stroke} emg`);
      assert.equal(s.final, exp.final, `${sc.dir} S${exp.stroke} final`);
      if (exp.direction) { const ep = run.result.imu.episodes.find(e => e.triggered && s.imu.episode_ids.includes(e.id)); assert.equal(ep.direction, exp.direction); }
    }
    assert.equal(run.result.counts.imu_alerts, sc.imu_alerts, `${sc.dir} imu_alerts`);
    if (sc.baseline_roll !== undefined) close(run.result.imu.baseline.value, sc.baseline_roll, 0.15);
  }
});
test('合成 ZIP：短暫尖峰被記錄但不觸發；停更的區段是資料不足而非正常', async () => {
  const { runs } = await archP;
  const r2 = runs.find(r => r.dir.endsWith('2026-11-21/run2')); assert.ok(r2.result.imu.transient_count >= 1);
  const r3 = runs.find(r => r.dir.endsWith('2026-11-22/run1')); assert.equal(r3.result.strokes[3].imu.status, 'insufficient'); assert.ok(r3.result.imu.gaps.length >= 1);
});
test('合成 ZIP：缺 RMS 的舊格式只影響 EMG；缺 IMU 檔只影響 IMU（保留可用通道）', async () => {
  const { runs } = await archP;
  const legacy = runs.find(r => r.dir.endsWith('run1-legacy-emg')); assert.equal(legacy.validity.emg.status, 'invalid'); assert.equal(legacy.validity.imu.usable, true); assert.equal(legacy.result.counts.imu_alerts, 1);
  const emgOnly = runs.find(r => r.dir.endsWith('run2-emg-only')); assert.equal(emgOnly.validity.imu.status, 'missing'); assert.equal(emgOnly.validity.emg.usable, true); assert.ok(emgOnly.result.strokes.some(s => s.emg.status === 'clear'));
});
test('合成 ZIP：標註專案——品質標籤不分段（用模板），動作／休息標籤經對應後用於分段；兩者 IMU 結果一致', async () => {
  const { runs } = await archP;
  const q = runs.find(r => r.stem === 'SYN-ANN-QUALITY'), s = runs.find(r => r.stem === 'SYN-ANN-SEGMENTS');
  assert.equal(q.segmentation.source, 'template'); assert.equal(s.segmentation.source, 'annotation');
  assert.deepEqual(q.result.strokes.map(x => x.final), s.result.strokes.map(x => x.final));
  assert.equal(q.label_comparison.length, 5); assert.equal(q.label_comparison.find(c => c.label === '軀幹擺動偏差').alert_overlap, true);
  assert.equal(q.label_comparison.filter(c => c.alert_overlap).length, 1);
});
test('合成 ZIP：同一規則、同一組參數；每次測量有自己的 baseline（[R9][R10]）', async () => {
  const { runs } = await archP;
  assert.ok(runs.every(r => r.result.rules_version === 'LiftSync Warning Rules V0.1' && Object.keys(r.result.params_overridden).length === 0));
  const baselines = runs.map(r => r.result.imu.baseline?.value).filter(v => v != null);
  assert.ok(new Set(baselines.map(v => Math.round(v))).size >= 3, 'baseline 各不相同：' + baselines.map(v => v.toFixed(1)));
  assert.equal(new Set(runs.map(r => r.date)).size, 3);
});
test('合成資料標示：路徑含 SYNTHETIC 或 Session 宣告模擬 → synthetic', async () => { const { runs } = await archP; assert.ok(runs.every(r => r.synthetic)); });
test('追溯：警示帶列號／行號；逐次資料列含公式輸入；CSV 欄位完整', async () => {
  const { runs } = await archP;
  const r = runs.find(x => x.dir.endsWith('2026-11-21/run2'));
  const a = alertList(r).filter(x => x.kind === 'imu_roll'); assert.equal(a.length, 1); assert.ok(a[0].ref.line_from >= 2 && a[0].ref.row_to >= a[0].ref.row_from); assert.ok(a[0].t > 33 && a[0].t < 35);
  const rows = strokeRows(r); assert.equal(rows.length, 5); assert.ok(rows.every(x => x.emg_active_median > x.emg_rest_p95)); assert.ok(rows[2].imu_max_abs_delta_deg > 20);
  const row = runRow(r); for (const h of RUN_HEADERS) assert.ok(h in row, h);
  assert.equal(row.imu_alert_count, 1); assert.match(row.per_stroke, /S3:IMU 角度偏移提醒/);
});
test('日期彙總、研究證據與報告（只輸出描述統計，帶免責聲明）', async () => {
  const { runs } = await archP;
  const ds = dateSummary(runs); assert.deepEqual(ds.map(d => d.date), ['2026-11-21', '2026-11-22', '2026-11-23']);
  assert.equal(ds[0].imu_alerts, 1); assert.equal(ds[1].imu_alerts, 2);
  const ev = researchEvidence(runs); assert.equal(ev.q3.alerts.length, runs.reduce((s, r) => s + r.result.counts.imu_alerts, 0)); assert.equal(ev.q4.available, true);
  const md = qualityReportMarkdown(runs); assert.match(md, /LiftSync Warning Rules V0\.1/); assert.match(md, /不代表姿勢正確/); assert.match(md, /Q4/); assert.ok(!/undefined|NaN/.test(md));
});
test('評估不修改測量資料；同樣輸入重複評估結果相同；IMU 偏移為人工設定並標示未驗證', async () => {
  const z = await openZip(zipBytes);
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: e.path, size: e.size })), read: p => z.read(z.entries.find(e => e.path === p)) });
  const m = arch.measurements.find(x => x.dir.endsWith('2026-11-21/run2'));
  const snap = JSON.stringify(m.series.roll.v.slice(0, 50));
  const a = evaluateRun(m), b = evaluateRun(m);
  assert.deepEqual(a.result, b.result); assert.equal(JSON.stringify(m.series.roll.v.slice(0, 50)), snap);
  const shifted = evaluateRun(m, { imuOffsetS: 0.5 }); assert.equal(shifted.axis.sync, 'manual_offset_unverified'); assert.match(shifted.axis.sync_zh, /未驗證/);
  const withDate = evaluateRun(m, { dateOverride: '2026-12-01' }); assert.equal(withDate.date, '2026-12-01'); assert.equal(withDate.date_source, 'manual_override');
  assert.throws(() => evaluateRun(m, { overrides: { roll_threshold_deg: 25 } }), /不可覆寫/);
});
test('重新指派檔案：可在配對錯誤時手動指定 EMG／IMU', async () => {
  const z = await openZip(zipBytes);
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: e.path, size: e.size })), read: p => z.read(z.entries.find(e => e.path === p)) });
  const m = arch.measurements.find(x => x.dir.endsWith('2026-11-21/run1'));
  assert.ok(m.inferred_pairing);
  const emgPath = m.files.emg.path, imuPath = m.files.imu.path;
  const m2 = rebuildMeasurement(arch, m, { emg: emgPath, imu: null });
  assert.equal(m2.validity.imu.status, 'missing'); assert.equal(m2.series.roll, null);
  const m3 = rebuildMeasurement(arch, m, { emg: emgPath, imu: imuPath });
  assert.equal(m3.validity.imu.usable, true);
});
test('單一損壞檔案不影響其他檔案；錯誤列出', async () => {
  const z = makeZip([{ path: 'd/emg_features.csv', data: 'this is not,a valid\nfile' }, { path: 'd/imu.csv', data: readFileSync(join(HERE, '../app/data/synthetic/research/SYN_A_imu_9col.csv')) }]);
  const zz = await openZip(z);
  const arch = await analyzeArchive({ entries: zz.entries.map(e => ({ path: e.path, size: e.size })), read: p => zz.read(zz.entries.find(e => e.path === p)) });
  assert.ok(arch.errors.length >= 1); assert.equal(arch.measurements.length, 1); assert.equal(arch.measurements[0].validity.imu.usable, true);
});

// ─── 回放狀態（純函式）─────────────────────────────────────────────────
import { nearestIndex, sampleAt, phaseAt, liveAt, stepAlert, stepStroke, viewSeries, runDuration, clamp } from '../app/replay/playback.mjs';
test('回放：最近樣本、資料中斷時回傳 null、階段與警示狀態', async () => {
  assert.equal(nearestIndex([0, 1, 2, 3], 1.4), 1); assert.equal(nearestIndex([0, 1, 2, 3], 1.6), 2); assert.equal(nearestIndex([], 1), -1); assert.equal(nearestIndex([0, null, 2], 1.2), 2);
  const s = { t: [0, 0.1, 0.2, 5], v: [1, 2, 3, 4], lines: [2, 3, 4, 5] };
  assert.equal(sampleAt(s, 0.12, 0.3).v, 2); assert.equal(sampleAt(s, 2.5, 0.3), null, '缺口中間不內插'); assert.equal(sampleAt(null, 1, 1), null);
  const z = await openZip(zipBytes);
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: e.path, size: e.size })), read: p => z.read(z.entries.find(e => e.path === p)) });
  const m = arch.measurements.find(x => x.dir.endsWith('2026-11-21/run2')); const run = evaluateRun(m); const vs = viewSeries(m, run);
  assert.equal(phaseAt(run.segmentation, 5).phase, 'baseline'); assert.equal(phaseAt(run.segmentation, 33).stroke, 3); assert.equal(phaseAt(run.segmentation, 18).phase, 'rest'); assert.equal(phaseAt(run.segmentation, 500).phase, 'none');
  const inAlert = liveAt(run, vs, 34.2); assert.equal(inAlert.imu_state.code, 'alert'); assert.ok(Math.abs(inAlert.delta) > 20); assert.equal(inAlert.stroke.final, 'imu_alert');
  const before = liveAt(run, vs, 12); assert.equal(before.imu_state.code, 'not_in_alert'); assert.match(before.imu_state.zh, /不代表姿勢正確/);
  assert.ok(before.rms > 0 && before.roll_line >= 2);
  const al = alertList(run); assert.ok(stepAlert(al, 0, 1) > 33 && stepAlert(al, 34, 1) === null && stepAlert(al, 40, -1) < 34);
  { const first = stepAlert(al, 0, 1); assert.ok(first > 0); const second = stepAlert(al, first, 1); assert.ok(second === null || second > first, '從跳轉目標再按下一個不可停在原地'); assert.equal(stepAlert(al, first, -1), null); }
  assert.equal(stepStroke(run, 0, 1), 10); assert.equal(stepStroke(run, 10, 1), 20); assert.equal(stepStroke(run, 10, -1), null);
  assert.ok(runDuration(vs, run) > 69 && runDuration(vs, run) < 75); assert.equal(clamp(9, 0, 5), 5);
  const sh = viewSeries(m, evaluateRun(m, { imuOffsetS: 1 })); close(sh.roll.t[10], m.series.roll.t[10] + 1);
});
