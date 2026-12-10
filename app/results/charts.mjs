// 訓練成果回放頁的圖表（純函式；回傳 charts-svg 節點樹）。EMG／IMU／加速度／角速度圖共用同一個 xMax 與左右邊界，
// 因此在畫面上時間軸逐像素對齊；游標由頁面疊一條線即可同時貫穿所有圖。
import { timeSeries } from '../replay/charts-svg.mjs';

const isNum = v => typeof v === 'number' && Number.isFinite(v);
export const C = Object.freeze({ emg: '#caff32', pitch: '#68c7ee', roll: '#b8a4f3', ax: '#68c7ee', ay: '#e9c185', az: '#b8a4f3', red: '#ff6b6b', yellow: '#f5c542', green: '#3ecf8e', muted: '#a7b5ca', action: '#68c7ee', rest: '#3ecf8e' });
const xy = s => ({ xs: s.t, ys: s.v });
const dom = (vals, extra = [], padFrac = 0.08, minPad = 1) => { const v = [...vals.filter(isNum), ...extra.filter(isNum)]; if (!v.length) return [0, 1]; const lo = Math.min(...v), hi = Math.max(...v), pad = Math.max(minPad, (hi - lo) * padFrac); return [lo - pad, hi + pad]; };
const base = (pr, o) => ({ theme: 'dark', width: o.width ?? 820, xMax: pr.dur });
const empty = (pr, o, title, why, height) => timeSeries({ ...base(pr, o), title, desc: `${title}：${why}`, series: [], yLabel: '—', yDomain: [0, 1], height, note: why });

/** 動作／休息底色；有警示的動作區段另加外框（黃＝EMG、紅＝IMU／雙項）。 */
function segBands(pr) {
  const b = [];
  for (const s of pr.strokes) {
    b.push({ x0: s.start, x1: s.end, color: C.action, opacity: 0.08 });
    if (s.rest) b.push({ x0: s.rest.start, x1: s.rest.end, color: C.rest, opacity: 0.06 });
    if (s.final === 'emg_weak') b.push({ x0: s.start, x1: s.end, color: C.yellow, opacity: 0.12, stroke: C.yellow, dash: '4 3' });
    if (s.final === 'both') b.push({ x0: s.start, x1: s.end, color: C.yellow, opacity: 0.1, stroke: C.yellow, dash: '4 3' });
  }
  return b;
}
const episodeBands = pr => pr.run.result.imu.episodes.map(e => (e.triggered ? { x0: e.t_from, x1: e.t_to, color: C.red, opacity: 0.32, stroke: C.red } : { x0: e.t_from, x1: e.t_to, color: C.red, opacity: 0.12, stroke: C.red, dash: '3 2' }));

/** EMG RMS：每次動作的 active_median（實線）與休息 rest_P95（虛線）疊在 RMS 上，數值與逐次判定表同一份。 */
export function emgChart(pr, o = {}) {
  const H = o.height ?? 210, s = pr.series.rms;
  if (!s) return empty(pr, o, 'EMG · RMS', pr.m.validity.emg.reasons?.[0]?.zh ?? '沒有 RMS 資料（不從平均 ADC 推算）', H);
  const lines = [];
  for (const st of pr.run.result.strokes) {
    if (isNum(st.emg.active_median)) lines.push({ name: 'active_median', color: C.yellow, xs: [st.action.start, st.action.end], ys: [st.emg.active_median, st.emg.active_median], width: 2.2, legend: lines.length === 0 });
  }
  let first = true;
  for (const st of pr.run.result.strokes) if (st.rest && isNum(st.emg.rest_p95)) { lines.push({ name: 'rest_P95', color: C.green, dash: '5 3', xs: [st.rest.start, st.rest.end], ys: [st.emg.rest_p95, st.emg.rest_p95], width: 2, legend: first }); first = false; }
  return timeSeries({ ...base(pr, o), height: H, title: 'EMG · 肌電訊號（RMS）', desc: 'EMG RMS（ADC counts）隨資料時間變化；黃線為每次動作的 active_median，綠色虛線為對應休息區間的 rest_P95。RMS 表示訊號幅度，不是肌力百分比。',
    series: [{ name: 'RMS', color: C.emg, ...xy(s), width: 1.5 }, ...lines], bands: segBands(pr), marks: pr.strokes.map(st => ({ x: st.start, label: `#${st.index}`, color: C.muted })), yLabel: 'RMS（ADC counts）', yDomain: dom(s.v, [0], 0.08, 2), note: '淡藍底＝動作區段、淡綠底＝休息區段；黃色虛線外框＝EMG 活動差異提醒。' });
}

/** IMU Pitch／Roll：Roll baseline 與 baseline ± 門檻（V0.1：±20°），紅底＝超標區間（實線框＝正式警示、虛線框＝暫態）。 */
export function imuChart(pr, o = {}) {
  const H = o.height ?? 230, S = pr.series, imu = pr.run.result.imu;
  if (!S.roll && !S.pitch) return empty(pr, o, 'IMU · 裝置傾角', pr.m.validity.imu.reasons?.[0]?.zh ?? '沒有 IMU 資料', H);
  const bl = imu.baseline?.status === 'ok' ? imu.baseline.value : null, thr = imu.params?.threshold_deg ?? 20;
  const series = [S.pitch ? { name: 'Pitch', color: C.pitch, ...xy(S.pitch), width: 1.5 } : null, S.roll ? { name: 'Roll', color: C.roll, ...xy(S.roll), width: 1.5 } : null].filter(Boolean);
  const hl = bl === null ? [] : [{ y: bl, label: `Roll baseline ${bl.toFixed(1)}°`, color: C.muted, dash: '2 3', left: true }, { y: bl + thr, label: `上界 +${thr}°`, color: C.red }, { y: bl - thr, label: `下界 −${thr}°`, color: C.red }];
  const vals = [...(S.pitch?.v ?? []), ...(S.roll?.v ?? [])];
  return timeSeries({ ...base(pr, o), height: H, title: 'IMU · 裝置傾角（Pitch／Roll）', desc: `IMU Pitch 與 Roll（度，裝置相對角度）；虛線為 Roll baseline 與 baseline ±${thr}°；紅底為超標區間。`, series,
    bands: [...segBands(pr).filter(b => !b.stroke), ...episodeBands(pr)], hLines: hl, marks: imu.episodes.filter(e => e.triggered).map(e => ({ x: e.t_from, label: `${e.id} 警示`, color: C.red })),
    yLabel: '角度（°，裝置相對）', yDomain: dom(vals, bl === null ? [] : [bl + thr, bl - thr], 0.06, 2), note: '裝置相對角度，不是脊椎或人體後仰角度；Pitch 只顯示，不是警示輸入。' });
}

const trio = (pr, o, keys, title, unit, names, cols) => {
  const H = o.height ?? 150, S = keys.map(k => pr.extra[k]);
  if (S.every(s => !s)) return empty(pr, o, title, '此資料沒有這組欄位（例如舊版三欄 IMU 檔）', H);
  const vals = S.flatMap(s => s?.v ?? []);
  return timeSeries({ ...base(pr, o), height: H, title, desc: `${title}隨資料時間變化（原始匯出欄位）。`, series: S.map((s, i) => (s ? { name: names[i], color: cols[i], ...xy(s), width: 1.2 } : null)).filter(Boolean), bands: segBands(pr).filter(b => !b.stroke), yLabel: unit, yDomain: dom(vals, [], 0.1, 0.05) });
};
export const accChart = (pr, o = {}) => trio(pr, o, ['ax', 'ay', 'az'], 'IMU · 加速度', 'g', ['加速度 X', '加速度 Y', '加速度 Z'], [C.ax, C.ay, C.az]);
export const gyroChart = (pr, o = {}) => trio(pr, o, ['gx', 'gy', 'gz'], 'IMU · 角速度', '°/s', ['角速度 X', '角速度 Y', '角速度 Z'], [C.ax, C.ay, C.az]);

export const resultsCharts = (pr, o = {}) => ({ emg: emgChart(pr, o), imu: imuChart(pr, o), acc: accChart(pr, o), gyro: gyroChart(pr, o) });
