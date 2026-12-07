import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../app/analysis/stats.mjs';
import { explainSummary, MAX_LIST } from '../app/analysis/explain.mjs';

const byKey = (v, opts) => Object.fromEntries(explainSummary(v, summarize(v, opts)).map(e => [e.key, e]));

test('[1,-1] 的計算過程包含代入數字與結果', () => {
  const e = byKey([1, -1], { mode: 'relative' });
  assert.equal(e.mean.value, 0); assert.match(e.mean.lines.join('\n'), /Σ = 1 \+ \(-1\) = 0/);
  assert.match(e.mav.lines.join('\n'), /MAV = 2 \/ 2 = 1/); assert.match(e.rms.lines.join('\n'), /√\( 2 \/ 2 \) = 1/);
  assert.match(e.iqr.lines.join('\n'), /Q3 − Q1 = 0\.5 − \(-0\.5\) = 1/); assert.match(e.iqr.lines.join('\n'), /linear_r7_v1/);
  assert.match(e.std_sample.lines.join('\n'), /n − 1 = 2 − 1 = 1/);
});
test('不可得時說明原因，value 為 null', () => {
  const e = byKey([5], { mode: 'relative' });
  assert.equal(e.std_sample.value, null); assert.match(e.std_sample.lines[0], /need_at_least_2/);
  assert.equal(byKey([], { mode: 'relative' }).mean.value, null);
});
test('缺值不進入計算，並在步驟中明示', () => {
  const e = byKey([1, null, -1], { mode: 'relative' });
  assert.match(e.mean.lines[0], /缺值 1 個（缺值不補 0/);
});
test('ADC 模式顯示 x_i = 輸入 − baseline；缺 baseline 時 MAV/RMS 不可得', () => {
  const e = byKey([512, 515, 509], { mode: 'adc', baseline: 512 });
  assert.match(e.mav.lines[0], /baseline = 512/); assert.match(e.mav.lines[0], /0, 3, -3/);
  assert.equal(byKey([512], { mode: 'adc', baseline: null }).mav.value, null);
});
test('長數列只截斷顯示，數值不受影響', () => {
  const v = Array.from({ length: 100 }, (_, i) => i + 1), e = byKey(v, { mode: 'relative' });
  assert.equal(e.mean.value, 50.5); assert.match(e.mean.lines.join(''), /…/); assert.ok(MAX_LIST < 100);
});
