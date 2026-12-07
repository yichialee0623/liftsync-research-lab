import { h, svg, $, $$, debounce, onWidth } from '../../core/dom.mjs';
import { mountChrome } from '../../core/site.mjs';
import { downloadText } from '../../core/export.mjs';
import { provenanceBlock, SOURCE_KIND } from '../../domain/provenance.mjs';
import { fmt } from '../../analysis/stats.mjs';
import { gravityInDevice, tiltFromAccel, rotationMatrix, applyMatrix, projectWorld, DEVICE_BOX, applyZero, integrateRate,
  parseImuLine, IMU_COLUMNS_9, IMU_UNITS, planarChain, equivalentPose, AXIS_CONVENTION } from '../../analysis/imu.mjs';

mountChrome({ active: '03' });
const el = id => document.getElementById(id);
const COL = { accent: '#ff7a1a', x: '#ff7a1a', y: '#3ecf8e', z: '#6ab0ff', grav: '#ff6b6b', grid: '#3b445a', ghost: '#6ab0ff', text: '#a3adc0' };
const tx = (attrs, content, color) => { const t = svg('text', attrs, content); t.style.fill = color ?? COL.text; return t; };

/** 把 range 與 number 兩個輸入綁在一起；回傳 get/set。 */
function pair(rangeId, numId, onChange) {
  const r = el(rangeId), n = el(numId);
  const clamp = v => Math.min(Number(r.max), Math.max(Number(r.min), v));
  const sync = (v, from) => { if (!Number.isFinite(v)) return; v = clamp(v); if (from !== r) r.value = String(v); if (from !== n) n.value = String(v); onChange(v); };
  r.addEventListener('input', () => sync(Number(r.value), r)); n.addEventListener('input', () => { if (n.value.trim() !== '') sync(Number(n.value), n); });
  n.addEventListener('blur', () => { n.value = r.value; });
  return { get: () => Number(r.value), set: v => sync(v, null) };
}
const stat = (key, label, value, unit = '', why = '') => h('div', { class: 'stat' + (value === '—' ? ' na' : ''), 'data-stat': key }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value), unit ? h('div', { class: 'u' }, unit) : null, why ? h('div', { class: 'why' }, why) : null);

/* ═════════ 3. 姿態示意 ═════════ */
const pose = { pitch: 0, roll: 0, yaw: 0 };
const VW = 460, VH = 320, S = 78, CX = VW / 2, CY = VH / 2 + 18;
const P = p => { const q = projectWorld(p); return [CX + q.x * S, CY - q.y * S]; };
const pts = arr => arr.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ');
const arrow = (a, b, color, label) => {
  const [x1, y1] = P(a), [x2, y2] = P(b), ang = Math.atan2(y2 - y1, x2 - x1), hd = 7;
  return svg('g', {}, svg('line', { x1, y1, x2, y2, stroke: color, 'stroke-width': 2 }),
    svg('polygon', { points: pts([[x2, y2], [x2 - hd * Math.cos(ang - .4), y2 - hd * Math.sin(ang - .4)], [x2 - hd * Math.cos(ang + .4), y2 - hd * Math.sin(ang + .4)]]), fill: color }),
    label ? tx({ x: x2 + 5, y: y2 - 4 }, label, color) : null);
};
function renderAttitude() {
  const R = rotationMatrix(pose.pitch, pose.roll, pose.yaw), g = svg('g');
  const ground = [[-2, -2, -1.3], [2, -2, -1.3], [2, 2, -1.3], [-2, 2, -1.3]].map(P);
  g.append(svg('polygon', { points: pts(ground), fill: 'none', stroke: COL.grid, 'stroke-width': 1, 'stroke-dasharray': '4 4' }));
  g.append(arrow([0, 0, 0], [0, 0, -1.25], COL.grav, '重力'), tx({ x: 8, y: 16 }, '世界座標：Z 向上、X 向前（教學慣例）'));
  const V = DEVICE_BOX.vertices.map(v => P(applyMatrix(R, v)));
  g.append(svg('polygon', { points: pts([V[4], V[5], V[6], V[7]]), fill: COL.accent, opacity: .22 }));
  for (const [a, b] of DEVICE_BOX.edges) g.append(svg('line', { x1: V[a][0], y1: V[a][1], x2: V[b][0], y2: V[b][1], stroke: '#e8eaf0', 'stroke-width': 1.5 }));
  const ax = (v, c, l) => arrow([0, 0, 0], applyMatrix(R, v), c, l);
  g.append(ax([1.7, 0, 0], COL.x, 'X'), ax([0, 1.4, 0], COL.y, 'Y'), ax([0, 0, 1.2], COL.z, 'Z'));
  el('attitude-viz').replaceChildren(svg('svg', { viewBox: `0 0 ${VW} ${VH}`, role: 'img', 'aria-label': `裝置姿態示意：pitch ${pose.pitch}°、roll ${pose.roll}°、yaw ${pose.yaw}°`, focusable: 'false' },
    svg('title', {}, '合成裝置姿態示意'), svg('desc', {}, '長方體代表 IMU 裝置，三色箭頭為裝置 X、Y、Z 軸，紅色向下箭頭為重力'), g));
  const gv = gravityInDevice(pose.pitch, pose.roll), t = tiltFromAccel(gv.ax_g, gv.ay_g, gv.az_g);
  el('att-readout').replaceChildren(
    stat('ax', 'ax（g）', fmt(gv.ax_g, 4)), stat('ay', 'ay（g）', fmt(gv.ay_g, 4)), stat('az', 'az（g）', fmt(gv.az_g, 4)), stat('norm', '|a|（g）', fmt(t.norm_g, 4), '靜止時 ≈ 1 g'),
    stat('pitch-est', '由加速度反推 pitch', fmt(t.pitch_deg, 4), 'deg'), stat('roll-est', '由加速度反推 roll', fmt(t.roll_deg, 4), 'deg'),
    stat('yaw-est', '由加速度反推 yaw', '—', '', '無法得知（繞重力軸）'), stat('gyro', '角速度（g*_dps）', '0', 'deg/s', '靜止示意，未模擬'));
  el('attitude-cap').textContent = `文字摘要：pitch ${pose.pitch}°、roll ${pose.roll}°、yaw ${pose.yaw}° 時，加速度讀值 (${fmt(gv.ax_g, 3)}, ${fmt(gv.ay_g, 3)}, ${fmt(gv.az_g, 3)}) g；改變 yaw 不影響這三個值。`;
  renderZero();
}

/* ═════════ 4. 零點 ═════════ */
let zero = null, zeroCount = 0;
function renderZero() {
  const z = applyZero({ pitch: pose.pitch, roll: pose.roll }, zero), cell = v => (v === null ? h('span', { class: 'na' }, '—') : fmt(v, 6));
  const row = (name, raw, zr, rel) => h('tr', {}, h('th', { scope: 'row' }, name), h('td', { class: 'num' }, cell(raw)), h('td', { class: 'num' }, cell(zr)), h('td', { class: 'num' }, cell(rel)));
  el('zero-table').replaceChildren(h('caption', {}, '零點前後對照（單位：deg；數值來自上方合成姿態）'),
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '量'), h('th', { scope: 'col', class: 'num' }, '原始 raw（不被覆蓋）'), h('th', { scope: 'col', class: 'num' }, '零點 zero'), h('th', { scope: 'col', class: 'num' }, '相對 = raw − zero'))),
    h('tbody', {}, row('pitch', z.raw_pitch, zero?.pitch ?? null, z.rel_pitch), row('roll', z.raw_roll, zero?.roll ?? null, z.rel_roll),
      h('tr', {}, h('th', { scope: 'row' }, 'zero_id'), h('td', { colspan: 3, 'data-zero-id': z.zero_id }, z.zero_id === 'unknown' ? 'unknown（未設定零點：相對值不可得，不當作 0）' : z.zero_id))));
}

/* ═════════ 5. 角速度積分 ═════════ */
function renderGyro() {
  const v = id => { const s = el(id).value.trim(); return s !== '' && Number.isFinite(Number(s)) ? Number(s) : null; };
  const rate = v('g-rate'), bias = v('g-bias'), t = v('g-time');
  const bad = [rate === null && '真實角速度', bias === null && '偏差', (t === null || t < 0) && '持續時間（需 ≥ 0）'].filter(Boolean);
  el('g-err').textContent = bad.length ? `請輸入有效數字：${bad.join('、')}。` : '';
  for (const [id, ok] of [['g-rate', rate !== null], ['g-bias', bias !== null], ['g-time', t !== null && t >= 0]]) el(id).setAttribute('aria-invalid', String(!ok));
  if (bad.length) { el('g-out').replaceChildren(); return; }
  const r = integrateRate(rate, bias, t);
  el('g-out').replaceChildren(stat('g-true', '真實角度變化', fmt(r.true_angle_deg, 6), 'deg'), stat('g-drift', '漂移（偏差 × 時間）', fmt(r.drift_deg, 6), 'deg'), stat('g-int', '積分結果', fmt(r.integrated_deg, 6), 'deg'));
}

/* ═════════ 6. 格式解析 ═════════ */
let imuEx = null;
const IMU_ERR = r => ({ column_count_must_be_3_or_9: `欄數為 ${r.columns}，必須是 3 或 9。`, non_numeric_or_empty_field: `第 ${r.field_index + 1} 欄不是數字或為空。`,
  device_ms_must_be_nonnegative_integer: 'device_ms（第 1 欄）必須是非負整數。', pitch_roll_out_of_range: `第 ${r.field_index + 1} 欄超出範圍：|pitch|、|roll| 不可超過 720。` }[r.reason] ?? r.reason);
function renderParse() {
  const r = parseImuLine(el('imu-line').value), err = el('imu-line-err'), out = el('imu-parse');
  el('imu-line').setAttribute('aria-invalid', String(!r.ok));
  if (!r.ok) { err.textContent = '無法解析：' + IMU_ERR(r); out.replaceChildren(); return; }
  err.textContent = '';
  const rows = IMU_COLUMNS_9.map(k => h('tr', {}, h('th', { scope: 'row' }, h('code', {}, k)), h('td', { class: 'num', 'data-field': k }, r.row[k] === null ? h('span', { class: 'na' }, '—（缺值）') : String(r.row[k])), h('td', {}, IMU_UNITS[k])));
  const nodes = [h('p', {}, h('span', { class: 'badge available' }, r.format === 'imu_9col' ? '九欄' : '三欄'), ' ', r.has_accel ? '含加速度與角速度。' : '沒有加速度與角速度：這些欄位是缺值，不是 0。', ' 沒有 yaw 欄位。'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'mini-table compact' }, h('caption', {}, '解析結果（缺欄以 — 表示，不補 0）'), h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '欄位'), h('th', { scope: 'col', class: 'num' }, '值'), h('th', { scope: 'col' }, '單位'))), h('tbody', {}, ...rows)))];
  if (r.has_accel) { const t = tiltFromAccel(r.row.ax_g, r.row.ay_g, r.row.az_g); nodes.push(h('p', { class: 'muted' }, `由加速度（教學慣例）反推：pitch ${fmt(t.pitch_deg, 4)}°、roll ${fmt(t.roll_deg, 4)}°；列中回報 pitch ${r.row.pitch}°、roll ${r.row.roll}°。兩者是否一致取決於實際韌體的座標與濾波（尚待確認）。`)); }
  out.replaceChildren(...nodes);
}

/* ═════════ 7. 單腕 IMU ═════════ */
const W = { trunk: 20, shoulder: 80, elbow: 30, alt: false, delta: 20 };
const WW = 460, WH = 340, WS = 120, OX = 150, OY = 300;
const Q = p => [OX + p[0] * WS, OY - p[1] * WS];
function drawPose(p, color, dashed, label) {
  const c = planarChain(p), [hip, sh, el_, wr] = [c.points.hip, c.points.shoulder, c.points.elbow, c.points.wrist].map(Q), g = svg('g');
  const line = (a, b, w) => svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: color, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-dasharray': dashed ? '6 5' : null });
  g.append(line(hip, sh, 8), line(sh, el_, 5), line(el_, wr, 5));
  for (const q of [hip, sh, el_, wr]) g.append(svg('circle', { cx: q[0], cy: q[1], r: 5, fill: '#0e1014', stroke: color, 'stroke-width': 2 }));
  const dir = [wr[0] - el_[0], wr[1] - el_[1]], L = Math.hypot(...dir), u = [dir[0] / L, dir[1] / L], n = [-u[1], u[0]];
  const a = [el_[0] + u[0] * L * .45, el_[1] + u[1] * L * .45], b = [el_[0] + u[0] * L * .85, el_[1] + u[1] * L * .85];
  g.append(svg('polygon', { points: pts([[a[0] + n[0] * 7, a[1] + n[1] * 7], [b[0] + n[0] * 7, b[1] + n[1] * 7], [b[0] - n[0] * 7, b[1] - n[1] * 7], [a[0] - n[0] * 7, a[1] - n[1] * 7]]), fill: color, opacity: .55, stroke: color }));
  g.append(tx({ x: wr[0] + 8, y: wr[1] + (label === 'B' ? 16 : -6) }, `${label}：device pitch ${fmt(c.device_pitch_deg, 4)}°`, color));
  return g;
}
function altPose(cur) {
  for (const d of [W.delta, -W.delta, W.delta / 2, -W.delta / 2]) {
    const t = cur.trunk + d; if (t < -10 || t > 70) continue;
    const eq = equivalentPose(cur, t); if (eq.shoulder < -30 || eq.shoulder > 150) continue; return eq;
  }
  return null;
}
function renderWrist() {
  const cur = { trunk: W.trunk, shoulder: W.shoulder, elbow: W.elbow, mount: 0 }, A = planarChain(cur), alt = W.alt ? altPose(cur) : null, B = alt ? planarChain(alt) : null;
  const g = svg('g'), [h0, h1] = [Q([-1, 0]), Q([1.6, 0])];
  g.append(svg('line', { x1: h0[0], y1: h0[1], x2: h1[0], y2: h1[1], stroke: COL.grid, 'stroke-dasharray': '3 4' }), tx({ x: 8, y: 16 }, '側視平面：人面向右；虛線為水平'));
  const vl = Q([0, 0]); g.append(svg('line', { x1: vl[0], y1: vl[1], x2: vl[0], y2: vl[1] - 1.25 * WS, stroke: COL.grid, 'stroke-dasharray': '3 4' }), tx({ x: vl[0] + 4, y: vl[1] - 1.25 * WS + 4 }, '垂直'));
  if (alt) g.append(drawPose(alt, COL.ghost, true, 'B'));
  g.append(drawPose(cur, COL.accent, false, 'A'));
  el('wrist-viz').replaceChildren(svg('svg', { viewBox: `0 0 ${WW} ${WH}`, role: 'img', 'aria-label': 'IMU 固定在前臂的平面示意：同一個 device pitch 對應不同軀幹姿勢', focusable: 'false' }, svg('title', {}, '單腕 IMU 平面示意'), svg('desc', {}, '實線為姿勢 A，虛線為姿勢 B；裝置（粗色塊）固定在前臂'), g));
  const out = [stat('pitch-a', 'A：device pitch', fmt(A.device_pitch_deg, 5), 'deg'), stat('trunk-a', 'A：軀幹前傾', String(cur.trunk), 'deg')];
  if (alt) out.push(stat('pitch-b', 'B：device pitch', fmt(B.device_pitch_deg, 5), 'deg'), stat('trunk-b', 'B：軀幹前傾 / 肩屈曲', `${alt.trunk} / ${alt.shoulder}`, 'deg'), stat('pitch-diff', 'A − B 的 device pitch 差', fmt(A.device_pitch_deg - B.device_pitch_deg, 4), 'deg', '兩種身體姿態，同一個讀值'));
  else out.push(stat('pitch-b', 'B', '—', '', W.alt ? '此組合找不到範圍內的等效姿勢' : '按下「換成另一種軀幹姿勢」'));
  el('wrist-readout').replaceChildren(...out);
  el('wrist-cap').textContent = alt ? `文字摘要：姿勢 A（軀幹 ${cur.trunk}°、肩 ${cur.shoulder}°、肘 ${cur.elbow}°）與姿勢 B（軀幹 ${alt.trunk}°、肩 ${alt.shoulder}°、肘 ${cur.elbow}°）的 device pitch 都是 ${fmt(A.device_pitch_deg, 5)}°，但軀幹姿勢不同。` : `文字摘要：姿勢 A（軀幹 ${cur.trunk}°、肩 ${cur.shoulder}°、肘 ${cur.elbow}°）的 device pitch 為 ${fmt(A.device_pitch_deg, 5)}°。`;
}

/* ═════════ 啟動 ═════════ */
const pp = pair('pitch-r', 'pitch-n', v => { pose.pitch = v; renderAttitude(); });
const rr = pair('roll-r', 'roll-n', v => { pose.roll = v; renderAttitude(); });
pair('yaw-r', 'yaw-n', v => { pose.yaw = v; renderAttitude(); });
el('pose-reset').addEventListener('click', () => { pp.set(0); rr.set(0); $('#yaw-r').value = '0'; $('#yaw-n').value = '0'; pose.yaw = 0; renderAttitude(); });
el('pose-tilt').addEventListener('click', () => { pp.set(30); rr.set(20); });
el('pose-export').addEventListener('click', () => {
  const g = gravityInDevice(pose.pitch, pose.roll);
  downloadText('SYNTHETIC_imu_pose.json', 'application/json', JSON.stringify({ ...provenanceBlock(SOURCE_KIND.SYNTHETIC, { module: '03-imu-basics' }), axis_convention: AXIS_CONVENTION,
    pose_deg: { ...pose }, static_accel_g: g, notes: ['yaw 不影響加速度讀值', '座標慣例為教學慣例，未對韌體驗證'] }, null, 2) + '\n');
});
el('zero-set').addEventListener('click', () => { zero = { zero_id: 'Z' + (++zeroCount), pitch: pose.pitch, roll: pose.roll }; renderZero(); });
el('zero-clear').addEventListener('click', () => { zero = null; renderZero(); });
for (const id of ['g-rate', 'g-bias', 'g-time']) el(id).addEventListener('input', debounce(renderGyro, 60));
el('imu-line').addEventListener('input', renderParse);
el('imu-bad').addEventListener('click', () => { el('imu-line').value = '1000,1,2,3,4'; renderParse(); });
for (const [id, key, idx] of [['imu-ex3', 'lines_3col', 1], ['imu-ex9', 'lines_9col', 3]]) el(id).addEventListener('click', () => { if (imuEx) { el('imu-line').value = imuEx[key][idx]; renderParse(); } });
const wp = [pair('tr-r', 'tr-n', v => { W.trunk = v; renderWrist(); }), pair('sh-r', 'sh-n', v => { W.shoulder = v; renderWrist(); }), pair('el-r', 'el-n', v => { W.elbow = v; renderWrist(); })];
el('alt-toggle').addEventListener('click', () => { W.alt = true; renderWrist(); });
el('alt-clear').addEventListener('click', () => { W.alt = false; renderWrist(); });

renderAttitude(); renderGyro(); renderParse(); renderWrist();
fetch(new URL('../../data/synthetic/imu_examples.json', import.meta.url)).then(r => r.json()).then(d => { imuEx = d; }).catch(() => { el('imu-line-err').textContent = '無法載入範例資料；仍可手動輸入。'; });
