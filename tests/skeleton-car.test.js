import { test } from "node:test";
import assert from "node:assert/strict";
import { skeletonCarSvg, arcPath, headPath, wheelTextsOf, isRegen } from "../js/skeleton-car.js";
import { FLOW_DRIVE, FLOW_NONE, FLOW_REGEN } from "../js/energy-flow.js";
import { e4orceStateOf, wheelArcOf, ACCEL_G_CENTER, WHEEL_FL } from "../js/e4orce-topview.js";

test("機械には型式を書き、「前」「後」「発電」の札は出さない", () => {
  const texts = [...skeletonCarSvg().matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  for (const code of ["KR15DDT", "BM46", "MM48"]) assert.ok(texts.includes(code), code);
  for (const old of ["前", "後", "発電"]) assert.ok(!texts.includes(old), old);
});

test("車は写真や外部の画像を使わず、図形だけで描く(公開ページに写真を置かない)", () => {
  const svg = skeletonCarSvg();
  assert.ok(!/<image|href=|data:|url\((?!#)/.test(svg));
});

test("参照している色やぼかしの定義は全部 SVG の中にある", () => {
  const svg = skeletonCarSvg();
  const ids = new Set([...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
  for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.has(id), id);
});

test("矢印の形は数値だけでできている(NaN を描かない)", () => {
  for (const f of [0.15, 0.6, 1, -0.4, -1]) {
    const arc = wheelArcOf(WHEEL_FL, f);
    assert.ok(!/NaN|undefined/.test(arcPath(arc) + headPath(arc)));
  }
});

test("四輪の数値は、取れなければ --- にする", () => {
  assert.deepEqual(wheelTextsOf(null)[0], { speed: "---", verified: false });
  const s = e4orceStateOf({ hasCan: true, steeringDeg: 0, accelGRaw: ACCEL_G_CENTER, wheelKmh: [31, 31, 30, 30] });
  assert.deepEqual(wheelTextsOf(s)[0], { speed: "31.0", verified: true });
});

test("黄色にするのは回生のときだけ(出力は青のまま)", () => {
  assert.equal(isRegen({ flow: FLOW_REGEN, strength: 0.3 }), true);
  assert.equal(isRegen({ flow: FLOW_DRIVE, strength: 0.3 }), false);
  assert.equal(isRegen({ flow: FLOW_NONE, strength: 0 }), false);
  assert.equal(isRegen(null), false);
});
