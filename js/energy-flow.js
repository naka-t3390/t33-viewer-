// 車の中の「エネルギーの流れ」。端末の `ui/cockpit/EnergyFlow.kt` と同じ判定を使う。
//
//   エンジン → 電池(発電)／電池 ⇄ 前後モーター(給電と回生)を、線の上を流れる粒で示す。
//
// ここは**計算だけ**を持ち、描くのは `skeleton-car.js`。
// 座標は真上から見た車のもの(単位 cm、中心が原点、x が右、y が下=後ろ)。

/** エンジン → 電池(発電。常にこの向き)。 */
export const GENERATOR_PATH = [[34, -115], [34, -86], [22, -74], [22, -48]];
/** 電池 → 前モーター。 */
export const FRONT_PATH = [[-22, -48], [-22, -74], [-34, -86], [-34, -120]];
/** 電池 → 後モーター。 */
export const REAR_PATH = [[0, 59], [0, 117]];

/** 粒の間隔(cm)と、経路の両端で薄くなる長さ。 */
const DOT_GAP = 15;
const EDGE_FADE = 10;

/** トルク(Nm)×回転数(rpm)÷9549 = 出力(kW)。 */
const NM_RPM_PER_KW = 9549;
/** 流れが最も強い扱いになる出力(kW)。 */
const FULL_MOTOR_KW = 180;
/**
 * これ未満は流れていない扱い。端末の `EnergyFlow.kt` の MIN_MOTOR_FLOW_KW と同じ値にする。
 * 巡航中の後輪は 0.4kW 前後だけ駆動していて、車のメーターは前後とも給電を示す。
 * 以前の 1kW では、その間の後輪が消えていた(2026-12-29 の3走行)。
 */
const MIN_FLOW_KW = 0.05;
/**
 * 発電中とみなすエンジン回転数の下限(rpm)。
 * EV バス `191` はエンジン停止中でもゼロ点ノイズで 1rpm 程度になることがあるため、
 * 0 比較ではなく 100rpm 以上を稼働とみなす(アイドリング発電は 1,200rpm 以上)。
 */
export const MIN_GENERATOR_RPM = 100;
/** 発電の流れが最も強くなるエンジン回転。発電の最良点(1700〜2300rpm)の上端付近。 */
const FULL_GENERATOR_RPM = 2500;
const BATTERY_SEGMENT_COUNT = 6;
/** これ以上の回生でテールランプを点ける(ブレーキを踏んでいなくても減速は見せる)。 */
const STRONG_REGEN = 0.15;

/** モーター 1 基の電気の流れ。 */
export const FLOW_NONE = "none";
export const FLOW_DRIVE = "drive"; // 電池 → 車輪
export const FLOW_REGEN = "regen"; // 車輪 → 電池

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** 出力(kW)の符号で向きを決める。正=モーターが電気を使う=給電、負=回生。 */
export function flowFromKw(kw) {
  if (!Number.isFinite(kw) || Math.abs(kw) < MIN_FLOW_KW) return { flow: FLOW_NONE, strength: 0 };
  return {
    flow: kw > 0 ? FLOW_DRIVE : FLOW_REGEN,
    strength: Math.min(1, Math.abs(kw) / FULL_MOTOR_KW),
  };
}

/**
 * トルクと回転の積がそのまま出力になる。後退の駆動は両方とも負なので、出力は正になる
 * (2026-12-28 の実測)。回転の絶対値を取ると、後退の駆動が回生に見えてしまう。
 */
const axleOf = (torqueNm, rpm) => flowFromKw((torqueNm * rpm) / NM_RPM_PER_KW);

/**
 * 電池の 6 段それぞれの塗り具合(0〜1)。取れなければ null。
 *
 * **切り上げにしない。** e-POWER の SOC は 50〜66% しか動かないので、段単位で点けると
 * 実際より多く見え、走行中もまったく変わらない(2026-11-29 の所有者指摘)。
 * **端の 1 段を途中まで塗って** SOC をそのまま映す。
 */
export function batteryFillsOf(socPct) {
  if (!Number.isFinite(socPct)) return null;
  const soc = clamp(socPct, 0, 100);
  const fills = [];
  for (let i = 0; i < BATTERY_SEGMENT_COUNT; i++) {
    fills.push(clamp((soc * BATTERY_SEGMENT_COUNT) / 100 - i, 0, 1));
  }
  return fills;
}

/**
 * 20Hz グリッドの 1 サンプルから、車の図に描く流れを決める。
 *
 * `sample` が null(CAN なし)でも**状態は返す**。流れは出さず電池はグレーになり、
 * 「取れていない」ことがそのまま絵に出る(端末と同じ約束)。
 */
export function energyFlowStateOf(sample) {
  const has = sample != null && sample.hasCan === true;
  const s = sample || {};
  if (!has) {
    return {
      generating: false, generatorStrength: 0, batteryFills: null, socPct: null,
      front: null, rear: null, brakeLight: false,
    };
  }
  const front = axleOf(s.frontTorqueNm || 0, s.frontRpm || 0);
  const rear = axleOf(s.rearTorqueNm || 0, s.rearRpm || 0);
  const rpm = Number.isFinite(s.engineRpm) ? s.engineRpm : 0;
  const generating = rpm >= MIN_GENERATOR_RPM;
  const strongRegen =
    (front.flow === FLOW_REGEN && front.strength >= STRONG_REGEN) ||
    (rear.flow === FLOW_REGEN && rear.strength >= STRONG_REGEN);
  return {
    generating,
    generatorStrength: generating ? clamp(rpm / FULL_GENERATOR_RPM, 0, 1) : 0,
    batteryFills: batteryFillsOf(s.socPct),
    socPct: Number.isFinite(s.socPct) ? s.socPct : null,
    front,
    rear,
    brakeLight: (Number.isFinite(s.brakeRaw) && s.brakeRaw > 0) || strongRegen,
  };
}

// ---- 経路に沿って粒を並べる ----

const pathLength = (path) => {
  let len = 0;
  for (let i = 1; i < path.length; i++) {
    len += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  }
  return len;
};

/** 経路の始点から `distance` 進んだ点と、そこでの進行方向(度)。 */
function pointAndAngleAt(path, distance) {
  let d = distance;
  let lastAngle = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1];
    const [bx, by] = path[i];
    const seg = Math.hypot(bx - ax, by - ay);
    const angle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
    lastAngle = angle;
    if (d <= seg) {
      const r = seg === 0 ? 0 : d / seg;
      return { x: ax + (bx - ax) * r, y: ay + (by - ay) * r, angle };
    }
    d -= seg;
  }
  const last = path[path.length - 1];
  return { x: last[0], y: last[1], angle: lastAngle };
}

/**
 * `timeS` 秒の時点の粒。強いほど大きく速い。
 * 給電は経路の向きへ、回生は逆向きへ流れる。両端に近い粒は薄くして、湧いて消えるように見せる。
 */
export function flowDots(path, flow, timeS) {
  if (!flow || flow.flow === FLOW_NONE || flow.strength <= 0) return [];
  const len = pathLength(path);
  const speed = 16 + 40 * flow.strength;
  const phase = (((timeS * speed) % DOT_GAP) + DOT_GAP) % DOT_GAP;
  const radius = 1.6 + 1.2 * flow.strength;
  const dots = [];
  for (let d = phase; d < len; d += DOT_GAP) {
    const along = flow.flow === FLOW_DRIVE ? d : len - d;
    const p = pointAndAngleAt(path, along);
    const angle = flow.flow === FLOW_DRIVE ? p.angle : p.angle + 180;
    const edge = Math.min(along, len - along);
    dots.push({ x: p.x, y: p.y, radius, alpha: Math.min(1, edge / EDGE_FADE + 0.15), angleDeg: angle });
  }
  return dots;
}
