// 車体カットアウェイ図の上に重ねる「エネルギーの流れ」。
// 端末の `ui/cockpit/EnergyFlow.kt` と `EnergyFlowOverlay.kt` を Canvas 2D へ移植したもの。
//
//   エンジン → 電池(発電)／電池 ⇄ 前輪・後輪(給電と回生)を箱型矢印で流し、
//   発電中はエンジンが黄色く脈打ち、働いている車輪は青い楕円で光り、
//   電池は SOC に応じて 4 区切りが点く。ブレーキ時はテールランプが赤く光る。
//
// **座標はすべて車体画像(820×418)のもの。** 画像を差し替えるときは全部取り直すこと。

/** 車体画像の大きさ。すべての座標はこの中の値。 */
export const IMAGE_WIDTH = 820;
export const IMAGE_HEIGHT = 418;

/** エンジン → 電池(発電。常にこの向き)。 */
export const GENERATOR_PATH = [[236, 196], [396, 196]];
/** 電池 → 前輪。 */
export const FRONT_PATH = [[396, 232], [206, 232], [206, 290]];
/** 電池 → 後輪。 */
export const REAR_PATH = [[548, 232], [628, 232], [628, 290]];

const ENGINE_CENTER = [185, 168];
const ENGINE_GLOW_RADIUS = 62;
/** 車体の見下ろし角度に合わせた前後輪の発光リング(楕円)。 */
const FRONT_WHEEL_RING = { cx: 184, cy: 326, rx: 64, ry: 48, rot: -2 };
const REAR_WHEEL_RING = { cx: 630, cy: 318, rx: 62, ry: 48, rot: -4 };
/** リアコンビネーションランプとハイマウントストップランプ。 */
const BRAKE_TAIL = { cx: 768, cy: 206, r: 52 };
const BRAKE_HIGH_MOUNT = { cx: 724, cy: 94, r: 24 };
/** 画像に描かれた電池を隠す下地と、その上の 4 区切り。 */
const BATTERY_BASE = { x: 396, y: 156, w: 152, h: 96 };
const BATTERY_SEGMENT = { w: 32, h: 84, y: 162, x0: 402, gap: 36 };
/**
 * 電池の下に出す SOC の数値。端末の `EnergyFlowOverlay.kt` と同じ位置・同じ書式。
 * 画像座標なので、描くときは拡大率 `u` を掛ける。
 */
const BATTERY_LABEL = { fontSize: 40, gap: 4, padX: 10, padY: 2, lineHeight: 1.2 };
const BATTERY_LABEL_COLOR = "#E0F2FF";
const BATTERY_LABEL_BG = "rgba(12,12,14,0.8)";

/** 矢印の間隔(画像座標)と、経路の両端で薄くなる長さ。 */
const DOT_GAP = 28;
const EDGE_FADE = 18;

/** トルク(Nm)×回転数(rpm)÷9549 = 出力(kW)。 */
const NM_RPM_PER_KW = 9549;
/** 矢印が最大になる出力(kW)。 */
const FULL_MOTOR_KW = 180;
/** これ未満は流れていない扱い(ノイズで矢印がちらつかないように)。 */
const MIN_FLOW_KW = 1.0;
/**
 * 発電中とみなすエンジン回転数の下限(rpm)。
 * EV バス `191` はエンジン停止中でもゼロ点ノイズで 1rpm 程度になることがあるため、
 * 0 比較ではなく 100rpm 以上を稼働とみなす(アイドリング発電は 1,200rpm 以上)。
 */
export const MIN_GENERATOR_RPM = 100;
/** 発電の矢印が最大になるエンジン回転。発電の最良点(1700〜2300rpm)の上端付近。 */
const FULL_GENERATOR_RPM = 2500;
const SOC_PER_SEGMENT = 25;
const BATTERY_SEGMENT_COUNT = 4;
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

/** 後退時も回転数の絶対値で出力を出す(向きはトルクの符号で決まる)。 */
const axleOf = (torqueNm, rpm) => flowFromKw((torqueNm * Math.abs(rpm)) / NM_RPM_PER_KW);

/**
 * 4 区切りそれぞれの塗り具合(0〜1)。取れなければ null。
 *
 * **切り上げにしない。** 1 区切り 25% を切り上げると SOC 59% が 3 本(=75%)に見え、
 * 残量が最大 25 ポイント多く読めてしまう。しかも e-POWER の SOC は 50〜66% しか
 * 動かないので、走行中ずっと 3 本のまま変わらない(2026-11-29 の所有者指摘)。
 * 区切りの絵は残したまま、**端の 1 本を途中まで塗って** SOC をそのまま映す。
 */
export function batteryFillsOf(socPct) {
  if (!Number.isFinite(socPct)) return null;
  const soc = clamp(socPct, 0, 100);
  const fills = [];
  for (let i = 0; i < BATTERY_SEGMENT_COUNT; i++) {
    fills.push(clamp((soc - i * SOC_PER_SEGMENT) / SOC_PER_SEGMENT, 0, 1));
  }
  return fills;
}

/**
 * 20Hz グリッドの 1 サンプルから、車体図に描く流れを決める。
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

// ---- 経路に沿って矢印を並べる ----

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
 * `timeS` 秒の時点の箱型矢印。強いほど大きく速い。
 * 給電は経路の向きへ、回生は逆向きへ流れる。両端に近いコマは薄くして、湧いて消えるように見せる。
 */
export function flowDots(path, flow, timeS) {
  if (!flow || flow.flow === FLOW_NONE || flow.strength <= 0) return [];
  const len = pathLength(path);
  const speed = 30 + 70 * flow.strength;
  const phase = (((timeS * speed) % DOT_GAP) + DOT_GAP) % DOT_GAP;
  const radius = 3.5 + 5.5 * flow.strength;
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

// ---- 描画 ----

const GENERATOR_DOT = "#FF9F0A";
const GENERATOR_HIGHLIGHT = "#FFE082";
const MOTOR_DOT = "#2997FF";
const MOTOR_HIGHLIGHT = "#A8E4FF";

const rad = (deg) => (deg * Math.PI) / 180;

function ellipsePath(ctx, cx, cy, rx, ry, rotDeg) {
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, rad(rotDeg), 0, Math.PI * 2);
}

/** 発電中はエンジンが黄色く脈打つ。 */
function drawEngineGlow(ctx, u, t) {
  const cx = ENGINE_CENTER[0] * u;
  const cy = ENGINE_CENTER[1] * u;
  const r = ENGINE_GLOW_RADIUS * u;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, "rgba(255,224,102,0.95)");
  g.addColorStop(0.55, "rgba(255,176,0,0.55)");
  g.addColorStop(1, "rgba(255,176,0,0)");
  ctx.save();
  ctx.globalAlpha = 0.75 + 0.2 * Math.sin(t * 6);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** ブレーキ時・強い回生時にテールランプとハイマウントストップランプを赤く光らせる。 */
function drawBrakeLights(ctx, u) {
  const tailX = BRAKE_TAIL.cx * u;
  const tailY = BRAKE_TAIL.cy * u;
  const tailR = BRAKE_TAIL.r * u;
  const tg = ctx.createRadialGradient(tailX, tailY, 0, tailX, tailY, tailR);
  tg.addColorStop(0, "rgba(255,59,48,1)");
  tg.addColorStop(0.35, "rgba(255,30,30,0.85)");
  tg.addColorStop(0.7, "rgba(255,0,0,0.33)");
  tg.addColorStop(1, "rgba(255,0,0,0)");
  ctx.fillStyle = tg;
  ctx.beginPath();
  ctx.arc(tailX, tailY, tailR, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = "#FF6961";
  ellipsePath(ctx, tailX, tailY, 16 * u, 7 * u, 0);
  ctx.fill();
  ctx.restore();

  const hiX = BRAKE_HIGH_MOUNT.cx * u;
  const hiY = BRAKE_HIGH_MOUNT.cy * u;
  const hiR = BRAKE_HIGH_MOUNT.r * u;
  const hg = ctx.createRadialGradient(hiX, hiY, 0, hiX, hiY, hiR);
  hg.addColorStop(0, "rgba(255,59,48,1)");
  hg.addColorStop(0.45, "rgba(255,30,30,0.67)");
  hg.addColorStop(1, "rgba(255,30,30,0)");
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.arc(hiX, hiY, hiR, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.globalAlpha = 0.95;
  ctx.fillStyle = "#FF6961";
  ctx.beginPath();
  ctx.roundRect(hiX - 9 * u, hiY - 3 * u, 18 * u, 6 * u, 3 * u);
  ctx.fill();
  ctx.restore();
}

/** 給電・回生している車輪を青い輪で光らせる。車体の斜め視点に合わせた楕円。 */
function drawWheelRing(ctx, ring, flow, u, t) {
  if (!flow || flow.flow === FLOW_NONE) return;
  const alpha = 0.7 + 0.25 * Math.sin(t * 4);
  const cx = ring.cx * u;
  const cy = ring.cy * u;
  ctx.save();
  ctx.strokeStyle = MOTOR_DOT;
  // 外側の淡い太線でにじみを出し、その上に本体の線を引く
  ctx.globalAlpha = alpha * 0.3;
  ctx.lineWidth = 16 * u;
  ellipsePath(ctx, cx, cy, ring.rx * u, ring.ry * u, ring.rot);
  ctx.stroke();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 7 * u;
  ellipsePath(ctx, cx, cy, ring.rx * u, ring.ry * u, ring.rot);
  ctx.stroke();
  ctx.restore();
}

/**
 * 電池の 4 区切り。不明(null)なら全部グレー(取れない値の約束)。
 *
 * 各区切りは `fills[i]`(0〜1)の分だけ**下から**塗る。色の付き方を全点灯のときと
 * 揃えたいので、グラデーションは区切り全体に張ったまま下側だけを切り出す。
 *
 * 区切りの下には SOC の数値(`xx.x%`)を出す。4 区切りだけでは e-POWER の狭い
 * SOC 域(50〜66%)の違いが読み取れないため。取れないときは**何も出さない**
 * (0% と読めてしまうので)。
 */
function drawBattery(ctx, fills, socPct, u) {
  ctx.fillStyle = "rgba(12,12,14,0.92)";
  ctx.beginPath();
  ctx.roundRect(BATTERY_BASE.x * u, BATTERY_BASE.y * u, BATTERY_BASE.w * u, BATTERY_BASE.h * u, 6 * u);
  ctx.fill();
  for (let i = 0; i < BATTERY_SEGMENT_COUNT; i++) {
    const x = (BATTERY_SEGMENT.x0 + i * BATTERY_SEGMENT.gap) * u;
    const y = BATTERY_SEGMENT.y * u;
    const w = BATTERY_SEGMENT.w * u;
    const h = BATTERY_SEGMENT.h * u;
    const r = 4 * u;

    // 下地(未点灯、または取れていないときのグレー)
    ctx.fillStyle = fills === null ? "rgba(110,110,110,0.45)" : "rgba(255,255,255,0.10)";
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();

    const f = fills === null ? 0 : fills[i];
    if (f > 0) {
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, "#A8E4FF");
      g.addColorStop(0.5, "#2997FF");
      g.addColorStop(1, "#0A3A66");
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.clip();
      ctx.fillStyle = g;
      ctx.fillRect(x, y + h * (1 - f), w, h * f);
      ctx.restore();
    }

    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 1.5 * u;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.stroke();
  }

  drawBatteryLabel(ctx, socPct, u);
}

/** 電池の真下に `xx.x%` を中央寄せで出す。取れないときは出さない。 */
function drawBatteryLabel(ctx, socPct, u) {
  if (!Number.isFinite(socPct)) return;
  const text = `${clamp(socPct, 0, 100).toFixed(1)}%`;
  const fontSize = BATTERY_LABEL.fontSize * u;
  ctx.save();
  ctx.font = `700 ${fontSize}px system-ui, -apple-system, "Helvetica Neue", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  const textW = ctx.measureText(text).width;
  const textH = fontSize * BATTERY_LABEL.lineHeight;
  const cx = (BATTERY_BASE.x + BATTERY_BASE.w / 2) * u;
  const top = (BATTERY_BASE.y + BATTERY_BASE.h + BATTERY_LABEL.gap) * u;
  const padX = BATTERY_LABEL.padX * u;
  const padY = BATTERY_LABEL.padY * u;
  ctx.fillStyle = BATTERY_LABEL_BG;
  ctx.beginPath();
  ctx.roundRect(cx - textW / 2 - padX, top - padY, textW + padX * 2, textH + padY * 2, 8 * u);
  ctx.fill();
  ctx.fillStyle = BATTERY_LABEL_COLOR;
  ctx.fillText(text, cx, top);
  ctx.restore();
}

/**
 * 純正エネルギーモニター風の箱型矢印。進行方向へ回転させ、
 * 外側のグロー＋進行方向グラデーション＋ハイライト縁取りで立体感を出す。
 */
function drawArrows(ctx, path, flow, color, highlight, u, t) {
  for (const dot of flowDots(path, flow, t)) {
    const cx = dot.x * u;
    const cy = dot.y * u;
    const strength = clamp((dot.radius - 3.5) / 5.5, 0, 1);
    const halfLen = (8.5 + 3.5 * strength) * u;
    const halfThick = (5.5 + 2.8 * strength) * u;
    const tipLen = halfLen * 0.58;
    const notch = halfLen * 0.3;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad(dot.angleDeg));
    ctx.beginPath();
    ctx.moveTo(-halfLen, -halfThick);
    ctx.lineTo(halfLen - tipLen, -halfThick);
    ctx.lineTo(halfLen, 0);
    ctx.lineTo(halfLen - tipLen, halfThick);
    ctx.lineTo(-halfLen, halfThick);
    ctx.lineTo(-halfLen + notch, 0);
    ctx.closePath();

    // 外側のにじみ
    ctx.globalAlpha = dot.alpha * 0.28;
    ctx.strokeStyle = color;
    ctx.lineWidth = 6 * u;
    ctx.lineJoin = "round";
    ctx.stroke();
    // 本体(後ろが濃く、先端が明るい)
    const g = ctx.createLinearGradient(-halfLen, 0, halfLen, 0);
    g.addColorStop(0, color);
    g.addColorStop(1, highlight);
    ctx.globalAlpha = dot.alpha;
    ctx.fillStyle = g;
    ctx.fill();
    // 輪郭のハイライト
    ctx.globalAlpha = dot.alpha * 0.32;
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1.1 * u;
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * 車体図の上に 1 コマ描く。`width` は車体画像の表示幅(px)で、
 * 高さは 820:418 の比で決まる。`tMs` は再生位置(ミリ秒)。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {object|null} state `energyFlowStateOf` の戻り値
 * @param {number} tMs
 */
export function drawEnergyFlow(ctx, width, state, tMs) {
  const u = width / IMAGE_WIDTH;
  ctx.clearRect(0, 0, width, IMAGE_HEIGHT * u);
  if (!state) return;
  const t = tMs / 1000;
  if (state.generating) drawEngineGlow(ctx, u, t);
  if (state.brakeLight) drawBrakeLights(ctx, u);
  drawWheelRing(ctx, FRONT_WHEEL_RING, state.front, u, t);
  drawWheelRing(ctx, REAR_WHEEL_RING, state.rear, u, t);
  drawBattery(ctx, state.batteryFills, state.socPct, u);
  if (state.generating) {
    drawArrows(ctx, GENERATOR_PATH, { flow: FLOW_DRIVE, strength: state.generatorStrength },
      GENERATOR_DOT, GENERATOR_HIGHLIGHT, u, t);
  }
  if (state.front) drawArrows(ctx, FRONT_PATH, state.front, MOTOR_DOT, MOTOR_HIGHLIGHT, u, t);
  if (state.rear) drawArrows(ctx, REAR_PATH, state.rear, MOTOR_DOT, MOTOR_HIGHLIGHT, u, t);
}
