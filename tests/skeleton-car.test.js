import { test } from "node:test";
import assert from "node:assert/strict";
import { skeletonCarSvg, arcPath, arrowPath, headPath, wheelTextsOf, isRegen, batteryViewOf } from "../js/skeleton-car.js";
import { FLOW_DRIVE, FLOW_NONE, FLOW_REGEN } from "../js/energy-flow.js";
import { e4orceStateOf, wheelArrowOf, turnArcsOf, ACCEL_G_CENTER, WHEEL_FL } from "../js/e4orce-topview.js";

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
  for (const f of [0.07, 0.6, 1, -0.4, -1]) {
    assert.ok(!/NaN|undefined/.test(arrowPath(wheelArrowOf(WHEEL_FL, f))));
  }
  const arcs = turnArcsOf({
    hasCan: true, steeringDeg: -280, leftLag: -0.04, frontRpm: 700, wheelKmh: [12, 10, 11, 9],
  });
  for (const arc of arcs) assert.ok(!/NaN|undefined/.test(arcPath(arc) + headPath(arc)));
});

test("円は最初は隠しておく(旋回中だけ現れる)", () => {
  assert.match(skeletonCarSvg(), /data-sk="turn" display="none"/);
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

test("タイヤは前後の車軸ごとに 2 本ずつ、駆動の青と回生の黄を持つ(実車のディスプレイと同じ)", () => {
  const svg = skeletonCarSvg();
  for (const key of ["tyre-front", "tyre-rear"]) {
    const group = svg.match(new RegExp(`<g data-sk="${key}" class="sk-tyre">(.*?)</g><!--${key}-->`, "s"));
    assert.ok(group, key);
    assert.equal(group[1].match(/class="sk-tyre-drive"/g).length, 2);
    assert.equal(group[1].match(/class="sk-tyre-regen"/g).length, 2);
  }
});

test("色の付いたタイヤは車体より手前、力の矢印より奥に描く", () => {
  const svg = skeletonCarSvg();
  const tyre = svg.indexOf('data-sk="tyre-front"');
  assert.ok(svg.indexOf('class="sk-tail"') < tyre);
  assert.ok(tyre < svg.indexOf('data-sk="arrow0"'));
});

test("電池は残量に合わせて下から水位が上下し、数字も出す", () => {
  const empty = batteryViewOf(0.001), half = batteryViewOf(0.5), full = batteryViewOf(1);
  assert.equal(half.text, "50%");
  assert.ok(Math.abs(half.height - full.height / 2) < 1e-9);
  assert.ok(empty.y > half.y && half.y > full.y, "残量が増えるほど上へ");
  for (const v of [empty, half, full]) {
    assert.ok(Math.abs(v.y + v.height - (full.y + full.height)) < 1e-9, "底は動かない");
  }
});

test("走行でよくある残量の幅(12/29 の実測 55〜73%)で、水位がはっきり動く", () => {
  const moved = batteryViewOf(0.55).y - batteryViewOf(0.73).y;
  assert.ok(moved > 15, `${moved}cm`);
});

test("電池の残量が取れなければ空にして --- と出す", () => {
  assert.deepEqual([batteryViewOf(null).height, batteryViewOf(null).text], [0, "---"]);
});
