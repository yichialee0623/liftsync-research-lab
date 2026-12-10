// 敏感度分析 CLI 與 SVG 圖表：輸出完整、可重現、私有輸出位置限制、圖表為合法 SVG 且不含禁用宣稱。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as cs from '../app/replay/charts-svg.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ZIP = join(ROOT, 'app/data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip');
const run = (...a) => spawnSync('node', [join(ROOT, 'scripts/sensitivity-analysis.mjs'), ...a], { encoding: 'utf8' });
const hashDir = d => { const out = {}; const walk = p => { for (const n of readdirSync(p, { withFileTypes: true })) { const q = join(p, n.name); if (n.isDirectory()) walk(q); else out[q.slice(d.length)] = createHash('sha256').update(readFileSync(q)).digest('hex'); } }; walk(d); return out; };

test('CLI：合成 ZIP → 完整輸出；預設沙盒＝V0.1 核對通過；每個 SVG 結構完整', () => {
  const out = mkdtempSync(join(tmpdir(), 'sens-'));
  const r = run('--input', ZIP, '--out', out); assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /預設沙盒參數與 V0.1 一致：是/);
  const names = readdirSync(out); for (const f of ['quality_summary.csv', 'imu_sensitivity.csv', 'emg_percentile_comparison.csv', 'rest_diagnostics.csv', 'sensitivity.json', 'sensitivity_report.md', 'research_summary.md', 'provenance.json', 'figures']) assert.ok(names.includes(f), f);
  const csv = readFileSync(join(out, 'imu_sensitivity.csv'), 'utf8').trim().split(/\r?\n/); assert.equal(csv.length, 1 + 7 * 20);
  const prov = JSON.parse(readFileSync(join(out, 'provenance.json'), 'utf8')); assert.equal(prov.rule_changes, 'none'); assert.ok(prov.sandbox_default_equals_v01.every(e => e.same)); assert.match(prov.rules_mjs_sha256, /^[0-9a-f]{64}$/); assert.equal(prov.generated_at, null, '預設不寫時間戳');
  const figs = readdirSync(join(out, 'figures')); for (const k of ['imu_heatmap_all_measurements.svg', 'emg_weak_fraction_by_percentile.svg']) assert.ok(figs.includes(k), k);
  assert.ok(figs.some(f => f.startsWith('boxplot_emg_')) && figs.some(f => f.startsWith('timeseries_roll_')) && figs.some(f => f.startsWith('boxplot_roll_')) && figs.some(f => f.startsWith('timeseries_rms_')));
  for (const f of figs) { const t = readFileSync(join(out, 'figures', f), 'utf8'); assert.match(t, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, f); assert.ok(t.trim().endsWith('</svg>'), f); assert.ok(!/NaN|undefined|\[object/.test(t), `${f} 不得含 NaN／undefined`); assert.match(t, /<title>/, f); }
  // 禁用宣稱：報告與摘要不得宣稱最佳／準確率（只允許「不宣稱」的否定句）
  for (const f of ['research_summary.md', 'sensitivity_report.md']) { const t = readFileSync(join(out, f), 'utf8'); assert.ok(!/最佳門檻|最準|準確率達|靈敏度達|特異度達/.test(t), f); assert.ok(/不計算準確率、靈敏度或特異度/.test(t), f + ' 應明載不計算準確率'); assert.ok(/Roll 為裝置相對角度/.test(t), f); assert.ok(!/NaN|undefined|\[object/.test(t), f); }
});

test('CLI：可重現——相同輸入兩次輸出逐位元組相同', () => {
  const a = mkdtempSync(join(tmpdir(), 'sens-a-')), b = mkdtempSync(join(tmpdir(), 'sens-b-'));
  assert.equal(run('--input', ZIP, '--out', a).status, 0); assert.equal(run('--input', ZIP, '--out', b).status, 0);
  assert.deepEqual(hashDir(a), hashDir(b));
});

test('CLI：--private 的輸出必須在私有資料夾內；原始副本被竄改即中止', () => {
  const priv = mkdtempSync(join(tmpdir(), 'priv-')); mkdirSync(join(priv, 'raw/x'), { recursive: true });
  writeFileSync(join(priv, 'raw/x/a.csv'), 'hello'); writeFileSync(join(priv, 'raw-index.json'), JSON.stringify({ archives: [{ id: 'x'.repeat(12), name: 'a.zip', sha256: '0'.repeat(64), files: [{ path: 'a.csv', stored_path: 'raw/x/a.csv', bytes: 5, sha256: createHash('sha256').update('hello').digest('hex') }] }] }));
  const outside = mkdtempSync(join(tmpdir(), 'out-'));
  const r1 = run('--private', priv, '--out', outside); assert.equal(r1.status, 2); assert.match(r1.stderr, /必須放在/);
  writeFileSync(join(priv, 'raw/x/a.csv'), 'tampered');
  const r2 = run('--private', priv); assert.equal(r2.status, 1); assert.match(r2.stdout + r2.stderr, /不一致/);
});

test('charts-svg：serialize 跳脫特殊字元；heatmap 顯示 V0.1 基準格與缺值；boxplot 離群值以點保留；空資料不崩潰', () => {
  const hm = cs.heatmap({ title: 'T <&> "x"', rowLabels: ['10°', '20°'], colLabels: ['0.1 s', '0.3 s'], rowTitle: 'r', colTitle: 'c', cells: [[{ value: 1, label: '1' }, null], [{ value: 3, label: '3', mark: true }, { value: 0, label: '0', hl: true }]] });
  const s = cs.serialize(hm); assert.ok(s.includes('T &lt;&amp;&gt; &quot;x&quot;')); assert.ok(!s.includes('<&>')); assert.ok(s.includes('stroke-width="3"'), '基準格粗框'); assert.ok(s.includes('stroke-dasharray'), '缺值虛線框'); assert.ok(s.includes('—'));
  const bp = cs.boxplot({ title: 'b', yLabel: 'y', groups: [{ label: 'S1', boxes: [{ name: 'a', values: [1, 2, 2, 3, 2, 2, 3, 40] }, { name: 'b', values: [1] }] }, { label: 'S2', boxes: [] }] });
  const bs = cs.serialize(bp); assert.ok(/<circle /.test(bs), '離群值 40 以圓點顯示（不刪除）'); assert.ok(bs.includes('n&lt;2'), '樣本不足標示');
  const ts = cs.serialize(cs.timeSeries({ title: 't', yLabel: 'y', series: [{ name: 's', color: '#000', xs: [0, 1, NaN, 3], ys: [1, 2, NaN, 4] }], xMax: Number.NaN })); assert.ok(!ts.includes('NaN'));
  const gb = cs.serialize(cs.groupedBars({ title: 'g', yLabel: 'y', groups: [{ label: 'A', bars: [{ name: 'p', value: 0.5, color: '#111' }, { name: 'q', value: null, color: '#222' }] }] })); assert.ok(gb.includes('50')); assert.ok(gb.includes('—'));
  assert.deepEqual(cs.n('g', {}, [null, 'a', [false, 'b']]).children, ['a', 'b']);
});
