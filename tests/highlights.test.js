import { test } from "node:test";
import assert from "node:assert/strict";
import { peakSpeed, peakElevation, highlightLabels } from "../js/highlights.js";
import { COCKPIT_COLS } from "../js/can-signals.js";

// 計器のグリッドを、車速の列だけ埋めて作る(1Hz)。
function gridOf(speeds) {
  const colCount = Math.max(...Object.values(COCKPIT_COLS)) + 1;
  const data = new Float32Array(speeds.length * colCount).fill(NaN);
  speeds.forEach((v, r) => { data[r * colCount + COCKPIT_COLS.speedKmh] = v; });
  return { rows: speeds.length, hz: 1, colCount, data };
}

test("最高速度は計器の車速から、同じ値なら先に出した所を選ぶ", () => {
  assert.deepEqual(peakSpeed(gridOf([0, 60, NaN, 80, 80, 20]), []), { t: 3, value: 80 });
});
test("CAN が無い・車速が来ていない記録では、走行CSV の車速で代える", () => {
  const samples = [{ t: -5, speed: 99 }, { t: 1, speed: 40 }, { t: 2, speed: null }, { t: 3, speed: 50 }];
  assert.deepEqual(peakSpeed(null, samples), { t: 3, value: 50 });
  assert.deepEqual(peakSpeed(gridOf([NaN, NaN]), samples), { t: 3, value: 50 });
});
test("一度も走っていなければ、最高速度の印は出さない", () => {
  assert.equal(peakSpeed(gridOf([0, 0.2]), []), null);
  assert.equal(peakSpeed(null, []), null);
});
test("最高標高は図と同じ並びから選ぶ。標高が無ければ null", () => {
  assert.deepEqual(peakElevation({ points: [{ t: 0, m: -5 }, { t: 4, m: 30 }, { t: 8, m: 12 }] }), { t: 4, value: 30 });
  assert.equal(peakElevation(null), null);
});
test("印の文字。GPS の標高はそうと分かるようにする", () => {
  const speed = { t: 1, value: 124.6 };
  const elevation = { t: 2, value: 73.7 };
  assert.deepEqual(highlightLabels({ speed, elevation, elevationSource: "gps" }), { speed: "最高速度 125 km/h", elevation: "最高標高 74 m(GPS)" });
  assert.deepEqual(highlightLabels({ speed: null, elevation, elevationSource: "can" }), { speed: null, elevation: "最高標高 74 m" });
});
