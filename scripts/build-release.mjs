#!/usr/bin/env node
// 產生可攜交付包並重新解壓驗證。只打包「已提交（git archive HEAD）」的檔案：
//   → 不含 reference/（上游 clone）、data-private/、deliverables/、憑證、node_modules。
// 輸出（deliverables/）：<name>.zip、<name>.zip.sha256、<name>.gitbundle、<name>.gitbundle.sha256、
//   <name>.SOURCE_SHA256SUMS.txt（ZIP 內容逐檔雜湊）、<name>.RELEASE_VERIFY.json（解壓驗證紀錄）
//   檔名皆帶產品名與版本，不覆蓋先前 Data Lab v0.1.0 的交付檔。
//   node scripts/build-release.mjs
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, lstatSync, existsSync, statSync, mkdtempSync } from 'node:fs';
import { resolve, join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { SECRET_RE, FORBIDDEN_FILE_RE } from './secret-scan.mjs';
import { SOURCE_COMMITS } from '../app/domain/provenance.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
const walk = (d, out = []) => { for (const n of readdirSync(d).sort()) { const p = join(d, n), st = lstatSync(p); if (st.isSymbolicLink()) throw new Error('符號連結：' + p); st.isDirectory() ? walk(p, out) : out.push(p); } return out; };

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')), NAME = `LiftSync-Research-Lab-v${pkg.version}`;
const OUT = join(ROOT, 'deliverables'); mkdirSync(OUT, { recursive: true });
if (sh('git', ['status', '--porcelain']).trim() !== '') { console.error('工作樹不乾淨：請先提交，再建立交付包。'); process.exit(1); }
const commit = sh('git', ['rev-parse', 'HEAD']).trim(), tree = sh('git', ['rev-parse', 'HEAD^{tree}']).trim();
const log = [], step = (name, pass, detail = '') => { log.push({ name, pass, detail }); console.log(pass ? '  ✔' : '  ✖', name, detail ? '— ' + detail : ''); };

// 1. 展開已提交內容到暫存
const tmp = mkdtempSync(join(tmpdir(), 'liftsync-release-')), stage = join(tmp, 'stage');
mkdirSync(stage);
execFileSync('bash', ['-c', `git archive --format=tar --prefix=${NAME}/ HEAD | tar -x -C "${stage}"`], { cwd: ROOT });
const pkgDir = join(stage, NAME);

// 2. P01 白名單與憑證掃描
const ALLOWED_TOP = new Set(['app', 'docs', 'scripts', 'tests', 'verification', 'README.md', 'CHANGELOG.md', 'package.json', '.gitignore', 'deliverables']);
const files = walk(pkgDir).map(f => relative(pkgDir, f));
const badTop = [...new Set(files.map(f => f.split('/')[0]))].filter(t => !ALLOWED_TOP.has(t));
const forbidden = files.filter(f => FORBIDDEN_FILE_RE.test(f));
const secretHits = files.filter(f => /\.(mjs|js|json|html|css|md|txt|csv|yml|yaml)$/i.test(f) && !f.startsWith('docs/handoff/') && SECRET_RE.test(readFileSync(join(pkgDir, f), 'utf8')));
step('P01 白名單：頂層只含允許項目', badTop.length === 0, badTop.join(',') || `${files.length} 檔`);
step('P01 無原始資料／影片／憑證／參考 clone／node_modules', forbidden.length === 0, forbidden.join(',') || 'none');
step('P01 無憑證樣式字串', secretHits.length === 0, secretHits.join(',') || 'none');
if (badTop.length || forbidden.length || secretHits.length) { writeFileSync(join(OUT, NAME + '.RELEASE_VERIFY.json'), JSON.stringify({ commit, ok: false, log }, null, 1)); process.exit(1); }

// 3. 雜湊清單與 MANIFEST（置於 ZIP 內）
const sums = files.map(f => `${sha(join(pkgDir, f))}  ${f}`).join('\n') + '\n';
writeFileSync(join(pkgDir, 'SHA256SUMS.txt'), sums);
const manifest = { name: NAME, version: pkg.version, source_commit: commit, source_tree: tree, built_for: 'LiftSync Research Lab V0.1（實驗資料檢查站、實驗分析頁）', source_commits: SOURCE_COMMITS, upstream_reference: { repo: SOURCE_COMMITS.upstream_pinned.repo, pinned_commit: SOURCE_COMMITS.upstream_pinned.commit, inspected_commit: SOURCE_COMMITS.upstream_inspected.commit, included: false },
  contents_policy: '僅含已提交的原始碼、文件、測試、驗證紀錄、截圖與合成（SYNTHETIC）範例；不含上游 clone／baseline、原始人體量測資料、影片、憑證。',
  run: ['node scripts/serve.mjs --root app --port 8080', 'python3 -m http.server 8080 --bind 127.0.0.1 -d app'], file_count: files.length + 1, files: files.map(f => ({ path: f, bytes: statSync(join(pkgDir, f)).size })) };
writeFileSync(join(pkgDir, 'MANIFEST.json'), JSON.stringify(manifest, null, 1) + '\n');
writeFileSync(join(OUT, NAME + '.SOURCE_SHA256SUMS.txt'), sums);

// 4. ZIP（固定檔案順序）與 Git Bundle
const zipPath = join(OUT, NAME + '.zip'); rmSync(zipPath, { force: true });
const list = walk(pkgDir).map(f => relative(stage, f)).join('\n') + '\n';
const z = spawnSync('zip', ['-X', '-q', zipPath, '-@'], { cwd: stage, input: list, encoding: 'utf8' });
step('建立 ZIP', z.status === 0 && existsSync(zipPath), `${(statSync(zipPath).size / 1048576).toFixed(2)} MiB`);
const bundlePath = join(OUT, NAME + '.gitbundle'); rmSync(bundlePath, { force: true });
sh('git', ['bundle', 'create', bundlePath, '--all'], { stdio: 'pipe' });
step('建立 Git Bundle', existsSync(bundlePath), `${(statSync(bundlePath).size / 1048576).toFixed(2)} MiB`);
writeFileSync(zipPath + '.sha256', `${sha(zipPath)}  ${NAME}.zip\n`); writeFileSync(bundlePath + '.sha256', `${sha(bundlePath)}  ${NAME}.gitbundle\n`);

// 5. 重新解壓驗證
const vdir = join(tmp, 'verify'); mkdirSync(vdir);
step('unzip -t（CRC）', spawnSync('unzip', ['-tq', zipPath]).status === 0);
execFileSync('unzip', ['-q', zipPath, '-d', vdir]);
const root2 = join(vdir, NAME);
const chk = spawnSync('sha256sum', ['-c', '--quiet', 'SHA256SUMS.txt'], { cwd: root2, encoding: 'utf8' });
step('解壓後 sha256sum -c 全數相符', chk.status === 0, chk.stdout.trim() || `${files.length} 檔`);
step('解壓目錄不含 .git／reference／deliverables 內容', !existsSync(join(root2, '.git')) && !existsSync(join(root2, 'reference')) && readdirSync(join(root2, 'deliverables')).every(n => n === '.gitkeep'));
const unit = spawnSync('node', ['--test', ...readdirSync(join(root2, 'tests')).filter(f => f.endsWith('.test.mjs')).map(f => 'tests/' + f)], { cwd: root2, encoding: 'utf8' });
const m = k => (unit.stdout.match(new RegExp(`# ${k} (\\d+)`)) ?? [])[1];
step('解壓後單元／契約測試', unit.status === 0, `pass ${m('pass')} / fail ${m('fail')} / skipped ${m('skipped')}`);

// 啟動解壓後的伺服器 → 冒煙＋完整瀏覽器測試（根路徑與子路徑）
const port = 18777;
const srv = spawn('node', ['scripts/serve.mjs', '--root', 'app', '--port', String(port)], { cwd: root2, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1000));
const smoke = spawnSync('node', ['tests/browser/smoke.mjs', `http://127.0.0.1:${port}/`], { cwd: root2, encoding: 'utf8' });
srv.kill();
step('解壓後以文件指令啟動伺服器並通過冒煙測試', smoke.status === 0, (smoke.stdout.match(/✔/g) ?? []).length + ' 項通過');
const shots = join(tmp, 'shots'), res = join(tmp, 'res');
const full = spawnSync('node', ['tests/browser/run.mjs', '--out', res, '--shots', shots], { cwd: root2, encoding: 'utf8', timeout: 900000 });
const fj = JSON.parse(readFileSync(join(res, 'browser.json'), 'utf8'));
step('解壓後完整瀏覽器測試（根路徑＋子路徑）', full.status === 0, `${fj.summary.pass}/${fj.summary.total}`);

// Git bundle 驗證
const bv = spawnSync('git', ['bundle', 'verify', bundlePath], { cwd: ROOT, encoding: 'utf8' });
step('git bundle verify', bv.status === 0);
const clone = join(tmp, 'clone'); execFileSync('git', ['clone', '-q', bundlePath, clone]);
step('自 bundle clone 後 HEAD 與來源 commit 相同', sh('git', ['-C', clone, 'rev-parse', 'HEAD']).trim() === commit, commit);
step('clone 後 git fsck 通過', spawnSync('git', ['-C', clone, 'fsck', '--strict'], { encoding: 'utf8' }).status === 0);

const ok = log.every(l => l.pass);
writeFileSync(join(OUT, NAME + '.RELEASE_VERIFY.json'), JSON.stringify({ verified_at: new Date().toISOString(), name: NAME, source_commit: commit, source_tree: tree, zip_sha256: sha(zipPath), bundle_sha256: sha(bundlePath), zip_bytes: statSync(zipPath).size, bundle_bytes: statSync(bundlePath).size, file_count: files.length + 1, ok, log }, null, 1) + '\n');
rmSync(tmp, { recursive: true, force: true });
console.log(ok ? '\n交付包驗證通過 → deliverables/' : '\n交付包驗證失敗');
process.exit(ok ? 0 : 1);
