// 地図ドラッグ中と、離してから3秒間は再生中の追従を止める。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFollowHold, FOLLOW_RESUME_DELAY_MS } from "../js/follow-hold.js";

test("待ち時間は3秒", () => {
  assert.equal(FOLLOW_RESUME_DELAY_MS, 3000);
});

test("何もしていなければ追従を止めない", () => {
  const hold = createFollowHold();
  assert.equal(hold.isHeld(0), false);
  assert.equal(hold.takeResumed(0), false);
});

test("ドラッグ中は時間がたっても止めたまま", () => {
  const hold = createFollowHold();
  hold.dragStart();
  assert.equal(hold.isHeld(100_000), true);
  assert.equal(hold.takeResumed(100_000), false);
});

test("離してから3秒未満は止めたまま、3秒で再開する", () => {
  const hold = createFollowHold();
  hold.dragStart();
  hold.dragEnd(10_000);
  assert.equal(hold.isHeld(12_999), true);
  assert.equal(hold.isHeld(13_000), false);
});

test("再開の合図は待ち時間が明けた最初の1回だけ", () => {
  const hold = createFollowHold();
  hold.dragStart();
  hold.dragEnd(0);
  assert.equal(hold.takeResumed(2_999), false);
  assert.equal(hold.takeResumed(3_000), true);
  assert.equal(hold.takeResumed(3_100), false);
});

test("待っている間にもう一度ドラッグすると、離したときから数え直す", () => {
  const hold = createFollowHold();
  hold.dragStart();
  hold.dragEnd(0);
  hold.dragStart();          // 2秒後に掴み直す
  hold.dragEnd(2_000);
  assert.equal(hold.isHeld(4_000), true);  // 最初の3秒は過ぎたが、まだ止める
  assert.equal(hold.isHeld(5_000), false);
});

test("clear で即座に追従へ戻り、再開の合図は出ない", () => {
  const hold = createFollowHold();
  hold.dragStart();
  hold.dragEnd(0);
  hold.clear();
  assert.equal(hold.isHeld(1), false);
  assert.equal(hold.takeResumed(5_000), false);
});

test("待ち時間は差し替えられる", () => {
  const hold = createFollowHold({ delayMs: 500 });
  hold.dragEnd(0);
  assert.equal(hold.isHeld(499), true);
  assert.equal(hold.isHeld(500), false);
});
