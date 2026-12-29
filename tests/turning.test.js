import { test } from "node:test";
import assert from "node:assert/strict";
import { turningOf, turnAt } from "../js/turning.js";
import { COCKPIT_COLS as C, COCKPIT_COL_COUNT } from "../js/can-signals.js";

const HZ = 20;
/** 1 秒ごとの条件を並べて、旋回の状態を返す。yawDegS は左回りが正。 */
function turningFor(seconds) {
  const rows = seconds.length * HZ;
  const data = new Float32Array(rows * COCKPIT_COL_COUNT).fill(NaN);
  seconds.forEach(({ kmh = 40, steer = 0, yawDegS = 0, torque = 30, brake = 0 }, s) => {
    for (let row = s * HZ; row < (s + 1) * HZ; row++) {
      const set = (col, v) => { data[row * COCKPIT_COL_COUNT + col] = v; };
      set(C.steeringDeg, steer);
      set(C.yawRaw, yawDegS === null ? NaN : 32000 + (yawDegS * Math.PI) / 180 / (0.0003026 / 3.6 / 1.59));
      for (const col of [C.wheelFL, C.wheelFR, C.wheelRL, C.wheelRR]) set(col, kmh);
      set(C.frontTorqueNm, torque);
      set(C.rearTorqueNm, 0);
      set(C.brakeRaw, brake);
    }
  });
  const turning = turningOf({ data, rows, colCount: COCKPIT_COL_COUNT, hz: HZ }, C);
  return (sec) => turnAt(turning, Math.round(sec * HZ));
}

test("まっすぐなら旋回ではない", () => {
  assert.equal(turningFor([{}, {}])(1.5), null);
});

test("交差点のように大きく切れば旋回。左旋回は反時計回り(-1)、右旋回は +1", () => {
  assert.equal(turningFor([{ kmh: 16, steer: 340, yawDegS: 27 }, { kmh: 16, steer: 340, yawDegS: 27 }])(1.5).direction, -1);
  assert.equal(turningFor([{ kmh: 16, steer: -340, yawDegS: -27 }, { kmh: 16, steer: -340, yawDegS: -27 }])(1.5).direction, 1);
});

test("高速のカーブは舵角が数度でも、横G で旋回とみなす", () => {
  const at = turningFor([{}, { kmh: 100, steer: 9, yawDegS: 2.6 }, { kmh: 100, steer: 9, yawDegS: 2.6 }]);
  assert.ok(at(2.5).lateralG > 0.1);
  assert.equal(turningFor([{ kmh: 100, steer: 4, yawDegS: 1 }, { kmh: 100, steer: 4, yawDegS: 1 }])(1.5), null);
});

test("境目の近くでは細かく入れ替わらない(入り 45 度、戻り 30 度)", () => {
  const s = (steer) => ({ kmh: 5, steer, yawDegS: 1 });
  const at = turningFor([s(40), s(50), s(40), s(25)]);
  assert.deepEqual([0.5, 1.5, 2.5, 3.5].map((t) => at(t) !== null), [false, true, true, false]);
});

test("停車中にハンドルを切っても旋回ではない", () => {
  assert.equal(turningFor([{ kmh: 0, steer: 400 }])(0.5), null);
});

test("ヨーレートが取れていなければ旋回とみなさない", () => {
  assert.equal(turningFor([{ kmh: 16, steer: 340, yawDegS: null }])(0.5), null);
});

test("モーターが 0 でも、ブレーキを踏んでいれば働いているとみなす", () => {
  // 2026-12-26 122023 の 10:22〜10:23。ブレーキを踏みながら右折していたのに円が消えていた
  const s = (brake) => ({ kmh: 23, steer: -172, yawDegS: -20, torque: 0, brake });
  assert.equal(turningFor([s(3), s(3)])(1.5).working, true);
  assert.equal(turningFor([s(0), s(0)])(1.5).working, false);
});

test("トルクが抜けて 0.5 秒たつまでは、働いているとみなす", () => {
  const s = (torque) => ({ kmh: 16, steer: 340, yawDegS: 27, torque });
  const at = turningFor([s(30), s(0)]);
  assert.equal(at(0.5).working, true);
  assert.equal(at(1.2).working, true);
  assert.equal(at(1.8).working, false);
});
