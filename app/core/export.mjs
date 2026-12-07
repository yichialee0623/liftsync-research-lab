// 匯出工具：CSV 公式注入防護（試算表安全輸出）、純文字下載。純函式部分可在 Node 測試。
const FORMULA_START = /^[=+\-@\t\r]/;

/** 文字欄位的試算表安全化：以 ' 開頭避免被當成公式。數值（number 型別）不處理，保留負號。 */
export function safeCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  let s = String(v);
  if (FORMULA_START.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}
export function toCSV(headers, rows) {
  return [headers, ...rows].map(r => r.map(safeCell).join(',')).join('\r\n') + '\r\n';
}
/** 檔名安全化：只保留英數、底線、連字號、點。 */
export function safeFilename(name) { return String(name).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_').slice(0, 120); }

/** 瀏覽器端下載（需要 DOM）。 */
export function downloadText(filename, mime, text, doc = globalThis.document) {
  const blob = new Blob([text], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url; a.download = safeFilename(filename); a.rel = 'noopener';
  doc.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
