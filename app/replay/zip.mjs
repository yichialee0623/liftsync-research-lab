// 最小 ZIP 讀取器（零依賴）。只做「讀」：不寫入磁碟、不執行任何內容。
//   * 以中央目錄索引；內容延遲解壓（影片等大檔不會被讀入記憶體，除非明確要求）。
//   * 支援 stored（0）與 deflate（8，使用平台的 DecompressionStream('deflate-raw')）。
//   * 拒絕：加密、ZIP64、其他壓縮方法、含 ".." 或絕對路徑的條目（略過並列出原因，不會中止整個 ZIP）。
//   * 防炸彈：解壓時逐塊計數，超過上限立即中止；同時以 CRC-32 驗證內容完整性。
// 資料來源以 {size, read(offset, length)} 抽象，因此 Node 的 Uint8Array 與瀏覽器的 File（slice）共用同一份程式。

export const ZIP_LIMITS = Object.freeze({
  max_entries: 5000,
  max_entry_bytes: 64 * 1024 * 1024,        // 單一條目解壓後上限（感測資料 CSV／JSON）
  max_blob_bytes: 2 * 1024 * 1024 * 1024,    // 影片等「按需取出」的條目上限
  max_total_declared_bytes: 8 * 1024 * 1024 * 1024,
});

export class ZipError extends Error {
  constructor(message, detail = null) { super(message); this.name = 'ZipError'; this.detail = detail; }
}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** 資料來源：Uint8Array 或瀏覽器 File／Blob。 */
export function sourceFrom(input) {
  if (input instanceof Uint8Array) return { size: input.length, read: async (o, n) => input.subarray(o, o + n) };
  if (typeof Blob !== 'undefined' && input instanceof Blob) return { size: input.size, read: async (o, n) => new Uint8Array(await input.slice(o, o + n).arrayBuffer()), blob: input };
  throw new ZipError('不支援的 ZIP 來源（需要 Uint8Array 或 File）。');
}

let CRC_TABLE = null;
export function crc32(bytes, crc = 0) {
  if (!CRC_TABLE) { CRC_TABLE = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; } }
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

/** 正規化條目路徑；不安全者回傳 null（略過）。 */
export function safePath(raw) {
  const p = String(raw).replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\0')) return null;
  const parts = p.split('/').filter(x => x !== '');
  if (parts.some(x => x === '..')) return null;
  return parts.join('/');
}

function decodeName(bytes, utf8Flag) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { if (utf8Flag) throw new ZipError('檔名標示為 UTF-8 但內容無效。'); return new TextDecoder('latin1').decode(bytes); }
}

/** 開啟 ZIP，回傳條目索引與讀取函式。 */
export async function openZip(input, limits = {}) {
  const L = { ...ZIP_LIMITS, ...limits };
  const src = sourceFrom(input);
  if (src.size < 22) throw new ZipError('檔案太小，不是有效的 ZIP。');
  const tailLen = Math.min(src.size, 22 + 65535);
  const tail = await src.read(src.size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ZipError('找不到 ZIP 結尾記錄（可能不是 ZIP，或檔案不完整）。');
  const total = u16(tail, eocd + 10), cdSize = u32(tail, eocd + 12), cdOffset = u32(tail, eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipError('這是 ZIP64 格式（檔案或條目超過 4 GB／65535 個），本工具不支援。請改用較小的 ZIP，或先分開壓縮影片。');
  if (total > L.max_entries) throw new ZipError(`ZIP 內有 ${total} 個條目，超過上限 ${L.max_entries}。`);
  if (cdOffset + cdSize > src.size) throw new ZipError('中央目錄範圍超出檔案大小（ZIP 損毀）。');
  const cd = await src.read(cdOffset, cdSize);
  const entries = [], skipped = [];
  let p = 0, declared = 0;
  while (p + 46 <= cd.length && u32(cd, p) === 0x02014b50) {
    const flags = u16(cd, p + 8), method = u16(cd, p + 10), dosTime = u16(cd, p + 12), dosDate = u16(cd, p + 14), crc = u32(cd, p + 16);
    const csize = u32(cd, p + 20), usize = u32(cd, p + 24), nlen = u16(cd, p + 28), xlen = u16(cd, p + 30), clen = u16(cd, p + 32), off = u32(cd, p + 42);
    const rawName = decodeName(cd.subarray(p + 46, p + 46 + nlen), !!(flags & 0x800));
    p += 46 + nlen + xlen + clen;
    if (rawName.endsWith('/')) continue;                          // 目錄
    const path = safePath(rawName);
    const base = path?.split('/').pop() ?? '';
    if (!path) { skipped.push({ path: rawName, reason: '不安全的路徑（含 ".."、絕對路徑或磁碟代號），已略過' }); continue; }
    if (path.startsWith('__MACOSX/') || base === '.DS_Store' || base.startsWith('._')) continue;   // 作業系統中繼檔
    if (flags & 1) { skipped.push({ path, reason: '已加密，無法讀取' }); continue; }
    if (method !== 0 && method !== 8) { skipped.push({ path, reason: `壓縮方法 ${method} 不支援（僅支援 stored 與 deflate）` }); continue; }
    if (usize === 0xffffffff || csize === 0xffffffff || off === 0xffffffff) { skipped.push({ path, reason: 'ZIP64 條目，不支援' }); continue; }
    declared += usize;
    const year = 1980 + (dosDate >> 9), month = (dosDate >> 5) & 15, day = dosDate & 31, hh = dosTime >> 11, mm = (dosTime >> 5) & 63, ss = (dosTime & 31) * 2;
    const modified = month >= 1 && month <= 12 && day >= 1 ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : null;
    entries.push({ path, name: base, dir: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', size: usize, compressed_size: csize, method, crc32: crc, offset: off, modified_dos_local: modified });
  }
  if (declared > L.max_total_declared_bytes) throw new ZipError(`ZIP 宣告的解壓後總大小 ${(declared / 2 ** 30).toFixed(1)} GiB 超過上限。`);
  if (entries.length + skipped.length === 0) throw new ZipError('ZIP 內沒有任何檔案。');

  async function dataRange(e) {
    const lh = await src.read(e.offset, 30);
    if (lh.length < 30 || u32(lh, 0) !== 0x04034b50) throw new ZipError(`條目 ${e.path} 的區域標頭損毀。`);
    const start = e.offset + 30 + u16(lh, 26) + u16(lh, 28);
    if (start + e.compressed_size > src.size) throw new ZipError(`條目 ${e.path} 的資料超出檔案範圍（ZIP 不完整）。`);
    return [start, e.compressed_size];
  }
  async function inflate(compressed, limit, path) {
    if (typeof DecompressionStream === 'undefined') throw new ZipError('此環境沒有 DecompressionStream，無法解壓 deflate 條目。');
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader(); const chunks = []; let n = 0;
    for (;;) {
      let r; try { r = await reader.read(); } catch (e) { throw new ZipError(`條目 ${path} 解壓失敗：${String(e.message).slice(0, 80)}`); }
      if (r.done) break;
      n += r.value.length;
      if (n > limit) { await reader.cancel(); throw new ZipError(`條目 ${path} 解壓後超過上限 ${(limit / 1048576).toFixed(0)} MB（可能是壓縮炸彈）。`); }
      chunks.push(r.value);
    }
    const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }
  /** 取出條目內容（Uint8Array），驗證長度與 CRC-32。 */
  async function read(e, { maxBytes = L.max_entry_bytes } = {}) {
    if (e.size > maxBytes) throw new ZipError(`條目 ${e.path} 解壓後 ${(e.size / 1048576).toFixed(1)} MB，超過 ${(maxBytes / 1048576).toFixed(0)} MB 上限。`);
    const [start, len] = await dataRange(e);
    const raw = await src.read(start, len);
    const out = e.method === 0 ? raw : await inflate(raw, maxBytes, e.path);
    if (out.length !== e.size) throw new ZipError(`條目 ${e.path} 長度與目錄宣告不符（${out.length} ≠ ${e.size}）。`);
    if (crc32(out) !== e.crc32) throw new ZipError(`條目 ${e.path} 的 CRC-32 不符（內容損毀）。`);
    return out;
  }
  /** 影片等大檔：回傳 Blob（stored 時直接切片，不載入記憶體；deflate 時才解壓）。需要瀏覽器 Blob。 */
  async function blob(e, mime = 'application/octet-stream') {
    if (typeof Blob === 'undefined') throw new ZipError('此環境沒有 Blob。');
    if (e.size > L.max_blob_bytes) throw new ZipError(`條目 ${e.path} 超過 ${(L.max_blob_bytes / 2 ** 30).toFixed(0)} GiB 上限。`);
    const [start, len] = await dataRange(e);
    if (e.method === 0 && src.blob) return src.blob.slice(start, start + len, mime);
    const raw = await src.read(start, len);
    return new Blob([e.method === 0 ? raw : await inflate(raw, L.max_blob_bytes, e.path)], { type: mime });
  }
  return { entries, skipped, read, blob, declared_bytes: declared };
}
