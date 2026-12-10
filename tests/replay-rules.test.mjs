// LiftSync Warning Rules V0.1 單元測試 —— 對應使用者指定的 10 項必要測試（以 [R1]…[R10] 標示）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRoll, evaluateEmgStroke, evaluateMeasurement, combine, finalLabel, resolveParams, rollBaseline, SPEC_PARAMS, IMPL_PARAMS, RULES_VERSION, nominalDt, findGaps } from '../app/replay/rules.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

/** 建構 Roll 序列：fs Hz，0–10 s 為靜止（base），其後依 shape(t) 取值。 */
function rollSeries({ fs = 10, dur = 30, base = 2, shape = () => 0, drop = () => false } = {}) {
  const t = [], v = [], lines = [];
  for (let i = 0; i <= dur * fs; i++) { const ti = i / fs; if (drop(ti)) continue; t.push(ti); v.push(base + shape(ti)); lines.push(i + 2); }
  return { t, v, lines };
}
const STILL = { start: 0, end: 10 };
const ACTION = { id: 'S1', start: 10, end: 17 };
const evalRoll = (roll, extra = {}) => evaluateRoll(roll, { baselineWindow: STILL, windows: [ACTION], ...extra });
const pulse = (from, to, amp) => t => (t >= from && t < to ? amp : 0);

test('[R1] Roll = baseline+19°：不觸發', () => {
  for (const fs of [10, 60]) {
    const r = evalRoll(rollSeries({ fs, shape: pulse(11, 14, 19) }));
    assert.equal(r.status, 'none'); assert.equal(r.alert_count, 0); assert.equal(r.episodes.length, 0);
    assert.equal(r.windows[0].status, 'none'); close(r.windows[0].max_abs_delta, 19);
  }
});

test('[R1b] 恰好 20° 不觸發（嚴格大於 20°）；20.01° 觸發', () => {
  assert.equal(evalRoll(rollSeries({ shape: pulse(11, 14, 20) })).status, 'none');
  assert.equal(evalRoll(rollSeries({ shape: pulse(11, 14, 20.01) })).status, 'alert');
});

test('[R2] Roll = baseline+21° 持續 >0.3 s：觸發，並可追溯到列號與時間', () => {
  for (const fs of [10, 60]) {
    const r = evalRoll(rollSeries({ fs, shape: pulse(11, 12, 21) }));
    assert.equal(r.status, 'alert'); assert.equal(r.alert_count, 1);
    const e = r.episodes[0];
    assert.equal(e.direction, 'positive'); assert.equal(e.triggered, true);
    assert.ok(e.duration_s >= 0.3 && e.duration_s < 1.01);
    close(e.t_from, 11); assert.ok(Number.isInteger(e.row_from) && Number.isInteger(e.line_from));
    assert.equal(r.windows[0].status, 'alert'); assert.deepEqual(r.windows[0].episode_ids, ['E1']);
    close(r.windows[0].peak_delta, 21);
  }
});

test('[R2b] 持續時間邊界：10 Hz 下 4 點（0.3 s）觸發、3 點（0.2 s）不觸發', () => {
  assert.equal(evalRoll(rollSeries({ fs: 10, shape: t => (t >= 11 - 1e-6 && t <= 11.3 + 1e-6 ? 21 : 0) })).status, 'alert');
  const r3 = evalRoll(rollSeries({ fs: 10, shape: t => (t >= 11 - 1e-6 && t <= 11.2 + 1e-6 ? 21 : 0) }));
  assert.equal(r3.status, 'none'); assert.equal(r3.episodes[0].status, 'transient');
});

test('[R3] Roll = baseline+21° 短暫尖峰：不觸發，但記錄為 transient', () => {
  for (const fs of [10, 60]) {
    const r = evalRoll(rollSeries({ fs, shape: pulse(11, 11.2, 21) }));
    assert.equal(r.status, 'none'); assert.equal(r.alert_count, 0);
    assert.equal(r.transient_count, 1); assert.equal(r.episodes[0].triggered, false);
    assert.match(r.episodes[0].explain_zh, /短暫尖峰/);
  }
});

test('[R3b] 超標後在 0.3 s 內回到門檻內再超標：兩段各自計算，不合併', () => {
  const r = evalRoll(rollSeries({ fs: 60, shape: t => ((t >= 11 && t < 11.2) || (t >= 11.25 && t < 11.45) ? 21 : 0) }));
  assert.equal(r.episodes.length, 2); assert.equal(r.status, 'none');
});

test('[R4] Roll = baseline−21° 持續 >0.3 s：觸發（負向）', () => {
  for (const fs of [10, 60]) {
    const r = evalRoll(rollSeries({ fs, shape: pulse(11, 12, -21) }));
    assert.equal(r.status, 'alert'); assert.equal(r.episodes[0].direction, 'negative');
    close(r.windows[0].peak_delta, -21); close(r.windows[0].max_abs_delta, 21);
  }
});

test('正負交替超標不得合併成一段', () => {
  const r = evalRoll(rollSeries({ fs: 60, shape: t => (t >= 11 && t < 11.2 ? 21 : t >= 11.2 && t < 11.4 ? -21 : 0) }));
  assert.equal(r.episodes.length, 2); assert.equal(r.status, 'none');
});

test('[R9] 每次測量使用自己的 baseline（baseline 不同 → 同樣的絕對角度結果不同）', () => {
  // 絕對 roll 都是 25° 持續 1 s。run A baseline=2 → delta=23 觸發；run B baseline=15 → delta=10 不觸發。
  const mk = base => rollSeries({ base, shape: pulse(11, 12, 25 - base) });
  const a = evalRoll(mk(2)), b = evalRoll(mk(15));
  assert.equal(a.status, 'alert'); assert.equal(b.status, 'none');
  close(a.baseline.value, 2); close(b.baseline.value, 15);
  assert.equal(a.baseline.statistic, 'median'); assert.ok(a.baseline.n >= 20);
});

test('Roll baseline 使用中位數：初始靜止區間有少量離群值不會偏移基準', () => {
  const roll = rollSeries({ fs: 10, base: 2, shape: t => (t >= 3 && t < 3.3 ? 40 : 0) });
  close(rollBaseline(roll, STILL).value, 2);
});

test('找不到 baseline／樣本不足 → 資料不足（不得判正常）', () => {
  const r1 = evaluateRoll(rollSeries({}), { baselineWindow: null, windows: [ACTION] });
  assert.equal(r1.status, 'insufficient'); assert.equal(r1.baseline.status, 'unavailable'); assert.equal(r1.windows[0].status, 'insufficient');
  const r2 = evaluateRoll(rollSeries({ fs: 10 }), { baselineWindow: { start: 0, end: 1 }, windows: [ACTION] });
  assert.equal(r2.baseline.reason, 'baseline_samples_insufficient'); assert.equal(r2.status, 'insufficient');
});

test('[R8] IMU 資料中斷：中斷區間不得判為正常；中斷內無法確認的區段為資料不足', () => {
  // 在動作區段中遺失 12–14 s 的資料（Roll 全程正常 baseline）
  const r = evalRoll(rollSeries({ fs: 10, drop: t => t >= 12 && t < 14 }));
  assert.equal(r.status, 'insufficient'); assert.equal(r.windows[0].status, 'insufficient');
  assert.ok(r.gaps.length >= 1); assert.ok(r.windows[0].reasons.some(x => x.code === 'data_gap'));
  const g = r.gaps[0]; assert.ok(g.t_from < 12.2 && g.t_to > 13.8);
});

test('[R8b] 缺值（空白欄位 null）與時間缺口同樣視為中斷', () => {
  const roll = rollSeries({ fs: 10 });
  for (let i = 0; i < roll.v.length; i++) if (roll.t[i] >= 12 && roll.t[i] < 14) roll.v[i] = null;
  const r = evalRoll(roll);
  assert.equal(r.status, 'insufficient'); assert.equal(r.windows[0].status, 'insufficient');
});

test('[R8c] 資料中斷會切斷連續超標段：不得跨越缺口把兩側拼成一個 0.3 s', () => {
  // 11.0–11.1 超標，中斷 11.2–11.8，11.9–12.0 超標：任一側都不到 0.3 s，不得合併成 1.0 s
  const roll = rollSeries({ fs: 10, shape: t => (t >= 11 && t <= 12.01 ? 21 : 0), drop: t => t > 11.15 && t < 11.85 });
  const r = evalRoll(roll);
  assert.equal(r.alert_count, 0); assert.equal(r.status, 'insufficient'); // 有缺口且無警示 → 資料不足，而非 none
});

test('[R8d] 中斷內已觸發的警示仍然回報（不被缺口隱藏）', () => {
  const r = evalRoll(rollSeries({ fs: 10, shape: pulse(11, 12, 21), drop: t => t >= 15 && t < 16.5 }));
  assert.equal(r.status, 'alert'); assert.equal(r.windows[0].status, 'alert');
  assert.ok(r.windows[0].reasons.some(x => x.code === 'data_gap'), '缺口仍列在理由中');
});

test('IMU 時間軸倒退（重置）→ 資料不足', () => {
  const roll = rollSeries({ fs: 10 }); roll.t[150] = 3.0; // 倒退
  const r = evalRoll(roll);
  assert.ok(r.time_reset_rows.length >= 1); assert.equal(r.status, 'insufficient');
});

test('完全沒有 Roll 樣本 → 資料不足', () => {
  const r = evaluateRoll({ t: [null, null], v: [null, null] }, { baselineWindow: STILL, windows: [ACTION] });
  assert.equal(r.status, 'insufficient'); assert.equal(r.windows[0].status, 'insufficient');
});

// ─── EMG ───────────────────────────────────────────────────────────────

/** RMS 序列：fs Hz；0–10 still、10–17 action、17–20 rest，樣本由 f(t) 決定。 */
function rmsSeries({ fs = 20, dur = 20, f }) {
  const t = [], v = [], lines = [];
  for (let i = 0; i < dur * fs; i++) { const ti = i / fs; t.push(ti); v.push(f(ti, i)); lines.push(i + 2); }
  return { t, v, lines };
}
const STROKE = { action: { start: 10, end: 17 }, rest: { start: 17, end: 20 } };
const noise = i => ((i * 7919) % 11) - 5; // 確定性 ±5

test('[R5] EMG active RMS 明顯高於 rest：通過（偵測到明顯差異）', () => {
  const emg = rmsSeries({ f: (t, i) => (t >= 10 && t < 17 ? 300 : 20) + noise(i) });
  const r = evaluateEmgStroke(emg, STROKE);
  assert.equal(r.status, 'clear'); assert.ok(r.active_median > r.rest_p95);
  assert.ok(r.ratio > 10); assert.ok(r.rest_p95 >= r.rest_median);
  assert.equal(r.unit, 'ADC counts'); assert.ok(r.active.row_from !== null && r.active.line_from !== null);
});

test('[R6] EMG active ≈ rest：EMG 活動差異不明顯（提醒）', () => {
  const emg = rmsSeries({ f: (t, i) => 50 + noise(i) });
  const r = evaluateEmgStroke(emg, STROKE);
  assert.equal(r.status, 'weak'); assert.ok(r.active_median <= r.rest_p95); assert.ok(r.ratio > 0.8 && r.ratio < 1.25);
});

test('EMG 邊界：active_median 恰等於 rest_p95 → 不明顯（需嚴格大於）', () => {
  const emg = rmsSeries({ f: t => 50 });
  assert.equal(evaluateEmgStroke(emg, STROKE).status, 'weak');
});

test('rest_p95 使用 R-7 線性插值並可手算驗證', () => {
  // rest 3 s × 20 Hz = 60 筆：1..60。R-7 P95：h=(60-1)*0.95=56.05 → 57+0.05*(58-57)... 值為 x[56]+0.05*(x[57]-x[56])，x[k]=k+1 → 57.05
  const emg = rmsSeries({ f: (t, i) => (t >= 17 ? i - 339 : 100) });
  const r = evaluateEmgStroke(emg, STROKE);
  close(r.rest_p95, 57.05, 1e-9); close(r.rest_median, 30.5);
});

test('[R7] EMG 樣本不足：資料不足，不得判為正常', () => {
  const emg = rmsSeries({ f: (t, i) => (t >= 10 && t < 17 ? 300 : 20) + noise(i) });
  const sparse = { t: emg.t.filter((_, i) => i % 40 === 0), v: emg.v.filter((_, i) => i % 40 === 0), lines: emg.lines.filter((_, i) => i % 40 === 0) };
  const r = evaluateEmgStroke(sparse, STROKE);
  assert.equal(r.status, 'insufficient'); assert.notEqual(r.status, 'clear');
  assert.ok(r.reasons.some(x => /samples_insufficient/.test(x.code)));
});

test('[R7b] EMG 缺休息區段／休息區段缺資料 → 資料不足', () => {
  const emg = rmsSeries({ f: (t, i) => (t >= 10 && t < 17 ? 300 : 20) });
  assert.equal(evaluateEmgStroke(emg, { action: STROKE.action, rest: null }).status, 'insufficient');
  const noRest = { t: emg.t.filter(t => t < 17), v: emg.v.filter((_, i) => emg.t[i] < 17), lines: [] };
  const r = evaluateEmgStroke(noRest, STROKE);
  assert.equal(r.status, 'insufficient'); assert.ok(r.reasons.some(x => x.code === 'rest_samples_insufficient'));
});

test('[R7c] EMG 涵蓋率不足（有足夠筆數但集中在區段一小段）→ 資料不足', () => {
  const t = [], v = [];
  for (let i = 0; i < 400; i++) { t.push(10 + i * 0.001); v.push(300); }          // 動作區段只涵蓋 0.4 s，筆數 400
  for (let i = 0; i < 60; i++) { t.push(17 + i * 0.05); v.push(20); }
  const r = evaluateEmgStroke({ t, v }, STROKE, undefined, { dt: 0.05 });
  assert.equal(r.status, 'insufficient'); assert.ok(r.reasons.some(x => x.code === 'active_coverage_low'));
});

test('EMG 缺值不補 0：null 樣本不進入統計', () => {
  const emg = rmsSeries({ f: (t, i) => (t >= 10 && t < 17 ? 300 : 20) });
  for (let i = 200; i < 210; i++) emg.v[i] = null; // 動作區段 10–10.5 s 的 10 筆缺值
  const r = evaluateEmgStroke(emg, STROKE);
  assert.equal(r.active.n_valid, 140 - 10); assert.equal(r.status, 'clear'); close(r.active_median, 300);
});

// ─── 綜合判定表 ─────────────────────────────────────────────────────────

test('綜合判定表（規格 5 列）與規格未列組合的解讀', () => {
  assert.equal(combine('none', 'clear'), 'none');
  assert.equal(combine('alert', 'clear'), 'imu_alert');
  assert.equal(combine('none', 'weak'), 'emg_weak');
  assert.equal(combine('alert', 'weak'), 'both');
  for (const e of ['clear', 'weak', 'insufficient']) assert.equal(combine('insufficient', e), 'insufficient');
  // 規格外：EMG 資料不足
  assert.equal(combine('none', 'insufficient'), 'insufficient');
  assert.equal(combine('alert', 'insufficient'), 'imu_alert');
  assert.equal(finalLabel({ final: 'imu_alert', emg: { status: 'insufficient' } }), 'IMU 角度偏移提醒（EMG 資料不足）');
  assert.equal(finalLabel({ final: 'none' }), '未觸發警示');
});

// ─── 參數與整次測量 ──────────────────────────────────────────────────────

test('規格參數不可覆寫；未知參數被拒；實作參數覆寫會被記錄', () => {
  assert.throws(() => resolveParams({ roll_threshold_deg: 25 }), /不可覆寫/);
  assert.throws(() => resolveParams({ roll_min_duration_s: 0.5 }), /不可覆寫/);
  assert.throws(() => resolveParams({ emg_rest_percentile: 90 }), /不可覆寫/);
  assert.throws(() => resolveParams({ foo: 1 }), /未知參數/);
  assert.throws(() => resolveParams({ gap_factor: NaN }), /無效/);
  const { params, overridden } = resolveParams({ gap_factor: 5 });
  assert.equal(params.gap_factor, 5); assert.deepEqual(overridden, { gap_factor: { default: 3, used: 5 } });
  assert.equal(SPEC_PARAMS.roll_threshold_deg, 20); assert.equal(SPEC_PARAMS.roll_min_duration_s, 0.3);
  assert.ok(Object.isFrozen(SPEC_PARAMS) && Object.isFrozen(IMPL_PARAMS));
});

function measurement({ rollShape = () => 0, rmsActive = 300, rmsRest = 20, rollDrop = () => false, base = 2, nStrokes = 2 } = {}) {
  // 10 s still → N × (7 s action + 3 s rest) → 結束
  const total = 10 + nStrokes * 10 + 10;
  const roll = rollSeries({ fs: 10, dur: total, base, shape: rollShape, drop: rollDrop });
  const strokes = []; for (let k = 0; k < nStrokes; k++) { const a0 = 10 + k * 10; strokes.push({ id: `S${k + 1}`, index: k + 1, source: 'template', label: null, action: { start: a0, end: a0 + 7 }, rest: { start: a0 + 7, end: a0 + 10 } }); }
  const rms = rmsSeries({ fs: 20, dur: total, f: (t, i) => (strokes.some(s => t >= s.action.start && t < s.action.end) ? rmsActive : rmsRest) + noise(i) });
  return { roll, rms, segmentation: { baseline_window: { ...STILL, source: 'template' }, strokes, source: 'template', notes: [] } };
}

test('[R10] 不同日期（不同資料）使用同一套 V0.1 規則與參數；結果只取決於資料', () => {
  const dayA = evaluateMeasurement(measurement({ rollShape: pulse(12, 13, 25) }));
  const dayB = evaluateMeasurement(measurement({ rollShape: pulse(22, 23, 25) }));
  const dayC = evaluateMeasurement(measurement({ rollShape: () => 0 }));
  for (const d of [dayA, dayB, dayC]) { assert.equal(d.rules_version, RULES_VERSION); assert.deepEqual(d.params, { ...SPEC_PARAMS, ...IMPL_PARAMS }); assert.deepEqual(d.params_overridden, {}); }
  assert.deepEqual(dayA.strokes.map(s => s.final), ['imu_alert', 'none']);
  assert.deepEqual(dayB.strokes.map(s => s.final), ['none', 'imu_alert']);
  assert.deepEqual(dayC.strokes.map(s => s.final), ['none', 'none']);
  // 同一份資料重複評估 → 完全相同（決定性）
  assert.deepEqual(evaluateMeasurement(measurement({ rollShape: pulse(12, 13, 25) })), dayA);
});

test('整次測量：不修改輸入、逐 stroke 帶 EMG 統計與 IMU 最大偏差', () => {
  const m = measurement({ rollShape: pulse(12, 13, 25) });
  const snap = JSON.stringify(m);
  const r = evaluateMeasurement(m);
  assert.equal(JSON.stringify(m), snap);
  const s1 = r.strokes[0];
  assert.equal(s1.imu.status, 'alert'); close(s1.imu.max_abs_delta, 25); assert.ok(s1.imu.exceed_duration_s >= 0.3);
  assert.equal(s1.emg.status, 'clear'); assert.ok(s1.emg.ratio > 5);
  assert.equal(s1.final, 'imu_alert'); assert.equal(s1.final_label_zh, 'IMU 角度偏移提醒');
  assert.equal(r.counts.imu_alerts, 1); assert.equal(r.counts.imu_alert_strokes, 1); assert.equal(r.counts.final_none, 1);
});

test('整次測量：EMG 無效但 IMU 有效 → 仍分析 IMU；警示不被隱藏，正常也不被誤判', () => {
  const m = measurement({ rollShape: pulse(12, 13, 25) });
  const r = evaluateMeasurement({ ...m, emg_validity: { valid: false, code: 'emg_time_reset', reason: 'EMG 時間軸重置' } });
  assert.deepEqual(r.strokes.map(s => s.final), ['imu_alert', 'insufficient']);
  assert.equal(r.strokes[0].emg.status, 'insufficient'); assert.match(r.strokes[0].final_label_zh, /EMG 資料不足/);
  assert.equal(r.strokes[1].imu.status, 'none');
  assert.equal(r.emg.status, 'insufficient');
});

test('整次測量：沒有 IMU 通道 → 全部資料不足；EMG 仍個別評估', () => {
  const m = measurement(); const r = evaluateMeasurement({ ...m, roll: null });
  assert.ok(r.strokes.every(s => s.final === 'insufficient')); assert.ok(r.strokes.every(s => s.emg.status === 'clear'));
  assert.equal(r.imu.status, 'insufficient');
});

test('整次測量：沒有 RMS（例如舊格式）→ EMG 資料不足，不從 emg_adc 推算', () => {
  const m = measurement(); const r = evaluateMeasurement({ ...m, rms: null });
  assert.ok(r.strokes.every(s => s.emg.status === 'insufficient' && s.emg.reasons[0].code === 'no_rms_channel'));
  assert.deepEqual(r.strokes.map(s => s.final), ['insufficient', 'insufficient']);
});

test('整次測量：IMU 中斷的那一次 stroke 為資料不足，其他 stroke 不受影響', () => {
  const r = evaluateMeasurement(measurement({ rollDrop: t => t >= 22 && t < 25 }));
  assert.deepEqual(r.strokes.map(s => s.imu.status), ['none', 'insufficient']);
  assert.deepEqual(r.strokes.map(s => s.final), ['none', 'insufficient']);
});

test('整次測量：EMG weak + IMU none → EMG 活動差異提醒；weak + alert → 雙項警示', () => {
  const r = evaluateMeasurement(measurement({ rmsActive: 20, rollShape: pulse(22, 23, -25) }));
  assert.deepEqual(r.strokes.map(s => s.final), ['emg_weak', 'both']);
  assert.deepEqual(r.strokes.map(s => s.final_label_zh), ['EMG 活動差異提醒', '雙項警示']);
});

test('輔助：nominalDt 與 findGaps', () => {
  const s = rollSeries({ fs: 10, dur: 5, drop: t => t > 2 && t < 3 });
  close(nominalDt(s), 0.1);
  const g = findGaps(s, 0, 5, 0.3);
  assert.equal(g.gaps.length, 1); assert.equal(g.gaps[0].kind, 'interior');
  assert.equal(findGaps({ t: [], v: [] }, 0, 5, 0.3).gaps[0].kind, 'no_data');
});

test('免責聲明隨結果輸出', () => {
  const r = evaluateMeasurement(measurement());
  assert.ok(r.disclaimers_zh.some(x => x.includes('不代表姿勢正確')) && r.disclaimers_zh.some(x => x.includes('不代表肌肉沒有出力')));
});
