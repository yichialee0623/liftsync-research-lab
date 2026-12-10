// 測試用「格式替身」：取合成範例（SYNTHETIC）中 USB 記錄器格式的兩次測量，改成不含 "SYNTHETIC" 的路徑，
// 用來測試「非合成（REAL EXPERIMENT）」路徑與日期核對。內容仍是合成數據，不是任何人體量測；只存在於測試的暫存資料夾。
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../../app/replay/zip.mjs';
import { makeZip } from '../../scripts/lib/zip-writer.mjs';
const HERE = dirname(fileURLToPath(import.meta.url));
export const SYN_ZIP = resolve(HERE, '../../app/data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip');
/** @param {string[]} runs 例如 ['run1','run2']；回傳 ZIP 位元組（內容日期為 2026-11-21，metadata 的 started_at 為準） */
export async function standinZip(runs = ['run1']) {
  const z = await openZip(new Uint8Array(readFileSync(SYN_ZIP)));
  const files = [];
  for (const e of z.entries) for (const r of runs) { const pre = `SYNTHETIC_replay_demo/2026-11-21/${r}/`; if (e.path.startsWith(pre)) files.push({ path: `exp_${r}/${e.path.slice(pre.length)}`, data: await z.read(e) }); }
  return makeZip(files);
}
