#!/usr/bin/env node
// 產生 sha256sum 格式清單。  node scripts/gen-checksums.mjs <目錄> [--exclude <相對路徑>]... > SHA256SUMS.txt
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
const dir = resolve(process.argv[2] ?? '.');
const excl = process.argv.flatMap((a, i) => (a === '--exclude' ? [process.argv[i + 1]] : []));
const walk = (d, out = []) => { for (const n of readdirSync(d).sort()) { const p = join(d, n), st = lstatSync(p); if (st.isSymbolicLink()) throw new Error('不允許符號連結：' + p); st.isDirectory() ? walk(p, out) : out.push(p); } return out; };
for (const f of walk(dir)) { const r = relative(dir, f).split('\\').join('/'); if (r.startsWith('.git/') || excl.includes(r)) continue; console.log(`${createHash('sha256').update(readFileSync(f)).digest('hex')}  ${r}`); }
