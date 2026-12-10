// 訓練成果回放頁（V0.4）資料層：不重算規則，只檢查「畫面讀值 = 原始序列」「警示 = Warning Rules V0.1 的輸出」。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { evaluateRun, alertList } from '../app/replay/report.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { jumpTarget } from '../app/replay/playback.mjs';
import * as R from '../app/results/model.mjs';
import { resultsCharts } from '../app/results/charts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
async function load(rel) {
  const z = await openZip(new Uint8Array(readFileSync(join(HERE, '..', 'app/data/synthetic', rel))));
  const map = new Map(z.entries.map(e => [`z/${e.path}`, e]));
  return analyzeArchive({ entries: [...map.entries()].map(([path, e]) => ({ path, size: e.size, last_modified: null })), read: p => z.read(map.get(p)), zipName: 'z', tz: 'Asia/Taipei' });
}
const arch = await load('validation/SYNTHETIC_validation_demo_v0.3.1.zip');
const arch2 = await load('replay/SYNTHETIC_replay_demo_v0.2.zip');
const all = [...arch.measurements, ...arch2.measurements];

test('警示與逐次判定與歷史數據回放頁（evaluateRun）完全相同：回放頁與訓練成果頁不會給出不同結果', () => {
  for (const m of all) {
    const pr = R.prepareRun(m), opts = { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) };
    const run = evaluateRun(m, opts);
    assert.deepEqual(pr.run.result, run.result, m.id); assert.deepEqual(pr.alerts, alertList(run), m.id);
    assert.equal(pr.strokes.length, run.result.strokes.length); for (const s of pr.strokes) assert.equal(s.final, run.result.strokes.find(x => x.index === s.index).final);
  }
});

test('警示狀態對應：綠＝未觸發、黃＝EMG、紅＝IMU、紅雙標記＝兩者、灰＝資料不足；顏色之外有符號與文字', () => {
  assert.deepEqual(Object.fromEntries(['none', 'emg_weak', 'imu_alert', 'both', 'insufficient'].map(k => [k, R.STATE[k].tone])), { none: 'green', emg_weak: 'yellow', imu_alert: 'red', both: 'red-double', insufficient: 'gray' });
  for (const s of Object.values(R.STATE)) { assert.ok(s.mark.length > 0 && s.zh.length > 0); }
  const seen = new Set(all.flatMap(m => R.prepareRun(m).strokes.map(s => s.final)));
  for (const k of ['none', 'imu_alert', 'both', 'insufficient']) assert.ok(seen.has(k), `合成範例應涵蓋 ${k}`);
  // 合成範例沒有「只有 EMG」的動作：把一次雙項警示的測量的 Roll 壓平成 baseline（只改這份記憶體副本），IMU 不再觸發而 EMG 仍不明顯 → 黃色
  const both = all.find(m => R.prepareRun(m).summary.both > 0), flat = { ...both, series: { ...both.series, roll: { ...both.series.roll, v: both.series.roll.v.map(() => 8) } } };
  const prf = R.prepareRun(flat); assert.ok(prf.summary.emg_weak > 0 && prf.summary.imu_alert === 0 && prf.summary.both === 0, JSON.stringify(prf.summary));
  const st = prf.strokes.find(x => x.final === 'emg_weak'); assert.equal(st.state.tone, 'yellow'); assert.equal(R.readoutAt(prf, (st.start + st.end) / 2).state.tone, 'yellow');
});

test('即時讀值 = 原始序列的最近樣本（不內插、不補 0）；缺值回傳 null', () => {
  const pr = R.prepareRun(arch.measurements[0]);
  const s = pr.series.rms; const i = Math.floor(s.t.length / 2), t = s.t[i];
  const L = R.readoutAt(pr, t);
  assert.equal(L.rms, s.v[i]); assert.equal(L.mav, pr.extra.mav.v[i]); assert.equal(L.adc, pr.extra.adc.v[i]); assert.equal(L.ebase, pr.extra.ebase.v[i]);
  assert.equal(L.rmin, pr.extra.rmin.v[i]); assert.equal(L.rmax, pr.extra.rmax.v[i]);
  const j = pr.series.roll.t.findIndex(x => x >= t); assert.ok(Math.abs(L.roll - pr.series.roll.v[j]) < 5);
  assert.equal(L.imu.ax === null, false); assert.ok('gz' in L.imu);
  const far = R.readoutAt(pr, pr.dur + 500); assert.equal(far.rms, null); assert.equal(far.roll, null); assert.equal(far.mav, null);
});

test('動作區段內的讀值帶 active_median／rest_median／rest_P95／ratio（與規則引擎同一份）；區段外沒有', () => {
  const m = arch2.measurements.find(x => x.date?.date === '2026-11-22') ?? arch2.measurements[0];
  const pr = R.prepareRun(m), st = pr.run.result.strokes[1];
  const L = R.readoutAt(pr, (st.action.start + st.action.end) / 2);
  assert.equal(L.stroke_detail.index, st.index); assert.equal(L.stroke_detail.active_median, st.emg.active_median); assert.equal(L.stroke_detail.rest_p95, st.emg.rest_p95); assert.equal(L.stroke_detail.rest_median, st.emg.rest_median); assert.equal(L.stroke_detail.ratio, st.emg.ratio);
  assert.equal(L.state.code, st.final);
  const out = R.readoutAt(pr, 0.1); assert.equal(out.stroke_detail, null); assert.equal(out.state.code, 'outside');
});

test('警示跳轉：上／下一個警示以跳轉目標（起點前 0.3 s）計算；點選警示的目標與回放頁一致', () => {
  const pr = R.prepareRun(arch.measurements[0]);
  assert.ok(pr.alerts.length >= 2);
  const t1 = R.nextAlert(pr, 0, 1); assert.equal(t1, jumpTarget(pr.alerts[0]));
  const t2 = R.nextAlert(pr, t1, 1); assert.equal(t2, jumpTarget(pr.alerts[1]));
  assert.equal(R.nextAlert(pr, t2, -1), t1);
  assert.equal(R.nextAlert(pr, pr.dur, 1), null);
});

test('資料品質：EMG／IMU 有效性、baseline、分段來源；固定的「非硬體同步」說明不算品質警告', () => {
  const pr = R.prepareRun(arch.measurements[0]);
  const keys = pr.quality.items.map(i => i.key); assert.deepEqual(keys, ['emg', 'imu', 'baseline', 'segmentation', 'axis']);
  assert.equal(pr.quality.items.find(i => i.key === 'axis').level, 'note'); assert.match(pr.quality.items.find(i => i.key === 'axis').reasons[0], /不是硬體同步/);
  const noImu = all.map(m => R.prepareRun(m)).find(p => p.run.result.imu.status === 'insufficient');
  assert.ok(noImu, '合成範例有缺 IMU 的測量'); assert.equal(noImu.quality.level, 'bad'); assert.equal(noImu.summary.overall, 'insufficient');
  assert.ok(noImu.strokes.every(s => s.final === 'insufficient'), '資料不足不得顯示成綠色');
});

test('日期／測量分組依 metadata 時間排序，不合併不同測量', () => {
  const runs = all.map(m => R.prepareRun(m));
  const g = R.groupByDate(runs);
  assert.deepEqual(g.map(x => x[0]), [...g.map(x => x[0])].sort());
  assert.equal(g.reduce((a, [, rs]) => a + rs.length, 0), runs.length);
  for (const [, rs] of g) assert.deepEqual(rs.map(r => r.time), [...rs.map(r => r.time)].sort((a, b) => String(a ?? '~').localeCompare(String(b ?? '~'))));
});

test('圖表：四張圖共用同一個 xMax 與左右邊界（時間軸對齊）；沒有該欄位時明說，不畫假資料', () => {
  const pr = R.prepareRun(arch.measurements[0]);
  const c = resultsCharts(pr, { width: 820 });
  const plots = Object.values(c).map(n => n.attrs['data-plot'].split(',').map(Number)).map(([L, , iw, , xm]) => [L, iw, xm].join(','));
  assert.equal(new Set(plots).size, 1, plots.join(' | '));
  const noAcc = R.prepareRun(arch2.measurements.find(m => !m.series.ax) ?? arch2.measurements[0]);
  const ch = resultsCharts(noAcc, { width: 820 }); assert.ok(ch.acc.attrs['data-plot']);
});

test('額外序列（baseline、raw_min／max、count_*、加速度、角速度）只是讀出，不影響規則：結果與沒有它們時相同', () => {
  const m = arch.measurements[0];
  const before = JSON.stringify(evaluateRun(m, { templateStartS: 0, roleMap: {} }).result);
  const copy = { ...m, series: { ...m.series } }; for (const k of ['emg_baseline', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000', 'ax', 'ay', 'az', 'gx', 'gy', 'gz']) copy.series[k] = null;
  assert.equal(JSON.stringify(evaluateRun(copy, { templateStartS: 0, roleMap: {} }).result), before);
});
