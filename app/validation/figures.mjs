// 歷史數據驗證的圖表（純函式；回傳 charts-svg 的節點樹，頁面用 toDOM 建立元素、匯出時 serialize）。
// 所有時間序列使用同一個 xMax（entry.span）與相同的左右邊界，因此 x 軸在畫面上逐像素對齊。
import { timeSeries, boxplot, groupedBars, THEMES } from '../replay/charts-svg.mjs';
import { valuesIn } from './metrics.mjs';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const xy = s => ({ xs: s.t, ys: s.v });
const strokesOf = entry => entry.inputs.segmentation?.strokes ?? [];
const fmt = v => (isNum(v) ? Number(v.toFixed(2)).toString() : '—');

/** 動作／休息區段底色（淡色；超標區間的紅色另外疊上）。 */
function segBands(entry, th, { rest = true } = {}) {
  const b = [];
  for (const s of strokesOf(entry)) {
    b.push({ x0: s.action.start, x1: s.action.end, color: th.roll, opacity: 0.07 });
    if (rest && s.rest) b.push({ x0: s.rest.start, x1: s.rest.end, color: th.ok, opacity: 0.07 });
  }
  return b;
}
const noData = (title, why, th, width, height) => timeSeries({ title, desc: `${title}：${why}`, series: [], yLabel: '—', yDomain: [0, 1], xMax: 1, theme: th, width, height, note: why });

const common = (entry, o) => ({ theme: o.theme ?? 'light', width: o.width ?? 820, xMax: entry.span });

/** IMU 圖組。iv = metrics.imuValidation 的結果（同一組參數）。 */
export function imuFigures(entry, iv, o = {}) {
  const th = THEMES[o.theme ?? 'light'], c = common(entry, o), H = o.height ?? 250, p = iv.params;
  const S = entry.series, why = iv.status === 'insufficient' ? (iv.reasons?.[0]?.zh ?? '資料不足') : null;
  const out = {};
  out.pitch = S.pitch ? timeSeries({ ...c, height: H, title: 'IMU 原始 Pitch（時間序列）', desc: '裝置相對 Pitch（度）隨資料時間變化；淡藍底為動作區段、淡綠底為休息區段。', series: [{ name: 'Pitch（原始）', color: th.warn, ...xy(S.pitch) }], bands: segBands(entry, th), yLabel: 'Pitch（°，裝置相對）', yDomain: dom(S.pitch.v), note: 'Pitch 只顯示，不是警示輸入。' }) : noData('IMU 原始 Pitch', '沒有 Pitch 資料', c.theme, c.width, H);
  const bnd = iv.bounds;
  out.roll = S.roll ? timeSeries({ ...c, height: H, title: 'IMU 原始 Roll（時間序列）', desc: '裝置相對 Roll（度）隨資料時間變化；虛線為 baseline 與 baseline ± 門檻。', series: [{ name: 'Roll（原始）', color: th.roll, ...xy(S.roll) }], bands: segBands(entry, th),
    hLines: bnd ? [{ y: iv.baseline.value, label: `baseline ${fmt(iv.baseline.value)}°`, color: th.muted, dash: '2 3', left: true }, { y: bnd.upper_raw, label: `上界 ${fmt(bnd.upper_raw)}°`, color: th.danger }, { y: bnd.lower_raw, label: `下界 ${fmt(bnd.lower_raw)}°`, color: th.danger }] : [],
    yLabel: 'Roll（°，裝置相對）', yDomain: dom(S.roll.v, bnd ? [bnd.upper_raw, bnd.lower_raw] : []), note: 'Roll 是裝置相對角度，不是人體後仰角度。' }) : noData('IMU 原始 Roll', '沒有 Roll 資料', c.theme, c.width, H);
  if (iv.rel) {
    const bands = [...segBands(entry, th, { rest: false }),
      ...iv.transient.map(e => ({ x0: e.t_from, x1: e.t_to, color: th.danger, opacity: 0.12, stroke: th.danger, dash: '3 2' })),
      ...iv.triggered.map(e => ({ x0: e.t_from, x1: e.t_to, color: th.danger, opacity: 0.3, stroke: th.danger }))];
    const ext = Math.max(p.roll_threshold_deg * 1.4, ...iv.rel.v.filter(isNum).map(Math.abs)) * 1.05;
    out.rel = timeSeries({ ...c, height: H + 20, title: `baseline 修正後的相對 Roll（門檻 ±${p.roll_threshold_deg}°、最短 ${p.roll_min_duration_s} s）`, desc: `相對 Roll = Roll − baseline。紅色底＝|相對 Roll| 超過 ${p.roll_threshold_deg}°；實線外框＝持續達 ${p.roll_min_duration_s} s（正式警示）；虛線外框＝暫態超標。`,
      series: [{ name: '相對 Roll', color: th.roll, ...xy(iv.rel) }], bands, hLines: [{ y: p.roll_threshold_deg, label: `上界 +${p.roll_threshold_deg}°`, color: th.danger }, { y: -p.roll_threshold_deg, label: `下界 −${p.roll_threshold_deg}°`, color: th.danger }, { y: 0, label: 'baseline', color: th.muted, dash: '2 3', left: true }],
      marks: iv.triggered.map(e => ({ x: e.t_from, label: `${e.id} 警示`, color: th.danger })), yLabel: '相對 Roll（°）', yDomain: [-ext, ext],
      note: '紅底＝超標；實線框＝正式警示；虛線框＝暫態（持續時間不足）；淡藍底＝動作區段。' });
  } else out.rel = noData('baseline 修正後的相對 Roll', why ?? iv.baseline?.reason_zh ?? '沒有 Roll baseline，無法計算相對 Roll', c.theme, c.width, H);
  // 箱型圖
  const stro = strokesOf(entry), act = stro.map(s => s.action);
  const inAct = s => (s ? valuesIn(s, act) : []);
  const outAct = s => { if (!s) return []; const a = inAct(s), all = s.v.filter(isNum); const rest = all.slice(); for (const v of a) { const k = rest.indexOf(v); if (k >= 0) rest.splice(k, 1); } return rest; };
  const g = [{ label: 'Pitch（原始）', s: S.pitch }, { label: 'Roll（原始）', s: S.roll }].filter(x => x.s);
  const rawVals = g.flatMap(x => x.s.v.filter(isNum));
  out.boxRaw = g.length ? boxplot({ title: 'Pitch／Roll 分佈（原始值）', desc: 'Pitch 與 Roll 的箱型圖；左箱為動作區段內的樣本，右箱為其他時間的樣本。離群值不刪除。', groups: g.map(x => ({ label: x.label, boxes: [{ name: '動作區段', color: th.box, values: inAct(x.s) }, { name: '其他時間', color: th.box2, values: outAct(x.s) }] })),
    yLabel: '角度（°，裝置相對）', yMin: Math.floor(Math.min(...rawVals) - 2), yMax: Math.ceil(Math.max(...rawVals) + 2), theme: c.theme, width: Math.min(c.width, 720), height: 300, note: '箱＝Q1–Q3；粗線＝中位數；鬚＝1.5×IQR；圓點＝離群值（全部保留）。' }) : noData('Pitch／Roll 分佈', '沒有 IMU 資料', c.theme, 720, 300);
  if (iv.rel) {
    const groups = stro.map(s => ({ label: `S${s.index}`, boxes: [{ name: '動作區段相對 Roll', color: th.box, values: valuesIn(iv.rel, [s.action]) }] }));
    const all = iv.rel.v.filter(isNum);
    groups.push({ label: '全程', boxes: [{ name: '動作區段相對 Roll', color: th.box, values: valuesIn(iv.rel, act) }] });
    const ext = Math.ceil(Math.max(p.roll_threshold_deg * 1.3, ...all.map(Math.abs)) + 1);
    out.boxRel = boxplot({ title: `相對 Roll 分佈（各次動作區段；紅虛線＝±${p.roll_threshold_deg}° 門檻）`, desc: '各次動作區段內相對 Roll 的箱型圖與上下界。', groups, hLines: [{ y: p.roll_threshold_deg, label: `+${p.roll_threshold_deg}°` }, { y: -p.roll_threshold_deg, label: `−${p.roll_threshold_deg}°` }],
      yLabel: '相對 Roll（°）', yMin: -ext, yMax: ext, theme: c.theme, width: Math.min(c.width, 720), height: 300 });
  }
  return out;
}

function dom(vals, extra = []) {
  const v = [...vals.filter(isNum), ...extra]; if (!v.length) return [0, 1];
  const lo = Math.min(...v), hi = Math.max(...v), pad = Math.max(1, (hi - lo) * 0.08);
  return [lo - pad, hi + pad];
}

/** EMG 圖組。ev = metrics.emgValidation 的結果。 */
export function emgFigures(entry, ev, o = {}) {
  const th = THEMES[o.theme ?? 'light'], c = common(entry, o), H = o.height ?? 250, S = entry.series, p = ev.params;
  const out = {};
  const refLines = () => {
    const ser = [];
    for (const s of ev.strokes) {
      if (isNum(s.rms.active_median)) ser.push({ name: '動作 RMS 中位數', color: th.emg, xs: [s.action.start, s.action.end], ys: [s.rms.active_median, s.rms.active_median], width: 3, legend: ser.length === 0 });
      if (isNum(s.rms.rest_ref_value)) ser.push({ name: `休息 RMS P${p.emg_rest_percentile}（參考）`, color: th.danger, xs: [s.action.start, s.action.end], ys: [s.rms.rest_ref_value, s.rms.rest_ref_value], width: 2, dash: '5 3', legend: !ser.some(x => x.name.startsWith('休息')) });
    }
    return ser;
  };
  out.raw = S.emg_adc ? timeSeries({ ...c, height: H, title: 'EMG 匯出特徵檔的 emg_adc 欄位（時間序列）', desc: 'EMG 匯出檔 emg_adc 欄位隨資料時間變化；淡藍底為動作區段、淡綠底為休息區段。', series: [{ name: 'emg_adc', color: th.emg, width: 1, ...xy(S.emg_adc) }], bands: segBands(entry, th), yLabel: 'ADC counts', yDomain: dom(S.emg_adc.v),
    note: '這是匯出檔的 emg_adc 欄位（特徵檔輸出），不一定是未處理的每一個 ADC 取樣。' }) : noData('EMG emg_adc', '沒有 emg_adc 欄位', c.theme, c.width, H);
  out.rms = S.rms ? timeSeries({ ...c, height: H + 10, title: `EMG RMS（動作區段中位數 vs 休息 P${p.emg_rest_percentile}）`, desc: 'RMS 隨資料時間變化；橘色粗線＝該次動作 RMS 中位數，紅色虛線＝該次休息 RMS 參考百分位。',
    series: [{ name: 'RMS', color: th.roll, width: 1.2, ...xy(S.rms) }, ...(ev.available ? refLines() : [])], bands: segBands(entry, th), yLabel: 'RMS（ADC counts）', yDomain: dom(S.rms.v, [0]),
    note: ev.available ? '淡藍底＝動作、淡綠底＝休息；兩條線只在動作區段內畫出，便於比較。' : `EMG 不可用於判定：${ev.unavailable_zh}` }) : noData('EMG RMS', '沒有 RMS 欄位', c.theme, c.width, H);
  if (S.mav) out.mav = timeSeries({ ...c, height: H, title: 'EMG MAV（時間序列）', desc: 'MAV 隨資料時間變化。', series: [{ name: 'MAV', color: th.ok, width: 1.2, ...xy(S.mav) }], bands: segBands(entry, th), yLabel: 'MAV（ADC counts）', yDomain: dom(S.mav.v, [0]), note: 'MAV 只顯示；V0.1 規則只用 RMS。' });
  if (ev.available) {
    const groups = ev.strokes.map(s => ({ label: `S${s.index}`, boxes: [{ name: '動作 RMS', color: th.box2, values: valuesIn(entry.inputs.rms, [s.action]) }, { name: '休息 RMS', color: th.box, values: s.rest ? valuesIn(entry.inputs.rms, [s.rest]) : [] }] }));
    groups.push({ label: '合併', boxes: [{ name: '動作 RMS', color: th.box2, values: ev.pooled.action_values }, { name: '休息 RMS', color: th.box, values: ev.pooled.rest_values }] });
    const mx = Math.max(1, ...ev.pooled.action_values, ...ev.pooled.rest_values);
    out.box = boxplot({ title: '動作 vs 休息的 RMS 分佈（各次與合併）', desc: '各次與合併後，動作區段與休息區段 RMS 的箱型圖。', groups, hLines: ev.pooled.rest_ref[`p${p.emg_rest_percentile}`] !== null ? [{ y: ev.pooled.rest_ref[`p${p.emg_rest_percentile}`], label: `合併休息 P${p.emg_rest_percentile}`, color: th.danger }] : [], yLabel: 'RMS（ADC counts）', yMin: 0, yMax: Math.ceil(mx * 1.05), theme: c.theme, width: Math.min(c.width, 760), height: 320,
      note: '箱＝Q1–Q3；粗線＝中位數；離群值不刪除。判定用的是各次的動作中位數與該次休息百分位，不是合併值。' });
  }
  return out;
}

/** 六次實驗並排圖：IMU 正式警示數與 EMG「差異不明顯」次數（V0.1 與自訂參數）。 */
export function crossFigure(rows, o = {}) {
  const th = THEMES[o.theme ?? 'light'];
  const mx = Math.max(1, ...rows.flatMap(r => [r.v01_imu_alerts, r.custom_imu_alerts, r.v01_emg_weak, r.custom_emg_weak]));
  const groups = rows.map(r => ({ label: [r.date?.slice(5), r.measured_at?.slice(0, 5)].filter(Boolean).join(' ') || r.experiment, bars: [
    { name: 'IMU 警示（V0.1）', value: r.v01_imu_alerts, color: th.pct[3] }, { name: 'IMU 警示（自訂）', value: r.custom_imu_alerts, color: th.pct[1] },
    { name: 'EMG 不明顯（V0.1）', value: r.v01_emg_weak, color: th.box2 }, { name: 'EMG 不明顯（自訂）', value: r.custom_emg_weak, color: th.warn }] }));
  return groupedBars({ title: '各次實驗：IMU 正式警示數與 EMG「差異不明顯」次數（V0.1 與自訂參數並列）', desc: '每個實驗四根長條：V0.1 與自訂參數下的 IMU 警示數、EMG 差異不明顯次數。', groups, yLabel: '次數', yMax: Math.ceil(mx * 1.15), pct: false, theme: o.theme ?? 'light', width: Math.max(760, 120 * rows.length + 80), height: 340,
    note: '描述性比較；不是準確率，也不表示哪組參數較好。' });
}
