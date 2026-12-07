// 計算過程說明（純函式）：把 summarize() 的結果展開成「代入數字的步驟」，供 UI 顯示與測試。
// 長數列只列前 MAX_LIST 項，其餘以「…共 N 個」標示（不改變計算，只影響顯示）。
import { fmt, sortedValid, splitValid } from './stats.mjs';

export const MAX_LIST = 16;
const list = (arr, f = v => fmt(v, 8)) => arr.length <= MAX_LIST ? arr.map(f).join(', ') : arr.slice(0, MAX_LIST).map(f).join(', ') + `, …（共 ${arr.length} 個）`;
const paren = v => (v < 0 ? `(${fmt(v, 8)})` : fmt(v, 8));

/** @returns {{key:string,title:string,value:number|null,reason:string|null,unit:string,lines:string[]}[]} */
export function explainSummary(values, s) {
  const valid = sortedValid(values).length ? values.filter(v => typeof v === 'number' && Number.isFinite(v)) : [];
  const sorted = valid.slice().sort((a, b) => a - b), n = valid.length;
  const out = [];
  const na = (key, title, r, unit = '') => out.push({ key, title, value: null, reason: r.reason, unit, lines: [`不可得：${r.reason}`] });
  const head = [`輸入共 ${s.n_total} 個，有效 ${s.n_valid} 個，缺值 ${s.n_missing} 個（缺值不補 0，不進入計算）`];

  if (s.mean.value === null) na('mean', '均值 mean', s.mean); else out.push({ key: 'mean', title: '均值 mean', value: s.mean.value, reason: null, unit: '',
    lines: [...head, `Σ = ${valid.map(paren).slice(0, MAX_LIST).join(' + ')}${n > MAX_LIST ? ' + …' : ''} = ${fmt(valid.reduce((a, b) => a + b, 0), 10)}`, `mean = Σ / n = ${fmt(valid.reduce((a, b) => a + b, 0), 10)} / ${n} = ${fmt(s.mean.value, 10)}`] });

  if (s.median.value === null) na('median', '中位數 median', s.median); else out.push({ key: 'median', title: '中位數 median', value: s.median.value, reason: null, unit: '',
    lines: [`排序後：${list(sorted)}`, n % 2 ? `n = ${n}（奇數）→ 取第 ${(n + 1) / 2} 個 = ${fmt(s.median.value, 10)}` : `n = ${n}（偶數）→ 取第 ${n / 2}、${n / 2 + 1} 個的平均 = (${fmt(sorted[n / 2 - 1])} + ${fmt(sorted[n / 2])}) / 2 = ${fmt(s.median.value, 10)}`] });

  if (s.std_sample.value === null) na('std_sample', '樣本標準差 sample std（ddof=1）', s.std_sample); else {
    const m = s.mean.value, ss = valid.reduce((a, v) => a + (v - m) ** 2, 0);
    out.push({ key: 'std_sample', title: '樣本標準差 sample std（ddof=1）', value: s.std_sample.value, reason: null, unit: '',
      lines: [`mean = ${fmt(m, 10)}`, `Σ(v_i − mean)² = ${list(valid.map(v => (v - m) ** 2), v => fmt(v, 8)).replaceAll(', ', ' + ')} = ${fmt(ss, 10)}`, `分母 n − 1 = ${n} − 1 = ${n - 1}`, `std = √( ${fmt(ss, 10)} / ${n - 1} ) = ${fmt(s.std_sample.value, 10)}`] });
  }

  if (s.iqr.value === null) na('iqr', 'IQR（四分位距）', s.iqr); else {
    const f = (p, q) => { const h = (n - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
      return lo === hi ? `h = (n−1)·${p} = ${fmt(h)} → s[${lo}] = ${fmt(q, 10)}`
        : `h = (n−1)·${p} = ${fmt(h)} → s[${lo}] + ${fmt(h - lo)}·(s[${hi}] − s[${lo}]) = ${paren(sorted[lo])} + ${fmt(h - lo)}·(${paren(sorted[hi])} − ${paren(sorted[lo])}) = ${fmt(q, 10)}`; };
    out.push({ key: 'iqr', title: 'IQR（四分位距，線性插值 R-7）', value: s.iqr.value, reason: null, unit: '',
      lines: [`排序後 s（索引從 0）：${list(sorted)}`, `Q1：${f(0.25, s.q1.value)}`, `Q3：${f(0.75, s.q3.value)}`, `IQR = Q3 − Q1 = ${paren(s.q3.value)} − ${paren(s.q1.value)} = ${fmt(s.iqr.value, 10)}`, `插值法：${s.iqr_method}`] });
  }

  const xs = (s.x ?? []).filter(v => typeof v === 'number' && Number.isFinite(v));
  const basisLine = s.input_semantics === 'adc_counts_with_baseline' ? `x_i = 輸入 − baseline（baseline = ${fmt(s.baseline_used)}）：${list(xs)}` : `輸入即為相對基準值 x_i：${list(xs)}`;
  if (s.mav.value === null) na('mav', 'MAV', s.mav, 'ADC counts'); else out.push({ key: 'mav', title: 'MAV = mean(|x_i|)', value: s.mav.value, reason: null, unit: 'ADC counts',
    lines: [basisLine, `Σ|x_i| = ${list(xs.map(Math.abs)).replaceAll(', ', ' + ')} = ${fmt(xs.reduce((a, v) => a + Math.abs(v), 0), 10)}`, `MAV = ${fmt(xs.reduce((a, v) => a + Math.abs(v), 0), 10)} / ${xs.length} = ${fmt(s.mav.value, 10)}`] });
  if (s.rms.value === null) na('rms', 'RMS', s.rms, 'ADC counts'); else {
    const sq = xs.reduce((a, v) => a + v * v, 0);
    out.push({ key: 'rms', title: 'RMS = √mean(x_i²)', value: s.rms.value, reason: null, unit: 'ADC counts',
      lines: [basisLine, `Σx_i² = ${list(xs.map(v => v * v)).replaceAll(', ', ' + ')} = ${fmt(sq, 10)}`, `RMS = √( ${fmt(sq, 10)} / ${xs.length} ) = ${fmt(s.rms.value, 10)}`] });
  }
  return out;
}
