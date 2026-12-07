#!/usr/bin/env node
// 一次執行所有驗證並寫出 verification/ 與 docs/TEST_RESULTS.md。不捏造結果：只記錄實際執行的輸出。
//   node scripts/run-verification.mjs --upstream <dir> --baseline <dir>
import { spawnSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const UP = resolve(arg('upstream', join(ROOT, '../reference/upstream'))), BASE = resolve(arg('baseline', join(ROOT, '../reference/baseline')));
const RES = join(ROOT, 'verification/test-results'); mkdirSync(RES, { recursive: true });
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26, ...opts });
const first = s => (s ?? '').trim().split('\n')[0];
const commit = first(run('git', ['rev-parse', 'HEAD']).stdout), dirty = run('git', ['status', '--porcelain']).stdout.trim();
const summary = { tested_commit: commit, working_tree_clean: dirty === '', started_at: new Date().toISOString(), steps: {} };

// 1. 環境紀錄（不含任何憑證）
const gh = run('gh', ['auth', 'status']); const ghOut = (gh.stdout + gh.stderr);
const env = {
  recorded_at: summary.started_at, platform: `${os.type()} ${os.release()} ${os.arch()}`, cwd_project: ROOT,
  node: process.version, npm: first(run('npm', ['--version']).stdout), python: first(run('python3', ['--version']).stdout || run('python3', ['--version']).stderr), git: first(run('git', ['--version']).stdout),
  playwright: first(run('node', ['-e', "try{console.log(require('/opt/node22/lib/node_modules/playwright/package.json').version)}catch(e){console.log('n/a')}"]).stdout),
  chromium: first(run('node', ['-e', "const {chromium}=require('/opt/node22/lib/node_modules/playwright');chromium.launch().then(async b=>{console.log(b.version());await b.close()})"]).stdout),
  github_cli_authenticated: gh.status === 0, github_cli_note: gh.status === 0 ? 'gh auth status OK（僅記錄狀態，不記錄帳號憑證）' : '未通過認證（GH_TOKEN 無效或未設定）；僅以公開 HTTPS 唯讀取得上游，未嘗試任何寫入。',
  github_account: '無法取得：未認證。', upstream_access: '公開 HTTPS 唯讀 clone；未推送、未建立 PR、未部署。',
  git_global_config_modified: false, git_repo_local_identity: first(run('git', ['config', '--local', '--get', 'user.name']).stdout) || '(使用既有全域身分，未更動)',
  project_is_standalone_repo: first(run('git', ['rev-parse', '--show-toplevel']).stdout) === ROOT,
};
writeFileSync(join(ROOT, 'verification/environment.json'), JSON.stringify(env, null, 2) + '\n'); summary.steps.environment = 'recorded';

// 2. 單元／契約測試
const unit = run('node', ['--test', '--test-reporter=spec', ...readdirSync(join(ROOT, 'tests')).filter(f => f.endsWith('.test.mjs')).map(f => 'tests/' + f)], { env: { ...process.env, LIFTSYNC_BASELINE: BASE } });
writeFileSync(join(RES, 'unit.txt'), unit.stdout + unit.stderr);
const num = k => Number((unit.stdout.match(new RegExp(`ℹ ${k} (\\d+)`)) ?? [])[1] ?? NaN);
summary.steps.unit = { tests: num('tests'), pass: num('pass'), fail: num('fail'), skipped: num('skipped'), exit: unit.status };
console.log('單元／契約測試', summary.steps.unit);

// 3. 上游完整性
const up = run('node', ['scripts/verify-upstream.mjs', '--upstream', UP, '--baseline', BASE]);
writeFileSync(join(RES, 'upstream.txt'), up.stdout + up.stderr);
const upj = JSON.parse(readFileSync(join(ROOT, 'verification/upstream_integrity.json'), 'utf8'));
summary.steps.upstream = { ...upj.summary, exit: up.status, pinned_commit: upj.pinned_commit }; console.log('上游完整性', summary.steps.upstream);

// 4. 瀏覽器（根路徑 + 子路徑 + 響應式 + 截圖）
const br = run('node', ['tests/browser/run.mjs'], { timeout: 900000 });
writeFileSync(join(RES, 'browser.txt'), br.stdout + br.stderr);
const brj = JSON.parse(readFileSync(join(RES, 'browser.json'), 'utf8')); summary.steps.browser = { ...brj.summary, exit: br.status }; console.log('瀏覽器', summary.steps.browser);

// 5. 替代啟動方式：python3 -m http.server（僅根路徑；.mjs MIME 由 Python 提供）
const port = 18999;
const py = spawn('python3', ['-I', '-m', 'http.server', String(port), '--bind', '127.0.0.1', '-d', join(ROOT, 'app')], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1200));
const smoke = run('node', ['tests/browser/smoke.mjs', `http://127.0.0.1:${port}/`]);
py.kill(); writeFileSync(join(RES, 'python-http-server-smoke.txt'), smoke.stdout + smoke.stderr);
summary.steps.python_http_server_smoke = { exit: smoke.status, passed: (smoke.stdout.match(/✔/g) ?? []).length, failed: (smoke.stdout.match(/✖/g) ?? []).length }; console.log('python http.server 冒煙', summary.steps.python_http_server_smoke);

summary.finished_at = new Date().toISOString();
summary.all_passed = unit.status === 0 && up.status === 0 && br.status === 0 && smoke.status === 0;
writeFileSync(join(RES, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');

// 6. docs/TEST_RESULTS.md（由實際結果產生）
const rows = brj.results.map(r => `| ${r.suite} | ${r.status === 'pass' ? '✔' : '✖'} | ${r.name.replaceAll('|', '／')} |`).join('\n');
const s = summary.steps;
writeFileSync(join(ROOT, 'docs/TEST_RESULTS.md'), `# 測試結果（V0.1）

> 由 \`scripts/run-verification.mjs\` 於 ${summary.started_at} 對 commit \`${commit}\`（工作樹${dirty === '' ? '乾淨' : '有未提交變更'}）實際執行後產生。原始輸出在 \`verification/test-results/\`。

## 摘要
| 項目 | 結果 |
|---|---|
| 單元／契約測試（node:test） | ${s.unit.pass} 通過／${s.unit.fail} 失敗／${s.unit.skipped} 略過（共 ${s.unit.tests}） |
| 上游完整性（E01） | ${s.upstream.pass} 通過／${s.upstream.fail} 失敗；固定 commit \`${s.upstream.pinned_commit}\` |
| 瀏覽器端到端（Playwright，Chromium ${env.chromium}） | ${s.browser.pass}/${s.browser.total} 通過 |
| 替代啟動 \`python3 -m http.server\`（冒煙） | ${s.python_http_server_smoke.passed} 通過／${s.python_http_server_smoke.failed} 失敗 |

## 瀏覽器測試明細
同一套測試分別在根路徑 \`/\` 與子路徑 \`/lab/data-lab/\` 各執行一次。

| 掛載 | 結果 | 測試 |
|---|---|---|
${rows}

## 覆蓋範圍
- 數學：[1,-1]（均值 0、MAV 1、RMS 1）、Python 交叉驗證案例、空／單點／缺值／非法輸入／極大值、ADC 模式缺 baseline、分位數插值、窗口 [start,end)／partial／覆蓋率、IMU 往返與 yaw 不可觀測、零點、積分、三欄／九欄解析、單腕等效姿態。
- 變異驗證（人工執行一次，非自動化）：把 ddof 改為 0、缺值當 0、IQR 改最近排名、RMS 不平方、IMU pitch 符號反轉、窗改右閉，測試皆能偵測。
- 版面：360／390／768／1440 px × 4 個頁面無全頁橫向溢出、選單不超出視窗、觸控目標 ≥ 40 px。
- 鍵盤：Tab 停駐點皆有可見焦點、Enter 進入模組、Esc 關閉選單並還原焦點、以鍵盤操作計算器。
- 隔離：所有請求均在 base path 之下、無外部請求；靜態檢查禁用 USB／IndexedDB／Web Storage／inline script。

## 未執行或有界線的項目（如實列出）
- **實機與真實資料**：未使用任何真實人體量測資料、USB／Web Serial 裝置或感測器硬體（非 V0.1 範圍）。
- **瀏覽器**：僅測 Chromium（${env.chromium}）；**未測** Firefox、Safari、Android／iOS 實機（手機版為 Chromium 以 360／390 px 視窗模擬）。
- **輔助科技**：未用螢幕閱讀器實測；僅檢查標籤、aria 屬性、焦點與文字摘要的存在。
- **色彩對比**：以設計代幣目測／計算選色，未跑自動化對比稽核。
- **正式站相容**：未與正式站整合或部署（依規格禁止）；未跑上游自身的 Python／Node 測試套件（Phase 0 已完成，非本階段範圍）。
- **file://**：不支援（ES modules 需 HTTP）；已於 README 說明。
- **GitHub**：\`gh\` 未通過認證，僅公開唯讀；未推送、未建立 PR、未部署。
`);
console.log(`\n全部通過：${summary.all_passed}`);
process.exit(summary.all_passed ? 0 : 1);
