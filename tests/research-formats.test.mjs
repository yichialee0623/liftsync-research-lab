import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { sha256Hex, sha256Text } from '../app/research/sha256.mjs';
import { parseCSV, toNumber, parseFile, FormatError, classifyMarker, TIME_BASIS } from '../app/research/formats.mjs';
import { manifest, bytesOf, load, fromText } from './helpers/research.mjs';

const parseT = (name, text) => { const bytes = new TextEncoder().encode(text); return parseFile({ name, bytes, sha256: sha256Hex(bytes) }); };

test('SHA-256：已知向量與 Node crypto 一致（含區塊邊界長度）', () => {
  assert.equal(sha256Text(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Text('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 4096, 100003]) {
    const b = randomBytes(n); assert.equal(sha256Hex(b), createHash('sha256').update(b).digest('hex'), `n=${n}`);
  }
});

test('合成驗證檔：manifest 雜湊相符，且每個檔案辨識為預期格式', () => {
  const m = manifest();
  assert.equal(m.files.length, 14);
  for (const f of m.files) {
    const bytes = bytesOf(f.file);
    assert.equal(sha256Hex(bytes), f.sha256, f.file + ' sha256');
    assert.equal(bytes.length, f.bytes);
    assert.equal(f.source_kind, 'synthetic'); assert.equal(f.contains_human_measurement, false);
    assert.equal(load(f.file).dataset.format.id, f.expected_format, f.file);
  }
});

test('CSV 解析：引號、跳脫、CRLF、BOM、空白列保留原行號', () => {
  const rows = parseCSV('﻿a,b\r\n"x,1","he said ""hi"""\r\n\r\n3,4\n');
  assert.deepEqual(rows.map(r => r.cells), [['a', 'b'], ['x,1', 'he said "hi"'], ['3', '4']]);
  assert.deepEqual(rows.map(r => r.line), [1, 2, 4]);
  assert.throws(() => parseCSV('a,b\n"unterminated'), FormatError);
});

test('數值解析：空白／NaN 為缺值，文字為非數值；都不是 0', () => {
  assert.deepEqual(toNumber(''), { v: null, missing: true });
  assert.deepEqual(toNumber(' NaN '), { v: null, missing: true });
  assert.deepEqual(toNumber('abc'), { v: null, invalid: true });
  assert.deepEqual(toNumber('1e3'), { v: 1000 });
  assert.deepEqual(toNumber('-0.5'), { v: -0.5 });
  assert.deepEqual(toNumber('0x10'), { v: null, invalid: true });
});

test('舊版四欄：時間為檔案相對時間，缺值保持 null', () => {
  const ds = parseT('old.csv', 'time_ms,emg_adc,baseline,difference\n0,500,500,0\n14,,500,\n28,520,500,20\n');
  assert.equal(ds.format.id, 'emg_legacy_4col');
  const ch = ds.channels.emg;
  assert.equal(ch.time.basis, TIME_BASIS.FILE_RELATIVE);
  assert.deepEqual(ch.time.t, [0, 0.014, 0.028]);
  assert.deepEqual(ch.cols.emg_adc.values, [500, null, 520]);
  assert.deepEqual(ch.cols.emg_adc.missing_rows, [1]);
  assert.equal(ds.channels.imu, null);
});

test('新版特徵 CSV：以板端 device_ms 為時間，保留原欄名與單位', () => {
  const { dataset: ds } = load('SYN_A_biceps_emg_features.csv');
  const ch = ds.channels.emg;
  assert.equal(ch.time.key, 'device_ms'); assert.equal(ch.time.basis, TIME_BASIS.DEVICE); assert.equal(ch.time.t[0], 0); assert.equal(ch.time.origin_raw, 5000);
  assert.equal(ch.cols.host_rx_ms.source_key, 'host_rx_monotonic_ms');
  assert.equal(ch.cols.rms_adc.unit, 'ADC counts');
  assert.equal(ds.source.header.length, 14); assert.equal(ds.source.line_ending, 'CRLF');
});

test('Session JSON：兩通道共用接收時間軸（不重新歸零）、提示標記分類為 scheduled_cue', () => {
  const { dataset: ds } = load('SYN_B_biceps_session.json');
  assert.equal(ds.channels.emg.time.basis, TIME_BASIS.HOST_SHARED); assert.equal(ds.channels.emg.time.rezeroed, false);
  assert.ok(ds.channels.imu.cols.gx_dps); assert.equal(ds.session.synthetic, true); assert.equal(ds.session.kind, 'demo');
  assert.equal(ds.markers.length, 13); assert.ok(ds.markers.every(m => m.basis === 'scheduled_cue'));
  assert.equal(ds.markers.filter(m => m.phase === 'action').length, 5);
});

test('IMU 無標題三欄／九欄；Session imu.csv 以 PC_receive_s 為時間', () => {
  const a = load('SYN_A_imu_3col.csv').dataset.channels.imu, b = load('SYN_A_imu_9col.csv').dataset.channels.imu, c = load('SYN_B_imu_session.csv').dataset.channels.imu;
  assert.equal(a.cols.ax_g, undefined); assert.ok(b.cols.gz_dps); assert.equal(a.n, 730);
  assert.equal(c.time.source_key, 'PC_receive_s'); assert.equal(c.time.basis, TIME_BASIS.HOST_SHARED);
  assert.equal(c.cols.zero_id.values.every(v => v === null), true);
});

test('標記分類：上游重新匯入把提示改寫成 manual_cue 時，依文字推論為提示；其他 manual_cue 不升級為人工觀察', () => {
  assert.equal(classifyMarker({ kind: 'manual_cue', label: '第2次：划船動作7秒' }).basis, 'scheduled_cue');
  assert.equal(classifyMarker({ kind: 'manual_cue', label: '受試者說手痠' }).basis, 'unknown_marker');
  assert.equal(classifyMarker({ kind: 'protocol_cue_not_observed_action', label: 'x', phase: 'rest' }).phase, 'rest');
});

test('拒絕與明確錯誤：不猜測格式', () => {
  const bad = [
    ['time,emg_adc\n1,500\n', /單位不明/],
    ['Time_start_s,Time_end_s,IMU_X_mean,IMU_Y_mean,EMG_mean,IMU_count,EMG_count,Quality\n0,0.1,1,1,1,1,1,OK\n', /integrated\.csv/],
    ['session_id,event_id,device_ms,host_rx_monotonic_ms,led_state\na,0,1,1,1\n', /events\.csv/],
    ['foo,bar\n1,2\n', /無法辨識格式/],
    ['1,2,3,4,5\n', /只支援 IMU 三欄或九欄/],
    ['{"schema":"musclementor_annotations_v1","sessions":[]}', /標註專案/],
    ['{"session_id":"x","firmware":"emg_mav_rms_v0.1","averaging":"32"}', /metadata\.json/],
    ['{"schema":"other"}', /不是 LiftSync Session/],
    ['time_ms,emg_adc\n', /只有標題列/],
  ];
  for (const [text, re] of bad) assert.throws(() => parseT('x', text), e => e instanceof FormatError && re.test(e.message), text.slice(0, 40));
  assert.throws(() => parseFile({ name: 'x.xlsx', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x80]), sha256: 'x' }), /不是 UTF-8/);
  assert.throws(() => parseFile({ name: 'e', bytes: new Uint8Array(), sha256: 'x' }), /空的/);
});

test('來源資訊：檔名、位元組、雜湊、修改時間、解析器版本都保留', () => {
  const bytes = new TextEncoder().encode('time_ms,emg_adc,baseline,difference\n0,1,1,0\n');
  const ds = parseFile({ name: 'a.csv', bytes, sha256: sha256Hex(bytes), lastModified: Date.UTC(2026, 11, 1) });
  assert.equal(ds.source.bytes, bytes.length); assert.equal(ds.source.sha256.length, 64); assert.equal(ds.source.last_modified, '2026-12-01T00:00:00.000Z'); assert.match(ds.source.parser_version, /^research-formats-/);
});
