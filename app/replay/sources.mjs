// 統一解析層：把「一包實驗檔案」（ZIP 內容、資料夾或單檔）整理成逐次測量（measurement）。
// 不假設各 ZIP 欄位、時間原點或目錄結構相同：
//   * 以檔名＋內容雙重辨識檔案角色（EMG／IMU／Session JSON／標記／LED events／metadata／integrated／標註專案／影片）
//   * 沿用 Research Lab V0.1 的 parseFile（格式辨識、欄位語意、時間基準）
//   * 新增 events.csv、metadata.json、integrated.csv、標註專案 JSON 的解析器（V0.1 明確拒絕這些）
//   * 只剩一個通道有效時，保留可用通道（例如 EMG 無效但 IMU 有效，仍分析 IMU）
// 純邏輯：不含 DOM、不讀檔；檔案內容由呼叫端以 read(path) 提供。
import { parseFile, parseCSV, FormatError, TIME_BASIS_ZH } from '../research/formats.mjs';
import { runChecks } from '../research/quality.mjs';
import { sha256Hex } from '../research/sha256.mjs';

export const SOURCES_VERSION = 'replay-sources-0.2.0';
export const DEFAULT_TZ = 'Asia/Taipei'; // 與上游 flow-ui 顯示紀錄時間所用時區相同
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|avi)$/i;
const MAX_JSON = 200 * 1024 * 1024;

export const ROLE_ZH = Object.freeze({ emg: 'EMG 資料', imu: 'IMU 資料', session: 'Session JSON（EMG＋IMU）', markers: '標記', events: 'LED 事件', metadata: 'Metadata', integrated: 'integrated（0.1 s 視窗彙總）', annotation: '標註專案', video: '影片', other: '其他（未使用）' });

const stripExt = n => n.replace(/\.[^.]+$/, '');
const baseName = p => p.split('/').pop();
const dirName = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** 依檔名猜測角色（之後會以內容確認）。 */
export function classifyName(path) {
  const n = baseName(path).toLowerCase();
  if (VIDEO_EXT.test(n)) return 'video';
  if (/\.jsonl$/.test(n)) return 'other';
  if (/metadata.*\.json$/.test(n)) return 'metadata';
  if (/annot|label|musclementor/.test(n) && /\.json$/.test(n)) return 'annotation';
  if (/\.json$/.test(n)) return /cnn_pred/.test(n) ? 'other' : 'session';
  if (!/\.(csv|txt)$/.test(n)) return 'other';
  if (/integrated/.test(n)) return 'integrated';
  if (/events?/.test(n)) return 'events';
  if (/markers?/.test(n)) return 'markers';
  if (/commands/.test(n)) return 'other';
  if (/imu/.test(n)) return 'imu';
  if (/emg|samples/.test(n)) return 'emg';
  return 'csv';
}

/** 依內容確認角色。回傳 {role, parsed?}。 */
export function sniffText(text) {
  const t = text.replace(/^﻿/, '').trimStart();
  if (t.startsWith('{')) {
    let obj; try { obj = JSON.parse(t); } catch { return { role: 'other', reason: 'invalid_json' }; }
    if (obj?.schema === 'musclementor_annotations_v1') return { role: 'annotation', obj };
    if (obj?.schema === 'rowcue_dual_v1') return { role: Array.isArray(obj.emg) || Array.isArray(obj.imu) ? 'session' : 'metadata', obj };
    if (obj?.session_id && (obj?.firmware || obj?.source)) return { role: 'metadata', obj };
    return { role: 'other', reason: 'unknown_json_schema' };
  }
  const first = t.split(/\r?\n/, 1)[0].toLowerCase();
  if (/time_start_s/.test(first)) return { role: 'integrated' };
  if (/event_id/.test(first) && /led_state/.test(first)) return { role: 'events' };
  if (/time_s/.test(first) && /label/.test(first)) return { role: 'markers' };
  return { role: 'csv' };
}

// ─── 新增解析器 ────────────────────────────────────────────────────────

/** events.csv（USB：session_id,event_id,device_ms,host_rx_monotonic_ms,led_state；Session 匯出：event_id,device_ms,led_state）。 */
export function parseEvents(text) {
  const rows = parseCSV(text);
  if (!rows.length) throw new FormatError('events.csv 是空的。');
  const head = rows[0].cells.map(h => h.trim().toLowerCase());
  const col = k => head.indexOf(k);
  if (col('device_ms') < 0 || col('led_state') < 0) throw new FormatError('events.csv 需要 device_ms 與 led_state 欄。');
  const out = [], issues = [];
  for (const r of rows.slice(1)) {
    const num = k => { const i = col(k); if (i < 0) return null; const v = Number(r.cells[i]); return r.cells[i]?.trim() !== '' && Number.isFinite(v) ? v : null; };
    const ev = { line: r.line ?? null, session_id: col('session_id') >= 0 ? (r.cells[col('session_id')] ?? '').trim() || null : null, event_id: num('event_id'), device_ms: num('device_ms'), host_rx_ms: num('host_rx_monotonic_ms'), led_state: num('led_state') };
    if (ev.device_ms === null || ![0, 1].includes(ev.led_state)) { issues.push({ line: ev.line, code: 'invalid_event' }); continue; }
    out.push(ev);
  }
  const mono = out.every((e, i) => i === 0 || e.device_ms > out[i - 1].device_ms);
  if (!mono) issues.push({ code: 'not_monotonic', zh: 'LED 事件時間不是嚴格遞增' });
  return { events: out, issues, header: head };
}

/** LED 三閃群組（每組 6 事件，亮滅交替；群組間隔 > 1.5 s）。用於日後影片校正；不是自動同步。 */
export function ledGroups(events) {
  const groups = [];
  for (const e of events) { if (!groups.length || e.device_ms - groups.at(-1).at(-1).device_ms > 1500) groups.push([]); groups.at(-1).push(e); }
  const complete = groups.map(g => g.length === 6 && g.every((e, i) => e.led_state === (i % 2 === 0 ? 1 : 0)));
  return { groups: groups.map((g, i) => ({ index: i, n: g.length, complete: complete[i], first_rising_device_ms: g[0]?.device_ms ?? null })), n_complete: complete.filter(Boolean).length };
}

export function parseMetadata(obj) {
  const s = v => (typeof v === 'string' ? v.slice(0, 200) : null);
  return { session_id: s(obj.session_id ?? obj.id), schema: s(obj.schema), kind: s(obj.kind), source: s(obj.source), firmware: s(obj.firmware), started_at: s(obj.started_at), baud: Number.isFinite(obj.baud) ? obj.baud : null, reason: s(obj.reason),
    started_host_ms: Number.isFinite(obj.started_host_ms) ? obj.started_host_ms : null, ended_host_ms: Number.isFinite(obj.ended_host_ms) ? obj.ended_host_ms : null,
    recording_device_origin_ms: Number.isFinite(obj.recording_device_origin_ms) ? obj.recording_device_origin_ms : null, alignment: s(obj.alignment), counts: obj.counts && typeof obj.counts === 'object' ? obj.counts : null,
    protocol_cues: obj.protocol_cues ?? null, sync_note: s(obj.sync_note), quality_note: s(obj.quality_note), keys: Object.keys(obj).slice(0, 60) };
}

/** integrated.csv：0.1 s 視窗彙總（欄名大小寫依上游）。僅作對照與顯示，不作為警示規則輸入。 */
export function parseIntegrated(text) {
  const rows = parseCSV(text);
  const head = rows[0].cells.map(h => h.trim());
  const idx = k => head.findIndex(h => h.toLowerCase() === k.toLowerCase());
  const need = ['time_start_s', 'time_end_s'];
  if (need.some(k => idx(k) < 0)) throw new FormatError('integrated.csv 需要 Time_start_s 與 Time_end_s。');
  const num = (r, k) => { const i = idx(k); if (i < 0) return null; const v = Number(r.cells[i]); return r.cells[i]?.trim() !== '' && Number.isFinite(v) ? v : null; };
  const data = rows.slice(1).map(r => ({ t0: num(r, 'time_start_s'), t1: num(r, 'time_end_s'), imu_x_mean: num(r, 'imu_x_mean'), imu_y_mean: num(r, 'imu_y_mean'), emg_mean: num(r, 'emg_mean'), emg_rms_mean: num(r, 'emg_rms_mean'), imu_count: num(r, 'imu_count'), emg_count: num(r, 'emg_count'), quality: idx('quality') >= 0 ? (r.cells[idx('quality')] ?? '').trim() : null }));
  return { rows: data, header: head, n: data.length };
}

/** 上游標註專案 JSON（musclementor_annotations_v1）。內含各 Session 的 EMG／IMU 逐筆資料、clips 與影片同步。 */
export function parseAnnotationProject(obj) {
  if (obj?.schema !== 'musclementor_annotations_v1' || !Array.isArray(obj.sessions) || !Array.isArray(obj.labels)) throw new FormatError('不是有效的標註專案（musclementor_annotations_v1）。');
  const sessions = obj.sessions.slice(0, 100).map(s => ({
    id: String(s.id ?? '').slice(0, 120), duration: Number.isFinite(s.duration) ? s.duration : null, role: s.role ?? null, source: s.source ?? null, exercise: s.exercise ?? null, placement: s.placement ?? null,
    emg: Array.isArray(s.emg) ? s.emg : [], imu: Array.isArray(s.imu) ? s.imu : [], imu_offset_s: Number.isFinite(s.imu_offset_s) ? s.imu_offset_s : 0, channels_aligned: !!s.channels_aligned,
    clips: (Array.isArray(s.clips) ? s.clips : []).filter(c => Number.isFinite(c?.start) && Number.isFinite(c?.end)).map(c => ({ id: String(c.id), start: c.start, end: c.end, label: c.label ?? null, quality: c.quality ?? null, reviewed: !!c.reviewed })),
    sync: s.sync && typeof s.sync === 'object' ? { confirmed: !!s.sync.confirmed, offset: Number.isFinite(s.sync.offset) ? s.sync.offset : null, scale: Number.isFinite(s.sync.scale) ? s.sync.scale : null, method: s.sync.method ?? null } : null,
    files: s.files && typeof s.files === 'object' ? s.files : null,
  }));
  return { labels: obj.labels.slice(0, 50).map(String), sessions };
}

// ─── 日期 ──────────────────────────────────────────────────────────────

/** ISO 時間 → 指定時區的日期與時間。無法解析 → null。 */
export function isoToLocal(iso, tz = DEFAULT_TZ) {
  if (typeof iso !== 'string' || !Number.isFinite(Date.parse(iso))) return null;
  const d = new Date(iso);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}`, tz, iso };
}
const validDate = (y, m, d) => { const dt = new Date(Date.UTC(y, m - 1, d)); return y >= 2000 && y <= 2100 && dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d; };
/** 路徑／檔名中的日期：YYYY-MM-DD、YYYY_MM_DD、YYYY.MM.DD、YYYY/MM/DD、YYYYMMDD。沒有年份的「1201」不猜。 */
export function dateFromText(text) {
  const out = [];
  for (const m of String(text).matchAll(/(?<!\d)(20\d{2})[-_./](\d{1,2})[-_./](\d{1,2})(?!\d)/g)) if (validDate(+m[1], +m[2], +m[3])) out.push(`${m[1]}-${String(+m[2]).padStart(2, '0')}-${String(+m[3]).padStart(2, '0')}`);
  for (const m of String(text).matchAll(/(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)/g)) if (validDate(+m[1], +m[2], +m[3])) out.push(`${m[1]}-${m[2]}-${m[3]}`);
  return out;
}
/** 日期判定：metadata／session 的 started_at（換算到 tz）> 路徑 > ZIP 檔名 > 檔案修改時間。記錄來源與衝突。 */
export function detectDate({ startedAt = [], paths = [], zipName = '', lastModified = null, tz = DEFAULT_TZ }) {
  const cands = [];
  for (const s of startedAt) { const l = isoToLocal(s.value, tz); if (l) cands.push({ date: l.date, time: l.time, source: s.source, source_zh: `${s.source}（${l.tz}）`, rank: 1 }); }
  for (const p of paths) for (const d of dateFromText(p)) cands.push({ date: d, source: 'path', source_zh: `檔案路徑「${p.slice(0, 80)}」`, rank: 2 });
  for (const d of dateFromText(zipName)) cands.push({ date: d, source: 'zip_name', source_zh: `ZIP 檔名「${zipName.slice(0, 80)}」`, rank: 3 });
  if (Number.isFinite(lastModified)) { const l = isoToLocal(new Date(lastModified).toISOString(), tz); if (l) cands.push({ date: l.date, time: l.time, source: 'last_modified', source_zh: `檔案修改時間（${tz}；不可靠）`, rank: 4 }); }
  cands.sort((a, b) => a.rank - b.rank);
  const chosen = cands[0] ?? null;
  const distinct = [...new Set(cands.filter(c => c.rank <= 3).map(c => c.date))];
  return { date: chosen?.date ?? null, time: chosen?.time ?? null, source: chosen?.source ?? null, source_zh: chosen?.source_zh ?? '無法判定日期', conflict: distinct.length > 1, candidates: cands, tz };
}

// ─── 分組 ──────────────────────────────────────────────────────────────

const STEM_TOKENS = /(emg_features|emg_compatible|emg|samples|imu|events|markers|integrated|metadata|session|annotations?|labels?)/gi;
const stemOf = path => stripExt(baseName(path)).replace(STEM_TOKENS, '').replace(/\d+col/gi, '').replace(/^[\s_\-.]+|[\s_\-.]+$/g, '').toLowerCase();

/** 檔案 → 候選測量群組：同資料夾且同 stem（扣除角色字樣）者為同一次測量。影片以 stem 或「資料夾內只有一組」配對（僅為候選，需人工確認）。 */
export function groupEntries(entries) {
  const groups = new Map();
  const videos = [], loose = [];
  for (const e of entries) {
    const role = e.role ?? classifyName(e.path);
    if (role === 'video') { videos.push(e); continue; }
    if (role === 'other' || role === 'annotation') { loose.push({ ...e, role }); continue; }
    const key = `${dirName(e.path)}\u0000${stemOf(e.path)}`;
    if (!groups.has(key)) groups.set(key, { key, dir: dirName(e.path), stem: stemOf(e.path), files: [] });
    groups.get(key).files.push({ ...e, role });
  }
  let list = [...groups.values()].sort((a, b) => a.dir.localeCompare(b.dir) || a.stem.localeCompare(b.stem));
  // 保守的目錄內配對：同資料夾「恰好一組只有 EMG」與「恰好一組只有 IMU」才合併，並標記為推測（UI 可拆開／重新指派）。
  const has = (g, r) => g.files.some(f => f.role === r);
  const merged = new Set();
  for (const dir of [...new Set(list.map(g => g.dir))]) {
    const inDir = list.filter(g => g.dir === dir);
    const emgOnly = inDir.filter(g => has(g, 'emg') && !has(g, 'imu') && !has(g, 'session'));
    const imuOnly = inDir.filter(g => has(g, 'imu') && !has(g, 'emg') && !has(g, 'session'));
    if (emgOnly.length === 1 && imuOnly.length === 1) { emgOnly[0].files.push(...imuOnly[0].files); emgOnly[0].inferred_pairing = { emg: emgOnly[0].stem, imu: imuOnly[0].stem }; merged.add(imuOnly[0]); }
  }
  list = list.filter(g => !merged.has(g));
  const unmatchedVideos = [];
  for (const v of videos) {
    const vs = stemOf(v.path), vd = dirName(v.path);
    const same = list.filter(g => g.dir === vd);
    let g = same.find(x => x.stem && vs && (vs.includes(x.stem) || x.stem.includes(vs))) ?? (same.length === 1 ? same[0] : null);
    if (!g) { const sameStem = list.filter(x => x.stem && vs && vs.includes(x.stem)); if (sameStem.length === 1) g = sameStem[0]; }
    if (g) (g.videos ??= []).push({ path: v.path, size: v.size ?? null, match: same.length === 1 && !same.find(x => x.stem && vs.includes(x.stem)) ? 'same_directory_only' : 'name' });
    else unmatchedVideos.push({ path: v.path, size: v.size ?? null });
  }
  return { groups: list, loose, unmatched_videos: unmatchedVideos };
}

// ─── 通道有效性 ─────────────────────────────────────────────────────────

const isNum = v => typeof v === 'number' && Number.isFinite(v);
function timeResetRows(t) { const rows = []; let prev = null; t.forEach((x, i) => { if (!isNum(x)) return; if (prev !== null && x <= prev) rows.push(i); prev = x; }); return rows; }

/** 評估一個通道可否用於規則。不通過時說明原因；仍可用但有疑慮者放入 warnings。 */
export function channelValidity(kind, ds, series, { minValid = 20 } = {}) {
  const reasons = [], warnings = [];
  if (!ds) return { status: 'missing', usable: false, reasons: [{ code: 'no_file', zh: kind === 'emg' ? '沒有 EMG 資料檔' : '沒有 IMU 資料檔' }], warnings };
  if (!series) {
    reasons.push({ code: kind === 'emg' ? 'no_rms' : 'no_roll', zh: kind === 'emg' ? `此檔案格式（${ds.format.zh}）沒有 RMS 欄位；規則 2 需要 rms_adc，不以平均 ADC 推算` : `此檔案沒有 Roll 欄位` });
    return { status: 'invalid', usable: false, reasons, warnings };
  }
  const nValid = series.v.filter((v, i) => isNum(v) && isNum(series.t[i])).length;
  if (nValid < minValid) reasons.push({ code: 'too_few_samples', zh: `有效樣本只有 ${nValid} 筆` });
  const resets = timeResetRows(series.t);
  if (resets.length) warnings.push({ code: 'time_reset', zh: `時間軸倒退或重複 ${resets.length} 處（第 ${resets.slice(0, 3).map(i => series.lines?.[i] ?? i).join('、')} 行…）；跨越該處的判斷不可靠`, rows: resets.slice(0, 20) });
  if (series.v.some(v => v === null)) warnings.push({ code: 'missing_values', zh: `有 ${series.v.filter(v => v === null).length} 筆缺值（不補 0）` });
  return { status: reasons.length ? 'invalid' : warnings.length ? 'valid_with_warnings' : 'valid', usable: !reasons.length, reasons, warnings, n_valid: nValid };
}

// ─── 單次測量 ───────────────────────────────────────────────────────────

const EMG_PREF = { emg_features_usb_v1: 0, emg_features_session_v1: 1, emg_features_generic: 2, emg_samples_v1: 3, emg_legacy_4col: 4, emg_legacy_generic: 5 };
const IMU_PREF = { imu_csv_session_v1: 0, imu_raw_9col: 1, imu_csv_generic: 2, imu_raw_3col: 3 };
const seriesOf = (ch, key, offset = 0) => (ch?.cols?.[key] ? { t: ch.time.t.map(t => (isNum(t) ? t + offset : null)), v: ch.cols[key].values.slice(), lines: ch.row_lines.slice() } : null);

/** 從一組已解析的檔案建立一次測量。 */
export function buildMeasurement(group, parsed, ctx = {}) {
  const m = { id: ctx.id ?? 'M?', key: group.key, dir: group.dir, stem: group.stem, notes: [], parse_errors: parsed.errors ?? [], files: {}, alternatives: { emg: [], imu: [] }, videos: group.videos ?? [] };
  const byRole = r => parsed.items.filter(x => x.role === r);
  // 選主要檔案（格式偏好 → 檔案大小）
  const pick = (items, pref) => items.slice().sort((a, b) => (pref[a.dataset.format.id] ?? 9) - (pref[b.dataset.format.id] ?? 9) || b.dataset.source.data_rows - a.dataset.source.data_rows);
  const emgCands = pick(byRole('emg').filter(x => x.dataset.channels.emg), EMG_PREF);
  const imuCands = pick(byRole('imu').filter(x => x.dataset.channels.imu), IMU_PREF);
  const sess = byRole('session')[0] ?? null;
  const emgItem = emgCands[0] ?? null, imuItem = imuCands[0] ?? null;
  m.alternatives.emg = emgCands.slice(1).map(x => ({ path: x.path, format: x.dataset.format.id }));
  m.alternatives.imu = imuCands.slice(1).map(x => ({ path: x.path, format: x.dataset.format.id }));
  let emgDs = emgItem?.dataset ?? null, imuDs = imuItem?.dataset ?? null, emgFrom = emgItem?.path ?? null, imuFrom = imuItem?.path ?? null;
  if (sess) { // Session JSON 內含兩個通道；若同組沒有獨立檔案才使用，避免重複
    if (!emgDs && sess.dataset.channels.emg) { emgDs = sess.dataset; emgFrom = sess.path; }
    if (!imuDs && sess.dataset.channels.imu) { imuDs = sess.dataset; imuFrom = sess.path; }
  }
  const ann = ctx.annotationSession ?? null; // 標註專案內嵌資料（僅當沒有其他資料來源時使用）
  const emgCh = emgDs?.channels.emg ?? null, imuCh = imuDs?.channels.imu ?? null;
  const markers = [...(sess?.dataset.markers ?? []), ...byRole('markers').flatMap(x => x.dataset.markers ?? [])];
  const imuOffset = Number.isFinite(ctx.imuOffsetS) ? ctx.imuOffsetS : (ann?.imu_offset_s ?? 0);

  m.files = { emg: emgFrom ? fileInfo(emgFrom, emgDs) : null, imu: imuFrom ? fileInfo(imuFrom, imuDs) : null, session: sess ? fileInfo(sess.path, sess.dataset) : null,
    events: byRole('events')[0] ? { path: byRole('events')[0].path, sha256: byRole('events')[0].sha256, n: byRole('events')[0].parsed.events.length } : null,
    metadata: byRole('metadata')[0] ? { path: byRole('metadata')[0].path, sha256: byRole('metadata')[0].sha256 } : null,
    integrated: byRole('integrated')[0] ? { path: byRole('integrated')[0].path, sha256: byRole('integrated')[0].sha256, n: byRole('integrated')[0].parsed.n } : null,
    markers: byRole('markers').map(x => ({ path: x.path, sha256: x.sha256, n: x.dataset.markers.length })) };
  m.metadata = byRole('metadata')[0]?.parsed ?? null;
  m.integrated = byRole('integrated')[0]?.parsed ?? null;
  m.events = byRole('events')[0]?.parsed ?? null;
  m.led = m.events ? ledGroups(m.events.events) : null;
  m.markers = markers;
  m.session_info = sess?.dataset.session ?? null;
  m.synthetic = !!(sess?.dataset.session?.synthetic) || !!ctx.synthetic || group.files.some(f => /synthetic/i.test(f.path));
  m.synthetic_reason = m.synthetic ? (sess?.dataset.session?.synthetic ? 'session_declared' : ctx.synthetic ? 'annotation_source_simulated' : 'path_contains_SYNTHETIC') : null;

  // 序列（分析時間軸 = EMG 時間軸；IMU 以 imu_offset_s 平移，預設 0 且標示未驗證）
  const rms = seriesOf(emgCh, 'rms_adc');
  const roll = seriesOf(imuCh, 'roll', imuOffset);
  m.series = { rms, roll, pitch: seriesOf(imuCh, 'pitch', imuOffset), mav: seriesOf(emgCh, 'mav_adc'), emg_adc: seriesOf(emgCh, 'emg_adc'), difference: seriesOf(emgCh, 'difference'),
    // V0.4：訓練成果回放頁顯示用的其他實際存在欄位（沒有該欄就是 null；不影響任何規則計算）
    emg_baseline: seriesOf(emgCh, 'baseline'), raw_min: seriesOf(emgCh, 'raw_min'), raw_max: seriesOf(emgCh, 'raw_max'), count_le10: seriesOf(emgCh, 'count_le10'), count_ge1000: seriesOf(emgCh, 'count_ge1000'),
    ax: seriesOf(imuCh, 'ax_g', imuOffset), ay: seriesOf(imuCh, 'ay_g', imuOffset), az: seriesOf(imuCh, 'az_g', imuOffset), gx: seriesOf(imuCh, 'gx_dps', imuOffset), gy: seriesOf(imuCh, 'gy_dps', imuOffset), gz: seriesOf(imuCh, 'gz_dps', imuOffset) };
  m.axis = axisInfo(emgCh, imuCh, imuOffset, sess ? 'session' : 'separate_files', ann, byRole('metadata')[0]?.parsed?.alignment ?? null);
  m.validity = {
    emg: channelValidity('emg', emgDs && emgCh ? emgDs : (emgItem ? emgItem.dataset : null), rms),
    imu: channelValidity('imu', imuDs && imuCh ? imuDs : null, roll),
  };
  // 上游品質檢查（只收 fail / warn），逐項帶檢查 id 以便追溯
  m.qc = { emg: emgDs && emgCh ? qcSummary(emgDs) : null, imu: imuDs && imuCh && imuDs !== emgDs ? qcSummary(imuDs) : null };
  for (const k of ['emg', 'imu']) if (m.qc[k]) for (const c of m.qc[k].issues) m.validity[k].warnings.push({ code: `qc:${c.id}`, zh: `${c.title_zh}：${c.detail_zh ?? c.status}`, status: c.status });
  if (m.validity.emg.status === 'valid' && m.validity.emg.warnings.length) m.validity.emg.status = 'valid_with_warnings';
  if (m.validity.imu.status === 'valid' && m.validity.imu.warnings.length) m.validity.imu.status = 'valid_with_warnings';
  m.rows = { emg: emgCh?.n ?? 0, imu: imuCh?.n ?? 0 };
  m.device_origin_ms = emgCh?.time.basis === 'device_clock_ms' && emgCh.time.rezeroed ? emgCh.time.origin_raw : null; // 資料時間 0 對應的板端 device_ms（LED 事件換算用）
  if (group.inferred_pairing) m.notes.push('EMG 與 IMU 檔案是依「同資料夾各只有一組」推測配對（檔名不同），請確認；可在匯入畫面重新指派');
  m.inferred_pairing = !!group.inferred_pairing;
  m.duration_s = { emg: lastT(emgCh), imu: lastT(imuCh, imuOffset) };
  // 日期
  const startedAt = [];
  if (m.metadata?.started_at) startedAt.push({ source: 'metadata.started_at', value: m.metadata.started_at });
  if (m.session_info?.started_at) startedAt.push({ source: 'session.started_at', value: m.session_info.started_at });
  m.date = detectDate({ startedAt, paths: group.files.map(f => f.path), zipName: ctx.zipName ?? '', lastModified: group.files.map(f => f.last_modified).filter(isNum).sort((a, b) => b - a)[0] ?? null, tz: ctx.tz ?? DEFAULT_TZ });
  m.measured_at = m.date.time && ['metadata.started_at', 'session.started_at'].includes(m.date.source) ? m.date.time : null;
  if (m.date.conflict) m.notes.push(`日期來源不一致：${m.date.candidates.filter(c => c.rank <= 3).map(c => `${c.date}（${c.source}）`).join('、')}；採用 ${m.date.date}（${m.date.source}），可手動改`);
  if (!m.date.date) m.notes.push('無法判定日期，請手動指定');
  if (m.date.source === 'last_modified') m.notes.push('日期只來自檔案修改時間（不可靠），請手動確認');
  if (m.series.rms === null && emgCh) m.notes.push('EMG 檔案沒有 RMS 欄位，規則 2 無法評估');
  if (!emgCh && !imuCh) m.notes.push('此群組沒有可解析的 EMG 或 IMU 資料');
  return m;
}
function fileInfo(path, ds) { return { path, name: ds.source.file_name, sha256: ds.source.sha256, bytes: ds.source.bytes, format: ds.format.id, format_zh: ds.format.zh, data_rows: ds.source.data_rows, header: ds.source.header }; }
function lastT(ch, off = 0) { if (!ch) return null; let v = null; for (const t of ch.time.t) if (isNum(t) && (v === null || t > v)) v = t; return v === null ? null : v + off; }
function qcSummary(ds) {
  const qc = runChecks(ds);
  const issues = qc.checks.filter(c => c.status === 'fail' || c.status === 'warn').map(c => ({ id: c.id, status: c.status, title_zh: c.title_zh, detail_zh: c.detail_zh ?? null, count: c.count ?? null }));
  return { issues, n_checks: qc.checks.length };
}
function axisInfo(emgCh, imuCh, imuOffset, origin, ann, metaAlignment = null) {
  const be = emgCh?.time.basis ?? null, bi = imuCh?.time.basis ?? null;
  let sync, sync_zh;
  if (!emgCh || !imuCh) { sync = 'single_channel'; sync_zh = '只有單一通道，沒有跨通道對齊問題'; }
  else if (origin === 'session' && be === bi) { sync = 'shared_host_clock'; sync_zh = 'EMG 與 IMU 共用瀏覽器接收時間軸（Session；不是硬體同步）'; }
  // V0.4.1：去識別化展示 ZIP 沒有 session.json；metadata 宣告兩通道共用瀏覽器接收時間（上游匯出的原句），且兩通道的時間基準確實相同才採信
  else if (origin === 'separate_files' && metaAlignment === 'shared_browser_host_receive_time_not_hardware_sync' && be === bi && be === 'host_receive_shared_s') { sync = 'shared_host_clock'; sync_zh = 'EMG 與 IMU 共用瀏覽器接收時間軸（metadata 宣告；不是硬體同步）'; }
  else if (ann?.channels_aligned) { sync = 'declared_aligned'; sync_zh = '標註專案宣告兩通道已對齊（未驗證）'; }
  else if (imuOffset !== 0) { sync = 'manual_offset_unverified'; sync_zh = `IMU 手動平移 ${imuOffset} s（未驗證）`; }
  else { sync = 'unsynchronized_assumed_zero'; sync_zh = 'EMG 與 IMU 來自不同檔案／不同板端時鐘，未同步；暫以兩者起點對齊（偏移 0，未驗證）'; }
  return { emg_basis: be, emg_basis_zh: be ? TIME_BASIS_ZH[be] : null, imu_basis: bi, imu_basis_zh: bi ? TIME_BASIS_ZH[bi] : null, imu_offset_s: imuOffset, sync, sync_zh };
}

/** 標註專案的 Session → 以內嵌資料建立測量（沒有獨立資料檔時使用）。 */
export function annotationSessionDataset(s) {
  const mk = (rows, fields) => {
    const t = rows.map(r => (isNum(r?.t) ? r.t : null));
    const cols = {};
    for (const k of fields) { const values = rows.map(r => (isNum(r?.[k]) ? r[k] : null)); if (values.every(v => v === null)) continue; cols[k] = { values, missing_rows: [], invalid_rows: [], source_key: k, unit: null }; }
    return { id: 'embedded', n: rows.length, time: { key: 't', source_key: 't', unit: 's', basis: 'host_receive_shared_s', basis_zh: TIME_BASIS_ZH.host_receive_shared_s, rezeroed: false, origin_raw: 0, t }, cols, row_lines: rows.map((_, i) => i + 1), field_count_mismatch_rows: [] };
  };
  const source = { file_name: `annotation:${s.id}`, bytes: 0, sha256: null, last_modified: null, encoding: 'json', has_bom: false, line_ending: 'n/a', parser_version: SOURCES_VERSION, header: null, data_rows: s.emg.length + s.imu.length };
  return { format: { id: 'annotation_embedded', family: 'session', zh: '標註專案內嵌資料', generation: 'annotation' }, source, markers: [], session: { synthetic: s.source === 'simulated', started_at: '' },
    channels: { emg: s.emg.length ? mk(s.emg, ['rms_adc', 'mav_adc', 'emg_adc', 'baseline', 'difference', 'raw_min', 'raw_max', 'count_le10', 'count_ge1000']) : null, imu: s.imu.length ? mk(s.imu, ['pitch', 'roll', 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps']) : null } };
}

// ─── 整包分析 ───────────────────────────────────────────────────────────

/**
 * 分析一包檔案。
 * @param o.entries [{path,size,last_modified?}]
 * @param o.read    async (path) => Uint8Array   只會讀取非影片檔
 * @param o.zipName 來源 ZIP 名稱（日期備援）
 * @returns {{measurements, loose, unmatched_videos, annotations, notes}}
 */
export async function analyzeArchive({ entries, read, zipName = '', tz = DEFAULT_TZ, maxBytes = 50 * 1024 * 1024 }) {
  const named = entries.map(e => ({ ...e, role: classifyName(e.path) }));
  const { groups, loose, unmatched_videos } = groupEntries(named);
  const errors = []; const notes = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const load = async e => {
    const bytes = await read(e.path);
    if (!(bytes instanceof Uint8Array)) throw new FormatError('讀取失敗');
    return { bytes, sha256: sha256Hex(bytes) };
  };
  const classify = async (e, role) => {
    const { bytes, sha256 } = await load(e);
    const base = { path: e.path, sha256, bytes: bytes.length, last_modified: e.last_modified ?? null };
    if (bytes.length > maxBytes) throw new FormatError(`檔案超過 ${(maxBytes / 1048576).toFixed(0)} MB 上限`);
    let text; try { text = decoder.decode(bytes); } catch { throw new FormatError('不是 UTF-8 文字檔'); }
    const sn = sniffText(text); let r = sn.role === 'csv' || sn.role === 'other' ? role : sn.role; if (r === 'csv') r = 'emg';
    if (sn.role === 'other' && role !== 'other') { if (sn.reason) throw new FormatError(sn.reason === 'invalid_json' ? 'JSON 解析失敗' : '無法辨識的 JSON'); }
    if (r === 'events') return { ...base, role: r, parsed: parseEvents(text) };
    if (r === 'metadata') return { ...base, role: r, parsed: parseMetadata(sn.obj ?? JSON.parse(text)) };
    if (r === 'integrated') return { ...base, role: r, parsed: parseIntegrated(text) };
    if (r === 'annotation') return { ...base, role: r, parsed: parseAnnotationProject(sn.obj ?? JSON.parse(text)) };
    // EMG / IMU / session / markers：交給 V0.1 解析器，由內容決定角色
    const dataset = parseFile({ name: e.path.split('/').pop(), bytes, lastModified: e.last_modified ?? null, sha256 });
    const fam = dataset.format.family;
    return { ...base, role: fam === 'emg' ? 'emg' : fam === 'imu' ? 'imu' : fam === 'markers' ? 'markers' : 'session', dataset };
  };
  const measurements = [];
  const annotations = [];
  // 標註專案
  for (const e of loose.filter(x => x.role === 'annotation' || (x.role === 'other' && /\.json$/i.test(x.path)))) {
    try { const it = await classify(e, e.role); if (it.role === 'annotation') annotations.push({ path: e.path, sha256: it.sha256, ...it.parsed }); }
    catch (err) { errors.push({ path: e.path, message: String(err.message ?? err).slice(0, 200) }); }
  }
  let seq = 0;
  for (const g of groups) {
    const items = [], errs = [];
    for (const f of g.files) {
      try { items.push(await classify(f, f.role)); }
      catch (err) { errs.push({ path: f.path, message: String(err.message ?? err).slice(0, 200) }); }
    }
    errors.push(...errs);
    if (!items.some(x => x.role === 'emg' || x.role === 'imu' || x.role === 'session')) { if (items.length || errs.length) notes.push(`「${g.dir || '/'}${g.stem ? ' / ' + g.stem : ''}」沒有可解析的 EMG／IMU 資料，已略過`); continue; }
    seq += 1;
    const m = buildMeasurement(g, { items, errors: errs }, { id: `M${seq}`, zipName, tz });
    m.annotation_matches = [];
    m.group = g; m.items = items;
    measurements.push(m);
  }
  // 標註專案 Session → 對應到測量（session id 相符）或成為獨立測量
  for (const a of annotations) for (const s of a.sessions) {
    const hit = measurements.find(m => (m.metadata?.session_id && m.metadata.session_id === s.id) || (m.session_info?.id && m.session_info.id === s.id) || (m.files.emg?.sha256 && s.files && Object.values(s.files).some(v => v === m.files.emg.sha256 || v?.sha256 === m.files.emg.sha256)));
    if (hit) { hit.annotation_matches.push({ project: a.path, session: s.id, clips: s.clips, sync: s.sync, labels: a.labels, imu_offset_s: s.imu_offset_s, channels_aligned: s.channels_aligned }); continue; }
    if (!s.emg.length && !s.imu.length) { notes.push(`標註專案 ${a.path} 的 Session「${s.id}」沒有內嵌感測資料，且找不到對應的資料檔（以 session id 比對），僅保留標註`); continue; }
    seq += 1;
    const ds = annotationSessionDataset(s);
    const g = { key: `annotation:${a.path}:${s.id}`, dir: dirName(a.path), stem: s.id, files: [{ path: a.path }], videos: [] };
    const items = [{ role: 'session', path: a.path, dataset: ds, sha256: a.sha256 }];
    const m = buildMeasurement(g, { items, errors: [] }, { id: `M${seq}`, zipName, tz, annotationSession: s, imuOffsetS: s.imu_offset_s, synthetic: s.source === 'simulated' });
    m.origin = 'annotation_project'; m.notes.push('資料來自標註專案內嵌的逐筆資料（日期無法從檔案內容取得）');
    m.annotation_matches = [{ project: a.path, session: s.id, clips: s.clips, sync: s.sync, labels: a.labels, imu_offset_s: s.imu_offset_s, channels_aligned: s.channels_aligned }];
    m.group = g; m.items = items;
    measurements.push(m);
  }
  if (errors.length) notes.push(`${errors.length} 個檔案無法解析（已列出，不影響其他檔案）`);
  const pool = measurements.flatMap(m => m.items);
  return { version: SOURCES_VERSION, pool, measurements, loose: loose.filter(x => x.role === 'other').map(x => ({ path: x.path })), unmatched_videos, annotations: annotations.map(a => ({ path: a.path, sha256: a.sha256, labels: a.labels, sessions: a.sessions.map(s => ({ id: s.id, clips: s.clips.length, role: s.role, source: s.source })) })), errors, notes };
}

/**
 * 重新指派檔案（UI：配對有誤或有多個候選時）。assign = {emg, imu, session, events, metadata, integrated, markers}（路徑；null 表示不使用）。
 * 從整包已解析的 pool 取出項目，重新建立同一次測量（id、日期覆寫等由呼叫端保留）。
 */
export function rebuildMeasurement(archive, m, assign, ctx = {}) {
  const byPath = new Map(archive.pool.map(x => [x.path, x]));
  const items = [];
  for (const [role, path] of Object.entries(assign)) {
    if (!path) continue;
    for (const p of Array.isArray(path) ? path : [path]) { const it = byPath.get(p); if (it) items.push({ ...it, role }); }
  }
  const g = { ...m.group, files: items.map(x => ({ path: x.path, last_modified: x.last_modified })), inferred_pairing: null, videos: m.videos };
  const out = buildMeasurement(g, { items, errors: m.parse_errors }, { id: m.id, zipName: ctx.zipName ?? '', tz: ctx.tz ?? DEFAULT_TZ, imuOffsetS: ctx.imuOffsetS });
  out.group = g; out.items = m.items; out.annotation_matches = m.annotation_matches; out.origin = m.origin;
  return out;
}
