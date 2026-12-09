import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metricsFor, metricValues, intervalStats, runSummary, cueIntervalsFromTemplate, cueIntervalsFromMarkers, compareRuns, statsRows, rowsToArrays, STATS_HEADERS, PROTOCOL_70S, BASIS } from '../app/research/analysis.mjs';
import { newRun, attachToRun, addInterval, removeInterval, analysisConfig, restoreConfig, runRange, qcReport, qcCsvRows, QC_CSV_HEADERS, resetRunSeq } from '../app/research/project.mjs';
import { toCSV } from '../app/core/export.mjs';
import { load, fromText } from './helpers/research.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const tiny = () => fromText('tiny.csv', 'time_ms,emg_adc,baseline,difference\n0,500,500,0\n100,502,500,2\n200,,500,\n300,494,500,-6\n400,510,500,10\n500,500,500,0\n');

test('區間統計：左閉右開、缺值不補 0、ddof=1、R-7 IQR', () => {
  const { dataset } = tiny(); const ch = dataset.channels.emg;
  const s = intervalStats(ch, 'difference', { id: 'a', kind: 'action', basis: BASIS.MANUAL, start_s: 0.1, end_s: 0.5 });
  // 0.1 ≤ t < 0.5 → 列 2,3,4,5 → 2, null, −6, 10
  assert.equal(s.n_rows, 4); assert.equal(s.n_valid, 3); assert.equal(s.n_missing, 1);
  close(s.mean, 2); close(s.sd, 8); assert.equal(s.min, -6); assert.equal(s.max, 10); close(s.median, 2);
  close(s.q1, -2); close(s.q3, 6); close(s.iqr, 8);
  const abs = intervalStats(ch, 'abs_difference', { id: 'b', kind: 'action', basis: BASIS.MANUAL, start_s: 0.1, end_s: 0.5 }); close(abs.mean, 6);
  const one = intervalStats(ch, 'difference', { id: 'c', kind: 'rest', basis: BASIS.MANUAL, start_s: 0, end_s: 0.1 });
  assert.equal(one.n_valid, 1); assert.equal(one.sd, null); assert.equal(one.reasons.sd, 'need_at_least_2_valid_samples');
});

test('排除品質旗標列：計數保留，數值不計入', () => {
  const { dataset } = tiny(); const ch = dataset.channels.emg;
  const s = intervalStats(ch, 'difference', { id: 'a', kind: 'action', basis: BASIS.MANUAL, start_s: 0, end_s: 1 }, { exclude: new Set([4]) });
  assert.equal(s.n_excluded_flagged, 1); assert.equal(s.n_valid, 4); close(s.mean, (0 + 2 - 6 + 0) / 4);
});

test('可用指標依格式：舊版無 MAV/RMS，衍生 |difference| 有說明', () => {
  const legacy = metricsFor(load('SYN_A_biceps_emg_compatible.csv').dataset.channels.emg).map(m => m.key);
  assert.deepEqual(legacy, ['abs_difference', 'difference', 'emg_adc']);
  const nu = metricsFor(load('SYN_A_biceps_emg_features.csv').dataset.channels.emg).map(m => m.key);
  assert.deepEqual(nu.slice(0, 2), ['rms_adc', 'mav_adc']);
  const imu3 = metricsFor(load('SYN_A_imu_3col.csv').dataset.channels.imu).map(m => m.key); assert.deepEqual(imu3, ['pitch', 'roll']);
  assert.equal(metricsFor(load('SYN_A_imu_9col.csv').dataset.channels.imu).length, 8);
  const ch = load('SYN_A_biceps_emg_compatible.csv').dataset.channels.emg;
  assert.equal(metricValues(ch, 'abs_difference').every(v => v === null || v >= 0), true);
});

test('70 秒提示模板：12 段、0–70 s 連續、5 段動作各 7 s', () => {
  const iv = cueIntervalsFromTemplate(2);
  assert.equal(iv.length, 12); assert.equal(iv[0].start_s, 2); assert.equal(iv.at(-1).end_s, 72);
  for (let i = 1; i < iv.length; i++) assert.equal(iv[i].start_s, iv[i - 1].end_s);
  const act = iv.filter(x => x.kind === 'action'); assert.equal(act.length, 5); assert.ok(act.every(x => x.end_s - x.start_s === 7 && x.basis === BASIS.CUE));
  assert.equal(PROTOCOL_70S.segments.length, 12);
  assert.throws(() => cueIntervalsFromTemplate(NaN));
});

test('由 Session 提示標記建立提示區間（不轉成人工觀察）', () => {
  const { dataset } = load('SYN_B_biceps_session.json');
  const iv = cueIntervalsFromMarkers(dataset.markers);
  assert.equal(iv.length, 12); assert.ok(iv.every(x => x.basis === BASIS.CUE));
  assert.equal(iv.filter(x => x.kind === 'action').length, 5);
});

function synthRun(file, muscle, configuration, label) {
  const run = newRun({ label, muscle, configuration, source_kind: 'synthetic', purpose: 'experiment' });
  attachToRun(run, load(file));
  for (const iv of cueIntervalsFromTemplate(0)) addInterval(run, iv, runRange(run));
  return run;
}

test('回合彙總：合成振幅順序被正確反映（A=40 > D=34 > B=28），休息接近雜訊底', () => {
  const A = synthRun('SYN_A_biceps_emg_features.csv', '肱二頭肌', 'cfg1', 'A'), D = synthRun('SYN_D_biceps_emg_features.csv', '肱二頭肌', 'cfg1', 'D'), B = synthRun('SYN_B_biceps_session.json', '肱二頭肌', 'cfg1', 'B');
  const a = runSummary(A, 'rms_adc', BASIS.CUE), d = runSummary(D, 'rms_adc', BASIS.CUE), b = runSummary(B, 'rms_adc', BASIS.CUE);
  const am = x => x.by_kind.action.mean_of_interval_means;
  assert.ok(am(a) > am(d) && am(d) > am(b), `${am(a)} > ${am(d)} > ${am(b)}`);
  for (const x of [a, d, b]) { assert.ok(x.by_kind.rest.mean_of_interval_means > 2.5 && x.by_kind.rest.mean_of_interval_means < 6); assert.ok(x.contrast.ratio > 3); assert.equal(x.by_kind.action.n_intervals, 5); }
  const p = runSummary(B, 'pitch', BASIS.CUE); assert.equal(p.contrast.ratio, null); assert.match(p.contrast.ratio_reason, /非幅度/); assert.ok(p.contrast.difference > 10);
  const legacy = synthRun('SYN_A_biceps_emg_compatible.csv', '肱二頭肌', 'cfg1', 'L');
  assert.equal(runSummary(legacy, 'rms_adc', BASIS.CUE).available, false);
  assert.equal(runSummary(A, 'pitch', BASIS.CUE).available, false);
  assert.equal(runSummary(A, 'rms_adc', BASIS.MANUAL).per_interval.length, 0, '人工觀察與提示分開');
});

test('比較：不同肌肉分組不比較；未填肌肉或配置者排除並說明原因', () => {
  const runs = [synthRun('SYN_A_biceps_emg_features.csv', '肱二頭肌', 'cfg1', 'A'), synthRun('SYN_D_biceps_emg_features.csv', '肱二頭肌', 'cfg1', 'D'), synthRun('SYN_B_biceps_session.json', '肱二頭肌', 'cfg1', 'B'),
    synthRun('SYN_C_forearm_emg_features.csv', '前臂屈肌', 'cfg2', 'C'), synthRun('SYN_D_biceps_emg_features.csv', '肱二頭肌', '', 'noCfg'), synthRun('SYN_D_biceps_emg_features.csv', '', 'cfg1', 'noMuscle'),
    synthRun('SYN_D_biceps_emg_features.csv', '肱二頭肌', 'cfg9', 'otherCfg')];
  const c = compareRuns(runs, 'rms_adc', BASIS.CUE);
  assert.equal(c.separated_by_muscle, true);
  assert.deepEqual(c.groups.map(g => [g.muscle, g.configuration, g.runs.length].join('/')).sort(), ['前臂屈肌/cfg2/1', '肱二頭肌/cfg1/3', '肱二頭肌/cfg9/1'].sort());
  assert.deepEqual(c.excluded.map(e => e.label).sort(), ['noCfg', 'noMuscle']);
  const g = c.groups.find(x => x.runs.length === 3); assert.ok(g.notes.some(n => /格式不同/.test(n))); assert.ok(g.between_runs.action_mean_of_means.cv > 0);
  assert.ok(c.groups.find(x => x.muscle === '前臂屈肌').notes.some(n => /只有 1 個回合/.test(n)));
});

test('區間管理：同依據不重疊、跨依據可重疊、超出範圍拒絕', () => {
  const run = newRun({ label: 'x' }); attachToRun(run, load('SYN_D_biceps_emg_features.csv')); const r = runRange(run);
  assert.equal(addInterval(run, { id: 'm1', basis: BASIS.MANUAL, kind: 'action', start_s: 10, end_s: 17 }, r).ok, true);
  const o = addInterval(run, { id: 'm2', basis: BASIS.MANUAL, kind: 'rest', start_s: 16, end_s: 20 }, r); assert.equal(o.ok, false); assert.match(o.errors[0], /重疊/);
  assert.equal(addInterval(run, { id: 'c1', basis: BASIS.CUE, kind: 'action', start_s: 10, end_s: 17 }, r).ok, true);
  assert.equal(addInterval(run, { id: 'm3', basis: BASIS.MANUAL, kind: 'rest', start_s: 70, end_s: 900 }, r).ok, false);
  assert.equal(addInterval(run, { id: 'm4', basis: BASIS.MANUAL, kind: 'rest', start_s: 5, end_s: 5 }, r).ok, false);
  assert.equal(removeInterval(run, 'm1'), true); assert.equal(run.manual_intervals.length, 0); assert.equal(run.cue_intervals.length, 1);
});

test('分析設定 JSON：不含量測數值；以 SHA-256 還原，缺檔明列', () => {
  resetRunSeq();
  const A = synthRun('SYN_A_biceps_emg_features.csv', '肱二頭肌', 'cfg1', 'A');
  attachToRun(A, load('SYN_A_imu_9col.csv')); A.imu_offset_s = 1.5;
  addInterval(A, { id: 'm1', basis: BASIS.MANUAL, kind: 'action', start_s: 10.2, end_s: 16.8, label: '觀察', note: '=SUM(A1)' }, runRange(A));
  const cfg = analysisConfig([A], { metric: 'rms_adc', basis: BASIS.MANUAL, excludeFlagged: true }, new Date('2026-12-09T00:00:00Z'));
  const text = JSON.stringify(cfg);
  assert.ok(text.length < 20000, '設定檔很小'); assert.ok(!/"emg_adc":\s*\d/.test(text)); assert.equal(cfg.export_permission, 'synthetic');
  assert.equal(cfg.runs[0].manual_observation_intervals.length, 1); assert.equal(cfg.runs[0].scheduled_cue_intervals.length, 12);
  assert.equal(cfg.source_commits.upstream_inspected.commit.slice(0, 7), '6347c8f');
  const res = restoreConfig(JSON.parse(text), [load('SYN_A_biceps_emg_features.csv'), load('SYN_A_imu_9col.csv')]);
  assert.equal(res.missing.length, 0); assert.equal(res.runs[0].imu_offset_s, 1.5); assert.equal(res.runs[0].manual_intervals[0].note, '=SUM(A1)');
  assert.equal(res.runs[0].alignment.status, 'independent_files_unverified');
  const part = restoreConfig(JSON.parse(text), [load('SYN_A_biceps_emg_features.csv')]);
  assert.equal(part.missing.length, 1); assert.equal(part.missing[0].file_name, 'SYN_A_imu_9col.csv');
  assert.throws(() => restoreConfig({ schema: 'x' }, []), /不是 Research Lab/);
});

test('Session 還原：同一檔兩通道不重複附加標記', () => {
  const B = synthRun('SYN_B_biceps_session.json', '肱二頭肌', 'cfg1', 'B');
  const cfg = analysisConfig([B]); const res = restoreConfig(cfg, [load('SYN_B_biceps_session.json')]);
  assert.equal(res.runs[0].markers.length, 13); assert.equal(res.runs[0].alignment.status, 'session_shared_host_time');
  const none = restoreConfig(cfg, []);
  assert.equal(none.missing.length, 1, 'Session 檔同時提供 EMG 與 IMU：缺檔只列一次');
});

test('統計 CSV 與檢查站報告：欄位齊全、試算表公式注入防護、無法評估不算通過', () => {
  const A = synthRun('SYN_A_biceps_emg_features.csv', '=肱二頭肌', 'cfg1', '+A');
  const rows = statsRows([A], ['rms_adc', 'mav_adc'], [BASIS.CUE]);
  assert.equal(rows.filter(r => r.scope === 'interval').length, 24);
  assert.ok(rows.some(r => r.scope === 'action_vs_rest' && r.contrast_ratio > 1));
  const csv = toCSV(STATS_HEADERS, rowsToArrays(rows));
  assert.ok(csv.includes("'=肱二頭肌") && csv.includes("'+A")); assert.ok(!/\r\n=/.test(csv));
  const items = [load('SYN_A_biceps_emg_compatible.csv')];
  const rep = qcReport(items, { sourceKindOf: () => 'synthetic' });
  assert.equal(rep.files[0].checks.some(c => c.status === 'na'), true); assert.equal(rep.files[0].checks[0].rows, undefined, '匯出不含列索引陣列');
  assert.equal(qcCsvRows(items)[0].length, QC_CSV_HEADERS.length);
});
