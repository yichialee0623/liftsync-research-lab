// U01 獨立及可整合：靜態檢查 — 相對路徑、可掛在任意 base path、不依賴正式站 DOM / USB / IndexedDB、CSP 相容。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, relative, dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { MODULES } from '../app/domain/modules.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), APP = join(ROOT, 'app');
const walk = (d, out = []) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };
const files = walk(APP), htmls = files.filter(f => f.endsWith('.html')), mjs = files.filter(f => f.endsWith('.mjs'));
const read = f => readFileSync(f, 'utf8');
const rel = f => relative(ROOT, f);

test('app/ 內容與數量（入口、3 個頁面、模組目錄）', () => {
  assert.ok(existsSync(join(APP, 'index.html')));
  assert.deepEqual(htmls.map(f => relative(APP, f)).sort(), ['index.html', 'modules/01-emg-basics/index.html', 'modules/03-imu-basics/index.html', 'modules/pending.html']);
});

test('HTML：lang、viewport、CSP、無 inline script/style/事件屬性', () => {
  for (const f of htmls) {
    const t = read(f);
    assert.match(t, /<html lang="zh-Hant">/, rel(f)); assert.match(t, /name="viewport"/, rel(f));
    assert.match(t, /Content-Security-Policy[^>]*script-src 'self'/, rel(f)); assert.doesNotMatch(t, /unsafe-inline|unsafe-eval/, rel(f));
    assert.doesNotMatch(t, /<script(?![^>]*\bsrc=)[^>]*>/i, `${rel(f)} 有 inline script`);
    assert.doesNotMatch(t, /\sstyle\s*=/i, `${rel(f)} 有 inline style 屬性`);
    assert.doesNotMatch(t, /\son[a-z]+\s*=/i, `${rel(f)} 有 inline 事件屬性`);
    assert.doesNotMatch(t, /<style[\s>]/i, `${rel(f)} 有 <style>`);
  }
});

test('HTML：所有 href/src 皆為相對路徑且目標存在（不以 / 開頭、無外部網址）', () => {
  for (const f of htmls) {
    const t = read(f);
    for (const m of t.matchAll(/\b(?:href|src)="([^"]*)"/g)) {
      const u = m[1];
      if (u.startsWith('#') || u.startsWith('data:')) continue;
      assert.doesNotMatch(u, /^(?:[a-z]+:)?\/\//i, `${rel(f)} 外部網址 ${u}`);
      assert.ok(!u.startsWith('/'), `${rel(f)} 根路徑絕對網址 ${u}（會破壞子路徑部署）`);
      const target = resolve(dirname(f), u.split('#')[0].split('?')[0]);
      assert.ok(existsSync(target), `${rel(f)} 連結目標不存在：${u}`);
    }
  }
});

test('JS：相對 import 目標存在；不引用上游/參考目錄；不使用根路徑 URL', () => {
  for (const f of mjs) {
    const t = read(f);
    for (const m of t.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1] ?? m[2]; assert.ok(spec.startsWith('./') || spec.startsWith('../'), `${rel(f)} 非相對 import：${spec}`);
      assert.ok(existsSync(resolve(dirname(f), spec)), `${rel(f)} import 不存在：${spec}`);
    }
    // 只擋「路徑與網址」（頁尾以純文字顯示上游 repo 名稱作為來源說明，不算引用）
    assert.doesNotMatch(t, /reference\/(?:upstream|baseline)|baseline\/web|github\.com|githubusercontent|onrender\.com/, `${rel(f)} 引用上游路徑或網址`);
    assert.doesNotMatch(t, /(?:fetch|new URL)\(\s*['"`]\//, `${rel(f)} 使用根路徑 URL`);
    assert.doesNotMatch(t, /(?:fetch|new URL)\(\s*['"`]https?:/, `${rel(f)} 外部網路請求`);
  }
});

test('JS：不依賴 USB / Web Serial、IndexedDB、Web Storage、XHR、WebSocket、eval、innerHTML', () => {
  const banned = [/navigator\.(serial|usb|bluetooth|hid)/, /indexedDB/, /\b(?:local|session)Storage\b/, /XMLHttpRequest/, /new\s+WebSocket/, /\beval\s*\(/, /new\s+Function\s*\(/, /\.innerHTML\s*=/, /\.outerHTML\s*=/, /document\.write/, /sendBeacon/];
  for (const f of mjs) for (const re of banned) assert.doesNotMatch(read(f), re, `${rel(f)} 含禁用 API ${re}`);
});

test('核心分析層（app/analysis、app/domain）不含 DOM / window / document / fetch', () => {
  for (const f of mjs.filter(x => /app\/(analysis|domain)\//.test(x))) assert.doesNotMatch(read(f).replace(/\/\/.*$/gm, ''), /\b(document|window|navigator|location|localStorage)\b|\bfetch\(/, `${rel(f)} 依賴瀏覽器`);
});

test('CSS：只含 Data Lab 自有選擇器；無外部 @import / url()；有 reduced-motion', () => {
  const css = read(join(APP, 'styles/datalab.css'));
  assert.doesNotMatch(css, /@import|url\(\s*['"]?(?:https?:|\/\/)/); assert.match(css, /prefers-reduced-motion/); assert.match(css, /:focus-visible/);
});

test('模組登錄：10 個、編號唯一、僅 01 與 03 可用、可用者有頁面、其餘沒有目錄', () => {
  assert.equal(MODULES.length, 10); assert.deepEqual(MODULES.map(m => m.id), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10']);
  assert.equal(new Set(MODULES.map(m => m.slug)).size, 10);
  assert.deepEqual(MODULES.filter(m => m.status === 'available').map(m => m.id), ['01', '03']);
  for (const m of MODULES) {
    const dir = join(APP, 'modules', m.slug);
    assert.equal(existsSync(join(dir, 'index.html')), m.status === 'available', `${m.id} 頁面存在性與狀態不符`);
    if (m.status === 'planned') { assert.ok(m.needs && m.target, `${m.id} 缺待開發說明`); assert.ok(['v0.2', 'v0.3', 'v0.4', 'v0.5'].includes(m.target)); }
  }
  assert.deepEqual(Object.fromEntries(MODULES.map(m => [m.id, m.target])), { '01': 'v0.1', '02': 'v0.2', '03': 'v0.1', '04': 'v0.2', '05': 'v0.2', '06': 'v0.3', '07': 'v0.3', '08': 'v0.3', '09': 'v0.4', '10': 'v0.5' });
});

test('不冒充：09/10 說明明示無人工真值、不宣稱分類效能；頁面不含評分/門檻字樣的「已實作」宣稱', () => {
  const m = id => MODULES.find(x => x.id === id);
  assert.match(m('09').needs, /不提供任何門檻或姿勢評分/); assert.match(m('10').needs, /不宣稱任何分類效能/);
  const txt = [...htmls, ...mjs].map(read).join('\n');
  assert.doesNotMatch(txt, /姿勢(?:正確|錯誤)(?:率|度)?[:：]\s*\d|準確率\s*[:：]?\s*\d|accuracy\s*[:=]\s*\d/i);
});

test('IMU 頁明示：無 yaw 欄位、教學慣例未對韌體驗證、單腕不能判定軀幹', () => {
  const t = read(join(APP, 'modules/03-imu-basics/index.html'));
  assert.match(t, /沒有 yaw 欄位/); assert.match(t, /不是已證實的韌體定義/); assert.match(t, /手腕上的 IMU 無法提供/); assert.match(t, /舊三欄韌體也沒有量測 yaw/);
});

test('固定範例可由種子重現（committed JSON == 重新產生）', () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/make-fixtures.mjs'), '--check'], { stdio: 'pipe' });
});

test('版本一致：package.json、provenance、首頁', async () => {
  const pkg = JSON.parse(read(join(ROOT, 'package.json'))), { APP_VERSION } = await import('../app/domain/provenance.mjs');
  assert.equal(pkg.version, APP_VERSION);
});

test('P01：被追蹤檔案不含憑證樣式；不含原始資料／影片', () => {
  let tracked; try { tracked = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean); } catch { tracked = walk(ROOT).map(rel).filter(f => !f.startsWith('.git/') && !f.startsWith('deliverables/')); }
  const secret = /(ghp_|gho_|github_pat_|glpat-|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|xox[abp]-|sk-[A-Za-z0-9]{20,}|(?:password|passwd|secret|api[_-]?key)\s*[:=]\s*['"][^'"]{6,})/i;
  const textExt = new Set(['.mjs', '.js', '.json', '.html', '.css', '.md', '.txt', '.csv', '.yml', '.yaml']);
  for (const f of tracked) {
    const e = extname(f).toLowerCase();
    assert.ok(!['.mp4', '.mov', '.webm', '.avi', '.mkv', '.pem', '.key', '.p12'].includes(e), `不應收錄 ${f}`);
    if (textExt.has(e) && !f.startsWith('docs/handoff/') && f !== 'tests/static.test.mjs' /* 本檔定義掃描樣式，會自我命中 */) assert.doesNotMatch(readFileSync(join(ROOT, f), 'utf8'), secret, `${f} 疑似含憑證`);
  }
  assert.ok(!tracked.some(f => /^(reference|data-private)\//.test(f)), '參考/私有資料不得被追蹤');
});

test('E01 隔離：Data Lab 無任何檔案與上游基準逐位元相同（需設 LIFTSYNC_BASELINE 指向 baseline 目錄）', { skip: !process.env.LIFTSYNC_BASELINE && '未設定 LIFTSYNC_BASELINE：略過（由 npm run verify:upstream 完整檢查）' }, async () => {
  const { createHash } = await import('node:crypto');
  const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
  const base = new Map(walk(process.env.LIFTSYNC_BASELINE).map(f => [sha(f), f]));
  for (const f of walk(ROOT).filter(x => !/\/(\.git|docs\/handoff|deliverables|verification)\//.test(x))) assert.ok(!base.has(sha(f)), `${rel(f)} 與上游檔案相同：${base.get(sha(f))}`);
});

test('U02 色彩對比（由 CSS 代幣計算）：文字 ≥ 4.5:1，控制項邊框 ≥ 3:1', () => {
  const css = read(join(APP, 'styles/datalab.css')), tok = {};
  for (const m of css.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) tok[m[1]] = m[2];
  const lum = h => { const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(tok[a]), lum(tok[b])].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const text = [['text', 'bg'], ['text', 'surface'], ['muted', 'bg'], ['muted', 'surface'], ['muted', 'surface-2'], ['faint', 'bg'], ['faint', 'surface'], ['faint', 'surface-2'],
    ['accent', 'bg'], ['accent', 'surface'], ['accent-ink', 'accent'], ['synthetic', 'bg'], ['user', 'bg'], ['danger', 'bg'], ['warn', 'surface'], ['ok', 'bg']];
  for (const [a, b] of text) assert.ok(ratio(a, b) >= 4.5, `${a} on ${b} = ${ratio(a, b).toFixed(2)}`);
  for (const b of ['bg', 'surface', 'surface-2']) assert.ok(ratio('control-border', b) >= 3, `control-border on ${b} = ${ratio('control-border', b).toFixed(2)}`);
});
