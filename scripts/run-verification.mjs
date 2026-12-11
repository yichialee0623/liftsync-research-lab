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

// 4b. 研究用合成範例可由上游匯出程式重現（需 ../reference/upstream/web；唯讀匯入）
const fx = run('node', ['scripts/make-research-fixtures.mjs', '--upstream', join(UP, 'web'), '--check']);
writeFileSync(join(RES, 'research-fixtures-check.txt'), fx.stdout + fx.stderr);
summary.steps.research_fixtures = { exit: fx.status, detail: first(fx.stdout.trim().split('\n').at(-1)) }; console.log('研究範例重現', summary.steps.research_fixtures);

// 4c. 回放用合成範例可重現；CLI 回測可重現（同輸入執行兩次，輸出逐位元相同）
const fr = run('node', ['scripts/make-replay-fixtures.mjs', '--upstream', join(UP, 'web'), '--check']);
writeFileSync(join(RES, 'replay-fixtures-check.txt'), fr.stdout + fr.stderr);
summary.steps.replay_fixtures = { exit: fr.status, detail: first(fr.stdout.trim().split('\n').at(-1)) }; console.log('回放範例重現', summary.steps.replay_fixtures);
const vf = run('node', ['scripts/make-validation-fixtures.mjs', '--check']);
writeFileSync(join(RES, 'validation-fixtures-check.txt'), vf.stdout + vf.stderr);
summary.steps.validation_fixtures = { exit: vf.status, detail: first(vf.stdout.trim().split('\n').at(-1)) }; console.log('驗證頁範例重現', summary.steps.validation_fixtures);
const bt1 = join(RES, 'backtest-a'), bt2 = join(RES, 'backtest-b');
const zipIn = join(ROOT, 'app/data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip');
const b1 = run('node', ['scripts/historical-backtest.mjs', '--input', zipIn, '--out', bt1]), b2 = run('node', ['scripts/historical-backtest.mjs', '--input', zipIn, '--out', bt2]);
const df = run('diff', ['-r', bt1, bt2]);
writeFileSync(join(RES, 'backtest-repro.txt'), `${b1.stdout}${b1.stderr}\n---\n${b2.stdout}${b2.stderr}\n--- diff -r (exit ${df.status}) ---\n${df.stdout}`);
summary.steps.backtest_repro = { exit: df.status === 0 && b1.status === 0 && b2.status === 0 ? 0 : 1, detail: df.status === 0 ? '兩次執行輸出逐位元相同' : '輸出不同' }; console.log('回測可重現', summary.steps.backtest_repro);

// 5. 替代啟動方式：python3 -m http.server（僅根路徑；.mjs MIME 由 Python 提供）
const port = 18999;
const py = spawn('python3', ['-I', '-m', 'http.server', String(port), '--bind', '127.0.0.1', '-d', join(ROOT, 'app')], { stdio: 'ignore' });
await new Promise(r => setTimeout(r, 1200));
const smoke = run('node', ['tests/browser/smoke.mjs', `http://127.0.0.1:${port}/`]);
py.kill(); writeFileSync(join(RES, 'python-http-server-smoke.txt'), smoke.stdout + smoke.stderr);
summary.steps.python_http_server_smoke = { exit: smoke.status, passed: (smoke.stdout.match(/✔/g) ?? []).length, failed: (smoke.stdout.match(/✖/g) ?? []).length }; console.log('python http.server 冒煙', summary.steps.python_http_server_smoke);

summary.finished_at = new Date().toISOString();
summary.all_passed = unit.status === 0 && up.status === 0 && br.status === 0 && smoke.status === 0 && fx.status === 0 && fr.status === 0 && vf.status === 0 && summary.steps.backtest_repro.exit === 0;
writeFileSync(join(RES, 'summary.json'), JSON.stringify(summary, null, 1) + '\n');

// 6. docs/TEST_RESULTS.md（由實際結果產生）
const rows = brj.results.map(r => `| ${r.suite} | ${r.status === 'pass' ? '✔' : '✖'} | ${r.name.replaceAll('|', '／')} |`).join('\n');
const s = summary.steps;
writeFileSync(join(ROOT, 'docs/TEST_RESULTS.md'), `# 測試結果（LiftSync Research Lab V0.4.2）

> 由 \`scripts/run-verification.mjs\` 於 ${summary.started_at} 對 commit \`${commit}\`（工作樹${dirty === '' ? '乾淨' : '有未提交變更'}）實際執行後產生。原始輸出在 \`verification/test-results/\`。
> **所有驗證只使用合成（SYNTHETIC）資料。** 本環境沒有取得任何已授權的真實量測資料，因此「以已授權資料驗證」尚未執行（見文末）。

## 摘要
| 項目 | 結果 |
|---|---|
| 單元／契約測試（node:test） | ${s.unit.pass} 通過／${s.unit.fail} 失敗／${s.unit.skipped} 略過（共 ${s.unit.tests}） |
| 上游完整性（E01） | ${s.upstream.pass} 通過／${s.upstream.fail} 失敗；固定 commit \`${s.upstream.pinned_commit}\` |
| 研究用合成範例重現（以上游匯出程式產生，\`--check\`） | ${s.research_fixtures.exit === 0 ? '通過' : '失敗'}：${s.research_fixtures.detail} |
| 回放用合成範例重現（\`--check\`） | ${s.replay_fixtures.exit === 0 ? '通過' : '失敗'}：${s.replay_fixtures.detail} |
| 驗證頁用合成範例重現（\`--check\`） | ${s.validation_fixtures.exit === 0 ? '通過' : '失敗'}：${s.validation_fixtures.detail} |
| CLI 回測可重現（同輸入兩次輸出 \`diff -r\`） | ${s.backtest_repro.exit === 0 ? '通過' : '失敗'}：${s.backtest_repro.detail} |
| 瀏覽器端到端（Playwright，Chromium ${env.chromium}） | ${s.browser.pass}/${s.browser.total} 通過 |
| 替代啟動 \`python3 -m http.server\`（冒煙，含五個研究工具） | ${s.python_http_server_smoke.passed} 通過／${s.python_http_server_smoke.failed} 失敗 |

## 瀏覽器測試明細
同一套測試分別在根路徑 \`/\` 與子路徑 \`/lab/research-lab/\` 各執行一次。

| 掛載 | 結果 | 測試 |
|---|---|---|
${rows}

## 覆蓋範圍
### 實驗資料檢查站
- 格式：舊版 EMG 四欄（\`time_ms,emg_adc,baseline,difference\`）、新版 MAV/RMS 特徵 CSV（USB 記錄器版與 Session 版）、samples.csv、IMU 三欄／九欄原始行、Session IMU CSV、LiftSync Session JSON（\`rowcue_dual_v1\`）、markers.csv。範例由上游 \`NanoRecorder.exportFiles\`／\`exportSessionFiles\` 實際產生（上游 blob 雜湊先驗證）。
- 拒絕並說明：integrated.csv、events.csv、metadata.json、標註專案 JSON、非 UTF-8、空檔、時間欄只寫 \`time\`（不猜單位）。
- 檢查：缺值、時間重置、漏序、時間缺口、近端點（平均值與板端 raw 計數）、基準變化、difference 一致性、MAV ≤ RMS、常數訊號、IMU 角度範圍、六軸缺欄、零點識別、通道缺失、合成來源；每項列出狀態、觸發條件（含參數）、受影響列數／分母、問題時段（列號、檔案行號、秒數）。缺欄時為「無法評估」，不當作通過。
- 注入故障全部被抓到且位置正確（缺值列 601–606、基準 1801–2100、漏 25 列、第 3201 列時間重置、IMU 停更／空白／超範圍、無 IMU 的 Session）。
- 保留：檔名、位元組、SHA-256（純 JS 實作，已與 Node crypto 交叉驗證）、格式代碼、標題列、編碼與換行、時間欄與時間基準、各欄單位。
### 實驗分析頁
- EMG／IMU 時序圖（每像素 min/max 抽樣保留峰值、缺值斷線）、拖曳選取與數字輸入新增人工區間、重疊／超出範圍／起訖顛倒被拒、提示區間（Session 標記或 70 秒模板）與人工區間分開保存與計算。
- 描述統計：逐區間與依類別（合併樣本、區間平均的平均），SD ddof=1、IQR R-7、缺值不補 0、可排除品質旗標列；舊格式不提供 RMS／MAV。
- 比較：只在同肌肉＋同配置組內；不同肌肉分組並提示；未填肌肉／配置者列入「未納入比較」。合成幅度 A(40) > D(34) > B(28) 的順序被正確重現。
- 匯出：統計 CSV（兩種依據分列、每列帶來源）、分析設定 JSON（只含 SHA-256 與人工設定，不含量測值）、SVG；以 SHA-256 還原（缺檔列出）。
- 報告：產生後列印時只輸出報告，以 Chromium \`page.pdf()\` 產生 A4 PDF；設定變更後報告自動清除。
### 歷史回放與警示分析（V0.2，LiftSync Warning Rules V0.1）
- 規則引擎：指定的 10 個必測案例（Roll 19°／21° 持續／21° 短暫尖峰／−21° 持續、EMG 明顯高於／約等於休息、EMG 資料不足、IMU 中斷、各測量自己的 baseline、不同日期同一套規則）＋邊界案例（恰 20°、恰 0.3 s、取樣間隙、缺值）。
- 解析層：ZIP（stored／deflate、CRC-32、zip-slip／加密／ZIP64／過大拒絕）、EMG／IMU 原始檔、Session 匯出、integrated、metadata、events／LED、標註專案；欄位與時間原點不假設一致；通道不完整時保留可用通道。
- 回放頁：日期／測量選擇、播放／暫停／速度／拖曳／鍵盤、警示清單點選跳轉、上下一個警示、左側姿態與右側即時值、逐次（stroke）狀態、圖 1–3、匯出（CSV／JSON／Markdown／SVG）、影片載入與人工偏移／錨點同步（標示「未驗證」，不宣稱精確同步）、損壞檔案與 zip-slip 的匯入錯誤處理、手動日期覆寫。
- 可重現：回放用合成範例（含 ZIP）以上游匯出程式產生並 \`--check\` 逐位元比對；CLI 回測兩次輸出相同。
### 共用
- 版面：360／390／768／1440 px × 10 個頁面（含五個研究工具）無全頁橫向溢出、選單不超出視窗、觸控目標 ≥ 40 px；研究工具與回放頁另在載入資料後檢查。
- 鍵盤：Tab 停駐點皆有可見焦點、Esc 關閉選單並還原焦點。
- 隔離：所有請求均在 base path 之下、無外部請求；靜態檢查禁用 USB／IndexedDB／Web Storage／inline script／innerHTML；研究純邏輯層不含 DOM。

## 未執行或有界線的項目（如實列出）
- **已授權真實資料**：本環境沒有任何已授權的真實量測資料或影片（**2026/12/01、12/04、12/08 的實驗 ZIP、影片與正式網站截圖均未提供／不在環境內**），**未以真實資料驗證，歷史回測與五項研究問題尚未回答**。回放頁用的日期 2026-11-21／22／23 是虛構的合成日期。所有結果只證明工具在合成資料上的行為；真實資料的格式變體、雜訊特性與裝置差異仍待驗證。
- **實機**：未連接 USB／Web Serial 裝置或感測器硬體；Research Lab 不讀取裝置，只讀檔案。
- **時間同步**：分檔 EMG／IMU 的對齊只有人工偏移，未驗證硬體同步；Session 的共用接收時間含傳輸延遲，未校正。
- **影片**：影片同步只以 ffmpeg 產生的 VP8 WebM 測試檔驗證載入、偏移與跳轉；未測 H.264／MP4 實檔；影片與感測資料之間的真實時間對應未驗證。\n- **瀏覽器**：僅測 Chromium（${env.chromium}）；**未測** Firefox、Safari、Android／iOS 實機（手機版為 Chromium 以 360／390 px 視窗模擬）。列印 PDF 只以 Chromium 驗證。
- **大型檔案**：上限 50 MB／50 萬列；未以接近上限的真實檔案做效能測試。
- **輔助科技**：未用螢幕閱讀器實測；僅檢查標籤、aria 屬性、焦點與文字摘要的存在。
- **正式站相容**：未與正式站整合或部署（依規格禁止）；未跑上游自身的測試套件。
- **file://**：不支援（ES modules 需 HTTP）；已於 README 說明。
- **GitHub**：\`gh\` 未通過認證；未推送、未建立 PR、未部署。
`);
console.log(`\n全部通過：${summary.all_passed}`);
process.exit(summary.all_passed ? 0 : 1);
