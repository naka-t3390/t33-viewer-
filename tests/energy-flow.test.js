import { test } from "node:test";
import assert from "node:assert/strict";
import {
  flowFromKw, batteryFillsOf, energyFlowStateOf, flowDots,
  FLOW_NONE, FLOW_DRIVE, FLOW_REGEN,
  GENERATOR_PATH, FRONT_PATH, REAR_PATH, MIN_GENERATOR_RPM,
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

test("ゼロ点と読めない値は流れていない扱い", () => {
  assert.equal(flowFromKw(0).flow, FLOW_NONE);
  assert.equal(flowFromKw(0.04).flow, FLOW_NONE);
  assert.equal(flowFromKw(-0.04).flow, FLOW_NONE);
  assert.equal(flowFromKw(NaN).flow, FLOW_NONE);
});

test("巡航中の後輪のわずかな駆動も流れとして出す(車のメーターは前後とも給電)", () => {
  const s = energyFlowStateOf(sampleOf({ rearTorqueNm: 0.75, rearRpm: 6900 })); // 0.54kW
  assert.equal(s.rear.flow, FLOW_DRIVE);
});

test("正が給電(電池→車輪)、負が回生(車輪→電池)", () => {
  assert.equal(flowFromKw(90).flow, FLOW_DRIVE);
  assert.equal(flowFromKw(-90).flow, FLOW_REGEN);
  near(flowFromKw(-90).strength, 0.5, 1e-9, "90kW は半分");
  assert.equal(flowFromKw(200).strength, 1, "180kW で振り切れたまま");
});

test("電池は SOC に比例して塗る。取れなければ null", () => {
  assert.equal(batteryFillsOf(NaN), null);
  assert.deepEqual(batteryFillsOf(0), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(batteryFillsOf(50), [1, 1, 1, 0, 0, 0], "ちょうど 3 段分");
  assert.deepEqual(batteryFillsOf(100), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(batteryFillsOf(120), [1, 1, 1, 1, 1, 1], "上でクランプ");
  assert.deepEqual(batteryFillsOf(-5), [0, 0, 0, 0, 0, 0], "下でクランプ");
});

test("端の 1 段が途中まで塗られる(切り上げで多く見せない)", () => {
  // 2026-11-29 の指摘: 59.1% が 75% に見えていた。段を 6 つにしても切り上げない
  const f = batteryFillsOf(59.1);
  assert.deepEqual(f.slice(0, 3), [1, 1, 1], "3 段は満タン");
  near(f[3], (59.1 - 50) / (100 / 6), 1e-9, "4 段目は 54.6% だけ");
  assert.deepEqual(f.slice(4), [0, 0], "残りは空");
  // 少しでも残っていれば 1 段目が少しだけ点く(全部空と見分けがつく)
  near(batteryFillsOf(0.1)[0], 0.006, 1e-9);
});

test("SOC が 53〜66% の間で動くと塗りも動く(この走行で変化が見える)", () => {
  const low = batteryFillsOf(53.1), high = batteryFillsOf(65.9);
  assert.ok(high[3] > low[3], `${high[3]} > ${low[3]}`);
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

test("後退(回転が負)の駆動はトルクも負で、給電になる", () => {
  // 2026-12-28 の実測: 後退で加速中の 221 点は、すべて前トルクが負だった
  const s = energyFlowStateOf(sampleOf({ frontTorqueNm: -40, frontRpm: -270.5 }));
  assert.equal(s.front.flow, FLOW_DRIVE);
});

test("後退中に前向きのトルクが出ていれば回生になる", () => {
  const s = energyFlowStateOf(sampleOf({ frontTorqueNm: 40, frontRpm: -270.5 }));
  assert.equal(s.front.flow, FLOW_REGEN);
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

test("経路は前モーターが前(上)、後モーターが後ろ(下)、エンジンは電池へ向かう", () => {
  const end = (p) => p[p.length - 1];
  assert.ok(end(FRONT_PATH)[1] < FRONT_PATH[0][1], "電池 → 前");
  assert.ok(end(REAR_PATH)[1] > REAR_PATH[0][1], "電池 → 後ろ");
  assert.ok(end(GENERATOR_PATH)[1] > GENERATOR_PATH[0][1], "エンジン → 電池");
});

test("粒は 15 の間隔で並び、経路をはみ出さない", () => {
  const dots = flowDots(REAR_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  assert.equal(dots.length, 4); // 経路 58 ÷ 15
  near(dots[0].y, REAR_PATH[0][1], 1e-9, "始点から");
  near(dots[1].y - dots[0].y, 15, 1e-9, "間隔");
  assert.ok(dots[dots.length - 1].y <= REAR_PATH[1][1], "終点を越えない");
  for (const d of dots) near(d.x, 0, 1e-9, "まっすぐな経路なので x は一定");
});

test("給電は経路の向き、回生は 180 度逆を向く", () => {
  const drive = flowDots(REAR_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  const regen = flowDots(REAR_PATH, { flow: FLOW_REGEN, strength: 1 }, 0);
  near(drive[0].angleDeg, 90, 1e-9, "電池→後ろ");
  near(regen[0].angleDeg, 270, 1e-9, "後ろ→電池");
  // 回生は終点側から湧く
  near(regen[0].y, REAR_PATH[1][1], 1e-9, "回生の 1 つ目はモーター側");
});

test("経路の端に近い粒は薄い(湧いて消えるように見せる)", () => {
  const dots = flowDots(FRONT_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  assert.ok(dots[0].alpha < 0.3, `端は薄い: ${dots[0].alpha}`);
  assert.equal(dots[Math.floor(dots.length / 2)].alpha, 1, "真ん中は濃い");
});

test("強いほど粒は大きく、速く流れる", () => {
  const at = (strength, t) => flowDots(REAR_PATH, { flow: FLOW_DRIVE, strength }, t)[0];
  assert.ok(at(1, 0).radius > at(0.2, 0).radius, "大きさ");
  assert.ok(at(1, 0.1).y - at(1, 0).y > at(0.2, 0.1).y - at(0.2, 0).y, "速さ");
});

test("折れ曲がる経路では曲がった先の向きになる", () => {
  // FRONT_PATH は途中で左へ寄り、最後はまっすぐ前(-90 度)
  const dots = flowDots(FRONT_PATH, { flow: FLOW_DRIVE, strength: 1 }, 0);
  const last = dots[dots.length - 1];
  near(last.x, FRONT_PATH[FRONT_PATH.length - 1][0], 1e-9, "最後の区間に入っている");
  near(last.angleDeg, -90, 1e-9, "前向き");
});
