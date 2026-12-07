// IMU 教學用純函式（無 DOM）。
//
// ⚠ 座標慣例：本檔採「教學慣例」——Z 軸向上、X 向前、Y 向左；pitch 繞 Y、roll 繞 X、yaw 繞 Z；
//   靜止且水平時加速度計讀值 az≈+1 g。這【不是】已被證實的上游韌體座標定義
//   （Phase 0 §4：九欄正式韌體、濾波、座標定義待確認）。實機資料需記錄 axis_convention。
//
// 加速度計靜止時只量到重力方向 → 只能推出 pitch/roll，無法推出 yaw（繞重力軸旋轉不改變讀值）。
// 角速度是旋轉速率（°/s），不是角度；積分得角度會累積偏差（drift）。

const DEG = Math.PI / 180;
const toDeg = r => r / DEG;
const isNum = v => typeof v === 'number' && Number.isFinite(v);

export const AXIS_CONVENTION = Object.freeze({
  id: 'datalab_teaching_zyx_v1',
  verified_against_firmware: false,
  description: 'X 向前、Y 向左、Z 向上；靜止水平時 az≈+1 g；R = Rz(yaw)·Ry(pitch)·Rx(roll)（裝置→世界）',
});

/** 由「靜止」加速度讀值（g）估計傾角。無重力參考（|a|≈0）→ null。 */
export function tiltFromAccel(ax, ay, az) {
  if (![ax, ay, az].every(isNum)) return { pitch_deg: null, roll_deg: null, norm_g: null, reason: 'missing_axis' };
  const norm = Math.hypot(ax, ay, az);
  if (norm < 1e-9) return { pitch_deg: null, roll_deg: null, norm_g: norm, reason: 'zero_vector' };
  return { pitch_deg: toDeg(Math.atan2(-ax, Math.hypot(ay, az))), roll_deg: toDeg(Math.atan2(ay, az)), norm_g: norm, reason: null };
}

/** 給定 pitch/roll（°）時，靜止加速度計讀值（g，含重力）。yaw 不參與 → 與 yaw 無關。 */
export function gravityInDevice(pitchDeg, rollDeg) {
  const p = pitchDeg * DEG, r = rollDeg * DEG;
  return { ax_g: -Math.sin(p), ay_g: Math.cos(p) * Math.sin(r), az_g: Math.cos(p) * Math.cos(r) };
}

const mul = (A, B) => A.map((row, i) => B[0].map((_, j) => row.reduce((s, _v, k) => s + A[i][k] * B[k][j], 0)));
export const Rx = a => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); return [[1, 0, 0], [0, c, -s], [0, s, c]]; };
export const Ry = a => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); return [[c, 0, s], [0, 1, 0], [-s, 0, c]]; };
export const Rz = a => { const c = Math.cos(a * DEG), s = Math.sin(a * DEG); return [[c, -s, 0], [s, c, 0], [0, 0, 1]]; };
/** 裝置→世界旋轉矩陣。 */
export function rotationMatrix(pitchDeg, rollDeg, yawDeg = 0) { return mul(mul(Rz(yawDeg), Ry(pitchDeg)), Rx(rollDeg)); }
export function applyMatrix(R, v) { return R.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]); }

/** 長方體（示意裝置）頂點，裝置座標，單位任意。 */
export const DEVICE_BOX = Object.freeze({
  vertices: [[-1, -.6, -.2], [1, -.6, -.2], [1, .6, -.2], [-1, .6, -.2], [-1, -.6, .2], [1, -.6, .2], [1, .6, .2], [-1, .6, .2]],
  edges: [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]],
});

/**
 * 世界座標 → 螢幕（正交投影）。相機沿 +X 方向看（從 −X 側），方位角 azDeg 先繞 Z 旋轉，
 * 再以仰角 elDeg 由上往下看。回傳 x 向右、y 向上（螢幕數學座標），depth 越大越遠。
 */
export function projectWorld(p, azDeg = 35, elDeg = 25) {
  const c = Math.cos(azDeg * DEG), s = Math.sin(azDeg * DEG);
  const x1 = c * p[0] - s * p[1], y1 = s * p[0] + c * p[1], z1 = p[2];
  const ce = Math.cos(elDeg * DEG), se = Math.sin(elDeg * DEG);
  return { x: -y1, y: z1 * ce + x1 * se, depth: x1 * ce - z1 * se };
}

/** 零點校正：relative = raw − zero；原值保留，不覆蓋。 */
export function applyZero(raw, zero) {
  const sub = (a, b) => (isNum(a) && isNum(b) ? a - b : null);
  return { raw_pitch: raw.pitch, raw_roll: raw.roll, zero_id: zero?.zero_id ?? 'unknown',
    rel_pitch: zero ? sub(raw.pitch, zero.pitch) : null, rel_roll: zero ? sub(raw.roll, zero.roll) : null };
}

/** 角速度積分（教學）：Δθ = ∫(rate + bias)dt；常數速率與偏差下為 (rate+bias)·T。 */
export function integrateRate(rateDps, biasDps, seconds) {
  const true_deg = rateDps * seconds, drift_deg = biasDps * seconds;
  return { true_angle_deg: true_deg, drift_deg, integrated_deg: true_deg + drift_deg };
}

// ───────── 資料格式（三欄 / 九欄）─────────
export const IMU_COLUMNS_9 = Object.freeze(['device_ms', 'pitch', 'roll', 'ax_g', 'ay_g', 'az_g', 'gx_dps', 'gy_dps', 'gz_dps']);
export const IMU_COLUMNS_3 = Object.freeze(['device_ms', 'pitch', 'roll']);
export const IMU_UNITS = Object.freeze({ device_ms: 'ms', pitch: 'deg', roll: 'deg', ax_g: 'g', ay_g: 'g', az_g: 'g', gx_dps: 'deg/s', gy_dps: 'deg/s', gz_dps: 'deg/s' });

/**
 * 解析一行 IMU 文字（規則與上游 baseline d8d2519 dual-core.mjs 的 IMUProtocol 一致：
 * 欄數須為 3 或 9、全為非空有限數、device_ms 為非負安全整數、|pitch|,|roll| ≤ 720）。
 * 三欄時缺少的欄位以 null 表示（不補 0）。無 yaw 欄位。
 */
export function parseImuLine(line) {
  const fields = String(line ?? '').trim().split(',');
  if (![3, 9].includes(fields.length)) return { ok: false, reason: 'column_count_must_be_3_or_9', columns: fields.length };
  const bad = fields.findIndex(f => f.trim() === '' || !Number.isFinite(Number(f)));
  if (bad >= 0) return { ok: false, reason: 'non_numeric_or_empty_field', field_index: bad };
  const nums = fields.map(Number);
  if (!Number.isSafeInteger(nums[0]) || nums[0] < 0) return { ok: false, reason: 'device_ms_must_be_nonnegative_integer', field_index: 0 };
  if (Math.abs(nums[1]) > 720 || Math.abs(nums[2]) > 720) return { ok: false, reason: 'pitch_roll_out_of_range', field_index: Math.abs(nums[1]) > 720 ? 1 : 2 };
  const row = Object.fromEntries(IMU_COLUMNS_9.map(k => [k, null]));
  IMU_COLUMNS_9.slice(0, fields.length).forEach((k, i) => { row[k] = nums[i]; });
  return { ok: true, format: fields.length === 9 ? 'imu_9col' : 'imu_3col', columns: fields.length, row,
    has_accel: fields.length === 9, has_gyro: fields.length === 9, has_yaw: false };
}

// ───────── 單腕 IMU 限制：平面（矢狀面）串聯示意 ─────────
// 人面向右（+x 前）、+y 向上。角度為「由向上方向起算、朝前（順時針）為正」β，方向向量 (sin β, cos β)。
//   軀幹（髖→肩）β_t = 前傾；上臂（肩→肘）β_u = β_t + 180° − 肩屈曲；前臂（肘→腕）β_f = β_u − 肘屈曲。
// 裝置固定在前臂（含安裝偏角 mount），device pitch = 前臂軸相對水平的仰角 = 90° − β_f + mount
//   ⇒ device_pitch = 肩屈曲 + 肘屈曲 − 軀幹前傾 − 90° + mount。
// 此式說明：軀幹前傾與肩屈曲可互相抵銷——同一個 device pitch 對應無窮多種身體姿態。
// 這是教學簡化（平面、剛體、單一 pitch），不是人體量測模型。
export const PLANAR_SEGMENTS = Object.freeze({ trunk: 1.0, upperArm: 0.6, forearm: 0.55 });
export function planarChain({ trunk = 0, shoulder = 0, elbow = 0, mount = 0 } = {}) {
  const bt = trunk, bu = bt + 180 - shoulder, bf = bu - elbow;
  const dir = b => [Math.sin(b * DEG), Math.cos(b * DEG)];
  const add = (p, d, L) => [p[0] + d[0] * L, p[1] + d[1] * L];
  const hip = [0, 0];
  const shoulderPt = add(hip, dir(bt), PLANAR_SEGMENTS.trunk);
  const elbowPt = add(shoulderPt, dir(bu), PLANAR_SEGMENTS.upperArm);
  const wristPt = add(elbowPt, dir(bf), PLANAR_SEGMENTS.forearm);
  const forearmElevation = 90 - bf;                       // 前臂軸相對水平，向上為正
  return { points: { hip, shoulder: shoulderPt, elbow: elbowPt, wrist: wristPt },
    beta: { trunk: bt, upperArm: bu, forearm: bf }, device_pitch_deg: forearmElevation + mount,
    forearm_elevation_deg: forearmElevation };
}
/** 保持 device pitch 不變，改變軀幹前傾 → 以肩屈曲補償。 */
export function equivalentPose(pose, newTrunk) {
  const d = newTrunk - pose.trunk;
  return { ...pose, trunk: newTrunk, shoulder: pose.shoulder + d };
}
