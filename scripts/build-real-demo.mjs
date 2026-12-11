#!/usr/bin/env node
// 由本機私有資料（data-private/）產生「候選」去識別化展示資料，供本機預覽與人工審核。
//   node scripts/build-real-demo.mjs [--private data-private] [--out data-private/public-candidate] [--default-id demo-real-04]
//
// 這個腳本【不會】把任何東西放進 app/、不會 git add、不會連網。輸出一律寫在 data-private/ 之下（被 .gitignore 排除）：
//   <out>/real-demo/catalog.json, files/demo-real-NN.zip   ← 若團隊與受測者同意，這棵樹會被複製到 app/data/real-demo/
//   <out>/_review/publish-list.md, audit.json              ← 待公開檔案清單與稽核結果（審核用，不公開）
// 公開版只含：emg_features.csv、imu.csv、markers.csv（逐位元組同原始檔）＋最小 metadata.json（展示編號、整分鐘開始時間）。
// 來源檔案先以 data-private/raw-SHA256SUMS.txt 核對；與原始資料不符就停止。
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { resolve, join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { buildDemoZip, DEMO_VERSION, DEMO_FILES, EMG_HEADER, IMU_HEADER, floorToMinuteIso } from './lib/real-demo.mjs';

const a = process.argv.slice(2);
const opt = (k, d = null) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : d; };
const priv = resolve(opt('private', 'data-private'));
const out = resolve(opt('out', join(priv, 'public-candidate')));
if (relative(priv, out).startsWith('..') || relative(priv, out) === '') { console.error('候選資料必須寫在私有資料夾（data-private/）之內的子資料夾，避免誤放進 app/ 或版本庫。'); process.exit(2); }
const sha = b => createHash('sha256').update(b).digest('hex');
const need = f => { const p = join(priv, f); if (!existsSync(p)) { console.error(`找不到 ${p}（請先完成本機私有匯入）`); process.exit(2); } return p; };

const catalog = JSON.parse(readFileSync(need('replay-catalog.json'), 'utf8'));
if (catalog.schema !== 'liftsync-replay-catalog-v1') { console.error('replay-catalog.json 格式不符'); process.exit(2); }
const sums = new Map(readFileSync(need('raw-SHA256SUMS.txt'), 'utf8').split('\n').filter(Boolean).map(l => { const m = l.match(/^([0-9a-f]{64})\s+(.+)$/); return m ? [m[2], m[1]] : null; }).filter(Boolean));
const real = catalog.measurements.filter(m => m.kind === 'REAL EXPERIMENT').sort((x, y) => `${x.date} ${x.measured_at}`.localeCompare(`${y.date} ${y.measured_at}`));
if (real.length !== 6) { console.error(`預期 6 筆已驗證的真實測量，實際 ${real.length}；不繼續。`); process.exit(2); }

const readVerified = (id, name) => {
  const rel = `raw/${id}/${name}`, buf = readFileSync(join(priv, rel));
  const want = sums.get(rel); if (!want) throw new Error(`raw-SHA256SUMS.txt 沒有 ${rel}`);
  if (sha(buf) !== want) throw new Error(`SHA-256 與原始資料索引不一致：${rel}`);
  return new Uint8Array(buf);
};
const rowsOf = (u8, n = 0) => { let c = 0; for (const x of u8) if (x === 10) c++; return c - 1 + n; }; // 標頭一列

rmSync(out, { recursive: true, force: true });
const tree = join(out, 'real-demo'), filesDir = join(tree, 'files'), review = join(out, '_review');
mkdirSync(filesDir, { recursive: true }); mkdirSync(review, { recursive: true });

const entries = [], audit = [], listRows = [];
let i = 0;
for (const m of real) {
  i += 1; const id = `demo-real-${String(i).padStart(2, '0')}`, rawId = m.archive.id;
  const emg = readVerified(rawId, 'emg_features.csv'), imu = readVerified(rawId, 'imu.csv'), markers = readVerified(rawId, 'markers.csv');
  const meta = JSON.parse(new TextDecoder().decode(readVerified(rawId, 'metadata.json')));
  const startedAt = meta.started_at; if (!startedAt) throw new Error(`${rawId} 的 metadata 沒有 started_at`);
  const built = buildDemoZip({ id, emg, imu, markers, startedAt });
  const zipName = `${id}.zip`, zipPath = join(filesDir, zipName);
  writeFileSync(zipPath, built.zip);
  // 以 Asia/Taipei 顯示日期與到分鐘的時間（與頁面一致）
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(built.metadata.started_at)).map(p => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`, time = `${parts.hour}:${parts.minute}`;
  if (date !== m.date || time !== String(m.measured_at).slice(0, 5)) throw new Error(`${id}：日期時間與已驗證的匯入結果不符（${date} ${time} vs ${m.date} ${m.measured_at}）`);
  entries.push({ id, label: `${date.replaceAll('-', '/')} ${time}`, date, time, file: `files/${zipName}`, bytes: built.zip.length, sha256: sha(built.zip), rows: { emg: rowsOf(emg), imu: rowsOf(imu) } });
  audit.push({ id, ok: built.audit.ok, problems: built.audit.problems, source_files_verified_against: 'raw-SHA256SUMS.txt', files: built.files.map(f => ({ path: f.path, bytes: f.data.length, sha256: sha(typeof f.data === 'string' ? Buffer.from(f.data) : Buffer.from(f.data)), identical_to_original: f.path === 'metadata.json' ? false : true })) });
  listRows.push({ id, date, time, orig_time_precision: 'seconds', zipName, bytes: built.zip.length, sha256: sha(built.zip), files: built.files, original_started_floor: floorToMinuteIso(startedAt) });
}

const publicCatalog = {
  schema: 'liftsync-real-demo-v1', version: DEMO_VERSION, status: 'candidate_not_approved', kind: 'REAL EXPERIMENT（去識別化展示資料）',
  rules_version: catalog.rules_version, default_id: entries.find(e => e.id === opt('default-id', 'demo-real-04'))?.id ?? entries[0].id,
  note: '去識別化展示資料：只含 EMG／IMU 數值序列與提示標記；不含姓名、影片、裝置識別碼、原始 metadata 或備註。開始時間只到分鐘。', time_zone: 'Asia/Taipei',
  measurements: entries,
};
writeFileSync(join(tree, 'catalog.json'), JSON.stringify(publicCatalog, null, 2) + '\n');
writeFileSync(join(review, 'audit.json'), JSON.stringify({ version: DEMO_VERSION, generated_at: new Date().toISOString(), all_ok: audit.every(x => x.ok), audit }, null, 2) + '\n');

// ─── 待公開檔案清單（審核用）─────────────────────────────────────────
const kb = n => `${(n / 1024).toFixed(1)} KB`;
const md = [
  '# 待公開檔案清單（候選；尚未公開）', '',
  `版本 ${DEMO_VERSION}。這份清單與 \`real-demo/\` 內的檔案都在本機私有資料夾（已被 .gitignore 排除），**尚未**複製進 \`app/\`、**尚未** commit、**尚未**部署。`, '',
  '## 需要團隊與受測者確認的事項', '',
  '- [ ] 受測者同意：EMG／IMU 時間序列（感測器數值）可以公開在 GitHub Pages 上被任何人看到與下載。',
  '- [ ] 團隊同意：以「去識別化展示資料」公開這六筆測量。',
  '- [ ] 日期與時間可以公開（公開版顯示 `YYYY/MM/DD HH:MM`，秒數已移除，時區 Asia/Taipei）。若不同意，請告知，我再改為不含日期的編號（例如「實驗 A–F」）。',
  '- [ ] 同意公開「警示結果」（V0.1 規則算出的警示時間、原因）——它們由公開的數值重新算出，不是另外附上的檔案。',
  '', '## 將公開的檔案（全部在 `real-demo/`，複製後對應 `app/data/real-demo/`）', '',
  '| 檔案 | 大小 | SHA-256 |', '|---|---:|---|',
  '| `catalog.json` | ' + kb(Buffer.byteLength(JSON.stringify(publicCatalog, null, 2))) + ' | （內含各 ZIP 的 SHA-256；頁面載入時核對） |',
  ...listRows.map(r => `| \`files/${r.zipName}\`（${r.date} ${r.time}） | ${kb(r.bytes)} | \`${r.sha256}\` |`),
  '', '每個 ZIP 內恰好四個檔案：', '',
  '| ZIP 內檔案 | 內容 | 與原始檔關係 |', '|---|---|---|',
  `| \`emg_features.csv\` | 欄位：${EMG_HEADER.join('、')}（全部為數字） | 逐位元組相同 |`,
  `| \`imu.csv\` | 欄位：${IMU_HEADER.join('、')}（數字；timing_basis 為固定常數） | 逐位元組相同 |`,
  '| `markers.csv` | 13 個提示標記（時間＋協議固定文字，如「第1次：划船動作7秒」） | 逐位元組相同 |',
  '| `metadata.json` | 只有：schema、展示編號（demo-real-NN）、整分鐘開始時間、time_precision、deidentified、alignment | **重寫**（原檔不公開） |',
  '', '## 逐筆（日期與時間精度）', '', '| 展示編號 | 公開的日期時間 | 原始精度 → 公開精度 | EMG 列數 | IMU 列數 |', '|---|---|---|---:|---:|',
  ...entries.map(e => `| ${e.id} | ${e.label} | 秒 → 分 | ${e.rows.emg} | ${e.rows.imu} |`),
  '', '## 明確「不公開」的內容', '',
  '- 原 ZIP 檔名（含上傳雜湊與日期時間字樣）、原始 `metadata.json`（session id、裝置起始／結束資訊、韌體、備註文字、CNN 設定、檢查點雜湊）。',
  '- `session.json`（重複的完整資料）、`integrated.csv`、`events.csv`（LED／裝置時間）、`emg_serial_raw.jsonl`、`imu_serial_raw.jsonl`（序列埠原文）、`cnn_predictions.json`。',
  '- 影片（六個 ZIP 本來就沒有影片）、姓名或任何自由文字。',
  '- 私有資料夾內的分析報告、敏感度結果、品質標籤與標記建議（`data-private/analysis`、`report`）。',
  '', '## 稽核（自動，白名單）', '',
  `- 結果：${audit.every(x => x.ok) ? '全部通過' : '有未通過項目，見 audit.json'}（${audit.length} 個 ZIP）。每個檔案的檔名、標頭、每個儲存格都須符合預期形狀；出現文字、路徑、電子郵件、MAC／UUID／長十六進位字串即失敗。`,
  '- 原始來源檔案先以 `raw-SHA256SUMS.txt` 核對；展示 ZIP 內的三個資料檔與原始檔 SHA-256 相同。',
  '', '## 殘留風險（請一併評估）', '',
  '- EMG／IMU 時間序列本身屬於人體生理／動作量測資料，去除姓名與裝置資訊後，仍可能因日期時間、動作特徵而被熟識的人辨識；是否公開請由受測者決定。',
  '- 公開後，任何人都能下載這些 ZIP；之後撤回只能移除檔案，無法保證已被他人保存的副本消失（Git 歷史也會保留，需另外改寫歷史）。',
  '- 頁面標示為「去識別化展示資料」，並提醒：分段是提示標記（預定指令時間），不是觀察到的動作；Roll 軸向尚未確認，不解讀為人體後仰角度；沒有人工標註，不計算準確率。',
  '', '## 核准後如何公開（我不會在沒有你的明確確認前執行）', '',
  '```bash', 'node scripts/check-real-demo.mjs                       # 與原始資料／先前 CLI 回測再核對一次', 'node scripts/publish-real-demo.mjs --consent-confirmed "<誰在何時確認了什麼>"', '```', '',
  '第二個指令只會把 `real-demo/` 複製到 `app/data/real-demo/` 並寫入 `APPROVAL.json`（含確認文字與各檔 SHA-256），之後仍需 commit／push 才會部署。', '',
].join('\n');
writeFileSync(join(review, 'publish-list.md'), md);
console.log(`已產生候選去識別化展示資料：${entries.length} 筆；稽核 ${audit.every(x => x.ok) ? '全部通過' : '有失敗'}。`);
console.log(`  候選資料：${relative(process.cwd(), tree)}${sep}（尚未公開）`);
console.log(`  待公開清單：${relative(process.cwd(), join(review, 'publish-list.md'))}`);
process.exit(audit.every(x => x.ok) ? 0 : 1);
