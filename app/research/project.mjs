// 分析專案：回合組裝、分析設定 JSON 匯出／還原、檢查站報告匯出（純函式）。
// 分析設定 JSON 只存「指向檔案的雜湊」與人工設定，不存任何量測數值；還原時以 SHA-256 比對使用者重新選取的檔案。
import { provenanceBlock, SOURCE_KIND, SOURCE_COMMITS, APP_NAME, APP_VERSION } from '../domain/provenance.mjs';
import { PARSER_VERSION } from './formats.mjs';
import { QC_VERSION, checksForExport, STATUS_ZH } from './quality.mjs';
import { ANALYSIS_VERSION, BASIS, validateInterval, findOverlap } from './analysis.mjs';
import { STATS_VERSION, IQR_METHOD, STD_DDOF } from '../analysis/stats.mjs';

export const CONFIG_SCHEMA = 'liftsync-research-analysis-config-v0.1';
export const QC_SCHEMA = 'liftsync-research-qc-report-v0.1';
export const SOURCE_KINDS = ['real_declared', 'synthetic', 'unknown'];
export const PURPOSES = ['experiment', 'background', 'troubleshooting', 'unverified'];

export const VERSIONS = Object.freeze({ app: APP_VERSION, parser: PARSER_VERSION, qc: QC_VERSION, analysis: ANALYSIS_VERSION, stats: STATS_VERSION, iqr_method: IQR_METHOD, std_ddof: STD_DDOF });

/** 資料來源摘要（只含識別資訊，不含量測值）。 */
export function sourceSummary(item) {
  const ds = item.dataset;
  return {
    file_name: ds.source.file_name, bytes: ds.source.bytes, sha256: ds.source.sha256, last_modified: ds.source.last_modified,
    format_id: ds.format.id, format_zh: ds.format.zh, header: ds.source.header, data_rows: ds.source.data_rows, parser_version: ds.source.parser_version,
    channels: Object.fromEntries(Object.entries(ds.channels).filter(([, c]) => c).map(([k, c]) => [k, {
      rows: c.n, time_column: c.time.source_key, time_unit: c.time.unit, time_basis: c.time.basis, time_basis_zh: c.time.basis_zh, rezeroed_to_first_row: c.time.rezeroed, time_origin_raw: c.time.origin_raw,
      columns: Object.fromEntries(Object.entries(c.cols).map(([key, col]) => [key, { source_key: col.source_key, unit: col.unit }])),
    }])),
    session: ds.session ?? null,
  };
}

/** 檢查站報告 JSON。 */
export function qcReport(items, { sourceKindOf = () => SOURCE_KIND.UNKNOWN } = {}) {
  const kinds = items.map(sourceKindOf);
  const overall = kinds.length && kinds.every(k => k === SOURCE_KIND.SYNTHETIC) ? SOURCE_KIND.SYNTHETIC : kinds.includes(SOURCE_KIND.REAL_DECLARED) ? SOURCE_KIND.REAL_DECLARED : SOURCE_KIND.UNKNOWN;
  return {
    schema: QC_SCHEMA, ...provenanceBlock(overall), versions: VERSIONS, source_commits: SOURCE_COMMITS,
    status_legend: STATUS_ZH,
    note: '品質檢查門檻為工程警示設定，不是經驗證的電極接觸、削波或動作標準。「無法評估」不等於通過。',
    files: items.map((it, i) => ({ source: sourceSummary(it), source_kind: kinds[i], verdict: it.qc.verdict, summary: it.qc.summary, usable: it.qc.usable, params: it.qc.params, checks: checksForExport(it.qc) })),
  };
}
export const QC_CSV_HEADERS = ['file_name', 'sha256', 'format_id', 'source_kind', 'check_id', 'channel', 'title', 'status', 'status_zh', 'trigger', 'count', 'denominator', 'total_spans', 'first_span_t_from_s', 'first_span_t_to_s', 'first_span_rows', 'detail', 'na_reason', 'qc_version'];
export function qcCsvRows(items, sourceKindOf = () => SOURCE_KIND.UNKNOWN) {
  const rows = [];
  for (const it of items) for (const c of it.qc.checks) {
    const s = c.spans?.[0];
    rows.push([it.dataset.source.file_name, it.dataset.source.sha256, it.dataset.format.id, sourceKindOf(it), c.id, c.channel, c.title_zh, c.status, STATUS_ZH[c.status], c.trigger_zh, c.count, c.denominator, c.total_spans,
      s?.t_from ?? null, s?.t_to ?? null, s ? `${s.row_from}-${s.row_to}` : null, c.detail_zh, c.na_reason_zh, it.qc.qc_version]);
  }
  return rows;
}

// ─── 回合 ─────────────────────────────────────────────────────────────
let runSeq = 0;
export function newRun(fields = {}) {
  runSeq++;
  return { id: fields.id ?? `R${runSeq}`, label: fields.label ?? `回合 ${runSeq}`, muscle: fields.muscle ?? '', configuration: fields.configuration ?? '', side: fields.side ?? '', notes: fields.notes ?? '',
    source_kind: fields.source_kind ?? SOURCE_KIND.UNKNOWN, purpose: fields.purpose ?? 'unverified',
    emg: null, imu: null, marker_files: [], imu_offset_s: 0, alignment: null, manual_intervals: [], cue_intervals: [], markers: [] };
}
export function resetRunSeq(n = 0) { runSeq = n; }

/** 將一個已解析並檢查的檔案（item = {dataset, qc}）掛到回合上。 */
export function attachToRun(run, item) {
  const ds = item.dataset, fam = ds.format.family, sha = ds.source.sha256;
  const errors = [];
  const already = [run.emg, run.imu].some(x => x?.dataset.source.sha256 === sha) || run.marker_files.some(f => f.sha256 === sha);
  if (already) return { ok: true, attached: [], duplicate: true };
  if (fam === 'markers') {
    run.marker_files.push({ file_name: ds.source.file_name, sha256: sha, bytes: ds.source.bytes, format_id: ds.format.id });
    run.markers = [...run.markers, ...ds.markers.map(m => ({ ...m, file_sha256: sha }))];
    return { ok: true, attached: ['markers'] };
  }
  const attached = [];
  for (const id of ['emg', 'imu']) {
    const ch = ds.channels[id]; if (!ch) continue;
    if (run[id] && run[id].dataset.source.sha256 !== ds.source.sha256) errors.push(`此回合已有 ${id.toUpperCase()}（${run[id].dataset.source.file_name}）。請先移除，或新增另一個回合。`);
  }
  if (errors.length) return { ok: false, errors };
  for (const id of ['emg', 'imu']) { const ch = ds.channels[id]; if (ch) { run[id] = { dataset: ds, qc: item.qc, channel: ch }; attached.push(id); } }
  if (ds.markers?.length) run.markers = [...run.markers, ...ds.markers.map(m => ({ ...m, file_sha256: ds.source.sha256 }))];
  if (ds.session?.synthetic) run.source_kind = SOURCE_KIND.SYNTHETIC;
  run.alignment = alignmentOf(run);
  return { ok: true, attached };
}
export function alignmentOf(run) {
  if (!run.emg || !run.imu) return { status: 'single_channel', zh: '單一通道，無需對齊' };
  if (run.emg.dataset === run.imu.dataset && run.emg.channel.time.basis === 'host_receive_shared_s') return { status: 'session_shared_host_time', zh: '同一 Session：兩通道共用瀏覽器接收時間（非硬體同步，延遲未校正）' };
  if (run.emg.channel.time.basis === 'host_receive_shared_s' && run.imu.channel.time.basis === 'host_receive_shared_s') return { status: 'separate_files_host_time', zh: '兩檔皆為 Session 匯出的接收時間；若來自同一 Session 則共用軸，但本工具無法確認（請核對檔案來源）' };
  return { status: 'independent_files_unverified', zh: `兩檔時間軸各自獨立（各從首列歸零）。IMU 偏移 ${run.imu_offset_s ?? 0} s 為人工設定，未經同步驗證` };
}

/** 新增區間（含驗證與同依據不重疊）。回傳 {ok, errors, interval}。 */
export function addInterval(run, iv, range) {
  const errors = validateInterval(iv, range);
  const list = iv.basis === BASIS.MANUAL ? run.manual_intervals : run.cue_intervals;
  if (!errors.length) { const o = findOverlap(list, iv); if (o) errors.push(`與已有${o.kind === 'action' ? '動作' : '休息'}區間 ${o.start_s.toFixed(3)}–${o.end_s.toFixed(3)} s 重疊（同一依據內不可重疊）`); }
  if (errors.length) return { ok: false, errors };
  list.push(iv); list.sort((a, b) => a.start_s - b.start_s);
  return { ok: true, errors: [], interval: iv };
}
export function removeInterval(run, id) {
  for (const k of ['manual_intervals', 'cue_intervals']) { const i = run[k].findIndex(x => x.id === id); if (i >= 0) { run[k].splice(i, 1); return true; } }
  return false;
}
/** 回合在 run 時間軸上的資料範圍（EMG 為主；無 EMG 時用 IMU＋偏移）。 */
export function runRange(run) {
  const span = (ch, off = 0) => { let a = Infinity, b = -Infinity; for (const x of ch.time.t) if (x !== null) { a = Math.min(a, x + off); b = Math.max(b, x + off); } return Number.isFinite(a) ? [a, b] : null; };
  const e = run.emg ? span(run.emg.channel) : null, i = run.imu ? span(run.imu.channel, run.imu_offset_s ?? 0) : null;
  if (e && i) return { min: Math.min(e[0], i[0]), max: Math.max(e[1], i[1]), emg: e, imu: i };
  const r = e ?? i; return r ? { min: r[0], max: r[1], emg: e, imu: i } : { min: 0, max: 0, emg: null, imu: null };
}

// ─── 分析設定 JSON ─────────────────────────────────────────────────────
const cleanIv = iv => ({ id: iv.id, basis: iv.basis, kind: iv.kind, start_s: iv.start_s, end_s: iv.end_s, label: iv.label ?? '', note: iv.note ?? '', source: iv.source ?? (iv.basis === BASIS.MANUAL ? 'manual_chart_or_input' : ''), basis_note: iv.basis_note ?? '', created_at: iv.created_at ?? null });

export function analysisConfig(runs, settings = {}, now = new Date()) {
  const kinds = runs.map(r => r.source_kind);
  const overall = kinds.length && kinds.every(k => k === SOURCE_KIND.SYNTHETIC) ? SOURCE_KIND.SYNTHETIC : kinds.includes(SOURCE_KIND.REAL_DECLARED) ? SOURCE_KIND.REAL_DECLARED : SOURCE_KIND.UNKNOWN;
  return {
    schema: CONFIG_SCHEMA, ...provenanceBlock(overall), created_at: now.toISOString(), versions: VERSIONS, source_commits: SOURCE_COMMITS,
    note: '本檔不含任何量測數值；檔案以 SHA-256 指認。人工觀察區間與提示時間區間分開保存。',
    settings: { metric: settings.metric ?? null, basis: settings.basis ?? null, exclude_flagged: !!settings.excludeFlagged, qc_params: settings.qcParams ?? null },
    runs: runs.map(r => ({
      id: r.id, label: r.label, muscle: r.muscle, configuration: r.configuration, side: r.side, notes: r.notes, source_kind: r.source_kind, purpose: r.purpose,
      files: [...['emg', 'imu'].filter(k => r[k]).map(k => ({ channel: k, file_name: r[k].dataset.source.file_name, sha256: r[k].dataset.source.sha256, bytes: r[k].dataset.source.bytes, format_id: r[k].dataset.format.id, time_basis: r[k].channel.time.basis, time_column: r[k].channel.time.source_key })),
        ...r.marker_files.map(f => ({ channel: 'markers', ...f }))],
      imu_offset_s: r.imu_offset_s ?? 0, alignment: r.alignment,
      manual_observation_intervals: r.manual_intervals.map(cleanIv),
      scheduled_cue_intervals: r.cue_intervals.map(cleanIv),
      cue_markers: r.markers.filter(m => m.basis === 'scheduled_cue').map(m => ({ t_s: m.t_s, label: m.label, kind: m.kind, phase: m.phase, basis_note: m.basis_note, file_sha256: m.file_sha256 ?? null })),
      unknown_markers: r.markers.filter(m => m.basis !== 'scheduled_cue').map(m => ({ t_s: m.t_s, label: m.label, kind: m.kind, basis_note: m.basis_note, file_sha256: m.file_sha256 ?? null })),
    })),
  };
}

/**
 * 以分析設定 JSON 還原回合。items 為使用者重新選取並已檢查的檔案；以 sha256 配對。
 * @returns {{runs, missing:[{run_id,file_name,sha256}], warnings:[]}}
 */
export function restoreConfig(config, items) {
  if (config?.schema !== CONFIG_SCHEMA) throw new Error(`不是 Research Lab 分析設定（schema 應為 ${CONFIG_SCHEMA}）。`);
  if (!Array.isArray(config.runs)) throw new Error('分析設定缺少 runs。');
  const bySha = new Map(items.map(it => [it.dataset.source.sha256, it]));
  const runs = [], missing = [], warnings = [];
  for (const rc of config.runs) {
    const run = newRun({ id: String(rc.id).slice(0, 40), label: String(rc.label ?? '').slice(0, 80), muscle: String(rc.muscle ?? '').slice(0, 80), configuration: String(rc.configuration ?? '').slice(0, 160), side: String(rc.side ?? '').slice(0, 40), notes: String(rc.notes ?? '').slice(0, 500),
      source_kind: SOURCE_KINDS.includes(rc.source_kind) ? rc.source_kind : SOURCE_KIND.UNKNOWN, purpose: PURPOSES.includes(rc.purpose) ? rc.purpose : 'unverified' });
    const seen = new Set();
    for (const f of rc.files ?? []) {
      if (seen.has(f.sha256)) continue; seen.add(f.sha256);     // Session JSON 同時提供 EMG 與 IMU：同一檔只列一次
      const it = bySha.get(f.sha256);
      if (!it) { missing.push({ run_id: run.id, file_name: f.file_name, sha256: f.sha256 }); continue; }
      const res = attachToRun(run, it); if (!res.ok) warnings.push(...res.errors);
      if (rc.source_kind && run.source_kind !== rc.source_kind && SOURCE_KINDS.includes(rc.source_kind)) run.source_kind = rc.source_kind;
    }
    run.imu_offset_s = Number.isFinite(rc.imu_offset_s) ? rc.imu_offset_s : 0;
    run.alignment = alignmentOf(run);
    const range = runRange(run);
    for (const [arr, basis] of [[rc.manual_observation_intervals, BASIS.MANUAL], [rc.scheduled_cue_intervals, BASIS.CUE]]) for (const iv of arr ?? []) {
      const res = addInterval(run, { ...cleanIv(iv), basis }, run.emg || run.imu ? range : {});
      if (!res.ok) warnings.push(`${run.label}：區間 ${iv.start_s}–${iv.end_s} s 未還原（${res.errors.join('；')}）`);
    }
    runs.push(run);
  }
  return { runs, missing, warnings };
}
