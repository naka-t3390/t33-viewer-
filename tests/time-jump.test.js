import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJumpInput, dateTextOf, timeTextOf, folderNameOf, sessionStartMs, findSessionAt, nearbyTimes } from "../js/time-jump.js";

const at = (d, t) => Date.parse(`${d}T${t}+09:00`);
const s = (stem, videos = 1) => ({ stem, mp4s: Array.from({ length: videos }, () => ({})) });
const DAY = [s("t33_20261229_102006", 2), s("t33_20261229_091110", 6), s("t33_20261229_074220", 6)];
const DUR = new Map([["t33_20261229_102006", 1000], ["t33_20261229_091110", 3476], ["t33_20261229_074220", 3350]]);

test("日付と時刻は日本時間として読む", () => {
  assert.equal(parseJumpInput("2026-12-29", "10:02:11"), at("2026-12-29", "10:02:11"));
});
test("秒が省かれたら 0 秒とみなす(ブラウザは 0 秒を省いて渡すことがある)", () => {
  assert.equal(parseJumpInput("2026-12-29", "10:02"), at("2026-12-29", "10:02:00"));
});
test("空・範囲外・存在しない日付は null", () => {
  for (const [d, t] of [["", "10:00:00"], ["2026-12-29", ""], ["2026-12-29", "24:00:00"], ["2026-12-29", "10:60:00"], ["2026-02-30", "10:00:00"], ["2026/12/29", "10:00:00"]]) {
    assert.equal(parseJumpInput(d, t), null, `${d} ${t}`);
  }
});
test("epoch ms を日本時間の入力値とフォルダ名に戻す(日付の変わり目)", () => {
  const ms = at("2026-12-30", "00:00:05");
  assert.deepEqual([dateTextOf(ms), timeTextOf(ms), folderNameOf(ms)], ["2026-12-30", "00:00:05", "20261230"]);
});
test("記録の名前から開始時刻を読む。形が違えば null", () => {
  assert.equal(sessionStartMs("t33_20261229_091110"), at("2026-12-29", "09:11:10"));
  assert.equal(sessionStartMs("t33_trace"), null);
});
test("その時刻を含む記録を選ぶ", () => {
  assert.equal(findSessionAt(DAY, DUR, at("2026-12-29", "10:02:11")).stem, "t33_20261229_091110");
});
test("開始ちょうどと終了ちょうどは含み、1秒外れたら含まない", () => {
  assert.equal(findSessionAt(DAY, DUR, at("2026-12-29", "09:11:10")).stem, "t33_20261229_091110");
  assert.equal(findSessionAt(DAY, DUR, at("2026-12-29", "10:09:06")).stem, "t33_20261229_091110");
  assert.equal(findSessionAt(DAY, DUR, at("2026-12-29", "10:09:07")), null);
  assert.equal(findSessionAt(DAY, DUR, at("2026-12-29", "07:42:19")), null);
});
test("日付をまたいで続いた記録も見つける", () => {
  const night = [s("t33_20261231_234000", 4)];
  assert.equal(findSessionAt(night, new Map([["t33_20261231_234000", 2400]]), at("2027-01-01", "00:10:00")).stem, "t33_20261231_234000");
});
test("走行CSV が動画より先に途切れていても、動画のある区間は見つける", () => {
  assert.ok(findSessionAt([s("t33_20261229_091110", 6)], new Map([["t33_20261229_091110", 120]]), at("2026-12-29", "09:55:00")));
});
test("長さが分からない記録は、無いと決めつけない", () => {
  assert.ok(findSessionAt([s("t33_20261229_091110", 1)], new Map(), at("2026-12-29", "09:20:00")));
});
test("案内には直前と直後の記録の開始時刻を出す", () => {
  assert.deepEqual(nearbyTimes(DAY, at("2026-12-29", "10:15:00")).map(timeTextOf), ["09:11:10", "10:20:06"]);
  assert.deepEqual(nearbyTimes(DAY, at("2026-12-29", "06:00:00")).map(timeTextOf), ["07:42:20"]);
  assert.deepEqual(nearbyTimes([], at("2026-12-29", "06:00:00")), []);
});
test("映像の無い記録は、移動先の候補に出さない", () => {
  const day = [...DAY, s("t33_20261229_101200", 0)];
  assert.deepEqual(nearbyTimes(day, at("2026-12-29", "10:15:00")).map(timeTextOf), ["09:11:10", "10:20:06"]);
});
