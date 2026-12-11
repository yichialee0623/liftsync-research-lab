// 訓練成果回放頁（V0.4）：把歷史實驗（真實或合成）放進與 LiftSync 原站「訓練成果」相同的三欄版面，並加上 Warning Rules V0.1。
// 重用：ZIP 解析、資料解析層、Warning Rules V0.1（replay/report.evaluateRun）、回放狀態、影片同步、charts-svg。這裡不做任何規則計算。
// 狀態只存在記憶體；不使用 IndexedDB／Web Storage；檔案與影片不上傳。
import { h, svg, $, clear } from '../core/dom.mjs';
import { mountChrome, researchBadge } from '../core/site.mjs';
import { sha256Hex } from '../research/sha256.mjs';
import { openZip, ZipError } from '../replay/zip.mjs';
import { analyzeArchive, classifyName } from '../replay/sources.mjs';
import { jumpTarget } from '../replay/playback.mjs';
import * as sync from '../replay/sync.mjs';
import { toDOM } from '../replay/charts-svg.mjs';
import * as R from './model.mjs';
import { resultsCharts } from './charts.mjs';
import { bodyFigure, orientationSymbol, cell, stateChip, f, signed } from './view.mjs';

mountChrome({ active: 'results', mode: 'research' });

const S = { sources: [], owner: new Map(), runs: [], sel: null, t: 0, playing: false, speed: 1, raf: 0, last: 0, cursors: [], videos: new Map(), catalog: null, tz: 'Asia/Taipei', verify: new Map(), token: 0 };
const say = (msg, err = false) => { const el = $('#rs-status'); el.textContent = msg; el.classList.toggle('err', err); };
const cur = () => S.runs.find(r => r.id === S.sel) ?? null;
const VIDEO_MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska' };
const mimeOf = p => VIDEO_MIME[p.split('.').pop().toLowerCase()] ?? 'video/mp4';
const fsize = n => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`);
const vid = () => $('#rs-video');

// ─── 固定畫面元件 ────────────────────────────────────────────────────
$('#rs-body').append(bodyFigure());
const orient = orientationSymbol(); $('#rs-orient-sym').append(orient.root);
const emgCells = { mav: cell('MAV', 'ADC'), adc: cell('平均 ADC'), ebase: cell('基準值'), diff: cell('基準差 Δ'), rmin: cell('原始最小值'), rmax: cell('原始最大值') };
$('#rs-emg-cells').append(...Object.values(emgCells).map(c => c.el));
const imuCells = { pitch: cell('Pitch', '°'), roll: cell('Roll', '°'), base: cell('Roll baseline', '°'), delta: cell('Δ Roll', '°（±20° 為門檻）') };
$('#rs-imu-cells').append(...Object.values(imuCells).map(c => c.el));
const fieldDefs = [['t', '資料時間 (s)'], ['pitch', 'Pitch (°)'], ['roll', 'Roll (°)'], ['ax', '加速度 X (g)'], ['ay', '加速度 Y (g)'], ['az', '加速度 Z (g)'], ['gx', '角速度 X (°/s)'], ['gy', '角速度 Y (°/s)'], ['gz', '角速度 Z (°/s)']];
const fieldCells = Object.fromEntries(fieldDefs.map(([k, l]) => [k, cell(l)]));
$('#rs-fields').append(...fieldDefs.map(([k]) => fieldCells[k].el));
$('#rs-demo').textContent = '載入合成示範（非人體資料）';

// ─── 匯入 ────────────────────────────────────────────────────────────
async function addSource(file, { demo = false, demoKind = null } = {}) {
  const name = file.name;
  if (/\.zip$/i.test(name)) {
    const z = await openZip(file);
    const map = new Map(z.entries.map(e => [`${name}/${e.path}`, e]));
    S.sources.push({ name, demo, demoKind, kind: 'zip', size: file.size, entries: [...map.entries()].map(([path, e]) => ({ path, size: e.size, last_modified: null })), read: p => z.read(map.get(p)), blob: p => z.blob(map.get(p), mimeOf(p)) });
  } else {
    const path = file.webkitRelativePath || name;
    S.sources.push({ name, demo, kind: 'file', size: file.size, entries: [{ path, size: file.size, last_modified: file.lastModified ?? null }], read: async () => new Uint8Array(await file.arrayBuffer()), blob: async () => file });
  }
}
async function importFiles(files) {
  if (!files.length) return;
  say(`讀取 ${files.length} 個檔案…`);
  try { for (const x of files) await addSource(x); await analyze(); } catch (e) { say(`匯入失敗：${e instanceof ZipError ? e.message : String(e.message ?? e)}`, true); }
}
const isModelOutput = p => /(^|\/)cnn_predictions\.json$/.test(p);
async function analyze() {
  const entries = S.sources.flatMap(s => s.entries);
  S.owner = new Map(S.sources.flatMap(s => s.entries.map(e => [e.path, s])));
  const prevKey = cur()?.m.key ?? null;
  const arch = await analyzeArchive({ entries, read: p => S.owner.get(p).read(p), zipName: S.sources.map(s => s.name).join(', '), tz: S.tz });
  S.arch = arch;
  S.runs = arch.measurements.map(m => R.prepareRun(m));
  renderArchive();
  const bad = arch.errors.filter(e => !isModelOutput(e.path));
  $('#rs-app').hidden = !S.runs.length;
  if (!S.runs.length) { say(bad.length ? `沒有可解析的 EMG／IMU 資料；${bad.length} 個檔案無法解析。` : '沒有找到可解析的 EMG／IMU 資料。', true); return; }
  say(`找到 ${S.runs.length} 次測量、${new Set(S.runs.map(r => r.date)).size} 個日期。${bad.length ? `${bad.length} 個檔案無法解析。` : ''}`);
  renderPickers(); $('#rs-import').open = false; $('#rs-imp-h').textContent = `匯入實驗資料（已匯入 ${S.runs.length} 次測量；真實 ZIP 只在本機瀏覽器處理，不上傳、不保存）`;
  const keep = prevKey ? S.runs.find(r => r.m.key === prevKey)?.id : null;
  select(keep ?? R.groupByDate(S.runs)[0][1][0].id);
}
function renderArchive() {
  const box = $('#rs-archive'); clear(box);
  const bad = S.arch.errors.filter(e => !isModelOutput(e.path)), skipped = S.arch.errors.filter(e => isModelOutput(e.path));
  if (bad.length) box.append(h('div', { class: 'notice danger', role: 'alert' }, h('strong', {}, '無法解析的檔案：'), h('ul', { class: 'plain' }, bad.slice(0, 20).map(e => h('li', {}, h('code', {}, e.path), '：', e.message)))));
  if (skipped.length) box.append(h('p', { class: 'faint small', id: 'rs-skipped' }, `已略過 ${skipped.length} 個 cnn_predictions.json：它不是 LiftSync Session 量測檔（EMG／IMU 時間序列），本頁不使用也不解讀。`));
}
$('#rs-file').addEventListener('change', async e => { await importFiles([...e.target.files]); e.target.value = ''; });
const dz = $('#rs-drop');
for (const ev of ['dragenter', 'dragover']) dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('over'); });
for (const ev of ['dragleave', 'drop']) dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('over'); });
dz.addEventListener('drop', async e => { await importFiles([...(e.dataTransfer?.files ?? [])]); });
$('#rs-clear').addEventListener('click', () => {
  pause(); for (const v of S.videos.values()) if (v.url) URL.revokeObjectURL(v.url); S.videos.clear(); vid().removeAttribute('src'); vid().load();
  S.sources = []; S.runs = []; S.sel = null; S.arch = null; $('#rs-app').hidden = true; clear($('#rs-archive')); $('#rs-import').open = true; $('#rs-imp-h').textContent = '匯入實驗資料（真實 ZIP 只在本機瀏覽器處理，不上傳、不保存）'; say('已清除全部資料與影片。');
});
$('#rs-demo').addEventListener('click', async () => {
  say('載入合成示範…');
  try {
    const res = await fetch(new URL('../data/synthetic/validation/SYNTHETIC_validation_demo_v0.3.1.zip', import.meta.url)); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const res2 = await fetch(new URL('../data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip', import.meta.url)); if (!res2.ok) throw new Error(`HTTP ${res2.status}`);
    S.sources = S.sources.filter(s => s.demoKind !== 'synthetic');
    await addSource(new File([await res2.blob()], 'SYNTHETIC_replay_demo_v0.2.zip', { type: 'application/zip' }), { demo: true, demoKind: 'synthetic' });
    await addSource(new File([await res.blob()], 'SYNTHETIC_validation_demo_v0.3.1.zip', { type: 'application/zip' }), { demo: true, demoKind: 'synthetic' });
    await analyze();
  } catch (e) { say(`載入示範失敗：${e.message}`, true); }
});

// 本機真實範例（data-private；只在以 --private 啟動的本機伺服器上存在；載入時重新核對 SHA-256）
const PRIV = p => new URL('../__private__/' + p, import.meta.url);
async function sha256Of(buf) {
  if (globalThis.crypto?.subtle) { try { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join(''); } catch { /* 非安全環境退回純 JS */ } }
  return sha256Hex(new Uint8Array(buf));
}
async function fetchVerified(file) {
  const res = await fetch(PRIV(file.stored_path), { cache: 'no-store' }); if (!res.ok) throw new Error(`HTTP ${res.status}（${file.path}）`);
  const buf = await res.arrayBuffer(), actual = await sha256Of(buf), ok = actual === file.sha256;
  S.verify.set(file.path, ok);
  if (!ok) throw new Error(`SHA-256 與索引不一致，已拒絕載入：${file.path}`);
  return buf;
}
function addRemote(item) {
  if (S.sources.some(s => s.catalog_id === item.id)) return;
  const files = [...item.data_files, ...item.videos], by = new Map(files.map(x => [x.path, x]));
  S.sources.push({ name: item.archive.name, demo: false, kind: 'remote', catalog_id: item.id, size: files.reduce((a, x) => a + x.bytes, 0), entries: files.map(x => ({ path: x.path, size: x.bytes, last_modified: null })),
    read: async p => new Uint8Array(await fetchVerified(by.get(p))), blob: async p => new Blob([await fetchVerified(by.get(p))], { type: mimeOf(p) }) });
}
async function detectCatalog() {
  try {
    const res = await fetch(PRIV('replay-catalog.json'), { cache: 'no-store' }); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const c = await res.json(); if (c.schema !== 'liftsync-replay-catalog-v1') throw new Error('索引格式不符');
    S.catalog = c; $('#rs-real').hidden = false; $('#rs-real').textContent = `載入本機真實範例（${c.measurements.length} 筆；核對 SHA-256）`;
  } catch { /* 沒有 --private 時靜默：公開網站不會有此索引 */ }
}
$('#rs-real').addEventListener('click', async () => {
  if (!S.catalog) return; say(`載入 ${S.catalog.measurements.length} 筆本機真實範例並核對 SHA-256…`);
  try {
    S.sources = S.sources.filter(s => !s.demo); for (const it of S.catalog.measurements) addRemote(it);
    await analyze();
    const bad = [...S.verify.values()].filter(v => !v).length;
    say(`已載入 ${S.runs.length} 次本機真實測量；SHA-256 ${bad ? `有 ${bad} 個不一致` : '全部一致'}。`, !!bad);
  } catch (e) { say(`載入失敗：${e.message}`, true); }
});
if (new URLSearchParams(location.search).get('real') === '1') detectCatalog();

// ─── 真實實驗範例（去識別化展示資料；V0.4.1）──────────────────────────────
// 公開網站只在團隊與受測者同意後才放 app/data/real-demo/；沒有時 catalog 是空的，頁面只顯示說明。
// 每個 ZIP 都用與「本機匯入」完全相同的解析器與 Warning Rules V0.1 讀取；載入時核對 SHA-256，不符就拒絕。
const REAL_DEMO = p => new URL('../data/real-demo/' + p, import.meta.url);
const okEntry = e => e && /^demo-real-\d{2}$/.test(e.id) && /^files\/demo-real-\d{2}\.zip$/.test(e.file) && /^[0-9a-f]{64}$/.test(e.sha256) && Number.isFinite(e.bytes) && /^\d{4}-\d{2}-\d{2}$/.test(e.date) && typeof e.label === 'string';
async function loadRealCatalog() {
  try {
    const res = await fetch(REAL_DEMO('catalog.json'), { cache: 'no-store' }); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const c = await res.json(); if (c.schema !== 'liftsync-real-demo-v1' || !Array.isArray(c.measurements)) throw new Error('索引格式不符');
    const list = c.measurements.filter(okEntry);
    S.demoCatalog = { ...c, measurements: list, published: list.length > 0 && (c.status === 'approved_for_public_demo' || c.status === 'local_preview'), preview: c.status === 'local_preview' };
  } catch { S.demoCatalog = { measurements: [], published: false, error: true }; }
  renderExamples();
}
function renderExamples() {
  const sel = $('#rs-example'), note = $('#rs-example-note'), c = S.demoCatalog; clear(sel);
  sel.append(h('option', { value: '' }, '選擇範例…'));
  if (c?.published) {
    sel.append(h('optgroup', { label: `真實實驗範例（去識別化展示資料，${c.measurements.length} 筆）` },
      h('option', { value: '__all__' }, `全部真實範例（${c.measurements.length} 筆，用日期／測量選單切換）`),
      ...c.measurements.map(e => h('option', { value: e.id }, `${e.label}`))));
  }
  sel.append(h('optgroup', { label: '合成範例' }, h('option', { value: '__synthetic__' }, '合成示範（非人體資料）')));
  note.textContent = c?.published
    ? (c.preview ? '【本機預覽：尚未公開】' : '') + '真實實驗範例是去識別化展示資料：只含 EMG／IMU 數值序列與提示標記，不含姓名、影片、裝置識別碼或原始 metadata，開始時間只到分鐘。警示由 Warning Rules V0.1 在你的瀏覽器重新計算。'
    : '真實實驗範例（去識別化展示資料）目前尚未公開：需團隊與受測者同意後才會放上公開網站。你仍可在下方匯入自己的 ZIP（只在本機瀏覽器處理），或載入合成示範。';
  note.dataset.published = String(!!c?.published);
}
async function fetchRealZip(e) {
  const res = await fetch(REAL_DEMO(e.file), { cache: 'no-store' }); if (!res.ok) throw new Error(`HTTP ${res.status}（${e.id}）`);
  const buf = await res.arrayBuffer();
  if (buf.byteLength !== e.bytes || await sha256Of(buf) !== e.sha256) throw new Error(`SHA-256 與索引不一致，已拒絕載入：${e.id}`);
  return buf;
}
async function loadRealExamples(which, { selectId = null } = {}) {
  const c = S.demoCatalog; if (!c?.published) return;
  const want = which === '__all__' ? c.measurements : c.measurements.filter(e => e.id === which);
  say(`載入 ${want.length} 筆真實實驗範例（去識別化）並核對 SHA-256…`);
  try {
    for (const e of want) if (!S.sources.some(s => s.name === `${e.id}.zip`)) await addSource(new File([await fetchRealZip(e)], `${e.id}.zip`, { type: 'application/zip' }), { demo: true, demoKind: 'real-demo' });
    await analyze();
    const target = selectId ?? (want.length === 1 ? want[0].id : null);
    if (target) { const e = c.measurements.find(x => x.id === target), hit = e && S.runs.find(r => r.m.metadata?.session_id === e.id); if (hit) select(hit.id); }
    say(`已載入真實實驗範例（去識別化展示資料）：共 ${S.runs.length} 次測量；SHA-256 全部一致。`);
  } catch (e) { say(`載入真實範例失敗：${e.message}`, true); }
}
$('#rs-example').addEventListener('change', async e => {
  const v = e.target.value; if (!v) return;
  if (v === '__synthetic__') $('#rs-demo').click(); else await loadRealExamples(v);
  e.target.value = '';
});
loadRealCatalog().then(() => {
  const q = new URLSearchParams(location.search).get('example');
  // 預設直接載入範例，開啟頁面就能看到回放；?example=none 可關閉（空白起始畫面）
  if (S.demoCatalog?.published && q !== 'none') loadRealExamples('__all__', { selectId: q && q !== 'default' ? q : S.demoCatalog.default_id });
});

// ─── 選單 ────────────────────────────────────────────────────────────
const isDeid = r => r.m.metadata?.source === 'deidentified_demo';
const dateLabel = d => String(d).replaceAll('-', '/');
function renderPickers() {
  const dates = R.groupByDate(S.runs), sel = $('#rs-date'); clear(sel);
  for (const [d, rs] of dates) sel.append(h('option', { value: d }, `${dateLabel(d)}（${rs.length} 次）`));
  renderCards();
}
// V0.4.2：目前載入的資料「全部」都是公開的去識別化展示資料時，用大型卡片取代日期／測量下拉選單；
// 只要混入合成資料或自行匯入的資料，就維持原本的日期／測量選單（卡片隱藏）。
const allDeid = () => S.runs.length > 0 && S.runs.every(isDeid);
const demoNo = (r, i) => Number(/demo-real-(\d+)/.exec(r.m.metadata?.session_id ?? '')?.[1]) || i + 1;
function renderCards() {
  const on = allDeid(), box = $('#rs-cards');
  $('#rs-cards-wrap').hidden = !on; $('.rs-pickers').hidden = on; clear(box);
  if (!on) return;
  const list = S.runs.slice().sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  list.forEach((r, i) => box.append(h('button', { type: 'button', class: 'rs-pick', 'data-run': r.id, 'aria-pressed': String(r.id === S.sel), onclick: () => select(r.id) },
    h('span', { class: 'rs-pick-name' }, `實測資料 ${demoNo(r, i)}`), h('small', { class: 'rs-pick-time' }, `${dateLabel(r.date)} ${r.time ?? ''}`.trim()))));
}
function markCards() { for (const b of $('#rs-cards').children) b.setAttribute('aria-pressed', String(b.dataset.run === S.sel)); }
function renderRunSelect(date) {
  const rs = $('#rs-run'); clear(rs);
  for (const r of (R.groupByDate(S.runs).find(([d]) => d === date)?.[1] ?? [])) rs.append(h('option', { value: r.id }, `${isDeid(r) ? (r.time ?? '—') : (r.run.measured_at ?? '—')}${r.synthetic ? ' · 合成' : isDeid(r) ? ' · 真實（去識別化）' : ''} · ${r.summary.state.zh}`));
}
$('#rs-date').addEventListener('change', e => { renderRunSelect(e.target.value); select($('#rs-run').value); });
$('#rs-run').addEventListener('change', e => select(e.target.value));

function select(id) {
  pause(); S.sel = id; const r = cur(); if (!r) return;
  $('#rs-date').value = r.date ?? '日期不明'; renderRunSelect($('#rs-date').value); $('#rs-run').value = id;
  S.t = 0; renderRun(); setT(0); markCards();
}

// ─── 畫面 ────────────────────────────────────────────────────────────
function renderRun() {
  const r = cur(), q = r.quality;
  $('#rs-banner').replaceChildren(
    h('span', { class: `badge ${r.synthetic ? 'synthetic' : 'real'}` }, r.synthetic ? 'SYNTHETIC 合成示範' : 'REAL EXPERIMENT 真實實驗'),
    ...(isDeid(r) ? [h('span', { class: 'badge deid', id: 'rs-deid' }, '去識別化展示資料')] : []),
    h('span', {}, h('b', {}, r.label), isDeid(r) ? '（開始時間只到分鐘；資料已去識別化）' : ['（日期取自 ', r.m.date?.source === 'metadata.started_at' ? 'metadata.started_at' : (r.m.date?.source ?? '資料'), '）']),
    h('span', {}, R.RULES_VERSION), h('span', {}, `分段：${q.items.find(i => i.key === 'segmentation').zh}`), h('span', {}, r.m.files.emg?.path?.split('/').slice(-2).join('/') ?? '無 EMG 檔'));
  const s = r.summary;
  $('#rs-overall').replaceChildren(stateChip(s.state), h('div', { class: 'faint small' }, `${s.n_strokes} 次動作：未觸發 ${s.none}・EMG 提醒 ${s.emg_weak}・IMU 偏移 ${s.imu_alert}・雙項 ${s.both}・資料不足 ${s.insufficient}`));
  $('#rs-overall-note').textContent = `IMU 觸發區間 ${s.imu_episodes} 個（另有暫態超標 ${s.imu_transient} 個未達 0.3 s）。這是工程警示，不是姿勢評分。`;
  const al = $('#rs-alert-list'); clear(al);
  if (!r.alerts.length) al.append(h('li', { class: 'none' }, '本次測量沒有觸發警示（不代表姿勢正確）。'));
  for (const a of r.alerts) al.append(h('li', { 'data-kind': a.kind }, h('button', { type: 'button', 'data-jump': jumpTarget(a), 'data-alert': a.id, title: a.detail_zh, onclick: () => { setT(jumpTarget(a)); } }, `${a.kind === 'imu_roll' ? '▲' : '◆'} ${a.name} · ${a.t.toFixed(1)} s${a.stroke ? ` · 第 ${a.stroke} 次` : ''}`)));
  const st = $('#rs-strokes'); clear(st);
  for (const x of r.strokes) st.append(h('button', { type: 'button', 'data-stroke-btn': x.index, 'data-tone': x.state.tone, title: `${x.state.zh}`, onclick: () => setT(x.start) }, `${x.state.mark} 拉回 ${x.index} · ${R.fmtClock(x.start)}`));
  if (!r.strokes.length) st.append(h('span', { class: 'faint small' }, '沒有可用的動作區段（分段不足）。'));
  const sc = $('#rs-scrub'); sc.max = String(r.dur); sc.step = '0.01'; $('#rs-end').textContent = R.fmtClock(r.dur);
  $('#rs-emg-n').textContent = r.series.rms ? `${r.series.rms.v.filter(Number.isFinite).length} 筆 · ${r.rates.emg ? (1 / r.rates.emg).toFixed(1) : '—'} 筆/s` : '無 EMG';
  $('#rs-imu-n').textContent = r.series.roll ? `${r.series.roll.v.filter(Number.isFinite).length} 筆 · ${r.rates.imu ? (1 / r.rates.imu).toFixed(1) : '—'} 筆/s` : '無 IMU';
  $('#rs-src').textContent = r.synthetic ? '合成' : '實測';
  const qb = $('#rs-quality'); clear(qb);
  qb.append(h('div', { 'data-level': q.level }, h('span', {}, q.zh)));
  for (const i of q.items) { qb.append(h('div', { 'data-level': i.level }, h('span', {}, i.name), h('b', {}, i.zh))); for (const why of i.reasons.slice(0, 2)) qb.append(h('div', { class: 'why' }, why)); }
  for (const x of q.exclusions.slice(0, 3)) qb.append(h('div', { class: 'why' }, typeof x === 'string' ? x : (x.zh ?? x.reason ?? JSON.stringify(x))));
  renderCharts(); renderVideoPane();
}
const chartWidth = () => Math.max(360, Math.round($('#rs-emg').clientWidth || 820));
function renderCharts() {
  const r = cur(); if (!r) return;
  const nodes = resultsCharts(r, { width: chartWidth() });
  S.cursors = [];
  for (const [k, id] of [['emg', 'rs-emg'], ['imu', 'rs-imu'], ['acc', 'rs-acc'], ['gyro', 'rs-gyro']]) {
    const host = $('#' + id); clear(host); const el = toDOM(nodes[k], svg); host.append(el);
    if (nodes[k].attrs['data-plot']) bindPlot(el, nodes[k].attrs['data-plot']);
  }
  moveCursors(S.t);
}
function bindPlot(el, plot) {
  const [L, Tp, iw, ih, xm] = plot.split(',').map(Number);
  const line = svg('line', { class: 'rs-cursor', x1: L, x2: L, y1: Tp, y2: Tp + ih, stroke: '#caff32', 'stroke-width': 1.6, 'pointer-events': 'none' });
  el.append(line); S.cursors.push({ line, L, iw, xm }); el.setAttribute('data-clickable', 'true'); el.setAttribute('tabindex', '0');
  const at = ev => { const rc = el.getBoundingClientRect(), vb = el.viewBox.baseVal; return ((((ev.clientX - rc.left) * (vb.width / rc.width)) - L) / iw) * xm; };
  let drag = false;
  el.addEventListener('pointerdown', ev => { drag = true; el.setPointerCapture?.(ev.pointerId); const t = at(ev); if (t >= -0.01 && t <= xm + 0.01) setT(t); });
  el.addEventListener('pointermove', ev => { if (drag) setT(at(ev)); });
  for (const ev of ['pointerup', 'pointercancel']) el.addEventListener(ev, () => { drag = false; });
  el.addEventListener('keydown', ev => { if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') { ev.preventDefault(); setT(S.t + (ev.key === 'ArrowLeft' ? -1 : 1) * (ev.shiftKey ? 0.1 : 1)); } });
}
const moveCursors = t => { for (const c of S.cursors) { const x = c.L + (Math.max(0, Math.min(c.xm, t)) / c.xm) * c.iw; c.line.setAttribute('x1', x); c.line.setAttribute('x2', x); } };
let rsz = 0; new ResizeObserver(() => { clearTimeout(rsz); rsz = setTimeout(() => { if (cur() && $('#rs-emg').clientWidth && Math.abs($('#rs-emg svg')?.viewBox.baseVal.width - chartWidth()) > 24) renderCharts(); }, 120); }).observe($('#rs-emg'));

// ─── 時間與即時讀值 ───────────────────────────────────────────────────
function setT(t, { fromVideo = false } = {}) {
  const r = cur(); if (!r) return; S.t = R.clamp(t, 0, r.dur); moveCursors(S.t);
  const sc = $('#rs-scrub'); sc.value = String(S.t); sc.setAttribute('aria-valuetext', `${S.t.toFixed(2)} 秒`);
  $('#rs-cur').textContent = R.fmtClock(S.t); $('#rs-clock').textContent = R.fmtClock(S.t); $('#rs-t').textContent = `t = ${S.t.toFixed(2)} s`;
  const L = R.readoutAt(r, S.t);
  $('#rs-phase').textContent = L.phase.zh;
  $('#rs-pitch').textContent = f(L.pitch); $('#rs-roll').textContent = `Roll ${f(L.roll)}°`; $('#rs-delta').textContent = `Δ Roll（相對 baseline）${signed(L.delta)}°`;
  orient.set(L.delta);
  $('#rs-rms').textContent = f(L.rms, 1); $('#rs-rms-note').textContent = L.rms === null ? '此刻沒有 EMG 資料（中斷或超出範圍）' : '';
  emgCells.mav.set(f(L.mav, 1)); emgCells.adc.set(f(L.adc, 0)); emgCells.ebase.set(f(L.ebase, 0)); emgCells.diff.set(f(L.diff, 0)); emgCells.rmin.set(f(L.rmin, 0)); emgCells.rmax.set(f(L.rmax, 0));
  $('#rs-le10').textContent = f(L.le10, 0); $('#rs-ge1000').textContent = f(L.ge1000, 0);
  imuCells.pitch.set(f(L.pitch)); imuCells.roll.set(f(L.roll)); imuCells.base.set(f(L.baseline)); imuCells.delta.set(signed(L.delta));
  fieldCells.t.set(S.t.toFixed(2)); fieldCells.pitch.set(f(L.pitch, 2)); fieldCells.roll.set(f(L.roll, 2));
  for (const k of ['ax', 'ay', 'az']) fieldCells[k].set(f(L.imu[k], 3)); for (const k of ['gx', 'gy', 'gz']) fieldCells[k].set(f(L.imu[k], 2));
  const now = $('#rs-now'); const key = `${L.state.code}|${L.live_imu_alert?.id ?? ''}|${L.imu_state.code}`;
  if (now.dataset.key !== key) {
    now.dataset.key = key; clear(now); now.append(stateChip(L.state));
    if (L.live_imu_alert) now.append(stateChip(R.STATE.imu_alert, `此刻正在 IMU 觸發區間（${L.live_imu_alert.id}，${L.live_imu_alert.direction === 'positive' ? '+' : '−'}方向）`)); else now.append(h('span', { class: 'faint small' }, L.imu_state.zh));
  }
  const d = L.stroke_detail, kv = $('#rs-stroke-kv'); clear(kv);
  if (d) {
    const rows = [['動作次數', `第 ${d.index} 次`], ['active_median', f(d.active_median, 2)], ['rest_median', f(d.rest_median, 2)], ['rest_P95', f(d.rest_p95, 2)], ['active/rest ratio', d.ratio === null ? '—' : f(d.ratio, 2)], ['EMG 判定', { clear: '差異明顯', weak: '差異不明顯（提醒）', insufficient: '資料不足' }[d.emg_status] ?? d.emg_status], ['IMU 最大 |Δ|', d.max_abs_delta === null ? '—' : `${f(d.max_abs_delta, 1)}°`], ['IMU 判定', { alert: '角度偏移', none: '未偏移', insufficient: '資料不足' }[d.imu_status] ?? d.imu_status]];
    for (const [a, b] of rows) kv.append(h('dt', {}, a), h('dd', {}, b));
    if (d.reasons.length) kv.append(h('dt', { class: 'rs-span' }, `資料不足原因：${d.reasons[0]}`));
  } else kv.append(h('dt', { class: 'rs-span' }, '游標不在動作區段內：沒有逐次的 active／rest 數值。'));
  for (const b of document.querySelectorAll('[data-stroke-btn]')) b.setAttribute('aria-current', String(L.phase.stroke === Number(b.dataset.strokeBtn)));
  for (const b of document.querySelectorAll('[data-jump]')) b.setAttribute('aria-current', String(Math.abs(Number(b.dataset.jump) - S.t) < 0.06));
  if (!fromVideo) driveVideo();
}

// ─── 播放 ────────────────────────────────────────────────────────────
function play() {
  const r = cur(); if (!r || S.playing) return; if (S.t >= r.dur - 0.01) setT(0);
  S.playing = true; S.last = performance.now(); setPlayUi(true); driveVideo(true); S.raf = requestAnimationFrame(tick);
}
function pause() { S.playing = false; cancelAnimationFrame(S.raf); setPlayUi(false); vid().pause?.(); }
function setPlayUi(on) { const b = $('#rs-play'); b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? '暫停' : '播放'); $('#rs-play-ico').setAttribute('d', on ? 'M7 5h4v14H7Zm6 0h4v14h-4Z' : 'm8 5 11 7-11 7Z'); }
function tick(ts) {
  if (!S.playing) return; const r = cur(); const t = S.t + ((ts - S.last) / 1000) * S.speed; S.last = ts;
  if (t >= r.dur) { setT(r.dur); pause(); return; }
  setT(t); S.raf = requestAnimationFrame(tick);
}
$('#rs-play').addEventListener('click', () => (S.playing ? pause() : play()));
$('#rs-speed').addEventListener('change', e => { S.speed = Number(e.target.value); vid().playbackRate = S.speed; });
$('#rs-scrub').addEventListener('input', e => { S.last = performance.now(); setT(Number(e.target.value)); });
const stepA = dir => { const r = cur(); const t = r && R.nextAlert(r, S.t, dir); if (t !== null && t !== undefined) setT(t); };
$('#rs-next-alert').addEventListener('click', () => stepA(1)); $('#rs-prev-alert').addEventListener('click', () => stepA(-1));
document.addEventListener('keydown', e => {
  if (!cur() || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input,select,textarea,button,summary,a,video,[contenteditable]')) return;
  const k = e.key; let used = true;
  if (k === ' ') (S.playing ? pause() : play()); else if (k === 'ArrowLeft') setT(S.t - (e.shiftKey ? 0.1 : 1)); else if (k === 'ArrowRight') setT(S.t + (e.shiftKey ? 0.1 : 1));
  else if (k === 'Home') setT(0); else if (k === 'End') setT(cur().dur); else if (k === ']') stepA(1); else if (k === '[') stepA(-1); else used = false;
  if (used) e.preventDefault();
});

// ─── 影片（人工偏移；一律標示未驗證）──────────────────────────────────────
const vstate = () => cur() && S.videos.get(cur().m.key);
function renderVideoPane() {
  const r = cur(); const pick = $('#rs-video-pick'); clear(pick); pick.append(h('option', { value: '' }, '（不使用影片）'));
  const matched = new Set((r.m.videos ?? []).map(v => v.path));
  const all = S.sources.flatMap(s => s.entries).filter(e => classifyName(e.path) === 'video');
  for (const e of [...all.filter(e => matched.has(e.path)), ...all.filter(e => !matched.has(e.path))]) pick.append(h('option', { value: e.path }, `${e.path.split('/').slice(-2).join('/')}（${fsize(e.size ?? 0)}）${matched.has(e.path) ? ' · 可能對應' : ''}`));
  const v = vstate(); if (v?.sourcePath) pick.value = v.sourcePath;
  if (!v) { vid().removeAttribute('src'); vid().load?.(); }
  syncUi();
}
function syncUi() {
  const v = vstate(), st = $('#rs-sync'), msg = $('#rs-video-msg');
  if (!v) { st.className = 'sync-status none'; st.textContent = '影片同步：沒有載入影片。'; msg.hidden = false; msg.textContent = '尚未載入影片'; $('#rs-offset').value = '0'; return; }
  const lab = sync.syncLabel(v.map); st.className = 'sync-status'; st.textContent = `影片同步：${lab.zh}。同步為人工設定、未驗證，請在畫面上自行核對事件是否對得上。`;
  $('#rs-offset').value = String(Number(v.map.offset.toFixed(3))); driveVideo();
}
function setMap(map) { const v = vstate(); if (!v) return; v.map = map; syncUi(); }
async function loadVideo(blob, name, sourcePath = null) {
  const r = cur(); const old = S.videos.get(r.m.key); if (old?.url) URL.revokeObjectURL(old.url);
  const url = URL.createObjectURL(blob); S.videos.set(r.m.key, { url, name, sourcePath, map: old?.map ?? sync.unsynced() });
  const video = vid(); video.src = url; $('#rs-video-msg').textContent = '載入影片…';
  await new Promise(res => { video.onloadedmetadata = () => res(); video.onerror = () => res(); });
  if (!Number.isFinite(video.duration)) { say('此影片無法在瀏覽器播放（編碼不支援？）。可改用 H.264 MP4 或 WebM。', true); return; }
  say(`已載入影片 ${name}（${video.duration.toFixed(1)} s）；同步狀態：未同步，請設定偏移。`); $('#rs-vid-details').open = true; syncUi();
}
$('#rs-video-pick').addEventListener('change', async e => {
  const p = e.target.value, r = cur();
  if (!p) { const old = S.videos.get(r.m.key); if (old?.url) URL.revokeObjectURL(old.url); S.videos.delete(r.m.key); vid().removeAttribute('src'); vid().load(); syncUi(); return; }
  say('取出影片…'); try { await loadVideo(await S.owner.get(p).blob(p), p.split('/').pop(), p); } catch (err) { say(`影片讀取失敗：${err.message}`, true); }
});
$('#rs-video-file').addEventListener('change', async e => { const x = e.target.files[0]; if (x) await loadVideo(x, x.name); });
function driveVideo(starting = false) {
  const v = vstate(), video = vid(), msg = $('#rs-video-msg'); if (!v || !video.src) return;
  const av = sync.videoAvailability(v.map, S.t, Number.isFinite(video.duration) ? video.duration : null);
  if (!av.available) { video.pause(); msg.hidden = false; msg.textContent = av.reason === 'before_video_start' ? '此時刻早於影片開頭（依目前偏移）' : '此時刻晚於影片結尾（依目前偏移）'; return; }
  msg.hidden = true;
  if (S.playing) { if (starting || video.paused) { video.playbackRate = S.speed; video.currentTime = av.video_t; video.play().catch(() => {}); } else if (sync.needsSeek(video.currentTime, av.video_t)) video.currentTime = av.video_t; }
  else { video.pause(); if (Math.abs(video.currentTime - av.video_t) > 0.02) video.currentTime = av.video_t; }
}
$('#rs-offset').addEventListener('change', e => { const x = Number(e.target.value); if (!vstate() || !Number.isFinite(x)) return; try { setMap(sync.manualOffset(x)); } catch (err) { say(err.message, true); } });
for (const b of document.querySelectorAll('[data-nudge]')) b.addEventListener('click', () => { const v = vstate(); if (!v) return; try { setMap(sync.manualOffset(Number((v.map.offset + Number(b.dataset.nudge)).toFixed(3)))); } catch (err) { say(err.message, true); } });
$('#rs-offset-reset').addEventListener('click', () => { if (vstate()) setMap(sync.unsynced()); });
