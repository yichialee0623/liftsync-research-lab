// 歷史數據回放與警示分析：匯入 → 解析 → 規則 → 回放。
// 狀態只存在記憶體；不使用 IndexedDB／Web Storage；檔案與影片不上傳。
import { h, $, clear, onWidth } from '../core/dom.mjs';
import { mountChrome, researchBadge } from '../core/site.mjs';
import { sha256Hex } from '../research/sha256.mjs';
import { APP_VERSION } from '../domain/provenance.mjs';
import { openZip, ZipError } from './zip.mjs';
import { analyzeArchive, rebuildMeasurement, classifyName, ledGroups } from './sources.mjs';
import { evaluateRun, alertList, strokeRows, runRow, runsForExport, dateSummary, researchEvidence, qualityReportMarkdown, RUN_HEADERS, STROKE_HEADERS, REPORT_VERSION } from './report.mjs';
import { suggestRoleMap, SEGMENT_SOURCES, SEGMENT_SOURCE_ZH, ROLE_ZH } from './segments.mjs';
import { liveAt, stepAlert, jumpTarget, JUMP_LEAD_S, stepStroke, clamp, viewSeries, runDuration } from './playback.mjs';
import * as sync from './sync.mjs';
import { RULES_VERSION, SPEC_PARAMS } from './rules.mjs';
import { rollChart, rmsChart, combinedFigure, poseGauge, addCursor, mapper, strokeTable, runsTable, validityPanel, validityText, kindBadge, catalogText, rawIndexPanel, STATUS_ZH, rulesPanel, statusChip, FINAL_STYLE, COLORS, num } from './views.mjs';
import { downloadCSV, download, downloadSVG, stamp } from '../research/ui.mjs';
import { toCSV } from '../core/export.mjs';
import { initSandbox } from './sandbox-ui.mjs';

mountChrome({ active: 'replay', mode: 'research' });
$('#tags').replaceChildren(h('span', { class: 'badge available' }, '可用 · V0.3'), researchBadge('研究狀態：探索性 · 未驗證'), h('span', { class: 'badge' }, RULES_VERSION), h('span', { class: 'badge' }, REPORT_VERSION));
$('#rules-box').replaceChildren(rulesPanel());

// ─── 狀態 ────────────────────────────────────────────────────────────
const S = { sources: [], arch: null, runs: [], sel: null, t: 0, dur: 0, playing: false, speed: 1, raf: 0, last: 0, cursors: [], view: null, videos: new Map(), videoDur: null, tz: 'Asia/Taipei', blobUrl: null, catalog: null, verify: new Map() };
const say = (msg, err = false) => { const el = $('#status'); el.textContent = msg; el.classList.toggle('err', err); };
const cur = () => S.runs.find(r => r.id === S.sel) ?? null;
const isDemo = () => S.sources.length > 0 && S.sources.every(s => s.demo);
const prefix = () => (!S.runs.length || S.runs.every(r => r.run.synthetic) ? 'SYNTHETIC_' : S.runs.some(r => r.run.synthetic) ? 'MIXED_' : 'REAL_');
const VIDEO_MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' };
const mimeOf = path => VIDEO_MIME[path.split('.').pop().toLowerCase()] ?? 'video/mp4';
const fsize = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1024).toFixed(0) + ' KB');


// ─── 本機真實範例（data-private/；只在本機伺服器以 --private 啟動時存在）──────────
const catLabel = c => c?.label ?? (c?.tags?.length ? `${c.tags[0]}（建議）` : '未分類');
function shaState(c) { const files = c.data_files; return { ok: files.filter(f => S.verify.get(f.path)?.ok).length, bad: files.filter(f => S.verify.get(f.path) && !S.verify.get(f.path).ok).length, total: files.length }; }
function decorate(r) {
  const c = S.catalog?.measurements.find(x => x.dir === r.m.dir && S.sources.some(s => s.catalog_id === x.id)) ?? null;
  r.cat = c; r.run.catalog = c ? { id: c.id, label: c.assigned_label, tags: c.suggested_tags, status: c.status, status_reasons: c.status_reasons, date_check: c.date_check.status, sha: shaState(c) } : null;
}
function catBadges(r) {
  const c = r?.cat; if (!c) return [];
  const sha = shaState(c), out = [];
  if (c.assigned_label) out.push(h('span', { class: 'badge user', title: '人工指定的標籤' }, c.assigned_label));
  for (const t of c.suggested_tags) out.push(h('span', { class: 'badge', title: '由 V0.1 規則結果機械推得，未經人工確認' }, `建議：${t}`));
  out.push(h('span', { class: `badge ${c.status === 'ok' ? '' : 'research'}`, title: c.status_reasons.join('；') }, STATUS_ZH[c.status] ?? c.status));
  out.push(h('span', { class: `badge ${sha.bad ? 'sha-bad' : 'sha-ok'}`, role: sha.bad ? 'alert' : null }, sha.bad ? `SHA-256 不一致 ${sha.bad} 個` : `SHA-256 核對：${sha.ok}/${sha.total} 一致`));
  return out;
}
const PRIV = p => new URL('../__private__/' + p, import.meta.url);
async function sha256Of(buf) {
  if (globalThis.crypto?.subtle) { try { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join(''); } catch { /* 非安全環境時退回純 JS */ } }
  return sha256Hex(new Uint8Array(buf));
}
async function fetchVerified(f) {
  const res = await fetch(PRIV(f.stored_path), { cache: 'no-store' }); if (!res.ok) throw new Error(`HTTP ${res.status}（${f.path}）`);
  const buf = await res.arrayBuffer(), actual = await sha256Of(buf), ok = actual === f.sha256;
  S.verify.set(f.path, { ok, expected: f.sha256, actual, bytes: buf.byteLength });
  if (!ok) throw new Error(`SHA-256 與索引不一致，已拒絕載入：${f.path}`);
  return buf;
}
function addRemoteSource(item) {
  if (S.sources.some(s => s.catalog_id === item.id)) return false;
  const have = new Set(S.sources.flatMap(s => s.entries.map(e => e.path)));
  const files = [...item.data_files, ...item.videos].filter(f => !have.has(f.path)), by = new Map(files.map(f => [f.path, f]));
  S.sources.push({ name: item.archive.name, demo: false, kind: 'remote', catalog_id: item.id, size: files.reduce((a, f) => a + f.bytes, 0), skipped: [], entries: files.map(f => ({ path: f.path, size: f.bytes, last_modified: null })),
    read: async p => new Uint8Array(await fetchVerified(by.get(p))), blob: async p => new Blob([await fetchVerified(by.get(p))], { type: mimeOf(p) }) });
  return true;
}
function renderReal() {
  const c = S.catalog, box = $('#real-box'); box.hidden = false;
  $('#real-note').textContent = `已偵測到本機私有資料索引（${c.measurements.length} 筆可匯入、${c.excluded.length} 筆無法匯入）。資料由本機伺服器唯讀提供，不上傳、不保存；載入時重新計算 SHA-256 並與索引比對。`;
  const sel = $('#real-select'); clear(sel);
  const groups = new Map();
  for (const m of c.measurements) { const g = { main: '主要範例', check_first: '先檢查資料品質，再決定是否納入', extra: '額外測試資料' }[m.category] ?? '其他'; if (!groups.has(g)) groups.set(g, h('optgroup', { label: g })); groups.get(g).append(h('option', { value: m.id }, `${m.date ?? '日期不明'} ${m.measured_at ?? ''} · ${catLabel({ label: m.assigned_label, tags: m.suggested_tags })} · ${m.kind === 'SYNTHETIC' ? 'SYNTHETIC' : 'REAL'} · ${STATUS_ZH[m.status]}`)); }
  for (const g of groups.values()) sel.append(g);
  const pr = $('#real-problems'); clear(pr);
  if (c.excluded.length || c.problems.length) pr.append(h('div', { class: 'notice warn', role: 'note' }, h('strong', {}, '無法匯入／被略過：'), h('ul', { class: 'plain' }, c.problems.slice(0, 30).map(p => h('li', {}, `${p.input}：${p.reason}`)))));
}
async function detectCatalog(quiet = false) {
  try {
    const res = await fetch(PRIV('replay-catalog.json'), { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const c = await res.json(); if (c.schema !== 'liftsync-replay-catalog-v1') throw new Error('索引格式不符');
    S.catalog = c; renderReal(); if (!quiet) say(`偵測到本機真實範例索引：${c.measurements.length} 筆。`);
  } catch (e) { if (!quiet) say(`沒有偵測到本機真實範例（${e.message}）。請先執行 node scripts/import-real-data.mjs --input <ZIP>，再用 node scripts/serve.mjs --root app --private data-private 啟動。`, true); }
}
async function loadReal(ids) {
  const items = S.catalog.measurements.filter(m => ids.includes(m.id)); if (!items.length) return;
  say(`載入 ${items.length} 筆本機真實範例並核對 SHA-256…`);
  try {
    for (const it of items) addRemoteSource(it);
    await analyze();
    const first = S.runs.find(r => r.cat && r.cat.id === items[0].id); if (first) selectRun(first.id);
    const bad = S.runs.filter(r => r.cat && shaState(r.cat).bad).length;
    say(`已載入 ${S.runs.filter(r => r.cat).length} 筆本機真實範例；SHA-256 核對${bad ? `：${bad} 筆不一致` : '全部一致'}。`, !!bad);
  } catch (e) { say(`載入失敗：${e.message}`, true); }
}
$('#real-detect').addEventListener('click', () => detectCatalog(false));
$('#real-load').addEventListener('click', () => { const v = $('#real-select').value; if (v) loadReal([v]); });
$('#real-load-all').addEventListener('click', () => loadReal(S.catalog.measurements.map(m => m.id)));
if (new URLSearchParams(location.search).get('real') === '1') detectCatalog(true);

// ─── 匯入 ────────────────────────────────────────────────────────────
async function addSource(file, { demo = false } = {}) {
  const name = file.name;
  if (/\.zip$/i.test(name)) {
    const z = await openZip(file);
    const map = new Map(z.entries.map(e => [`${name}/${e.path}`, e]));
    S.sources.push({ name, demo, kind: 'zip', size: file.size, skipped: z.skipped ?? [], entries: [...map.entries()].map(([path, e]) => ({ path, size: e.size, last_modified: null })), read: p => z.read(map.get(p)), blob: p => z.blob(map.get(p), mimeOf(p)) });
  } else {
    const path = file.webkitRelativePath || name;
    S.sources.push({ name, demo, kind: 'file', size: file.size, skipped: [], entries: [{ path, size: file.size, last_modified: file.lastModified ?? null }], read: async () => new Uint8Array(await file.arrayBuffer()), blob: async () => file });
  }
}
async function importFiles(files) {
  if (!files.length) return;
  say(`讀取 ${files.length} 個檔案…`);
  try { for (const f of files) await addSource(f); await analyze(); }
  catch (e) { say(`匯入失敗：${e instanceof ZipError ? e.message : String(e.message ?? e)}`, true); }
}
async function analyze() {
  const entries = S.sources.flatMap(s => s.entries);
  const owner = new Map(S.sources.flatMap(s => s.entries.map(e => [e.path, s])));
  const prev = new Map(S.runs.map(r => [r.m.key, r.opts])), prevKey = cur()?.m.key ?? null;
  const arch = await analyzeArchive({ entries, read: p => owner.get(p).read(p), zipName: S.sources.map(s => s.name).join(', '), tz: S.tz });
  S.arch = arch; S.owner = owner;
  S.runs = arch.measurements.map(m => { const opts = prev.get(m.key) ?? { templateStartS: 0, roleMap: suggestRoleMap(m.annotation_matches?.[0]?.labels) }; return { id: m.id, m, opts, run: evaluateRun(m, opts) }; });
  S.runs.forEach(r => { r.series = viewSeries(r.m, r.run); decorate(r); });
  renderArchive();
  const hasRuns = S.runs.length > 0;
  for (const id of ['replay-section', 'settings-section', 'figures-section', 'table-section', 'evidence-section', 'sandbox-section']) $('#' + id).hidden = !hasRuns;
  if (!hasRuns) { say(arch.errors.length ? `沒有可解析的 EMG／IMU 資料；${arch.errors.length} 個檔案無法解析（見下方列表）。` : '沒有找到可解析的 EMG／IMU 資料。', true); return; }
  say(`找到 ${S.runs.length} 次測量、${new Set(S.runs.map(r => r.run.date)).size} 個日期。${arch.errors.length ? `${arch.errors.length} 個檔案無法解析。` : ''}`);
  renderTables(); renderSelectors();
  const keep = prevKey ? S.runs.find(r => r.m.key === prevKey)?.id ?? null : null;
  selectRun(keep ?? firstRunOfFirstDate());
}
const firstRunOfFirstDate = () => [...S.runs].sort((a, b) => String(a.run.date).localeCompare(String(b.run.date)) || a.id.localeCompare(b.id))[0].id;

function renderArchive() {
  const a = S.arch; const box = $('#archive-summary'); clear(box);
  const roleCount = role => S.runs.filter(r => r.m.files[role]).length;
  const videosAll = S.sources.flatMap(s => s.entries).filter(e => classifyName(e.path) === 'video');
  box.append(h('div', { class: 'archive-grid' },
    ...[['EMG 原始資料', roleCount('emg') + S.runs.filter(r => r.m.files.session?.data_rows && !r.m.files.emg).length], ['IMU 原始資料', roleCount('imu')], ['Session JSON', roleCount('session')], ['integrated 彙總', roleCount('integrated')], ['metadata', roleCount('metadata')], ['LED events', roleCount('events')], ['標註專案', a.annotations.length], ['影片檔', videosAll.length]]
      .map(([k, v]) => h('div', { class: 'card-lite' }, h('h4', {}, k), h('span', {}, v ? `${v} 個` : '未找到')))));
  if (S.sources.some(s => s.skipped.length)) box.append(h('div', { class: 'notice warn', role: 'note' }, `ZIP 內有條目被略過（加密、ZIP64、不安全路徑等）：${S.sources.flatMap(s => s.skipped.map(x => x.reason ?? x.path)).slice(0, 5).join('；')}`));
  if (a.errors.length) box.append(h('div', { class: 'notice danger', role: 'alert' }, h('strong', {}, '無法解析的檔案：'), h('ul', { class: 'plain' }, a.errors.slice(0, 20).map(e => h('li', {}, h('code', {}, e.path), '：', e.message)))));
  if (a.notes.length) box.append(h('ul', { class: 'plain faint' }, a.notes.map(n => h('li', {}, n))));
  if (a.unmatched_videos.length) box.append(h('p', { class: 'faint' }, `有 ${a.unmatched_videos.length} 個影片無法自動對應到測量（可在回放區手動選擇）。`));
}

// ─── 選取 ────────────────────────────────────────────────────────────
function renderSelectors() {
  const dates = [...new Set(S.runs.map(r => r.run.date ?? '（日期不明）'))].sort();
  const ds = $('#date-select'); clear(ds);
  for (const d of dates) ds.append(h('option', { value: d }, `${d}（${S.runs.filter(r => (r.run.date ?? '（日期不明）') === d).length} 次）`));
}
function renderRunSelect(date) {
  const rs = $('#run-select'); clear(rs);
  for (const r of S.runs.filter(x => (x.run.date ?? '（日期不明）') === date).sort((a, b) => (a.run.measured_at ?? '~').localeCompare(b.run.measured_at ?? '~'))) rs.append(h('option', { value: r.id }, r.cat ? `${r.run.measured_at ?? '—'} · ${catLabel(r.run.catalog)} · REAL · ${STATUS_ZH[r.cat.status] ?? ''}` : `${r.run.name}${r.run.synthetic ? '（合成）' : ''}${r.run.measured_at ? ' · ' + r.run.measured_at : ''}`));
}
$('#date-select').addEventListener('change', e => { renderRunSelect(e.target.value); selectRun($('#run-select').value); });
$('#run-select').addEventListener('change', e => selectRun(e.target.value));

function selectRun(id) {
  pause(); S.sel = id; const r = cur(); if (!r) return;
  const date = r.run.date ?? '（日期不明）';
  $('#date-select').value = date; renderRunSelect(date); $('#run-select').value = id;
  S.dur = Math.max(1, runDuration(r.series, r.run)); S.t = 0;
  renderRun(); renderTables(); setT(0);
}
function reevaluate(opts) { // 設定變更 → 重新評估目前測量（保留目前時間）
  const r = cur(); if (!r) return; const t = S.t;
  r.opts = { ...r.opts, ...opts }; r.run = evaluateRun(r.m, r.opts); r.series = viewSeries(r.m, r.run); decorate(r);
  S.dur = Math.max(1, runDuration(r.series, r.run)); renderRun(); renderTables(); setT(Math.min(t, S.dur));
}

// ─── 畫面（依目前測量）────────────────────────────────────────────────
let gauge = null; const live = {};
function renderRun() {
  const { run, m } = cur();
  $('#run-badges').replaceChildren(h('span', { class: 'badge' }, `EMG：${validityText(run.validity.emg)}`), h('span', { class: 'badge' }, `IMU：${validityText(run.validity.imu)}`), kindBadge(run),
    h('span', { class: 'badge' }, `分段：${run.segmentation.source ? SEGMENT_SOURCE_ZH[run.segmentation.source].split('（')[0] : '無'}`),
    ...catBadges(cur()));
  $('#scrub').max = String(S.dur.toFixed(2));
  // 左：姿態
  gauge = poseGauge(); $('#gauge').replaceChildren(gauge.root);
  const info = $('#pose-info'); clear(info);
  const base = run.result.imu.baseline;
  const kv = (k, id, wide) => { const dt = h('dt', { class: wide ? 'wide' : null }, k); const dd = h('dd', { id, class: wide ? 'wide' : null }, '—'); info.append(dt, dd); live[id] = dd; };
  kv('Roll baseline', 'pi-base'); kv('Roll（原始）', 'pi-roll'); kv('Pitch（只顯示）', 'pi-pitch'); kv('IMU 狀態', 'pi-state', true);
  live['pi-base'].textContent = base?.status === 'ok' ? `${num(base.value)}°（n=${base.n}）` : '無法計算';
  // 右：即時
  const lv = $('#live-panel'); clear(lv);
  const row = (k, id, wide) => { lv.append(h('dt', { class: wide ? 'wide' : null }, k), h('dd', { id, class: wide ? 'wide' : null }, '—')); live[id] = lv.lastChild; };
  row('資料時間 t', 'lv-t'); row('階段', 'lv-phase'); row('EMG RMS（ADC counts）', 'lv-rms'); row('Δroll（°）', 'lv-delta'); row('本次 active_median', 'lv-am'); row('本次 rest_P95', 'lv-p95'); row('active/rest', 'lv-ratio'); row('EMG 判定', 'lv-emg', true); row('IMU 判定', 'lv-imu', true); row('最終狀態', 'lv-final', true);
  renderCharts(); renderAlerts(); renderStrokeStrip(); renderSettings(); renderFigures(); renderVideoPane();
  $('#validity').replaceChildren(validityPanel(run), ...[rawIndexPanel(cur().cat, S.verify)].filter(Boolean));
  renderEvidence();
  renderSandbox();
}
function renderSandbox() { if (!S.sandbox) S.sandbox = initSandbox($('#sb-host'), { getRuns: () => S.runs, getCurrentId: () => S.sel, fname, say }); else S.sandbox.render(); }
function chartWidth(id) { return Math.max(320, $(id).clientWidth || 640); }
function renderCharts() {
  const { run, series } = cur();
  const draw = () => {
    S.cursors = [];
    for (const [fig, mk, host] of [['#roll-chart', rollChart, '#roll-cap'], ['#rms-chart', rmsChart, '#rms-cap']]) {
      const { root } = mk(run, series, { width: chartWidth(fig), height: 210, xMax: S.dur });
      const cur_ = addCursor(root); S.cursors.push(cur_); attachScrub(root, cur_);
      $(fig).replaceChildren(root);
    }
    $('#roll-cap').textContent = captionRoll(run); $('#rms-cap').textContent = captionRms(run);
    S.cursors.forEach(c => c.setT(S.t));
  };
  draw();
  if (!renderCharts.obs) { renderCharts.obs = true; onWidth($('#roll-fig'), () => { if (cur()) { const t = S.t; renderCharts(); S.cursors.forEach(c => c.setT(t)); } }); }
  $('#stage-legend').replaceChildren(...legend(['■ 動作區段', COLORS.action], ['■ 休息區段', COLORS.rest], ['■ baseline 視窗', COLORS.baseline], ['■ 觸發超標', COLORS.danger], ['■ 短暫尖峰（不觸發）', COLORS.warn], ['■ 資料中斷', COLORS.muted], ['┃ 播放位置', '#ffffff']));
}
const legend = (...items) => items.map(([t, c]) => { const s = h('span', {}, t); s.style.color = c; return s; });
const captionRoll = run => run.result.imu.baseline?.status === 'ok'
  ? `Δroll = roll − baseline（${num(run.result.imu.baseline.value)}°）。觸發 ${run.result.counts.imu_alerts} 次、短暫尖峰 ${run.result.imu.transient_count ?? 0} 次、資料中斷 ${run.result.imu.gaps?.length ?? 0} 處。`
  : `無 Roll baseline（${run.result.imu.baseline?.reason_zh ?? run.validity.imu.reasons[0]?.zh ?? '沒有 IMU 資料'}）；IMU 判斷為資料不足。`;
const captionRms = run => run.validity.emg.usable ? `RMS（ADC counts）。EMG 提醒 ${run.result.counts.emg_weak_strokes} 次、明顯差異 ${run.result.counts.emg_clear_strokes} 次、資料不足 ${run.result.counts.emg_insufficient_strokes} 次。` : `EMG 不可用於規則 2：${run.validity.emg.reasons.map(r => r.zh).join('；')}`;

function attachScrub(root, cursor) {
  let drag = false, wasPlaying = false;
  const toT = ev => { const rc = root.getBoundingClientRect(); const px = ((ev.clientX - rc.left) / rc.width) * cursor.geometry.w; const G = cursor.geometry; return clamp(G.xmin + ((px - G.l) / G.iw) * (G.xmax - G.xmin), 0, S.dur); };
  root.addEventListener('pointerdown', ev => { drag = true; wasPlaying = S.playing; if (wasPlaying) pause(); root.setPointerCapture?.(ev.pointerId); setT(toT(ev)); });
  root.addEventListener('pointermove', ev => { if (drag) setT(toT(ev)); });
  const end = ev => { if (!drag) return; drag = false; root.releasePointerCapture?.(ev.pointerId); if (wasPlaying) play(); };
  root.addEventListener('pointerup', end); root.addEventListener('pointercancel', end);
}

function renderAlerts() {
  const { run } = cur(); const ul = $('#alert-list'); clear(ul);
  const al = alertList(run);
  if (!al.length) ul.append(h('li', { class: 'none' }, run.analysable.imu || run.analysable.emg ? '沒有觸發的警示。（不代表姿勢正確；資料不足的區段另列於逐次表。）' : '沒有可用資料，無法判斷警示。'));
  for (const a of al) ul.append(h('li', { class: a.kind, 'data-alert': a.id }, h('button', { type: 'button', 'data-jump': a.t, onclick: () => jumpTo(Math.max(0, a.t - JUMP_LEAD_S)) },
    h('strong', {}, a.name), h('span', { class: 't' }, `${a.t.toFixed(2)}–${a.t_end.toFixed(2)} s${a.stroke ? ` · 第 ${a.stroke} 次` : ''}`), h('span', { class: 'faint small' }, a.detail_zh))));
  const insuf = run.result.strokes.filter(s => s.final === 'insufficient');
  if (insuf.length) ul.append(h('li', { class: 'none' }, `資料不足：第 ${insuf.map(s => s.index).join('、')} 次（不判為正常；原因見下方逐次表）。`));
}
function renderStrokeStrip() {
  const { run } = cur(); const box = $('#stroke-strip'); clear(box);
  for (const s of run.result.strokes) box.append(h('button', { class: 'btn', type: 'button', 'data-stroke-btn': s.index, onclick: () => jumpTo(s.action.start) }, statusChip(s.final, `第 ${s.index} 次`)));
  if (!run.result.strokes.length) box.append(h('span', { class: 'faint' }, '沒有可用的動作分段。'));
}
function renderFigures() {
  const { run, series } = cur();
  const w = () => Math.max(420, $('#fig1').clientWidth - 24 || 800);
  const f1 = rollChart(run, series, { width: w(), height: 280, xMax: S.dur }).root, f2 = rmsChart(run, series, { width: w(), height: 280, xMax: S.dur }).root, f3 = combinedFigure(run, { width: w() });
  $('#fig1-chart').replaceChildren(f1); $('#fig2-chart').replaceChildren(f2); $('#fig3-chart').replaceChildren(f3);
  $('#fig1-cap').textContent = '圖 1　' + captionRoll(run) + '　虛線 ±20° 為提醒門檻；紅色底為觸發區間。';
  $('#fig2-cap').textContent = '圖 2　' + captionRms(run) + '　白線＝各次 active_median；虛線＝各次 rest_P95（綠＝高於、黃＝未高於）。';
  $('#fig3-cap').textContent = '圖 3　逐次綜合警示：EMG active_median 與 rest_P95、比值，IMU 最大 |Δroll| 與超標時間，及最終狀態。「？」＝資料不足，不代表正常。';
  const nm = `${prefix()}replay_${run.date ?? 'undated'}_${run.id}`;
  $('#fig1-dl').onclick = () => downloadSVG(`${nm}_fig1_roll.svg`, f1); $('#fig2-dl').onclick = () => downloadSVG(`${nm}_fig2_rms.svg`, f2); $('#fig3-dl').onclick = () => downloadSVG(`${nm}_fig3_combined.svg`, f3);
  $('#stroke-table-box').replaceChildren(strokeTable(run, { onJump: t => { jumpTo(t); $('#replay-section').scrollIntoView({ block: 'start' }); } }));
}
function renderTables() {
  const runs = S.runs.map(r => r.run);
  $('#runs-table-box').replaceChildren(runsTable(runs, S.sel, { onSelect: id => { selectRun(id); $('#replay-section').scrollIntoView({ block: 'start' }); } }));
  const ds = dateSummary(runs);
  $('#date-summary-box').replaceChildren(h('div', { class: 'table-wrap' }, h('table', { id: 'date-table', class: 'compact' }, h('caption', {}, '各日期彙總（所有日期使用同一套 V0.1 規則與參數）'),
    h('thead', {}, h('tr', {}, ...['日期', '測量數', '動作次數', 'IMU 警示次數', 'EMG 提醒次數', '未觸發', 'IMU 提醒', 'EMG 提醒', '雙項', '資料不足'].map(t => h('th', { scope: 'col' }, t)))),
    h('tbody', {}, ds.map(d => h('tr', {}, h('th', { scope: 'row' }, d.date), ...[d.runs, d.strokes, d.imu_alerts, d.emg_weak_strokes, d.final_none, d.final_imu_alert, d.final_emg_weak, d.final_both, d.final_insufficient].map(v => h('td', { class: 'num' }, String(v)))))))));
}
function renderEvidence() {
  const ev = researchEvidence(S.runs.map(r => r.run)); const box = $('#evidence'); clear(box); box.className = 'evidence';
  box.append(
    h('h3', {}, 'Q1　EMG 能否區分動作與休息？'), h('p', {}, `可評估 ${ev.q1.strokes_evaluable}/${ev.q1.strokes_total} 次：明顯差異 ${ev.q1.clear} 次、不明顯 ${ev.q1.weak} 次；active/rest 比值中位數 ${num(ev.q1.ratio_median)}（範圍 ${num(ev.q1.ratio_min)}–${num(ev.q1.ratio_max)}）。`),
    h('h3', {}, 'Q2　IMU 能否穩定捕捉動作時的角度變化？'), h('p', {}, `可分析 ${ev.q2.runs_analysable}/${ev.q2.runs_total} 次；動作內最大 |Δroll| 中位數 ${num(ev.q2.max_abs_delta_median)}°、P95 ${num(ev.q2.max_abs_delta_p95)}°、最大 ${num(ev.q2.max_abs_delta_max)}°；資料中斷 ${ev.q2.gaps} 處、時間倒退 ${ev.q2.time_resets} 處。`),
    h('h3', {}, `Q3　Roll ±${SPEC_PARAMS.roll_threshold_deg}° 觸發的時間點（${ev.q3.alerts.length} 個）`), ev.q3.alerts.length ? h('ul', { class: 'plain' }, ev.q3.alerts.map(a => h('li', {}, `${a.date ?? '？'} ${a.run}：${a.t.toFixed(2)}–${a.t_end.toFixed(2)} s（第 ${a.stroke ?? '—'} 次）— ${a.detail}`))) : h('p', {}, '沒有觸發。'),
    h('h3', {}, 'Q4　警示是否與影片中的實際動作相符？'), h('p', {}, ev.q4.note, `（影片 ${ev.q4.videos_found} 個；有人工標籤的測量 ${ev.q4.runs_with_labels} 次。）`),
    ev.q4.clips.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'compact' }, h('caption', {}, '警示 vs 人工標籤'), h('thead', {}, h('tr', {}, ...['測量', 'clip', '時間 s', '人工標籤', '該段有 IMU 警示'].map(t => h('th', { scope: 'col' }, t)))), h('tbody', {}, ev.q4.clips.map(c => h('tr', {}, h('td', {}, c.run), h('td', {}, c.clip_id), h('td', { class: 'num' }, `${c.start.toFixed(1)}–${c.end.toFixed(1)}`), h('td', {}, `${c.label ?? '—'}（${c.quality ?? '—'}）`), h('td', {}, c.alert_overlap ? '是' : '否')))))) : null,
    h('h3', {}, 'Q5　EMG＋IMU 是否比單一感測器提供更多資訊？'), h('p', {}, `兩通道皆可評估 ${ev.q5.strokes_both_sensors} 次：僅 IMU 觸發 ${ev.q5.only_imu_flagged}、僅 EMG 觸發 ${ev.q5.only_emg_flagged}、兩者皆觸發 ${ev.q5.both_flagged}、皆未觸發 ${ev.q5.none}。${ev.q5.note}`));
}

// ─── 設定 ────────────────────────────────────────────────────────────
function renderSettings() {
  const { run, m, opts } = cur();
  const sel = $('#seg-source'); clear(sel);
  sel.append(h('option', { value: '' }, '自動（優先順序：標註 > 人工 > 標記 > 模板）'));
  for (const c of run.segmentation.candidates ?? []) sel.append(h('option', { value: c.id }, `${c.zh}（${c.n_actions} 次動作）`));
  sel.value = opts.prefer ?? ''; sel.onchange = () => reevaluate({ prefer: sel.value || null });
  const tpl = $('#tpl-start'); tpl.value = String(opts.templateStartS ?? 0); tpl.onchange = () => { const v = Number(tpl.value); if (Number.isFinite(v)) reevaluate({ templateStartS: v }); };
  const off = $('#imu-offset'); off.value = String(run.axis.imu_offset_s ?? 0); off.disabled = !(m.series.roll && m.series.rms) && !m.series.roll; off.onchange = () => { const v = Number(off.value); if (Number.isFinite(v)) reevaluate({ imuOffsetS: v }); };
  const dov = $('#date-override'); dov.value = opts.dateOverride ?? '';
  dov.onchange = () => { const v = dov.value.trim(); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) { dov.setCustomValidity('格式需為 YYYY-MM-DD'); say('日期覆寫格式需為 YYYY-MM-DD（例：2026-12-01），未套用。', true); return; } dov.setCustomValidity(''); reevaluate({ dateOverride: v || null }); renderSelectors(); selectRun(S.sel); };
  // 標註 label → role
  const rm = $('#role-map'); clear(rm);
  const ann = m.annotation_matches?.[0];
  if (ann?.labels?.length) {
    const used = new Set(ann.clips.map(c => c.label));
    const rows = ann.labels.map(l => { const s = h('select', { 'aria-label': `標籤「${l}」的用途`, 'data-label': l }, h('option', { value: '' }, '未對應'), ...['action', 'rest', 'still', 'quality', 'ignore'].map(r => h('option', { value: r }, ROLE_ZH[r])));
      s.value = opts.roleMap?.[l] ?? ''; s.onchange = () => reevaluate({ roleMap: { ...(cur().opts.roleMap ?? {}), [l]: s.value || null } }); return h('tr', {}, h('th', { scope: 'row' }, l, used.has(l) ? '' : h('span', { class: 'faint' }, '（未使用）')), h('td', {}, s.parentNode ? s : s)); });
    rm.append(h('h3', {}, '標註標籤的用途'), h('p', { class: 'faint small' }, '標註專案的標籤是人工對照影片所下的標籤。預設的「可接受／軀幹擺動偏差／其他偏差」是姿勢品質標籤，不是動作或休息，不用來分段（只用於與警示比對）。請依你的標註定義指定「動作」「休息」「靜止」。'),
      h('div', { class: 'table-wrap' }, h('table', { class: 'compact role-table' }, h('caption', {}, '標籤 → 用途'), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '標籤'), h('th', { scope: 'col' }, '用途'))), h('tbody', {}, rows))));
  }
  // 檔案重新指派
  const pb = $('#pair-box'); clear(pb);
  const pool = S.arch.pool.filter(x => x.role === 'emg' || x.role === 'imu' || x.role === 'session');
  if (pool.length && m.origin !== 'annotation_project') {
    const emgOpts = pool.filter(x => x.dataset?.channels.emg), imuOpts = pool.filter(x => x.dataset?.channels.imu);
    const mk = (id, label, list, cur_) => { const s = h('select', { id }, h('option', { value: '' }, '（不使用）'), ...list.map(x => h('option', { value: x.path }, `${x.path.split('/').slice(-2).join('/')}（${x.dataset.format.id}）`))); s.value = cur_ ?? ''; return h('div', { class: 'field' }, h('label', { for: id }, label), s); };
    const eSel = mk('pick-emg', 'EMG 檔案', emgOpts, m.files.emg?.path ?? m.files.session?.path), iSel = mk('pick-imu', 'IMU 檔案', imuOpts, m.files.imu?.path ?? (m.files.session && m.series.roll ? m.files.session.path : null));
    const apply = h('button', { class: 'btn', type: 'button', id: 'pair-apply', onclick: () => repair($('#pick-emg').value, $('#pick-imu').value) }, '重新指派檔案');
    pb.append(h('h3', {}, 'EMG／IMU 檔案配對'), m.inferred_pairing ? h('p', { class: 'notice warn' }, 'EMG 與 IMU 是依「同資料夾各只有一組」推測配對（檔名不同）。請確認，或在此重新指派。') : null, h('div', { class: 'controls' }, eSel, iSel), apply);
  }
}
function repair(emgPath, imuPath) {
  const r = cur(); const a = {};
  const find = p => S.arch.pool.find(x => x.path === p);
  const ev = r.m.files;
  const assign = { emg: null, imu: null, session: null, events: ev.events?.path ?? null, metadata: ev.metadata?.path ?? null, integrated: ev.integrated?.path ?? null, markers: (ev.markers ?? []).map(x => x.path) };
  for (const [slot, p] of [['emg', emgPath], ['imu', imuPath]]) { if (!p) continue; const it = find(p); if (it?.role === 'session') assign.session = p; else assign[slot] = p; }
  const m2 = rebuildMeasurement(S.arch, r.m, assign, { zipName: '', tz: S.tz, imuOffsetS: r.opts.imuOffsetS });
  r.m = m2; r.run = evaluateRun(m2, r.opts); r.series = viewSeries(m2, r.run); S.dur = Math.max(1, runDuration(r.series, r.run));
  renderRun(); renderTables(); setT(0); say('已重新指派檔案並重新評估。');
}

// ─── 播放 ────────────────────────────────────────────────────────────
function setT(t, { fromVideo = false } = {}) {
  const r = cur(); if (!r) return; S.t = clamp(t, 0, S.dur);
  S.cursors.forEach(c => c.setT(S.t));
  $('#scrub').value = String(S.t); $('#scrub').setAttribute('aria-valuetext', `${S.t.toFixed(2)} 秒`);
  $('#time-readout').textContent = `${S.t.toFixed(2)} / ${S.dur.toFixed(2)} s`;
  const L = liveAt(r.run, r.series, S.t);
  const set = (id, v) => { if (live[id] && live[id].textContent !== v) live[id].textContent = v; };
  set('lv-t', `${S.t.toFixed(2)} s`); set('lv-phase', L.phase.zh); set('lv-rms', num(L.rms)); set('lv-delta', L.delta === null ? '—' : `${L.delta >= 0 ? '+' : '−'}${Math.abs(L.delta).toFixed(1)}`);
  set('lv-am', num(L.stroke?.active_median)); set('lv-p95', num(L.stroke?.rest_p95)); set('lv-ratio', L.stroke?.ratio == null ? '—' : num(L.stroke.ratio, 2));
  set('lv-emg', L.stroke ? { clear: '偵測到明顯動作／休息訊號差異', weak: 'EMG 活動差異不明顯', insufficient: '資料不足' }[L.stroke.emg] : '（不在動作區段內）');
  set('lv-imu', L.imu_state.zh); set('lv-final', L.stroke ? L.stroke.final_zh : '—');
  set('pi-roll', L.roll === null ? '—' : `${L.roll.toFixed(1)}°`); set('pi-pitch', L.pitch === null ? '—' : `${L.pitch.toFixed(1)}°`); set('pi-state', L.imu_state.zh);
  gauge?.set(L.delta);
  live['lv-imu'].dataset.state = L.imu_state.code; live['lv-final'].dataset.final = L.stroke?.final ?? '';
  for (const b of document.querySelectorAll('[data-stroke-btn]')) b.setAttribute('aria-current', String(L.stroke?.index === Number(b.dataset.strokeBtn)));
  for (const b of document.querySelectorAll('#alert-list [data-jump]')) { const a = Number(b.dataset.jump); b.setAttribute('aria-current', String(S.t >= a - 0.3 && S.t <= a + 0.3 + 1.5 && L.in_episode !== null)); }
  if (!fromVideo) driveVideo();
}
function play() {
  if (!cur() || S.playing) return; if (S.t >= S.dur - 0.01) setT(0);
  S.playing = true; S.last = performance.now(); $('#btn-play').textContent = '⏸ 暫停'; $('#btn-play').setAttribute('aria-pressed', 'true');
  driveVideo(true); S.raf = requestAnimationFrame(tick);
}
function pause() { S.playing = false; cancelAnimationFrame(S.raf); const b = $('#btn-play'); b.textContent = '▶ 播放'; b.setAttribute('aria-pressed', 'false'); $('#video').pause(); }
function tick(ts) {
  if (!S.playing) return; const dt = ((ts - S.last) / 1000) * S.speed; S.last = ts; const t = S.t + dt;
  if (t >= S.dur) { setT(S.dur); pause(); return; }
  setT(t); S.raf = requestAnimationFrame(tick);
}
const jumpTo = t => { setT(t); };
$('#btn-play').addEventListener('click', () => (S.playing ? pause() : play()));
$('#speed').addEventListener('change', e => { S.speed = Number(e.target.value); $('#video').playbackRate = S.speed; });
$('#scrub').addEventListener('input', e => { S.last = performance.now(); setT(Number(e.target.value)); });
$('#btn-next-alert').addEventListener('click', () => { const r = cur(); const t = r && stepAlert(alertList(r.run), S.t, 1); if (t !== null && t !== undefined) jumpTo(t); });
$('#btn-prev-alert').addEventListener('click', () => { const r = cur(); const t = r && stepAlert(alertList(r.run), S.t, -1); if (t !== null && t !== undefined) jumpTo(t); });
document.addEventListener('keydown', e => {
  if (!cur() || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input,select,textarea,button,summary,a,video,[contenteditable]')) return;
  const k = e.key; let used = true;
  if (k === ' ') (S.playing ? pause() : play());
  else if (k === 'ArrowLeft') setT(S.t - (e.shiftKey ? 0.1 : 1)); else if (k === 'ArrowRight') setT(S.t + (e.shiftKey ? 0.1 : 1));
  else if (k === 'Home') setT(0); else if (k === 'End') setT(S.dur);
  else if (k === ']') $('#btn-next-alert').click(); else if (k === '[') $('#btn-prev-alert').click(); else used = false;
  if (used) e.preventDefault();
});

// ─── 影片 ────────────────────────────────────────────────────────────
const vid = () => cur() && S.videos.get(cur().m.key);
function renderVideoPane() {
  const { m, run } = cur(); const pick = $('#video-pick'); clear(pick);
  pick.append(h('option', { value: '' }, '（不使用影片）'));
  const matched = new Set((m.videos ?? []).map(v => v.path));
  const all = S.sources.flatMap(s => s.entries).filter(e => classifyName(e.path) === 'video');
  for (const e of [...all.filter(e => matched.has(e.path)), ...all.filter(e => !matched.has(e.path))]) pick.append(h('option', { value: e.path }, `${e.path.split('/').slice(-2).join('/')}（${fsize(e.size ?? 0)}）${matched.has(e.path) ? ' · 可能對應' : ''}`));
  const v = vid(); if (v?.sourcePath) pick.value = v.sourcePath;
  const hint = $('#led-hint'); const led = m.led && m.device_origin_ms !== null ? sync.ledSensorTimes(m.led, m.device_origin_ms) : null;
  hint.textContent = led?.ok ? `此測量的 LED 三閃（感測資料端）發生在資料時間 ${led.anchors.map(a => a.data_t.toFixed(2) + ' s').join('、')}。請在影片中找到對應閃光的時間再填入錨點。` : (m.led ? 'LED 事件無法換算到資料時間（缺少 device_ms 原點或事件不完整）。' : '此測量沒有 LED 事件檔。');
  if (led?.ok) $('#a1-data').value = led.anchors[0].data_t.toFixed(2);
  syncUI();
}
function syncUI() {
  const v = vid(); const st = $('#sync-status'); const msg = $('#video-msg'); const video = $('#video');
  if (!v) { st.className = 'sync-status none'; st.textContent = '影片同步：沒有載入影片。'; msg.hidden = false; msg.textContent = '尚未載入影片'; $('#offset-input').value = '0'; return; }
  const lab = sync.syncLabel(v.map); st.className = 'sync-status'; st.textContent = `影片同步：${lab.zh}。同步為人工設定，請在畫面上自行核對事件是否對得上。`;
  $('#offset-input').value = String(Number(v.map.offset.toFixed(3)));
  driveVideo();
}
function setMap(map) { const v = vid(); if (!v) return; v.map = map; syncUI(); }
async function loadVideoFromBlob(blob, name, sourcePath = null) {
  const r = cur(); const old = S.videos.get(r.m.key); if (old?.url) URL.revokeObjectURL(old.url);
  const url = URL.createObjectURL(blob);
  S.videos.set(r.m.key, { url, name, sourcePath, map: old?.map ?? sync.unsynced() });
  const video = $('#video'); video.src = url; $('#video-msg').textContent = '載入影片…';
  await new Promise(res => { video.onloadedmetadata = () => res(); video.onerror = () => res(); });
  if (!Number.isFinite(video.duration)) { say('此影片無法在瀏覽器播放（編碼不支援？）。可改用 H.264 MP4 或 WebM。', true); return; }
  S.videoDur = video.duration; say(`已載入影片 ${name}（${video.duration.toFixed(1)} s）；同步狀態：未同步，請設定偏移。`); syncUI();
}
$('#video-pick').addEventListener('change', async e => {
  const p = e.target.value; const r = cur(); if (!p) { const old = S.videos.get(r.m.key); if (old?.url) URL.revokeObjectURL(old.url); S.videos.delete(r.m.key); $('#video').removeAttribute('src'); $('#video').load(); syncUI(); return; }
  const owner = S.owner.get(p); say('取出影片…'); try { await loadVideoFromBlob(await owner.blob(p), p.split('/').pop(), p); } catch (err) { say(`影片讀取失敗：${err.message}`, true); }
});
$('#video-file').addEventListener('change', async e => { const f = e.target.files[0]; if (f) await loadVideoFromBlob(f, f.name); });
function driveVideo(starting = false) {
  const v = vid(); const video = $('#video'); const msg = $('#video-msg');
  if (!v || !video.src) return;
  const av = sync.videoAvailability(v.map, S.t, Number.isFinite(video.duration) ? video.duration : null);
  if (!av.available) { video.pause(); msg.hidden = false; msg.textContent = av.reason === 'before_video_start' ? '此時刻早於影片開頭（依目前偏移）' : '此時刻晚於影片結尾（依目前偏移）'; return; }
  msg.hidden = true;
  if (S.playing) { if (starting || video.paused) { video.playbackRate = S.speed; video.currentTime = av.video_t; video.play().catch(() => {}); } else if (sync.needsSeek(video.currentTime, av.video_t)) video.currentTime = av.video_t; }
  else { video.pause(); if (Math.abs(video.currentTime - av.video_t) > 0.02) video.currentTime = av.video_t; }
}
$('#offset-input').addEventListener('change', e => { const x = Number(e.target.value); if (!vid() || !Number.isFinite(x)) return; try { setMap(sync.manualOffset(x)); } catch (err) { say(err.message, true); } });
for (const b of document.querySelectorAll('[data-nudge]')) b.addEventListener('click', () => { const v = vid(); if (!v) return; try { setMap(sync.manualOffset(Number((v.map.offset + Number(b.dataset.nudge)).toFixed(3)))); } catch (err) { say(err.message, true); } });
$('#offset-reset').addEventListener('click', () => { if (vid()) setMap(sync.unsynced()); });
$('#anchor-now').addEventListener('click', () => { $('#a1-data').value = S.t.toFixed(2); const v = vid(); if (v && Number.isFinite($('#video').currentTime)) $('#a1-video').value = $('#video').currentTime.toFixed(2); });
$('#anchor-apply').addEventListener('click', () => {
  if (!vid()) { say('請先載入影片。', true); return; }
  const g = id => { const s = $(id).value.trim(); return s === '' ? null : Number(s); };
  const [a, v, b, w] = [g('#a1-data'), g('#a1-video'), g('#a2-data'), g('#a2-video')];
  try { if (a === null || v === null) throw new Error('請填入錨點 1 的資料時間與影片時間。'); setMap(b !== null && w !== null ? sync.fromTwoAnchors(a, v, b, w) : sync.fromAnchor(a, v)); say('已套用錨點（人工對齊，未驗證）。'); } catch (err) { say(err.message, true); }
});

// ─── 匯入事件與匯出 ───────────────────────────────────────────────────
$('#file-input').addEventListener('change', async e => { await importFiles([...e.target.files]); e.target.value = ''; });
const dz = $('#dropzone');
for (const ev of ['dragenter', 'dragover']) dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('over'); });
dz.addEventListener('drop', async e => { await importFiles([...(e.dataTransfer?.files ?? [])]); });
$('#tz-select').addEventListener('change', async e => { S.tz = e.target.value; if (S.sources.length) await analyze(); });
$('#clear-all').addEventListener('click', () => { pause(); for (const v of S.videos.values()) if (v.url) URL.revokeObjectURL(v.url); S.videos.clear(); S.verify.clear(); S.sources = []; S.runs = []; S.sel = null; S.arch = null; $('#video').removeAttribute('src'); clear($('#archive-summary'));
  for (const id of ['replay-section', 'settings-section', 'figures-section', 'table-section', 'evidence-section', 'sandbox-section']) $('#' + id).hidden = true; say('已清除全部資料與影片。'); });
$('#load-demo').addEventListener('click', async () => {
  say('載入合成示範…');
  try {
    const res = await fetch(new URL('../data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip', import.meta.url)); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob(); const f = new File([blob], 'SYNTHETIC_replay_demo_v0.2.zip', { type: 'application/zip' });
    S.sources = S.sources.filter(s => !s.demo); await addSource(f, { demo: true }); await analyze();
  } catch (e) { say(`載入示範失敗：${e.message}`, true); }
});
const fname = (n, ext) => `${prefix()}replay_${n}_${stamp()}.${ext}`;
const allRuns = () => S.runs.map(r => r.run);
$('#dl-runs').addEventListener('click', () => downloadCSV(fname('runs', 'csv'), RUN_HEADERS, allRuns().map(r => { const row = runRow(r); return RUN_HEADERS.map(k => row[k] ?? null); })));
$('#dl-strokes').addEventListener('click', () => downloadCSV(fname('strokes', 'csv'), STROKE_HEADERS, allRuns().flatMap(strokeRows).map(r => STROKE_HEADERS.map(k => r[k] ?? null))));
$('#dl-dates').addEventListener('click', () => { const ds = dateSummary(allRuns()); const H = ['date', 'runs', 'runs_imu_analysable', 'runs_emg_analysable', 'strokes', 'imu_alerts', 'emg_weak_strokes', 'emg_clear_strokes', 'final_none', 'final_imu_alert', 'final_emg_weak', 'final_both', 'final_insufficient']; downloadCSV(fname('date_summary', 'csv'), H, ds.map(d => H.map(k => d[k]))); });
$('#dl-json').addEventListener('click', () => download(fname('results', 'json'), 'application/json', JSON.stringify({ schema: 'liftsync-replay-results-v0.2', rules_version: RULES_VERSION, app_version: APP_VERSION, sources: S.sources.map(s => ({ name: s.name, kind: s.kind, bytes: s.size })), runs: runsForExport(allRuns()) }, null, 2)));
$('#dl-report').addEventListener('click', () => download(fname('quality_report', 'md'), 'text/markdown', qualityReportMarkdown(allRuns(), { generatedAt: new Date().toISOString(), archive: { name: S.sources.map(s => s.name).join(', '), sha256: '—' } })));

window.addEventListener('pagehide', () => { for (const v of S.videos.values()) if (v.url) URL.revokeObjectURL(v.url); });
