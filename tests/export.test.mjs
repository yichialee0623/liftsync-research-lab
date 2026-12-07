import test from 'node:test';
import assert from 'node:assert/strict';
import { safeCell, toCSV, safeFilename } from '../app/core/export.mjs';
import { provenanceBlock, SOURCE_KIND } from '../app/domain/provenance.mjs';

test('CSV 公式注入防護：文字欄以 ＇ 前綴；數值負號保留', () => {
  assert.equal(safeCell('=1+1'), "'=1+1"); assert.equal(safeCell('+cmd'), "'+cmd"); assert.equal(safeCell('-2+3'), "'-2+3");
  assert.equal(safeCell('@SUM(A1)'), "'@SUM(A1)"); assert.equal(safeCell('\tx'), "'\tx");
  assert.equal(safeCell(-5), '-5'); assert.equal(safeCell(0), '0'); assert.equal(safeCell(1.5e-7), '1.5e-7');
});
test('CSV：null/undefined/NaN/Infinity → 空欄（缺值不是 0）；含逗號引號換行者加引號', () => {
  assert.equal(safeCell(null), ''); assert.equal(safeCell(undefined), ''); assert.equal(safeCell(NaN), ''); assert.equal(safeCell(Infinity), '');
  assert.equal(safeCell('a,b'), '"a,b"'); assert.equal(safeCell('say "hi"'), '"say ""hi"""'); assert.equal(safeCell('x\ny'), '"x\ny"');
  assert.equal(toCSV(['a', 'b'], [[1, null], [0, '=x']]), "a,b\r\n1,\r\n0,'=x\r\n");
});
test('檔名安全化', () => {
  assert.ok(!/[\/\\]/.test(safeFilename('../../etc/passwd'))); // 不含路徑分隔符
  assert.ok(!safeFilename('../../etc/passwd').startsWith('.'));
  assert.ok(!/[\/\\]/.test(safeFilename('a/b\\c')));
  assert.ok(!safeFilename('.hidden').startsWith('.'));
  assert.ok(safeFilename('x'.repeat(500)).length <= 120);
});
test('來源標記區塊：synthetic / user_entered', () => {
  const s = provenanceBlock(SOURCE_KIND.SYNTHETIC), u = provenanceBlock(SOURCE_KIND.USER_ENTERED);
  assert.equal(s.source_kind, 'synthetic'); assert.equal(s.export_permission, 'synthetic'); assert.equal(s.contains_human_measurement, false);
  assert.match(s.notice, /SYNTHETIC/);
  assert.equal(u.source_kind, 'user_entered'); assert.equal(u.export_permission, 'private'); assert.match(u.notice, /未驗證/);
});
