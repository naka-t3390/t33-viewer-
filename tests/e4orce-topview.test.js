import { test } from "node:test";
import assert from "node:assert/strict";
import {
  turnRadiusFor, ackermannFactors, slipFraction,
  wheelArrowOf, turnArcsOf, isTurning, trailDots,
  e4orceStateOf, centerOfGravityOffset, CenterOfGravityTrail,
  WHEEL_FL, WHEEL_FR, WHEEL_RL, WHEEL_RR,
  ACCEL_G_CENTER, CG_FULL_LATERAL_G, CG_FULL_LONGITUDINAL_COUNTS,
  WHEELBASE_M, TRACK_M, STEERING_GEAR_RATIO,
  wheelForcesOf, innerBrakeOf, innerWheelPredicate, FULL_TORQUE_NM,
} from "../js/e4orce-topview.js";

const near = (actual, expected, tol = 1e-6, label = "") =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label} expected ≒${expected}, got ${actual}`);

/** 四輪と舵角が揃ったサンプル。 */
const sampleOf = (over = {}) => ({
  hasCan: true,
  steeringDeg: 0,
  accelGRaw: ACCEL_G_CENTER,
  wheelKmh: [30, 30, 30, 30],
  ...over,
});

// ---- 旋回の幾何 ----

test("寸法とギア比は端末の VehicleGeometry と同じ", () => {
  assert.equal(WHEELBASE_M, 2.705);
  assert.equal(TRACK_M, 1.59);
  assert.equal(STEERING_GEAR_RATIO, 17.3);
});

test("ハンドル角 3 度未満は直進として扱う(旋回半径なし)", () => {
  assert.equal(turnRadiusFor(0), null);
  assert.equal(turnRadiusFor(2.9), null);
  assert.equal(turnRadiusFor(-2.9), null);
  assert.ok(turnRadiusFor(3.1) !== null);
});

test("旋回半径は ホイールベース ÷ tan(前輪切れ角)。左右で同じ大きさ", () => {
  // 100 度 ÷ 17.3 = 5.780 度 → 2.705 / tan(5.780°) = 26.73 m
  near(turnRadiusFor(100), 26.73, 0.05, "旋回半径");
  near(turnRadiusFor(-100), turnRadiusFor(100), 1e-9, "左右対称");
  // 深く切れば小さくなる
  assert.ok(turnRadiusFor(300) < turnRadiusFor(100));
});

test("直進なら四輪の理論速度比は全部 1", () => {
  assert.deepEqual(ackermannFactors(0), [1, 1, 1, 1]);
});

test("左へ切れば左が内側(遅い)、前輪は後輪より大きな半径を通る", () => {
  const f = ackermannFactors(100); // 左
  assert.ok(f[WHEEL_RL] < f[WHEEL_RR], "後軸: 左(内)が遅い");
  assert.ok(f[WHEEL_FL] < f[WHEEL_FR], "前軸: 左(内)が遅い");
  assert.ok(f[WHEEL_FL] > f[WHEEL_RL], "前輪は後輪より大きな半径");
  assert.ok(f[WHEEL_FR] > f[WHEEL_RR], "前輪は後輪より大きな半径");
});

test("右へ切れば右が内側になる(左右が入れ替わる)", () => {
  const f = ackermannFactors(-100);
  assert.ok(f[WHEEL_RR] < f[WHEEL_RL], "後軸: 右(内)が遅い");
});

// ---- スリップ → 見え方 ----

test("スリップは基準速度に対する割合で見て、3% で振り切れる", () => {
  near(slipFraction(0.9, 30), 1.0, 1e-9, "3% で +1");
  near(slipFraction(0.45, 30), 0.5, 1e-9, "1.5% で +0.5");
  near(slipFraction(-0.9, 30), -1.0, 1e-9, "引きずりは負");
  near(slipFraction(9, 30), 1.0, 1e-9, "それ以上は振り切れたまま");
});

test("停車中(基準 0)はゼロ割りを避けて 0 を返す", () => {
  assert.equal(slipFraction(0.5, 0), 0);
  assert.equal(slipFraction(0.5, -1), 0);
});

test("直線の矢印の長さはトルクに比例し、前後で同じ物差しを使う(120Nm で最大)", () => {
  const len = (slot, nm) => { const a = wheelArrowOf(slot, nm / FULL_TORQUE_NM); return Math.abs(a.tipY - a.tailY); };
  near(len(WHEEL_FL, 98) / len(WHEEL_RL, 42), 98 / 42, 1e-9, "前後の比");
  near(len(WHEEL_FL, 120), 120, 1e-9, "最大");
  near(len(WHEEL_FL, 300), 120, 1e-9, "振り切れても超えない");
});

test("前向きの力は上(車の前)、後ろ向きの力は下へ伸びる。輪の真横が中央", () => {
  for (const slot of [WHEEL_FL, WHEEL_FR, WHEEL_RL, WHEEL_RR]) {
    const fwd = wheelArrowOf(slot, 0.5), back = wheelArrowOf(slot, -0.5);
    assert.ok(fwd.tipY < fwd.tailY && back.tipY > back.tailY);
    near((fwd.tipY + fwd.tailY) / 2, slot === WHEEL_FL || slot === WHEEL_FR ? -135 : 135, 1e-9, "中央");
  }
  assert.equal(wheelArrowOf(WHEEL_FL, 0.5).x, -wheelArrowOf(WHEEL_FR, 0.5).x);
});

test("8Nm 未満の軸には矢印を出さない", () => {
  assert.equal(wheelArrowOf(WHEEL_FL, 7.9 / FULL_TORQUE_NM), null);
  assert.equal(wheelArrowOf(WHEEL_FL, 0), null);
  assert.ok(wheelArrowOf(WHEEL_FL, 8 / FULL_TORQUE_NM));
  assert.ok(wheelArrowOf(WHEEL_FL, -8 / FULL_TORQUE_NM));
});

const turn = (over = {}) => ({ direction: 1, lateralG: 0.2, working: true, ...over });

test("旋回中は円に替わる。右旋回は時計回り、左旋回は反時計回りで、内輪がオレンジ", () => {
  const right = forceSample({ frontTorqueNm: -29, turn: turn() });
  const left = forceSample({ frontTorqueNm: 40, turn: turn({ direction: -1 }) });
  assert.ok(isTurning(right));
  assert.deepEqual(turnArcsOf(right).map((a) => [a.direction, a.inner]), [[1, false], [1, true]]);
  assert.deepEqual(turnArcsOf(left).map((a) => [a.direction, a.inner]), [[-1, true], [-1, false]]);
});

test("円は横G が大きいほど長い", () => {
  const span = (lateralG) => {
    const [a] = turnArcsOf(forceSample({ turn: turn({ lateralG }) }));
    return Math.abs(a.tipDeg - a.startDeg);
  };
  assert.ok(span(0.25) > span(0.1));
  near(span(0.9), span(0.3), 1e-9, "上限");
});

test("旋回中でもモーターが働いていなければ(惰行)円は出さない", () => {
  assert.equal(turnArcsOf(forceSample({ turn: turn({ working: false }) })), null);
});

test("後退の旋回は、車の回る向きが同じなら内輪が前進と逆になる", () => {
  const back = turnArcsOf(forceSample({ frontRpm: -300, turn: turn() }));
  assert.deepEqual(back.map((a) => a.inner), [true, false]);
});

test("直進と、旋回の判定に届かない緩い舵角では円を出さない", () => {
  assert.equal(turnArcsOf(forceSample({ frontTorqueNm: -98, rearTorqueNm: -42 })), null);
  assert.equal(turnArcsOf(forceSample({ steeringDeg: -280, leftLag: -0.02 })), null);
  assert.equal(turnArcsOf(null), null);
});

test("円は車が回される向き。右旋回なら時計回り、左旋回なら反時計回り", () => {
  const right = turnArcsOf(forceSample({ steeringDeg: -280, leftLag: -0.05 }));
  const left = turnArcsOf(forceSample({ steeringDeg: 280, leftLag: 0.05 }));
  assert.deepEqual(right.map((a) => a.direction), [1, 1]);
  assert.deepEqual(left.map((a) => a.direction), [-1, -1]);
  // 内輪の側だけがオレンジ。並びは左、右
  assert.deepEqual(right.map((a) => a.inner), [false, true]);
  assert.deepEqual(left.map((a) => a.inner), [true, false]);
});

test("円の矢印は左右差が大きいほど長い", () => {
  const span = (lag) => { const [a] = turnArcsOf(forceSample({ steeringDeg: -280, leftLag: lag })); return Math.abs(a.tipDeg - a.startDeg); };
  assert.ok(span(-0.05) > span(-0.035));
});

test("舵角か四輪が欠けていれば null(データ待ちを出す)", () => {
  assert.equal(e4orceStateOf(null), null);
  assert.equal(e4orceStateOf({ hasCan: false, steeringDeg: 0, wheelKmh: [1, 1, 1, 1] }), null);
  assert.equal(e4orceStateOf(sampleOf({ steeringDeg: NaN })), null);
  assert.equal(e4orceStateOf(sampleOf({ wheelKmh: [30, 30, NaN, 30] })), null);
});

test("停車中は配分を計算せず 0 にする(ノイズが巨大なスリップに化けるため)", () => {
  const s = e4orceStateOf(sampleOf({ wheelKmh: [0.2, 0.1, 0.0, 0.3] }));
  assert.deepEqual(s.slipKmh, [0, 0, 0, 0]);
  assert.equal(s.referenceKmh, 0);
});

test("直進で四輪が揃っていれば基準速度はその値、スリップは 0", () => {
  const s = e4orceStateOf(sampleOf({ wheelKmh: [30, 30, 30, 30] }));
  near(s.referenceKmh, 30, 1e-9, "基準速度");
  for (const v of s.slipKmh) near(v, 0, 1e-9, "スリップ");
});

test("前輪だけ速ければ前のスリップが正になる(前が駆動されている)", () => {
  const s = e4orceStateOf(sampleOf({ wheelKmh: [30.3, 30.3, 30, 30] }));
  assert.ok(s.slipKmh[WHEEL_FL] > 0 && s.slipKmh[WHEEL_FR] > 0);
  assert.ok(s.slipKmh[WHEEL_RL] < 0 && s.slipKmh[WHEEL_RR] < 0);
});

test("基準速度は車体速度ではなく四輪から逆算する(車体速度のスケール誤差を持ち込まない)", () => {
  // 車体速度の列(speedKmh)を極端に外しても state は変わらない
  const a = e4orceStateOf(sampleOf({ speedKmh: 30 }));
  const b = e4orceStateOf(sampleOf({ speedKmh: 999 }));
  near(a.referenceKmh, b.referenceKmh, 1e-12, "基準速度は車体速度に依らない");
});

// ---- 重心ポイント ----

test("左旋回では遠心力で右(+x)へ寄り、右旋回では左(-x)へ寄る", () => {
  const base = { turnRadiusM: 20, referenceKmh: 18, accelGRaw: ACCEL_G_CENTER };
  const left = centerOfGravityOffset({ ...base, steeringDegrees: 50 });
  const right = centerOfGravityOffset({ ...base, steeringDegrees: -50 });
  // 5 m/s, R=20m → 25 / (20 × 9.80665) = 0.12747 G → ÷ 0.35 = 0.3642
  near(left.x, 0.3642, 1e-3, "左旋回で +x");
  near(right.x, -0.3642, 1e-3, "右旋回で -x");
  near(left.y, 0, 1e-12, "前後G 中心なら y=0");
});

test("直進(旋回半径なし)や 1km/h 未満では横方向に寄らない", () => {
  const straight = centerOfGravityOffset({
    turnRadiusM: null, referenceKmh: 50, steeringDegrees: 0, accelGRaw: ACCEL_G_CENTER,
  });
  assert.equal(straight.x, 0);
  const crawl = centerOfGravityOffset({
    turnRadiusM: 20, referenceKmh: 0.5, steeringDegrees: 50, accelGRaw: ACCEL_G_CENTER,
  });
  assert.equal(crawl.x, 0);
});

test("加速で後ろ(+y)、減速・制動で前(-y)へ寄る", () => {
  const base = { turnRadiusM: null, referenceKmh: 30, steeringDegrees: 0 };
  const half = CG_FULL_LONGITUDINAL_COUNTS / 2;
  near(centerOfGravityOffset({ ...base, accelGRaw: ACCEL_G_CENTER + half }).y, 0.5, 1e-9, "加速");
  near(centerOfGravityOffset({ ...base, accelGRaw: ACCEL_G_CENTER - half }).y, -0.5, 1e-9, "減速");
});

test("前後G が取れていなければ y は 0(もっともらしい値を置かない)", () => {
  const o = centerOfGravityOffset({
    turnRadiusM: null, referenceKmh: 30, steeringDegrees: 0, accelGRaw: null,
  });
  assert.equal(o.y, 0);
});

test("合成ベクトルの長さは 1.0 に収める(リングの外へ出さない)", () => {
  const o = centerOfGravityOffset({
    turnRadiusM: 5, referenceKmh: 60, steeringDegrees: 200,
    accelGRaw: ACCEL_G_CENTER + CG_FULL_LONGITUDINAL_COUNTS * 3,
  });
  near(Math.hypot(o.x, o.y), 1, 1e-9, "単位円上");
});

test("横G が振り切れる基準は 0.35G", () => {
  assert.equal(CG_FULL_LATERAL_G, 0.35);
});

// ---- 重心の残像 ----

test("残像は記録間隔(33ms)より短い間隔では増えない", () => {
  const trail = new CenterOfGravityTrail();
  const o = { x: 0, y: 0 };
  assert.equal(trail.record(o, 100).length, 1);
  assert.equal(trail.record(o, 110).length, 1);
  assert.equal(trail.record(o, 140).length, 2);
});

test("残像は保持時間(1400ms)より古い点を捨てる", () => {
  const trail = new CenterOfGravityTrail();
  const o = { x: 0, y: 0 };
  for (let ms = 100; ms <= 2000; ms += 50) trail.record(o, ms);
  const last = trail.record(o, 2050);
  assert.ok(last.length > 0);
  assert.ok(last.every((s) => s.timeMs >= 2050 - 1400), "古い点が残っていない");
});

test("残像の濃さは残り寿命。最新が 1.0、保持時間を過ぎたら 0", () => {
  const trail = new CenterOfGravityTrail(1400, 33);
  const s = { offset: { x: 0, y: 0 }, timeMs: 1000 };
  near(trail.freshnessOf(s, 1000), 1, 1e-9, "最新");
  near(trail.freshnessOf(s, 1700), 0.5, 1e-9, "半分");
  assert.equal(trail.freshnessOf(s, 3000), 0);
});

test("再生位置が巻き戻ったら残像を捨てる(シーク・巻き戻しに追従する)", () => {
  const trail = new CenterOfGravityTrail();
  const o = { x: 0, y: 0 };
  for (let ms = 100; ms <= 1000; ms += 50) trail.record(o, ms);
  assert.ok(trail.samples.length > 1);
  const afterRewind = trail.record(o, 200); // 巻き戻し
  assert.equal(afterRewind.length, 1);
});

test("再生位置が 0 以下(動画の先頭より前)では残像を作らない", () => {
  const trail = new CenterOfGravityTrail();
  assert.deepEqual(trail.record({ x: 0, y: 0 }, 0), []);
  assert.deepEqual(trail.record({ x: 0, y: 0 }, -100), []);
});

test("残像は新しいものほど濃く、決めた数を超えない", () => {
  const trail = new CenterOfGravityTrail();
  for (let ms = 100; ms <= 1400; ms += 33) trail.record({ x: 0, y: ms / 1400 }, ms);
  const dots = trailDots(trail, 1400, 12);
  assert.ok(dots.length > 0 && dots.length <= 12, `${dots.length}`);
  assert.ok(dots[dots.length - 1].fresh > dots[0].fresh);
});

// ---- 矢印の元になる力(前後トルクと、内輪のブレーキの推定) ----

const forceSample = (over = {}) => sampleOf({ frontTorqueNm: 0, rearTorqueNm: 0, frontRpm: 600, ...over });

test("加速は 4 本とも前向き、減速は 4 本とも後ろ向き。左右は同じ大きさ", () => {
  const drive = wheelForcesOf(forceSample({ frontTorqueNm: 60, rearTorqueNm: 30 }));
  assert.deepEqual(drive, [0.5, 0.5, 0.25, 0.25]);
  const brake = wheelForcesOf(forceSample({ frontTorqueNm: -60, rearTorqueNm: -30 }));
  assert.deepEqual(brake, [-0.5, -0.5, -0.25, -0.25]);
});

test("前後とも 120Nm で最大になり、それ以上は超えない", () => {
  assert.equal(FULL_TORQUE_NM, 120);
  assert.deepEqual(wheelForcesOf(forceSample({ frontTorqueNm: 300, rearTorqueNm: -300 })), [1, 1, -1, -1]);
});

test("後退の駆動は 4 本とも後ろ向き(所有者が指摘した 2026-12-28 の場面)", () => {
  const f = wheelForcesOf(forceSample({
    frontTorqueNm: -33.5, rearTorqueNm: -11.5, frontRpm: -40.5, steeringDeg: 83, leftLag: 0.2,
  }));
  assert.ok(f.every((v) => v < 0), `${f}`);
  assert.equal(f[WHEEL_FL], f[WHEEL_FR]);
});

test("前後のトルクが揃って取れていなければ力は出さない", () => {
  assert.equal(wheelForcesOf(forceSample({ frontTorqueNm: NaN })), null);
  assert.equal(wheelForcesOf(forceSample({ rearTorqueNm: undefined })), null);
  assert.equal(wheelForcesOf(null), null);
});

test("ふだんの旋回(遅れ 2.5% 以下)では内輪のブレーキとみなさない", () => {
  assert.equal(innerBrakeOf(forceSample({ steeringDeg: -280, leftLag: -0.02 })), 0);
  assert.equal(innerBrakeOf(forceSample({ steeringDeg: -280, leftLag: 0.04 })), 0, "外輪が遅い");
  assert.equal(innerBrakeOf(forceSample({ steeringDeg: -280, leftLag: NaN })), 0, "取れていない");
});

test("右旋回で右輪がはっきり遅れたら、右の 2 本だけ後ろ向きになる", () => {
  const f = wheelForcesOf(forceSample({
    steeringDeg: -280, leftLag: -0.05, frontTorqueNm: 38.5, rearTorqueNm: 24.5,
  }));
  assert.ok(f[WHEEL_FL] > 0 && f[WHEEL_RL] > 0, "外輪は前向きのまま");
  assert.ok(f[WHEEL_FR] < 0 && f[WHEEL_RR] < 0, "内輪は後ろ向き");
});

test("左旋回では左が内輪になる", () => {
  const f = wheelForcesOf(forceSample({ steeringDeg: 280, leftLag: 0.05 }));
  assert.ok(f[WHEEL_FL] < 0 && f[WHEEL_RL] < 0);
  assert.equal(f[WHEEL_FR], 0);
});

test("8km/h 未満・後退・ハンドル角 20 度未満では内輪のブレーキを推定しない", () => {
  const base = { steeringDeg: 280, leftLag: 0.05 };
  assert.ok(innerBrakeOf(forceSample(base)) > 0);
  assert.equal(innerBrakeOf(forceSample({ ...base, wheelKmh: [7, 7, 7, 7] })), 0);
  assert.equal(innerBrakeOf(forceSample({ ...base, frontRpm: -600 })), 0);
  assert.equal(innerBrakeOf(forceSample({ ...base, steeringDeg: 19 })), 0);
});

test("ハンドル角 20 度未満は直進とみなし、4 本とも外輪の色にする", () => {
  const inner = (steeringDeg) => {
    const is = innerWheelPredicate(e4orceStateOf(sampleOf({ steeringDeg })));
    return [WHEEL_FL, WHEEL_FR, WHEEL_RL, WHEEL_RR].map(is);
  };
  assert.deepEqual(inner(19), [false, false, false, false]);
  assert.deepEqual(inner(21), [true, false, true, false]);
  assert.deepEqual(inner(-21), [false, true, false, true]);
});

test("停車中はトルクが残っていても矢印を出さない", () => {
  const f = wheelForcesOf(forceSample({ frontTorqueNm: 90, rearTorqueNm: 40, wheelKmh: [0, 0, 0, 0] }));
  assert.deepEqual(f, [0, 0, 0, 0]);
});
