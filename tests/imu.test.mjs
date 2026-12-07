import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tiltFromAccel, gravityInDevice, rotationMatrix, applyMatrix, projectWorld, applyZero, integrateRate, parseImuLine,
  IMU_COLUMNS_9, planarChain, equivalentPose, AXIS_CONVENTION, DEVICE_BOX } from '../app/analysis/imu.mjs';

const near = (a, b, tol = 1e-9, m = '') => assert.ok(Math.abs(a - b) <= tol, `${m} expected ${b} got ${a}`);

test('座標慣例標示為「教學慣例、未對韌體驗證」', () => {
  assert.equal(AXIS_CONVENTION.verified_against_firmware, false);
});

test('水平靜止：az=+1 g → pitch=0、roll=0', () => {
  const t = tiltFromAccel(0, 0, 1);
  near(t.pitch_deg, 0); near(t.roll_deg, 0); near(t.norm_g, 1);
});

test('已知角度往返：pitch/roll → 重力讀值 → pitch/roll', () => {
  for (const [p, r] of [[0, 0], [30, 20], [-45, 10], [60, -75], [85, 120], [-10, -170]]) {
    const g = gravityInDevice(p, r), t = tiltFromAccel(g.ax_g, g.ay_g, g.az_g);
    near(t.pitch_deg, p, 1e-9, `pitch ${p}`); near(Math.abs(t.roll_deg - r) % 360, 0, 1e-9, `roll ${r}`);
    near(Math.hypot(g.ax_g, g.ay_g, g.az_g), 1, 1e-12, '|g|');
  }
});

test('yaw 不可由加速度計觀測：任何 yaw 下旋轉矩陣第三列（重力方向）相同', () => {
  const g = gravityInDevice(30, 20);
  for (const yaw of [0, 33, 90, -140, 180]) {
    const R = rotationMatrix(30, 20, yaw);
    near(R[2][0], g.ax_g); near(R[2][1], g.ay_g); near(R[2][2], g.az_g);
  }
  // 但 yaw 確實改變裝置朝向：X 軸的世界方向不同
  const a = applyMatrix(rotationMatrix(0, 0, 0), [1, 0, 0]), b = applyMatrix(rotationMatrix(0, 0, 90), [1, 0, 0]);
  near(a[0], 1); near(b[1], 1);
});

test('旋轉矩陣為正交、行列式 +1', () => {
  const R = rotationMatrix(23, -41, 67);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) near(R[i].reduce((s, _, k) => s + R[i][k] * R[j][k], 0), i === j ? 1 : 0, 1e-12);
  const det = R[0][0] * (R[1][1] * R[2][2] - R[1][2] * R[2][1]) - R[0][1] * (R[1][0] * R[2][2] - R[1][2] * R[2][0]) + R[0][2] * (R[1][0] * R[2][1] - R[1][1] * R[2][0]);
  near(det, 1, 1e-12);
});

test('tiltFromAccel：缺軸或零向量 → null 與原因（不補 0）', () => {
  assert.equal(tiltFromAccel(null, 0, 1).pitch_deg, null); assert.equal(tiltFromAccel(null, 0, 1).reason, 'missing_axis');
  assert.equal(tiltFromAccel(0, 0, 0).pitch_deg, null); assert.equal(tiltFromAccel(0, 0, 0).reason, 'zero_vector');
  assert.equal(tiltFromAccel(undefined, undefined, undefined).reason, 'missing_axis');
});

test('零點校正：relative = raw − zero，原值不被覆蓋；無零點 → unknown 且 relative=null', () => {
  const raw = { pitch: 25, roll: -5 };
  const z = applyZero(raw, { zero_id: 'Z1', pitch: 10, roll: -8 });
  assert.deepEqual(z, { raw_pitch: 25, raw_roll: -5, zero_id: 'Z1', rel_pitch: 15, rel_roll: 3 });
  assert.deepEqual(raw, { pitch: 25, roll: -5 });
  const n = applyZero(raw, null);
  assert.equal(n.zero_id, 'unknown'); assert.equal(n.rel_pitch, null); assert.equal(n.raw_pitch, 25);
  assert.equal(applyZero({ pitch: 0, roll: 0 }, { zero_id: 'Z2', pitch: 0, roll: 0 }).rel_pitch, 0); // 0 保持為 0
});

test('角速度積分：偏差造成漂移（Δθ=(rate+bias)·T）', () => {
  const r = integrateRate(10, 0.5, 5);
  assert.deepEqual(r, { true_angle_deg: 50, drift_deg: 2.5, integrated_deg: 52.5 });
  assert.equal(integrateRate(0, 0.5, 60).drift_deg, 30); // 靜止也會「轉」
});

test('parseImuLine：九欄', () => {
  const r = parseImuLine('1000,12.5,-3.25,0.1,-0.2,0.97,1.5,-2,0');
  assert.equal(r.ok, true); assert.equal(r.format, 'imu_9col'); assert.equal(r.row.gz_dps, 0); assert.equal(r.row.az_g, 0.97);
  assert.equal(r.has_accel, true); assert.equal(r.has_yaw, false);
});
test('parseImuLine：三欄，缺六軸為 null、不是 0；沒有 yaw 欄', () => {
  const r = parseImuLine('1000,12.5,-3.25');
  assert.equal(r.ok, true); assert.equal(r.format, 'imu_3col'); assert.equal(r.row.ax_g, null); assert.equal(r.row.gz_dps, null);
  assert.equal(r.has_accel, false); assert.equal(r.has_gyro, false); assert.equal(r.has_yaw, false);
  assert.ok(!('yaw' in r.row)); assert.equal(Object.keys(r.row).length, IMU_COLUMNS_9.length);
});
test('parseImuLine：拒絕非法列', () => {
  const bad = ['', '1,2', '1,2,3,4', '1,2,3,4,5,6,7,8', '1,2,3,4,5,6,7,8,9,10', '1,,3', '1,a,3', '-5,1,2', '1.5,1,2', '1,721,2', '1,2,-721', 'NaN,1,2', '1,Infinity,2'];
  for (const b of bad) assert.equal(parseImuLine(b).ok, false, `應拒絕「${b}」`);
  assert.equal(parseImuLine(null).ok, false);
  assert.equal(parseImuLine('0,720,-720').ok, true);
});

test('單腕 IMU 限制：不同軀幹/肩姿勢可得相同 device pitch', () => {
  const base = { trunk: 20, shoulder: 80, elbow: 30, mount: 0 };
  const a = planarChain(base);
  for (const t of [0, 10, 40, 55]) {
    const eq = equivalentPose(base, t), b = planarChain(eq);
    near(b.device_pitch_deg, a.device_pitch_deg, 1e-9, `trunk=${t}`);
    assert.notEqual(eq.trunk, base.trunk); // 確為不同的軀幹姿勢
    assert.notEqual(eq.shoulder, base.shoulder);
  }
  assert.notDeepEqual(planarChain(equivalentPose(base, 40)).points.elbow, a.points.elbow); // 身體幾何確實不同
});
test('planarChain：直立手臂垂下、肘伸直 → 前臂朝下（pitch −90°）；前臂水平朝前 → 0°', () => {
  near(planarChain({ trunk: 0, shoulder: 0, elbow: 0 }).device_pitch_deg, -90);
  near(planarChain({ trunk: 0, shoulder: 90, elbow: 0 }).device_pitch_deg, 0);
  const c = planarChain({ trunk: 0, shoulder: 90, elbow: 0 }).points;
  near(c.wrist[1] - c.elbow[1], 0, 1e-9); assert.ok(c.wrist[0] > c.elbow[0]);
  // 腕點與 device pitch 一致：前臂向量的仰角 = device pitch（mount=0）
  const p = planarChain({ trunk: 15, shoulder: 70, elbow: 40 }), v = [p.points.wrist[0] - p.points.elbow[0], p.points.wrist[1] - p.points.elbow[1]];
  near(Math.atan2(v[1], v[0]) * 180 / Math.PI, p.device_pitch_deg, 1e-9);
});

test('projectWorld / DEVICE_BOX 基本性質', () => {
  assert.equal(DEVICE_BOX.vertices.length, 8); assert.equal(DEVICE_BOX.edges.length, 12);
  const up = projectWorld([0, 0, 1]); assert.ok(up.y > 0.8); near(up.x, 0, 1e-12);
});

test('IMU 範例資料可被 parseImuLine 解析（三欄、九欄）', () => {
  const d = JSON.parse(readFileSync(new URL('../app/data/synthetic/imu_examples.json', import.meta.url), 'utf8'));
  assert.equal(d.source_kind, 'synthetic');
  for (const l of d.lines_3col) assert.equal(parseImuLine(l).format, 'imu_3col');
  for (const l of d.lines_9col) assert.equal(parseImuLine(l).format, 'imu_9col');
});
