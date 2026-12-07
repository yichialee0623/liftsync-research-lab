// 數列輸入解析（純函式，無 DOM）。
// 語意：缺值 ≠ 0。缺值以 null 表示；非法字元回報位置，不猜測、不補值。
//
// 分隔規則（顯示於 UI）：
//   1. 以換行分行，空白行忽略。
//   2. 該行含逗號或分號（含全形 ，；）→ 以這些符號分欄，欄與欄之間的空欄位 = 缺值；
//      行尾單一多餘分隔符不產生缺值。
//   3. 否則以空白分欄。
//   4. 缺值關鍵字：NaN、NA、N/A、null、none、missing、-、—、缺。
//   5. 數字只接受十進位（可有正負號、小數點、科學記號）；Infinity、十六進位、千分位一律視為非法。

export const MISSING_TOKENS = ['nan', 'na', 'n/a', 'null', 'none', 'missing', '-', '—', '缺'];
const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

export function parseToken(raw) {
  const token = String(raw).trim();
  if (token === '') return { kind: 'missing', reason: 'empty' };
  if (MISSING_TOKENS.includes(token.toLowerCase())) return { kind: 'missing', reason: 'keyword' };
  if (!NUMBER_RE.test(token)) return { kind: 'invalid', reason: 'not_decimal_number' };
  const v = Number(token);
  if (!Number.isFinite(v)) return { kind: 'invalid', reason: 'not_finite' };
  return { kind: 'number', value: v };
}

/**
 * @param {string} text
 * @returns {{values:(number|null)[], errors:{index:number,line:number,token:string,reason:string}[], missingCount:number}}
 */
export function parseSeries(text) {
  const values = [];
  const errors = [];
  if (typeof text !== 'string') return { values, errors: [{ index: 0, line: 0, token: '', reason: 'input_not_string' }], missingCount: 0 };
  const lines = text.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  lines.forEach((line, li) => {
    if (line.trim() === '') return;
    let parts;
    if (/[,;，；]/.test(line)) {
      parts = line.split(/[,;，；]/);
      if (parts.length > 1 && parts[parts.length - 1].trim() === '') parts.pop(); // 行尾單一分隔符
    } else {
      parts = line.trim().split(/\s+/);
    }
    for (const part of parts) {
      const t = parseToken(part);
      if (t.kind === 'number') values.push(t.value);
      else if (t.kind === 'missing') values.push(null);
      else {
        errors.push({ index: values.length, line: li + 1, token: part.trim(), reason: t.reason });
        values.push(null); // 位置占位；有 errors 時呼叫端不應進行計算
      }
    }
  });
  const missingCount = values.filter(v => v === null).length - errors.length;
  return { values, errors, missingCount };
}
