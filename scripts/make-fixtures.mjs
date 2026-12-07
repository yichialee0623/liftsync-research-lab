// 產生 V0.1 固定合成範例（有種子、可重現）。輸出 app/data/synthetic/*.json。
// 用法：node scripts/make-fixtures.mjs [--check]   （--check 只比對、不寫檔）
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mulberry32, gaussian } from '../app/domain/prng.mjs';
import { provenanceBlock, SOURCE_KIND } from '../app/domain/provenance.mjs';

export const GENERATOR = { name: 'liftsync-datalab/make-fixtures', version: '0.1.0', prng: 'mulberry32 + Box-Muller' };
const N = 500; // 刻意不是 32 的倍數：32 點窗 → 15 個完整窗 + 1 個 20 點 partial 窗
const clip = v => Math.max(0, Math.min(1023, Math.round(v)));

function build(id, seed, baseline, fn) {
  const rand = mulberry32(seed);
  const samples = Array.from({ length: N }, (_, i) => fn(i, rand));
  return { id, seed, baseline, sample_count: N, samples };
}
const noise = (rand, sd) => gaussian(rand) * sd;

export function makeEmgExamples() {
  const baseline = 512;
  const examples = [
    { ...build('rest', 1101, baseline, (i, r) => clip(baseline + noise(r, 4))),
      title: '靜止（雜訊底）', description: '基準附近的零均值雜訊。MAV 與 RMS 不為 0，這就是 noise floor。', notes: 'σ=4 counts 的高斯雜訊（合成）。' },
    { ...build('burst', 1102, baseline, (i, r) => {
        const env = i >= 150 && i < 350 ? Math.sin(Math.PI * (i - 150) / 200) : 0;
        return clip(baseline + noise(r, 4) + env * 60 * Math.sin(i * 1.7) + env * noise(r, 25));
      }),
      title: '一次出力（突發幅度）', description: '中段幅度上升。窗 MAV/RMS 隨之升高；difference 仍接近 0。', notes: '正弦載波＋雜訊乘以包絡（合成）。' },
    { ...build('cancel', 1103, baseline, (i, r) => clip(baseline + 50 * Math.sin(i * 0.9) + noise(r, 2))),
      title: '正負互抵', description: '對稱震盪：difference（帶符號平均）≈0，但 MAV 與 RMS 很大。', notes: '振幅 50 counts 的正弦（合成）。' },
    { ...build('rails', 1104, baseline, (i, r) => {
        if (i >= 120 && i < 140) return clip(1000 + Math.abs(noise(r, 10)) + 6);
        if (i >= 300 && i < 312) return clip(Math.abs(noise(r, 3)));
        return clip(baseline + noise(r, 5));
      }),
      title: '近端點（飽和警示）', description: '兩段刻意貼近 ADC 上下端點（≥1000、≤10）。端點計數是工程警示，不是品質判定。', notes: '兩段人為飽和（合成）。' },
    { ...build('gaps', 1105, baseline, (i, r) => {
        if ((i >= 64 && i < 80) || (i >= 200 && i < 210) || i === 333) return null;
        return clip(baseline + noise(r, 6) + (i > 250 ? 20 * Math.sin(i * 1.3) : 0));
      }),
      title: '缺樣（掉包）', description: '部分樣本缺失（null）。缺值不補 0；窗內只用有效值計算，並顯示有效數。', notes: '三處缺值（合成）：[64,80)、[200,210)、333。' },
  ];
  return {
    ...provenanceBlock(SOURCE_KIND.SYNTHETIC, { dataset: 'emg_examples_v0.1' }),
    generator: GENERATOR, adc: { unit: 'ADC counts', protocol_range: [0, 1023], adc_resolution_bits: null, adc_reference_v: null,
      note: '上游協定接受 0–1023 counts；解析度位元數與參考電壓未記錄（null），不換算為電壓。' },
    sample_axis: 'sample_index', examples,
  };
}

export function makeImuExamples() {
  const lines9 = [], lines3 = [];
  const pitch = i => 15 * Math.sin(i / 8), roll = i => 10 * Math.cos(i / 11);
  for (let i = 0; i < 6; i++) {
    const ms = 1000 + i * 100, p = Number(pitch(i).toFixed(2)), r = Number(roll(i).toFixed(2));
    const a = { ax: -Math.sin(p * Math.PI / 180), ay: Math.cos(p * Math.PI / 180) * Math.sin(r * Math.PI / 180), az: Math.cos(p * Math.PI / 180) * Math.cos(r * Math.PI / 180) };
    lines3.push([ms, p, r].join(','));
    lines9.push([ms, p, r, a.ax.toFixed(3), a.ay.toFixed(3), a.az.toFixed(3), (0.1 * i).toFixed(2), (-0.2 * i).toFixed(2), '0.00'].join(','));
  }
  return {
    ...provenanceBlock(SOURCE_KIND.SYNTHETIC, { dataset: 'imu_format_examples_v0.1' }),
    generator: GENERATOR,
    axis_convention: { id: 'datalab_teaching_zyx_v1', verified_against_firmware: false },
    columns_3: ['device_ms', 'pitch', 'roll'],
    columns_9: ['device_ms', 'pitch', 'roll', 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps'],
    lines_3col: lines3, lines_9col: lines9,
  };
}

const OUT = { 'app/data/synthetic/emg_examples.json': makeEmgExamples, 'app/data/synthetic/imu_examples.json': makeImuExamples };
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const check = process.argv.includes('--check');
  let bad = 0;
  for (const [rel, make] of Object.entries(OUT)) {
    const text = JSON.stringify(make(), null, 1) + '\n', path = root + rel;
    if (check) { const same = existsSync(path) && readFileSync(path, 'utf8') === text; console.log(same ? 'OK  ' : 'DIFF', rel); if (!same) bad++; }
    else { writeFileSync(path, text); console.log('wrote', rel, text.length, 'bytes'); }
  }
  process.exit(bad ? 1 : 0);
}
