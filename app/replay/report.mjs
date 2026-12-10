// 回放頁與回測腳本共用的流程：測量 → 分段 → 規則引擎 → 統計表／警示清單／資料品質與限制報告。
// 純邏輯（無 DOM、無檔案存取）。UI 與 CLI 都呼叫同一組函式，因此結果可重現。
import { evaluateMeasurement, RULES_VERSION, RULES_ID, ENGINE_VERSION, SPEC_PARAMS, DISCLAIMERS_ZH, FINAL_STATUS_ZH, IMU_STATUS_ZH, EMG_STATUS_ZH } from './rules.mjs';
import { buildSegmentation, compareAlertsToLabels, SEGMENT_SOURCE_ZH } from './segments.mjs';
import { cueIntervalsFromMarkers } from '../research/analysis.mjs';
import { SOURCES_VERSION } from './sources.mjs';
import { median, quantile } from '../analysis/stats.mjs';

export const REPORT_VERSION = 'replay-report-0.2.0';
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const shift = (s, d) => (s && d ? { ...s, t: s.t.map(t => (isNum(t) ? t + d : null)) } : s);

/**
 * 評估一次測量。
 * @param m 測量（sources.buildMeasurement 的輸出）
 * @param o.templateStartS  模板起點（預設 0；沒有其他分段來源時才使用，會標示為未驗證）
 * @param o.prefer          指定分段來源
 * @param o.roleMap         標註 label → role 對應
 * @param o.baseline        指定 baseline 視窗
 * @param o.manual          人工區間（研究檢查站）
 * @param o.imuOffsetS      IMU 平移（秒，未驗證）
 * @param o.dateOverride    人工指定日期 'YYYY-MM-DD'
 * @param o.overrides       實作參數覆寫（規格參數不可）
 */
export function analysisInputs(m, o = {}) {
  const baseOffset = m.axis?.imu_offset_s ?? 0;
  const imuOffset = isNum(o.imuOffsetS) ? o.imuOffsetS : baseOffset;
  const delta = imuOffset - baseOffset;
  const roll = shift(m.series.roll, delta);
  const rms = m.series.rms;
  const endS = Math.max(...[rms?.t, roll?.t].filter(Boolean).flatMap(t => t.filter(isNum)), -Infinity);
  const ann = m.annotation_matches?.[0] ?? null;
  const markerIntervals = cueIntervalsFromMarkers(m.markers ?? [], { endS: Number.isFinite(endS) ? endS : null });
  const templateStartS = o.templateStartS === undefined ? 0 : o.templateStartS;
  const seg = buildSegmentation({
    annotation: ann ? { clips: ann.clips, roleMap: o.roleMap ?? {} } : null, manual: o.manual ?? [], markers: markerIntervals.map(x => ({ kind: x.kind, start_s: x.start_s, end_s: x.end_s, label: x.label })),
    templateStartS, prefer: o.prefer ?? null, baseline: o.baseline ?? null, endS: Number.isFinite(endS) ? endS : null,
  });
  const emgValidity = m.validity.emg.usable ? null : { valid: false, code: m.validity.emg.reasons[0]?.code ?? 'emg_invalid', reason: m.validity.emg.reasons.map(r => r.zh).join('；') };
  const usableRms = m.validity.emg.usable ? rms : null;
  const usableRoll = m.validity.imu.usable ? roll : null;
  return { roll: usableRoll, rms: usableRms, segmentation: seg, emg_validity: emgValidity, imuOffset, baseOffset, templateStartS };
}

export function evaluateRun(m, o = {}) {
  const inp = analysisInputs(m, o);
  const { segmentation: seg, imuOffset, baseOffset, templateStartS, roll: usableRoll } = inp;
  const result = evaluateMeasurement({ roll: inp.roll, rms: inp.rms, segmentation: seg, emg_validity: inp.emg_validity }, o.overrides ?? {});
  // IMU 通道無效（沒有 Roll）時，引擎已把整個 IMU 標為資料不足；補上無效原因
  if (!usableRoll && m.validity.imu.reasons.length) result.imu.reasons = [...(result.imu.reasons ?? []), ...m.validity.imu.reasons];
  const date = o.dateOverride ?? m.date.date;
  const dateSource = o.dateOverride ? 'manual_override' : m.date.source;
  const notes = [...m.notes];
  if (seg.source === 'template') notes.push('分段使用 70 秒模板（起點假設為資料時間軸 ' + (seg.template_start_s ?? 0) + ' s）；未經標記、標註或影片核對');
  notes.push(...seg.notes);
  const run = {
    schema: 'liftsync-replay-run-v0.2', report_version: REPORT_VERSION, sources_version: SOURCES_VERSION, id: m.id, dir: m.dir, stem: m.stem, name: runName(m),
    date, date_source: dateSource, date_conflict: m.date.conflict, measured_at: m.measured_at, synthetic: m.synthetic, origin: m.origin ?? 'files',
    files: m.files, videos: m.videos, rows: m.rows, duration_s: m.duration_s, axis: { ...m.axis, imu_offset_s: imuOffset, sync: imuOffset !== baseOffset ? 'manual_offset_unverified' : m.axis.sync, sync_zh: imuOffset !== baseOffset ? `IMU 手動平移 ${imuOffset} s（未驗證）` : m.axis.sync_zh },
    validity: m.validity, qc: m.qc, led: m.led, metadata: m.metadata, notes, segmentation: seg, result,
    label_comparison: seg.quality_labels?.length ? compareAlertsToLabels(result.imu.episodes, seg.quality_labels) : [],
  };
  run.exclusions = exclusionReasons(run);
  run.analysable = { imu: m.validity.imu.usable && result.imu.baseline?.status === 'ok', emg: m.validity.emg.usable && result.strokes.some(s => s.emg.status !== 'insufficient') };
  return run;
}

/** 顯示名稱：資料夾最後兩層（＋stem）。 */
export function runName(m) { const tail = (m.dir || '').split('/').filter(Boolean).slice(-2).join('/'); return [tail, m.stem].filter(Boolean).join(' · ') || m.id; }

/** 排除／警示原因（逐條，含來源）。 */
export function exclusionReasons(run) {
  const out = [];
  const add = (scope, code, zh, kind = 'warning') => out.push({ scope, code, zh, kind });
  for (const k of ['emg', 'imu']) {
    const v = run.validity[k];
    if (v.status === 'missing') add(k, 'channel_missing', v.reasons[0].zh, 'excluded');
    for (const r of v.status === 'invalid' ? v.reasons : []) add(k, r.code, r.zh, 'excluded');
    for (const w of v.warnings) add(k, w.code, w.zh);
  }
  const imu = run.result.imu;
  if (imu.baseline && imu.baseline.status !== 'ok' && run.validity.imu.usable) add('imu', imu.baseline.reason, imu.baseline.reason_zh, 'excluded');
  for (const r of imu.status === 'insufficient' && run.validity.imu.usable ? imu.reasons ?? [] : []) if (!out.some(x => x.code === r.code)) add('imu', r.code, r.zh);
  if (!run.result.strokes.length) add('segmentation', 'no_strokes', '沒有可用的動作分段，逐次判斷無法進行', 'excluded');
  if (run.segmentation.source === 'template') add('segmentation', 'template_assumed', '分段為 70 秒模板（起點假設，未驗證）');
  if (run.segmentation.source === 'markers') add('segmentation', 'cue_times', '分段為提示標記時間（預定指令，非觀察到的動作）');
  if (run.axis.sync === 'unsynchronized_assumed_zero') add('axis', 'channels_unsynchronized', run.axis.sync_zh);
  if (run.synthetic) add('source', 'synthetic', '合成（SYNTHETIC）資料，非人體量測');
  return out;
}

/** 警示清單（UI 與報告用，時間為資料時間軸秒）。 */
export function alertList(run) {
  const out = [];
  for (const e of run.result.imu.episodes) {
    if (!e.triggered) continue;
    const s = run.result.strokes.find(x => x.imu.episode_ids.includes(e.id));
    out.push({ id: `imu-${e.id}`, kind: 'imu_roll', name: 'IMU 角度偏移提醒', t: e.t_from, t_end: e.t_to, stroke: s?.index ?? null, detail_zh: `${e.direction === 'positive' ? '+' : '−'}${Math.abs(e.peak_delta).toFixed(1)}° 持續 ${e.duration_s.toFixed(2)} s（|Δroll| > ${SPEC_PARAMS.roll_threshold_deg}°，≥ ${SPEC_PARAMS.roll_min_duration_s} s）`, ref: { episode: e.id, row_from: e.row_from, row_to: e.row_to, line_from: e.line_from, line_to: e.line_to } });
  }
  for (const s of run.result.strokes) {
    if (s.emg.status === 'weak') out.push({ id: `emg-S${s.index}`, kind: 'emg_weak', name: 'EMG 活動差異提醒', t: s.action.start, t_end: s.action.end, stroke: s.index, detail_zh: `第 ${s.index} 次：${s.emg.explain_zh}`, ref: { stroke: s.id, row_from: s.emg.active?.row_from, row_to: s.emg.active?.row_to, line_from: s.emg.active?.line_from, line_to: s.emg.active?.line_to } });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** 逐次（stroke）表列。 */
export function strokeRows(run) {
  const f = v => (v === null || v === undefined ? null : v);
  return run.result.strokes.map(s => ({
    date: run.date, measured_at: run.measured_at, run_id: run.id, run_name: run.name, stroke: s.index, segment_source: s.segment_source,
    action_start_s: s.action.start, action_end_s: s.action.end, rest_start_s: s.rest?.start ?? null, rest_end_s: s.rest?.end ?? null,
    emg_active_median: f(s.emg.active_median), emg_rest_median: f(s.emg.rest_median), emg_rest_p95: f(s.emg.rest_p95), emg_ratio: f(s.emg.ratio), emg_status: s.emg.status, emg_reasons: s.emg.reasons.map(r => r.zh).join('；') || null,
    imu_max_abs_delta_deg: f(s.imu.max_abs_delta), imu_peak_delta_deg: f(s.imu.peak_delta), imu_exceed_duration_s: s.imu.exceed_duration_s ?? 0, imu_status: s.imu.status, imu_reasons: s.imu.reasons.map(r => r.zh).join('；') || null,
    final_status: s.final, final_zh: s.final_label_zh,
    emg_rows: s.emg.active?.line_from != null ? `${s.emg.active.line_from}–${s.emg.active.line_to}` : null, imu_peak_row: s.imu.peak_row ?? null,
  }));
}
export const STROKE_HEADERS = ['date', 'measured_at', 'run_id', 'run_name', 'stroke', 'segment_source', 'action_start_s', 'action_end_s', 'rest_start_s', 'rest_end_s', 'emg_active_median', 'emg_rest_median', 'emg_rest_p95', 'emg_ratio', 'emg_status', 'emg_reasons', 'imu_max_abs_delta_deg', 'imu_peak_delta_deg', 'imu_exceed_duration_s', 'imu_status', 'imu_reasons', 'final_status', 'final_zh', 'emg_rows', 'imu_peak_row'];

/** 每次測量一列的警示統計表。 */
export function runRow(run) {
  const c = run.result.counts;
  const vzh = v => ({ valid: '有效', valid_with_warnings: '有效（有警告）', invalid: '無效', missing: '無此通道' }[v.status] ?? v.status);
  return {
    date: run.date, date_source: run.date_source, measured_at: run.measured_at, run_id: run.id, run_name: run.name, source: run.synthetic ? 'SYNTHETIC' : 'REAL EXPERIMENT',
    emg_file: run.files.emg?.path ?? null, imu_file: run.files.imu?.path ?? null, segmentation: run.segmentation.source,
    emg_validity: vzh(run.validity.emg), imu_validity: vzh(run.validity.imu),
    exclusion_warning_reasons: run.exclusions.map(x => `[${x.scope}] ${x.zh}`).join(' ｜ ') || null,
    imu_roll_baseline_deg: run.result.imu.baseline?.value ?? null, imu_alert_count: c.imu_alerts, imu_transient_spikes: run.result.imu.transient_count ?? 0, imu_gap_count: run.result.imu.gaps?.length ?? 0,
    emg_weak_strokes: c.emg_weak_strokes, emg_clear_strokes: c.emg_clear_strokes, emg_insufficient_strokes: c.emg_insufficient_strokes, strokes: c.strokes,
    final_none: c.final_none, final_imu_alert: c.final_imu_alert, final_emg_weak: c.final_emg_weak, final_both: c.final_both, final_insufficient: c.final_insufficient,
    per_stroke: run.result.strokes.map(s => `S${s.index}:${s.final_label_zh}`).join('；') || null, rules_version: RULES_VERSION,
  };
}
export const RUN_HEADERS = ['date', 'date_source', 'measured_at', 'run_id', 'run_name', 'source', 'emg_file', 'imu_file', 'segmentation', 'emg_validity', 'imu_validity', 'exclusion_warning_reasons', 'imu_roll_baseline_deg', 'imu_alert_count', 'imu_transient_spikes', 'imu_gap_count', 'emg_weak_strokes', 'emg_clear_strokes', 'emg_insufficient_strokes', 'strokes', 'final_none', 'final_imu_alert', 'final_emg_weak', 'final_both', 'final_insufficient', 'per_stroke', 'rules_version'];

/** 匯出用 JSON（衍生結果；不含原始量測資料列）。 */
export function runsForExport(runs) {
  return runs.map(r => ({ id: r.id, name: r.name, date: r.date, date_source: r.date_source, measured_at: r.measured_at, dir: r.dir, synthetic: r.synthetic, files: r.files, videos: r.videos,
    validity: { emg: { status: r.validity.emg.status, reasons: r.validity.emg.reasons, warnings: r.validity.emg.warnings }, imu: { status: r.validity.imu.status, reasons: r.validity.imu.reasons, warnings: r.validity.imu.warnings } },
    exclusions: r.exclusions, segmentation: r.segmentation, axis: r.axis, alerts: alertList(r), result: r.result, label_comparison: r.label_comparison }));
}

/** 日期層級彙總（同一套規則下，各日期的總計）。 */
export function dateSummary(runs) {
  const by = new Map();
  for (const r of runs) { const k = r.date ?? '（日期不明）'; (by.get(k) ?? by.set(k, []).get(k)).push(r); }
  return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, rs]) => {
    const sum = f => rs.reduce((s, r) => s + f(r.result.counts), 0);
    return { date, runs: rs.length, runs_imu_analysable: rs.filter(r => r.analysable.imu).length, runs_emg_analysable: rs.filter(r => r.analysable.emg).length, strokes: sum(c => c.strokes), imu_alerts: sum(c => c.imu_alerts), emg_weak_strokes: sum(c => c.emg_weak_strokes), emg_clear_strokes: sum(c => c.emg_clear_strokes), final_none: sum(c => c.final_none), final_imu_alert: sum(c => c.final_imu_alert), final_emg_weak: sum(c => c.final_emg_weak), final_both: sum(c => c.final_both), final_insufficient: sum(c => c.final_insufficient) };
  });
}

/** 研究問題 1–5 的「資料面證據」：只輸出統計與事實，不下超出資料的結論。 */
export function researchEvidence(runs) {
  const strokes = runs.flatMap(r => r.result.strokes.map(s => ({ run: r, s })));
  const emgOk = strokes.filter(x => x.s.emg.status !== 'insufficient');
  const ratios = emgOk.map(x => x.s.emg.ratio).filter(isNum);
  const q1 = { strokes_total: strokes.length, strokes_evaluable: emgOk.length, clear: emgOk.filter(x => x.s.emg.status === 'clear').length, weak: emgOk.filter(x => x.s.emg.status === 'weak').length,
    ratio_median: ratios.length ? median(ratios).value : null, ratio_min: ratios.length ? Math.min(...ratios) : null, ratio_max: ratios.length ? Math.max(...ratios) : null,
    by_run: runs.map(r => ({ run: r.id, date: r.date, clear: r.result.counts.emg_clear_strokes, weak: r.result.counts.emg_weak_strokes, insufficient: r.result.counts.emg_insufficient_strokes })) };
  const imuRuns = runs.filter(r => r.analysable.imu);
  const maxDevs = strokes.map(x => x.s.imu.max_abs_delta).filter(isNum);
  const q2 = { runs_total: runs.length, runs_analysable: imuRuns.length, strokes_with_roll: strokes.filter(x => x.s.imu.status !== 'insufficient' || isNum(x.s.imu.max_abs_delta)).length,
    max_abs_delta_median: maxDevs.length ? median(maxDevs).value : null, max_abs_delta_p95: maxDevs.length ? quantile(maxDevs, 0.95).value : null, max_abs_delta_max: maxDevs.length ? Math.max(...maxDevs) : null,
    baselines: runs.map(r => ({ run: r.id, date: r.date, baseline: r.result.imu.baseline?.value ?? null, baseline_sd: r.result.imu.baseline?.sd ?? null, status: r.result.imu.baseline?.status ?? 'unavailable' })),
    gaps: runs.reduce((s, r) => s + (r.result.imu.gaps?.length ?? 0), 0), time_resets: runs.reduce((s, r) => s + (r.result.imu.time_reset_rows?.length ?? 0), 0) };
  const q3 = { alerts: runs.flatMap(r => alertList(r).filter(a => a.kind === 'imu_roll').map(a => ({ run: r.id, date: r.date, t: a.t, t_end: a.t_end, stroke: a.stroke, detail: a.detail_zh }))) };
  const labelRuns = runs.filter(r => r.label_comparison.length);
  const q4 = { available: labelRuns.length > 0, runs_with_labels: labelRuns.length, videos_found: runs.reduce((s, r) => s + (r.videos?.length ?? 0), 0), clips: labelRuns.flatMap(r => r.label_comparison.map(c => ({ run: r.id, ...c }))),
    note: labelRuns.length ? '標註專案的標籤是人工對照影片所下的姿勢品質標籤；只有影片與感測器時間映射經人工確認（見同步狀態）時，比對才有意義。' : '沒有人工標籤（標註專案），無法比對警示與影片中的實際動作。' };
  const both = strokes.filter(x => x.s.imu.status !== 'insufficient' && x.s.emg.status !== 'insufficient');
  const cnt = k => both.filter(x => x.s.final === k).length;
  const q5 = { strokes_both_sensors: both.length, only_imu_flagged: cnt('imu_alert'), only_emg_flagged: cnt('emg_weak'), both_flagged: cnt('both'), none: cnt('none'),
    note: '「只有 IMU 觸發」「只有 EMG 觸發」的次數，顯示兩個感測器各自抓到、對方沒抓到的情形；是否代表「更多資訊」需要以影片或人工標註當作對照才能判斷。' };
  return { q1, q2, q3, q4, q5 };
}

const n = (v, d = 2) => (v === null || v === undefined ? '—' : typeof v === 'number' ? v.toFixed(d) : String(v));
/** 資料品質與限制報告（Markdown，繁體中文）。 */
export function qualityReportMarkdown(runs, { title = 'LiftSync Data Lab V0.2 — 歷史回放與警示分析：資料品質與限制報告', generatedAt = null, archive = null } = {}) {
  const L = [];
  L.push(`# ${title}`, '', `- 規則版本：**${RULES_VERSION}**（引擎 ${ENGINE_VERSION}；規格參數：|Δroll| > ${SPEC_PARAMS.roll_threshold_deg}° 且 ≥ ${SPEC_PARAMS.roll_min_duration_s} s；EMG 指標 ${SPEC_PARAMS.emg_metric}；rest P${SPEC_PARAMS.emg_rest_percentile}）`);
  if (generatedAt) L.push(`- 產生時間：${generatedAt}`);
  if (archive) L.push(`- 來源：${archive.name ?? '—'}（sha256 ${archive.sha256 ?? '—'}）`);
  L.push(`- 測量數：${runs.length}；合成資料：${runs.filter(r => r.synthetic).length}`, '', '> ' + DISCLAIMERS_ZH.join('\n> '), '');
  L.push('## 1. 各次測量的資料有效性與排除／警示原因', '', '| 日期 | 測量 | EMG | IMU | 分段來源 | 排除／警示原因 |', '|---|---|---|---|---|---|');
  for (const r of runs) { const row = runRow(r); L.push(`| ${r.date ?? '？'} | ${row.run_name}${r.synthetic ? '（合成）' : ''} | ${row.emg_validity} | ${row.imu_validity} | ${row.segmentation ?? '—'} | ${(row.exclusion_warning_reasons ?? '無').replace(/\|/g, '／')} |`); }
  L.push('', '## 2. 各日期彙總（同一套 V0.1 規則）', '', '| 日期 | 測量數 | 動作次數 | IMU 警示次數 | EMG 不明顯次數 | 未觸發 | IMU 提醒 | EMG 提醒 | 雙項 | 資料不足 |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const d of dateSummary(runs)) L.push(`| ${d.date} | ${d.runs} | ${d.strokes} | ${d.imu_alerts} | ${d.emg_weak_strokes} | ${d.final_none} | ${d.final_imu_alert} | ${d.final_emg_weak} | ${d.final_both} | ${d.final_insufficient} |`);
  const ev = researchEvidence(runs);
  L.push('', '## 3. 研究問題的資料面證據（描述統計；不是結論）', '');
  L.push(`**Q1 EMG 能否區分動作與休息？** 可評估 ${ev.q1.strokes_evaluable}/${ev.q1.strokes_total} 次；明顯差異 ${ev.q1.clear} 次、不明顯 ${ev.q1.weak} 次；active/rest 比值 中位數 ${n(ev.q1.ratio_median)}（範圍 ${n(ev.q1.ratio_min)}–${n(ev.q1.ratio_max)}）。EMG 單位為 ADC counts，不是肌肉力量。`, '');
  L.push(`**Q2 IMU 能否穩定捕捉動作時的角度變化？** 可分析 ${ev.q2.runs_analysable}/${ev.q2.runs_total} 次測量；每次動作內最大 |Δroll| 中位數 ${n(ev.q2.max_abs_delta_median)}°、P95 ${n(ev.q2.max_abs_delta_p95)}°、最大 ${n(ev.q2.max_abs_delta_max)}°；資料中斷 ${ev.q2.gaps} 處、時間倒退 ${ev.q2.time_resets} 處。Roll 是裝置相對角度，穿戴位置與座標對應未確認前不等同軀幹傾斜角。`, '');
  L.push(`**Q3 Roll ±${SPEC_PARAMS.roll_threshold_deg}° 觸發的時間點：** 共 ${ev.q3.alerts.length} 個。`, '');
  for (const a of ev.q3.alerts) L.push(`- ${a.date ?? '？'} ${a.run}：${a.t.toFixed(2)}–${a.t_end.toFixed(2)} s（第 ${a.stroke ?? '—'} 次）— ${a.detail}`);
  L.push('', `**Q4 警示是否與影片中的實際動作相符？** ${ev.q4.note}（找到影片 ${ev.q4.videos_found} 個；有標註的測量 ${ev.q4.runs_with_labels} 次。）`);
  if (ev.q4.clips.length) { L.push('', '| 測量 | clip | 時間 | 人工標籤 | 該段有 IMU 警示 |', '|---|---|---|---|---|'); for (const c of ev.q4.clips) L.push(`| ${c.run} | ${c.clip_id} | ${c.start.toFixed(2)}–${c.end.toFixed(2)} | ${c.label ?? '—'}（${c.quality ?? '—'}） | ${c.alert_overlap ? '是' : '否'} |`); }
  L.push('', `**Q5 EMG＋IMU 是否比單一感測器提供更多資訊？** 兩通道皆可評估 ${ev.q5.strokes_both_sensors} 次：僅 IMU 觸發 ${ev.q5.only_imu_flagged}、僅 EMG 觸發 ${ev.q5.only_emg_flagged}、兩者皆觸發 ${ev.q5.both_flagged}、皆未觸發 ${ev.q5.none}。${ev.q5.note}`, '');
  L.push('## 4. 限制', '', ...limitationsZH().map(x => `- ${x}`), '');
  return L.join('\n');
}
export function limitationsZH() {
  return [
    '警示是工程規則的輸出，不是姿勢正誤判定，也不是醫療診斷；「未觸發警示」不代表姿勢正確，「EMG 活動差異不明顯」不代表肌肉沒有出力。',
    'Roll 基準取「初始靜止區間」的中位數；若受測者在該區間已不在中立姿勢，基準就包含該偏移。規則不判斷基準本身是否合理。',
    '持續時間以第一個與最後一個超標樣本的時間差計算（取樣點間的下限）。以 10 Hz 取樣時，3 個連續樣本（0.2 s）不觸發、4 個（0.3 s）觸發；若改用「每個樣本代表一個取樣間隔」的定義，結果會不同。',
    '動作／休息分段若來自 70 秒模板或提示標記，代表預定指令時間，不是觀察到的動作；受測者實際動作可能提前或延後。分段來源會逐次記錄。',
    'EMG 與 IMU 若來自不同檔案、不同板端時鐘，兩者時間軸未同步；預設偏移 0 為假設，未驗證。Rule 1 只用 IMU 時間，Rule 2 只用 EMG 時間，但兩者共用同一組動作區段時間。',
    '舊版 EMG 檔（只有平均 ADC）沒有 RMS 欄位，規則 2 不評估；不從平均 ADC 推算 RMS。',
    '影片與感測器沒有硬體同步。回放頁的影片偏移是人工設定、未驗證的；任何「警示與影片相符」的判斷都必須由人工在畫面上確認。',
    'ADC counts 是未校準的數位值，跨日、跨電極配置、跨受測者不可直接比較絕對值；比值只在同一次測量內有意義。',
    'IMPL 參數（基準統計量＝中位數、最少 20 個基準樣本、間隔 > 3 倍中位數視為中斷、EMG 至少 30 筆且涵蓋 80%）是為了讓規則可判定而補上的，已在回測前固定，並列於 WARNING_RULES_V0.1。',
  ];
}

export { FINAL_STATUS_ZH, IMU_STATUS_ZH, EMG_STATUS_ZH, SEGMENT_SOURCE_ZH, RULES_VERSION, RULES_ID, ENGINE_VERSION };
