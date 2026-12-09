#!/usr/bin/env node
// 產生 Research Lab 的合成驗證資料（SYNTHETIC，非人體量測）。
// 格式忠實度：直接呼叫上游 serial.mjs（NanoRecorder／NanoProtocol）與 dual-core.mjs（IMUProtocol、makeSession、
// addSample、exportSessionFiles）產生檔案，因此欄位順序、時間語意與上游完全相同。上游程式碼只讀取、不修改、不收錄。
//
// 用法：node scripts/make-research-fixtures.mjs [--upstream ../reference/upstream/web] [--check]
//   --check 只重新產生並比對既有檔案，不寫檔（驗證可重現性）。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { mulberry32, gaussian } from '../app/domain/prng.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const UPSTREAM = resolve(HERE, '..', arg('upstream', '../reference/upstream/web'));
const OUT = resolve(HERE, '../app/data/synthetic/research');
const CHECK = process.argv.includes('--check');

// 上游檔案的 Git blob SHA-1：d8d2519 與 6347c8f（2026-12-08 main）相同。不同則拒絕產生，避免格式漂移。
export const UPSTREAM_BLOBS = Object.freeze({
  'serial.mjs': '9f436e1423b7426fbf5929bd35e25c38e6006bf0',
  'dual-core.mjs': 'edfe15afdaa442aa1ce6b9973c1953ab74403e36',
  'rowing-cues.mjs': null, // 只用於提示時程；於執行時記錄實際 blob
});
const blob = buf => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
const upstreamBlobs = {};
for (const f of Object.keys(UPSTREAM_BLOBS)) {
  const p = join(UPSTREAM, f);
  if (!existsSync(p)) { console.error(`找不到上游參考檔 ${p}。請以 --upstream 指定上游 web/ 目錄（唯讀）。`); process.exit(2); }
  upstreamBlobs[f] = blob(readFileSync(p));
  if (UPSTREAM_BLOBS[f] && upstreamBlobs[f] !== UPSTREAM_BLOBS[f]) { console.error(`${f} 的 blob ${upstreamBlobs[f]} 與預期 ${UPSTREAM_BLOBS[f]} 不同；上游格式可能已變更，停止產生。`); process.exit(3); }
}
const up = f => import(pathToFileURL(join(UPSTREAM, f)).href);
const { NanoRecorder } = await up('serial.mjs');
const { IMUProtocol, makeSession, addSample, exportSessionFiles } = await up('dual-core.mjs');
const { ROW_PLAN, rowingPhase } = await up('rowing-cues.mjs');

export const GENERATOR = { name: 'liftsync-research-lab/make-research-fixtures', version: '0.1.0', prng: 'mulberry32 + Box-Muller', upstream_blobs: upstreamBlobs };
const FIRMWARE = 'emg_mav_rms_v0.1';
const clip = v => Math.max(0, Math.min(1023, Math.round(v)));
const r3 = v => Number(v.toFixed(3));

/**
 * 以 70 秒提示協議產生一個合成 EMG 回合（板端 32 讀值窗 → D/F 行）。
 * amp：動作時的雜訊標準差（ADC counts）；rest：休息時標準差。
 */
function emgLines({ seed, baseline = 512, amp, rest = 3.5, deviceStart = 5000, dtMs = 16.68, durationMs = 72000, artifactAt = null, dropFeatureAtSeq = null, ledEvents = true }) {
  const rand = mulberry32(seed);
  const lines = [{ hostOffset: 0, line: `R,${FIRMWARE},${baseline}` }];
  const n = Math.floor(durationMs / dtMs);
  let eventId = 0;
  for (let k = 0; k < n; k++) {
    const ms = Math.round(deviceStart + k * dtMs + rand() * 0.6);
    const t = (ms - deviceStart) / 1000;
    const p = rowingPhase(t);
    let sd = rest;
    if (p.phase === 'action') { const u = ((t - 10) % 10) / 7; sd = rest + amp * Math.sin(Math.PI * Math.min(1, Math.max(0, u))) ** 0.7; }
    const reads = [];
    for (let j = 0; j < 32; j++) {
      let v = baseline + gaussian(rand) * sd;
      if (artifactAt !== null && t >= artifactAt && t < artifactAt + 0.4) v += (j % 4 === 0 ? 520 : 0); // 合成動作偽影：部分讀值衝到上端點
      reads.push(clip(v));
    }
    const x = reads.map(v => v - baseline);
    const mav = x.reduce((s, v) => s + Math.abs(v), 0) / 32, rms = Math.sqrt(x.reduce((s, v) => s + v * v, 0) / 32);
    const adc = Math.round(reads.reduce((s, v) => s + v, 0) / 32);
    const lo = Math.min(...reads), hi = Math.max(...reads), low = reads.filter(v => v <= 10).length, high = reads.filter(v => v >= 1000).length;
    lines.push({ hostOffset: ms, line: `D,${k},${ms},${adc},${baseline},${adc - baseline}` });
    if (k !== dropFeatureAtSeq) lines.push({ hostOffset: ms, line: `F,${k},${ms},${r3(mav)},${r3(Math.max(rms, mav))},${lo},${hi},${low},${high}` });
    if (ledEvents) for (const start of [0, 60]) for (let f = 0; f < 6; f++) {
      const em = deviceStart + start * 1000 + 30 + f * 200;
      if (em > ms - dtMs && em <= ms) lines.push({ hostOffset: em, line: `E,${eventId++},${em},${f % 2 === 0 ? 1 : 0}` });
    }
  }
  return lines;
}

function usbRecording({ seed, amp, wallIso, artifactAt, dropFeatureAtSeq }) {
  const rec = new NanoRecorder();
  const lines = emgLines({ seed, amp, artifactAt, dropFeatureAtSeq });
  const hostBase = 81234.5, jitter = mulberry32(seed + 7);
  rec.consume(lines[0].line, hostBase);
  rec.start(hostBase + 1, wallIso);
  let last = hostBase + 1;
  for (const l of lines.slice(1)) { last = Math.max(last + 0.01, hostBase + l.hostOffset + 2 + jitter() * 6); rec.consume(l.line, last); }  // 主機接收時間單調遞增
  rec.finish('completed', hostBase + 80000);
  return rec.exportFiles();
}

function imuLines({ seed, nine, deviceStart = 120000, dtMs = 100 }) {
  const rand = mulberry32(seed);
  const out = [];
  for (let k = 0; k < 730; k++) {
    const ms = deviceStart + k * dtMs + Math.round(rand() * 4);
    const t = (ms - deviceStart) / 1000, p = rowingPhase(t);
    const u = p.phase === 'action' ? Math.sin(Math.PI * Math.min(1, ((t - 10) % 10) / 7)) : 0;
    const pitch = 4 + 38 * u + gaussian(rand) * 0.6, roll = -2 + 6 * u + gaussian(rand) * 0.5;
    const f = v => v.toFixed(2);
    const cols = [ms, f(pitch), f(roll)];
    if (nine) {
      const pr = pitch * Math.PI / 180;
      cols.push((-Math.sin(pr) + gaussian(rand) * 0.02).toFixed(3), (gaussian(rand) * 0.02).toFixed(3), (Math.cos(pr) + gaussian(rand) * 0.02).toFixed(3),
        (gaussian(rand) * 2).toFixed(2), (u * 40 * Math.cos(t * 2) + gaussian(rand) * 2).toFixed(2), (gaussian(rand) * 2).toFixed(2));
    }
    out.push(cols.join(','));
  }
  return out;
}

/** 上游 Session（kind=demo → 來源 simulated）。EMG 與 IMU 以瀏覽器接收時間共用軸。 */
function sessionRecording({ seed, amp, id, startedAt, withImu = true, durationMs = 72000 }) {
  const s = makeSession('demo', 50000);
  s.id = id; s.started_at = startedAt;
  s.cue_protocol = { name: 'rowing_still10_5x7s_3s_still10_v2', initial_still_s: 10, final_still_s: 10, repetitions: 5, action_s: 7, rest_s: 3, duration_s: 70, meaning: 'scheduled_instructions_not_observed_action' };
  // EMG：透過上游 NanoProtocol 驗證過的 F 行
  const rec = new NanoRecorder(); const lines = emgLines({ seed, amp, deviceStart: 9000, ledEvents: false, durationMs });
  const jitter = mulberry32(seed + 11);
  rec.consume(lines[0].line, 50000);
  let last = 50000;
  for (const l of lines.slice(1)) {
    const host = last = Math.max(last + 0.01, 50000 + (l.hostOffset - 9000) + 3 + jitter() * 5);
    const r = rec.consume(l.line, host);
    if (r.kind === 'feature') addSample(s, 'emg', { ...r.row, host_rx_monotonic_ms: host, device_epoch: 1 });
  }
  if (withImu) {
    const imu = new IMUProtocol();
    let lastI = 50000;
    for (const line of imuLines({ seed: seed + 1, nine: true })) {
      const ms = Number(line.split(',')[0]);
      const host = lastI = Math.max(lastI + 0.01, 50000 + (ms - 120000) + 9 + jitter() * 12);
      const r = imu.consume(line, host);
      if (r.kind === 'sample') addSample(s, 'imu', { ...r.row, device_epoch: 1 });
    }
  }
  for (const cue of ROW_PLAN) s.markers.push({ t: cue.t + 0.03, planned_t: cue.t, label: cue.label, phase: cue.phase, repetition: cue.rep, kind: 'protocol_cue_not_observed_action' });
  s.markers = s.markers.filter(m => m.t <= s.duration);
  return exportSessionFiles(s);
}

// ─── 故障注入（在上游輸出之後以文字修改；註明每項注入） ─────────────────────
function injectEmgFaults(csv) {
  const lines = csv.trimEnd().split('\r\n'); const head = lines[0].split(','); const ix = k => head.indexOf(k);
  const rows = lines.slice(1).map(l => l.split(','));
  const log = [];
  for (const r of rows.slice(600, 606)) { r[ix('mav_adc')] = ''; r[ix('rms_adc')] = 'NaN'; } log.push('第 601–606 列：mav_adc 空白、rms_adc 為 NaN（缺值）');
  for (const r of rows.slice(1800, 2100)) { r[ix('baseline')] = '530'; r[ix('difference')] = String(Number(r[ix('emg_adc')]) - 530); } log.push('第 1801–2100 列：baseline 512→530（基準變化）');
  rows.splice(2500, 25); log.push('刪除原第 2501–2525 列（漏序 25 筆、時間缺口約 0.42 s）');
  for (const r of rows.slice(3200)) { r[ix('device_ms')] = String(Number(r[ix('device_ms')]) - 30000); r[ix('time_ms')] = String(Number(r[ix('time_ms')]) - 30000); } log.push('第 3201 列起 device_ms 倒退 30000 ms（時間重置）');
  return { text: [lines[0], ...rows.map(r => r.join(','))].join('\r\n') + '\r\n', log };
}
function legacyGround() {
  const rand = mulberry32(4401); const out = ['time_ms,emg_adc,baseline,difference'];
  for (let k = 0; k < 596; k++) out.push(`${Math.round(k * 14.1 + rand())},0,0,0`);
  return out.join('\r\n') + '\r\n';
}
function injectImuFaults(lines) {
  const out = lines.slice(); const log = [];
  out.splice(300, 20); log.push('刪除第 301–320 列（約 2 s 停更）');
  out[100] = out[100].split(',').map((v, i) => (i === 3 ? '' : v)).join(','); log.push('第 101 列：ax_g 空白');
  out[450] = out[450].split(',').map((v, i) => (i === 1 ? '999.00' : v)).join(','); log.push('第 451 列：pitch=999（超出 ±720）');
  return { text: out.join('\n') + '\n', log };
}

// ─── 產生 ────────────────────────────────────────────────────────────
const files = {}; const manifest = [];
const add = (name, text, meta) => { files[name] = text; manifest.push({ file: name, ...meta }); };
const SYN = { source_kind: 'synthetic', purpose: 'validation_fixture', contains_human_measurement: false };

const A = usbRecording({ seed: 2101, amp: 40, wallIso: '2026-12-09T02:00:00.000Z', artifactAt: 33.2, dropFeatureAtSeq: 1500 });
add('SYN_A_biceps_emg_features.csv', A['emg_features.csv'], { ...SYN, run: 'SYN-A', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', expected_format: 'emg_features_usb_v1', made_by: '上游 NanoRecorder.exportFiles', note: '含 33.2 s 合成偽影（近上端點）與 seq 1500 缺 F 行（上游協定行為：features 檔該序號缺列）。' });
add('SYN_A_biceps_emg_compatible.csv', A['emg_compatible.csv'], { ...SYN, run: 'SYN-A', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', expected_format: 'emg_legacy_4col', made_by: '上游 NanoRecorder.exportFiles（舊四欄相容檔）', note: '舊版四欄格式：只有平均 ADC、基準、差值。' });
add('SYN_A_imu_3col.csv', imuLines({ seed: 3101, nine: false }).join('\n') + '\n', { ...SYN, run: 'SYN-A', expected_format: 'imu_raw_3col', made_by: '本腳本（M5 三欄序列行格式；以上游 IMUProtocol 驗證）', note: '板端時鐘與 EMG 不同源，時間軸未同步。' });
const nineA = imuLines({ seed: 3102, nine: true });
add('SYN_A_imu_9col.csv', nineA.join('\n') + '\n', { ...SYN, run: 'SYN-A', expected_format: 'imu_raw_9col', made_by: '本腳本（M5 九欄序列行格式；以上游 IMUProtocol 驗證）', note: '同上，九欄含加速度（含重力）與角速度。' });
const B = sessionRecording({ seed: 2102, amp: 28, id: 'liftsync_SYN_B_20261209', startedAt: '2026-12-09T02:10:00.000Z' });
add('SYN_B_biceps_session.json', B['session.json'], { ...SYN, run: 'SYN-B', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', expected_format: 'session_json_v1', made_by: '上游 makeSession/addSample/exportSessionFiles（kind=demo，來源 simulated）', note: '含 70 秒提示協議標記（kind=protocol_cue_not_observed_action）。' });
add('SYN_B_biceps_emg_features_session.csv', B['emg_features.csv'], { ...SYN, run: 'SYN-B', expected_format: 'emg_features_session_v1', made_by: '上游 exportSessionFiles' });
add('SYN_B_imu_session.csv', B['imu.csv'], { ...SYN, run: 'SYN-B', expected_format: 'imu_csv_session_v1', made_by: '上游 exportSessionFiles' });
add('SYN_B_markers.csv', B['markers.csv'], { ...SYN, run: 'SYN-B', expected_format: 'markers_csv_v1', made_by: '上游 exportSessionFiles' });
const C = usbRecording({ seed: 2103, amp: 55, wallIso: '2026-12-09T02:20:00.000Z', artifactAt: null, dropFeatureAtSeq: null });
add('SYN_C_forearm_emg_features.csv', C['emg_features.csv'], { ...SYN, run: 'SYN-C', muscle: '前臂屈肌（合成）', configuration: 'SYN-cfg2 前臂掌側', expected_format: 'emg_features_usb_v1', made_by: '上游 NanoRecorder.exportFiles', note: '不同肌肉：分析頁必須分開，不得與 SYN-A／B 比較。' });
const D = usbRecording({ seed: 2104, amp: 34, wallIso: '2026-12-09T02:30:00.000Z', artifactAt: null, dropFeatureAtSeq: null });
add('SYN_D_biceps_emg_features.csv', D['emg_features.csv'], { ...SYN, run: 'SYN-D', muscle: '肱二頭肌（合成）', configuration: 'SYN-cfg1 右側肌腹中段', expected_format: 'emg_features_usb_v1', made_by: '上游 NanoRecorder.exportFiles', note: '與 SYN-A 同肌肉、同配置，可比較。' });
const fa = injectEmgFaults(A['emg_features.csv']);
add('SYN_FAULTS_emg_features.csv', fa.text, { ...SYN, run: 'SYN-FAULTS', expected_format: 'emg_features_usb_v1', made_by: 'SYN-A 上游輸出 + 文字故障注入', injected: fa.log });
add('SYN_FAULTS_legacy_ground.csv', legacyGround(), { ...SYN, run: 'SYN-FAULTS', expected_format: 'emg_legacy_4col', made_by: '本腳本', injected: ['596 列 emg_adc、baseline、difference 全為 0（模擬接地對照／未接電極）'] });
const fi = injectImuFaults(nineA);
add('SYN_FAULTS_imu_9col.csv', fi.text, { ...SYN, run: 'SYN-FAULTS', expected_format: 'imu_raw_9col', made_by: 'SYN-A 九欄 + 文字故障注入', injected: fi.log });
const E = sessionRecording({ seed: 2105, amp: 30, id: 'liftsync_SYN_E_no_imu', startedAt: '2026-12-09T02:40:00.000Z', withImu: false, durationMs: 22000 });
add('SYN_FAULTS_session_no_imu.json', E['session.json'], { ...SYN, run: 'SYN-FAULTS', expected_format: 'session_json_v1', made_by: '上游 exportSessionFiles（未加入 IMU）', injected: ['IMU 陣列為空（通道缺失）'] });

for (const m of manifest) { const b = Buffer.from(files[m.file], 'utf8'); m.bytes = b.length; m.sha256 = createHash('sha256').update(b).digest('hex'); }
const manifestText = JSON.stringify({ schema: 'liftsync-research-fixtures-v0.1', notice: 'SYNTHETIC 合成驗證資料：非人體量測，不可作為研究結果或動作標準。', generator: GENERATOR, files: manifest }, null, 2) + '\n';

if (CHECK) {
  let bad = 0;
  for (const [name, text] of [...Object.entries(files), ['manifest.json', manifestText]]) {
    const p = join(OUT, name); const same = existsSync(p) && readFileSync(p, 'utf8') === text;
    if (!same) { bad++; console.error('不同：', name); }
  }
  console.log(bad ? `可重現性檢查失敗：${bad} 個檔案不同` : `可重現性檢查通過：${Object.keys(files).length + 1} 個檔案位元組相同`);
  process.exit(bad ? 1 : 0);
}
mkdirSync(OUT, { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(OUT, name), text);
writeFileSync(join(OUT, 'manifest.json'), manifestText);
console.log(`已寫入 ${Object.keys(files).length} 個合成檔與 manifest.json → ${OUT}`);
