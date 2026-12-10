// 最小 ZIP 寫入器（測試與合成資料產生用，不進入網頁）。可重現：固定 DOS 時間、固定壓縮等級、固定順序。
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../app/replay/zip.mjs';

const w16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const w32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

/**
 * @param {{path:string, data:Uint8Array|string, method?:0|8, flags?:number}[]} files
 * @param {{dosDate?:number, dosTime?:number}} [opts]
 */
export function makeZip(files, { dosDate = ((2026 - 1980) << 9) | (11 << 5) | 21, dosTime = 0 } = {}) {
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const data = Buffer.from(typeof f.data === 'string' ? new TextEncoder().encode(f.data) : f.data);
    const method = f.method ?? 8;
    const body = method === 8 ? deflateRawSync(data, { level: 9 }) : data;
    const name = Buffer.from(f.path, 'utf8');
    const flags = (f.flags ?? 0) | 0x800;
    const crc = crc32(data);
    const local = Buffer.concat([w32(0x04034b50), w16(20), w16(flags), w16(method), w16(dosTime), w16(dosDate), w32(crc), w32(body.length), w32(data.length), w16(name.length), w16(0), name]);
    parts.push(local, body);
    central.push(Buffer.concat([w32(0x02014b50), w16(20), w16(20), w16(flags), w16(method), w16(dosTime), w16(dosDate), w32(crc), w32(body.length), w32(data.length), w16(name.length), w16(0), w16(0), w16(0), w16(0), w32(0), w32(offset), name]));
    offset += local.length + body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.concat([w32(0x06054b50), w16(0), w16(0), w16(files.length), w16(files.length), w32(cd.length), w32(offset), w16(0)]);
  return new Uint8Array(Buffer.concat([...parts, cd, eocd]));
}
