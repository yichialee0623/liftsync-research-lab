// 測試用：載入合成驗證檔並執行解析＋檢查。
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFile } from '../../app/research/formats.mjs';
import { runChecks } from '../../app/research/quality.mjs';
import { sha256Hex } from '../../app/research/sha256.mjs';
export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '../../app/data/synthetic/research');
export const manifest = () => JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8'));
export function bytesOf(name) { return new Uint8Array(readFileSync(join(FIXTURES, name))); }
export function load(name) { const bytes = bytesOf(name); const dataset = parseFile({ name, bytes, sha256: sha256Hex(bytes) }); return { dataset, qc: runChecks(dataset) }; }
export function fromText(name, text) { const bytes = new TextEncoder().encode(text); const dataset = parseFile({ name, bytes, sha256: sha256Hex(bytes) }); return { dataset, qc: runChecks(dataset) }; }
export const byId = (qc, id) => qc.checks.find(c => c.id === id);
