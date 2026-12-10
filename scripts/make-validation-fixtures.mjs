// V0.3.1 歷史數據驗證頁的合成示範：以 V0.2 合成回放示範（SYNTHETIC_replay_demo_v0.2.zip）內的一次「Session 格式」測量為底，
// 補上 emg_serial_raw.jsonl／imu_serial_raw.jsonl（由同一份 CSV 逐列還原成封包，欄位意義與真實匯出相同），
// 讓序列埠封包檢視器與追溯面板有可測試的合成資料。全部為合成：日期虛構、非人體量測。
// 用法：node scripts/make-validation-fixtures.mjs [--check]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../app/replay/zip.mjs';
import { makeZip } from './lib/zip-writer.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'app/data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip');
const OUT = join(ROOT, 'app/data/synthetic/validation');
const CHECK = process.argv.includes('--check');
const BASE = 'SYNTHETIC_replay_demo/2026-11-22/run1/';
const DIR = 'SYNTHETIC_validation_demo/2026-11-24/run1/';

const z = await openZip(new Uint8Array(readFileSync(SRC)));
const text = async name => new TextDecoder().decode(await z.read(z.entries.find(e => e.path === BASE + name)));
const csv = t => t.trim().split(/\r?\n/).map(l => l.split(','));
const r6 = v => Number(Number(v).toFixed(6));

// emg_features.csv：原樣沿用（已有 seq、device_ms、host_rx_monotonic_ms）
const emgText = await text('emg_features.csv');
const emg = csv(emgText), eh = emg[0], ei = Object.fromEntries(eh.map((h, i) => [h, i]));
const emgJsonl = [];
for (const r of emg.slice(1)) {
  const meta = { host_rx_monotonic_ms: Number(r[ei.host_rx_monotonic_ms]), device_epoch: Number(r[ei.device_epoch]), PC_receive_s: Number(r[ei.t]) };
  emgJsonl.push(JSON.stringify({ ...meta, line: `D,${r[ei.seq]},${r[ei.device_ms]},${r[ei.emg_adc]},${r[ei.baseline]},${r[ei.difference]}` }));
  emgJsonl.push(JSON.stringify({ ...meta, line: `F,${r[ei.seq]},${r[ei.device_ms]},${r[ei.mav_adc]},${r[ei.rms_adc]},${r[ei.raw_min]},${r[ei.raw_max]},${r[ei.count_le10]},${r[ei.count_ge1000]}` }));
}
// imu.csv：來源的 seq／zero_id 是空的，這裡補上（合成），以便與封包對應
const imu = csv(await text('imu.csv')), ih = imu[0], ii = Object.fromEntries(ih.map((h, i) => [h, i]));
const imuRows = [ih.join(',')], imuJsonl = [];
imu.slice(1).forEach((r, k) => {
  const seq = 1000 + k, host = 50000 + Number(r[ii.PC_receive_s]) * 1000;
  const o = r.slice(); o[ii.seq] = String(seq); o[ii.zero_id] = '1'; o[ii.host_receive_ms] = String(r6(host)); o[ii.timing_basis] = 'synthetic_demo_not_hardware_sync';
  imuRows.push(o.join(','));
  const pk = [seq, Number(r[ii.Board_time_original]), Number(r[ii.relative_pitch_deg]), Number(r[ii.relative_roll_deg]), 1, r6(Number(r[ii.relative_pitch_deg]) + 1.5), r6(Number(r[ii.relative_roll_deg]) - 30), Number(r[ii.ax_g]), Number(r[ii.ay_g]), Number(r[ii.az_g]), Number(r[ii.gx_dps]), Number(r[ii.gy_dps]), Number(r[ii.gz_dps])];
  imuJsonl.push(JSON.stringify({ host_rx_monotonic_ms: r6(host), line: JSON.stringify({ transport: 'synthetic', boot: 1, packet: pk }), device_epoch: 1, PC_receive_s: Number(r[ii.PC_receive_s]) }));
});
const meta = JSON.parse(await text('metadata.json'));
meta.id = 'liftsync_SYN_20261124'; meta.started_at = '2026-11-24T03:30:00.000Z'; meta.kind = 'demo';

const files = [
  { path: DIR + 'emg_features.csv', data: emgText },
  { path: DIR + 'imu.csv', data: imuRows.join('\n') + '\n' },
  { path: DIR + 'markers.csv', data: await text('markers.csv') },
  { path: DIR + 'metadata.json', data: JSON.stringify(meta, null, 2) + '\n' },
  { path: DIR + 'emg_serial_raw.jsonl', data: emgJsonl.join('\n') + '\n' },
  { path: DIR + 'imu_serial_raw.jsonl', data: imuJsonl.join('\n') + '\n' },
];
const zipBytes = makeZip(files);
const sha = createHash('sha256').update(zipBytes).digest('hex');
const manifest = { schema: 'liftsync-validation-fixtures-v0.3.1', notice: 'SYNTHETIC 合成資料：非人體量測，日期為虛構；由 V0.2 合成回放示範衍生，不可作為研究結果或動作標準。',
  derived_from: { file: 'SYNTHETIC_replay_demo_v0.2.zip', path: BASE },
  zip: { file: 'SYNTHETIC_validation_demo_v0.3.1.zip', bytes: zipBytes.length, sha256: sha },
  files: files.map(f => { const b = Buffer.from(f.data); return { path: f.path, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') }; }) };
const manifestText = JSON.stringify(manifest, null, 2) + '\n';

if (CHECK) {
  let bad = 0;
  const cmp = (name, buf) => { const p = join(OUT, name); const same = existsSync(p) && Buffer.compare(readFileSync(p), Buffer.from(buf)) === 0; if (!same) { bad++; console.error('不同：', name); } };
  cmp(manifest.zip.file, zipBytes); cmp('manifest.json', manifestText);
  console.log(bad ? `可重現性檢查失敗：${bad} 個檔案不同` : `可重現性檢查通過：驗證示範 ZIP（${files.length} 個檔案）與 manifest 位元組相同`);
  process.exit(bad ? 1 : 0);
}
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, manifest.zip.file), zipBytes); writeFileSync(join(OUT, 'manifest.json'), manifestText);
console.log(`已寫入 ${manifest.zip.file}（${(zipBytes.length / 1024).toFixed(0)} KiB，${files.length} 個檔案，sha256 ${sha.slice(0, 16)}…）→ ${OUT}`);
