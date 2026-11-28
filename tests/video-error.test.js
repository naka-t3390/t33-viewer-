import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decideVideoError, isTransientStatus, isMissingStatus, retryDelayMs,
  RETRY_SAME, SKIP_SEGMENT, GIVE_UP, MAX_SAME_SEGMENT_RETRIES,
  MEDIA_ERR_ABORTED, MEDIA_ERR_NETWORK, MEDIA_ERR_DECODE, MEDIA_ERR_SRC_NOT_SUPPORTED,
} from "../js/video-error.js";

const decide = (over = {}) =>
  decideVideoError({ code: null, httpStatus: 206, retries: 0, hasNextSegment: true, ...over });

// ---- ステータスの切り分け ----

test("待てば直るかもしれないステータス", () => {
  assert.equal(isTransientStatus(403), true, "Drive のレート制限");
  assert.equal(isTransientStatus(429), true);
  assert.equal(isTransientStatus(500), true);
  assert.equal(isTransientStatus(503), true);
  assert.equal(isTransientStatus(null), true, "取り直し自体が失敗 = 通信が落ちている");
  assert.equal(isTransientStatus(206), false);
  assert.equal(isTransientStatus(200), false);
  assert.equal(isTransientStatus(404), false);
});

test("取り直して「無い」と判るステータス", () => {
  assert.equal(isMissingStatus(404), true);
  assert.equal(isMissingStatus(416), true, "範囲外");
  assert.equal(isMissingStatus(206), false);
  assert.equal(isMissingStatus(403), false);
});

// ---- 処置の判定 ----

test("シーク中のレート制限(403)は壊れた扱いにせず同じ位置で読み直す", () => {
  // 2026-11-29 の不具合そのもの: ここで次のセグメントへ飛ばしていた
  assert.equal(decide({ code: MEDIA_ERR_SRC_NOT_SUPPORTED, httpStatus: 403 }), RETRY_SAME);
  assert.equal(decide({ code: MEDIA_ERR_NETWORK, httpStatus: 429 }), RETRY_SAME);
  assert.equal(decide({ code: MEDIA_ERR_NETWORK, httpStatus: 503 }), RETRY_SAME);
});

test("通信が落ちているとき(取り直しも失敗)も読み直す", () => {
  assert.equal(decide({ code: MEDIA_ERR_NETWORK, httpStatus: null }), RETRY_SAME);
  assert.equal(decide({ code: MEDIA_ERR_ABORTED, httpStatus: null }), RETRY_SAME);
});

test("バイトは取れるのにデコードできないなら本当に壊れている。すぐ次へ飛ばす", () => {
  assert.equal(decide({ code: MEDIA_ERR_DECODE, httpStatus: 206 }), SKIP_SEGMENT);
  assert.equal(decide({ code: MEDIA_ERR_SRC_NOT_SUPPORTED, httpStatus: 200 }), SKIP_SEGMENT);
});

test("ファイルが無い・範囲外なら読み直しても無駄なので次へ飛ばす", () => {
  assert.equal(decide({ code: MEDIA_ERR_NETWORK, httpStatus: 404 }), SKIP_SEGMENT);
  assert.equal(decide({ code: MEDIA_ERR_NETWORK, httpStatus: 416 }), SKIP_SEGMENT);
});

test("読み直しは上限まで。超えたら次のセグメントへ", () => {
  assert.equal(MAX_SAME_SEGMENT_RETRIES, 2);
  assert.equal(decide({ httpStatus: 403, retries: 0 }), RETRY_SAME);
  assert.equal(decide({ httpStatus: 403, retries: 1 }), RETRY_SAME);
  assert.equal(decide({ httpStatus: 403, retries: 2 }), SKIP_SEGMENT, "上限に達した");
});

test("最後のセグメントなら飛ばす先が無いので諦めて原因を出す", () => {
  assert.equal(decide({ code: MEDIA_ERR_DECODE, httpStatus: 206, hasNextSegment: false }), GIVE_UP);
  assert.equal(decide({ httpStatus: 403, retries: 2, hasNextSegment: false }), GIVE_UP);
  // 上限に達していなければ最後のセグメントでも読み直しを先に試す
  assert.equal(decide({ httpStatus: 403, retries: 0, hasNextSegment: false }), RETRY_SAME);
});

test("MediaError が取れなくても(code=null)通信側として読み直す", () => {
  assert.equal(decide({ code: null, httpStatus: 206 }), RETRY_SAME);
});

// ---- 待ち時間 ----

test("読み直しの待ちは少しずつ延びる。範囲外でも必ず値を返す", () => {
  assert.equal(retryDelayMs(0), 250);
  assert.equal(retryDelayMs(1), 800);
  assert.equal(retryDelayMs(2), 1800);
  assert.equal(retryDelayMs(9), 1800, "上で頭打ち");
  assert.equal(retryDelayMs(-1), 250, "負でも落ちない");
});
