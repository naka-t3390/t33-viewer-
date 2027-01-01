import { test } from "node:test";
import assert from "node:assert/strict";
import { clockText, driveDateText, steerText, isRegenKw, isChargingKw, canNoticeText } from "../js/cockpit-panel.js";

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

test("走行日時は、再生位置の日本時間を曜日つきで出す", () => {
  const start = Date.parse("2026-12-28T12:01:32.602+09:00");
  assert.equal(driveDateText(start, 0), "2026-12-28(月) 12:01:32");
  assert.equal(driveDateText(start, 480.7), "2026-12-28(月) 12:09:33");
  assert.equal(driveDateText(Date.parse("2026-12-31T23:59:59+09:00"), 1), "2027-01-01(金) 00:00:00");
});

test("起点の時刻が分からなければ --- にする", () => {
  assert.equal(driveDateText(NaN, 3), "---");
  assert.equal(driveDateText(undefined, 3), "---");
});

test("録画時間は、走行日時の後ろに置けるよう括弧つきの分:秒で出す", () => {
  assert.equal(clockText(3791.8), "(63:11.8)");
  assert.equal(clockText(0), "(0:00.0)");
  assert.equal(clockText(-2), "(0:00.0)");
  assert.equal(clockText(65.04), "(1:05.0)");
});

test("録画時間は、秒の四捨五入で 60.0 秒にならず次の分へ繰り上がる", () => {
  assert.equal(clockText(59.97), "(1:00.0)");
});

test("CAN を読んでいる間は「なし」と出さず、読み込み中と分かるようにする", () => {
  assert.equal(canNoticeText("loading"), "CAN 読み込み中…");
  assert.equal(canNoticeText("failed"), "CAN を読み込めませんでした");
  assert.equal(canNoticeText("done"), "CAN なし");
});
