#!/usr/bin/env node
// 公開守門：確認 app/data/real-demo/ 只含「已核准」的去識別化展示資料，且與核准紀錄逐位元組相同。
//   node scripts/check-public-demo.mjs [--dir app/data/real-demo]
// 用於 CI（.github/workflows/pages.yml）與本機測試。沒有核准時只允許 catalog.json（status = not_published、measurements 為空）。
// 核准後：APPROVAL.json（含確認文字與各檔 SHA-256）＋ catalog.json（status = approved_for_public_demo）＋ files/demo-real-NN.zip；
// 每個 ZIP 再跑一次白名單稽核。其他任何檔案一律拒絕。
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openZip } from '../app/replay/zip.mjs';
import { auditDemoFiles } from './lib/real-demo.mjs';

const sha = b => createHash('sha256').update(b).digest('hex');
const walk = (dir, base = dir) => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p).split(sep).join('/')]; });

export async function checkPublicDemo(dir) {
  const problems = []; const bad = s => problems.push(s);
  dir = resolve(dir);
  if (!existsSync(join(dir, 'catalog.json'))) return ['缺少 catalog.json'];
  let cat; try { cat = JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8')); } catch { return ['catalog.json 不是有效 JSON']; }
  if (cat.schema !== 'liftsync-real-demo-v1') bad('catalog.schema 不符');
  const files = walk(dir);
  const list = Array.isArray(cat.measurements) ? cat.measurements : [];
  if (cat.status === 'not_published') {
    if (list.length) bad('status=not_published 但 measurements 不是空的');
    const extra = files.filter(f => f !== 'catalog.json'); if (extra.length) bad(`尚未核准，不得有其他檔案：${extra.join('、')}`);
    return problems;
  }
  if (cat.status !== 'approved_for_public_demo') { bad(`catalog.status 必須是 not_published 或 approved_for_public_demo（目前：${cat.status}）`); return problems; }
  // 已核准
  if (!existsSync(join(dir, 'APPROVAL.json'))) { bad('缺少 APPROVAL.json（沒有核准紀錄不得公開）'); return problems; }
  let ap; try { ap = JSON.parse(readFileSync(join(dir, 'APPROVAL.json'), 'utf8')); } catch { bad('APPROVAL.json 不是有效 JSON'); return problems; }
  if (ap.approved !== true || typeof ap.consent_text !== 'string' || ap.consent_text.trim().length < 10 || !Number.isFinite(Date.parse(ap.approved_at))) bad('APPROVAL.json 缺少明確的核准欄位（approved、consent_text、approved_at）');
  const allowed = new Set(['catalog.json', 'APPROVAL.json', ...list.map(e => e.file)]);
  for (const f of files) if (!allowed.has(f)) bad(`不允許的檔案：${f}`);
  for (const f of files) if (f.startsWith('files/') && !/^files\/demo-real-\d{2}\.zip$/.test(f)) bad(`檔名不符：${f}`);
  if (!list.length) bad('已核准但 measurements 是空的');
  const approvedFiles = new Map((ap.files ?? []).map(x => [x.path, x]));
  for (const e of list) {
    if (!/^demo-real-\d{2}$/.test(e.id) || e.file !== `files/${e.id}.zip`) { bad(`${e.id}：id／file 格式不符`); continue; }
    if (!existsSync(join(dir, e.file))) { bad(`${e.id}：缺少 ${e.file}`); continue; }
    const buf = readFileSync(join(dir, e.file));
    if (sha(buf) !== e.sha256 || buf.length !== e.bytes) bad(`${e.id}：與 catalog 的 SHA-256／大小不符`);
    const a = approvedFiles.get(e.file); if (!a || a.sha256 !== sha(buf)) bad(`${e.id}：與核准紀錄（APPROVAL.json）的 SHA-256 不符，檔案在核准後被改過或未經核准`);
    try {
      const z = await openZip(new Uint8Array(buf)); const fs = []; for (const en of z.entries) fs.push({ path: en.path, data: await z.read(en) });
      const au = auditDemoFiles(fs); for (const p of au.problems) bad(`${e.id}：${p.file}：${p.problem}`);
      const meta = JSON.parse(new TextDecoder().decode(fs.find(f => f.path === 'metadata.json')?.data ?? new Uint8Array()));
      if (meta.session_id !== e.id) bad(`${e.id}：ZIP 內展示編號與 catalog 不符`);
    } catch (err) { bad(`${e.id}：ZIP 無法稽核（${String(err.message ?? err).slice(0, 80)}）`); }
  }
  const approvedSet = new Set(list.map(e => e.file)); for (const p of approvedFiles.keys()) if (!approvedSet.has(p)) bad(`核准紀錄列出但 catalog 沒有：${p}`);
  return problems;
}

// 整個 app/ 內不得出現其他 ZIP：只允許 SYNTHETIC_* 與 data/real-demo/files/demo-real-NN.zip
export function strayZips(appDir) {
  appDir = resolve(appDir);
  return walk(appDir).filter(f => /\.zip$/i.test(f) && !/(^|\/)SYNTHETIC_[^/]+\.zip$/.test(f) && !/^data\/real-demo\/files\/demo-real-\d{2}\.zip$/.test(f));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--dir'); const dir = i > 0 ? process.argv[i + 1] : join(fileURLToPath(new URL('..', import.meta.url)), 'app/data/real-demo');
  const problems = await checkPublicDemo(dir);
  const stray = strayZips(join(dir, '../..'));
  for (const s of stray) problems.push(`app/ 內出現未核准的 ZIP：${s}`);
  if (problems.length) { console.error('公開守門未通過：\n' + problems.map(p => '  - ' + p).join('\n')); process.exit(1); }
  const cat = JSON.parse(readFileSync(join(resolve(dir), 'catalog.json'), 'utf8'));
  console.log(`公開守門通過：real-demo 狀態 ${cat.status}（${cat.measurements.length} 筆）；app/ 內沒有其他 ZIP。`);
}
