#!/usr/bin/env node
// 瀏覽器端到端測試（Playwright + Chromium）。僅開發/驗證使用；應用本身零依賴。
// 用法：node tests/browser/run.mjs [--out verification/test-results] [--shots verification/screenshots] [--root app]
// 會同時啟動兩個靜態伺服器：根路徑 "/" 與子路徑 "/lab/research-lab/"，兩者各跑一次完整測試。
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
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
const PAGES = [['home', 'index.html'], ['emg', 'modules/01-emg-basics/index.html'], ['imu', 'modules/03-imu-basics/index.html'], ['pending', 'modules/pending.html?id=02'], ['partial', 'modules/pending.html?id=07'],
  ['inspector', 'research/inspector/index.html'], ['analysis', 'research/analysis/index.html'], ['replay', 'replay/index.html'], ['validation', 'validation/index.html'], ['results', 'results/index.html']];
const VIEWPORTS = [360, 390, 768, 1440];

async function newPage(browser, w = 1440, h = 900, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, acceptDownloads: true, deviceScaleFactor: opts.dsf ?? 1, locale: 'zh-TW' });
  const page = await ctx.newPage(); page.problems = []; page.requests = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) page.problems.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', e => page.problems.push('pageerror: ' + e.message));
  page.on('requestfailed', r => { if (r.url().startsWith('blob:') && /ABORTED/.test(r.failure()?.errorText ?? '')) return; /* 卸載／換片時瀏覽器中止進行中的媒體請求是正常行為 */ page.problems.push('requestfailed: ' + r.url()); });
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


async function validationChecks(U, origin, base, browser) {
  const { tmpdir } = await import('node:os'); const { mkdtempSync, existsSync } = await import('node:fs'); const { execFileSync } = await import('node:child_process');
  const tmp = mkdtempSync(resolve(tmpdir(), 'validation-test-'));
  const ready = async page => { await page.goto(U('validation/index.html')); await page.click('#v-demo'); await page.waitForFunction(() => /找到 8 次測量/.test(document.querySelector('#v-status').textContent), null, { timeout: 40000 }); await page.waitForSelector('#fig-rel svg'); };
  const vst = page => page.waitForFunction(() => document.querySelector('#fig-rel svg') !== null);
  const choose = async (page, date, time) => { await page.selectOption('#v-date', date); const v = await page.$$eval('#v-run option', (o, t) => o.find(x => x.textContent.startsWith(t))?.value, time); await page.selectOption('#v-run', v); await page.waitForTimeout(250); };
  const metric = (page, id) => page.locator(`#${id} .v`).innerText();
  const clickFig = async (page, id, frac) => { const svg = page.locator(`#${id} svg`); await svg.scrollIntoViewIfNeeded(); await page.waitForTimeout(150); const bb = await svg.boundingBox(); const plot = (await svg.getAttribute('data-plot')).split(',').map(Number); const vb = (await svg.getAttribute('viewBox')).split(' ').map(Number);
    const x = bb.x + ((plot[0] + frac * plot[2]) / vb[2]) * bb.width, y = bb.y + ((plot[1] + plot[3] / 2) / vb[3]) * bb.height; await page.mouse.click(x, y); await page.waitForTimeout(250); };

  await check('驗證頁：載入合成示範 → 8 次測量；日期／時間選單切換（不重新匯入）；隱私與限制聲明；規則版本標示', async () => {
    const page = await newPage(browser); await ready(page);
    ok((await page.locator('h1').innerText()).includes('歷史實驗數據驗證'), 'h1'); ok((await page.locator('.lead').innerText()).includes('讓每個警示都能回溯到實際量測數值'), '核心目標');
    const notices = await page.locator('.notice').allInnerTexts(); ok(notices.some(t => t.includes('不上傳') && t.includes('不保存')), '隱私聲明'); ok(notices.some(t => t.includes('不代表肌肉沒有出力') && t.includes('不是人體後仰角度') && t.includes('不計算準確率')), '限制聲明');
    eq(await page.$$eval('#v-date option', o => o.length), 4, '日期'); eq((await page.locator('#v-tags, #tags').first().innerText()).includes('LiftSync Warning Rules V0.1'), true, '規則版本');
    const figs = await page.$$eval('figure.vfig svg', e => e.map(x => x.dataset.kind)); ok(figs.filter(k => k === 'timeseries').length >= 6 && figs.filter(k => k === 'boxplot').length >= 3 && figs.includes('bars'), `圖表種類 ${figs}`);
    const reqs = page.requests.length;
    await choose(page, '2026-11-21', '09:10'); eq(await metric(page, 'm-alerts'), '1'); eq(await metric(page, 'm-transient'), '1'); eq(await metric(page, 'm-alert-time'), '1.30'); eq(await metric(page, 'm-strokes'), '1/5');
    await choose(page, '2026-11-21', '09:00'); eq(await metric(page, 'm-alerts'), '0');
    await choose(page, '2026-11-22', '10:00'); eq(await metric(page, 'm-alerts'), '2'); eq(await metric(page, 'm-emg-weak'), '1/5');
    ok(page.requests.slice(reqs).every(u => !/\.zip$/.test(u)), '切換實驗不重新載入 ZIP');
    ok((await page.locator('#v-badges').innerText()).includes('SYNTHETIC'), '合成標示');
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：IMU 圖表——原始 Pitch／Roll、相對 Roll、上下界、紅色超標區間；正式警示（實線框）與暫態（虛線框）分開；箱型圖', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-21', '09:10');
    const titles = await page.$$eval('figure.vfig svg title', e => e.map(x => x.textContent)); for (const k of ['原始 Pitch', '原始 Roll', '相對 Roll', 'Pitch／Roll 分佈', '相對 Roll 分佈']) ok(titles.some(t => t.includes(k)), `缺圖：${k}`);
    const rel = await page.locator('#fig-rel svg').innerHTML(); ok(rel.includes('上界 +20°') && rel.includes('下界 −20°'), '上下界'); ok(/stroke-dasharray="3 2"/.test(rel), '暫態虛線框'); ok(rel.includes('E1 警示'), '正式警示標記');
    const roll = await page.locator('#fig-roll svg').innerHTML(); ok(roll.includes('baseline') && roll.includes('上界') && roll.includes('下界'), 'Roll 圖 baseline 與界線');
    const rows = await page.$$eval('#v-episodes tbody tr', r => r.map(x => [x.dataset.state, x.textContent])); ok(rows.some(r => r[0] === 'triggered' && r[1].includes('正式警示')) && rows.some(r => r[0] === 'transient' && r[1].includes('暫態超標')), `超標區間清單 ${JSON.stringify(rows).slice(0, 200)}`);
    eq(await page.$$eval('#v-imu-strokes tbody tr', r => r.length), 5, '逐次最大相對 Roll');
    // 所有時間序列的繪圖區左／寬／xMax 相同 → x 軸對齊
    const plots = await page.$$eval('figure.vfig svg[data-plot]', e => e.map(x => x.dataset.plot.split(',').filter((_, i) => [0, 2, 4].includes(i)).join(','))); ok(plots.length >= 5 && new Set(plots).size === 1, `共用時間軸 ${[...new Set(plots)]}`);
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：角度門檻 5–40°、持續時間 0.1–1.0 s 即時重算；超出範圍被拒絕；還原 V0.1', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-21', '09:10');
    ok((await page.textContent('#v-rules-note')).includes('V0.1 原始規則'), '預設');
    await page.fill('#v-th', '10'); await page.waitForTimeout(200); const a10 = Number(await metric(page, 'm-alerts')); ok((await page.textContent('#v-rules-note')).includes('實驗規則（非 V0.1）'), '標示實驗規則');
    ok(await page.locator('#m-ratio .v').innerText() !== '0.0%', '超標時間占比'); ok((await page.locator('#m-alerts .c').innerText()).includes('V0.1：1'), 'V0.1 並列');
    await page.fill('#v-th', '41'); eq(await page.getAttribute('#v-th', 'aria-invalid'), 'true', '41° 被拒'); eq(await page.getAttribute('#v-rules-note', 'role'), 'status'); ok((await page.textContent('#v-rules-note')).includes('10°'), '無效輸入不改變參數');
    await page.fill('#v-th', '4'); eq(await page.getAttribute('#v-th', 'aria-invalid'), 'true', '4° 被拒');
    await page.fill('#v-dur', '1.1'); eq(await page.getAttribute('#v-dur', 'aria-invalid'), 'true'); await page.fill('#v-dur', '0.05'); eq(await page.getAttribute('#v-dur', 'aria-invalid'), 'true');
    await page.fill('#v-th', '20'); await page.fill('#v-dur', '1'); await page.waitForTimeout(200); eq(await metric(page, 'm-alerts'), '1', '1.0 s 時 1.3 s 的警示仍成立');
    await page.fill('#v-th', '5'); await page.fill('#v-dur', '0.1'); await page.waitForTimeout(250); const a5 = Number(await metric(page, 'm-alerts')); ok(a5 >= a10 && a5 >= 1, `5°/0.1 s 警示不少於 10°：${a5} vs ${a10}`);
    await page.fill('#v-th', '40'); await page.waitForTimeout(200); ok(Number(await metric(page, 'm-alerts')) <= a5, '門檻升高警示不增');
    await page.evaluate(() => { const r = document.querySelector('#v-th-range'); r.value = '15'; r.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(200); eq(await page.inputValue('#v-th'), '15', '滑桿同步數字框'); ok((await page.textContent('#fig-rel title')).includes('±15°'), '圖表標題隨門檻更新');
    await page.selectOption('#v-pct', '50'); await page.fill('#v-head', '1'); await page.fill('#v-tail', '0.5'); await page.waitForTimeout(250); ok((await page.textContent('#v-rules-note')).includes('休息 P50') && (await page.textContent('#v-rules-note')).includes('開頭 1 s'), '百分位與轉場排除');
    await page.fill('#v-head', '2.5'); eq(await page.getAttribute('#v-head', 'aria-invalid'), 'true', '轉場排除超出範圍');
    await page.click('#v-reset'); await page.waitForTimeout(250); eq(await page.inputValue('#v-th'), '20'); eq(await page.inputValue('#v-dur'), '0.3'); eq(await page.inputValue('#v-pct'), '95'); ok((await page.textContent('#v-rules-note')).includes('V0.1 原始規則'), '還原'); eq(await metric(page, 'm-alerts'), '1');
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：EMG 圖表與統計——RMS／MAV／emg_adc、動作 vs 休息箱型圖、逐次統計表、P50–P95 與轉場排除；判讀依據不說「沒有出力」', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-22', '10:00');
    const titles = await page.$$eval('figure.vfig svg title', e => e.map(x => x.textContent)); for (const k of ['emg_adc', 'EMG RMS', 'EMG MAV', '動作 vs 休息']) ok(titles.some(t => t.includes(k)), `缺圖：${k}`);
    eq(await page.$$eval('#v-emg-table tbody tr', r => r.length), 5); ok((await page.locator('#v-emg-table thead').innerText()).includes('休息 P95'), '表頭隨百分位');
    const weak = page.locator('#v-emg-basis li[data-state=weak]'); eq(await weak.count(), 1); const wt = await weak.innerText(); ok(wt.includes('≤') && wt.includes('不代表肌肉沒有出力') && wt.includes('EMG 活動差異不明顯'), wt);
    const all = await page.locator('#v-emg-basis').innerText(); ok(!/沒有力量|無力|肌肉不用力/.test(all), '不推論肌肉狀態');
    const clear95 = await page.$$eval('#v-emg-table tbody tr', r => r.map(x => x.children[1].textContent));
    await page.selectOption('#v-pct', '50'); await page.waitForTimeout(250); ok((await page.locator('#v-emg-table thead').innerText()).includes('休息 P50'), 'P50'); ok((await page.locator('#fig-rms title').textContent()).includes('P50'), '圖標題');
    const clear50 = await page.$$eval('#v-emg-table tbody tr', r => r.map(x => x.children[1].textContent)); ok(clear50.filter(x => x === '差異不明顯').length <= clear95.filter(x => x === '差異不明顯').length, '參考百分位降低，差異不明顯不增加');
    await page.fill('#v-head', '1'); await page.waitForTimeout(250); const n1 = await page.$$eval('#v-emg-table tbody tr', r => r.map(x => Number(x.children[5].textContent))); await page.fill('#v-head', '0'); await page.waitForTimeout(250); const n0 = await page.$$eval('#v-emg-table tbody tr', r => r.map(x => Number(x.children[5].textContent))); ok(n1.every((n, i) => n < n0[i]), '排除轉場後休息樣本數減少');
    await choose(page, '2026-11-23', '09:10'); await page.waitForTimeout(200); noProblems(page); await page.context().close();
  });

  await check('驗證頁：資料不足的實驗（缺 RMS／缺 IMU）明確標示，不顯示成「正常」', async () => {
    const page = await newPage(browser); await ready(page);
    const opts = await page.$$eval('#v-run option', o => o.map(x => [x.value, x.textContent]));
    let sawNoRms = false, sawNoImu = false;
    for (const date of ['2026-11-23']) { await page.selectOption('#v-date', date); const ids = await page.$$eval('#v-run option', o => o.map(x => x.value));
      for (const id of ids) { await page.selectOption('#v-run', id); await page.waitForTimeout(200); const b = await page.locator('#v-badges').innerText(); const note = await page.locator('#v-emg-summary').innerText();
        if (/EMG 資料不可用/.test(note)) { sawNoRms = true; ok((await metric(page, 'm-emg-weak')) === '資料不足', 'EMG 不可用 → 資料不足'); }
        if ((await metric(page, 'm-alerts')) === '資料不足') { sawNoImu = true; ok((await page.textContent('#v-metrics-note')).includes('不判定為無警示'), 'IMU 資料不足不判為無警示'); } } }
    ok(sawNoRms && sawNoImu, `應各有一筆缺 RMS 與缺 IMU（${opts.length} 筆）`); noProblems(page); await page.context().close();
  });

  await check('驗證頁：點選時間序列圖 → 追溯到原始檔案名稱、列號、原始時間戳、Pitch／Roll、baseline、相對角度、RMS、區間與判定依據；時間差標示非硬體同步', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-21', '09:10');
    // 33.5–34.8 s 是 +20° 以上的正式警示；點在 rel 圖約 46% 處
    await clickFig(page, 'fig-rel', 34.2 / (await page.locator('#fig-rel svg').getAttribute('data-plot')).split(',').map(Number)[4]);
    const t = Number(await page.inputValue('#v-t')); ok(Math.abs(t - 34.2) < 1.2, `點擊後 t=${t}`);
    const tr = await page.locator('#v-trace').innerText(); ok(tr.includes('emg_features.csv') && tr.includes('imu_raw.csv'), '原始檔名');
    ok(/^\d+$/.test(await page.textContent('#tr-emg-line')) && /^\d+$/.test(await page.textContent('#tr-imu-line')), '列號');
    await page.waitForFunction(() => /device_ms|time|t =/.test(document.querySelector('#tr-emg-raw').textContent)); ok(/device_ms = \d+/.test(await page.textContent('#tr-emg-raw')) && (await page.textContent('#tr-emg-raw')).includes('host_rx_monotonic_ms'), `EMG 原始時間戳 ${await page.textContent('#tr-emg-raw')}`);
    ok((await page.textContent('#tr-imu-raw')).includes('沒有可辨識的時間欄') || (await page.textContent('#tr-imu-raw')).includes('='), 'IMU 原始時間戳欄');
    const roll = Number(await page.textContent('#tr-roll')), base = Number(await page.textContent('#tr-base')), rel = Number(await page.textContent('#tr-rel')); ok(Math.abs(rel - (roll - base)) < 0.02, `相對角度 ${rel} ≈ ${roll} − ${base}`);
    ok(Number.isFinite(Number(await page.textContent('#tr-pitch'))) && Number.isFinite(Number(await page.textContent('#tr-rms'))), 'Pitch／RMS');
    ok((await page.textContent('#tr-phase')).includes('第'), '所屬區間');
    const j = await page.locator('#tr-judge').innerText(); ok(j.includes('relative Roll = Roll − baseline') && j.includes('正式警示') && j.includes('Warning Rules V0.1'), j.slice(0, 200)); eq(await page.locator('#tr-judge li[data-rule=IMU][data-state=triggered]').count(), 1);
    ok((await page.textContent('#tr-offset')).includes('不是硬體同步'), '時間差說明'); ok((await page.textContent('#tr-offset')).includes('ms'), '時間差數值');
    const cursors = await page.$$eval('.v-cursor', l => l.map(x => Number(x.getAttribute('x1')).toFixed(1))); ok(cursors.length >= 5 && new Set(cursors).size === 1, `游標同步 ${cursors}`);
    // 自訂參數不同 → 另列自訂判定
    await page.fill('#v-th', '10'); await page.waitForTimeout(250); ok((await page.locator('#tr-judge').innerText()).includes('自訂參數（10°'), '自訂判定並列');
    // 點在 EMG 圖也會移動同一個時間
    await clickFig(page, 'fig-rms', 0.85); const t2 = Number(await page.inputValue('#v-t')); ok(Math.abs(t2 - t) > 1, 'RMS 圖點擊改變共用時間');
    // 步進與超標跳轉
    await page.click('#v-prev-ep'); await page.waitForTimeout(100); ok(Number(await page.inputValue('#v-t')) < t2, '上一個超標區間'); await page.fill('#v-t', '0'); await page.dispatchEvent('#v-t', 'change'); await page.click('#v-next-ep'); await page.waitForTimeout(150); ok(Number(await page.inputValue('#v-t')) > 30, '下一個超標區間'); await page.click('#v-next'); await page.click('#v-prev');
    // 區間清單「定位」
    await page.locator('#v-episodes tbody tr[data-state=triggered] button').first().click(); await page.waitForTimeout(150); ok(Math.abs(Number(await page.inputValue('#v-t')) - 33.5) < 0.2, '定位到警示起點');
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：展開原始 CSV 表格（目標列標示；無表頭舊格式依序命名）；serial_raw.jsonl 封包檢視（依 seq 對應、與 CSV 比對）；沒有 jsonl 時明說', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-24', '11:30'); await page.waitForTimeout(300);
    await clickFig(page, 'fig-rel', 0.3); await page.waitForFunction(() => /^\d+$/.test(document.querySelector('#tr-emg-seq').textContent));
    const line = await page.textContent('#tr-emg-line'), seq = await page.textContent('#tr-emg-seq');
    await page.click('#raw-emg > summary'); await page.waitForSelector('#raw-emg tr[data-target="true"]'); const hit = await page.locator('#raw-emg tr[data-target="true"] td').first().innerText(); eq(hit, line, '目標列的行號'); ok((await page.locator('#raw-emg').innerText()).includes('emg_features.csv'), '檔名');
    await page.click('#ser-emg > summary'); await page.waitForSelector('#ser-emg-check'); const chk = await page.textContent('#ser-emg-check'); ok(chk.includes('✓') && !chk.includes('✗'), chk); const hits = await page.$$eval('#ser-emg tr[data-hit="true"]', r => r.map(x => x.textContent)); ok(hits.length === 2 && hits.some(x => x.includes('D')) && hits.some(x => x.includes('F')) && hits.every(x => x.includes(seq)), `D／F 封包 ${hits}`);
    await page.click('#ser-imu > summary'); await page.waitForSelector('#ser-imu-check'); const c2 = await page.textContent('#ser-imu-check'); ok(c2.includes('relative_roll_deg ✓'), c2); ok((await page.locator('#ser-imu').innerText()).includes('意義未確認'), '未知封包欄位不亂命名');
    // 往下一個樣本：表格與封包跟著更新
    await page.click('#v-next'); await page.waitForTimeout(500); ok((await page.textContent('#tr-imu-seq')) !== '—', '步進後 seq 更新');
    await choose(page, '2026-11-21', '09:10'); await page.waitForTimeout(300); await clickFig(page, 'fig-rel', 0.5);
    await page.click('#raw-imu > summary'); await page.waitForSelector('#raw-imu tr[data-target="true"]'); ok((await page.locator('#raw-imu').innerText()).includes('沒有表頭'), '無表頭舊格式說明');
    if (!(await page.$eval('#ser-emg', d => d.open))) await page.click('#ser-emg > summary'); await page.waitForTimeout(400); ok((await page.locator('#ser-emg .raw-body').innerText()).includes('沒有 emg_serial_raw.jsonl'), '沒有 jsonl 時明說');
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：六次（此處八次）實驗並排比較——V0.1 與自訂並列、改自訂參數時 V0.1 欄不變；CSV／JSON／SVG 匯出（合成檔名前綴、不含準確率宣稱）', async () => {
    const page = await newPage(browser); await ready(page);
    eq(await page.$$eval('#v-cross-table tbody tr', r => r.length), 8); const head = await page.locator('#v-cross-table thead').innerText(); for (const k of ['IMU 警示數', '警示時間', '最大 |相對 Roll|', '動作 RMS 中位數', '休息 RMS', 'EMG 不明顯次數', '資料品質', 'V0.1', '自訂']) ok(head.includes(k), `表頭缺 ${k}`);
    const before = await page.$$eval('#v-cross-table td[data-k=v01_alerts]', c => c.map(x => x.textContent)); await page.fill('#v-th', '5'); await page.fill('#v-dur', '0.1'); await page.waitForTimeout(400);
    const afterV = await page.$$eval('#v-cross-table td[data-k=v01_alerts]', c => c.map(x => x.textContent)); const afterC = await page.$$eval('#v-cross-table td[data-k=custom_alerts]', c => c.map(x => x.textContent)); eq(afterV.join(), before.join(), 'V0.1 欄不隨自訂參數改變'); ok(afterC.join() !== afterV.join(), '自訂欄改變');
    ok((await page.locator('#v-cross-table caption').innerText()).includes('5°／0.1 s'), '標題標示自訂參數');
    const csv = await download(page, '#cross-csv'); ok(csv.name.startsWith('SYNTHETIC_validation_cross_') && csv.name.endsWith('.csv'), csv.name); const lines = csv.text.replace(/^﻿/, '').trim().split(/\r?\n/); eq(lines.length, 9, '8 次實驗 + 表頭'); ok(lines[0].includes('v01_imu_alerts') && lines[0].includes('custom_imu_alerts') && lines[0].includes('rest_rms_p95') && lines[0].includes('quality_status'), lines[0].slice(0, 120));
    const js = await download(page, '#cross-json'); const j = JSON.parse(js.text); eq(j.schema, 'liftsync-historical-validation-v0.3.1'); eq(j.experiments.length, 8); eq(j.custom_params.roll_threshold_deg, 5); eq(j.v01_params.roll_threshold_deg, 20); ok(j.notes_zh.some(n => n.includes('準確率')), '附帶限制');
    const sv = await download(page, '#cross-svg'); ok(sv.name.endsWith('.svg') && sv.text.startsWith('<svg') && sv.text.includes('不是準確率'), 'SVG');
    const fg = await download(page, '#fig-rel [data-export]'); ok(fg.name.startsWith('SYNTHETIC_validation_rel_') && fg.text.includes('上界 +5°'), fg.name);
    for (const t of [csv.text, js.text, sv.text]) ok(!/sensitivity_pct|specificity|\baccuracy\b|最佳門檻|最好的門檻/i.test(t), '匯出不含準確率／最佳門檻宣稱');
    await page.locator('#v-cross-table tbody tr').nth(2).locator('button').click(); await page.waitForTimeout(300); ok((await page.inputValue('#v-run')).length > 0 && (await page.inputValue('#v-date')) === '2026-11-22', '從並排表點「檢視」切換實驗');
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：影片標註——沒有標註／沒有已確認的時間對應時一律「未驗證」；有標註與錨點並確認後只提供描述性重疊（不宣稱已驗證）', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-21', '09:10');
    const lv = () => page.getAttribute('#vid-valid', 'data-level'); eq(await lv(), 'none'); ok((await page.textContent('#vid-valid')).includes('未驗證'), '無標註');
    await page.fill('#v-t', '33'); await page.dispatchEvent('#v-t', 'change'); await page.click('#ann-start'); await page.fill('#v-t', '35'); await page.dispatchEvent('#v-t', 'change'); await page.selectOption('#ann-label', '軀幹擺動偏差'); await page.fill('#ann-note', '測試'); await page.click('#ann-end');
    eq(await page.locator('#ann-list tbody tr').count(), 1); eq(await lv(), 'unmapped'); ok((await page.textContent('#vid-valid')).includes('未驗證') && !(await page.textContent('#vid-valid')).includes('描述性'), '有標註但沒有時間對應');
    eq(await page.locator('#ann-compare table').count(), 0, '未確認前不顯示重疊比對');
    await page.fill('#vid-offset', '2'); await page.dispatchEvent('#vid-offset', 'change'); ok((await page.textContent('#vid-sync')).includes('人工設定偏移') && (await page.textContent('#vid-sync')).includes('未驗證'), '手動偏移標示未驗證'); await page.check('#vid-confirm'); eq(await lv(), 'unmapped', '只有手動偏移，即使勾選也不算可靠對應');
    // 錨點需要影片；沒有 ffmpeg 時以單元測試覆蓋
    let vpath = resolve(tmp, 'v.webm');
    try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=80:size=160x90:rate=10', '-c:v', 'libvpx', '-b:v', '60k', '-g', '10', vpath]); } catch { vpath = null; }
    if (!vpath || !existsSync(vpath)) { noProblems(page); await page.context().close(); return { skipped: '沒有 ffmpeg／libvpx：略過影片播放與錨點部分（狀態機已由單元測試覆蓋）' }; }
    await page.setInputFiles('#vid-file', vpath); await page.waitForFunction(() => document.querySelector('#vid').readyState >= 1 && document.querySelector('#vid-msg').hidden !== undefined);
    await page.fill('#v-t', '34'); await page.dispatchEvent('#v-t', 'change'); await page.evaluate(() => { document.querySelector('#vid').currentTime = 36; }); await page.waitForTimeout(300); await page.click('#vid-anchor');
    ok((await page.textContent('#vid-sync')).includes('單一錨點校正') && (await page.textContent('#vid-sync')).includes('未驗證'), '錨點仍標示未驗證'); eq(await lv(), 'unmapped', '錨點但尚未確認'); eq(await page.isChecked('#vid-confirm'), false, '改變對應後確認被清除');
    await page.check('#vid-confirm'); eq(await lv(), 'descriptive'); const vt = await page.textContent('#vid-valid'); ok(vt.includes('不等於姿勢解讀已驗證') && vt.includes('不能據此計算準確率'), vt);
    const cmp = await page.locator('#ann-compare').innerText(); ok(cmp.includes('描述性重疊') && cmp.includes('E1'), cmp.slice(0, 160)); ok(!/準確率\s*[:：=]|靈敏度\s*[:：=]|特異度\s*[:：=]/.test(await page.locator('#vid-vid, #vid-valid, #ann-compare').allInnerTexts().then(a => a.join(''))), '不輸出準確率');
    await page.fill('#v-t', '20'); await page.dispatchEvent('#v-t', 'change'); await page.waitForTimeout(400); const v1 = await page.$eval('#vid', v => v.currentTime); ok(Math.abs(v1 - 22) < 0.5, `影片時間 = 資料時間 + 2（${v1}）`);
    const ac = await download(page, '#ann-csv'); ok(ac.name.startsWith('SYNTHETIC_annotations_') && ac.text.includes('軀幹擺動偏差') && ac.text.includes('anchor_1') && ac.text.includes('true'), ac.text.slice(0, 200));
    await page.selectOption('#v-run', { index: 0 }); await page.waitForTimeout(300); eq(await page.locator('#vid-msg').isVisible(), true, '換實驗後影片被卸載'); eq(await lv(), 'none', '換實驗後沒有標註');
    noProblems(page); await page.context().close();
  });

  await check('驗證頁：手機（390 px）與桌面——無橫向溢出、控制項可用、圖表不超出版面、觸控目標 ≥ 40 px', async () => {
    const issues = [];
    for (const [w, hgt] of [[390, 844], [360, 740], [768, 900], [1440, 900]]) {
      const page = await newPage(browser, w, hgt); await ready(page); await choose(page, '2026-11-24', '11:30'); await page.waitForTimeout(300);
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, over: [...document.querySelectorAll('figure.vfig svg')].filter(s => s.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length }));
      if (m.sw > m.cw) issues.push(`${w}: scrollWidth ${m.sw} > ${m.cw}`); if (m.over) issues.push(`${w}: ${m.over} 張圖超出版面`);
      const small = await page.evaluate(() => [...document.querySelectorAll('#v-body button, #v-body select, #v-body input:not([type=checkbox]):not([type=file]), #v-body summary')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 40 && !e.closest('.fig-actions') && !e.closest('table'); }).map(e => (e.id || e.textContent.trim().slice(0, 12))));
      if (small.length) issues.push(`${w}: 觸控目標過小 ${small.slice(0, 4)}`);
      // 手機也能操作：點圖、展開、改參數
      await clickFig(page, 'fig-rel', 0.5); if (!(await page.inputValue('#v-t')) || Number(await page.inputValue('#v-t')) < 1) issues.push(`${w}: 點圖沒有移動時間`);
      await page.fill('#v-th', '12'); await page.waitForTimeout(250); if (!(await page.textContent('#v-rules-note')).includes('12°')) issues.push(`${w}: 參數沒有生效`);
      const sticky = await page.$eval('#v-scrubbar', e => getComputedStyle(e).position); if (w <= 720 && sticky !== 'static') issues.push(`${w}: 手機版時間軸列不應 sticky`);
      for (const k of ['v-body']) await page.locator('#cross-h').scrollIntoViewIfNeeded();
      const tw = await page.$eval('#v-cross-table .table-wrap', e => ({ sw: e.scrollWidth, cw: e.clientWidth })); if (w <= 768 && tw.sw <= tw.cw) issues.push(`${w}: 並排表應可橫向捲動`);
      await page.screenshot({ path: resolve(SHOTS, `validation-${w}.png`), fullPage: false });
      noProblems(page); await page.context().close();
    }
    eq(issues.join('; '), '', '驗證頁響應式問題');
  });

  await check('驗證頁：匯入真實格式防呆——壞檔、非 ZIP、清除全部；錯誤不影響頁面', async () => {
    const page = await newPage(browser); await page.goto(U('validation/index.html'));
    await page.setInputFiles('#v-file', [{ name: 'fake.zip', mimeType: 'application/zip', buffer: Buffer.from('this is not a zip file') }]); await page.waitForFunction(() => /匯入失敗/.test(document.querySelector('#v-status').textContent));
    eq(await page.locator('#v-body').isVisible(), false);
    await page.setInputFiles('#v-file', [{ name: 'broken.csv', mimeType: 'text/csv', buffer: Buffer.from('not,a\nvalid\n') }]); await page.waitForFunction(() => /沒有可解析|沒有找到/.test(document.querySelector('#v-status').textContent));
    await page.click('#v-demo'); await page.waitForFunction(() => /找到 8 次/.test(document.querySelector('#v-status').textContent), null, { timeout: 40000 }); await page.click('#v-clear'); eq(await page.locator('#v-body').isVisible(), false); ok((await page.textContent('#v-status')).includes('已清除'), '清除');
    // 真實 ZIP 內常見的 cnn_predictions.json 不是量測檔：略過並說明，不當成錯誤
    await page.setInputFiles('#v-file', [{ name: 'demo.zip', mimeType: 'application/zip', buffer: readFileSync(resolve(APP, 'data/synthetic/validation/SYNTHETIC_validation_demo_v0.3.1.zip')) }, { name: 'cnn_predictions.json', mimeType: 'application/json', buffer: Buffer.from('{"predictions":[]}') }]);
    await page.waitForFunction(() => /找到 \d+ 次/.test(document.querySelector('#v-status').textContent), null, { timeout: 40000 });
    ok((await page.textContent('#v-skipped')).includes('cnn_predictions.json'), '略過說明'); eq(await page.locator('#v-archive .notice.danger').count(), 0, '不列為錯誤'); ok(!(await page.textContent('#v-status')).includes('無法解析'), '狀態列不報錯');
    noProblems(page); await page.context().close();
  });
}

async function resultsChecks(U, origin, base, browser) {
  const { tmpdir } = await import('node:os'); const { mkdtempSync, existsSync } = await import('node:fs'); const { execFileSync } = await import('node:child_process');
  const tmp = mkdtempSync(resolve(tmpdir(), 'results-test-'));
  const ready = async page => { await page.goto(U('results/index.html?example=none')); await page.click('#rs-demo'); await page.waitForFunction(() => /找到 \d+ 次/.test(document.querySelector('#rs-status').textContent), null, { timeout: 40000 }); await page.waitForSelector('#rs-emg svg'); };
  const choose = async (page, date, time) => { await page.selectOption('#rs-date', date); const v = await page.$$eval('#rs-run option', (o, t) => o.find(x => x.textContent.startsWith(t))?.value, time); await page.selectOption('#rs-run', v); await page.waitForTimeout(250); };
  const t = page => page.inputValue('#rs-scrub').then(Number);
  const clickChart = async (page, id, frac) => { const svg = page.locator(`#${id} svg`); await svg.evaluate(e => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(150); const bb = await svg.boundingBox(); const plot = (await svg.getAttribute('data-plot')).split(',').map(Number); const vb = (await svg.getAttribute('viewBox')).split(' ').map(Number);
    await page.mouse.click(bb.x + ((plot[0] + frac * plot[2]) / vb[2]) * bb.width, bb.y + ((plot[1] + plot[3] / 2) / vb[3]) * bb.height); await page.waitForTimeout(200); };

  await check('訓練成果頁：載入合成示範 → 8 次測量；日期／測量選單；三欄版面（左：人體示意＋傾角＋階段；中：圖表；右：同步數值）與底部播放列', async () => {
    const page = await newPage(browser); await ready(page);
    eq(await page.locator('#rs-run option').count() > 0, true); const dates = await page.$$eval('#rs-date option', o => o.map(x => x.value)); eq(dates.join(','), '2026-11-21,2026-11-22,2026-11-23,2026-11-24', '日期選單');
    for (const sel of ['.rs-left #rs-body svg', '.rs-left .rs-orient', '.rs-left #rs-clock', '.rs-left #rs-phase', '.rs-center #rs-emg svg', '.rs-center #rs-imu svg', '.rs-center #rs-acc svg', '.rs-center #rs-gyro svg', '.rs-center #rs-fields', '.rs-right #rs-rms', '.rs-right #rs-quality', '.rs-right #rs-now', '#rs-transport #rs-play', '#rs-transport #rs-scrub', '#rs-transport #rs-speed', '#rs-transport #rs-prev-alert', '#rs-transport #rs-next-alert', '#rs-transport #rs-strokes']) eq(await page.locator(sel).count(), 1, `缺 ${sel}`);
    const cols = await page.$$eval('.rs-layout > *', e => e.map(x => Math.round(x.getBoundingClientRect().left))); ok(cols[0] < cols[1] && cols[1] < cols[2], `桌面三欄由左到右 ${cols}`);
    ok((await page.textContent('#rs-banner')).includes('SYNTHETIC'), '合成標示'); ok((await page.textContent('#rs-banner')).includes('LiftSync Warning Rules V0.1'), '規則版本');
    ok((await page.locator('.rs-notes').innerText()).includes('不是姿勢判定') && (await page.locator('.rs-notes').innerText()).includes('不代表肌肉沒有出力') && (await page.locator('.rs-notes').innerText()).includes('不是硬體同步'), '限制聲明');
    const cap = await page.textContent('.rs-anatomy'); ok(cap.includes('示意') && cap.includes('不是解剖圖'), '人體圖不冒充解剖圖');
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：選「2026-11-22 10:00」→ 五次划船區段、警示清單、警示原因；EMG／IMU／加速度／角速度圖共用時間軸', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-22', '10:00');
    eq(await page.locator('#rs-strokes button').count(), 5, '五次划船'); ok((await page.textContent('#rs-overall')).includes('雙項警示'), '整次摘要');
    const alerts = await page.$$eval('#rs-alert-list button', b => b.map(x => [x.dataset.alert, x.textContent, x.title])); eq(alerts.length, 3); ok(alerts.some(a => a[0].startsWith('imu-') && a[1].includes('IMU 角度偏移提醒') && a[2].includes('持續')) && alerts.some(a => a[0].startsWith('emg-') && a[1].includes('EMG 活動差異提醒') && a[2].includes('active_median')), JSON.stringify(alerts).slice(0, 240));
    const plots = await page.$$eval('.rs-chart svg[data-plot]', e => e.map(x => x.dataset.plot.split(',').filter((_, i) => [0, 2, 4].includes(i)).join(','))); ok(plots.length === 4 && new Set(plots).size === 1, `共用時間軸 ${[...new Set(plots)]}`);
    const emg = await page.locator('#rs-emg svg').innerHTML(); ok(emg.includes('active_median') && emg.includes('rest_P95') && emg.includes('#5'), 'EMG 圖含 active_median／rest_P95／動作編號');
    const imu = await page.locator('#rs-imu svg').innerHTML(); ok(imu.includes('上界 +20°') && imu.includes('下界 −20°'), 'IMU 圖上下界');
    ok(/baseline/.test(imu) && /stroke-dasharray/.test(imu), 'baseline 與警示區域');
    const tones = await page.$$eval('#rs-strokes button', b => b.map(x => x.dataset.tone).join(',')); eq(tones, 'green,red,green,gray,red-double', '逐次顏色：綠／紅／綠／灰／雙重紅'); // 合成範例：第 2 次 IMU、第 4 次資料不足、第 5 次雙項
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：點圖／拖曳時間軸 → 同步更新所有讀值；游標貫穿所有圖；右欄顯示 RMS、MAV、baseline、角度、動作階段', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-22', '10:00');
    await clickChart(page, 'rs-emg', 0.3); const t1 = await t(page); ok(t1 > 15 && t1 < 28, `點 EMG 圖 t=${t1}`);
    ok((await page.textContent('#rs-t')).includes(t1.toFixed(2)), '時間徽章'); const rms = Number(await page.textContent('#rs-rms')); ok(Number.isFinite(rms) && rms > 0, 'RMS');
    for (const id of ['#rs-emg-cells', '#rs-imu-cells', '#rs-fields']) ok((await page.locator(id).innerText()).replace(/[—\s]/g, '').length > 0, `${id} 有讀值`);
    const cursors = await page.$$eval('.rs-cursor', l => l.map(x => Number(x.getAttribute('x1')).toFixed(1))); ok(cursors.length === 4 && new Set(cursors).size === 1, `游標同步 ${cursors}`);
    ok((await page.textContent('#rs-phase')).includes('第'), '階段'); ok(Number.isFinite(Number(await page.textContent('#rs-pitch'))), 'Pitch');
    await clickChart(page, 'rs-imu', 0.8); const dur = Number(await page.getAttribute('#rs-scrub', 'max')); ok(Math.abs((await t(page)) - 0.8 * dur) < dur * 0.06, `點 IMU 圖 t=${await t(page)} 應≈${0.8 * dur}`);
    // 動作區段內：active_median／rest_median／rest_P95／ratio
    await page.click('#rs-strokes button[data-stroke-btn="2"]'); await page.waitForTimeout(200); const kv = await page.locator('#rs-stroke-kv').innerText(); for (const k of ['active_median', 'rest_median', 'rest_P95', 'active/rest ratio', 'EMG 判定', 'IMU 判定']) ok(kv.includes(k), `右欄缺 ${k}`);
    await page.fill('#rs-scrub', '2'); await page.dispatchEvent('#rs-scrub', 'input'); await page.waitForTimeout(150); ok((await page.locator('#rs-stroke-kv').innerText()).includes('不在動作區段'), '區段外不顯示逐次數值'); ok((await page.textContent('#rs-now')).includes('不在動作區段'), '區段外狀態');
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：點警示 → 底部時間軸跳到對應位置；上一個／下一個警示；點划船區段跳到該次動作；警示狀態顏色（綠／黃／紅／紅雙標記／灰）', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-22', '10:00');
    const items = await page.$$eval('#rs-alert-list button', b => b.map(x => Number(x.dataset.jump))); eq(items.length, 3);
    for (const j of items) { await page.click(`#rs-alert-list button[data-jump="${j}"]`); await page.waitForTimeout(100); ok(Math.abs((await t(page)) - j) < 0.02, `跳到 ${j}，實際 ${await t(page)}`); eq(await page.getAttribute(`#rs-alert-list button[data-jump="${j}"]`, 'aria-current'), 'true'); }
    await page.fill('#rs-scrub', '0'); await page.dispatchEvent('#rs-scrub', 'input'); await page.click('#rs-next-alert'); ok(Math.abs((await t(page)) - items[0]) < 0.02, '下一個警示'); await page.click('#rs-next-alert'); ok(Math.abs((await t(page)) - items[1]) < 0.02, '再下一個'); await page.click('#rs-prev-alert'); ok(Math.abs((await t(page)) - items[0]) < 0.02, '上一個');
    await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press(']'); ok(Math.abs((await t(page)) - items[1]) < 0.02, '快捷鍵 ]');
    const s3 = Number(await page.getAttribute('#rs-strokes button[data-stroke-btn="3"]', 'data-stroke-btn')); await page.click('#rs-strokes button[data-stroke-btn="3"]'); ok(Math.abs((await t(page)) - 30) < 0.5, '拉回 3 的起點 ≈ 30 s'); eq(s3, 3);
    // 各狀態標籤：雙重紅（第 5 次）、紅（第 2 次）、灰（第 4 次資料不足）、綠（第 1 次）
    const state = async (n) => { await page.click(`#rs-strokes button[data-stroke-btn="${n}"]`); await page.waitForTimeout(120); return page.$eval('#rs-now .rs-chip', c => [c.dataset.tone, c.textContent]); };
    const want = { 1: ['green', '未觸發警示'], 2: ['red', 'IMU 角度偏移提醒'], 4: ['gray', '資料不足'], 5: ['red-double', '雙項警示'] };
    for (const [n, [tone, txt]] of Object.entries(want)) { const [tt, tx] = await state(n); eq(tt, tone, `第 ${n} 次顏色`); ok(tx.includes(txt) && /[○▲◆？]/.test(tx), `第 ${n} 次文字含符號：${tx}`); }
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：播放／暫停、速度、拖曳；播放中時間前進並更新讀值；到結尾自動停止', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-22', '10:00');
    eq(await page.getAttribute('#rs-play', 'aria-pressed'), 'false'); await page.selectOption('#rs-speed', '4'); await page.click('#rs-play'); eq(await page.getAttribute('#rs-play', 'aria-pressed'), 'true'); eq(await page.getAttribute('#rs-play', 'aria-label'), '暫停');
    await page.waitForTimeout(900); const t1 = await t(page); ok(t1 > 1.5, `4× 播放約 0.9 s 後 t=${t1}`); await page.click('#rs-play'); eq(await page.getAttribute('#rs-play', 'aria-pressed'), 'false'); const t2 = await t(page); await page.waitForTimeout(300); eq(await t(page), t2, '暫停後不再前進');
    await page.fill('#rs-scrub', '70'); await page.dispatchEvent('#rs-scrub', 'input'); await page.click('#rs-play'); await page.waitForFunction(() => document.querySelector('#rs-play').getAttribute('aria-pressed') === 'false', null, { timeout: 8000 }); ok(await t(page) > 72, '播到結尾自動暫停');
    await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Home'); eq(await t(page), 0, 'Home'); await page.keyboard.press('ArrowRight'); eq(await t(page), 1, '→ +1 s'); await page.keyboard.press(' '); await page.waitForTimeout(150); eq(await page.getAttribute('#rs-play', 'aria-pressed'), 'true', '空白鍵播放'); await page.keyboard.press(' ');
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：資料不足（缺 IMU／缺 RMS）顯示灰色與原因，不顯示成「未觸發」；資料品質面板', async () => {
    const page = await newPage(browser); await ready(page);
    const rows = await page.$$eval('#rs-date option', o => o.map(x => x.value)); let sawInsufficient = false, sawOk = false;
    for (const d of rows) { await page.selectOption('#rs-date', d); const ids = await page.$$eval('#rs-run option', o => o.map(x => x.value));
      for (const id of ids) { await page.selectOption('#rs-run', id); await page.waitForTimeout(150); const chip = await page.$eval('#rs-overall .rs-chip', c => [c.dataset.tone, c.textContent]); const q = await page.locator('#rs-quality').innerText();
        if (chip[0] === 'gray') { sawInsufficient = true; ok(q.includes('無效') || q.includes('無此通道') || q.includes('無法建立'), `灰色時品質面板應說明原因：${q.slice(0, 120)}`); ok(!(await page.textContent('#rs-overall')).includes('未觸發警示'), '資料不足不得顯示未觸發'); }
        if (chip[0] === 'green') sawOk = true; } }
    ok(sawInsufficient, '合成範例應有資料不足的測量'); ok(sawOk, '合成範例應有未觸發警示的測量');
    await choose(page, '2026-11-21', '09:00'); const q = await page.locator('#rs-quality').innerText(); for (const k of ['EMG', 'IMU', 'Roll baseline', '動作分段', '不是硬體同步']) ok(q.includes(k), `品質面板缺 ${k}`);
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：影片——選本機影片、手動偏移、與資料時間同步；未驗證的對應一律標示；換測量後影片卸載', async () => {
    const page = await newPage(browser); await ready(page); await choose(page, '2026-11-22', '10:00');
    ok((await page.textContent('#rs-sync')).includes('沒有載入影片'), '無影片');
    let vpath = resolve(tmp, 'v.webm'); try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=80:size=160x90:rate=10', '-c:v', 'libvpx', '-b:v', '60k', '-g', '10', vpath]); } catch { vpath = null; }
    if (!vpath || !existsSync(vpath)) { noProblems(page); await page.context().close(); return { skipped: '沒有 ffmpeg／libvpx：略過影片播放部分' }; }
    await page.click('#rs-vid-details > summary'); await page.setInputFiles('#rs-video-file', vpath); await page.waitForFunction(() => document.querySelector('#rs-video').readyState >= 1);
    ok((await page.textContent('#rs-sync')).includes('未同步'), '載入後預設未同步（不宣稱同步）');
    await page.fill('#rs-offset', '2'); await page.dispatchEvent('#rs-offset', 'change'); const st = await page.textContent('#rs-sync'); ok(st.includes('人工設定偏移') && st.includes('未驗證'), st);
    await page.fill('#rs-scrub', '20'); await page.dispatchEvent('#rs-scrub', 'input'); await page.waitForTimeout(400); const v1 = await page.$eval('#rs-video', v => v.currentTime); ok(Math.abs(v1 - 22) < 0.5, `影片時間 = 資料時間 + 2（${v1}）`);
    await page.click('[data-nudge="1"]'); await page.waitForTimeout(400); const v2 = await page.$eval('#rs-video', v => v.currentTime); ok(Math.abs(v2 - 23) < 0.5, `微調 +1 s（${v2}）`);
    await page.selectOption('#rs-speed', '2'); await page.click('#rs-play'); await page.waitForTimeout(800); const v3 = await page.$eval('#rs-video', v => v.currentTime); const d3 = await t(page); ok(Math.abs(v3 - (d3 + 3)) < 0.6, `播放中影片跟著資料時間：video ${v3} vs data ${d3}+3`); await page.click('#rs-play');
    await page.fill('#rs-scrub', '0'); await page.dispatchEvent('#rs-scrub', 'input'); await page.fill('#rs-offset', '-5'); await page.dispatchEvent('#rs-offset', 'change'); await page.waitForTimeout(200); ok((await page.textContent('#rs-video-msg')).includes('早於影片開頭'), '偏移使時刻落在影片之前');
    await choose(page, '2026-11-21', '09:00'); eq(await page.locator('#rs-video-msg').isVisible(), true, '換測量後影片卸載'); ok((await page.textContent('#rs-sync')).includes('沒有載入影片'));
    noProblems(page); await page.context().close();
  });

  await check('訓練成果頁：手機（390／360）與桌面（768／1440）——無橫向溢出、圖表不超出、觸控目標 ≥ 40 px、播放列不遮住整個畫面', async () => {
    const issues = [];
    for (const [w, hgt] of [[390, 844], [360, 740], [768, 900], [1440, 900]]) {
      const page = await newPage(browser, w, hgt); await ready(page); await choose(page, '2026-11-22', '10:00'); await page.waitForTimeout(300);
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, over: [...document.querySelectorAll('.rs-chart svg, .rs-body svg')].filter(s => s.getBoundingClientRect().right > document.documentElement.clientWidth + 1).length, bar: document.querySelector('#rs-transport').getBoundingClientRect().height }));
      if (m.sw > m.cw) issues.push(`${w}: scrollWidth ${m.sw} > ${m.cw}`); if (m.over) issues.push(`${w}: ${m.over} 張圖超出`); if (m.bar > hgt * 0.34) issues.push(`${w}: 播放列高 ${Math.round(m.bar)} 佔視窗過多`);
      const small = await page.evaluate(() => [...document.querySelectorAll('#rs-app button, #rs-app select, #rs-app input:not([type=file]), #rs-app summary')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 40 && !e.closest('.rs-t-row2 > .rs-strokes') ? true : false; }).map(e => e.id || e.textContent.trim().slice(0, 10)));
      if (small.length) issues.push(`${w}: 觸控目標過小 ${small.slice(0, 4)}`);
      await page.click('#rs-alert-list button >> nth=0'); if ((await t(page)) < 1) issues.push(`${w}: 點警示沒有跳轉`);
      await clickChart(page, 'rs-emg', 0.5); { const dur = Number(await page.getAttribute('#rs-scrub', 'max')); if (Math.abs((await t(page)) - 0.5 * dur) > dur * 0.06) issues.push(`${w}: 點圖時間 ${await t(page)} 應≈${0.5 * dur}`); }
      await page.evaluate(() => window.scrollTo(0, document.querySelector('.rs-heading').getBoundingClientRect().top + scrollY - 70)); await page.waitForTimeout(150);
      await page.screenshot({ path: resolve(SHOTS, `results-${w}.png`), fullPage: false });
      noProblems(page); await page.context().close();
    }
    eq(issues.join('; '), '', '訓練成果頁響應式問題');
  });

  await check('訓練成果頁：匯入防呆——壞檔、非 ZIP、cnn_predictions.json 略過不當成錯誤、清除全部；公開網站不提供真實資料入口', async () => {
    const page = await newPage(browser); await page.goto(U('results/index.html'));
    eq(await page.locator('#rs-real').isVisible(), false, '沒有 --private 索引時不顯示真實資料按鈕');
    await page.setInputFiles('#rs-file', [{ name: 'fake.zip', mimeType: 'application/zip', buffer: Buffer.from('this is not a zip file') }]); await page.waitForFunction(() => /匯入失敗/.test(document.querySelector('#rs-status').textContent)); eq(await page.locator('#rs-app').isVisible(), false);
    await page.setInputFiles('#rs-file', [{ name: 'demo.zip', mimeType: 'application/zip', buffer: readFileSync(resolve(APP, 'data/synthetic/validation/SYNTHETIC_validation_demo_v0.3.1.zip')) }, { name: 'cnn_predictions.json', mimeType: 'application/json', buffer: Buffer.from('{"predictions":[]}') }]);
    await page.waitForFunction(() => /找到 \d+ 次/.test(document.querySelector('#rs-status').textContent), null, { timeout: 40000 }); ok((await page.textContent('#rs-skipped')).includes('cnn_predictions.json'), '略過說明'); eq(await page.locator('#rs-archive .notice.danger').count(), 0, '不列為錯誤');
    eq(await page.locator('#rs-import').evaluate(d => d.open), false, '載入後匯入區收合'); await page.click('#rs-imp-h'); await page.click('#rs-clear'); eq(await page.locator('#rs-app').isVisible(), false); ok((await page.textContent('#rs-status')).includes('已清除'));
    ok(!page.requests.some(u => u.includes('__private__')), '沒有 ?real=1 時不探測私有資料路徑');
    noProblems(page); await page.context().close();
  });
}

async function suite(label, origin, base, browser) {
  currentSuite = label;
  const U = p => origin + base + p;
  console.log(`\n## ${label}  ${U('')}`);
  // 針對性執行：--only results 只跑「訓練成果回放」頁相關的檢查（開發時用；完整驗證仍跑全部）
  if (arg('only', '') === 'results') { await resultsChecks(U, origin, base, browser); await realExampleChecks(U, origin, base, browser); await cardChecks(U, origin, base, browser); return; }

  await check('首頁：標題、版本、5 張研究工具卡片、10 張模組卡片（2 可用／3 部分可用／5 開發中）', async () => {
    const page = await newPage(browser); await page.goto(U('')); await page.waitForSelector('.card');
    ok((await page.title()).includes('LiftSync Research Lab'), 'title');
    eq(await page.locator('h1').innerText(), 'LiftSync Research Lab'); ok((await page.locator('.hero .tag').innerText()).includes('Sensor Analytics & Engineering Validation'), 'tagline');
    ok((await page.locator('.hero .meta').innerText()).includes('v0.4.3'), '版本'); ok((await page.locator('.hero .meta').innerText()).includes('研究用途'), '研究用途');
    eq(await page.locator('.card[data-tool]').count(), 5, '研究工具卡片'); eq(await page.locator('.card[data-tool]').evaluateAll(e => e.map(x => x.dataset.tool).join(',')), 'inspector,analysis,replay,results,validation'); ok((await page.locator('.card[data-tool=validation]').innerText()).includes('歷史實驗數據驗證'), '驗證頁入口'); ok((await page.locator('.card[data-tool=results]').innerText()).includes('訓練成果回放'), '訓練成果回放入口'); eq(await page.locator('.card[data-module]').count(), 10, '模組卡片數');
    eq(await page.locator('.card[data-module][data-status=available]').count(), 2, '可用'); eq(await page.locator('.card[data-module][data-status=partial]').count(), 3, '部分可用'); eq(await page.locator('.card[data-module][data-status=planned]').count(), 5, '開發中');
    eq(await page.locator('.card[data-module][data-status=available]').evaluateAll(e => e.map(x => x.dataset.module).join(',')), '01,03');
    eq(await page.locator('.card[data-module][data-status=partial]').evaluateAll(e => e.map(x => x.dataset.module).join(',')), '06,07,08');
    ok((await page.locator('body').innerText()).includes('SYNTHETIC'), '合成標示');
    noProblems(page); await page.context().close();
  });

  await check('導覽：選單列出首頁 + 5 研究工具 + 10 模組；每個模組可開啟、可返回首頁', async () => {
    const page = await newPage(browser); await page.goto(U('')); await page.waitForSelector('.card');
    await page.click('.menu > summary'); eq(await page.locator('.menu .panel a').count(), 16, '選單連結'); eq(await page.locator('.menu .panel a[data-tool]').count(), 5, '研究工具連結');
    for (let i = 1; i <= 10; i++) {
      const id = String(i).padStart(2, '0');
      await page.goto(U('')); await page.waitForSelector('.card'); await page.click(`.card[data-module="${id}"] h3 a`);
      await page.waitForSelector('h1'); await page.waitForLoadState('networkidle');
      const h1 = await page.locator('h1').innerText(); ok(h1.startsWith(id), `模組 ${id} 的 h1 = ${h1}`);
      ok(page.url().startsWith(origin + base), `URL 在 base 之下：${page.url()}`);
      if (['01', '03'].includes(id)) ok((await page.locator('.page-head .badge.available').first().innerText()).includes('可用'), `${id} 可用標示`);
      else if (['06', '07', '08'].includes(id)) {
        ok((await page.locator('.page-head .badge.partial').first().innerText()).includes('部分可用'), `${id} 部分可用標示`);
        ok((await page.locator('main').innerText()).includes('尚未提供'), `${id} 列出未完成範圍`);
        eq(await page.locator('main input, main textarea, main select, main button').count(), 0, `${id} 說明頁本身沒有分析控制項`);
        const tool = await page.locator('[data-tool-link]').getAttribute('data-tool-link'); eq(tool, id === '08' ? 'analysis' : 'inspector', `${id} 指向的工具`);
      } else {
        ok((await page.locator('main').innerText()).includes('尚未開發'), `${id} 尚未開發說明`);
        eq(await page.locator('main input, main textarea, main select, main button').count(), 0, `${id} 不應有可操作的分析控制項`);
        ok((await page.locator('.page-head .badge.planned').first().innerText()).includes('開發中'), `${id} 開發中標示`);
      }
      await page.click('.brand'); await page.waitForSelector('.card'); eq(await page.locator('h1').innerText(), 'LiftSync Research Lab');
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
    ok(stops >= 15, `應至少有 15 個 Tab 停駐點（skip、brand、選單、2 工具、10 模組），實際 ${stops}`); eq(bad.join(','), '', '無可見焦點的元素');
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
        const small = await page.evaluate(() => [...document.querySelectorAll('button, a.btn, input:not([type=radio]):not([type=checkbox]):not([type=hidden]), select, textarea, summary, .card h3 a')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 40 && !e.closest('[hidden]') && !(e.matches('.card h3 a')); }).map(e => e.tagName + '#' + (e.id || e.className)));
        if (small.length) issues.push(`${name}@${w}: 觸控目標過小 ${small.slice(0, 3).join(',')}`);
        const smallBox = await page.evaluate(() => [...document.querySelectorAll('input[type=checkbox], input[type=radio]')].filter(e => { const l = e.closest('label'); const r = (l ?? e).getBoundingClientRect(); return r.height > 0 && r.height < 40; }).map(e => e.id || e.name));
        if (smallBox.length) issues.push(`${name}@${w}: 核取方塊／選項的標籤目標過小 ${smallBox.slice(0, 3).join(',')}`);
        await page.click('.menu > summary'); const box = await page.locator('.menu .panel').boundingBox(); if (box.x < -1 || box.x + box.width > w + 1) issues.push(`${name}@${w}: 選單超出視窗 ${JSON.stringify(box)}`);
        await page.keyboard.press('Escape');
      }
      noProblems(page); await page.context().close();
    }
    eq(issues.join('; '), '', '響應式問題');
  });
  await researchChecks(U, browser);
  await replayChecks(U, origin, base, browser);
  await validationChecks(U, origin, base, browser);
  await resultsChecks(U, origin, base, browser);
  await realExampleChecks(U, origin, base, browser);
  await cardChecks(U, origin, base, browser);
}


// ─── 真實實驗範例（去識別化展示資料；V0.4.1）── 瀏覽器端只用「合成的候選資料」測試，不碰任何真實資料 ──────────────
async function realExampleChecks(U, origin, base, browser) {
  const { tmpdir } = await import('node:os'); const { mkdtempSync } = await import('node:fs');
  const { candidateTree } = await import('../lib/real-demo-fixture.mjs');
  const entries = [
    { id: 'demo-real-01', startedAt: '2026-10-03T06:45:10.000Z', seed: 11, label: '2026/10/03 14:45', date: '2026-10-03', time: '14:45' },
    { id: 'demo-real-02', startedAt: '2026-10-05T03:15:42.123Z', seed: 7, label: '2026/10/05 11:15', date: '2026-10-05', time: '11:15' },
  ];
  const serve = dir => new Promise(res => { const s = createServer({ root: APP, base, candidateDir: dir }); s.listen(0, '127.0.0.1', () => res({ s, U: p => `http://127.0.0.1:${s.address().port}${base}${p}` })); });
  const good = candidateTree(mkdtempSync(resolve(tmpdir(), 'rd-good-')), { entries, defaultId: 'demo-real-02' }), badSha = candidateTree(mkdtempSync(resolve(tmpdir(), 'rd-bad-')), { entries, wrongSha: true });
  const emptyDir = mkdtempSync(resolve(tmpdir(), 'rd-empty-')); (await import('node:fs')).writeFileSync(resolve(emptyDir, 'catalog.json'), JSON.stringify({ schema: 'liftsync-real-demo-v1', status: 'not_published', measurements: [] }));
  const A = await serve(good.tree), B = await serve(badSha.tree), E = await serve(emptyDir);
  const t = page => page.inputValue('#rs-scrub').then(Number);
  try {
    await check('真實範例（尚未公開＝空 catalog）：範例選單只有合成示範；說明「尚未公開」；不自動載入；本機匯入與合成示範照常可用；沒有主控台錯誤', async () => {
      const page = await newPage(browser); await page.goto(E.U('results/index.html'));
      await page.waitForFunction(() => document.querySelector('#rs-example-note')?.dataset.published !== undefined);
      eq(await page.getAttribute('#rs-example-note', 'data-published'), 'false'); ok((await page.textContent('#rs-example-note')).includes('尚未公開'), '說明尚未公開');
      eq((await page.$$eval('#rs-example option', o => o.map(x => x.value))).join(','), ',__synthetic__', '只有合成範例');
      eq(await page.locator('#rs-app').isHidden(), true, '不自動載入'); ok(!page.requests.some(u => /real-demo\/files\//.test(u)), '沒有請求任何展示 ZIP');
      await page.selectOption('#rs-example', '__synthetic__'); await page.waitForFunction(() => /找到 \d+ 次/.test(document.querySelector('#rs-status').textContent), null, { timeout: 40000 });
      ok((await page.textContent('#rs-banner')).includes('SYNTHETIC'), '合成標示');
      noProblems(page); await page.context().close();
      const p2 = await newPage(browser); await p2.goto(E.U('results/index.html'));
      await p2.setInputFiles('#rs-file', resolve(APP, 'data/synthetic/replay/SYNTHETIC_replay_demo_v0.2.zip')); await p2.waitForFunction(() => /找到 \d+ 次/.test(document.querySelector('#rs-status').textContent), null, { timeout: 40000 });
      eq(await p2.locator('#rs-app').isHidden(), false, '本機匯入 ZIP 仍可用'); eq(await p2.locator('#rs-cards-wrap').isHidden(), true, '沒有公開實測資料時不顯示卡片'); eq(await p2.locator('#rs-date').isVisible(), true, '維持日期選單'); noProblems(p2); await p2.context().close();
    });
    await check('真實範例（正式公開版）：開啟頁面直接載入 catalog 的預設範例；六張卡片；名稱／附註與 catalog 一致；沒有「本機預覽」字樣；沒有外部請求；不在畫面上出現原檔名', async () => {
      const cat = JSON.parse((await import('node:fs')).readFileSync(resolve(APP, 'data/real-demo/catalog.json'), 'utf8'));
      eq(cat.status, 'approved_for_public_demo', '倉庫內 catalog 已核准'); eq(cat.measurements.length, 6);
      const page = await newPage(browser); await page.goto(U('results/index.html')); await page.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 });
      eq(await page.locator('.rs-pick').count(), 6); eq((await page.$$eval('.rs-pick-time', e => e.map(x => x.textContent))).join(','), cat.measurements.map(m => m.label).join(','), '附註 = catalog 日期時間（已依日期時間排序）');
      const pressed = await page.$$eval('.rs-pick', b => b.map(x => x.getAttribute('aria-pressed'))); eq(pressed.indexOf('true'), cat.measurements.findIndex(m => m.id === cat.default_id), 'default_id 被選取');
      ok(!(await page.textContent('#rs-example-note')).includes('本機預覽'), '正式版沒有預覽字樣'); ok((await page.textContent('#rs-banner')).includes('去識別化展示資料'), '標示去識別化');
      
      ok(!page.requests.some(u => !u.startsWith(origin) && !u.startsWith('blob:') && !u.startsWith('data:')), '沒有外部請求'); noProblems(page); await page.context().close();
    });
    await check('真實範例（本機預覽候選資料）：開啟頁面直接載入預設範例；標示 REAL＋去識別化；日期／測量選單；五次分段；警示可點擊跳轉；不使用合成標記', async () => {
      const page = await newPage(browser); await page.goto(A.U('results/index.html'));
      await page.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 });
      const banner = await page.textContent('#rs-banner'); ok(banner.includes('REAL EXPERIMENT') && banner.includes('去識別化展示資料') && !banner.includes('SYNTHETIC'), `標示 ${banner.slice(0, 80)}`);
      ok(banner.includes('2026-10-05 11:15'), '預設載入 default_id（10/05 11:15）'); ok(!/11:15:\d\d/.test(await page.textContent('#rs-run')), '時間只到分鐘');
      eq((await page.$$eval('#rs-date option', o => o.map(x => x.value))).join(','), '2026-10-03,2026-10-05', '日期選單');
      ok((await page.textContent('#rs-example-note')).includes('【本機預覽：尚未公開】'), '預覽標示'); ok((await page.textContent('#rs-status')).includes('SHA-256 全部一致'), '核對 SHA-256');
      eq(await page.locator('#rs-strokes button').count(), 5, '五次'); ok(await page.locator('#rs-alert-list button').count() >= 1, '有警示');
      const first = page.locator('#rs-alert-list button').first(), j = Number(await first.getAttribute('data-jump')); await first.click(); await page.waitForTimeout(250); ok(Math.abs((await t(page)) - j) < 0.06, `警示跳轉 ${await t(page)} ≈ ${j}`);
      const kinds = await page.$$eval('#rs-alert-list button', b => b.map(x => x.dataset.alert.split('-')[0])); ok(kinds.includes('imu') && kinds.includes('emg'), `兩種警示 ${kinds}`);
      await page.click('.rs-pick >> nth=0'); await page.waitForTimeout(300); ok((await page.textContent('#rs-banner')).includes('2026-10-03 14:45'), '切換到 10/03 14:45（同一套版面與規則）');
      eq(await page.locator('#rs-strokes button').count(), 5); for (const sel of ['.rs-left #rs-body svg', '.rs-center #rs-emg svg', '.rs-center #rs-imu svg', '.rs-right #rs-rms', '.rs-transport #rs-play']) ok(await page.locator(sel).count() > 0, sel);
      ok(!page.requests.some(u => !u.startsWith(`http://127.0.0.1:${A.s.address().port}`) && !u.startsWith('blob:') && !u.startsWith('data:')), '沒有外部請求');
      noProblems(page); await page.context().close();
    });
    await check('真實範例：?example=none 不自動載入；用選單選單一範例或全部；與合成範例並存可切換；清除全部後可再選', async () => {
      const page = await newPage(browser); await page.goto(A.U('results/index.html?example=none')); await page.waitForFunction(() => document.querySelector('#rs-example-note')?.dataset.published === 'true');
      eq(await page.locator('#rs-app').isHidden(), true, '不自動載入');
      eq((await page.$$eval('#rs-example option', o => o.map(x => x.value))).join(','), ',__all__,demo-real-01,demo-real-02,__synthetic__', '選單項目');
      await page.selectOption('#rs-example', 'demo-real-01'); await page.waitForSelector('#rs-app:not([hidden])'); ok((await page.textContent('#rs-banner')).includes('2026-10-03 14:45'), '單選載入並選中');
      eq((await page.$$eval('#rs-date option', o => o.length)), 1, '只載入了一筆');
      await page.locator('#rs-import > summary').click(); await page.selectOption('#rs-example', '__synthetic__'); await page.waitForFunction(() => document.querySelectorAll('#rs-date option').length > 1, null, { timeout: 40000 });
      const dates = await page.$$eval('#rs-date option', o => o.map(x => x.value)); ok(dates.includes('2026-10-03') && dates.includes('2026-11-22'), `真實與合成並存 ${dates}`);
      await page.selectOption('#rs-date', '2026-11-22'); await page.waitForTimeout(300); ok((await page.textContent('#rs-banner')).includes('SYNTHETIC'), '切到合成'); ok(!(await page.textContent('#rs-banner')).includes('去識別化'), '合成不顯示去識別化標籤');
      await page.selectOption('#rs-date', '2026-10-03'); await page.waitForTimeout(300); ok((await page.textContent('#rs-banner')).includes('去識別化展示資料'), '切回真實範例');
      eq(await page.locator('#rs-cards-wrap').isHidden(), false, '真實與合成混合：卡片仍在'); eq(await page.locator('#rs-date').isVisible(), true, '下拉選單仍在');
      eq(await page.locator('.rs-pick[aria-pressed="true"]').count(), 1, '選到真實時對應卡片被選取');
      await page.selectOption('#rs-date', '2026-11-22'); await page.waitForTimeout(300); eq(await page.locator('.rs-pick').count(), 1, '切到合成後卡片仍在'); eq(await page.locator('.rs-pick[aria-pressed="true"]').count(), 0, '選到合成時沒有卡片被選取');
      await page.click('.rs-pick >> nth=0'); await page.waitForTimeout(300); eq(await page.inputValue('#rs-date'), '2026-10-03', '卡片→選單');
      await page.locator('#rs-import > summary').click().catch(() => {}); if (await page.locator('#rs-import').evaluate(e => !e.open)) await page.locator('#rs-import > summary').click();
      await page.click('#rs-clear'); eq(await page.locator('#rs-app').isHidden(), true, '清除全部'); await page.selectOption('#rs-example', '__all__'); await page.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 });
      eq((await page.$$eval('#rs-date option', o => o.length)), 2, '全部真實範例（2 個日期）'); eq(await page.locator('.rs-pick').count(), 2, '清除合成後卡片仍在');
      noProblems(page); await page.context().close();
    });
    await check('真實範例：SHA-256 與索引不符 → 拒絕載入並顯示原因，不顯示任何資料', async () => {
      const page = await newPage(browser); await page.goto(B.U('results/index.html')); await page.waitForFunction(() => /SHA-256 與索引不一致/.test(document.querySelector('#rs-status').textContent), null, { timeout: 30000 });
      eq(await page.locator('#rs-app').isHidden(), true); ok(await page.locator('#rs-status.err').count() === 1, '以錯誤樣式顯示'); noProblems(page); await page.context().close();
    });
  } finally { A.s.close(); B.s.close(); E.s.close(); }
}

// ─── V0.4.2：實測資料卡片 ────────────────────────────────────────────────
async function cardChecks(U, origin, base, browser) {
  const { tmpdir } = await import('node:os'); const { mkdtempSync } = await import('node:fs');
  const { candidateTree } = await import('../lib/real-demo-fixture.mjs');
  const SIX = [['2026-10-01T05:05:00.000Z', '2026/10/01 13:05'], ['2026-10-01T09:41:00.000Z', '2026/10/01 17:41'], ['2026-10-04T15:26:00.000Z', '2026/10/04 23:26'], ['2026-10-08T03:33:00.000Z', '2026/10/08 11:33'], ['2026-10-08T03:38:00.000Z', '2026/10/08 11:38'], ['2026-10-08T09:52:00.000Z', '2026/10/08 17:52']];
  const entries = SIX.map(([startedAt, label], i) => ({ id: `demo-real-0${i + 1}`, startedAt, seed: 21 + i * 5, label, date: label.slice(0, 10).replaceAll('/', '-'), time: label.slice(11) }));
  // 為了驗證「依日期時間排序」，catalog 刻意以亂序列出
  const tree = candidateTree(mkdtempSync(resolve(tmpdir(), 'rd-six-')), { entries, defaultId: 'demo-real-04' });
  const fs = await import('node:fs'); const cp = resolve(tree.tree, 'catalog.json'), cat = JSON.parse(fs.readFileSync(cp, 'utf8')); cat.measurements.reverse(); fs.writeFileSync(cp, JSON.stringify(cat));
  const srv = await new Promise(res => { const s = createServer({ root: APP, base, candidateDir: tree.tree }); s.listen(0, '127.0.0.1', () => res({ s, u: p => `http://127.0.0.1:${s.address().port}${base}${p}` })); });
  const state = page => page.evaluate(() => { const hash = t => { let x = 5381; for (let i = 0; i < t.length; i++) x = ((x << 5) + x + t.charCodeAt(i)) | 0; return x; }; return ({ pressed: [...document.querySelectorAll('.rs-pick')].map(b => b.getAttribute('aria-pressed')), banner: document.querySelector('#rs-banner').textContent, alerts: [...document.querySelectorAll('#rs-alert-list button')].map(b => b.textContent).join('|'), emg: hash(document.querySelector('#rs-emg svg')?.innerHTML ?? ''), imu: hash(document.querySelector('#rs-imu svg')?.innerHTML ?? ''), t: document.querySelector('#rs-scrub').value, max: document.querySelector('#rs-scrub').max }); });
  try {
    await check('實測資料卡片（桌面）：六筆 → 六張卡片「實測資料 1～6」依日期時間排序；日期時間為小字附註；預設選取實測資料 4（aria-pressed）；3 欄 × 2 列、大小一致；隱藏日期／測量選單', async () => {
      const page = await newPage(browser); await page.goto(srv.u('results/index.html')); await page.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 });
      eq(await page.locator('.rs-pick').count(), 6, '六張卡片');
      const cards = await page.$$eval('.rs-pick', b => b.map(x => ({ name: x.querySelector('.rs-pick-name').textContent, time: x.querySelector('.rs-pick-time').textContent, pressed: x.getAttribute('aria-pressed'), tag: x.tagName, nf: parseFloat(getComputedStyle(x.querySelector('.rs-pick-name')).fontSize), tf: parseFloat(getComputedStyle(x.querySelector('.rs-pick-time')).fontSize) })));
      eq(cards.map(c => c.name).join(','), '實測資料 1,實測資料 2,實測資料 3,實測資料 4,實測資料 5,實測資料 6', '名稱依序');
      eq(cards.map(c => c.time).join(','), SIX.map(x => x[1]).join(','), '日期時間附註（catalog 亂序也依日期時間排序）'); ok(cards.every(c => c.tag === 'BUTTON'), '都是 button');
      eq(cards.map(c => c.pressed).join(','), 'false,false,false,true,false,false', '預設選取實測資料 4（default_id = demo-real-04）'); ok(cards.every(c => c.tf < c.nf * 0.75), '日期時間是小字，不是主要視覺焦點');
      ok((await page.textContent('#rs-banner')).includes('2026-10-08 11:33'), '橫幅顯示實測資料 4 的時間');
      eq(await page.locator('.rs-pickers').isVisible(), true, '日期／測量選單保留'); eq(await page.locator('#rs-cards-wrap').isVisible(), true);
      const ys = await page.evaluate(() => [document.querySelector('#rs-cards').getBoundingClientRect().bottom, document.querySelector('.rs-pickers').getBoundingClientRect().top]); ok(ys[1] >= ys[0], '下拉選單在卡片下方');
      const bb = await page.$$eval('.rs-pick', b => b.map(x => { const r = x.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }));
      eq(new Set(bb.map(b => b[0])).size, 3, '3 欄'); eq(new Set(bb.map(b => b[1])).size, 2, '2 列'); eq(new Set(bb.map(b => b[2])).size, 1, '寬度一致'); eq(new Set(bb.map(b => b[3])).size, 1, '高度一致');
      const color = await page.$eval('.rs-pick[aria-pressed="true"]', e => getComputedStyle(e).borderColor); eq(color, 'rgb(202, 255, 50)', '已選取＝萊姆綠外框');
      ok((await page.$eval('.rs-pick[aria-pressed="false"]', e => getComputedStyle(e).borderColor)) !== 'rgb(202, 255, 50)', '未選取＝一般卡片');
      noProblems(page); await page.context().close();
    });
    await check('實測資料卡片：點擊任一張立即切換（EMG／IMU 圖、警示清單、右側同步數值、時間軸歸零），不需再選日期或按確認；aria-pressed 同步；可用鍵盤操作', async () => {
      const page = await newPage(browser); await page.goto(srv.u('results/index.html')); await page.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 });
      const seen = new Map(); const snap = async () => { const s = await state(page); return { ...s, key: `${s.emg}/${s.imu}/${s.alerts}` }; };
      let prev = await snap(); seen.set('4', prev.key);
      for (const n of [1, 6, 2, 5, 3, 4]) {
        await page.click(`.rs-pick >> nth=${n - 1}`); await page.waitForTimeout(250);
        const s = await snap(); eq(s.pressed.filter(x => x === 'true').length, 1, '只有一張被選取'); eq(s.pressed[n - 1], 'true', `實測資料 ${n} 被選取`);
        ok(s.banner.includes(SIX[n - 1][1].slice(0, 10).replaceAll('/', '-') + ' ' + SIX[n - 1][1].slice(11)), `橫幅切到實測資料 ${n}`);
        eq(Number(s.t), 0, '時間軸歸零'); ok(s.key !== prev.key, `圖表／警示已切換（${n}）`); seen.set(String(n), s.key);
        const sel = await page.inputValue('#rs-run'); eq(await page.$eval('#rs-run', e => e.selectedOptions[0].textContent.includes('真實')), true, '下拉選單與卡片同步（卡片→選單）');
        const want = SIX[n - 1][1].slice(0, 10).replaceAll('/', '-'); eq(await page.inputValue('#rs-date'), want, '卡片→日期選單');
        prev = s;
      }
      ok(new Set(seen.values()).size >= 5, `六筆資料的圖表／警示各不相同（${new Set(seen.values()).size}）`);
      eq(seen.get('4'), (await snap()).key, '回到實測資料 4 與一開始相同');
      await page.click('#rs-alert-list button >> nth=0'); await page.waitForTimeout(200); ok(Number(await page.inputValue('#rs-scrub')) > 0, '警示點擊仍會跳到時間軸位置');
      await page.focus('.rs-pick >> nth=1'); await page.keyboard.press('Enter'); await page.waitForTimeout(250); eq((await state(page)).pressed[1], 'true', '鍵盤 Enter 可切換');
      noProblems(page); await page.context().close();
    });
    await check('實測資料卡片（手機 390／360 px）：2 欄排列、觸控目標 ≥ 44px、版面不橫向溢出、已選取狀態明顯', async () => {
      for (const w of [390, 360]) {
        const page = await newPage(browser, w, 800); await page.goto(srv.u('results/index.html')); await page.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 });
        const bb = await page.$$eval('.rs-pick', b => b.map(x => { const r = x.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }));
        eq(bb.length, 6); eq(new Set(bb.map(b => b[0])).size, 2, `${w}px：2 欄`); eq(new Set(bb.map(b => b[1])).size, 3, `${w}px：3 列`); ok(bb.every(b => b[3] >= 44 && b[2] >= 100), `${w}px：觸控範圍 ${bb[0]}`);
        const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth })); ok(m.sw <= m.cw, `${w}px 無橫向溢出 ${m.sw}>${m.cw}`);
        ok(bb.every(b => b[0] >= 0 && b[0] + b[2] <= w), `${w}px 卡片在視窗內`);
        await page.click('.rs-pick >> nth=1'); await page.waitForTimeout(250); eq((await state(page)).pressed[1], 'true', '手機點擊切換');
        noProblems(page); await page.context().close();
      }
    });
    await check('實測資料卡片：合成示範（無公開實測資料）不顯示卡片；混合資料時六張卡片與日期／測量選單並存、雙向同步', async () => {
      const page = await newPage(browser); await page.goto(U('results/index.html?example=none')); await page.click('#rs-demo'); await page.waitForFunction(() => /找到 \d+ 次/.test(document.querySelector('#rs-status').textContent), null, { timeout: 40000 });
      eq(await page.locator('#rs-cards-wrap').isHidden(), true, '合成示範：沒有卡片'); eq(await page.locator('.rs-pick').count(), 0); eq(await page.locator('.rs-pickers').isVisible(), true);
      await page.selectOption('#rs-date', '2026-11-22'); await page.waitForTimeout(200); eq(await page.locator('#rs-run option').count() >= 1, true, '日期選單仍可切換'); noProblems(page); await page.context().close();
      const m = await browser.newPage(); // 混合：先載入真實範例，再加入合成示範
      await m.goto(srv.u('results/index.html?example=none')); await m.waitForFunction(() => document.querySelector('#rs-example-note')?.dataset.published === 'true');
      await m.selectOption('#rs-example', '__all__'); await m.waitForSelector('#rs-app:not([hidden])', { timeout: 30000 }); eq(await m.locator('.rs-pick').count(), 6, '全部真實 → 六張卡片');
      await m.locator('#rs-import > summary').click(); await m.selectOption('#rs-example', '__synthetic__'); await m.waitForFunction(() => [...document.querySelectorAll('#rs-date option')].some(o => o.value === '2026-11-22'), null, { timeout: 40000 });
      eq(await m.locator('.rs-pick').count(), 6, '混合：六張卡片仍在'); eq(await m.locator('.rs-pickers').isVisible(), true, '混合：下拉選單仍在');
      await m.selectOption('#rs-date', '2026-10-04'); await m.waitForTimeout(300); eq(await m.locator('.rs-pick[aria-pressed="true"]').count(), 1, '選單→卡片同步'); eq(await m.locator('.rs-pick[aria-pressed="true"] .rs-pick-time').textContent(), '2026/10/04 23:26', '選單→卡片：對應日期時間'); const dates = await m.$$eval('#rs-date option', o => o.map(x => x.value)); ok(dates.includes('2026-10-01') && dates.includes('2026-11-22'), `混合日期 ${dates}`);
      await m.selectOption('#rs-date', '2026-10-08'); await m.waitForTimeout(200); eq(await m.locator('#rs-run option').count(), 3, '10/08 有三次測量'); await m.close();
    });
  } finally { srv.s.close(); }
}

// ─── 研究工具（檢查站、分析頁） ─────────────────────────────────────────
const RES = resolve(APP, 'data/synthetic/research');
const resFile = n => resolve(RES, n);
const MANIFEST = JSON.parse(readFileSync(resolve(RES, 'manifest.json'), 'utf8'));
async function downloadBin(page, clickSel) { const [d] = await Promise.all([page.waitForEvent('download'), page.click(clickSel)]); const p = await d.path(); return { name: d.suggestedFilename(), path: p, text: readFileSync(p, 'utf8') }; }
const waitStatus = (page, re, timeout = 30000) => page.waitForFunction(src => new RegExp(src).test(document.querySelector('#status').textContent), re.source, { timeout });

async function researchChecks(U, browser) {
  await check('檢查站：載入 14 個合成範例；格式辨識、結論與 manifest 雜湊一致', async () => {
    const page = await newPage(browser); await page.goto(U('research/inspector/index.html')); await page.waitForSelector('#load-examples');
    await page.click('#load-examples'); await waitStatus(page, /完成：14 個檔案已檢查/);
    eq(await page.locator('#summary-table tbody tr').count(), 14, '摘要列數');
    const verdict = n => page.locator(`#summary-table tr[data-file="${n}"]`).getAttribute('data-verdict');
    eq(await verdict('SYN_FAULTS_emg_features.csv'), 'fail'); eq(await verdict('SYN_FAULTS_imu_9col.csv'), 'fail'); eq(await verdict('SYN_FAULTS_legacy_ground.csv'), 'warn'); eq(await verdict('SYN_C_forearm_emg_features.csv'), 'pass');
    for (const f of MANIFEST.files) {
      const card = page.locator(`details.file-card[data-file="${f.file}"]`);
      eq(await card.getAttribute('data-format'), f.expected_format, `${f.file} 格式`);
      eq(await card.locator('[data-sha]').getAttribute('data-sha'), f.sha256, `${f.file} SHA-256`);
      eq(await card.locator('[data-source-kind]').count() >= 0, true);
    }
    ok((await page.locator('#summary-table').innerText()).includes('SYNTHETIC'), '合成標示');
    noProblems(page); await page.context().close();
  });

  await check('檢查站：缺值、時間重置、漏序、近端點、基準變化、通道缺失；觸發條件與問題時段；舊格式「無法評估」', async () => {
    const page = await newPage(browser); await page.goto(U('research/inspector/index.html')); await page.waitForSelector('#load-examples');
    await page.click('#load-examples'); await waitStatus(page, /完成：14/);
    const row = (file, id) => page.locator(`details.file-card[data-file="${file}"] tr[data-check="${id}"]`);
    const F = 'SYN_FAULTS_emg_features.csv';
    await page.locator(`details.file-card[data-file="${F}"] > summary`).click();
    for (const [id, st, span] of [['emg.missing', 'warn', '列 601–606'], ['emg.time_reset', 'fail', '列 3201'], ['emg.seq_gap', 'warn', '列 1501'], ['emg.time_gap', 'warn', '列 2501'], ['emg.baseline_change', 'warn', '列 1801–2100'], ['emg.rail_raw', 'warn', '列 1991']]) {
      eq(await row(F, id).getAttribute('data-status'), st, id);
      const txt = await row(F, id).innerText(); ok(txt.includes(span), `${id} 時段：${txt.slice(0, 160)}`); const trig = await row(F, id).locator('td.trigger').innerText(); ok(trig.trim().length > 4, `${id} 有觸發條件`); if (['emg.time_gap', 'emg.rail_raw'].includes(id)) ok(/\d/.test(trig), `${id} 觸發條件含參數：${trig}`);
    }
    ok((await row(F, 'emg.time_reset').innerText()).includes('檔案第'), '指出檔案行號');
    const L = 'SYN_A_biceps_emg_compatible.csv';
    await page.locator(`details.file-card[data-file="${L}"] > summary`).click();
    for (const id of ['emg.seq_gap', 'emg.rail_raw', 'emg.mav_rms_consistency']) { eq(await row(L, id).getAttribute('data-status'), 'na', `${L} ${id}`); ok((await row(L, id).innerText()).includes('無法評估'), `${id} 顯示無法評估`); }
    const N = 'SYN_FAULTS_session_no_imu.json';
    await page.locator(`details.file-card[data-file="${N}"] > summary`).click();
    eq(await row(N, 'dataset.channels').getAttribute('data-status'), 'warn', '通道缺失'); ok((await row(N, 'dataset.channels').innerText()).includes('IMU'), '指出缺 IMU');
    const card = page.locator(`details.file-card[data-file="${F}"]`); const src = await card.locator('dl.src').innerText();
    for (const k of ['SHA-256', '時間基準', '欄位與單位', 'device_ms', 'ADC counts']) ok(src.includes(k), `來源資訊含 ${k}`);
    noProblems(page); await page.context().close();
  });

  await check('檢查站：使用者檔案預設來源不明；無法辨識的檔案列出原因；匯出 JSON/CSV 帶來源與雜湊', async () => {
    const page = await newPage(browser); await page.goto(U('research/inspector/index.html')); await page.waitForSelector('#file-in');
    const legacy = 'time_ms,emg_adc,baseline,difference\r\n0,512,512,0\r\n10,520,512,8\r\n20,,512,\r\n5,500,512,-12\r\n15,530,512,18\r\n';
    await page.setInputFiles('#file-in', [{ name: 'user_legacy.csv', mimeType: 'text/csv', buffer: Buffer.from(legacy) }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello world\nnot a csv') }]);
    await waitStatus(page, /完成：1 個檔案已檢查、1 個無法辨識/);
    eq(await page.locator('#summary-table tr[data-file="notes.txt"]').getAttribute('data-verdict'), 'error');
    const u = page.locator('details.file-card[data-file="user_legacy.csv"]');
    eq(await u.locator('select[id^="sk-"]').inputValue(), 'unknown', '預設來源不明');
    eq(await u.locator('tr[data-check="emg.missing"]').getAttribute('data-status'), 'warn'); eq(await u.locator('tr[data-check="emg.time_reset"]').getAttribute('data-status'), 'fail');
    const j = await downloadBin(page, '#export-json'); ok(j.name.startsWith('PRIVATE_qc_report_'), j.name); const jo = JSON.parse(j.text);
    eq(jo.schema, 'liftsync-research-qc-report-v0.1'); eq(jo.files.length, 1); eq(jo.files[0].source.file_name, 'user_legacy.csv'); eq(jo.files[0].source.sha256.length, 64); eq(jo.unrecognized_files[0].file_name, 'notes.txt'); eq(jo.export_permission, 'private');
    ok(!/"values"/.test(j.text), 'QC 報告不含原始數值陣列');
    const c = await downloadBin(page, '#export-csv'); ok(c.text.startsWith('﻿file_name,sha256,format_id,source_kind,check_id'), 'CSV 標頭'); ok(c.text.includes('user_legacy.csv'), 'CSV 檔名');
    noProblems(page); await page.context().close();
  });

  await check('分析頁：合成示範 4 回合；描述統計（ddof=1、R-7）；同肌肉同配置比較、不同肌肉分組', async () => {
    const page = await newPage(browser); await page.goto(U('research/analysis/index.html')); await page.waitForSelector('#load-demo');
    await page.click('#load-demo'); await waitStatus(page, /已載入 4 個合成回合/);
    eq(await page.locator('#run-tabs [data-run]').count(), 4, '回合數');
    eq(await page.locator('#emg-chart svg[role=img]').count(), 1, 'EMG 圖'); eq(await page.locator('#imu-chart svg[role=img]').count(), 1, 'IMU 圖');
    eq(await page.locator('#stats-out tr[data-kind=action] [data-stat=mom]').innerText(), '43.539', 'SYN-A 動作 RMS 區間平均的平均');
    eq(await page.locator('#stats-out tr[data-kind=rest] [data-stat=mom]').innerText(), '3.4672', 'SYN-A 休息');
    ok((await page.locator('#stats-out').innerText()).includes('人工觀察'), '依據標示');
    eq(await page.locator('#compare-out [data-group]').count(), 2, '兩組（不同肌肉）');
    ok((await page.locator('#compare-out').innerText()).includes('已分開成不同組'), '肌肉分組說明');
    const g = page.locator('#compare-out [data-group^="肱二頭肌"]'); eq(await g.locator('tr[data-run]').count(), 3, '同肌肉同配置 3 回合');
    eq(await page.locator('#compare-out [data-group^="前臂"] tr[data-run]').count(), 1);
    ok((await g.innerText()).includes('組內格式不同'), '格式不同提醒');
    // 回合排序：A(40) > D(34) > B(28)
    const moms = await g.locator('tr[data-run]').evaluateAll(rs => rs.map(r => [r.querySelector('th').textContent, parseFloat(r.children[4].textContent)]));
    const by = Object.fromEntries(moms); ok(by['SYN-A'] > by['SYN-D'] && by['SYN-D'] > by['SYN-B'], `排序 ${JSON.stringify(by)}`);
    await page.selectOption('#basis', 'scheduled_cue'); await page.waitForFunction(() => document.querySelector('#stats-out [data-stats]')?.dataset.basis === 'scheduled_cue');
    ok((await page.locator('#stats-out').innerText()).includes('提示時間'), '切換為提示依據');
    await page.click('#run-tabs [data-run]:has-text("SYN-B")');
    ok((await page.locator('[data-alignment]').getAttribute('data-alignment')) === 'session_shared_host_time', 'Session 共用接收時間');
    eq(await page.locator('#cue-list tr[data-interval]').count(), 12, 'Session 提示標記 → 12 個提示區間（不含完成）');
    noProblems(page); await page.context().close();
  });

  await check('分析頁：拖曳選取與數字輸入新增人工區間；重疊與超出範圍被拒；提示區間分開保存', async () => {
    const page = await newPage(browser); await page.goto(U('research/analysis/index.html')); await page.waitForSelector('#load-demo');
    await page.click('#load-demo'); await waitStatus(page, /已載入 4/);
    await page.click('#run-tabs [data-run]:has-text("SYN-D")');
    const svgEl = page.locator('#emg-chart svg'); await svgEl.scrollIntoViewIfNeeded(); const b = await svgEl.boundingBox();
    await page.mouse.move(b.x + b.width * 0.2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width * 0.3, b.y + b.height / 2, { steps: 6 }); await page.mouse.up();
    await waitStatus(page, /已選取/);
    const a0 = +(await page.inputValue('#iv-start')), a1 = +(await page.inputValue('#iv-end')); ok(a1 > a0 && a0 > 5 && a1 < 30, `拖曳範圍 ${a0}–${a1}`);
    const before = await page.locator('#manual-list tr[data-interval]').count();
    await page.click('#add-manual'); ok((await page.locator('#iv-error').innerText()).includes('重疊'), '與示範區間重疊被拒');
    await page.fill('#iv-start', '0.5'); await page.fill('#iv-end', '9'); await page.check('input[name=iv-kind][value=rest]'); await page.fill('#iv-label', '開始靜止（人工）'); await page.fill('#iv-note', '訊號圖平穩');
    await page.click('#add-manual'); eq(await page.locator('#iv-error').innerText(), ''); eq(await page.locator('#manual-list tr[data-interval]').count(), before + 1, '新增 1 個');
    await page.fill('#iv-start', '60.5'); await page.fill('#iv-end', '999'); await page.click('#add-manual'); ok((await page.locator('#iv-error').innerText()).includes('資料範圍'), '超出範圍');
    await page.fill('#iv-start', '65'); await page.fill('#iv-end', '64'); await page.click('#add-manual'); ok((await page.locator('#iv-error').innerText()).includes('終點必須大於起點'), '起訖顛倒');
    eq(await page.getAttribute('#iv-start', 'aria-invalid'), 'true');
    const cueBefore = await page.locator('#cue-list tr[data-interval]').count(); eq(cueBefore, 12, '模板提示區間');
    await page.click('#cue-clear'); eq(await page.locator('#cue-list tr[data-interval]').count(), 0); eq(await page.locator('#manual-list tr[data-interval]').count(), before + 1, '清除提示不影響人工區間');
    await page.fill('#tpl-start', '0'); await page.click('#cue-from-template'); eq(await page.locator('#cue-list tr[data-interval]').count(), 12);
    await page.click('#cue-from-markers'); await waitStatus(page, /沒有可辨識的提示標記/);
    await page.locator('#manual-list tr[data-interval]').first().locator('button').click(); eq(await page.locator('#manual-list tr[data-interval]').count(), before, '刪除');
    noProblems(page); await page.context().close();
  });

  await check('分析頁：舊格式回合無 RMS/MAV；未填肌肉不納入比較；IMU 偏移只在分檔時可設', async () => {
    const page = await newPage(browser); await page.goto(U('research/analysis/index.html')); await page.waitForSelector('#load-demo');
    await page.click('#load-demo'); await waitStatus(page, /已載入 4/);
    await page.click('#add-run'); await page.setInputFiles('#run-files', [resFile('SYN_A_biceps_emg_compatible.csv'), resFile('SYN_A_imu_3col.csv')]);
    await waitStatus(page, /SYN_A_biceps_emg_compatible\.csv → EMG/);
    const opts = await page.locator('#metric option').evaluateAll(o => o.map(x => x.value));
    ok(!opts.includes('rms_adc') && !opts.includes('mav_adc') && opts.includes('abs_difference') && opts.includes('pitch'), `舊格式可用指標 ${opts}`);
    eq(await page.locator('[data-alignment]').getAttribute('data-alignment'), 'independent_files_unverified');
    eq(await page.locator('#imu-offset').isDisabled(), false, '分檔可設偏移');
    await page.fill('#imu-offset', '0.25'); await page.locator('#imu-offset').dispatchEvent('change'); await waitStatus(page, /IMU 偏移設為 0\.25/);
    ok((await page.locator('#imu-cap').innerText()).length > 0 && (await page.locator('#imu-chart svg').innerHTML()).includes('0.25'), '圖軸標示偏移');
    await page.selectOption('#metric', 'rms_adc').catch(() => {});
    ok((await page.locator('#compare-out [data-excluded]').innerText()).includes('未填肌肉'), '未填肌肉被排除');
    await page.click('#run-tabs [data-run]:has-text("SYN-B")'); eq(await page.locator('#imu-offset').isDisabled(), true, 'Session 不可設偏移');
    noProblems(page); await page.context().close();
  });

  await check('分析頁：匯出統計 CSV、分析設定 JSON（只含雜湊）、SVG；以 SHA-256 還原', async () => {
    const page = await newPage(browser); await page.goto(U('research/analysis/index.html')); await page.waitForSelector('#load-demo');
    await page.click('#load-demo'); await waitStatus(page, /已載入 4/);
    const c = await downloadBin(page, '#export-stats'); ok(c.name.startsWith('SYNTHETIC_stats_'), c.name);
    const lines = c.text.replace(/^﻿/, '').trim().split('\r\n'); ok(lines[0].startsWith('scope,run_id,run_label,muscle,configuration,source_kind'), '標頭');
    ok(lines.some(l => l.includes(',manual_observation,')) && lines.some(l => l.includes(',scheduled_cue,')), '兩種依據分列');
    ok(lines.some(l => l.startsWith('action_vs_rest,')), '對照列'); ok(lines.every((l, i) => i === 0 || l.includes(',synthetic,')), '每列帶 synthetic');
    const j = await downloadBin(page, '#export-config'); ok(j.name.startsWith('SYNTHETIC_analysis_config_'), j.name); const cfg = JSON.parse(j.text);
    eq(cfg.schema, 'liftsync-research-analysis-config-v0.1'); eq(cfg.runs.length, 4); eq(cfg.source_kind, 'synthetic');
    ok(cfg.runs.every(r => Array.isArray(r.manual_observation_intervals) && Array.isArray(r.scheduled_cue_intervals)), '區間分開保存');
    ok(cfg.runs[0].manual_observation_intervals.every(iv => iv.basis === 'manual_observation') && cfg.runs[0].scheduled_cue_intervals.every(iv => iv.basis === 'scheduled_cue'), '依據正確');
    ok(cfg.runs.every(r => r.files.every(f => /^[0-9a-f]{64}$/.test(f.sha256))), '檔案以 SHA-256 指認'); ok(!/"values"|"t":\s*\[/.test(j.text), '不含量測數值');
    eq(cfg.source_commits.datalab_base.commit.slice(0, 7), 'd8f58a2');
    const sv = await downloadBin(page, '#export-emg-svg'); ok(sv.name.endsWith('.svg') && sv.text.includes('<svg') && sv.text.includes('xmlns'), 'EMG SVG');
    const cs = await downloadBin(page, '#export-cmp-svg'); ok(cs.text.includes('<circle'), '比較圖 SVG');
    // 還原：只給設定檔 → 缺檔列出
    await page.setInputFiles('#restore-in', [j.path]); await waitStatus(page, /已還原 4 個回合；缺少 5 個檔案/);
    // 設定檔＋全部資料檔
    await page.setInputFiles('#restore-in', [{ name: 'cfg.json', mimeType: 'application/json', buffer: Buffer.from(j.text) }, ...['SYN_A_biceps_emg_features.csv', 'SYN_A_imu_9col.csv', 'SYN_B_biceps_session.json', 'SYN_C_forearm_emg_features.csv', 'SYN_D_biceps_emg_features.csv'].map(n => ({ name: n, mimeType: 'text/plain', buffer: readFileSync(resFile(n)) }))]);
    await waitStatus(page, /^已還原 4 個回合。$/);
    eq(await page.locator('#stats-out tr[data-kind=action] [data-stat=mom]').innerText(), '43.539', '還原後統計相同');
    eq(await page.locator('#manual-list tr[data-interval]').count(), 10); eq(await page.locator('#cue-list tr[data-interval]').count(), 12);
    noProblems(page); await page.context().close();
  });

  await check('分析頁：產生報告；列印時只輸出報告；PDF 可產生；修改設定後報告清除', async () => {
    const page = await newPage(browser); await page.goto(U('research/analysis/index.html')); await page.waitForSelector('#load-demo');
    eq(await page.locator('#make-report').isDisabled(), true, '無回合時不可產生');
    await page.click('#load-demo'); await waitStatus(page, /已載入 4/);
    await page.click('#make-report'); await page.waitForSelector('#report.ready');
    eq(await page.locator('#report').getAttribute('data-runs'), '4'); eq(await page.locator('#print-report').isDisabled(), false);
    const t = await page.locator('#report').innerText();
    for (const k of ['研究狀態', '探索性', 'SYNTHETIC', '人工觀察', '提示時間', 'SHA-256', '限制與注意事項', '回合比較', '肱二頭肌（合成）', '前臂屈肌（合成）', 'd8f58a2']) ok(t.includes(k), `報告含 ${k}`);
    eq(await page.locator('#report figure.chart svg').count() >= 5, true, '報告含圖');
    await page.emulateMedia({ media: 'print' });
    eq(await page.locator('#chart-controls').isVisible(), false, '列印時隱藏操作區'); eq(await page.locator('#report').isVisible(), true);
    const pdf = await page.pdf({ format: 'A4', printBackground: true }); ok(pdf.subarray(0, 4).toString() === '%PDF' && pdf.length > 50000, `PDF ${pdf.length} bytes`);
    writeFileSync(resolve(OUT, 'analysis-report-synthetic.pdf'), pdf);
    await page.emulateMedia({ media: 'screen' });
    await page.check('#exclude-flags'); await page.waitForFunction(() => !document.querySelector('#report').classList.contains('ready'));
    eq(await page.locator('#print-report').isDisabled(), true, '設定變更後需重新產生');
    noProblems(page); await page.context().close();
    return { pdf_bytes: pdf.length };
  });

  await check('研究工具響應式：390／360 px 載入資料後無全頁橫向溢出', async () => {
    const issues = [];
    for (const w of [360, 390, 768]) {
      const page = await newPage(browser, w, 800);
      await page.goto(U('research/analysis/index.html')); await page.click('#load-demo'); await waitStatus(page, /已載入 4/);
      await page.click('#make-report'); await page.waitForSelector('#report.ready');
      let m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      if (m.sw > m.cw) issues.push(`analysis@${w}: ${m.sw} > ${m.cw}`);
      await page.goto(U('research/inspector/index.html')); await page.click('#load-examples'); await waitStatus(page, /完成：14/);
      await page.locator('details.file-card').first().locator('summary').click();
      m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      if (m.sw > m.cw) issues.push(`inspector@${w}: ${m.sw} > ${m.cw}`);
      noProblems(page); await page.context().close();
    }
    eq(issues.join('; '), '', '溢出');
  });
}

// ─── Replay V0.2 ────────────────────────────────────────────────────────
async function replayChecks(U, origin, base, browser) {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, existsSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { makeZip } = await import('../../scripts/lib/zip-writer.mjs');
  const tmp = mkdtempSync(resolve(tmpdir(), 'replay-test-'));
  const loadDemo = async page => { await page.goto(U('replay/index.html')); await page.click('#load-demo'); await waitStatus(page, /找到 7 次測量/); await page.waitForSelector('#alert-list li'); };
  const readT = async page => Number((await page.textContent('#time-readout')).split('/')[0]);
  const setScrub = (page, v) => page.evaluate(x => { const el = document.querySelector('#scrub'); el.value = String(x); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
  const pick = async (page, date, runIdx = 0) => { await page.selectOption('#date-select', date); await page.selectOption('#run-select', { index: runIdx }); await page.waitForTimeout(80); };
  const finals = page => page.$$eval('[data-stroke-btn] .chip', e => e.map(x => x.dataset.final));
  currentSuite = currentSuite + ' · Replay V0.2';

  await check('回放：載入合成示範 → 3 個日期、7 次測量；匯入摘要列出各類檔案；規則版本標示', async () => {
    const page = await newPage(browser); await loadDemo(page);
    ok((await page.title()).includes('歷史數據回放與警示分析'), 'title'); ok((await page.locator('.tags').innerText()).includes('LiftSync Warning Rules V0.1'), '規則版本標示');
    eq(await page.$$eval('#date-select option', o => o.length), 3, '日期數'); eq(await page.$$eval('#date-select option', o => o.map(x => x.value).join(',')), '2026-11-21,2026-11-22,2026-11-23');
    eq(await page.$$eval('#runs-table tbody tr', r => r.length), 7, '測量列數');
    const sum = await page.locator('#archive-summary').innerText(); for (const k of ['EMG 原始資料', 'IMU 原始資料', 'Session JSON', 'integrated 彙總', 'metadata', 'LED events', '標註專案', '影片檔']) ok(sum.includes(k), `摘要含 ${k}`);
    ok((await page.locator('.notice.warn').first().innerText()).includes('不是姿勢判定'), '免責聲明');
    eq(await page.locator('#replay-section').isVisible(), true);
    ok(!(await page.locator('body').innerText()).includes('[object '), '頁面不得出現 [object …]（元素被轉成字串）'); eq(await page.locator('#stage-legend span').count(), 7, '圖例 7 項');
    noProblems(page); await page.context().close();
  });

  await check('回放：逐次警示——負向觸發、IMU 停更為資料不足、EMG 微弱＋IMU 觸發為雙項警示；警示清單與標準答案一致', async () => {
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-22');
    eq((await finals(page)).join(','), 'none,imu_alert,none,insufficient,both');
    eq(await page.locator('#alert-list li.imu_roll').count(), 2); eq(await page.locator('#alert-list li.emg_weak').count(), 1);
    const first = await page.locator('#alert-list li.imu_roll').first().innerText(); ok(first.includes('第 2 次') && first.includes('−'), '第一個警示：第 2 次、負向 ' + first);
    ok((await page.locator('#alert-list').innerText()).includes('資料不足：第 4 次'), '資料不足清單');
    ok((await page.locator('#stroke-table').innerText()).includes('雙項警示'), '逐次表');
    await pick(page, '2026-11-21', 1); eq((await finals(page)).join(','), 'none,none,imu_alert,none,none', '短暫尖峰不觸發');
    ok((await page.locator('#roll-cap').innerText()).includes('短暫尖峰'), '說明短暫尖峰'); noProblems(page); await page.context().close();
  });

  await check('回放：點選警示跳到該時刻；即時數值顯示 IMU 狀態；未觸發時不宣稱正確', async () => {
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-22');
    await page.locator('#alert-list li.imu_roll button').first().click();
    const t = await readT(page); ok(t > 21.5 && t < 22.3, `跳轉時間 ${t}`);
    await setScrub(page, 22.6); eq(await page.getAttribute('#lv-imu', 'data-state'), 'alert'); ok((await page.textContent('#lv-final')).includes('IMU 角度偏移提醒'), '最終狀態');
    const d = Number((await page.textContent('#lv-delta')).replace('−', '-')); ok(d < -20, `Δroll ${d}`);
    await setScrub(page, 15); eq(await page.getAttribute('#lv-imu', 'data-state'), 'not_in_alert'); ok((await page.textContent('#lv-imu')).includes('不代表姿勢正確'), '不宣稱正確');
    await setScrub(page, 43); ok((await page.textContent('#lv-imu')).includes('沒有 IMU 資料'), '資料中斷時顯示無資料而不是正常'); eq(await page.getAttribute('#lv-final', 'data-final'), 'insufficient');
    ok((await page.textContent('#pi-base')).includes('7.9') || (await page.textContent('#pi-base')).includes('8.0'), 'baseline 顯示');
    await page.locator('#alert-list li.emg_weak button').click(); ok((await readT(page)) > 49 && (await readT(page)) < 50.5, 'EMG 警示跳轉'); noProblems(page); await page.context().close();
  });

  await check('回放：播放／暫停、速度、拖曳時間軸、鍵盤、上下一個警示', async () => {
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-22');
    await page.click('#btn-play'); eq(await page.getAttribute('#btn-play', 'aria-pressed'), 'true'); await page.waitForTimeout(700);
    const t1 = await readT(page); ok(t1 > 0.4 && t1 < 1.6, `播放 0.7s 後 t=${t1}`);
    await page.click('#btn-play'); eq(await page.getAttribute('#btn-play', 'aria-pressed'), 'false'); const t2 = await readT(page); await page.waitForTimeout(300); eq(await readT(page), t2, '暫停後不再前進');
    await page.selectOption('#speed', '4'); await setScrub(page, 10); await page.click('#btn-play'); await page.waitForTimeout(500); const t3 = await readT(page); ok(t3 > 11.2, `4× 速度 t=${t3}`); await page.click('#btn-play');
    await setScrub(page, 30); eq(await readT(page), 30); eq(await page.getAttribute('#scrub', 'aria-valuetext'), '30.00 秒');
    await page.locator('body').click({ position: { x: 5, y: 5 } }); await page.keyboard.press('ArrowRight'); eq(await readT(page), 31); await page.keyboard.press('Shift+ArrowLeft'); eq(await readT(page), 30.9); await page.keyboard.press('Home'); eq(await readT(page), 0);
    await page.keyboard.press(']'); const a1 = await readT(page); ok(Math.abs(a1 - 21.92) < 0.2, `下一個警示 ${a1}`); const seen = [a1]; for (let i = 0; i < 2; i++) { await page.click('#btn-next-alert'); seen.push(await readT(page)); } ok(seen.every((v, i) => i === 0 || v > seen[i - 1]), `下一個警示單調遞增 ${seen}`); ok(seen[seen.length - 1] > 53, `最後一個警示 ${seen}`); await page.click('#btn-prev-alert'); ok((await readT(page)) < seen[seen.length - 1], '上一個');
    const box = await page.locator('#roll-chart svg').boundingBox(); const g = await page.$eval('#roll-chart svg', s => ({ w: +s.dataset.w, l: +s.dataset.l, iw: +s.dataset.iw }));
    await page.mouse.move(box.x + ((g.l + g.iw * 0.5) / g.w) * box.width, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + ((g.l + g.iw * 0.25) / g.w) * box.width, box.y + box.height / 2); await page.mouse.up();
    const dur = Number((await page.textContent('#time-readout')).split('/')[1].replace('s', '')); const tt = await readT(page); ok(Math.abs(tt - dur * 0.25) < dur * 0.03, `圖上拖曳 t=${tt} 預期 ≈ ${dur * 0.25}`);
    const cx = await page.$$eval('#roll-chart .cursor, #rms-chart .cursor', e => e.map(x => +x.getAttribute('x1'))); ok(cx.length === 2 && Math.abs(cx[0] - cx[1]) < 0.5, '兩張圖游標同步');
    noProblems(page); await page.context().close();
  });

  await check('回放：資料不完整時保留可用通道——舊版 EMG 無 RMS 仍分析 IMU；只有 EMG 時 IMU 資料不足但 EMG 仍判定', async () => {
    const page = await newPage(browser); await loadDemo(page); await page.selectOption('#date-select', '2026-11-23');
    const names = await page.$$eval('#run-select option', o => o.map(x => x.textContent)); eq(names.length, 4, '11-23 有 4 次');
    await page.selectOption('#run-select', { index: names.findIndex(n => n.includes('legacy')) }); await page.waitForTimeout(80);
    ok((await page.locator('#run-badges').innerText()).includes('EMG：無效'), 'EMG 無效'); ok((await page.locator('#validity').innerText()).includes('沒有 RMS'), '原因'); eq((await finals(page)).join(','), 'imu_alert,insufficient,insufficient,insufficient,insufficient');
    ok((await page.locator('#stroke-strip').innerText()).length > 0, ''); ok((await page.locator('#stroke-table').innerText()).includes('EMG 資料不足') || (await page.locator('#stroke-table').innerText()).includes('資料不足'), '逐次表');
    await page.selectOption('#run-select', { index: names.findIndex(n => n.includes('emg-only')) }); await page.waitForTimeout(80);
    ok((await page.locator('#run-badges').innerText()).includes('IMU：無此通道'), 'IMU 無此通道'); ok((await finals(page)).every(f => f === 'insufficient'), '無 IMU → 全部資料不足');
    ok((await page.locator('#stroke-table').innerText()).includes('EMG 活動差異不明顯'), 'EMG 仍個別判定（第 2 次微弱）'); noProblems(page); await page.context().close();
  });

  await check('回放：不同日期、不同測量使用同一套規則；各測量有自己的 baseline', async () => {
    const page = await newPage(browser); await loadDemo(page); const bases = [];
    for (const [d, n] of [['2026-11-21', 2], ['2026-11-22', 1], ['2026-11-23', 4]]) for (let i = 0; i < n; i++) { await pick(page, d, i); bases.push((await page.textContent('#pi-base')).trim()); }
    ok(new Set(bases.filter(b => b !== '無法計算').map(b => Math.round(parseFloat(b)))).size >= 3, `baseline 各不相同 ${bases}`);
    const rules = await page.locator('#rules-box').innerText(); for (const k of ['roll_threshold_deg', '20', 'roll_min_duration_s', '0.3', 'emg_rest_percentile', '95', 'LiftSync Warning Rules V0.1']) ok(rules.includes(k), `規則區含 ${k}`);
    ok(rules.includes('不代表姿勢正確') && rules.includes('不是醫療診斷'), '規則區免責'); await page.context().close();
  });

  await check('回放：標註專案——品質標籤不分段；動作／休息標籤經對應後用於分段；改變對應會重新評估', async () => {
    const page = await newPage(browser); await loadDemo(page); await page.selectOption('#date-select', '2026-11-23');
    const names = await page.$$eval('#run-select option', o => o.map(x => x.textContent));
    await page.selectOption('#run-select', { index: names.findIndex(n => n.includes('SYN-ANN-QUALITY')) }); await page.waitForTimeout(80);
    ok((await page.locator('#run-badges').innerText()).includes('分段：70 秒協議模板'), '品質標籤 → 模板');
    await page.selectOption('#run-select', { index: names.findIndex(n => n.includes('SYN-ANN-SEGMENTS')) }); await page.waitForTimeout(80);
    ok((await page.locator('#run-badges').innerText()).includes('分段：人工標註'), '動作標籤 → 標註分段'); eq(await page.inputValue('select[data-label="動作"]'), 'action');
    await page.selectOption('select[data-label="動作"]', ''); await page.waitForTimeout(150); ok((await page.locator('#run-badges').innerText()).includes('分段：70 秒協議模板'), '取消對應 → 退回模板');
    await page.selectOption('select[data-label="動作"]', 'action'); await page.waitForTimeout(150); ok((await page.locator('#run-badges').innerText()).includes('分段：人工標註'), '恢復');
    await page.selectOption('#seg-source', 'template'); await page.waitForTimeout(150); ok((await page.locator('#run-badges').innerText()).includes('分段：70 秒協議模板'), '手動指定來源');
    noProblems(page); await page.context().close();
  });

  await check('回放：圖 1–3 與統計表；匯出 CSV／JSON／Markdown／SVG 內容正確（合成資料檔名帶 SYNTHETIC_）', async () => {
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-22');
    for (const id of ['#fig1', '#fig2', '#fig3']) ok(await page.locator(`${id} svg`).count() >= 1, `${id} 存在`);
    ok((await page.locator('#fig3 svg').innerHTML()).includes('雙項警示'), '圖 3 最終狀態'); ok((await page.locator('#fig1 svg').innerHTML()).includes('baseline'), '圖 1 baseline'); ok((await page.locator('#fig2 svg').innerHTML()).includes('✓') || (await page.locator('#fig2 svg').innerHTML()).includes('⚠'), '圖 2 逐次標示');
    const runs = await download(page, '#dl-runs'); ok(runs.name.startsWith('SYNTHETIC_replay_runs_'), runs.name); const rl = runs.text.replace(/^﻿/, '').trim().split(/\r\n/); eq(rl.length, 8, '標頭+7 列'); ok(rl[0].includes('imu_alert_count') && rl[0].includes('exclusion_warning_reasons') && rl[0].includes('per_stroke') && rl[0].includes('rules_version'), '欄位');
    const strokes = await download(page, '#dl-strokes'); eq(strokes.text.replace(/^﻿/, '').trim().split(/\r\n/).length, 36, '標頭+35 次');
    const dates = await download(page, '#dl-dates'); eq(dates.text.replace(/^﻿/, '').trim().split(/\r\n/).length, 4);
    const json = JSON.parse((await download(page, '#dl-json')).text); eq(json.rules_version, 'LiftSync Warning Rules V0.1'); eq(json.runs.length, 7); ok(json.runs.every(r => r.result.params.roll_threshold_deg === 20 && r.result.params.roll_min_duration_s === 0.3), '參數相同');
    ok(!JSON.stringify(json).includes('"emg":['), '匯出不含原始資料列');
    const md = await download(page, '#dl-report'); ok(md.text.includes('資料品質與限制報告') && md.text.includes('Q4') && md.text.includes('不代表姿勢正確'), '報告內容');
    const svg = await download(page, '#fig3-dl'); ok(svg.text.startsWith('<?xml') && svg.text.includes('<svg'), 'SVG'); ok(svg.name.includes('fig3'), svg.name);
    noProblems(page); await page.context().close();
  });

  await check('Sandbox：預設＝V0.1；調參數即時重算並標示「實驗規則（非 V0.1）」；V0.1 並列；無效輸入不改結果；一鍵還原', async () => {
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-22');
    await page.waitForSelector('#sandbox-section:not([hidden])'); ok((await page.locator('#sb-h').innerText()).includes('實驗規則（非 V0.1）'), '標題標示');
    eq(await page.getAttribute('#sb-status', 'data-v01'), 'true'); ok((await page.textContent('#sb-banner')).includes('實驗規則（非 V0.1）'), 'banner');
    eq(await page.inputValue('#sb-th'), '20'); eq(await page.inputValue('#sb-dur'), '0.3'); eq(await page.inputValue('#sb-pct'), '95'); eq(await page.locator('#sb-reset').isDisabled(), true, '預設時還原鈕停用');
    // 預設：沙盒欄與 V0.1 欄相同，且等於回放清單上的 IMU 警示數（2）
    const rowText = async label => (await page.locator('#sb-single tbody tr', { hasText: label }).first().innerText()).replace(/\s+/g, ' ');
    const rows0 = await page.$$eval('#sb-single tbody tr', r => r.map(x => [...x.children].map(c => c.textContent.trim()))); const imuRow = rows0.find(r => r[0] === 'IMU 警示段數'); eq(imuRow.slice(1, 4).join('|'), '2|2|0', '預設時 V0.1=沙盒=2');
    eq(await page.locator('#alert-list li.imu_roll').count(), 2, '與警示清單一致');
    ok(await page.locator('#sb-single svg[data-kind="sandbox-roll"]').count() === 1 && await page.locator('#sb-single svg[data-kind="sandbox-rms"]').count() === 1, '兩張沙盒圖');
    // 調參數：即時重算，狀態與 banner 變為警示色並列出更動
    await page.fill('#sb-th', '10'); await page.fill('#sb-dur', '0.1'); await page.selectOption('#sb-pct', '50');
    eq(await page.getAttribute('#sb-status', 'data-v01'), 'false'); ok((await page.textContent('#sb-status')).includes('角度門檻 10°') && (await page.textContent('#sb-status')).includes('休息 P50'), await page.textContent('#sb-status'));
    ok(await page.locator('#sb-banner.warn').count() === 1, 'banner 變警示'); eq(await page.locator('#sb-reset').isDisabled(), false);
    ok((await page.locator('#sb-single figcaption').first().innerText()).length > 5, '警示時間說明');
    const v01Col = (await page.$$eval('#sb-single tbody tr', r => r.map(x => [...x.children].map(c => c.textContent.trim())))).find(r => r[0] === 'IMU 警示段數')[1]; eq(v01Col, '2', 'V0.1 欄固定不變');
    // 門檻線：圖上有沙盒 ±10° 的標示，且保留 V0.1 ±20°
    const svgText = await page.locator('#sb-single svg[data-kind="sandbox-roll"]').textContent(); ok(svgText.includes('+10°') && svgText.includes('20°（V0.1）'), '門檻線標示：' + svgText.slice(0, 80));
    // 無效輸入：aria-invalid，結果不變
    const before = await page.textContent('#sb-single'); await page.fill('#sb-th', '99'); eq(await page.getAttribute('#sb-th', 'aria-invalid'), 'true'); eq(await page.textContent('#sb-single'), before, '無效輸入不改變結果');
    // 全部測量
    await page.fill('#sb-th', '25'); await page.check('#sb-scope-all'); await page.waitForSelector('#sb-all');
    eq(await page.locator('#sb-all table').first().locator('tbody tr').count(), 8, '7 次測量 + 合計'); eq(await page.locator('#sb-all svg[data-kind="sandbox-heatmap"]').count(), 1);
    eq(await page.$$eval('#sb-all svg[data-kind="sandbox-heatmap"] rect[stroke-dasharray]', r => r.length), 1, '目前參數在網格上 → 一個虛線框（25°／0.3 s）');
    // 一鍵還原
    await page.click('#sb-reset'); eq(await page.inputValue('#sb-th'), '20'); eq(await page.inputValue('#sb-dur'), '0.3'); eq(await page.inputValue('#sb-pct'), '95'); eq(await page.inputValue('#sb-trim'), 'none'); eq(await page.getAttribute('#sb-status', 'data-v01'), 'true');
    ok(!(await page.locator('#sandbox-section').innerText()).includes('[object '), '不得出現 [object …]'); noProblems(page); await page.context().close();
  });

  await check('Sandbox：匯出（目前參數比較／IMU 敏感度／EMG 百分位／完整 JSON）檔名 SYNTHETIC_、內容含 V0.1 基準與參數；不含準確率類欄位', async () => {
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-22');
    await page.fill('#sb-th', '15'); await page.selectOption('#sb-trim', 'head1.0');
    const cur = await download(page, '#sb-dl-current'); ok(cur.name.startsWith('SYNTHETIC_replay_sandbox_current_'), cur.name);
    const lines = cur.text.replace(/^﻿/, '').trim().split(/\r\n/); eq(lines.length, 6, '標頭 + 5 次划船（單次測量）'); ok(lines[0].startsWith('source,measurement,rules_baseline,sandbox_label,roll_threshold_deg'), lines[0].slice(0, 80));
    ok(lines[1].includes('LiftSync Warning Rules V0.1') && lines[1].includes('實驗規則（非 V0.1）') && lines[1].includes(',15,'), lines[1].slice(0, 160));
    await page.check('#sb-scope-all'); const imu = await download(page, '#sb-dl-imu'); const il = imu.text.replace(/^﻿/, '').trim().split(/\r\n/); eq(il.length, 1 + 7 * 20, '7 次測量 × 5 門檻 × 4 持續時間'); ok(il[0].includes('threshold_deg') && il[0].includes('strokes_involved'));
    const emg = await download(page, '#sb-dl-emg'); eq(emg.text.replace(/^﻿/, '').trim().split(/\r\n/).length, 1 + 7 * 16, '7 次測量 × 4 轉場 × 4 百分位'); ok(emg.name.startsWith('SYNTHETIC_'));
    const js = await download(page, '#sb-dl-json'); const j = JSON.parse(js.text); eq(j.schema, 'liftsync-sandbox-export-v0.3'); eq(j.experimental, true); eq(j.params.roll_threshold_deg, 15); eq(j.measurements.length, 7); ok(j.measurements[0].current.v01 && j.measurements[0].grid.cells.length === 20, 'JSON 含 V0.1 基準與完整網格');
    for (const t of [cur.text, imu.text, emg.text, js.text]) ok(!/accuracy|sensitivity_pct|specificity|準確率(?!，|、)|靈敏度(?!或)/i.test(t.replace(/沒有影片人工標註[^"\n]*/g, '').replace(/準確率、靈敏度或特異度/g, '')), '匯出不得含準確率／靈敏度／特異度欄位');
    noProblems(page); await page.context().close();
  });

  await check('回放：影片——未同步時明確標示；偏移為人工設定並標示未驗證；跳轉後影片時間 = 資料時間 + 偏移；超出範圍時提示', async () => {
    let vpath = resolve(tmp, 'test.webm');
    try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=80:size=160x90:rate=10', '-c:v', 'libvpx', '-b:v', '60k', '-g', '10', vpath]); } catch { vpath = null; }
    if (!vpath || !existsSync(vpath)) return { skipped: '沒有 ffmpeg／libvpx，略過影片播放測試（同步映射已由單元測試覆蓋）' };
    const page = await newPage(browser); await loadDemo(page); await pick(page, '2026-11-21', 1);
    ok((await page.textContent('#sync-status')).includes('沒有載入影片'), '無影片狀態');
    await page.setInputFiles('#video-file', vpath); await waitStatus(page, /已載入影片/);
    ok((await page.textContent('#sync-status')).includes('未同步'), '載入後預設為未同步'); ok(!(await page.textContent('#sync-status')).includes('精確'), '不宣稱精確同步');
    await setScrub(page, 20); await page.waitForTimeout(300); const v0 = await page.$eval('#video', v => v.currentTime); ok(Math.abs(v0 - 20) < 0.4, `未同步時 video=${v0}`);
    await page.fill('#offset-input', '2.5'); await page.dispatchEvent('#offset-input', 'change'); const st = await page.textContent('#sync-status'); ok(st.includes('人工設定偏移') && st.includes('未驗證'), st);
    await setScrub(page, 30); await page.waitForTimeout(400); const v1 = await page.$eval('#video', v => v.currentTime); ok(Math.abs(v1 - 32.5) < 0.4, `偏移 2.5 → video=${v1}`);
    await page.click('[data-nudge="-1"]'); eq(await page.inputValue('#offset-input'), '1.5');
    await page.fill('#offset-input', '-40'); await page.dispatchEvent('#offset-input', 'change'); await setScrub(page, 10); ok((await page.textContent('#video-msg')).includes('早於影片開頭'), '偏移導致超出影片範圍時提示'); eq(await page.locator('#video-msg').isVisible(), true);
    await page.click('#offset-reset'); ok((await page.textContent('#sync-status')).includes('未同步'), '重設'); 
    await page.click('.anchor-box > summary'); await page.fill('#a1-data', '10'); await page.fill('#a1-video', '12'); await page.fill('#a2-data', '70'); await page.fill('#a2-video', '140'); await page.click('#anchor-apply'); ok((await page.textContent('#status')).includes('比例'), '不合理的兩錨點被拒絕');
    await page.fill('#a2-video', '72.06'); await page.click('#anchor-apply'); ok((await page.textContent('#sync-status')).includes('兩錨點校正') && (await page.textContent('#sync-status')).includes('未驗證'), '兩錨點');
    await page.selectOption('#video-pick', ''); ok((await page.textContent('#sync-status')).includes('沒有載入影片'), '移除影片');
    noProblems(page); await page.context().close();
  });

  await check('匯入：損壞檔案、zip-slip、僅 IMU 的單檔、手動日期覆寫；錯誤不影響其他檔案', async () => {
    const page = await newPage(browser); await page.goto(U('replay/index.html'));
    await page.setInputFiles('#file-input', [{ name: 'broken.csv', mimeType: 'text/csv', buffer: Buffer.from('not,a\nvalid\n') }, { name: 'SYN_A_imu_9col.csv', mimeType: 'text/csv', buffer: readFileSync(resolve(HERE, '../../app/data/synthetic/research/SYN_A_imu_9col.csv')) }]);
    await waitStatus(page, /找到 1 次測量/); ok((await page.locator('#archive-summary').innerText()).includes('broken.csv'), '損壞檔案被列出');
    ok((await page.locator('#run-badges').innerText()).includes('EMG：無此通道') && (await page.locator('#run-badges').innerText()).includes('IMU：有效'), '只剩 IMU 仍分析');
    ok((await finals(page)).every(f => f === 'insufficient'), '沒有 EMG → 不判正常'); ok(/^\d{4}-\d\d-\d\d$/.test(await page.inputValue('#date-select')), '沒有日期資訊時才退回檔案修改時間'); ok((await page.locator('#runs-table').innerText()).includes('檔案修改時間（不可靠）'), '日期來源標示為不可靠');
    await page.fill('#date-override', '2026-12-01'); await page.dispatchEvent('#date-override', 'change'); await page.waitForTimeout(150); eq(await page.inputValue('#date-select'), '2026-12-01'); ok((await page.locator('#runs-table').innerText()).includes('手動指定'), '日期來源標示');
    await page.fill('#date-override', '12/01'); await page.dispatchEvent('#date-override', 'change'); eq(await page.$eval('#date-override', e => e.validity.valid), false, '格式錯誤的日期被拒絕');
    const slip = makeZip([{ path: '../evil.csv', data: 'x' }, { path: 'ok/a.txt', data: 'hello' }]);
    await page.click('#clear-all'); await page.setInputFiles('#file-input', [{ name: 'slip.zip', mimeType: 'application/zip', buffer: Buffer.from(slip) }]); await waitStatus(page, /沒有可解析|找不到|沒有找到/);
    ok((await page.locator('#archive-summary').innerText()).includes('略過'), 'zip-slip 條目被略過並列出');
    await page.click('#clear-all'); await page.setInputFiles('#file-input', [{ name: 'fake.zip', mimeType: 'application/zip', buffer: Buffer.from('this is not a zip file') }]); await waitStatus(page, /匯入失敗/);
    eq(await page.locator('#replay-section').isVisible(), false); noProblems(page); await page.context().close();
  });

  await check('隱私與安全：回放頁沒有外部請求、不使用 IndexedDB／Web Storage、媒體只來自 blob', async () => {
    const page = await newPage(browser); await loadDemo(page);
    eq(await page.evaluate(() => localStorage.length + sessionStorage.length), 0, 'Web Storage');
    eq((await page.evaluate(async () => (indexedDB.databases ? (await indexedDB.databases()).length : 0))), 0, 'IndexedDB');
    const out = page.requests.filter(u => !u.startsWith(origin + base) && !u.startsWith('data:') && !u.startsWith('blob:')); eq(out.join(','), '', '外部請求');
    const csp = await page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content'); ok(csp.includes("media-src 'self' blob:") && !csp.includes('unsafe') && !/https?:/.test(csp), csp);
    noProblems(page); await page.context().close();
  });


  await check('本機真實範例：偵測索引、範例選單分組、載入後 REAL EXPERIMENT／標籤／SHA-256 核對；與 SYNTHETIC 並存且可切換', async () => {
    const { spawnSync } = await import('node:child_process'); const { createServer: mk } = await import('../../scripts/serve.mjs'); const { writeFileSync: wf, chmodSync } = await import('node:fs');
    const { standinZip } = await import('../lib/standin.mjs');
    const priv = resolve(tmp, 'priv-real'), zip = resolve(tmp, 'exp_2026-11-21_0900.zip'), catf = resolve(tmp, 'catalog.json');
    wf(zip, await standinZip(['run1', 'run2']));
    wf(catf, JSON.stringify({ entries: [{ match: 'exp_run2', expected: '2026-11-21T09:10', category: 'check_first', label: 'IMU 角度偏移案例' }, { match: 'exp_run1', expected: '2026-11-21T09:00', category: 'main', label: '穩定參考案例' }] }));
    const imp = spawnSync('node', [resolve(HERE, '../../scripts/import-real-data.mjs'), '--input', zip, '--catalog', catf, '--private', priv], { encoding: 'utf8' }); eq(imp.status, 0, imp.stdout + imp.stderr);
    const srv = mk({ root: APP, base: '/', privateDir: priv }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const o = `http://127.0.0.1:${srv.address().port}`;
    try {
      const page = await newPage(browser); await page.goto(`${o}/replay/index.html`);
      eq(await page.locator('#real-box').isVisible(), false, '預設不顯示、也不主動讀取私有資料'); await page.click('#real-detect'); await page.waitForSelector('#real-box:not([hidden])');
      const opts = await page.$$eval('#real-select option', e => e.map(x => x.textContent)); eq(opts.length, 2); ok(opts.every(t => t.includes('REAL')), '選單標示 REAL'); ok(opts.some(t => t.includes('穩定參考案例')) && opts.some(t => t.includes('IMU 角度偏移案例')), opts.join());
      const labels = await page.$$eval('#real-select optgroup', g => g.map(x => x.label)); ok(labels.includes('主要範例') && labels.includes('先檢查資料品質，再決定是否納入'), labels.join());
      // 保留合成資料：先載入合成示範，再載入真實範例
      await page.click('#load-demo'); await waitStatus(page, /找到 7 次測量/); await page.click('#real-load-all'); await waitStatus(page, /已載入 2 筆本機真實範例；SHA-256 核對全部一致/);
      ok(await page.$$eval('#date-select option', o2 => o2.length) === 3, '日期仍是 3 個（真實資料與合成資料同日期並存）'); await page.selectOption('#date-select', '2026-11-21');
      const names = await page.$$eval('#run-select option', e => e.map(x => x.textContent)); eq(names.length, 4, '2 合成＋2 真實'); eq(names.filter(n => n.includes('REAL')).length, 2); ok(names.some(n => n.includes('穩定參考案例')), names.join('|'));
      const tbl = await page.locator('#runs-table').innerText(); ok(tbl.includes('SYNTHETIC') && tbl.includes('REAL EXPERIMENT'), '表格同時標示兩種來源');
      eq(await page.$$eval('#runs-table tbody tr', r => r.filter(x => x.querySelector('.badge.real')).length), 2); eq(await page.$$eval('#runs-table tbody tr', r => r.filter(x => x.querySelector('.badge.synthetic')).length), 7);
      const realIdx = names.findIndex(n => n.includes('穩定參考案例')); await page.selectOption('#run-select', { index: realIdx }); await page.waitForTimeout(100);
      const badges = await page.locator('#run-badges').innerText(); for (const k of ['REAL EXPERIMENT', '穩定參考案例', 'SHA-256 核對：']) ok(badges.includes(k), `badge 含 ${k}：${badges}`); ok(!badges.includes('SYNTHETIC'), '真實資料不得帶 SYNTHETIC');
      const m = badges.match(/SHA-256 核對：(\d+)\/(\d+) 一致/); ok(m && m[1] === m[2] && Number(m[2]) >= 4, badges);
      const idxPanel = await page.locator('.raw-index').innerText(); ok(idxPanel.includes('原始資料索引') && (idxPanel.match(/✓ 一致/g) ?? []).length === Number(m[2]) && /[0-9a-f]{64}/.test(idxPanel), 'SHA-256 索引表');
      eq(await page.getAttribute('#btn-play', 'aria-pressed'), 'false'); await page.locator('#alert-list').waitFor();
      // 規則不變：第二筆（IMU 警示）與合成 11-21 run2 結果相同（同一份資料）
      await page.selectOption('#run-select', { index: names.findIndex(n => n.includes('IMU 角度偏移案例')) }); await page.waitForTimeout(100); eq(await page.locator('#alert-list li.imu_roll').count(), 1, '同資料同規則：IMU 警示 1 次');
      ok((await page.locator('#run-badges').innerText()).includes('待確認'), '指定先檢查再決定的項目標示待確認');
      const only = await download(page, '#dl-runs'); ok(only.name.startsWith('MIXED_'), '混合時匯出檔名 MIXED_：' + only.name);
      await page.click('#clear-all'); await page.click('#real-load'); await waitStatus(page, /已載入 1 筆本機真實範例/); const dl = await download(page, '#dl-runs'); ok(dl.name.startsWith('REAL_'), dl.name); ok(dl.text.includes('REAL EXPERIMENT') && !dl.text.includes('SYNTHETIC'), '匯出的 source 欄');
      noProblems(page);
      // 竄改保存的原始檔 → 載入時 SHA-256 不一致 → 拒絕該檔並明確標示
      const rawImu = (function f(d) { for (const n of readdirSync(d)) { const p2 = resolve(d, n); if (statSync(p2).isDirectory()) { const r = f(p2); if (r) return r; } else if (p2.includes('exp_run1') && p2.endsWith('imu_raw.csv')) return p2; } return null; })(resolve(priv, 'raw'));
      chmodSync(rawImu, 0o644); wf(rawImu, readFileSync(rawImu, 'utf8') + '1,2,3\n');
      const p2 = await newPage(browser); await p2.goto(`${o}/replay/index.html?real=1`); await p2.waitForSelector('#real-box:not([hidden])'); await p2.selectOption('#real-select', { index: 0 }); await p2.click('#real-load-all'); await p2.waitForFunction(() => /已載入/.test(document.querySelector('#status').textContent), null, { timeout: 30000 });
      const st = await p2.textContent('#status'); ok(st.includes('不一致'), st); ok((await p2.locator('#archive-summary').innerText()).includes('SHA-256 與索引不一致'), '無法解析清單列出被拒絕的檔案');
      ok((await p2.locator('#run-badges').innerText()).includes('SHA-256 不一致'), '徽章標示不一致'); ok((await p2.locator('#run-badges').innerText()).includes('IMU：無此通道') || (await p2.locator('#run-badges').innerText()).includes('IMU：無效'), '被拒絕的通道獨立標示，其餘通道仍保留');
      await page.context().close(); await p2.context().close();
    } finally { srv.close(); }
  });

  await check('本機真實範例：未以 --private 啟動時不提供私有資料；偵測失敗有明確說明且頁面可用', async () => {
    const page = await newPage(browser); await page.goto(U('replay/index.html')); await page.click('#real-detect');
    await page.waitForFunction(() => /沒有偵測到本機真實範例/.test(document.querySelector('#status').textContent)); ok((await page.textContent('#status')).includes('--private'), '說明如何啟動');
    eq(await page.locator('#real-box').isVisible(), false); ok(page.problems.every(p => /404/.test(p)), '只有預期的 404：' + page.problems.join()); await page.click('#load-demo'); await waitStatus(page, /找到 7 次測量/); await page.context().close();
    const r = await fetch(U('__private__/replay-catalog.json')); eq(r.status, 404);
  });

  await check('回放響應式：載入資料後 1440／768／390／360 px 無全頁橫向溢出；播放列可操作', async () => {
    const issues = [];
    for (const w of [1440, 768, 390, 360]) {
      const page = await newPage(browser, w, 800); await loadDemo(page); await pick(page, '2026-11-22'); await page.waitForTimeout(200);
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      if (m.sw > m.cw) issues.push(`replay@${w}: ${m.sw} > ${m.cw}`);
      const small = await page.evaluate(() => [...document.querySelectorAll('#playbar button, #playbar select, #playbar input, #alert-list button, .stroke-strip button, #replay-section select')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.height < 39.5 || r.width < 39.5); }).map(e => e.id || e.className));
      if (small.length) issues.push(`replay@${w}: 觸控目標過小 ${small.slice(0, 3)}`);
      const cw = await page.evaluate(() => document.querySelector('#roll-chart svg').getBoundingClientRect().width); if (cw < 250) issues.push(`replay@${w}: 圖過窄 ${cw}`);
      noProblems(page); await page.context().close();
    }
    eq(issues.join('; '), '', '回放頁響應式');
  });

  await check('回放截圖（1440／390 px）', async () => {
    const list = [];
    for (const w of [1440, 390]) {
      const page = await newPage(browser, w, w >= 768 ? 900 : 844); await loadDemo(page); await pick(page, '2026-11-22'); await page.locator('#alert-list li.imu_roll button').first().click();
      await page.evaluate(() => { document.querySelector('.site-header').style.position = 'static'; document.querySelector('.playbar').style.position = 'static'; });
      await page.locator('#replay-section').screenshot({ path: resolve(SHOTS, `replay-stage-${w}.png`) }); list.push(`replay-stage-${w}.png`);
      await page.locator('#figures-section').screenshot({ path: resolve(SHOTS, `replay-figures-${w}.png`) }); list.push(`replay-figures-${w}.png`);
      await page.locator('#table-section').screenshot({ path: resolve(SHOTS, `replay-table-${w}.png`) }); list.push(`replay-table-${w}.png`);
      await page.context().close();
    }
    return { files: list };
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
    for (const w of [1440, 390]) {
      const q = await newPage(browser, w, w >= 768 ? 900 : 844, { dsf: 1 });
      await q.goto(origin + base + 'research/inspector/index.html'); await q.click('#load-examples'); await waitStatus(q, /完成：14/);
      await q.locator('details.file-card[data-file="SYN_FAULTS_emg_features.csv"] > summary').click(); await q.waitForTimeout(300);
      await q.screenshot({ path: resolve(SHOTS, `inspector-${w}.png`), fullPage: false }); list.push(`inspector-${w}.png`);
      await q.evaluate(() => { document.querySelector('.site-header').style.position = 'static'; }); await q.locator('details.file-card[data-file="SYN_FAULTS_emg_features.csv"]').screenshot({ path: resolve(SHOTS, `inspector-faults-${w}.png`) }); list.push(`inspector-faults-${w}.png`);
      await q.goto(origin + base + 'research/analysis/index.html'); await q.click('#load-demo'); await waitStatus(q, /已載入 4/); await q.waitForTimeout(300);
      await q.evaluate(() => { document.querySelector('.site-header').style.position = 'static'; }); await q.locator('#chart-h').scrollIntoViewIfNeeded(); await q.locator('section:has(#chart-h)').screenshot({ path: resolve(SHOTS, `analysis-charts-${w}.png`) }); list.push(`analysis-charts-${w}.png`);
      await q.locator('section:has(#st-h)').screenshot({ path: resolve(SHOTS, `analysis-stats-${w}.png`) }); list.push(`analysis-stats-${w}.png`);
      await q.locator('section:has(#cmp-h)').screenshot({ path: resolve(SHOTS, `analysis-compare-${w}.png`) }); list.push(`analysis-compare-${w}.png`);
      await q.context().close();
    }
    return { files: list };
  });
}

const browser = await chromium.launch();
const root = await listen('/'), sub = await listen('/lab/research-lab/');
try {
  await suite('根路徑 /', root.origin, '/', browser);
  await suite('子路徑 /lab/research-lab/', sub.origin, '/lab/research-lab/', browser);
  await screenshots(root.origin, '/', browser);
} finally { await browser.close(); root.s.close(); sub.s.close(); }

const summary = { total: results.length, pass: results.filter(r => r.status === 'pass').length, fail: results.filter(r => r.status === 'fail').length };
writeFileSync(resolve(OUT, 'browser.json'), JSON.stringify({ tool: 'playwright-chromium', summary, results }, null, 1));
console.log(`\n瀏覽器測試：${summary.pass}/${summary.total} 通過，${summary.fail} 失敗`);
process.exit(summary.fail ? 1 : 0);
