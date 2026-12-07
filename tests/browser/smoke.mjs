#!/usr/bin/env node
// 快速冒煙測試：對「任何已啟動的 URL」檢查首頁／01／03 能開、關鍵數值正確、無主控台錯誤。
// 用法：node tests/browser/smoke.mjs <首頁網址，例如 http://127.0.0.1:8080/>
import { createRequire } from 'node:module';
const req = createRequire(import.meta.url);
let pw; for (const p of ['playwright', '/opt/node22/lib/node_modules/playwright', process.env.PLAYWRIGHT_PATH].filter(Boolean)) { try { pw = req(p); break; } catch {} }
if (!pw) { console.error('找不到 playwright'); process.exit(2); }
const home = process.argv[2]; if (!home) { console.error('用法：smoke.mjs <首頁網址>'); process.exit(2); }
const browser = await pw.chromium.launch(); const problems = []; const out = [];
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); }); page.on('pageerror', e => problems.push(e.message)); page.on('requestfailed', r => problems.push('requestfailed ' + r.url())); page.on('response', r => { if (r.status() >= 400) problems.push(`http ${r.status()} ${r.url()}`); });
const step = async (name, fn) => { try { await fn(); out.push(['pass', name]); } catch (e) { out.push(['fail', name + ' — ' + String(e.message).split('\n')[0]]); } };
const val = k => page.locator(`[data-stat="${k}"] .v`).first().innerText();
await step('首頁 10 張卡片、2 可用', async () => { await page.goto(home); await page.waitForSelector('.card'); if (await page.locator('.card').count() !== 10 || await page.locator('.card[data-status=available]').count() !== 2) throw new Error('卡片數不符'); });
await step('01：[1,-1] → 均值 0、MAV 1、RMS 1', async () => { await page.click('.card[data-module="01"] h3 a'); await page.waitForSelector('[data-stat=mean]'); const v = [await val('mean'), await val('mav'), await val('rms')].join(); if (v !== '0,1,1') throw new Error(v); });
await step('01：合成範例載入、16 個窗', async () => { await page.waitForSelector('#wf-table tbody tr'); if (await page.locator('#wf-table tbody tr').count() !== 16) throw new Error('窗數不符'); });
await step('03：九欄解析與姿態讀值', async () => { await page.goto(new URL('modules/03-imu-basics/index.html', home).href); await page.waitForSelector('[data-stat=ax]'); await page.click('#pose-tilt'); if (await val('ax') !== '-0.5') throw new Error('ax=' + await val('ax')); });
await step('開發中模組（02）顯示尚未開發', async () => { await page.goto(new URL('modules/pending.html?id=02', home).href); await page.waitForSelector('.notice'); if (!(await page.locator('main').innerText()).includes('尚未開發')) throw new Error('缺說明'); });
await step('無主控台錯誤／失敗請求', async () => { if (problems.length) throw new Error(problems.join(' | ')); });
await browser.close();
for (const [s, n] of out) console.log(s === 'pass' ? '  ✔' : '  ✖', n);
process.exit(out.some(([s]) => s === 'fail') ? 1 : 0);
