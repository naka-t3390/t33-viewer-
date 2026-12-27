import { test } from "node:test";
import assert from "node:assert/strict";
import { steerText } from "../js/cockpit-panel.js";

test("舵角は左右を文字で書く(左が正)", () => {
  assert.equal(steerText(12.4), "左12°");
  assert.equal(steerText(-90), "右90°");
  assert.equal(steerText(0.3), "0°");
});

test("舵角が取れていなければ --- にする", () => {
  assert.equal(steerText(NaN), "---");
  assert.equal(steerText(undefined), "---");
});
