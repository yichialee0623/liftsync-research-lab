#!/usr/bin/env node
// 瀏覽器端到端測試（Playwright + Chromium）。僅開發/驗證使用；應用本身零依賴。
// 用法：node tests/browser/run.mjs [--out verification/test-results] [--shots verification/screenshots] [--root app]
// 會同時啟動兩個靜態伺服器：根路徑 "/" 與子路徑 "/lab/data-lab/"，兩者各跑一次完整測試。
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../scripts/serve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const APP = resolve(arg('root', resolve(HERE, '../../app')));
const OUT = resolve(arg('out', resolve(HERE, '../../verification/test-results')));
const SHOTS = resolve(arg('shots', resolve(HERE, '../../verification/screenshots')));
mkdirSync(OUT, { recursive: true }); mkdirSync(SHOTS, { recursive: true });

const req = createRequire(import.meta.url);
let playwright;
for (const p of ['playwright', '/opt/node22/lib/node_modules/playwright', process.env.PLAYWRIGHT_PATH].filter(Boolean)) { try { playwright = req(p); break; } catch {} }
if (!playwright) { console.error('找不到 playwright（僅測試需要）。'); process.exit(2); }
const { chromium } = playwright;

const results = [];
let currentSuite = '';
async function check(name, fn) {
  const t0 = Date.now();
  try { const detail = await fn(); results.push({ suite: currentSuite, name, status: 'pass', ms: Date.now() - t0, detail: detail ?? null }); console.log('  ✔', name); }
  catch (e) { results.push({ suite: currentSuite, name, status: 'fail', ms: Date.now() - t0, error: String(e.message ?? e).split('\n')[0] }); console.log('  ✖', name, '\n     ', String(e.message ?? e).split('\n')[0]); }
}
const eq = (a, b, msg = '') => { if (a !== b) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (c, msg) => { if (!c) throw new Error(msg); };

function listen(base) {
  return new Promise(res => { const s = createServer({ root: APP, base }); s.listen(0, '127.0.0.1', () => res({ s, origin: `http://127.0.0.1:${s.address().port}` })); });
}
const PAGES = [['home', 'index.html'], ['emg', 'modules/01-emg-basics/index.html'], ['imu', 'modules/03-imu-basics/index.html'], ['pending', 'modules/pending.html?id=02']];
const VIEWPORTS = [360, 390, 768, 1440];

async function newPage(browser, w = 1440, h = 900, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, acceptDownloads: true, deviceScaleFactor: opts.dsf ?? 1, locale: 'zh-TW' });
  const page = await ctx.newPage(); page.problems = []; page.requests = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) page.problems.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => page.problems.push('pageerror: ' + e.message));
  page.on('requestfailed', r => page.problems.push('requestfailed: ' + r.url()));
  page.on('response', r => { if (r.status() >= 400) page.problems.push(`http ${r.status()}: ${r.url()}`); });
  page.on('request', r => page.requests.push(r.url()));
  return page;
}
const noProblems = p => eq(p.problems.join(' | '), '', '主控台/網路問題');
const stat = (page, key) => page.locator(`[data-stat="${key}"] .v`).first().innerText();
async function statIs(page, key, value, msg = '') {
  try { await page.waitForFunction(([k, v]) => document.querySelector(`[data-stat="${k}"] .v`)?.textContent === v, [key, value], { timeout: 3000 }); }
  catch { throw new Error(`${msg || key} expected ${JSON.stringify(value)}, got ${JSON.stringify(await page.locator(`[data-stat="${key}"] .v`).first().innerText().catch(() => '(無此元素)'))}`); }
}
async function download(page, clickSel) { const [d] = await Promise.all([page.waitForEvent('download'), page.click(clickSel)]); return { name: d.suggestedFilename(), text: readFileSync(await d.path(), 'utf8') }; }

async function suite(label, origin, base, browser) {
  currentSuite = label;
  const U = p => origin + base + p;
  console.log(`\n## ${label}  ${U('')}`);

  await check('首頁：標題、版本、10 張模組卡片（2 可用／8 開發中）', async () => {
    const page = await newPage(browser); await page.goto(U('')); await page.waitForSelector('.card');
    ok((await page.title()).includes('LiftSync Data Lab'), 'title');
    eq(await page.locator('h1').innerText(), 'LiftSync Data Lab'); ok((await page.locator('.hero .tag').innerText()).includes('Sensor Analytics & Engineering Validation'), 'tagline');
    ok((await page.locator('.hero .meta').innerText()).includes('v0.1.0'), '版本'); ok((await page.locator('.hero .meta').innerText()).includes('研究用途'), '研究用途');
    eq(await page.locator('.card').count(), 10, '卡片數'); eq(await page.locator('.card[data-status=available]').count(), 2, '可用'); eq(await page.locator('.card[data-status=planned]').count(), 8, '開發中');
    eq(await page.locator('.card[data-status=available]').evaluateAll(e => e.map(x => x.dataset.module).join(',')), '01,03');
    ok((await page.locator('body').innerText()).includes('SYNTHETIC'), '合成標示');
    noProblems(page); await page.context().close();
  });

  await check('導覽：選單列出 10 模組 + 首頁；每個模組可開啟、可返回首頁', async () => {
    const page = await newPage(browser); await page.goto(U('')); await page.waitForSelector('.card');
    await page.click('.menu > summary'); eq(await page.locator('.menu .panel a').count(), 11, '選單連結');
    for (let i = 1; i <= 10; i++) {
      const id = String(i).padStart(2, '0');
      await page.goto(U('')); await page.waitForSelector('.card'); await page.click(`.card[data-module="${id}"] h3 a`);
      await page.waitForSelector('h1'); await page.waitForLoadState('networkidle');
      const h1 = await page.locator('h1').innerText(); ok(h1.startsWith(id), `模組 ${id} 的 h1 = ${h1}`);
      ok(page.url().startsWith(origin + base), `URL 在 base 之下：${page.url()}`);
      if (['01', '03'].includes(id)) ok((await page.locator('.page-head .badge.available').first().innerText()).includes('可用'), `${id} 可用標示`);
      else {
        ok((await page.locator('main').innerText()).includes('尚未開發'), `${id} 尚未開發說明`);
        eq(await page.locator('main input, main textarea, main select, main button').count(), 0, `${id} 不應有可操作的分析控制項`);
        ok((await page.locator('.page-head .badge.planned').first().innerText()).includes('開發中'), `${id} 開發中標示`);
      }
      await page.click('.brand'); await page.waitForSelector('.card'); eq(await page.locator('h1').innerText(), 'LiftSync Data Lab');
    }
    noProblems(page); await page.context().close();
  });

  await check('導覽：未知模組編號顯示說明、Esc 關閉選單並還原焦點', async () => {
    const page = await newPage(browser); await page.goto(U('modules/pending.html?id=99')); await page.waitForSelector('h1');
    ok((await page.locator('h1').innerText()).includes('找不到'), '未知 id');
    await page.focus('.menu > summary'); await page.keyboard.press('Enter'); eq(await page.locator('.menu').evaluate(e => e.open), true, '選單開啟');
    await page.keyboard.press('Escape'); eq(await page.locator('.menu').evaluate(e => e.open), false, '選單關閉');
    eq(await page.evaluate(() => document.activeElement.tagName), 'SUMMARY', '焦點回到 summary');
    await page.context().close();
  });

  await check('01 計算器：[1,-1] → 均值 0、MAV 1、RMS 1、樣本 std √2、IQR 1，並有計算過程', async () => {
    const page = await newPage(browser); await page.goto(U('modules/01-emg-basics/index.html')); await page.waitForSelector('[data-stat=mean]');
    eq(await page.inputValue('#series-in'), '1, -1');
    eq(await stat(page, 'mean'), '0'); eq(await stat(page, 'mav'), '1'); eq(await stat(page, 'rms'), '1'); eq(await stat(page, 'std'), '1.4142136'); eq(await stat(page, 'iqr'), '1'); eq(await stat(page, 'n'), '2 / 2');
    eq(await page.locator('details.step').count(), 6, '計算過程數');
    await page.click('details.step[data-step=rms] summary'); ok((await page.locator('details.step[data-step=rms] .body').innerText()).includes('√( 2 / 2 ) = 1'), 'RMS 代入過程');
    ok((await page.locator('#calc').innerText()).includes('linear_r7_v1'), '明示插值法'); ok((await page.locator('#calc').innerText()).includes('ddof=1'), '明示 ddof');
    ok((await page.locator('#calc-notes').innerText()).includes('互抵'), '[1,-1]：difference=0 但 MAV=1 → 顯示互抵說明');
    noProblems(page); await page.context().close();
  });

  await check('01 計算器：空輸入、單點、缺值、非法輸入、ADC 模式缺 baseline', async () => {
    const page = await newPage(browser); await page.goto(U('modules/01-emg-basics/index.html')); await page.waitForSelector('[data-stat=mean]');
    await page.fill('#series-in', ''); await statIs(page, 'n', '0 / 0'); eq(await stat(page, 'mean'), '—'); eq(await stat(page, 'mav'), '—');
    ok((await page.locator('[data-stat=mean] .why').innerText()).includes('沒有有效數值'), '空輸入原因');
    await page.fill('#series-in', '5'); await statIs(page, 'mean', '5'); eq(await stat(page, 'std'), '—'); ok((await page.locator('[data-stat=std] .why').innerText()).includes('至少需要 2'), '單點 std 不可得'); eq(await stat(page, 'iqr'), '—');
    await page.fill('#series-in', '1,,-1'); await statIs(page, 'n', '2 / 3'); eq(await stat(page, 'mav'), '1'); ok((await page.locator('#calc-notes').innerText()).includes('缺值'), '缺值說明');
    await page.fill('#series-in', '1, abc, 3'); await page.waitForFunction(() => document.querySelector('#series-in').getAttribute('aria-invalid') === 'true'); eq(await page.getAttribute('#series-in', 'aria-invalid'), 'true'); ok((await page.locator('#series-err').innerText()).includes('abc'), '錯誤指出 token'); eq(await page.locator('#calc-stats .stat').count(), 0, '非法輸入不顯示結果');
    await page.fill('#series-in', '1, 2'); await statIs(page, 'mean', '1.5'); eq(await page.getAttribute('#series-in', 'aria-invalid'), 'false'); eq(await page.locator('#series-err').innerText(), '');
    await page.check('input[name=mode][value=adc]'); await page.fill('#series-in', '512, 515, 509, 520, 505, 518'); await statIs(page, 'n', '6 / 6');
    eq(await stat(page, 'mav'), '—', '無 baseline'); ok((await page.locator('[data-stat=mav] .why').innerText()).includes('需要 baseline'), 'baseline 原因'); ok(await page.locator('#calc-notes').innerText().then(t => t.includes('不會預設為 0')), 'baseline 說明');
    await page.fill('#calc-baseline', '512'); await statIs(page, 'mav', '4.5'); eq(await stat(page, 'rms'), '5.2757306'); eq(await stat(page, 'mean_x'), '1.1666667'); eq(await stat(page, 'mean'), '513.16667');
    await page.fill('#series-in', '0'); await page.fill('#calc-baseline', '0'); await statIs(page, 'n', '1 / 1', '單點 0 保留'); eq(await stat(page, 'mean'), '0');
    noProblems(page); await page.context().close();
  });

  await check('01 計算器：範例按鈕、正負互抵說明、匯出 JSON/CSV 帶來源標記', async () => {
    const page = await newPage(browser); await page.goto(U('modules/01-emg-basics/index.html')); await page.waitForSelector('[data-stat=mean]');
    await page.fill('#series-in', '50,-50,50,-50'); await statIs(page, 'mav', '50'); ok((await page.locator('#calc-notes').innerText()).includes('互抵'), '互抵說明');
    await page.click('[data-example="ADC：512 附近"]'); eq(await page.inputValue('#calc-baseline'), '512'); eq(await stat(page, 'mav'), '4.5');
    const j = await download(page, '#export-calc-json'); const jo = JSON.parse(j.text);
    eq(jo.source_kind, 'user_entered'); eq(jo.export_permission, 'private'); eq(jo.results.mav.value, 4.5); eq(jo.conventions.iqr_method, 'linear_r7_v1'); eq(jo.conventions.std_ddof, 1); eq(jo.input.baseline, 512); ok(j.name.startsWith('USER_ENTERED'), j.name);
    const c = await download(page, '#export-calc-csv'); ok(c.text.startsWith('source_kind,export_permission,metric'), 'csv header'); ok(c.text.includes('user_entered,private,mav,4.5,ADC counts,ok'), 'csv mav 列');
    await page.click('[data-example="單點 5"]'); await statIs(page, 'n', '1 / 1'); const j2 = JSON.parse((await download(page, '#export-calc-json')).text); eq(j2.results.std_sample.value, null); eq(j2.results.std_sample.reason, 'need_at_least_2_valid_samples');
    await page.context().close();
  });

  await check('01 波形：窗長改變 → 窗數／partial／覆蓋率重算；無效窗長有錯誤提示', async () => {
    const page = await newPage(browser); await page.goto(U('modules/01-emg-basics/index.html')); await page.waitForSelector('#wf-table tbody tr');
    eq(await page.locator('#ex-select option').count(), 5, '五個合成範例');
    eq(await stat(page, '窗數'), '16'); eq(await page.locator('#wf-table tbody tr').count(), 16); eq(await page.locator('#wf-table tbody tr.partial').count(), 1);
    ok((await page.locator('[data-stat="窗數"] .why').innerText()).includes('partial 1'), 'partial 說明'); ok((await page.locator('[data-stat="覆蓋率"] .why').innerText()).includes('62.5%'), '最後一窗 20/32');
    await page.fill('#win-size', '50'); await page.waitForFunction(() => document.querySelector('[data-stat="窗數"] .v').textContent === '10'); eq(await page.locator('#wf-table tbody tr.partial').count(), 0);
    await page.fill('#win-size', '64'); await page.waitForFunction(() => document.querySelector('[data-stat="窗數"] .v').textContent === '8'); eq(await page.locator('#wf-table tbody tr.partial').count(), 1);
    await page.fill('#win-size', '0'); await page.waitForFunction(() => document.querySelector('#wf-error').textContent.includes('窗長')); eq(await page.getAttribute('#win-size', 'aria-invalid'), 'true'); eq(await stat(page, '窗數'), '8', '沿用上一個有效值');
    await page.fill('#win-size', '32'); await page.waitForFunction(() => document.querySelector('[data-stat="窗數"] .v').textContent === '16'); eq(await page.locator('#wf-error').innerText(), '');
    noProblems(page); await page.context().close();
  });

  await check('01 波形：各範例行為（互抵／近端點／缺樣）與每窗計算過程', async () => {
    const page = await newPage(browser); await page.goto(U('modules/01-emg-basics/index.html')); await page.waitForSelector('#wf-table tbody tr');
    await page.selectOption('#ex-select', 'cancel'); await page.waitForSelector('#wf-desc :text("正負互抵")');
    const row0 = await page.locator('#wf-table tbody tr').nth(0).locator('td').allInnerTexts(); ok(Math.abs(parseFloat(row0[4])) < 15, `difference≈0: ${row0[4]}`); ok(parseFloat(row0[5]) > 25, `MAV 大: ${row0[5]}`);
    await page.click('[data-load="rails"]'); await page.waitForSelector('#wf-desc :text("近端點")'); ok(await page.locator('#wf-table td.warn').count() > 0, '端點計數警示格'); eq(await page.inputValue('#baseline'), '512');
    await page.click('[data-load="gaps"]'); await page.waitForSelector('#wf-desc :text("缺樣")'); ok((await page.locator('[data-stat="樣本數"] .why').innerText()).includes('缺值 27'), '缺值 27');
    await page.fill('#win-size', '16'); await page.waitForFunction(() => document.querySelector('[data-stat="窗數"] .v').textContent === '32');
    await page.fill('#win-pick-num', '4'); await page.waitForSelector('#wf-detail :text("窗 #4")'); ok((await page.locator('#wf-detail').innerText()).includes('缺值 16'), '窗 #4 全缺'); ok((await page.locator('#wf-detail').innerText()).includes('不是 0'), '整窗缺值 → 不可得不是 0');
    ok((await page.locator('#wf-table tbody tr').nth(4).locator('td').nth(5).innerText()).includes('—'), '缺值窗 MAV 為 —');
    ok((await page.locator('#wf-compare').innerText()).includes('不是同一個統計量'), '兩種 RMS 說明');
    await page.locator('#wf-table tbody tr').nth(1).click(); await page.waitForSelector('#wf-detail :text("窗 #1")');
    ok(await page.locator('#chart1 svg[role=img]').count() === 1 && (await page.locator('#chart1-cap').innerText()).includes('文字摘要'), '圖表有 role=img 與文字摘要');
    await page.selectOption('#ex-select', 'rest'); await page.fill('#baseline', '600'); await page.waitForFunction(() => +document.querySelector('#wf-table tbody tr td:nth-child(6)').textContent > 80); // 基準取錯 → MAV 被墊高
    noProblems(page); await page.context().close();
  });

  await check('01 波形：匯出窗摘要／原始點 CSV 帶 synthetic 標記；缺值為空欄', async () => {
    const page = await newPage(browser); await page.goto(U('modules/01-emg-basics/index.html')); await page.waitForSelector('#wf-table tbody tr');
    await page.click('[data-load="gaps"]'); await page.waitForSelector('#wf-desc :text("缺樣")');
    const w = await download(page, '#export-win'); ok(w.name.startsWith('SYNTHETIC_'), w.name); const lines = w.text.trim().split('\r\n'); eq(lines.length, 17); ok(lines.slice(1).every(l => l.startsWith('synthetic,synthetic,gaps,1105,512,32,')), '每列帶 synthetic');
    const r = await download(page, '#export-raw'); const rl = r.text.trim().split('\r\n'); eq(rl.length, 501); ok(rl[1 + 64].startsWith('synthetic,synthetic,gaps,1105,64,,missing,ADC counts'), `缺值列：${rl[65]}`); ok(rl[1].includes(',0,') || rl[1].includes(',present,'), 'present 列');
    await page.context().close();
  });

  await check('03 姿態：只改 yaw 加速度不變；pitch/roll 往返；零點不覆蓋原值', async () => {
    const page = await newPage(browser); await page.goto(U('modules/03-imu-basics/index.html')); await page.waitForSelector('[data-stat=ax]');
    eq(await stat(page, 'az'), '1'); await page.click('#pose-tilt'); eq(await stat(page, 'ax'), '-0.5'); eq(await stat(page, 'pitch-est'), '30'); eq(await stat(page, 'roll-est'), '20');
    const before = [await stat(page, 'ax'), await stat(page, 'ay'), await stat(page, 'az')];
    await page.fill('#yaw-n', '90'); eq(await page.inputValue('#yaw-r'), '90'); const after = [await stat(page, 'ax'), await stat(page, 'ay'), await stat(page, 'az')]; eq(after.join(), before.join(), 'yaw 不改變加速度');
    eq(await stat(page, 'yaw-est'), '—'); ok((await page.locator('[data-stat=yaw-est] .why').innerText()).includes('無法得知'), 'yaw 無法得知');
    ok((await page.locator('#attitude-cap').innerText()).includes('yaw 90°'), '文字摘要含 yaw');
    ok((await page.locator('#zero-table').innerText()).includes('unknown'), '預設零點 unknown');
    await page.click('#zero-set'); eq(await page.locator('[data-zero-id]').getAttribute('data-zero-id'), 'Z1'); await page.fill('#pitch-n', '35');
    const rows = await page.locator('#zero-table tbody tr').nth(0).locator('td').allInnerTexts(); eq(rows.join('|'), '35|30|5', 'raw|zero|relative'); await page.click('#zero-clear'); ok((await page.locator('#zero-table').innerText()).includes('相對值不可得'), '清除後相對值不可得');
    const j = JSON.parse((await download(page, '#pose-export')).text); eq(j.source_kind, 'synthetic'); eq(j.axis_convention.verified_against_firmware, false); eq(j.pose_deg.yaw, 90);
    noProblems(page); await page.context().close();
  });

  await check('03 角速度積分與格式解析（三欄缺值、九欄、錯誤欄數）', async () => {
    const page = await newPage(browser); await page.goto(U('modules/03-imu-basics/index.html')); await page.waitForSelector('[data-stat=g-int]');
    eq(await stat(page, 'g-true'), '50'); eq(await stat(page, 'g-drift'), '2.5'); eq(await stat(page, 'g-int'), '52.5');
    await page.fill('#g-rate', '0'); await page.fill('#g-time', '60'); await statIs(page, 'g-drift', '30', '靜止仍漂移'); await page.fill('#g-time', '-1'); await page.waitForFunction(() => document.querySelector('#g-time').getAttribute('aria-invalid') === 'true'); eq(await page.getAttribute('#g-time', 'aria-invalid'), 'true'); eq(await page.locator('#g-out .stat').count(), 0);
    eq((await page.locator('#imu-parse .badge').innerText()), '三欄'); ok((await page.locator('[data-field=ax_g]').innerText()).includes('缺值'), '三欄 ax 缺值'); ok(!(await page.locator('[data-field=gz_dps]').innerText()).trim().startsWith('0'), '三欄 gz 不是 0'); ok((await page.locator('#imu-parse').innerText()).includes('沒有 yaw'), '無 yaw');
    await page.click('#imu-ex9'); await page.waitForFunction(() => document.querySelector('#imu-parse .badge')?.textContent === '九欄'); ok(!(await page.locator('[data-field=az_g]').innerText()).includes('缺值'), '九欄 az 有值'); ok((await page.locator('#imu-parse').innerText()).includes('反推'), '九欄反推傾角');
    await page.click('#imu-bad'); ok((await page.locator('#imu-line-err').innerText()).includes('欄數為 5'), '5 欄錯誤'); eq(await page.getAttribute('#imu-line', 'aria-invalid'), 'true');
    await page.fill('#imu-line', '0,720,-720'); eq(await page.locator('#imu-line-err').innerText(), ''); await page.fill('#imu-line', '1,721,0'); ok((await page.locator('#imu-line-err').innerText()).includes('720'), '超範圍');
    noProblems(page); await page.context().close();
  });

  await check('03 單腕 IMU：換一種軀幹姿勢 → device pitch 相同、軀幹不同', async () => {
    const page = await newPage(browser); await page.goto(U('modules/03-imu-basics/index.html')); await page.waitForSelector('[data-stat=pitch-a]');
    eq(await stat(page, 'pitch-a'), '0'); await page.click('#alt-toggle'); await page.waitForSelector('[data-stat=pitch-diff]');
    eq(await stat(page, 'pitch-diff'), '0'); eq(await stat(page, 'pitch-b'), '0'); ok((await stat(page, 'trunk-b')).startsWith('40 / 100'), `B 軀幹/肩：${await stat(page, 'trunk-b')}`);
    await page.fill('#tr-n', '30'); await page.fill('#el-n', '60'); await statIs(page, 'pitch-a', '20'); eq(await stat(page, 'pitch-b'), '20'); eq(await stat(page, 'pitch-diff'), '0');
    await page.fill('#tr-n', '70'); await page.fill('#sh-n', '150'); await page.waitForTimeout(100); ok(['0', '—'].includes(await stat(page, 'pitch-diff').catch(() => '—')), '極端組合不崩潰');
    await page.click('#alt-clear'); await page.waitForFunction(() => !document.querySelector('[data-stat=pitch-diff]'));
    ok((await page.locator('#wrist-viz svg').getAttribute('aria-label')).includes('device pitch'), 'svg aria-label');
    noProblems(page); await page.context().close();
  });

  await check('鍵盤：Tab 順序有可見焦點；Enter 開卡片；以鍵盤操作計算器', async () => {
    const page = await newPage(browser); await page.goto(U('')); await page.waitForSelector('.card');
    await page.keyboard.press('Tab'); eq(await page.evaluate(() => document.activeElement.className), 'skip'); await page.keyboard.press('Enter'); eq(await page.evaluate(() => document.activeElement.id === 'main' || location.hash), '#main');
    const bad = [];
    await page.goto(U('')); await page.waitForSelector('.card');
    let stops = 0;
    for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); if (await page.evaluate(() => document.activeElement === document.body)) break; stops++; const v = await page.evaluate(() => { const e = document.activeElement, own = getComputedStyle(e), card = e.closest('.card'), cs = card ? getComputedStyle(card) : null; const vis = s => s && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0; return { tag: e.tagName + '.' + (e.className || e.textContent.slice(0, 12)), visible: vis(own) || vis(cs) }; }); if (!v.visible) bad.push(v.tag); }
    ok(stops >= 13, `應至少有 13 個 Tab 停駐點（skip、brand、選單、10 卡片），實際 ${stops}`); eq(bad.join(','), '', '無可見焦點的元素');
    await page.goto(U('')); await page.waitForSelector('.card'); await page.locator('.card[data-module="01"] h3 a').focus(); await page.keyboard.press('Enter'); await page.waitForSelector('[data-stat=mean]'); ok(page.url().includes('01-emg-basics'), '鍵盤進入 01');
    await page.focus('#series-in'); await page.keyboard.press('Control+A'); await page.keyboard.type('3 4 5'); await statIs(page, 'mean', '4'); await page.keyboard.press('Tab'); eq(await page.evaluate(() => document.activeElement.tagName + ':' + (document.activeElement.dataset.example ? 'example' : '')), 'BUTTON:example', 'Tab 從 textarea 到範例按鈕（relative 模式下 baseline 為 disabled，被跳過）');
    await page.context().close();
  });

  await check('所有請求都落在 base path 之下，且沒有外部網路請求', async () => {
    const page = await newPage(browser); const seen = new Set();
    for (const [, path] of PAGES) { await page.goto(U(path)); await page.waitForLoadState('networkidle'); }
    for (const u of page.requests) seen.add(u);
    const out = [...seen].filter(u => !u.startsWith(origin + base) && !u.startsWith('data:') && !u.startsWith('blob:'));
    eq(out.join(','), '', '外部/越界請求'); noProblems(page); await page.context().close();
    return { requests: seen.size };
  });

  await check(`響應式：${VIEWPORTS.join('/')} px × ${PAGES.length} 頁無全頁橫向溢出、選單不超出視窗、觸控目標 ≥ 40px`, async () => {
    const issues = [];
    for (const w of VIEWPORTS) {
      const page = await newPage(browser, w, 800);
      for (const [name, path] of PAGES) {
        await page.goto(U(path)); await page.waitForLoadState('networkidle'); await page.waitForTimeout(150);
        const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bsw: document.body.scrollWidth }));
        if (m.sw > m.cw || m.bsw > m.cw) issues.push(`${name}@${w}: scrollWidth ${m.sw} > ${m.cw}`);
        const small = await page.evaluate(() => [...document.querySelectorAll('button, a.btn, input:not([type=radio]):not([type=hidden]), select, textarea, summary, .card h3 a')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 40 && !e.closest('[hidden]') && !(e.matches('.card h3 a')); }).map(e => e.tagName + '#' + (e.id || e.className)));
        if (small.length) issues.push(`${name}@${w}: 觸控目標過小 ${small.slice(0, 3).join(',')}`);
        await page.click('.menu > summary'); const box = await page.locator('.menu .panel').boundingBox(); if (box.x < -1 || box.x + box.width > w + 1) issues.push(`${name}@${w}: 選單超出視窗 ${JSON.stringify(box)}`);
        await page.keyboard.press('Escape');
      }
      noProblems(page); await page.context().close();
    }
    eq(issues.join('; '), '', '響應式問題');
  });
}

async function screenshots(origin, base, browser) {
  currentSuite = '截圖';
  await check('桌面／手機截圖（1440、768、390、360 px）', async () => {
    const list = [];
    for (const [w, pages] of [[1440, PAGES.slice(0, 3)], [768, PAGES.slice(0, 3)], [390, PAGES.slice(0, 3)], [360, PAGES.slice(1, 3)]]) {
      const page = await newPage(browser, w, w >= 768 ? 900 : 844, { dsf: 1 });
      for (const [name, path] of pages) {
        await page.goto(origin + base + path); await page.waitForLoadState('networkidle'); await page.waitForTimeout(300);
        const file = resolve(SHOTS, `${name}-${w}.png`); await page.screenshot({ path: file, fullPage: true }); list.push(file.split('/').pop());
      }
      await page.context().close();
    }
    // 互動狀態：計算器 ADC 模式 & IMU 姿態
    const p = await newPage(browser, 1440, 900); await p.goto(origin + base + 'modules/01-emg-basics/index.html'); await p.waitForSelector('[data-stat=mean]');
    await p.click('[data-example="ADC：512 附近"]'); await p.locator('#calc').screenshot({ path: resolve(SHOTS, 'emg-calculator-1440.png') }); list.push('emg-calculator-1440.png');
    await p.click('[data-load="rails"]'); await p.waitForSelector('#wf-desc :text("近端點")'); await p.waitForTimeout(200); await p.locator('#waveform').screenshot({ path: resolve(SHOTS, 'emg-waveform-rails-1440.png') }); list.push('emg-waveform-rails-1440.png');
    await p.goto(origin + base + 'modules/03-imu-basics/index.html'); await p.waitForSelector('[data-stat=ax]'); await p.click('#pose-tilt'); await p.fill('#yaw-n', '40');
    await p.locator('#attitude').screenshot({ path: resolve(SHOTS, 'imu-attitude-1440.png') }); list.push('imu-attitude-1440.png');
    await p.click('#alt-toggle'); await p.locator('#wrist').screenshot({ path: resolve(SHOTS, 'imu-wrist-1440.png') }); list.push('imu-wrist-1440.png');
    await p.context().close();
    return { files: list };
  });
}

const browser = await chromium.launch();
const root = await listen('/'), sub = await listen('/lab/data-lab/');
try {
  await suite('根路徑 /', root.origin, '/', browser);
  await suite('子路徑 /lab/data-lab/', sub.origin, '/lab/data-lab/', browser);
  await screenshots(root.origin, '/', browser);
} finally { await browser.close(); root.s.close(); sub.s.close(); }

const summary = { total: results.length, pass: results.filter(r => r.status === 'pass').length, fail: results.filter(r => r.status === 'fail').length };
writeFileSync(resolve(OUT, 'browser.json'), JSON.stringify({ tool: 'playwright-chromium', summary, results }, null, 1));
console.log(`\n瀏覽器測試：${summary.pass}/${summary.total} 通過，${summary.fail} 失敗`);
process.exit(summary.fail ? 1 : 0);
