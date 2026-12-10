#!/usr/bin/env node
// 產生 Replay V0.2 的「合成」歷史資料 ZIP（SYNTHETIC，非人體量測；日期刻意使用 2026-11-21/22/23，
// 不是使用者實驗日 12/01、12/04、12/08，避免被誤認為真實紀錄）。
// EMG/Session 檔直接呼叫上游 serial.mjs／dual-core.mjs 產生（欄位與時間語意與上游一致；上游只讀不改）。
// 每個情境的「預期結果」寫在 expected.json，作為規則引擎與整條匯入流程的標準答案。
//
// 用法：node scripts/make-replay-fixtures.mjs [--upstream ../reference/upstream/web] [--check]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { mulberry32, gaussian } from '../app/domain/prng.mjs';
import { makeZip } from './lib/zip-writer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const UPSTREAM = resolve(HERE, '..', arg('upstream', '../reference/upstream/web'));
const OUT = resolve(HERE, '../app/data/synthetic/replay');
const CHECK = process.argv.includes('--check');
const EXPECTED_BLOBS = { 'serial.mjs': '9f436e1423b7426fbf5929bd35e25c38e6006bf0', 'dual-core.mjs': 'edfe15afdaa442aa1ce6b9973c1953ab74403e36' };
const blob = buf => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
const upstreamBlobs = {};
for (const f of [...Object.keys(EXPECTED_BLOBS), 'rowing-cues.mjs']) {
  const p = join(UPSTREAM, f);
  if (!existsSync(p)) { console.error(`找不到上游參考檔 ${p}。請以 --upstream 指定上游 web/ 目錄（唯讀）。`); process.exit(2); }
  upstreamBlobs[f] = blob(readFileSync(p));
  if (EXPECTED_BLOBS[f] && upstreamBlobs[f] !== EXPECTED_BLOBS[f]) { console.error(`${f} 的 blob 與預期不同；上游格式可能已變更，停止產生。`); process.exit(3); }
}
const up = f => import(pathToFileURL(join(UPSTREAM, f)).href);
const { NanoRecorder } = await up('serial.mjs');
const { IMUProtocol, makeSession, addSample, exportSessionFiles } = await up('dual-core.mjs');
const { ROW_PLAN, rowingPhase } = await up('rowing-cues.mjs');

const FIRMWARE = 'emg_mav_rms_v0.1';
const clip = v => Math.max(0, Math.min(1023, Math.round(v)));
const r3 = v => Number(v.toFixed(3));
const STROKES = 5;
const strokeAt = t => (t >= 10 && t < 60 ? Math.floor((t - 10) / 10) + 1 : 0); // 1..5（含該次動作與休息）

/** EMG 回合。ampOf(strokeIndex) → 動作時雜訊標準差（ADC counts）。 */
function emgLines({ seed, baseline = 512, ampOf, rest = 3.5, deviceStart = 5000, dtMs = 16.68, durationMs = 72000, ledEvents = true }) {
  const rand = mulberry32(seed);
  const lines = [{ hostOffset: 0, line: `R,${FIRMWARE},${baseline}` }];
  const n = Math.floor(durationMs / dtMs);
  let eventId = 0;
  for (let k = 0; k < n; k++) {
    const ms = Math.round(deviceStart + k * dtMs + rand() * 0.6);
    const t = (ms - deviceStart) / 1000;
    const p = rowingPhase(t);
    let sd = rest;
    if (p.phase === 'action') { const u = ((t - 10) % 10) / 7; sd = rest + ampOf(strokeAt(t)) * Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 0.7; }
    const reads = [];
    for (let j = 0; j < 32; j++) reads.push(clip(baseline + gaussian(rand) * sd));
    const x = reads.map(v => v - baseline);
    const mav = x.reduce((s, v) => s + Math.abs(v), 0) / 32, rms = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / 32);
    const adc = Math.round(reads.reduce((s, v) => s + v, 0) / 32);
    const lo = Math.min(...reads), hi = Math.max(...reads), low = reads.filter(v => v <= 10).length, high = reads.filter(v => v >= 1000).length;
    lines.push({ hostOffset: ms, line: `D,${k},${ms},${adc},${baseline},${adc - baseline}` });
    lines.push({ hostOffset: ms, line: `F,${k},${ms},${r3(mav)},${r3(Math.max(rms, mav))},${lo},${hi},${low},${high}` });
    if (ledEvents) for (const start of [0, 60]) for (let f = 0; f < 6; f++) {
      const em = deviceStart + start * 1000 + 30 + f * 200;
      if (em > ms - dtMs && em <= ms) lines.push({ hostOffset: em, line: `E,${eventId++},${em},${f % 2 === 0 ? 1 : 0}` });
    }
  }
  return lines;
}
function usbRecording({ seed, ampOf, wallIso }) {
  const rec = new NanoRecorder();
  const lines = emgLines({ seed, ampOf });
  const hostBase = 81234.5, jitter = mulberry32(seed + 7);
  rec.consume(lines[0].line, hostBase); rec.start(hostBase + 1, wallIso);
  let last = hostBase + 1;
  for (const l of lines.slice(1)) { last = Math.max(last + 0.01, hostBase + l.hostOffset + 2 + jitter() * 6); rec.consume(l.line, last); }
  rec.finish('completed', hostBase + 80000);
  return rec.exportFiles();
}

/**
 * IMU（10 Hz）。roll = baselineRoll + 動作時的小幅正常擺動 + 注入的偏移（excursions）。
 * excursion: {from, to, delta}（疊加在 baseline 與正常擺動之上的度數；0.15 s 線性進出）。注意 normalSwing（動作中約 +6°）也會疊加，淨偏移 = delta + 擺動。drop: [{from,to}] 刪除樣本（模擬停更）。
 */
function imuSeries({ seed, baselineRoll, excursions = [], drop = [], deviceStart = 120000, dtMs = 100, normalSwing = 6 }) {
  const rand = mulberry32(seed);
  const rows = [];
  for (let k = 0; k < 730; k++) {
    const ms = deviceStart + k * dtMs + Math.round(rand() * 4);
    const t = (ms - deviceStart) / 1000, p = rowingPhase(t);
    const u = p.phase === 'action' ? Math.sin(Math.PI * Math.min(1, ((t - 10) % 10) / 7)) : 0;
    let d = normalSwing * u;
    for (const e of excursions) { const ramp = 0.15; const w = Math.max(0, Math.min(1, Math.min((t - e.from) / ramp, (e.to - t) / ramp))); d += e.delta * w; }
    const pitch = 4 + 38 * u + gaussian(rand) * 0.6, roll = baselineRoll + d + gaussian(rand) * 0.5;
    if (drop.some(x => t >= x.from && t < x.to)) continue;
    rows.push({ ms, t, pitch, roll, u });
  }
  return rows;
}
const rawImuLines = (rows, nine, seed) => {
  const rand = mulberry32(seed + 99);
  return rows.map(r => {
    const f = v => v.toFixed(2); const cols = [r.ms, f(r.pitch), f(r.roll)];
    if (nine) { const pr = r.pitch * Math.PI / 180; cols.push((-Math.sin(pr) + gaussian(rand) * 0.02).toFixed(3), (gaussian(rand) * 0.02).toFixed(3), (Math.cos(pr) + gaussian(rand) * 0.02).toFixed(3), (gaussian(rand) * 2).toFixed(2), (r.u * 40 * Math.cos(r.t * 2) + gaussian(rand) * 2).toFixed(2), (gaussian(rand) * 2).toFixed(2)); }
    return cols.join(',');
  }).join('\n') + '\n';
};

/** 上游 Session 匯出（kind=demo）：EMG＋IMU 共用瀏覽器接收時間軸。 */
function sessionRecording({ seed, ampOf, id, startedAt, imuRows }) {
  const s = makeSession('demo', 50000);
  s.id = id; s.started_at = startedAt;
  s.cue_protocol = { name: 'rowing_still10_5x7s_3s_still10_v2', initial_still_s: 10, final_still_s: 10, repetitions: 5, action_s: 7, rest_s: 3, duration_s: 70, meaning: 'scheduled_instructions_not_observed_action' };
  const rec = new NanoRecorder(); const lines = emgLines({ seed, ampOf, deviceStart: 9000, ledEvents: false });
  const jitter = mulberry32(seed + 11);
  rec.consume(lines[0].line, 50000);
  let last = 50000;
  for (const l of lines.slice(1)) {
    const host = last = Math.max(last + 0.01, 50000 + (l.hostOffset - 9000) + 3 + jitter() * 5);
    const r = rec.consume(l.line, host);
    if (r.kind === 'feature') addSample(s, 'emg', { ...r.row, host_rx_monotonic_ms: host, device_epoch: 1 });
  }
  const imu = new IMUProtocol(); let lastI = 50000;
  for (const line of rawImuLines(imuRows, true, seed).trimEnd().split('\n')) {
    const ms = Number(line.split(',')[0]);
    const host = lastI = Math.max(lastI + 0.01, 50000 + (ms - 120000) + 9 + jitter() * 12);
    const r = imu.consume(line, host);
    if (r.kind === 'sample') addSample(s, 'imu', { ...r.row, device_epoch: 1 });
  }
  for (const cue of ROW_PLAN) s.markers.push({ t: cue.t + 0.03, planned_t: cue.t, label: cue.label, phase: cue.phase, repetition: cue.rep, kind: 'protocol_cue_not_observed_action' });
  s.markers = s.markers.filter(m => m.t <= s.duration);
  return exportSessionFiles(s);
}

/** 標註專案（musclementor_annotations_v1）：內嵌 EMG/IMU 逐筆資料＋clips。 */
function annotationProject({ seed }) {
  const rand = mulberry32(seed);
  const emg = [], imu = [];
  for (let k = 0; k < 4200; k++) {
    const t = k * 0.01668; const p = rowingPhase(t); const u = p.phase === 'action' ? Math.sin(Math.PI * Math.min(1, ((t - 10) % 10) / 7)) : 0;
    const sd = 3.5 + 45 * u ** 0.7; const rms = Math.sqrt(3.5 ** 2 + (sd - 3.5) ** 2) * (1 + gaussian(rand) * 0.05);
    emg.push({ t: r3(t), seq: k, emg_adc: 512, baseline: 512, difference: 0, mav_adc: r3(rms * 0.8), rms_adc: r3(Math.max(rms, rms * 0.8)), raw_min: 480, raw_max: 540, count_le10: 0, count_ge1000: 0, device_ms: 5000 + Math.round(t * 1000) });
  }
  for (let k = 0; k < 700; k++) {
    const t = k * 0.1; const p = rowingPhase(t); const u = p.phase === 'action' ? Math.sin(Math.PI * Math.min(1, ((t - 10) % 10) / 7)) : 0;
    let roll = 1 + 5 * u + gaussian(rand) * 0.4; if (t >= 31 && t < 32.4) roll += 24; // stroke 3 注入 +24°
    imu.push({ t: r3(t), pitch: r3(4 + 38 * u), roll: r3(roll), seq: k });
  }
  const mkClip = (id, start, end, label, quality = 'usable') => ({ id, start, end, reviewed: true, quality, label, history: [] });
  const quality = [mkClip('q1', 11, 16, '可接受'), mkClip('q2', 21, 26, '可接受'), mkClip('q3', 30.5, 36, '軀幹擺動偏差'), mkClip('q4', 41, 46, '可接受'), mkClip('q5', 51, 56, '可接受')];
  const segs = [mkClip('a0', 0, 10, '靜止')];
  for (let i = 0; i < STROKES; i++) { segs.push(mkClip(`a${i + 1}`, 10 + i * 10, 17 + i * 10, '動作'), mkClip(`r${i + 1}`, 17 + i * 10, 20 + i * 10, '休息')); }
  const base = (id, clips) => ({ id, duration: 70, role: 'train', source: 'simulated', exercise: 'SYNTHETIC rowing', placement: 'SYNTHETIC', emg, imu, clips, sync: { confirmed: false, offset: 0, scale: 1, method: null }, imu_offset_s: 0, channels_aligned: true, files: {} });
  return { schema: 'musclementor_annotations_v1', id: 'SYNTHETIC-annotation-project', labels: ['可接受', '軀幹擺動偏差', '其他偏差', '靜止', '動作', '休息'], definitions: {}, sessions: [base('SYN-ANN-QUALITY', quality), base('SYN-ANN-SEGMENTS', segs)], model: null, audit: [] };
}

// ─── 情境（標準答案寫在 expected）─────────────────────────────────────────
const files = []; // {path, data}
const expected = { schema: 'liftsync-replay-fixtures-expected-v0.2', notice: 'SYNTHETIC 合成資料；預期值是產生器注入的事實，不是量測結果。', scenarios: [] };
const strong = () => 40;
const put = (path, data) => files.push({ path, data });
const putUsb = (dir, rec) => { for (const n of ['emg_features.csv', 'samples.csv', 'emg_compatible.csv', 'events.csv']) put(`${dir}/${n}`, rec[n]); put(`${dir}/metadata.json`, rec['metadata.json']); };
const ROOT = 'SYNTHETIC_replay_demo';

// 2026-11-21 run1：乾淨（無注入偏移；Roll 最大約 +6°）
{
  const rec = usbRecording({ seed: 5101, ampOf: strong, wallIso: '2026-11-21T01:00:00.000Z' });
  const dir = `${ROOT}/2026-11-21/run1`; putUsb(dir, rec);
  put(`${dir}/imu_raw.csv`, rawImuLines(imuSeries({ seed: 6101, baselineRoll: 2 }), true, 6101));
  expected.scenarios.push({ dir, date: '2026-11-21', baseline_roll: 2, strokes: [1, 2, 3, 4, 5].map(i => ({ stroke: i, imu: 'none', emg: 'clear', final: 'none' })), imu_alerts: 0, note: '無注入偏移' });
}
// 2026-11-21 run2：stroke3 +26° 持續 1.5 s（觸發）；stroke4 +26° 只有 0.2 s（短暫尖峰，不觸發）
{
  const rec = usbRecording({ seed: 5102, ampOf: strong, wallIso: '2026-11-21T01:10:00.000Z' });
  const dir = `${ROOT}/2026-11-21/run2`; putUsb(dir, rec);
  put(`${dir}/imu_raw.csv`, rawImuLines(imuSeries({ seed: 6102, baselineRoll: 2, excursions: [{ from: 33.5, to: 35.0, delta: 26 }, { from: 43.0, to: 43.2, delta: 26 }] }), true, 6102));
  expected.scenarios.push({ dir, date: '2026-11-21', baseline_roll: 2, strokes: [{ stroke: 1, final: 'none' }, { stroke: 2, final: 'none' }, { stroke: 3, imu: 'alert', direction: 'positive', final: 'imu_alert' }, { stroke: 4, imu: 'none', final: 'none', transient: true }, { stroke: 5, final: 'none' }], imu_alerts: 1, note: 'stroke3 觸發；stroke4 的 0.2 s 尖峰（含 0.15 s 進出斜坡）不觸發' });
}
// 2026-11-22 run1：Session 匯出。baseline +8°；stroke2 −24°（負向觸發）；stroke4 IMU 停更 2.5 s（資料不足）；stroke5 EMG 微弱＋Roll +22°（雙項）
{
  const rows = imuSeries({ seed: 6201, baselineRoll: 8, excursions: [{ from: 22.0, to: 23.4, delta: -28 }, { from: 54.0, to: 55.4, delta: 22 }], drop: [{ from: 42.0, to: 44.5 }] });
  const rec = sessionRecording({ seed: 5201, ampOf: i => (i === 5 ? 0.4 : 40), id: 'liftsync_SYN_20261122', startedAt: '2026-11-22T02:00:00.000Z', imuRows: rows });
  const dir = `${ROOT}/2026-11-22/run1`;
  for (const n of ['session.json', 'emg_features.csv', 'imu.csv', 'markers.csv', 'integrated.csv', 'events.csv', 'metadata.json']) if (rec[n] !== undefined) put(`${dir}/${n}`, rec[n]);
  expected.scenarios.push({ dir, date: '2026-11-22', baseline_roll: 8, strokes: [{ stroke: 1, final: 'none' }, { stroke: 2, imu: 'alert', direction: 'negative', final: 'imu_alert' }, { stroke: 3, final: 'none' }, { stroke: 4, imu: 'insufficient', final: 'insufficient' }, { stroke: 5, imu: 'alert', emg: 'weak', final: 'both' }], imu_alerts: 2, note: '負向觸發（注入 −28°，疊加該次動作約 +5° 的正常擺動，淨值約 −22.5°）；IMU 停更不得判正常；EMG 微弱＋IMU 觸發＝雙項警示' });
}
// 2026-11-23 run1：只有舊版 EMG 相容檔（無 RMS）＋IMU（stroke1 +21.5° 觸發）
{
  const rec = usbRecording({ seed: 5301, ampOf: strong, wallIso: '2026-11-23T01:00:00.000Z' });
  const dir = `${ROOT}/2026-11-23/run1-legacy-emg`;
  put(`${dir}/emg_compatible.csv`, rec['emg_compatible.csv']); put(`${dir}/events.csv`, rec['events.csv']);
  put(`${dir}/imu_raw.csv`, rawImuLines(imuSeries({ seed: 6301, baselineRoll: -3, excursions: [{ from: 12.0, to: 13.0, delta: 21.5 }] }), false, 6301));
  expected.scenarios.push({ dir, date: '2026-11-23', baseline_roll: -3, strokes: [{ stroke: 1, imu: 'alert', emg: 'insufficient', final: 'imu_alert' }, { stroke: 2, imu: 'none', emg: 'insufficient', final: 'insufficient' }, { stroke: 3, final: 'insufficient' }, { stroke: 4, final: 'insufficient' }, { stroke: 5, final: 'insufficient' }], imu_alerts: 1, note: '舊版 EMG 沒有 RMS → EMG 資料不足（不推算）；IMU 仍分析' });
}
// 2026-11-23 run2：只有 EMG（沒有 IMU 檔）
{
  const rec = usbRecording({ seed: 5302, ampOf: i => (i === 2 ? 0.3 : 40), wallIso: '2026-11-23T01:10:00.000Z' });
  const dir = `${ROOT}/2026-11-23/run2-emg-only`; putUsb(dir, rec);
  expected.scenarios.push({ dir, date: '2026-11-23', strokes: [{ stroke: 1, imu: 'insufficient', emg: 'clear', final: 'insufficient' }, { stroke: 2, imu: 'insufficient', emg: 'weak', final: 'insufficient' }], imu_alerts: 0, note: '沒有 IMU 檔 → IMU 資料不足；EMG 仍個別評估（stroke2 微弱）' });
}
// 2026-11-23 標註專案
{
  const dir = `${ROOT}/2026-11-23/annotation`;
  put(`${dir}/annotations.json`, JSON.stringify(annotationProject({ seed: 5401 }), null, 2) + '\n');
  expected.scenarios.push({ dir, date: '2026-11-23', note: '標註專案：SYN-ANN-QUALITY（品質標籤；分段改用模板）與 SYN-ANN-SEGMENTS（靜止／動作／休息標籤，經使用者對應後用於分段）。Roll +24° 持續 1.4 s 位於 stroke3。', annotation: true });
}

const zipBytes = makeZip(files.map(f => ({ path: f.path, data: f.data })));
const sha = createHash('sha256').update(zipBytes).digest('hex');
const manifest = { schema: 'liftsync-replay-fixtures-v0.2', notice: 'SYNTHETIC 合成資料：非人體量測，日期為虛構，不可作為研究結果或動作標準。', generator: { name: 'liftsync-research-lab/make-replay-fixtures', version: '0.2.0', prng: 'mulberry32 + Box-Muller', upstream_blobs: upstreamBlobs },
  zip: { file: 'SYNTHETIC_replay_demo_v0.2.zip', bytes: zipBytes.length, sha256: sha }, files: files.map(f => { const b = Buffer.from(f.data); return { path: f.path, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') }; }) };
const manifestText = JSON.stringify(manifest, null, 2) + '\n', expectedText = JSON.stringify(expected, null, 2) + '\n';

if (CHECK) {
  let bad = 0;
  const cmp = (name, buf) => { const p = join(OUT, name); const same = existsSync(p) && Buffer.compare(readFileSync(p), Buffer.from(buf)) === 0; if (!same) { bad++; console.error('不同：', name); } };
  cmp(manifest.zip.file, zipBytes); cmp('manifest.json', manifestText); cmp('expected.json', expectedText);
  console.log(bad ? `可重現性檢查失敗：${bad} 個檔案不同` : `可重現性檢查通過：ZIP（${files.length} 個檔案）、manifest、expected 位元組相同`);
  process.exit(bad ? 1 : 0);
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, manifest.zip.file), zipBytes); writeFileSync(join(OUT, 'manifest.json'), manifestText); writeFileSync(join(OUT, 'expected.json'), expectedText);
console.log(`已寫入 ${manifest.zip.file}（${(zipBytes.length / 1024).toFixed(0)} KiB，${files.length} 個檔案，sha256 ${sha.slice(0, 16)}…）→ ${OUT}`);
