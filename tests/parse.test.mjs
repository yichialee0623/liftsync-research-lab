import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSeries, parseToken } from '../app/analysis/parse-series.mjs';

test('逗號、空白、換行與混合分隔', () => {
  assert.deepEqual(parseSeries('1,-1').values, [1, -1]);
  assert.deepEqual(parseSeries('1 -1  2.5').values, [1, -1, 2.5]);
  assert.deepEqual(parseSeries('1, 2\n3, 4').values, [1, 2, 3, 4]);
  assert.deepEqual(parseSeries('1，2；3').values, [1, 2, 3]);
  assert.deepEqual(parseSeries('1e2, -2.5E-1, +3, .5, 4.').values, [100, -0.25, 3, 0.5, 4]);
  assert.deepEqual(parseSeries('﻿1,2').values, [1, 2]);
});

test('空輸入與空白行：沒有值、沒有錯誤', () => {
  for (const t of ['', '   ', '\n\n  \n']) { const r = parseSeries(t); assert.deepEqual(r.values, []); assert.deepEqual(r.errors, []); }
});

test('缺值：空欄位與關鍵字 = null（不是 0）', () => {
  const r = parseSeries('1,,3');
  assert.deepEqual(r.values, [1, null, 3]); assert.equal(r.missingCount, 1); assert.equal(r.errors.length, 0);
  assert.deepEqual(parseSeries('1, NA, null, NaN, -, —, 缺, 2').values, [1, null, null, null, null, null, null, 2]);
  assert.deepEqual(parseSeries(',1').values, [null, 1]);        // 開頭空欄 = 缺值
  assert.deepEqual(parseSeries('1,2,').values, [1, 2]);          // 行尾單一分隔符不產生缺值
  assert.deepEqual(parseSeries('1,2,,').values, [1, 2, null]);   // 行尾多餘者仍保留一個缺值
});

test('數字 0 保留為 0（與缺值可區分）', () => {
  const r = parseSeries('0, 0.0, -0, ,');
  assert.deepEqual(r.values.slice(0, 3), [0, 0, -0]); assert.equal(r.values[3], null);
});

test('非法輸入：回報位置與原文，不猜測', () => {
  const r = parseSeries('1, abc, 3');
  assert.equal(r.errors.length, 1);
  assert.deepEqual({ ...r.errors[0] }, { index: 1, line: 1, token: 'abc', reason: 'not_decimal_number' });
  for (const bad of ['0x10', '1_000', '1,000', 'Infinity', '-inf', '1e999', '١٢٣', '1..2', '--1', '1e']) {
    const e = parseSeries(bad.includes(',') ? bad.replace(',', ';') : bad);
    if (bad === '1,000') continue; // 逗號是分隔符 → 兩個數字，另行檢查
    assert.ok(e.errors.length >= 1, `應拒絕 ${bad}`);
  }
  assert.deepEqual(parseSeries('1,000').values, [1, 0]); // 逗號為分隔符（千分位不支援）
});

test('多行錯誤位置包含行號', () => {
  const r = parseSeries('1,2\n3,x');
  assert.equal(r.errors[0].line, 2); assert.equal(r.errors[0].index, 3);
});

test('parseToken 與非字串輸入', () => {
  assert.equal(parseToken(' 12 ').value, 12);
  assert.equal(parseToken('').kind, 'missing');
  assert.equal(parseToken('Infinity').kind, 'invalid');
  assert.equal(parseSeries(null).errors[0].reason, 'input_not_string');
  assert.equal(parseSeries(undefined).values.length, 0);
});
