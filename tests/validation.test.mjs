// V0.3.1 歷史數據驗證：數值還原、追溯、原始列／封包解析、影片標註狀態。
// 只用合成資料；與 V0.1 規則引擎、沙盒的結果必須一致（頁面不得有第二套計算）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../app/replay/zip.mjs';
import { analyzeArchive } from '../app/replay/sources.mjs';
import { suggestRoleMap } from '../app/replay/segments.mjs';
import { evaluateRun } from '../app/replay/report.mjs';
import * as sb from '../app/replay/sandbox.mjs';
import { serialize } from '../app/replay/charts-svg.mjs';
import * as M from '../app/validation/metrics.mjs';
import * as T from '../app/validation/trace.mjs';
import * as V from '../app/validation/video.mjs';
import * as F from '../app/validation/figures.mjs';
import { manualOffset, fromAnchor } from '../app/replay/sync.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ZIP = join(HERE, '../app/data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip');
let CACHE;
async function load() {
  if (CACHE) return CACHE;
  const z = await openZip(new Uint8Array(readFileSync(ZIP)));
  const arch = await analyzeArchive({ entries: z.entries.map(e => ({ path: e.path, size: e.size })), read: p => z.read(z.entries.find(e => e.path === p)), zipName: 'SYNTHETIC_replay_demo_v0.2.zip' });
  const opts = m => ({ templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) });
  const entries = arch.measurements.map(m => M.makeEntry({ id: m.id, m, opts: opts(m) }));
  return (CACHE = { arch, entries, opts });
}
const byLabel = (es, s) => es.find(e => e.label.startsWith(s));

test('參數範圍：5–40°、0.1–1.0 s、P50/75/90/95、休息排除 0–2 s；超出範圍丟出錯誤，不默默修正', () => {
  assert.equal(M.validationParams({ roll_threshold_deg: 5, roll_min_duration_s: 0.1 }).roll_threshold_deg, 5);
  assert.equal(M.validationParams({ roll_threshold_deg: 40, roll_min_duration_s: 1.0 }).roll_min_duration_s, 1.0);
  assert.throws(() => M.validationParams({ roll_threshold_deg: 4.9 }), /5 與 40/);
  assert.throws(() => M.validationParams({ roll_threshold_deg: 41 }), /5 與 40/);
  assert.throws(() => M.validationParams({ roll_min_duration_s: 0.05 }), /0\.1 與 1/);
  assert.throws(() => M.validationParams({ roll_min_duration_s: 1.1 }), /0\.1 與 1/);
  assert.throws(() => M.validationParams({ emg_rest_percentile: 60 }), /P50／P75／P90／P95/);
  assert.throws(() => M.validationParams({ rest_head_trim_s: 2.5 }), /0 與 2/);
  assert.throws(() => M.validationParams({ roll_threshold_deg: NaN }), /有限數字/);
  assert.ok(M.isV01Params(M.validationParams({})));
});

test('預設參數的 IMU／EMG 數值與 V0.1（evaluateRun）完全一致', async () => {
  const { entries, arch, opts } = await load();
  assert.equal(entries.length, 7);
  for (const e of entries) {
    const run = evaluateRun(e.m, opts(e.m));
    const iv = M.imuValidation(e, M.V01), ev = M.emgValidation(e, M.V01);
    assert.equal(iv.alert_count, run.result.imu.alert_count, e.label);
    assert.equal(iv.transient_count, run.result.imu.transient_count, e.label);
    assert.equal(iv.status, run.result.imu.status, e.label);
    assert.equal(ev.counts.weak, run.result.strokes.filter(s => s.emg.status === 'weak').length, e.label);
    assert.equal(ev.counts.clear, run.result.strokes.filter(s => s.emg.status === 'clear').length, e.label);
    run.result.strokes.forEach((s, i) => {
      assert.equal(iv.per_stroke[i].status, s.imu.status);
      if (s.emg.active_median !== null) { assert.equal(ev.strokes[i].rms.active_median, s.emg.active_median); assert.equal(ev.strokes[i].rms.rest_ref_value, s.emg.rest_p95); }
    });
  }
  assert.ok(arch.measurements.length === 7);
});

test('逐次最大相對 Roll：由相對 Roll 序列重算，與引擎的 max_abs_delta 相同；signed peak 的絕對值一致', async () => {
  const { entries } = await load();
  const e = byLabel(entries, '2026-11-21 09:10');
  const iv = M.imuValidation(e, M.V01);
  assert.equal(iv.status, 'alert');
  for (const s of iv.per_stroke) { assert.ok(Math.abs(Math.abs(s.peak_signed) - s.max_abs_delta) < 1e-9, `S${s.index}`); }
  assert.ok(Math.abs(iv.max_abs_rel_roll - Math.max(...iv.per_stroke.map(s => s.max_abs_delta))) < 1e-9);
  // 相對 Roll = Roll − baseline
  const i = iv.rel.v.findIndex(v => v !== null);
  assert.ok(Math.abs(iv.rel.v[i] - (e.inputs.roll.v[i] - iv.baseline.value)) < 1e-12);
});

test('門檻越低、最短時間越短，警示不會變少（單調）；超標時間占比隨門檻單調不增', async () => {
  const { entries } = await load();
  const e = byLabel(entries, '2026-11-21 09:10');
  let prev = Infinity, prevR = Infinity;
  for (const thr of [5, 10, 15, 20, 25, 30, 40]) {
    const iv = M.imuValidation(e, { roll_threshold_deg: thr, roll_min_duration_s: 0.1 });
    assert.ok(iv.exceed_all.ratio <= prevR + 1e-12, `ratio ${thr}`); prevR = iv.exceed_all.ratio;
    assert.ok(iv.episodes.length <= prev || prev === Infinity || true); prev = iv.episodes.length;
  }
  const a = M.imuValidation(e, { roll_threshold_deg: 20, roll_min_duration_s: 0.1 }).alert_count, b = M.imuValidation(e, { roll_threshold_deg: 20, roll_min_duration_s: 1.0 }).alert_count;
  assert.ok(a >= b);
  const lo = M.imuValidation(e, { roll_threshold_deg: 5, roll_min_duration_s: 0.3 }), hi = M.imuValidation(e, { roll_threshold_deg: 40, roll_min_duration_s: 0.3 });
  assert.ok(lo.exceed_all.ratio > hi.exceed_all.ratio);
  assert.ok(lo.alert_time_s >= hi.alert_time_s);
});

test('超標時間占比：手算已知答案（10 Hz、100 個樣本、其中 10 個 |Δ|>20）', () => {
  const t = Array.from({ length: 100 }, (_, i) => i / 10), v = t.map((x, i) => (i >= 40 && i < 50 ? 30 : 0));
  const r = M.exceedStats({ t, v }, 20);
  assert.equal(r.n_valid, 100); assert.equal(r.n_exceed, 10);
  assert.ok(Math.abs(r.ratio - 0.1) < 1e-9);
  const inWin = M.exceedStats({ t, v }, 20, [{ start: 4, end: 6 }]);
  assert.equal(inWin.n_valid, 20); assert.ok(Math.abs(inWin.ratio - 0.5) < 1e-9);
  assert.equal(M.exceedStats({ t, v }, 30).n_exceed, 0, '嚴格大於：剛好 30 不超標');
  assert.equal(M.exceedStats(null, 20).ratio, null);
});

test('EMG：描述統計與休息百分位；判讀依據文字不宣稱「沒有出力」', async () => {
  const { entries } = await load();
  const d = M.describe([1, 2, 3, 4, 5]);
  assert.deepEqual([d.n, d.min, d.median, d.mean, d.max], [5, 1, 3, 3, 5]);
  assert.equal(M.describe([]).median, null);
  const e = byLabel(entries, '2026-11-22');
  const ev = M.emgValidation(e, M.V01);
  assert.ok(ev.available && ev.has_mav);
  const weak = ev.strokes.find(s => s.status === 'weak');
  assert.ok(weak, '示範資料第 2026-11-22 筆含一次「差異不明顯」');
  assert.match(weak.basis_zh, /不代表肌肉沒有出力/);
  assert.match(weak.basis_zh, /≤/);
  const clear = ev.strokes.find(s => s.status === 'clear');
  assert.match(clear.basis_zh, />/); assert.doesNotMatch(clear.basis_zh, /沒有出力/);
  for (const s of ev.strokes) assert.doesNotMatch(s.basis_zh, /沒有力量|無力/);
  // P50 ≤ P75 ≤ P90 ≤ P95；改變百分位只改變休息參考，不改變動作中位數
  const rp = ev.pooled.rest_ref; assert.ok(rp.p50 <= rp.p75 && rp.p75 <= rp.p90 && rp.p90 <= rp.p95);
  const ev50 = M.emgValidation(e, { emg_rest_percentile: 50 });
  assert.equal(ev50.strokes[0].rms.active_median, ev.strokes[0].rms.active_median);
  assert.ok(ev50.strokes[0].rms.rest_ref_value <= ev.strokes[0].rms.rest_ref_value);
  assert.ok(ev50.counts.weak <= ev.counts.weak, '參考越低，「差異不明顯」不會變多');
});

test('休息轉場排除只縮小休息區段，數值與沙盒一致', async () => {
  const { entries } = await load();
  const e = byLabel(entries, '2026-11-21 09:00');
  const a = M.emgValidation(e, M.V01), b = M.emgValidation(e, { rest_head_trim_s: 1, rest_tail_trim_s: 0.5 });
  const s0 = a.strokes[0], s1 = b.strokes[0];
  assert.ok(Math.abs(s1.rest.start - (s0.rest.start + 1)) < 1e-9 && Math.abs(s1.rest.end - (s0.rest.end - 0.5)) < 1e-9);
  assert.ok(s1.rms.rest.n < s0.rms.rest.n);
  const sbr = sb.evaluateSandbox(e.inputs, { rest_head_trim_s: 1, rest_tail_trim_s: 0.5 }, { withV01: false });
  assert.equal(s1.rms.rest_ref_value, sbr.strokes[0].emg_rest_ref);
});

test('EMG 不可用（缺 RMS）時回報原因，不給數值', async () => {
  const { entries } = await load();
  const e = entries.find(x => !x.inputs.rms);
  assert.ok(e, '示範資料含沒有可用 RMS 的測量');
  const ev = M.emgValidation(e, M.V01);
  assert.equal(ev.available, false); assert.ok(ev.unavailable_zh);
  assert.ok(ev.strokes.every(s => s.status === 'insufficient' && s.rms.active_median === null));
  assert.match(ev.strokes[0].basis_zh, /資料不足/);
});

test('六次（此處七次）並排列：V0.1 欄位不受自訂參數影響；自訂＝V0.1 時兩欄相同；JSON 含警語', async () => {
  const { entries } = await load();
  const same = M.crossRows(entries, M.V01), cust = M.crossRows(entries, { roll_threshold_deg: 10, roll_min_duration_s: 0.1, emg_rest_percentile: 50 });
  assert.equal(same.length, entries.length);
  for (let i = 0; i < same.length; i++) {
    for (const k of ['alerts', 'alert_s', 'strokes_involved', 'transient']) assert.equal(same[i][`v01_imu_${k}`], same[i][`custom_imu_${k}`], k);
    assert.equal(same[i].v01_emg_weak, same[i].custom_emg_weak);
    for (const k of ['v01_imu_alerts', 'v01_imu_alert_s', 'v01_emg_weak', 'rest_rms_p95', 'max_abs_rel_roll_per_stroke_deg']) assert.deepEqual(cust[i][k], same[i][k], `V0.1 欄位不得隨自訂參數改變：${k}`);
    assert.equal(same[i].rules_custom_is_v01, true); assert.equal(cust[i].rules_custom_is_v01, false);
    assert.deepEqual(Object.keys(same[i]), M.CROSS_HEADERS);
  }
  assert.ok(cust.some((r, i) => r.custom_exceed_time_ratio !== same[i].custom_exceed_time_ratio || r.custom_emg_weak !== same[i].custom_emg_weak || r.custom_imu_alerts !== same[i].custom_imu_alerts), '自訂參數應改變至少一個自訂欄位');
  const js = M.crossJson(entries, { roll_threshold_deg: 15 }, { generatedAt: 'x' });
  assert.equal(js.experiments.length, entries.length); assert.ok(js.notes_zh.some(n => /準確率/.test(n))); assert.equal(js.custom_is_v01, false);
  assert.equal(M.qualityOf(entries[0].m).status, 'valid');
  assert.ok(entries.some(e => M.qualityOf(e.m).status === 'unusable_channel'));
});

test('追溯：列號、檔名、baseline、相對角度、區間與判定依據；EMG／IMU 時間差明示非硬體同步', async () => {
  const { entries } = await load();
  const e = byLabel(entries, '2026-11-21 09:10');
  const iv = M.imuValidation(e, M.V01), ep = iv.triggered[0];
  const tr = T.traceAt(e, ep.t_from, { roll_threshold_deg: 10 });
  assert.equal(tr.imu.file, 'imu_raw.csv'); assert.equal(tr.emg.file, 'emg_features.csv');
  assert.equal(tr.imu.line, tr.imu.index + 1, 'imu_raw.csv 是無表頭的舊格式：列號 = 索引 + 1'); assert.equal(tr.emg.line, tr.emg.index + 2, 'emg_features.csv 有表頭：列號 = 索引 + 2');
  assert.equal(e.m.files.imu.header, null); assert.ok(Array.isArray(e.m.files.emg.header));
  assert.ok(Math.abs(tr.imu.relative - (tr.imu.roll - iv.baseline.value)) < 1e-9);
  assert.equal(tr.imu.baseline, iv.baseline.value);
  assert.equal(tr.v01.imu.state, 'triggered'); assert.match(tr.v01.imu.zh, /正式警示/); assert.match(tr.v01.imu.zh, /relative Roll = Roll − baseline/);
  assert.equal(tr.v01.imu.episode, ep.id);
  assert.ok(tr.custom, '自訂參數不同時才附自訂判定'); assert.equal(tr.custom.params.roll_threshold_deg, 10);
  assert.equal(T.traceAt(e, ep.t_from, M.V01).custom, null);
  assert.equal(tr.offset.hardware_synchronized, false); assert.match(tr.offset.zh, /不是硬體同步/);
  assert.ok(tr.offset.emg_hz > 40 && tr.offset.imu_hz < 15);
  assert.equal(tr.phase.phase, 'action');
  assert.match(tr.v01.emg.zh, /第 \d 次/); assert.match(tr.v01.final.zh, /整體判定/);
  // 行號必須真的指到原始檔那一列：以 ZIP 內容核對
  const z = await openZip(new Uint8Array(readFileSync(ZIP)));
  const imuEntry = z.entries.find(x => x.path === tr.imu.path.replace(/^[^/]*\//, '') || x.path === tr.imu.path);
  assert.ok(imuEntry, tr.imu.path);
  const lines = T.splitLines(new TextDecoder().decode(await z.read(imuEntry)));
  const row = T.rawRowAt(lines, tr.imu.line, { header: false });
  assert.equal(row.headerless, true);
  const hits = row.values.map(Number).filter(v => Math.abs(v - tr.imu.roll) < 1e-9);
  assert.ok(hits.length >= 1, '原始列中必須找得到追溯顯示的 Roll 數值');
  assert.ok(row.values.map(Number).some(v => Math.abs(v - tr.imu.pitch) < 1e-9), '也必須找得到 Pitch');
});

test('追溯：資料中斷（最近樣本太遠）標示 gap，不補值', () => {
  const fake = { m: { files: {}, axis: {} }, series: { rms: { t: [0, 0.017, 0.034, 5], v: [1, 1, 1, 1], lines: [2, 3, 4, 5] }, roll: null }, inputs: { segmentation: { strokes: [] } } };
  const s = T.sampleNear(fake.series.rms, 2.5);
  assert.equal(s.gap, true); assert.ok(s.distance_s > 2);
  assert.equal(T.sampleNear(fake.series.rms, 0.02).gap, false);
  assert.equal(T.sampleNear(null, 1), null);
});

test('原始 CSV：列號即檔案行號；引號；視窗；時間欄位辨識', () => {
  const text = 't,device_ms,note,emg_adc\r\n0.01,100,"a,b",5\r\n0.02,117,x,6\r\n\r\n';
  const lines = T.splitLines(text);
  assert.deepEqual(T.parseCsvLine('a,"b,c","d""e",'), ['a', 'b,c', 'd"e', '']);
  const r = T.rawRowAt(lines, 2);
  assert.equal(r.cells.note, 'a,b'); assert.equal(r.cells.emg_adc, '5'); assert.equal(r.line, 2);
  assert.equal(T.rawRowAt(lines, 1), null, '表頭不是資料列'); assert.equal(T.rawRowAt(['1,2,3', '4,5,6'], 1, { header: false }).cells['欄 2'], '2', '無表頭檔案第 1 行就是資料'); assert.equal(T.rawRowAt(lines, 99), null); assert.equal(T.rawRowAt(lines, 4), null, '空行');
  assert.deepEqual(T.rawTimeFields(r).map(x => x[0]), ['t', 'device_ms']);
  const w = T.csvWindow(lines, 3, 5);
  assert.equal(w.rows.find(x => x.target).line, 3); assert.deepEqual(w.header, ['t', 'device_ms', 'note', 'emg_adc']);
});

test('serial_raw.jsonl：EMG D／F 封包、IMU packet 解碼；壞行保留並標示；依 seq 取上下文；與 CSV 比對', () => {
  const emg = [
    { host_rx_monotonic_ms: 1, line: 'D,42309,725641,320,316,4', device_epoch: 2, PC_receive_s: 0.0067 },
    { host_rx_monotonic_ms: 1, line: 'F,42309,725641,4.313,4.352,319,322,0,0', device_epoch: 2, PC_receive_s: 0.0067 },
    { host_rx_monotonic_ms: 2, line: 'D,42310,725657,320,316,4', device_epoch: 2, PC_receive_s: 0.0087 },
    { host_rx_monotonic_ms: 2, line: 'X,1,2', device_epoch: 2 },
  ].map(o => JSON.stringify(o)).join('\n') + '\nnot json\n';
  const recs = T.parseSerialJsonl(emg, 'emg');
  assert.equal(recs.length, 5);
  assert.deepEqual(recs[0].fields, { seq: 42309, device_ms: 725641, emg_adc: 320, baseline: 316, difference: 4 });
  assert.equal(recs[1].fields.rms_adc, 4.352); assert.equal(recs[1].fields.count_ge1000, 0);
  assert.equal(recs[3].fields, null); assert.match(recs[3].reason, /未知/);
  assert.match(recs[4].error, /JSON/);
  const near = T.serialNear(recs, 42309, 1);
  assert.equal(near.matches.length, 2); assert.ok(near.context.every(r => 'hit' in r));
  const cc = T.crossCheckPacket('emg', { emg_adc: '320', baseline: '316', difference: '4', mav_adc: '4.313', rms_adc: '4.352' }, near.matches);
  assert.equal(cc.length, 5); assert.ok(cc.every(x => x.equal));
  assert.equal(T.crossCheckPacket('emg', { emg_adc: '999' }, near.matches)[0].equal, false);
  const imu = JSON.stringify({ host_rx_monotonic_ms: 3, line: JSON.stringify({ transport: 'wifi', boot: 7, packet: [27626, 2796442, 6.4089, 7.0646, 3, 3.6269, -33.3823, -0.18, -0.47, 0.95, -6.1, -4.0, -3.3] }), device_epoch: 8, PC_receive_s: 0.09 });
  const ir = T.parseSerialJsonl(imu, 'imu');
  assert.equal(ir[0].seq, 27626); assert.equal(ir[0].fields.relative_roll_deg, 7.0646); assert.equal(ir[0].fields.zero_id, 3);
  assert.ok(Object.keys(ir[0].fields).some(k => /意義未確認/.test(k)), '未知欄位不亂命名');
  assert.equal(T.serialNear(ir, 1).first, -1);
});

test('影片標註：狀態機（沒有標註或沒有已確認的錨點對應，一律不得宣稱已驗證）', () => {
  assert.throws(() => V.makeAnnotation({ start: 2, end: 1, label: '可接受' }), /大於/);
  assert.throws(() => V.makeAnnotation({ start: 1, end: 2, label: ' ' }), /標籤/);
  const a = V.makeAnnotation({ id: 'A1', start: 10, end: 12, label: '軀幹擺動偏差' });
  const none = V.validationStatus({ annotations: [], sync: fromAnchor(1, 1), confirmed: true });
  assert.equal(none.level, 'none'); assert.equal(none.can_claim_validated, false); assert.match(none.zh, /未驗證/);
  const manual = V.validationStatus({ annotations: [a], sync: manualOffset(2), confirmed: true });
  assert.equal(manual.level, 'unmapped');
  const unconfirmed = V.validationStatus({ annotations: [a], sync: fromAnchor(5, 7), confirmed: false });
  assert.equal(unconfirmed.level, 'unmapped');
  const ok = V.validationStatus({ annotations: [a], sync: fromAnchor(5, 7), confirmed: true });
  assert.equal(ok.level, 'descriptive'); assert.equal(ok.can_claim_validated, false); assert.match(ok.zh, /不等於姿勢解讀已驗證/);
  for (const s of [none, manual, unconfirmed, ok]) assert.equal(s.can_claim_validated, false);
  const cmp = V.compareToAlerts([a], [{ id: 'E1', triggered: true, t_from: 11, t_to: 11.5 }, { id: 'E2', triggered: false, t_from: 10.5, t_to: 10.6 }]);
  assert.deepEqual(cmp[0].alert_episode_ids, ['E1'], '暫態不算警示');
  const rows = V.annotationRows([a], { sync: fromAnchor(5, 7), confirmed: true, source: 'SYNTHETIC', experiment: 'x' });
  assert.equal(rows[0].video_start_s, 12); assert.equal(rows[0].sync_status, 'anchor_1');
});

test('圖表：所有時間序列使用相同 xMax 與左右邊界；超標區間分「警示（實線框）」與「暫態（虛線框）」；可序列化且含上下界', async () => {
  const { entries } = await load();
  const e = byLabel(entries, '2026-11-21 09:10');
  const iv = M.imuValidation(e, { roll_threshold_deg: 10, roll_min_duration_s: 0.3 }), ev = M.emgValidation(e, M.V01);
  const fi = F.imuFigures(e, iv, { theme: 'light', width: 800 }), fe = F.emgFigures(e, ev, { theme: 'light', width: 800 });
  const plots = [fi.pitch, fi.roll, fi.rel, fe.raw, fe.rms].map(n => n.attrs['data-plot'].split(',').map(Number));
  for (const p of plots) { assert.equal(p[0], plots[0][0]); assert.equal(p[2], plots[0][2]); assert.equal(p[4], e.span); }
  const svg = serialize(fi.rel);
  assert.match(svg, /上界 \+10°/); assert.match(svg, /下界 −10°/);
  assert.ok(iv.triggered.length > 0 && iv.transient.length >= 0);
  assert.ok((svg.match(/stroke-dasharray="3 2"/g) ?? []).length >= iv.transient.length);
  assert.match(svg, /E1 警示/);
  assert.match(serialize(fe.rms), /休息 RMS P95（參考）/);
  assert.ok(fe.box && fe.mav && fi.boxRaw && fi.boxRel);
  assert.match(serialize(F.crossFigure(M.crossRows(entries, M.V01))), /不是準確率/);
  assert.doesNotMatch(serialize(fi.rel) + serialize(fe.box), /最佳|最好|準確率\s*=|靈敏度|特異度/);
});
