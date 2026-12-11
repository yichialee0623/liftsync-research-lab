// 去識別化展示資料測試用的合成資料與候選資料夾（不含任何真實資料）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { mulberry32 } from '../../app/domain/prng.mjs';
import { buildDemoZip, EMG_HEADER, IMU_HEADER, IMU_TIMING_BASIS } from '../../scripts/lib/real-demo.mjs';
const sha = b => createHash('sha256').update(b).digest('hex');
const enc = s => new TextEncoder().encode(s);

// 合成資料（與真實匯出相同的欄位形狀）
export function synth(seed = 7) {
  const rnd = mulberry32(seed);
  const emg = [EMG_HEADER.join(',')]; let seq = 0;
  for (let i = 0; i < 4200; i++) {
    const t = i / 60, k = Math.floor((t - 10) / 10), act = t >= 10 && k >= 0 && k < 5 && t < 17 + 10 * k;
    const rms = act && k >= 2 ? 20 + rnd() * 5 : 3 + rnd() * 1.5; // 第 1–2 次與休息一樣弱 → EMG 提醒；第 3–5 次明顯
    emg.push([t.toFixed(4), 40000 + Math.round(t * 1000), (50000 + t * 1000).toFixed(1), seq++, 500, 500, 0, rms.toFixed(3), rms.toFixed(3), 480, 520, 0, 0, 1].join(','));
  }
  const imu = [IMU_HEADER.join(',')];
  for (let i = 0; i < 700; i++) {
    const t = i / 10, roll = 5 + (rnd() - 0.5) * 2 + (t >= 40 && t < 41.5 ? 30 : 0); // 第 4 次動作內 Roll 超出 baseline 30°、1.5 s → IMU 警示
    imu.push([t.toFixed(4), 1000 + i * 100, (rnd() * 4 - 2).toFixed(4), roll.toFixed(4), (rnd() * 0.02).toFixed(5), (-1).toFixed(5), (0.05).toFixed(5), (rnd() * 3).toFixed(4), (rnd() * 3).toFixed(4), (rnd() * 3).toFixed(4), 100 + i, 1, (50000 + t * 1000).toFixed(1), IMU_TIMING_BASIS].join(','));
  }
  const L = ['開始：靜止不動10秒'];
  for (let n = 1; n <= 5; n++) L.push(`第${n}次：划船動作7秒`, `第${n}次：休息3秒`);
  L.push('五次循環完成：靜止不動10秒', '全部完成');
  const T = [0.04, 10, 17, 20, 27, 30, 37, 40, 47, 50, 57, 60, 70];
  const markers = ['time_s,label,kind', ...L.map((l, i) => `${T[i]},${l},protocol_cue_not_observed_action`)].join('\n') + '\n';
  return { emg: enc(emg.join('\n') + '\n'), imu: enc(imu.join('\n') + '\n'), markers: enc(markers), startedAt: '2026-10-05T03:15:42.123Z' };
}

/** 在 root 之下建立候選資料夾（real-demo/ 與 _review/）。entries：[{id, startedAt, seed, label, date, time}]。 */
export function candidateTree(root, { consistency = true, audit = true, entries = null, wrongSha = false, defaultId = null } = {}) {
  const list = entries ?? [{ id: 'demo-real-01', startedAt: '2026-10-05T03:15:42.123Z', seed: 7, label: '2026/10/05 11:15', date: '2026-10-05', time: '11:15' }];
  const tree = join(root, 'real-demo'), review = join(root, '_review');
  mkdirSync(join(tree, 'files'), { recursive: true }); mkdirSync(review, { recursive: true });
  const ms = list.map(e => { const s = synth(e.seed ?? 7); const built = buildDemoZip({ id: e.id, emg: s.emg, imu: s.imu, markers: s.markers, startedAt: e.startedAt ?? s.startedAt }); writeFileSync(join(tree, `files/${e.id}.zip`), built.zip);
    return { id: e.id, label: e.label, date: e.date, time: e.time, file: `files/${e.id}.zip`, bytes: built.zip.length, sha256: wrongSha ? '0'.repeat(64) : sha(built.zip), rows: { emg: 4200, imu: 700 } }; });
  writeFileSync(join(tree, 'catalog.json'), JSON.stringify({ schema: 'liftsync-real-demo-v1', version: 'real-demo-0.4.1', status: 'candidate_not_approved', rules_version: 'LiftSync Warning Rules V0.1', default_id: defaultId ?? list[0].id, measurements: ms }));
  writeFileSync(join(review, 'audit.json'), JSON.stringify({ all_ok: audit }));
  if (consistency) writeFileSync(join(review, 'consistency.md'), '- 比對格數：10\n- 不一致：0\n');
  return { tree, review };
}
