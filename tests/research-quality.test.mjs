import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChecks, toSpans, DEFAULT_PARAMS, QC_VERSION } from '../app/research/quality.mjs';
import { load, fromText, byId } from './helpers/research.mjs';

test('乾淨的新版特徵檔：上游協定行為（缺 F 行）顯示為漏序，偽影顯示為原始窗近端點', () => {
  const { qc } = load('SYN_A_biceps_emg_features.csv');
  assert.equal(qc.qc_version, QC_VERSION);
  const seq = byId(qc, 'emg.seq_gap'); assert.equal(seq.status, 'warn'); assert.equal(seq.metrics.missing_records, 1); assert.equal(seq.spans[0].row_from, 1501);
  const raw = byId(qc, 'emg.rail_raw'); assert.equal(raw.status, 'warn'); assert.equal(raw.total_spans, 1);
  assert.ok(raw.spans[0].t_from >= 33.2 && raw.spans[0].t_to < 33.7, '偽影時段 33.2–33.6 s');
  assert.equal(byId(qc, 'emg.rail_mean').status, 'pass', '平均 ADC 未近端點（偽影只在部分讀值）');
  for (const id of ['emg.time_reset', 'emg.baseline_change', 'emg.difference_consistency', 'emg.mav_rms_consistency', 'emg.missing']) assert.equal(byId(qc, id).status, 'pass', id);
  assert.equal(byId(qc, 'dataset.channels').status, 'info');
});

test('故障注入檔：每項注入都被抓到，位置與數量正確', () => {
  const { qc } = load('SYN_FAULTS_emg_features.csv');
  assert.equal(qc.verdict, 'fail');
  const miss = byId(qc, 'emg.missing'); assert.equal(miss.count, 6); assert.deepEqual([miss.spans[0].row_from, miss.spans[0].row_to], [601, 606]);
  const base = byId(qc, 'emg.baseline_change'); assert.equal(base.count, 300); assert.deepEqual([base.spans[0].row_from, base.spans[0].row_to], [1801, 2100]); assert.equal(base.metrics.distinct, 2);
  const seq = byId(qc, 'emg.seq_gap'); assert.equal(seq.metrics.gaps, 2); assert.equal(seq.metrics.missing_records, 26);
  const reset = byId(qc, 'emg.time_reset'); assert.equal(reset.status, 'fail'); assert.equal(reset.spans[0].row_from, 3201);
  const gap = byId(qc, 'emg.time_gap'); assert.equal(gap.status, 'warn'); assert.equal(gap.count, 1); assert.ok(gap.metrics.output_rate_hz > 55 && gap.metrics.output_rate_hz < 65, '重置不扭曲輸出節奏估計');
  assert.equal(byId(qc, 'emg.difference_consistency').status, 'pass', '基準變化時差值仍一致（注入同步修改）');
  assert.match(base.trigger_zh, /baseline/); assert.ok(miss.spans[0].line_from === 602, '原始行號 = 資料列 + 標題列');
});

test('舊版四欄：缺少欄位的檢查顯示「無法評估」而不是通過', () => {
  const { qc } = load('SYN_A_biceps_emg_compatible.csv');
  for (const id of ['emg.seq_gap', 'emg.rail_raw', 'emg.mav_rms_consistency']) { const c = byId(qc, id); assert.equal(c.status, 'na', id); assert.ok(c.na_reason_zh.length > 5); }
  assert.equal(byId(qc, 'emg.baseline_change').status, 'pass');
  assert.equal(qc.verdict, 'pass');
});

test('接地對照（全 0）：常數訊號與平均 ADC 近端點警示', () => {
  const { qc } = load('SYN_FAULTS_legacy_ground.csv');
  assert.equal(byId(qc, 'emg.constant_signal').status, 'warn');
  assert.equal(byId(qc, 'emg.rail_mean').count, 596);
});

test('IMU 故障：缺值、停更、超出角度範圍；零點身份無法評估', () => {
  const { qc } = load('SYN_FAULTS_imu_9col.csv');
  assert.equal(byId(qc, 'imu.missing').spans[0].row_from, 101);
  assert.equal(byId(qc, 'imu.time_gap').spans[0].row_from, 301);
  assert.equal(byId(qc, 'imu.angle_range').spans[0].row_from, 451); assert.equal(byId(qc, 'imu.angle_range').status, 'fail');
  assert.equal(byId(qc, 'imu.zero_identity').status, 'na'); assert.equal(byId(qc, 'imu.seq_gap').status, 'na');
  assert.equal(byId(load('SYN_A_imu_3col.csv').qc, 'imu.six_axis').status, 'na');
});

test('通道缺失：Session 的 IMU 陣列為空 → 警示；合成來源 → 警示', () => {
  const { qc } = load('SYN_FAULTS_session_no_imu.json');
  assert.equal(byId(qc, 'dataset.channels').status, 'warn'); assert.match(byId(qc, 'dataset.channels').detail_zh, /IMU 無資料/);
  assert.equal(byId(qc, 'dataset.synthetic_source').status, 'warn');
});

test('時間重置、序號重置、device_epoch 改變', () => {
  const text = 'time_ms,seq,device_ms,host_rx_monotonic_ms,feature_host_rx_monotonic_ms,emg_adc,baseline,difference,mav_adc,rms_adc,raw_min,raw_max,count_le10,count_ge1000\n' +
    [[0, 0, 100], [17, 1, 117], [34, 2, 134], [5, 0, 105], [22, 1, 122]].map(([t, s, d]) => `${t},${s},${d},${d + 1},${d + 1},512,512,0,2,3,505,519,0,0`).join('\n') + '\n';
  const { qc } = fromText('reset.csv', text);
  assert.equal(byId(qc, 'emg.time_reset').count, 1); assert.equal(byId(qc, 'emg.time_reset').spans[0].row_from, 4);
  assert.equal(byId(qc, 'emg.seq_gap').status, 'fail'); assert.equal(byId(qc, 'emg.seq_gap').metrics.resets, 1);
});

test('MAV > RMS、差值不符：新格式為不一致（fail）', () => {
  const h = 'time_ms,seq,device_ms,host_rx_monotonic_ms,feature_host_rx_monotonic_ms,emg_adc,baseline,difference,mav_adc,rms_adc,raw_min,raw_max,count_le10,count_ge1000\n';
  const { qc } = fromText('bad.csv', h + '0,0,1,1,1,512,512,0,5,3,500,520,0,0\n17,1,18,18,18,512,512,4,2,3,500,520,0,0\n34,2,35,35,35,512,512,0,2,3,500,520,0,0\n');
  assert.equal(byId(qc, 'emg.mav_rms_consistency').count, 1); assert.equal(byId(qc, 'emg.mav_rms_consistency').status, 'fail');
  assert.equal(byId(qc, 'emg.difference_consistency').count, 1); assert.equal(byId(qc, 'emg.difference_consistency').status, 'fail');
});

test('參數可調且記錄在結果中（版次＋參數）', () => {
  const { dataset } = load('SYN_A_biceps_emg_compatible.csv');
  const qc = runChecks(dataset, { rail_low: 600 });
  assert.equal(qc.params.rail_low, 600); assert.equal(qc.params.rail_high, DEFAULT_PARAMS.rail_high);
  assert.ok(qc.checks.find(c => c.id === 'emg.rail_mean').count > 0); assert.match(qc.checks.find(c => c.id === 'emg.rail_mean').trigger_zh, /≤ 600/);
});

test('區段合併：連續列合為一段，超過上限標記截斷', () => {
  const ch = { time: { t: [0, 1, 2, 3, 4, 5, 6] }, row_lines: [2, 3, 4, 5, 6, 7, 8] };
  const s = toSpans([1, 2, 3, 5], ch);
  assert.deepEqual(s.spans.map(x => [x.row_from, x.row_to, x.n, x.t_from, x.t_to, x.line_from]), [[2, 4, 3, 1, 3, 3], [6, 6, 1, 5, 5, 7]]);
  const many = toSpans([0, 2, 4, 6], ch, 2); assert.equal(many.spans.length, 2); assert.equal(many.total_spans, 4); assert.equal(many.truncated, true);
});

test('旗標列集合：只收警示與不一致；常數訊號不整段排除', () => {
  const { qc } = load('SYN_FAULTS_emg_features.csv');
  assert.ok(qc.flagged_rows.emg.has(600) && qc.flagged_rows.emg.has(1800));
  assert.ok(qc.usable.emg.unflagged_fraction > 0.8 && qc.usable.emg.unflagged_fraction < 1);
  const g = load('SYN_FAULTS_legacy_ground.csv').qc; assert.equal(g.flagged_rows.emg.size, 596, '由平均 ADC 近端點旗標，不由常數訊號');
});
