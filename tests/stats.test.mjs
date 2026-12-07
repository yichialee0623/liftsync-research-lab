// S01 數學與單位：已知小陣列的均值、MAV、RMS、IQR、標準差。
// 期望值以 Python 標準庫（statistics.fmean/stdev/quantiles(method='inclusive')）獨立計算。
// 容差：絕對 1e-9（見 docs/MATH_CONVENTIONS.md）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, mean, median, sampleStd, quantile, iqr, mav, rms, splitValid, fmt, IQR_METHOD, REASONS } from '../app/analysis/stats.mjs';

const TOL = 1e-9;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= TOL, `${msg ?? ''} expected ${b}, got ${a}`);

test('規格案例 [1,-1]：均值 0、MAV 1、RMS 1、相對基準 0', () => {
  const s = summarize([1, -1], { mode: 'relative' });
  assert.equal(s.mean.value, 0);
  assert.equal(s.mean_x.value, 0);
  assert.equal(s.mav.value, 1);
  assert.equal(s.rms.value, 1);
  assert.equal(s.baseline_used, 0);
  near(s.std_sample.value, Math.SQRT2, 'sample std (ddof=1)');
  assert.equal(s.iqr.value, 1); // Q1=-0.5, Q3=0.5
  assert.equal(s.median.value, 0);
});

const CASES = [
  ['a', [2, 4, 4, 4, 5, 5, 7, 9], { mean: 5, median: 4.5, std: 2.138089935299395, q1: 4, q3: 5.5, iqr: 1.5, mav: 5, rms: 5.385164807134504 }],
  ['b', [1, 2, 3, 4], { mean: 2.5, median: 2.5, std: 1.2909944487358056, q1: 1.75, q3: 3.25, iqr: 1.5, mav: 2.5, rms: 2.7386127875258306 }],
  ['c', [10, -3.5, 7.25, 0, 99, -42], { mean: 11.791666666666666, median: 3.625, std: 46.68094275683244, q1: -2.625, q3: 9.3125, iqr: 11.9375, mav: 26.958333333333332, rms: 44.21502855364904 }],
];
for (const [name, v, e] of CASES) {
  test(`交叉驗證案例 ${name}（relative 模式）`, () => {
    const s = summarize(v, { mode: 'relative' });
    near(s.mean.value, e.mean, 'mean'); near(s.median.value, e.median, 'median'); near(s.std_sample.value, e.std, 'std');
    near(s.q1.value, e.q1, 'q1'); near(s.q3.value, e.q3, 'q3'); near(s.iqr.value, e.iqr, 'iqr');
    near(s.mav.value, e.mav, 'mav'); near(s.rms.value, e.rms, 'rms');
    assert.equal(s.iqr_method, IQR_METHOD); assert.equal(s.std_ddof, 1);
  });
}

test('ADC 模式：x_i = v_i − baseline，MAV/RMS 用 x_i；描述統計用輸入值', () => {
  const v = [512, 515, 509, 520, 505, 518];
  const s = summarize(v, { mode: 'adc', baseline: 512 });
  near(s.mean.value, 513.1666666666666, 'mean of ADC');
  near(s.mean_x.value, 1.1666666666666667, 'Difference 均值（帶符號）');
  near(s.mav.value, 4.5, 'MAV of x_i'); near(s.rms.value, 5.275730597114805, 'RMS of x_i');
  near(s.std_sample.value, 5.636192568273964, 'std 與平移無關'); near(s.iqr.value, 7.5, 'iqr 與平移無關');
  assert.equal(s.baseline_used, 512);
  assert.equal(s.input_semantics, 'adc_counts_with_baseline');
});

test('ADC 模式缺 baseline：MAV/RMS 不可得（不默認 0）；描述統計仍可算', () => {
  for (const b of [null, undefined, NaN]) {
    const s = summarize([512, 515, 509], { mode: 'adc', baseline: b });
    assert.equal(s.mav.value, null); assert.equal(s.mav.reason, REASONS.NO_BASELINE);
    assert.equal(s.rms.value, null); assert.equal(s.mean_x.value, null);
    near(s.mean.value, (512 + 515 + 509) / 3);
  }
});

test('正負互抵：difference 為 0 但 MAV/RMS 不為 0', () => {
  const s = summarize([50, -50, 50, -50], { mode: 'relative' });
  assert.equal(s.mean_x.value, 0); assert.equal(s.mav.value, 50); assert.equal(s.rms.value, 50);
});

test('空輸入：全部不可得，不回傳 0 或 NaN', () => {
  const s = summarize([], { mode: 'relative' });
  for (const k of ['mean', 'median', 'std_sample', 'q1', 'q3', 'iqr', 'mav', 'rms']) {
    assert.equal(s[k].value, null, k); assert.equal(s[k].reason, REASONS.NO_VALID, k);
  }
  assert.equal(s.n_total, 0); assert.equal(s.min, null);
});

test('單點：均值/中位數/MAV/RMS 可得；樣本標準差與 IQR 不可得（不是 0）', () => {
  const s = summarize([5], { mode: 'relative' });
  assert.equal(s.mean.value, 5); assert.equal(s.median.value, 5); assert.equal(s.mav.value, 5); assert.equal(s.rms.value, 5);
  assert.equal(s.std_sample.value, null); assert.equal(s.std_sample.reason, REASONS.NEED_TWO);
  assert.equal(s.iqr.value, null); assert.equal(s.iqr.reason, REASONS.NEED_TWO);
});

test('單點 0：保留原值 0，不被當成缺值', () => {
  const s = summarize([0], { mode: 'relative' });
  assert.equal(s.n_valid, 1); assert.equal(s.n_missing, 0); assert.equal(s.mean.value, 0); assert.equal(s.mav.value, 0);
});

test('缺值不當作 0：[1,null,-1] 與 [1,-1] 的結果相同，且 n_missing=1', () => {
  const a = summarize([1, null, -1], { mode: 'relative' }), b = summarize([1, -1], { mode: 'relative' });
  assert.equal(a.n_total, 3); assert.equal(a.n_valid, 2); assert.equal(a.n_missing, 1);
  for (const k of ['mean', 'median', 'std_sample', 'iqr', 'mav', 'rms']) assert.equal(a[k].value, b[k].value, k);
  // 若誤把缺值當 0，均值雖同為 0，但 MAV 會變成 2/3、std 會改變：
  const zeros = summarize([1, 0, -1], { mode: 'relative' });
  assert.notEqual(zeros.mav.value, a.mav.value);
});

test('全部缺值：不可得，n_valid=0', () => {
  const s = summarize([null, null, NaN], { mode: 'relative' });
  assert.equal(s.n_valid, 0); assert.equal(s.n_missing, 3); assert.equal(s.mean.value, null);
});

test('非有限數視為缺值：Infinity 不進入計算', () => {
  const s = summarize([1, Infinity, -1], { mode: 'relative' });
  assert.equal(s.n_valid, 2); assert.equal(s.rms.value, 1);
});

test('常數序列：標準差 0（n≥2）、IQR 0', () => {
  const s = summarize([7, 7, 7], { mode: 'relative' });
  assert.equal(s.std_sample.value, 0); assert.equal(s.iqr.value, 0);
});

test('極大值：不溢位為 Infinity（縮放後計算）', () => {
  const s = summarize([1e200, -1e200], { mode: 'relative' });
  assert.equal(s.rms.value, 1e200); assert.equal(s.mav.value, 1e200);
  assert.ok(Number.isFinite(s.std_sample.value));
});

test('quantile：p 範圍檢查與插值', () => {
  assert.equal(quantile([1, 2, 3, 4], 0).value, 1);
  assert.equal(quantile([1, 2, 3, 4], 1).value, 4);
  assert.equal(quantile([1, 2, 3, 4], 0.5).value, 2.5);
  assert.equal(quantile([1, 2, 3], 1.5).value, null);
  assert.equal(quantile([1, 2, 3], NaN).value, null);
});

test('輸入未排序：中位數與分位數與順序無關；原陣列不被修改', () => {
  const v = [9, 1, 5, 3, 7], copy = v.slice();
  assert.equal(median(v).value, 5); assert.deepEqual(v, copy);
  assert.equal(iqr([9, 1, 5, 3, 7]).value, iqr([1, 3, 5, 7, 9]).value);
});

test('MAV / RMS 對負值與混合符號', () => {
  assert.equal(mav([-3, 3, -3]).value, 3);
  near(rms([3, 4]).value, Math.sqrt(12.5));
  assert.equal(rms([0, 0, 0]).value, 0);
});

test('splitValid / fmt', () => {
  assert.deepEqual(splitValid([1, null, undefined, NaN, 0]), { valid: [1, 0], n_total: 5, n_valid: 2, n_missing: 3 });
  assert.equal(fmt(null), '—'); assert.equal(fmt(undefined), '—'); assert.equal(fmt(0), '0');
  assert.equal(fmt(1 / 3, 6), '0.333333'); assert.equal(fmt(5), '5'); assert.equal(fmt(-0.5), '-0.5');
});
