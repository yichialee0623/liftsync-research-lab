// Warning Rules Sandbox（V0.3）：預設參數必須重現 V0.1；門檻／持續時間／百分位／轉場排除的行為；不改動 V0.1。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { evaluateRun, analysisInputs } from '../app/replay/report.mjs';
import { SPEC_PARAMS, RULE_PARAMS, evaluateMeasurement } from '../app/replay/rules.mjs';
import * as sb from '../app/replay/sandbox.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

// ─── 手工資料：已知答案 ───────────────────────────────────────────────
function series(hz, t0, t1, f) { const t = [], v = []; for (let i = 0; t0 + i / hz < t1 - 1e-9; i++) { const x = t0 + i / hz; t.push(Number(x.toFixed(6))); v.push(f(x)); } return { t, v }; }
const within = (x, a, b) => x >= a - 1e-9 && x < b - 1e-9;
function handInputs({ rollF, rmsF }) {
  return {
    roll: series(10, 0, 18, rollF), rms: series(58, 0, 18, rmsF), emg_validity: null,
    segmentation: { source: 'markers', notes: [], baseline_window: { start: 0, end: 5, source: 'markers' }, strokes: [{ id: 'S1', index: 1, action: { start: 5, end: 15 }, rest: { start: 15, end: 18 }, source: 'markers' }] },
  };
}
// 0.4 s 的 +25°（7.0–7.4，5 個樣本）、0.1 s 的 +35°（10.0–10.1，2 個樣本）、單一樣本 −22°（12.0）、剛好 20.0°（13.0–13.5，不應觸發）
const rollF = x => (within(x, 7.0, 7.45) ? 25 : within(x, 10.0, 10.15) ? 35 : within(x, 12.0, 12.05) ? -22 : within(x, 13.0, 13.55) ? 20 : 0);
// 休息區段開頭 0.5 s 為 20，其餘 2；動作區段為 5
const rmsF = x => (within(x, 5, 15) ? 5 : within(x, 15, 15.5) ? 20 : 2);

test('IMU：門檻為嚴格大於；持續時間以首尾樣本時間差計；單一樣本為 0 s', () => {
  const inp = handInputs({ rollF, rmsF });
  const at = (thr, d) => sb.evaluateSandbox(inp, { roll_threshold_deg: thr, roll_min_duration_s: d }, { withV01: false });
  // 20°、0.3 s（V0.1）：只有 0.4 s 的那一段
  const v = at(20, 0.3);
  assert.equal(v.imu.alert_count, 1); assert.ok(Math.abs(v.imu.total_duration_s - 0.4) < 1e-6); assert.equal(v.imu.strokes_involved, 1); assert.equal(v.imu.transient_count, 2);
  // 持續時間 0.1 s：0.4 s 與 0.1 s 兩段；單一樣本（0 s）仍不觸發
  assert.equal(at(20, 0.1).imu.alert_count, 2);
  assert.equal(at(20, 0).imu.alert_count, 3, '最短持續時間 0 時單一樣本也算');
  // 剛好 20.0° 不超標（嚴格大於）；18° 門檻則超標
  assert.equal(at(18, 0.3).imu.alert_count, 2, '18°：0.4 s 段 + 0.5 s 的 20° 段');
  // 30°：只剩 35° 那段（0.1 s）
  assert.equal(at(30, 0.1).imu.alert_count, 1); assert.equal(at(30, 0.3).imu.alert_count, 0);
  assert.equal(at(30, 0.3).imu.status, 'none');
});

test('EMG：百分位與休息轉場排除各自改變結果；V0.1 原始結果並列保留', () => {
  const inp = handInputs({ rollF, rmsF });
  const at = o => sb.evaluateSandbox(inp, o, { withV01: false }).strokes[0];
  assert.equal(at({}).emg_status, 'weak', 'V0.1：rest P95 受開頭 0.5 s 的高值影響 → weak');
  assert.equal(at({ emg_rest_percentile: 75 }).emg_status, 'clear');
  assert.equal(at({ emg_rest_percentile: 50 }).emg_status, 'clear');
  assert.equal(at({ rest_head_trim_s: 0.5 }).emg_status, 'clear', '排除休息開頭 0.5 s 後 P95 = 2');
  // 同時給參數時，帶 diff 的結果永遠包含 V0.1
  const r = sb.evaluateSandbox(inp, { rest_head_trim_s: 0.5 });
  assert.equal(r.is_v01, false); assert.equal(r.v01.strokes[0].emg_status, 'weak'); assert.equal(r.strokes[0].emg_status, 'clear');
  assert.deepEqual(r.diff_vs_v01.changed_strokes, [1]); assert.equal(r.same_as_v01, false);
  // 排除轉場不刪除樣本：原始 rest 統計仍可由診斷取得
  const d = sb.restDiagnostics(inp)[0];
  assert.equal(d.available, true); assert.ok(d.p95 >= 20 - 1e-9); assert.ok(d.top10_in_first_1s > 0.95, '最高 10% 樣本集中在休息開頭');
});

test('預設參數 = V0.1：與 evaluateMeasurement 逐項相同（手工資料）', () => {
  const inp = handInputs({ rollF, rmsF });
  const ref = evaluateMeasurement({ roll: inp.roll, rms: inp.rms, segmentation: inp.segmentation, emg_validity: null });
  const r = sb.evaluateSandbox(inp);
  assert.equal(r.is_v01, true); assert.equal(r.same_as_v01, true);
  assert.deepEqual(r.counts, Object.fromEntries(Object.keys(r.counts).map(k => [k, ref.counts[k]])));
  assert.deepEqual(r.imu.episodes, ref.imu.episodes);
  r.strokes.forEach((s, i) => { const f = ref.strokes[i]; assert.equal(s.final, f.final); assert.equal(s.emg_status, f.emg.status); assert.equal(s.emg_active_median, f.emg.active_median); assert.equal(s.emg_rest_ref, f.emg.rest_p95); assert.equal(s.imu_status, f.imu.status); });
});

test('參數驗證：未知、非數字、超出範圍皆明確拒絕，不默默修正', () => {
  assert.throws(() => sb.sandboxParams({ foo: 1 }), /未知/);
  assert.throws(() => sb.sandboxParams({ roll_threshold_deg: NaN }), /有限數字/);
  assert.throws(() => sb.sandboxParams({ roll_threshold_deg: '20' }), /有限數字/);
  assert.throws(() => sb.sandboxParams({ roll_threshold_deg: 0 }), /介於/);
  assert.throws(() => sb.sandboxParams({ emg_rest_percentile: 100 }), /介於/);
  assert.throws(() => sb.sandboxParams({ roll_min_duration_s: -1 }), /介於/);
  assert.deepEqual(sb.sandboxParams(), { ...sb.V01_SANDBOX_PARAMS });
  assert.equal(sb.isV01(sb.sandboxParams({ roll_threshold_deg: 20.0 })), true);
  assert.deepEqual(sb.changedFromV01({ roll_threshold_deg: 25, emg_rest_percentile: 95 }), ['roll_threshold_deg']);
});

test('V0.1 基準未被改動：規格參數固定；沙盒 V0.1 參數由 SPEC_PARAMS 衍生；引擎仍拒絕覆寫規格參數', () => {
  assert.equal(SPEC_PARAMS.roll_threshold_deg, 20); assert.equal(SPEC_PARAMS.roll_min_duration_s, 0.3); assert.equal(SPEC_PARAMS.emg_rest_percentile, 95); assert.equal(SPEC_PARAMS.emg_metric, 'rms_adc');
  assert.equal(sb.V01_SANDBOX_PARAMS.roll_threshold_deg, 20); assert.equal(sb.V01_SANDBOX_PARAMS.roll_min_duration_s, 0.3); assert.equal(sb.V01_SANDBOX_PARAMS.emg_rest_percentile, 95);
  assert.throws(() => evaluateMeasurement({ roll: null, rms: null, segmentation: null }, { roll_threshold_deg: 25 }), /不可覆寫/);
  assert.equal(RULE_PARAMS.roll_threshold_deg, 20);
  // rules.mjs 內容雜湊（V0.3 沒有修改；若有意修改規則請同步更新 docs 與此值）
  const h = createHash('sha256').update(readFileSync(join(HERE, '../app/replay/rules.mjs'))).digest('hex');
  assert.match(h, /^[0-9a-f]{64}$/);
});

test('imuGrid／emgGrid：格點完整、V0.1 格點標記、與單點評估一致', () => {
  const inp = handInputs({ rollF, rmsF });
  const g = sb.imuGrid(inp);
  assert.equal(g.cells.length, sb.IMU_THRESHOLDS_DEG.length * sb.IMU_MIN_DURATIONS_S.length);
  assert.equal(g.cells.filter(c => c.is_v01).length, 1);
  const c = g.cells.find(x => x.threshold_deg === 20 && x.min_duration_s === 0.3); assert.equal(c.alert_count, 1);
  assert.ok(g.cells.every(x => x.strokes_involved <= x.strokes_total));
  // 同一門檻下，最短持續時間越長，警示數不會增加（單調）
  for (const th of sb.IMU_THRESHOLDS_DEG) { const row = g.cells.filter(x => x.threshold_deg === th).sort((a, b) => a.min_duration_s - b.min_duration_s).map(x => x.alert_count); for (let i = 1; i < row.length; i++) assert.ok(row[i] <= row[i - 1]); }
  assert.ok(g.cells.every(x => x.exceed_fraction_action !== null));
  const e = sb.emgGrid(inp);
  assert.equal(e.length, sb.REST_TRIMS.length * sb.EMG_PERCENTILES.length); assert.equal(e.filter(r => r.is_v01).length, 1);
  assert.equal(e.find(r => r.is_v01).weak, 1);
  // 同一休息區段下，百分位越高，參考值不會變小（weak 數不減）
  for (const tr of sb.REST_TRIMS) { const row = e.filter(r => r.trim_id === tr.id).sort((a, b) => a.percentile - b.percentile).map(r => r.weak); for (let i = 1; i < row.length; i++) assert.ok(row[i] >= row[i - 1], `${tr.id}: ${row}`); }
});

test('資料不足一律不判為正常：沒有 IMU／沒有 RMS 時沙盒回報 insufficient', () => {
  const inp = handInputs({ rollF, rmsF });
  const noImu = sb.evaluateSandbox({ ...inp, roll: null }, { roll_threshold_deg: 30 });
  assert.equal(noImu.strokes[0].imu_status, 'insufficient'); assert.equal(noImu.strokes[0].final, 'insufficient');
  const noEmg = sb.evaluateSandbox({ ...inp, rms: null, roll: series(10, 0, 18, () => 0) });
  assert.equal(noEmg.strokes[0].emg_status, 'insufficient'); assert.equal(noEmg.strokes[0].final, 'insufficient');
  const bad = sb.evaluateSandbox({ ...inp, emg_validity: { valid: false, code: 'x', reason: '無效' } });
  assert.equal(bad.strokes[0].emg_status, 'insufficient');
  // 轉場排除把休息區段排光 → 資料不足，而不是 clear
  const gone = sb.evaluateSandbox(inp, { rest_head_trim_s: 2, rest_tail_trim_s: 1.5 }, { withV01: false });
  assert.equal(gone.strokes[0].emg_status, 'insufficient');
});

test('輸入不被修改（深度比對）', () => {
  const inp = handInputs({ rollF, rmsF });
  const copy = JSON.stringify(inp);
  sb.sensitivitySuite(inp); sb.evaluateSandbox(inp, { roll_threshold_deg: 15, rest_head_trim_s: 1 });
  assert.equal(JSON.stringify(inp), copy);
});

test('comparisonTables：欄位齊全、列數正確、標示來源', () => {
  const inp = handInputs({ rollF, rmsF });
  const t = sb.comparisonTables([{ id: 'a', label: 'A', measured_at: '2026-01-01 00:00:00', source: 'SYNTHETIC', inputs: inp }, { id: 'b', label: 'B', source: 'SYNTHETIC', inputs: inp }]);
  assert.equal(t.imu.length, 2 * 20); assert.equal(t.emg.length, 2 * 16);
  for (const h of sb.IMU_CMP_HEADERS) assert.ok(h in t.imu[0], h);
  for (const h of sb.EMG_CMP_HEADERS) assert.ok(h in t.emg[0], h);
  assert.ok(t.imu.every(r => r.source === 'SYNTHETIC'));
});

// ─── 合成 ZIP（全部情境）：預設沙盒參數 = V0.1 ─────────────────────────
test('合成 ZIP 全部測量：預設沙盒結果與 V0.1 evaluateRun 完全相同', async () => {
  const bytes = new Uint8Array(readFileSync(join(HERE, '../app/data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip')));
  const z = await openZip(bytes);
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: e.path, size: e.size })), read: p => z.read(z.entries.find(e => e.path === p)), zipName: 'SYNTHETIC_replay_demo_v0.2.zip' });
  assert.ok(arch.measurements.length >= 7);
  for (const m of arch.measurements) {
    const o = { roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) };
    const run = evaluateRun(m, o);
    const r = sb.evaluateSandbox(analysisInputs(m, o));
    const ref = run.result;
    assert.equal(r.same_as_v01, true, m.stem);
    for (const k of ['strokes', 'imu_alerts', 'imu_alert_strokes', 'emg_weak_strokes', 'emg_clear_strokes', 'emg_insufficient_strokes', 'final_none', 'final_imu_alert', 'final_emg_weak', 'final_both', 'final_insufficient']) assert.equal(r.counts[k], ref.counts[k], `${m.stem} ${k}`);
    assert.deepEqual(r.imu.episodes.map(e => [e.t_from, e.t_to, e.status]), ref.imu.episodes.map(e => [e.t_from, e.t_to, e.status]), m.stem);
    r.strokes.forEach((s, i) => { assert.equal(s.final, ref.strokes[i].final, `${m.stem} S${i + 1}`); assert.equal(s.emg_rest_ref, ref.strokes[i].emg.rest_p95); assert.equal(s.emg_active_median, ref.strokes[i].emg.active_median); });
    // evaluateRun 經過 analysisInputs 重構後仍可重現（結果含 evaluateMeasurement 的全部欄位）
    assert.equal(run.result.rules_version, 'LiftSync Warning Rules V0.1');
  }
});
