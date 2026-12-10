// 動作／休息分段（純函式）。決定 Rule 2 的「動作區段與對應休息區段」與 Rule 1 的「初始靜止區間」。
//
// 優先順序（規格：原始資料若已有人工標記的動作區段，優先使用，不覆蓋）：
//   1. annotation  上游標註專案的 clips，且標籤已被使用者對應為 action／rest／still（品質標籤不當作分段）
//   2. manual      研究檢查站已人工選取的區間
//   3. markers     Session 內的提示（cue）標記 —— 預定指令時間，不是觀察到的動作
//   4. template    70 秒協議模板（需要起點；起點為人工輸入或預設 0，皆標示為「未驗證」）
// 同一次測量的動作與休息一律取自同一來源，不混用。
import { cueIntervalsFromTemplate, PROTOCOL_70S } from '../research/analysis.mjs';

const EPS = 1e-9;
const isNum = v => typeof v === 'number' && Number.isFinite(v);

export const SEGMENT_SOURCES = Object.freeze(['annotation', 'manual', 'markers', 'template']);
export const SEGMENT_SOURCE_ZH = Object.freeze({
  annotation: '人工標註（標註專案 clips，已對應為動作／休息）',
  manual: '人工選取區間（研究檢查站）',
  markers: '提示標記（預定指令時間，非觀察到的動作）',
  template: '70 秒協議模板（預定時程，起點未經驗證）',
  explicit: '使用者指定',
});
export const ROLES = Object.freeze(['action', 'rest', 'still', 'quality', 'ignore']);
export const ROLE_ZH = Object.freeze({ action: '動作', rest: '休息', still: '靜止', quality: '姿勢品質標籤（不分段）', ignore: '忽略' });
/** 上游預設標籤是姿勢品質分類，不是動作／休息，預設一律不當作分段。 */
export const DEFAULT_LABEL_ROLES = Object.freeze({ 可接受: 'quality', 軀幹擺動偏差: 'quality', 其他偏差: 'quality' });

/** 依標籤文字提出「建議」對應（UI 預設值，使用者必須能看見並修改；不明確的標籤不猜）。 */
export function suggestRoleMap(labels) {
  const out = {};
  for (const l of labels ?? []) {
    const t = String(l).trim().toLowerCase();
    out[l] = DEFAULT_LABEL_ROLES[l] ?? (/^(動作|划船動作|划船|action|row|rowing|pull)$/.test(t) ? 'action' : /^(休息|rest)$/.test(t) ? 'rest' : /^(靜止|still|idle)$/.test(t) ? 'still' : null);
  }
  return out;
}

/** 標註 clips → 區間。roleMap: {label: role}；未對應的標籤不產生區間（計入 skipped）。 */
export function clipsToIntervals(clips, roleMap = {}, { sessionDuration = null } = {}) {
  const out = [], skipped = [], quality = [];
  for (const c of clips ?? []) {
    const role = roleMap[c.label] ?? DEFAULT_LABEL_ROLES[c.label] ?? null;
    if (!isNum(c.start) || !isNum(c.end) || c.end <= c.start) { skipped.push({ id: c.id, reason: 'invalid_range' }); continue; }
    if (role === 'quality') { quality.push({ id: c.id, start: c.start, end: c.end, label: c.label, quality: c.quality, reviewed: !!c.reviewed }); continue; }
    if (role === 'action' || role === 'rest' || role === 'still') {
      out.push({ id: c.id, kind: role === 'action' ? 'action' : 'rest', still: role === 'still', start: c.start, end: c.end, label: c.label, source: 'annotation', clip_quality: c.quality ?? null, reviewed: !!c.reviewed });
    } else skipped.push({ id: c.id, label: c.label ?? null, reason: role === 'ignore' ? 'ignored_by_user' : 'label_not_mapped' });
  }
  return { intervals: out, skipped, quality_labels: quality };
}

/** 區間 → 逐次划船。 */
export function pairStrokes(intervals, { baseline = null } = {}) {
  const iv = intervals.filter(x => isNum(x.start) && isNum(x.end) && x.end > x.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const actions = iv.filter(x => x.kind === 'action');
  const rests = iv.filter(x => x.kind === 'rest');
  const notes = [];
  for (let i = 1; i < actions.length; i++) if (actions[i].start < actions[i - 1].end - EPS) notes.push(`動作區段 ${actions[i - 1].label ?? i} 與 ${actions[i].label ?? i + 1} 重疊；請檢查分段`);
  const strokes = actions.map((a, k) => {
    const nextStart = actions[k + 1]?.start ?? Infinity;
    const r = rests.find(x => x.start >= a.end - EPS && x.start < nextStart - EPS);
    return { id: `S${k + 1}`, index: k + 1, label: a.label ?? null, source: a.source ?? null, action: { start: a.start, end: a.end, id: a.id ?? null }, rest: r ? { start: r.start, end: r.end, id: r.id ?? null } : null, clip_quality: a.clip_quality ?? null };
  });
  // 初始靜止區間：第一個動作之前、結束時間最接近第一個動作的休息／靜止區間。
  let bw = null;
  if (baseline) bw = { start: baseline.start, end: baseline.end, source: baseline.source ?? 'explicit', label: baseline.label ?? null };
  else if (actions.length) {
    const first = actions[0].start;
    const before = rests.filter(x => x.end <= first + EPS).sort((a, b) => b.end - a.end)[0];
    if (before) bw = { start: before.start, end: before.end, source: before.source ?? null, label: before.label ?? null };
    else notes.push('第一個動作之前沒有靜止／休息區間，無法決定 Roll baseline 視窗（不會自行假設）');
  }
  if (!strokes.length) notes.push('沒有動作區段');
  const noRest = strokes.filter(s => !s.rest).length;
  if (noRest) notes.push(`${noRest} 次動作找不到對應的休息區段（EMG 將標示資料不足）`);
  return { strokes, baseline_window: bw, notes };
}

/**
 * 建立分段。
 * @param o.annotation {clips, roleMap}    標註專案的 clips 與使用者的標籤→角色對應
 * @param o.manual     [{id,kind,start_s,end_s,label}]
 * @param o.markers    cue 區間（cueIntervalsFromMarkers 的輸出）
 * @param o.templateStartS number|null     模板起點（秒）；null 表示不使用模板
 * @param o.prefer     指定來源（不指定則依優先順序）
 * @param o.baseline   使用者指定的 baseline 視窗 {start,end}
 * @returns {{source, baseline_window, strokes, notes, candidates, quality_labels}}
 */
export function buildSegmentation({ annotation = null, manual = [], markers = [], templateStartS = null, prefer = null, baseline = null, endS = null } = {}) {
  const cand = {};
  let qualityLabels = [], annotationSkipped = [];
  if (annotation?.clips?.length) {
    const c = clipsToIntervals(annotation.clips, annotation.roleMap ?? {});
    qualityLabels = c.quality_labels; annotationSkipped = c.skipped;
    if (c.intervals.some(x => x.kind === 'action')) cand.annotation = c.intervals;
  }
  const man = (manual ?? []).filter(x => x && (x.kind === 'action' || x.kind === 'rest') && isNum(x.start_s) && isNum(x.end_s)).map(x => ({ id: x.id ?? null, kind: x.kind, start: x.start_s, end: x.end_s, label: x.label ?? null, source: 'manual' }));
  if (man.some(x => x.kind === 'action')) cand.manual = man;
  const mk = (markers ?? []).filter(x => (x.kind === 'action' || x.kind === 'rest') && isNum(x.start_s) && isNum(x.end_s)).map(x => ({ id: null, kind: x.kind, start: x.start_s, end: x.end_s, label: x.label ?? null, source: 'markers' }));
  if (mk.some(x => x.kind === 'action')) cand.markers = mk;
  if (isNum(templateStartS)) cand.template = cueIntervalsFromTemplate(templateStartS).map(x => ({ id: null, kind: x.kind, start: x.start_s, end: x.end_s, label: x.label, source: 'template' }));

  const available = SEGMENT_SOURCES.filter(s => cand[s]);
  const chosen = prefer && cand[prefer] ? prefer : available[0] ?? null;
  const candidates = available.map(s => ({ id: s, zh: SEGMENT_SOURCE_ZH[s], n_actions: cand[s].filter(x => x.kind === 'action').length, n_rests: cand[s].filter(x => x.kind === 'rest').length }));
  const notes = [];
  if (prefer && !cand[prefer]) notes.push(`指定的分段來源 ${prefer} 沒有可用區間，改用優先順序`);
  if (annotationSkipped.length) notes.push(`標註 clips 有 ${annotationSkipped.length} 個沒有對應為動作／休息（未用於分段）`);
  if (!chosen) {
    return { source: null, source_zh: null, baseline_window: baseline ? { start: baseline.start, end: baseline.end, source: 'explicit' } : null, strokes: [], notes: [...notes, '沒有可用的動作／休息分段（沒有標註、人工區間、提示標記，也沒有模板起點）'], candidates, quality_labels: qualityLabels, template_start_s: null };
  }
  if (chosen === 'template') notes.push(`使用 ${PROTOCOL_70S.name} 模板，起點 ${templateStartS} s：只代表預定時程，未經影片或標記核對`);
  if (chosen === 'markers') notes.push('使用提示標記：是預定指令時間，不是觀察到的動作起訖');
  if (chosen !== 'annotation' && annotation?.clips?.length) notes.push('標註專案存在，但沒有被對應為動作／休息的標籤，所以未用於分段');
  const p = pairStrokes(cand[chosen], { baseline });
  // 清掉超出資料範圍的區間：不裁剪，只提醒
  if (isNum(endS)) { const out = p.strokes.filter(s => s.action.end > endS + EPS); if (out.length) notes.push(`${out.length} 次動作超出資料結尾（${endS.toFixed(2)} s），該區段資料不足`); }
  return { source: chosen, source_zh: SEGMENT_SOURCE_ZH[chosen], baseline_window: p.baseline_window, strokes: p.strokes, notes: [...notes, ...p.notes], candidates, quality_labels: qualityLabels, template_start_s: chosen === 'template' ? templateStartS : null };
}

/** 警示 vs 人工品質標籤（研究問題 4 的資料）：逐個 clip，列出與其重疊的觸發區段。 */
export function compareAlertsToLabels(episodes, qualityLabels) {
  const ov = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  return (qualityLabels ?? []).map(q => {
    const hits = (episodes ?? []).filter(e => e.triggered && (ov(e.t_from, e.t_to, q.start, q.end) > 0 || (e.t_from >= q.start && e.t_from < q.end)));
    return { clip_id: q.id, start: q.start, end: q.end, label: q.label, quality: q.quality, reviewed: q.reviewed, alert_episode_ids: hits.map(e => e.id), alert_overlap: hits.length > 0 };
  });
}
