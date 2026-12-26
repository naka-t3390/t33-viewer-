import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flowFromKw, batteryFillsOf, energyFlowStateOf, flowDots,
  FLOW_NONE, FLOW_DRIVE, FLOW_REGEN,
  GENERATOR_PATH, FRONT_PATH, MIN_GENERATOR_RPM,
} from "../js/energy-flow.js";

const near = (actual, expected, tol = 1e-6, label = "") =>
  assert.ok(Math.abs(actual - expected) <= tol, `${label} expected ≒${expected}, got ${actual}`);

/** 20Hz グリッドの 1 サンプル相当。未取得は NaN。 */
const sampleOf = (over = {}) => ({
  hasCan: true,
  frontTorqueNm: 0, rearTorqueNm: 0, frontRpm: 0, rearRpm: 0,
  engineRpm: 0, socPct: NaN, brakeRaw: NaN,
  ...over,
});

// ---- 流れの向きと強さ ----

test("出力が小さいうちは流れていない扱い(ノイズで矢印がちらつかない)", () => {
  assert.equal(flowFromKw(0.9).flow, FLOW_NONE);
  assert.equal(flowFromKw(-0.9).flow, FLOW_NONE);
  assert.equal(flowFromKw(NaN).flow, FLOW_NONE);
  assert.equal(flowFromKw(1.1).flow, FLOW_DRIVE);
});

test("正が給電(電池→車輪)、負が回生(車輪→電池)", () => {
  assert.equal(flowFromKw(90).flow, FLOW_DRIVE);
  assert.equal(flowFromKw(-90).flow, FLOW_REGEN);
  near(flowFromKw(-90).strength, 0.5, 1e-9, "90kW は半分");
  assert.equal(flowFromKw(200).strength, 1, "180kW で振り切れたまま");
});

test("電池は SOC に比例して塗る。取れなければ null", () => {
  assert.equal(batteryFillsOf(NaN), null);
  assert.deepEqual(batteryFillsOf(0), [0, 0, 0, 0]);
  assert.deepEqual(batteryFillsOf(25), [1, 0, 0, 0], "ちょうど 1 本分");
  assert.deepEqual(batteryFillsOf(50), [1, 1, 0, 0]);
  assert.deepEqual(batteryFillsOf(100), [1, 1, 1, 1]);
  assert.deepEqual(batteryFillsOf(120), [1, 1, 1, 1], "上でクランプ");
  assert.deepEqual(batteryFillsOf(-5), [0, 0, 0, 0], "下でクランプ");
});

test("端の 1 本が途中まで塗られる(切り上げで多く見せない)", () => {
  // 2026-11-29 の指摘: 59.1% が 3 本(=75%)に見えていた
  const f = batteryFillsOf(59.1);
  assert.deepEqual(f.slice(0, 2), [1, 1], "2 本は満タン");
  near(f[2], (59.1 - 50) / 25, 1e-9, "3 本目は 36.4% だけ");
  assert.equal(f[3], 0, "4 本目は空");
  // 少しでも残っていれば 1 本目が少しだけ点く(全部空と見分けがつく)
  near(batteryFillsOf(0.1)[0], 0.004, 1e-9);
});

test("SOC が 53〜66% の間で動くと塗りも動く(この走行で変化が見える)", () => {
  // 旧実装はこの帯域すべてが 3 本で、走行中まったく変わらなかった
  const low = batteryFillsOf(53.1), high = batteryFillsOf(65.9);
  assert.ok(high[2] > low[2], `${high[2]} > ${low[2]}`);
});

// ---- サンプルから状態を作る ----

test("CAN が無ければ流れを出さず、電池はグレー(null)にする", () => {
  const s = energyFlowStateOf(null);
  assert.equal(s.generating, false);
  assert.equal(s.batteryFills, null);
  assert.equal(s.socPct, null, "数値も出さない(0% と読めてしまう)");
  assert.equal(s.front, null);
  assert.equal(s.rear, null);
  assert.equal(s.brakeLight, false);
});

test("発電はエンジン回転 100rpm 以上から(停止中のゼロ点ノイズで点かない)", () => {
  assert.equal(MIN_GENERATOR_RPM, 100);
  assert.equal(energyFlowStateOf(sampleOf({ engineRpm: 1 })).generating, false);
  assert.equal(energyFlowStateOf(sampleOf({ engineRpm: 99 })).generating, false);
  const on = energyFlowStateOf(sampleOf({ engineRpm: 2000 }));
  assert.equal(on.generating, true);
  near(on.generatorStrength, 0.8, 1e-9, "2000/2500");
  assert.equal(energyFlowStateOf(sampleOf({ engineRpm: 4000 })).generatorStrength, 1);
});

test("前後モーターは トルク × |回転| ÷ 9549 の符号で向きが決まる", () => {
  const drive = energyFlowStateOf(sampleOf({ frontTorqueNm: 62.75, frontRpm: 2798.5 }));
  assert.equal(drive.front.flow, FLOW_DRIVE);
  near(drive.front.strength, (62.75 * 2798.5) / 9549 / 180, 1e-9, "強さ");
  const regen = energyFlowStateOf(sampleOf({ rearTorqueNm: -22, rearRpm: 2467.5 }));
  assert.equal(regen.rear.flow, FLOW_REGEN);
});

test("後退(回転が負)でも向きはトルクの符号で決まる", () => {
  // 後退の駆動: トルク正・回転負 → 給電
  const s = energyFlowStateOf(sampleOf({ frontTorqueNm: 40, frontRpm: -270.5 }));
  assert.equal(s.front.flow, FLOW_DRIVE);
});

test("ブレーキランプは踏力があるとき、または強い回生のときに点く", () => {
  assert.equal(energyFlowStateOf(sampleOf({ brakeRaw: 0 })).brakeLight, false);
  assert.equal(energyFlowStateOf(sampleOf({ brakeRaw: 12 })).brakeLight, true);
  // 回生 0.15 以上(= 27kW 以上)で点く
  const weak = energyFlowStateOf(sampleOf({ frontTorqueNm: -80, frontRpm: 3000 })); // 25.1kW
  assert.equal(weak.brakeLight, false);
  const strong = energyFlowStateOf(sampleOf({ frontTorqueNm: -120, frontRpm: 3000 })); // 37.7kW
  assert.equal(strong.brakeLight, true);
});

test("ブレーキ踏力が取れていなくても強い回生だけで点く", () => {
  const s = energyFlowStateOf(sampleOf({ brakeRaw: NaN, rearTorqueNm: -120, rearRpm: 3000 }));
  assert.equal(s.brakeLight, true);
});

test("電池の下に出す SOC の数値をそのまま渡す。取れなければ null", () => {
  // 4 区切りだけでは e-POWER の狭い SOC 域(50〜66%)の違いが読めないので数値も出す
  assert.equal(energyFlowStateOf(sampleOf({ socPct: 52.4 })).socPct, 52.4);
  assert.equal(energyFlowStateOf(sampleOf({ socPct: NaN })).socPct, null);
});

// ---- 矢印の並び ----

test("流れていなければ矢印は 1 つも出ない", () => {
  assert.deepEqual(flowDots(GENERATOR_PATH, { flow: FLOW_NONE, strength: 0 }, 0), []);
  assert.deepEqual(flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 0 }, 0), []);
  assert.deepEqual(flowDots(GENERATOR_PATH, null, 0), []);
});

test("矢印は 28 の間隔で並び、経路をはみ出さない", () => {
  const dots = flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  assert.equal(dots.length, 6); // 経路 160 ÷ 28
  near(dots[0].x, 236, 1e-9, "始点から");
  near(dots[1].x - dots[0].x, 28, 1e-9, "間隔");
  assert.ok(dots[dots.length - 1].x <= 396, "終点を越えない");
  for (const d of dots) near(d.y, 196, 1e-9, "水平な経路なので y は一定");
});

test("給電は経路の向き、回生は 180 度逆を向く", () => {
  const drive = flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  const regen = flowDots(GENERATOR_PATH, { flow: FLOW_REGEN, strength: 1 }, 0);
  near(drive[0].angleDeg, 0, 1e-9, "左→右");
  near(regen[0].angleDeg, 180, 1e-9, "右→左");
  // 回生は終点側から湧く
  near(regen[0].x, 396, 1e-9, "回生の 1 つ目は電池側");
});

test("経路の端に近い矢印は薄い(湧いて消えるように見せる)", () => {
  const dots = flowDots(FRONT_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  assert.ok(dots[0].alpha < 0.3, `端は薄い: ${dots[0].alpha}`);
  const middle = dots[Math.floor(dots.length / 2)];
  assert.equal(middle.alpha, 1, "真ん中は濃い");
});

test("強いほど矢印は大きく、速く流れる", () => {
  const weak = flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 0.2 }, 0);
  const strong = flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  assert.ok(strong[0].radius > weak[0].radius, "大きさ");
  // 同じ 0.1 秒で進む距離が違う
  const weakLater = flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 0.2 }, 0.1);
  const strongLater = flowDots(GENERATOR_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0.1);
  assert.ok(strongLater[0].x - strong[0].x > weakLater[0].x - weak[0].x, "速さ");
});

test("折れ曲がる経路では曲がった先の向きになる", () => {
  // FRONT_PATH は (396,232) → (206,232) → (206,290)。後半は下向き(+90 度)
  const dots = flowDots(FRONT_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  const last = dots[dots.length - 1];
  near(last.x, 206, 1e-9, "縦の区間に入っている");
  near(last.angleDeg, 90, 1e-9, "下向き");
});
