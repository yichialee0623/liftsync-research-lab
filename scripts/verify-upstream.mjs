#!/usr/bin/env node
// E01：固定來源與隔離驗證（唯讀）。
//   node scripts/verify-upstream.mjs --upstream <clone 目錄> --baseline <baseline 目錄> [--sha <40 hex>] [--out verification/upstream_integrity.json]
// 檢查：HEAD == 固定 SHA；工作樹乾淨；追蹤檔案數 71；baseline 逐檔與 git blob 的 SHA-256 一致；
//       目錄間無符號/硬連結；Data Lab 專案不在上游目錄內、與上游檔案無逐位元相同者；上游 remote 未被改動。
// 不寫入上游或 baseline；不連線網路。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve, join, relative, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const HERE = dirname(fileURLToPath(import.meta.url)), PROJECT = resolve(HERE, '..');
const SHA = arg('sha', 'd8d25190e1e2e69d2a576d924f7cc4c30dedfe2b');
const UP = resolve(arg('upstream', join(PROJECT, '../reference/upstream'))), BASE = resolve(arg('baseline', join(PROJECT, '../reference/baseline')));
const OUT = resolve(arg('out', join(PROJECT, 'verification/upstream_integrity.json')));
const git = (...a) => execFileSync('git', ['-C', UP, '-c', 'core.quotepath=off', ...a], { encoding: 'utf8' });
const gitBuf = (...a) => execFileSync('git', ['-C', UP, ...a], { maxBuffer: 1 << 28 });
const sha256 = b => createHash('sha256').update(b).digest('hex');
const walk = (d, out = []) => { for (const n of readdirSync(d)) { if (n === '.git') continue; const p = join(d, n), st = lstatSync(p); st.isDirectory() ? walk(p, out) : out.push(p); } return out; };

const checks = []; const add = (id, name, pass, detail) => { checks.push({ id, name, pass, detail }); console.log(pass ? '  ✔' : '  ✖', id, name, detail ? `— ${detail}` : ''); };

const head = git('rev-parse', 'HEAD').trim();
add('E01.1', '上游 HEAD 等於固定 SHA', head === SHA, head);
const status = git('status', '--porcelain', '--untracked-files=all').trim();
add('E01.2', '上游 git status 乾淨（無修改、無未追蹤檔）', status === '', status || 'clean');
const tracked = git('ls-files', '-z').split('\0').filter(Boolean);
add('E01.3', '上游追蹤檔案數 = 71', tracked.length === 71, String(tracked.length));
const baseFiles = walk(BASE);
add('E01.4', 'baseline 檔案數 = 71', baseFiles.length === 71, String(baseFiles.length));
const mism = [], missing = [];
const records = [];
for (const f of tracked) {
  const blob = gitBuf('show', `${SHA}:${f}`), a = sha256(blob);
  let b = null; try { b = sha256(readFileSync(join(BASE, f))); } catch { missing.push(f); }
  if (b !== null && a !== b) mism.push(f);
  records.push({ path: f, bytes: blob.length, sha256: a });
}
add('E01.5', 'baseline 71 檔與 commit 內容逐檔 SHA-256 相符', !mism.length && !missing.length, mism.length || missing.length ? `不符 ${mism.join(',')} 缺 ${missing.join(',')}` : '71/71');

const links = [];
for (const root of [UP, BASE]) for (const f of walk(root)) { const st = lstatSync(f); if (st.isSymbolicLink()) links.push(`symlink:${f}`); }
const inodes = new Map();
for (const f of baseFiles) { const st = lstatSync(f); if (st.nlink > 1) links.push(`hardlink(nlink=${st.nlink}):${f}`); inodes.set(`${st.dev}:${st.ino}`, f); }
const shared = walk(UP).filter(f => { const st = lstatSync(f); return inodes.has(`${st.dev}:${st.ino}`); });
add('E01.6', '上游與 baseline 目錄間無符號連結／硬連結', !links.length && !shared.length, [...links, ...shared].join(',') || 'none');

const projReal = realpathSync(PROJECT), upReal = realpathSync(UP), baseReal = realpathSync(BASE);
const inside = (c, p) => c === p || c.startsWith(p + sep);
add('E01.7', 'Data Lab 專案目錄不在上游或 baseline 目錄之內（反之亦然）', ![[projReal, upReal], [projReal, baseReal], [upReal, projReal], [baseReal, projReal]].some(([c, p]) => inside(c, p)), `${projReal}`);

const upHashes = new Map(records.map(r => [r.sha256, r.path]));
const dup = [];
for (const f of walk(PROJECT)) { const r = relative(PROJECT, f); if (/^(\.git|docs\/handoff|deliverables|verification)(\/|$)/.test(r)) continue; if (lstatSync(f).size === 0) continue; const h = sha256(readFileSync(f)); if (upHashes.has(h)) dup.push(`${r}=${upHashes.get(h)}`); }
add('E01.8', 'Data Lab 沒有任何檔案與上游檔案逐位元相同（不混入上游程式碼）', !dup.length, dup.join(',') || 'none');

const remotes = git('remote', '-v').trim();
add('E01.9', '上游 remote 仍為公開上游 URL，未新增 fork／其他 remote', /^origin\s+https:\/\/github\.com\/janet20030402-hue\/Muscle-Mentor(\.git)?\s+\(fetch\)/m.test(remotes) && remotes.split('\n').every(l => l.startsWith('origin\t') || l.startsWith('origin ')), remotes.replace(/\s+/g, ' '));
let detached = false; try { git('symbolic-ref', '-q', 'HEAD'); } catch { detached = true; }
const localOnly = git('rev-list', '--count', '--branches', '--not', '--remotes').trim();
add('E01.10', '上游為 detached HEAD，且沒有任何本地獨有的提交（未提交、未建立分支）', detached && localOnly === '0', `detached=${detached}, local-only commits=${localOnly}`);

const report = { verified_at: new Date().toISOString(), upstream: 'https://github.com/janet20030402-hue/Muscle-Mentor', pinned_commit: SHA, tracked_files: tracked.length, summary: { pass: checks.filter(c => c.pass).length, fail: checks.filter(c => !c.pass).length }, checks, files: records };
mkdirSync(dirname(OUT), { recursive: true }); writeFileSync(OUT, JSON.stringify(report, null, 1) + '\n');
console.log(`\n上游完整性：${report.summary.pass}/${checks.length} 通過 → ${relative(PROJECT, OUT)}`);
process.exit(report.summary.fail ? 1 : 0);
