// e-4ORCE の計算。車輪速から四輪それぞれの働きと、荷重のかかる向きを出す。
//
//  - 四輪の弧: 前後モーターのトルクと、内輪のブレーキの推定から出した力を、
//    車を囲む円に沿って力の向きへ伸びる矢印にする。**内輪がオレンジ、外輪が青**
//  - 荷重の点(赤)と残像: 旋回横G と前後G から荷重のかかる方向を出す
//
// ここは**計算だけ**を持ち、描くのは `skeleton-car.js`。
// 角度は端末(Compose)と同じ流儀で **3 時方向が 0 度・時計回り**、y は下向きが正。

/** 車両の寸法(端末の VehicleGeometry と同じ)。 */
export const WHEELBASE_M = 2.705;
export const TRACK_M = 1.590;
/** ステアリングギア比(ハンドル角 : 前輪切れ角)。2026-08-15 の実測。 */
export const STEERING_GEAR_RATIO = 17.3;

/** これ未満の速度では比が意味を持たない(ノイズが巨大なスリップに化ける)。 */
const MIN_MEANINGFUL_KMH = 1.0;
/** これ未満のハンドル角は直進として扱う。 */
const STRAIGHT_STEERING_DEG = 3.0;

/** 車輪の並び。 */
export const WHEEL_FL = 0;
export const WHEEL_FR = 1;
export const WHEEL_RL = 2;
export const WHEEL_RR = 3;

/** 矢印が最大になる軸トルク(Nm)。2026-12-28 の 3 走行で上位約 2% の大きさ。 */
export const FRONT_FULL_TORQUE_NM = 110;
export const REAR_FULL_TORQUE_NM = 70;
/** これ未満のハンドル角では、内輪・外輪を分けない(矢印は 4 本とも青)。 */
const TURNING_STEERING_DEG = 20;
/** これ未満の速度では、内輪のブレーキを推定しない。 */
const INNER_BRAKE_MIN_KMH = 8;
/** 内輪の遅れがこの割合を超えたらブレーキとみなす。ふだんの旋回の揺れはこの内側に収まる。 */
const INNER_LAG_START = 0.025;
/** 内輪の遅れがこの割合で、ブレーキの矢印が最大になる。 */
const INNER_LAG_FULL = 0.05;

/** 塗りが振り切れるスリップ量(基準速度に対する割合)。3% で「はっきり効いている」。 */
export const SLIP_FULL_SCALE = 0.03;

/** これ未満は「効いていない」とみなして何も描かない。 */
export const ARC_NEUTRAL_THRESHOLD = 0.15;
const ARC_MIN_THICKNESS = 0.045;
const ARC_MAX_THICKNESS = 0.11;
/** 弧の角度。最大でも隣の輪の弧とも、円を横切る車体とも重ならない長さにしてある。 */
const ARC_MIN_DEG = 22;
const ARC_MAX_DEG = 44;
/** 車の真横(180 度)から、弧の中心までの角度。 */
const ARC_CENTER_FROM_SIDE_DEG = 34;
/** 矢じりの長さ(度)。太さ(円の半径に対する割合)に掛ける。 */
const HEAD_DEG_PER_THICKNESS = 85;

/** 前後G の中心(未校正)。 */
export const ACCEL_G_CENTER = 31959;
/** 重心ポイントが最大振れ幅に達する横G(G)。 */
export const CG_FULL_LATERAL_G = 0.35;
/** 重心ポイントが最大振れ幅に達する前後G生値差(カウント)。 */
export const CG_FULL_LONGITUDINAL_COUNTS = 3500;
/** 重力加速度(m/s^2)。 */
const GRAVITY_MS2 = 9.80665;

/** 重心軌跡を残す時間(ミリ秒)。古い点ほど薄く・小さくなり、この時間で完全に消える。 */
export const CG_TRAIL_DURATION_MS = 1400;
/** 軌跡を記録する最小間隔(ミリ秒)。約 30Hz で滑らかに残す。 */
const CG_TRAIL_SAMPLE_INTERVAL_MS = 33;

const rad = (deg) => (deg * Math.PI) / 180;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** ハンドル角から旋回半径(m)を求める。直進なら null。 */
export function turnRadiusFor(steeringDegrees) {
  if (Math.abs(steeringDegrees) < STRAIGHT_STEERING_DEG) return null;
  const roadWheelDeg = steeringDegrees / STEERING_GEAR_RATIO;
  return WHEELBASE_M / Math.tan(rad(Math.abs(roadWheelDeg)));
}

/**
 * 車両中心の速度を 1 としたときの各輪の速度比。並びは FL/FR/RL/RR。
 *
 * 旋回中に外輪が内輪より速いこと、前輪が後輪より大きな半径を通ることは幾何で決まる。
 */
export function ackermannFactors(steeringDegrees) {
  const radius = turnRadiusFor(steeringDegrees);
  if (radius === null) return [1, 1, 1, 1];
  const half = TRACK_M / 2;
  const l = WHEELBASE_M;
  // 左へ切っていれば左が内側。
  const leftRadius = steeringDegrees > 0 ? radius - half : radius + half;
  const rightRadius = steeringDegrees > 0 ? radius + half : radius - half;
  return [
    Math.hypot(leftRadius, l) / radius,
    Math.hypot(rightRadius, l) / radius,
    leftRadius / radius,
    rightRadius / radius,
  ];
}

/** スリップ量を -1〜+1 の塗り具合に直す。正が駆動、負が引きずり。 */
export function slipFraction(slipKmh, referenceKmh) {
  if (!(referenceKmh > 0)) return 0;
  return clamp(slipKmh / referenceKmh / SLIP_FULL_SCALE, -1, 1);
}

/** 円の上での、四輪の弧の中心(度)。車の前は真上(270 度)。 */
export function wheelRingAngleDeg(slot) {
  const d = ARC_CENTER_FROM_SIDE_DEG;
  if (slot === WHEEL_FL) return 180 + d;
  if (slot === WHEEL_FR) return 360 - d;
  if (slot === WHEEL_RL) return 180 - d;
  return d;
}

/** リング上で「車の前方」がどちら回りかの符号。左右で逆になるのはリングが円だから。 */
export const ringForwardSign = (slot) => (slot === WHEEL_FL || slot === WHEEL_RL ? 1 : -1);

/** 力の大きさ(0〜1)を弧の長さ(度)に直す。効いていなければ 0。 */
export const wheelArcSpanDeg = (magnitude) =>
  magnitude < ARC_NEUTRAL_THRESHOLD
    ? 0
    : ARC_MIN_DEG + (ARC_MAX_DEG - ARC_MIN_DEG) * Math.min(1, magnitude);

/** 力の大きさを弧の太さ(リング半径に対する割合)に直す。効いていなければ 0。 */
export const arcThicknessRatio = (magnitude) =>
  magnitude < ARC_NEUTRAL_THRESHOLD
    ? 0
    : ARC_MIN_THICKNESS + (ARC_MAX_THICKNESS - ARC_MIN_THICKNESS) * Math.min(1, magnitude);

/**
 * その輪の矢印の形。`fraction` は -1〜+1 で、正が前向き、負が後ろ向き。
 * 効いていなければ null。胴は `startDeg` → `endDeg`、矢じりの先は `tipDeg`。
 */
export function wheelArcOf(slot, fraction) {
  const magnitude = Math.abs(fraction);
  const span = wheelArcSpanDeg(magnitude);
  if (span === 0) return null;
  const thickness = arcThicknessRatio(magnitude);
  const direction = ringForwardSign(slot) * (fraction >= 0 ? 1 : -1);
  const head = thickness * HEAD_DEG_PER_THICKNESS;
  const startDeg = wheelRingAngleDeg(slot) - (direction * span) / 2;
  const tipDeg = startDeg + direction * span;
  return { startDeg, endDeg: tipDeg - direction * head, tipDeg, direction, thickness };
}

/**
 * 20Hz グリッドのサンプルから俯瞰図の状態を作る。
 *
 * 四輪と舵角が揃っていなければ null(「CAN データ待ち」を出す)。停車中は配分 0 の
 * 状態を返す(端末と同じ。0km/h では比が意味を持たず、ノイズが巨大なスリップに化ける)。
 *
 * 基準速度は車体速度の信号ではなく**四輪から逆算する**。車体速度のスケール誤差が
 * 結果に効かず、見たい「配分」だけが残る。
 */
export function e4orceStateOf(sample) {
  if (!sample || !sample.hasCan) return null;
  const steering = sample.steeringDeg;
  if (!Number.isFinite(steering)) return null;
  const w = sample.wheelKmh;
  if (!w || w.length < 4 || w.some((v) => !Number.isFinite(v))) return null;

  const radius = turnRadiusFor(steering);
  const accelGRaw = Number.isFinite(sample.accelGRaw) ? sample.accelGRaw : null;
  const roadWheelDegrees = steering / STEERING_GEAR_RATIO;

  if (Math.max(...w) < MIN_MEANINGFUL_KMH) {
    return {
      wheelSpeedsKmh: w,
      slipKmh: [0, 0, 0, 0],
      referenceKmh: 0,
      steeringDegrees: steering,
      roadWheelDegrees,
      turnRadiusM: radius,
      accelGRaw,
    };
  }

  const factors = ackermannFactors(steering);
  // 「どの輪も理論どおり」に最も近い中心速度。ここからのずれがスリップになる。
  const reference =
    (w[0] / factors[0] + w[1] / factors[1] + w[2] / factors[2] + w[3] / factors[3]) / 4;
  const slip = w.map((v, i) => v - factors[i] * reference);

  return {
    wheelSpeedsKmh: w,
    slipKmh: slip,
    referenceKmh: reference,
    steeringDegrees: steering,
    roadWheelDegrees,
    turnRadiusM: radius,
    accelGRaw,
  };
}

/**
 * 車両の重心(荷重移動)の正規化オフセット。
 *
 * - `x`: 右が正、左が負。左旋回(`steeringDegrees > 0`)では遠心力で右(+x)へ寄る
 * - `y`: 後ろ(画面下)が正、前(画面上)が負。加速で後ろ、減速・制動で前へ寄る
 * - 合成ベクトルの長さは最大 1.0(単位円内)に収める
 */
export function centerOfGravityOffset(state) {
  const radiusM = state.turnRadiusM;
  let rawX = 0;
  if (radiusM !== null && radiusM !== undefined && radiusM > 0 && state.referenceKmh >= 1.0) {
    const speedMs = state.referenceKmh / 3.6;
    const lateralG = (speedMs * speedMs) / (radiusM * GRAVITY_MS2);
    // 左旋回(steeringDegrees > 0)で遠心力は右(+x)向き
    const sign = state.steeringDegrees > 0 ? 1 : -1;
    rawX = (sign * lateralG) / CG_FULL_LATERAL_G;
  }
  const rawY =
    state.accelGRaw === null || state.accelGRaw === undefined
      ? 0
      : (state.accelGRaw - ACCEL_G_CENTER) / CG_FULL_LONGITUDINAL_COUNTS;

  const norm = Math.hypot(rawX, rawY);
  return norm > 1 ? { x: rawX / norm, y: rawY / norm } : { x: rawX, y: rawY };
}

/**
 * 重心の軌跡を時間付きで保持するバッファ。
 *
 * 端末は実時間で記録するが、ビューアは**再生位置の時刻**で記録する。そうすると
 * 早送り・巻き戻し・シークでも軌跡が正しく付いていく(時刻が巻き戻ったら捨てる)。
 */
export class CenterOfGravityTrail {
  constructor(durationMs = CG_TRAIL_DURATION_MS, sampleIntervalMs = CG_TRAIL_SAMPLE_INTERVAL_MS) {
    this.durationMs = durationMs;
    this.sampleIntervalMs = sampleIntervalMs;
    this.samples = [];
  }

  record(offset, nowMs) {
    if (nowMs <= 0) return [];
    const s = this.samples;
    if (s.length > 0 && nowMs < s[s.length - 1].timeMs) s.length = 0;
    const cutoff = nowMs - this.durationMs;
    let drop = 0;
    while (drop < s.length && s[drop].timeMs < cutoff) drop++;
    if (drop > 0) s.splice(0, drop);
    if (s.length === 0 || nowMs - s[s.length - 1].timeMs >= this.sampleIntervalMs) {
      s.push({ offset, timeMs: nowMs });
    }
    return s;
  }

  /** 残り寿命の割合(1.0 = 最新, 0.0 = 消滅)。 */
  freshnessOf(sample, nowMs) {
    return clamp(1 - (nowMs - sample.timeMs) / this.durationMs, 0, 1);
  }
}

/** 残像として描く点を、古い順に最大 `max` 個まで間引いて返す。 */
export function trailDots(trail, nowMs, max) {
  const s = trail.samples;
  const step = Math.max(1, Math.ceil(s.length / max));
  const dots = [];
  for (let i = s.length - 1; i >= 0 && dots.length < max; i -= step) {
    dots.push({ x: s[i].offset.x, y: s[i].offset.y, fresh: trail.freshnessOf(s[i], nowMs) });
  }
  return dots.reverse();
}

/**
 * 内輪にかかっているとみなすブレーキの強さ(0〜1)。
 *
 * 各輪のブレーキ力は CAN から直接取れないので、車の回る速さに対する内輪の遅れ
 * (`leftLag`)から**推定**する。弱いブレーキは誤差と見分けられず、0 になる。
 */
export function innerBrakeOf(sample) {
  const { steeringDeg, leftLag, frontRpm, wheelKmh } = sample;
  if (!(Math.abs(steeringDeg) >= TURNING_STEERING_DEG) || !Number.isFinite(leftLag)) return 0;
  if (frontRpm < 0) return 0; // 後退中は旋回とヨーレートの関係が逆になる
  const kmh = wheelKmh.reduce((sum, v) => sum + v, 0) / wheelKmh.length;
  if (!(kmh >= INNER_BRAKE_MIN_KMH)) return 0;
  const lag = steeringDeg > 0 ? leftLag : -leftLag;
  return clamp((lag - INNER_LAG_START) / (INNER_LAG_FULL - INNER_LAG_START), 0, 1);
}

/**
 * 四輪それぞれが車を押す力(-1〜+1)。正が前向き、負が後ろ向き。並びは FL/FR/RL/RR。
 *
 * 向きと大きさは前後モーターのトルクで決まり、左右は同じになる。内輪にブレーキが
 * かかっているときだけ、内側の 2 輪に後ろ向きの力を足す。トルクの符号は**車に対する
 * 力の向き**なので、後退の駆動(トルクが負)はそのまま後ろ向きになる。
 * 前後のトルクが揃って取れていなければ null(もっともらしい矢印を描かない)。
 */
export function wheelForcesOf(sample) {
  if (!sample || !sample.hasCan) return null;
  const { frontTorqueNm, rearTorqueNm } = sample;
  if (!Number.isFinite(frontTorqueNm) || !Number.isFinite(rearTorqueNm)) return null;
  // ブレーキで止まっている間もトルクは残ることがある。動いていなければ矢印は出さない。
  if (!(Math.max(...sample.wheelKmh) >= MIN_MEANINGFUL_KMH)) return [0, 0, 0, 0];
  const front = clamp(frontTorqueNm / FRONT_FULL_TORQUE_NM, -1, 1);
  const rear = clamp(rearTorqueNm / REAR_FULL_TORQUE_NM, -1, 1);
  const brake = innerBrakeOf(sample);
  const leftIsInner = sample.steeringDeg > 0;
  return [front, front, rear, rear].map((force, slot) => {
    const onLeft = slot === WHEEL_FL || slot === WHEEL_RL;
    return onLeft === leftIsInner ? clamp(force - brake, -1, 1) : force;
  });
}

/** その輪が旋回の内側かどうか。ほぼ直進ならどれも内側ではない。 */
export function innerWheelPredicate(state) {
  if (Math.abs(state.steeringDegrees) < TURNING_STEERING_DEG) return () => false;
  const leftIsInner = state.steeringDegrees > 0;
  return (slot) => (slot === WHEEL_FL || slot === WHEEL_RL) === leftIsInner;
}

/** `#RRGGBB` にアルファを足して rgba 文字列にする。 */
