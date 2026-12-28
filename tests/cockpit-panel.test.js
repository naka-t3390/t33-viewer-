import { test } from "node:test";
import assert from "node:assert/strict";
import { steerText, isRegenKw, isChargingKw } from "../js/cockpit-panel.js";

test("舵角は左右を文字で書く(左が正)", () => {
  assert.equal(steerText(12.4), "左12°");
  assert.equal(steerText(-90), "右90°");
  assert.equal(steerText(0.3), "0°");
});

test("舵角が取れていなければ --- にする", () => {
  assert.equal(steerText(NaN), "---");
  assert.equal(steerText(undefined), "---");
});

test("出力の色は、負の kW(回生)だけ黄色。取れない値と 0 は変えない", () => {
  assert.equal(isRegenKw({ text: "-12.3", verified: true }), true);
  assert.equal(isRegenKw({ text: "+0.1", verified: true }), false);
  assert.equal(isRegenKw({ text: "+0.0", verified: true }), false);
  assert.equal(isRegenKw({ text: "-12.3", verified: false }), false);
});

test("電池の色は、充電(正の kW)だけ黄色", () => {
  assert.equal(isChargingKw({ text: "+20.0", verified: true }), true);
  assert.equal(isChargingKw({ text: "-20.0", verified: true }), false);
  assert.equal(isChargingKw({ text: "---", verified: false }), false);
});
