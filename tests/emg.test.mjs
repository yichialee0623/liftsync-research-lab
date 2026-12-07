import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { windowize, summarizeWindow, summarizeWindows, windowCoverage, rmsDefinitionsCompared, durationMs, RAIL_LOW_ADC, RAIL_HIGH_ADC } from '../app/analysis/emg.mjs';

const fixtures = JSON.parse(readFileSync(new URL('../app/data/synthetic/emg_examples.json', import.meta.url), 'utf8'));
const ex = id => fixtures.examples.find(e => e.id === id);

test('windowize：[start,end) 左閉右開、不足窗保留 partial', () => {
  const w = windowize(new Array(10).fill(1), 4);
  assert.deepEqual(w.map(x => [x.start, x.end, x.sample_count, x.partial]), [[0, 4, 4, false], [4, 8, 4, false], [8, 10, 2, true]]);
  assert.equal(w[2].coverage, 0.5); assert.equal(w[2].expected_count, 4);
});

test('windowize：整除時無 partial；窗長大於資料時只有一個 partial；空資料無窗', () => {
  assert.equal(windowize(new Array(8).fill(0), 4).some(x => x.partial), false);
  const one = windowize([1, 2], 5); assert.equal(one.length, 1); assert.equal(one[0].partial, true); assert.equal(one[0].coverage, 0.4);
  assert.deepEqual(windowize([], 4), []);
});

test('windowize：重疊窗（step<size）與無效參數', () => {
  const w = windowize(new Array(6).fill(0), 4, 2);
  assert.deepEqual(w.map(x => [x.start, x.end]), [[0, 4], [2, 6]]);
  for (const bad of [0, -1, 1.5, NaN]) assert.throws(() => windowize([1], bad), RangeError);
  assert.throws(() => windowize([1], 2, 0), RangeError);
});

test('windowCoverage：修改窗長會重算窗數與覆蓋率（S01）', () => {
  const c32 = windowCoverage(500, 32), c64 = windowCoverage(500, 64), c100 = windowCoverage(500, 100);
  assert.deepEqual([c32.windows, c32.full_windows, c32.partial_windows, c32.covered_samples], [16, 15, 1, 500]);
  assert.equal(c32.last_window_coverage, 20 / 32);
  assert.deepEqual([c64.windows, c64.full_windows, c64.partial_windows], [8, 7, 1]);
  assert.deepEqual([c100.windows, c100.full_windows, c100.partial_windows], [5, 5, 0]);
  assert.equal(c100.coverage, 1);
});

test('summarizeWindow：相對 baseline 的 difference / MAV / RMS 與端點計數', () => {
  const s = [512 + 10, 512 - 10, 512 + 10, 512 - 10];
  const r = summarizeWindow(s, windowize(s, 4)[0], 512);
  assert.equal(r.difference.value, 0); assert.equal(r.mav_adc.value, 10); assert.equal(r.rms_adc.value, 10);
  assert.equal(r.raw_min, 502); assert.equal(r.raw_max, 522); assert.equal(r.count_le10, 0); assert.equal(r.count_ge1000, 0);
});

test('summarizeWindow：端點計數邊界 ≤10 與 ≥1000（含邊界值）', () => {
  const s = [10, 11, 999, 1000, 1023, 0];
  const r = summarizeWindow(s, windowize(s, 6)[0], 512);
  assert.equal(RAIL_LOW_ADC, 10); assert.equal(RAIL_HIGH_ADC, 1000);
  assert.equal(r.count_le10, 2); assert.equal(r.count_ge1000, 2);
});

test('summarizeWindow：缺值不補 0；整窗缺值 → 不可得', () => {
  const s = [512, null, 514, null, null, null];
  const [a, b] = summarizeWindows(s, 3, 512);
  assert.equal(a.n_valid, 2); assert.equal(a.n_missing, 1); assert.equal(a.mav_adc.value, 1);
  assert.equal(b.n_valid, 0); assert.equal(b.mav_adc.value, null); assert.equal(b.difference.value, null); assert.equal(b.raw_min, null);
  assert.equal(b.count_le10, 0); // 缺值不被計為近下端點
});

test('窗 RMS 的平均 ≠ 整段原始點重算 RMS（不同統計量）', () => {
  const s = [...new Array(32).fill(512), ...new Array(32).fill(512 + 40)]; // 兩窗：RMS 0 與 40
  const c = rmsDefinitionsCompared(s, 32, 512);
  assert.equal(c.mean_of_window_rms, 20);
  assert.ok(Math.abs(c.rms_over_all_points - Math.sqrt(800)) < 1e-12);
  assert.ok(c.difference > 0);
});

test('durationMs：僅教學換算；fs 無效 → null', () => {
  assert.equal(durationMs(32, 1000), 32); assert.equal(durationMs(32, 0), null); assert.equal(durationMs(32, null), null);
});

test('固定範例 rest：窗 MAV/RMS 不為 0（noise floor），MAV/RMS≈0.8（高斯）', () => {
  const w = summarizeWindows(ex('rest').samples, 32, ex('rest').baseline).filter(x => !x.partial);
  const m = w.reduce((a, x) => a + x.mav_adc.value, 0) / w.length, r = w.reduce((a, x) => a + x.rms_adc.value, 0) / w.length;
  assert.ok(m > 1 && m < 8, `rest MAV=${m}`); assert.ok(Math.abs(m / r - 0.8) < 0.08, `ratio=${m / r}`);
});

test('固定範例 cancel：difference≈0 但 MAV 約 32（振幅 50 的正弦：MAV≈0.64A）', () => {
  const w = summarizeWindows(ex('cancel').samples, 64, 512).filter(x => !x.partial);
  const dif = Math.max(...w.map(x => Math.abs(x.difference.value))), mavMean = w.reduce((a, x) => a + x.mav_adc.value, 0) / w.length;
  assert.ok(dif < 10, `|difference| max=${dif}`); assert.ok(mavMean > 25 && mavMean < 40, `MAV=${mavMean}`);
});

test('固定範例 rails：觸發兩種端點計數；gaps：有缺值且被計數', () => {
  const w = summarizeWindows(ex('rails').samples, 32, 512);
  assert.ok(w.some(x => x.count_ge1000 > 0)); assert.ok(w.some(x => x.count_le10 > 0));
  const g = summarizeWindows(ex('gaps').samples, 32, 512);
  assert.equal(g.reduce((a, x) => a + x.n_missing, 0), ex('gaps').samples.filter(v => v === null).length);
});

test('固定範例 burst：中段窗 MAV 明顯高於兩端', () => {
  const w = summarizeWindows(ex('burst').samples, 50, 512).filter(x => !x.partial);
  assert.ok(w[4].mav_adc.value > 3 * w[0].mav_adc.value);
});
