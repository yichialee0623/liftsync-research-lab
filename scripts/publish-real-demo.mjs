#!/usr/bin/env node
// 把「已審核」的去識別化展示資料複製到 app/data/real-demo/。必須有明確的同意確認文字，沒有就拒絕。
//   node scripts/publish-real-demo.mjs --consent-confirmed "<誰、何時、確認了什麼>" [--candidate data-private/public-candidate/real-demo] [--dest app/data/real-demo]
// 前置條件（缺一不可）：
//   1. <candidate>/../_review/audit.json：all_ok = true
//   2. <candidate>/../_review/consistency.md：「不一致：0」，且比 catalog.json 新（先跑過 scripts/check-real-demo.mjs）
//   3. --consent-confirmed 文字至少 10 個字（記錄在 APPROVAL.json，之後公開守門會檢查它存在）
// 只複製檔案；不 git add、不 commit、不 push、不部署。commit／push 由人決定。
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { checkPublicDemo } from './check-public-demo.mjs';

const a = process.argv.slice(2);
const opt = (k, d = null) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : d; };
const cand = resolve(opt('candidate', 'data-private/public-candidate/real-demo')), dest = resolve(opt('dest', 'app/data/real-demo'));
const consent = (opt('consent-confirmed') ?? '').trim();
const die = (m, c = 2) => { console.error(m); process.exit(c); };
if (consent.length < 10) die('拒絕：需要 --consent-confirmed "<誰、何時、確認了什麼>"（至少 10 個字）。團隊與受測者同意之前不會公開任何資料。');
const review = join(cand, '..', '_review');
if (!existsSync(join(cand, 'catalog.json'))) die(`找不到候選資料：${cand}`);
let audit; try { audit = JSON.parse(readFileSync(join(review, 'audit.json'), 'utf8')); } catch { die('找不到稽核結果 _review/audit.json（請先執行 scripts/build-real-demo.mjs）'); }
if (audit.all_ok !== true) die('稽核未通過（audit.json all_ok ≠ true），不公開。');
const cp = join(review, 'consistency.md');
if (!existsSync(cp)) die('找不到一致性報告 _review/consistency.md（請先執行 scripts/check-real-demo.mjs）。');
if (!/不一致：0\b/.test(readFileSync(cp, 'utf8'))) die('一致性報告顯示有不一致，不公開。');
if (statSync(cp).mtimeMs < statSync(join(cand, 'catalog.json')).mtimeMs) die('一致性報告比候選資料舊，請重新執行 scripts/check-real-demo.mjs。');

const sha = b => createHash('sha256').update(b).digest('hex');
const cat = JSON.parse(readFileSync(join(cand, 'catalog.json'), 'utf8'));
const prev = existsSync(join(dest, 'catalog.json')) ? readFileSync(join(dest, 'catalog.json')) : null; // 失敗時還原（預設是「尚未公開」的空 catalog）
rmSync(dest, { recursive: true, force: true }); mkdirSync(join(dest, 'files'), { recursive: true });
const files = [];
for (const e of cat.measurements) { copyFileSync(join(cand, e.file), join(dest, e.file)); const b = readFileSync(join(dest, e.file)); files.push({ path: e.file, bytes: b.length, sha256: sha(b) }); }
const pub = { ...cat, status: 'approved_for_public_demo' };
writeFileSync(join(dest, 'catalog.json'), JSON.stringify(pub, null, 2) + '\n');
writeFileSync(join(dest, 'APPROVAL.json'), JSON.stringify({ approved: true, approved_at: new Date().toISOString(), consent_text: consent, demo_version: cat.version, rules_version: cat.rules_version, files }, null, 2) + '\n');
const problems = await checkPublicDemo(dest);
if (problems.length) { rmSync(dest, { recursive: true, force: true }); if (prev) { mkdirSync(dest, { recursive: true }); writeFileSync(join(dest, 'catalog.json'), prev); } die('複製後的公開守門未通過，已還原：\n' + problems.map(p => '  - ' + p).join('\n'), 1); }
console.log(`已複製 ${files.length} 個展示 ZIP 到 ${dest}（公開守門通過）。尚未 commit／push，尚未部署。`);
