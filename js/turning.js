// 旋回中かどうかの判定。矢印を直線(直進)と円(旋回)で出し分けるために使う。
//
// 舵角だけでは高速のカーブ(数度しか切らない)を拾えず、横G だけでは低速で大きく切った
// 場面を拾えない。どちらかが大きければ旋回とみなす。**入りより戻りの境目を低く**して、
// 境目の近くで直線と円が細かく入れ替わらないようにする。
//
// シークしても同じ絵になるよう、走行全体を先に 1 回だけ計算しておく。

const YAW_CENTER = 32000;
/** ヨーレート 1 カウントあたりの角速度(rad/s)。0.0003026km/h ÷ 3.6 ÷ トレッド 1.590m。 */
const RAD_S_PER_COUNT = 0.0003026 / 3.6 / 1.59;
const GRAVITY_MS2 = 9.80665;
/** 揺れをならす長さ(秒)。 */
const WINDOW_SEC = 0.5;

const START = { steeringDeg: 45, lateralG: 0.1, kmh: 3 };
const KEEP = { steeringDeg: 30, lateralG: 0.06, kmh: 1 };
/** これ以上のトルクが直前にあれば、モーターが働いているとみなす(Nm)。直線の矢印と同じ境目。 */
const WORKING_TORQUE_NM = 8;

const over = (limit, kmh, steeringDeg, lateralG) =>
  kmh >= limit.kmh && (Math.abs(steeringDeg) >= limit.steeringDeg || Math.abs(lateralG) >= limit.lateralG);

/**
 * 走行全体の旋回の状態を求める。
 *
 * `direction` は車が回る向き(+1 が時計回り=右旋回、-1 が左旋回、0 は旋回していない)。
 * `lateralG` は横G の大きさ、`working` は前後どちらかのモーターかブレーキが働いているか。
 * e-4ORCE はブレーキも含めて制御するので、モーターが 0 でもペダルを踏んでいれば惰行ではない。
 * 舵角・ヨーレート・四輪のどれかが欠けている行は、旋回とみなさない。
 */
export function turningOf({ data, rows, colCount, hz }, C) {
  const direction = new Int8Array(rows);
  const lateralG = new Float32Array(rows);
  const working = new Uint8Array(rows);
  const span = Math.round(WINDOW_SEC * hz);
  let turning = false;
  let lastWork = -Infinity; // 最後にモーターかブレーキが働いていた行
  let yaw = 0; // ならした角速度(rad/s、左回りが正)
  for (let row = 0; row < rows; row++) {
    const at = (col) => data[row * colCount + col];
    if (
      Math.abs(at(C.frontTorqueNm)) >= WORKING_TORQUE_NM
      || Math.abs(at(C.rearTorqueNm)) >= WORKING_TORQUE_NM
      || at(C.brakeRaw) > 0
    ) {
      lastWork = row;
    }
    const steeringDeg = at(C.steeringDeg);
    const raw = (at(C.yawRaw) - YAW_CENTER) * RAD_S_PER_COUNT;
    const kmh = (at(C.wheelFL) + at(C.wheelFR) + at(C.wheelRL) + at(C.wheelRR)) / 4;
    if (!Number.isFinite(raw + steeringDeg + kmh)) {
      turning = false;
      yaw = 0;
      continue;
    }
    yaw += (raw - yaw) * (2 / (span + 1));
    const g = (kmh / 3.6) * yaw / GRAVITY_MS2;
    turning = over(turning ? KEEP : START, kmh, steeringDeg, g);
    if (!turning) continue;
    direction[row] = yaw > 0 ? -1 : 1;
    lateralG[row] = Math.abs(g);
    working[row] = row - lastWork < span ? 1 : 0;
  }
  return { direction, lateralG, working };
}

/** 1 行ぶんの旋回の状態。旋回していなければ null。 */
export function turnAt(turning, row) {
  const direction = turning.direction[row];
  if (!direction) return null;
  return { direction, lateralG: turning.lateralG[row], working: turning.working[row] === 1 };
}
