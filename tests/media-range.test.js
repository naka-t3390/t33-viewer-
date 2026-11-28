import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MEDIA_PREFIX,
  isMediaPath,
  parseMediaPath,
  buildMediaUrl,
  buildDriveMediaUrl,
  shouldRetryUpstream,
  upstreamRetryDelayMs,
  MAX_UPSTREAM_ATTEMPTS,
  buildDriveHeaders,
  parseByteRange,
  buildClientResponseInit,
} from "../js/media-range.js";

test("MEDIA_PREFIX は /__media__/", () => {
  assert.equal(MEDIA_PREFIX, "/__media__/");
});

test("isMediaPath: 仮想URLパスを判定", () => {
  assert.equal(isMediaPath("/t33-viewer-/__media__/abc.mp4"), true);
  assert.equal(isMediaPath("/t33-viewer-/index.html"), false);
});

test("parseMediaPath: fileId を取り出す（.mp4 除去・URLデコード）", () => {
  assert.equal(parseMediaPath("/t33-viewer-/__media__/1AbC_d-e.mp4"), "1AbC_d-e");
  assert.equal(parseMediaPath("/app/__media__/" + encodeURIComponent("XYZ123") + ".mp4"), "XYZ123");
});

test("parseMediaPath: 不正値は null", () => {
  assert.equal(parseMediaPath("/__media__/.mp4"), null);          // 空
  assert.equal(parseMediaPath("/__media__/a%2Fb.mp4"), null);     // スラッシュ混入
  assert.equal(parseMediaPath("/foo/bar.mp4"), null);             // プレフィックスなし
});

test("buildMediaUrl: 仮想URLを組み立てる", () => {
  assert.equal(buildMediaUrl("1AbC_d-e"), "./__media__/1AbC_d-e.mp4");
});

test("buildDriveMediaUrl: Drive media エンドポイント", () => {
  assert.equal(
    buildDriveMediaUrl("FILE1"),
    "https://www.googleapis.com/drive/v3/files/FILE1?alt=media"
  );
});

test("buildDriveHeaders: Range あり/なし", () => {
  assert.deepEqual(buildDriveHeaders("bytes=0-99", "TKN"), {
    Authorization: "Bearer TKN",
    Range: "bytes=0-99",
  });
  assert.deepEqual(buildDriveHeaders(null, "TKN"), { Authorization: "Bearer TKN" });
});

test("parseByteRange: オープン端（bytes=N-）", () => {
  assert.deepEqual(parseByteRange("bytes=0-"), { start: 0, end: null });
  assert.deepEqual(parseByteRange("bytes=1000-"), { start: 1000, end: null });
});

test("parseByteRange: クローズ端（bytes=N-M）", () => {
  assert.deepEqual(parseByteRange("bytes=1000-2000"), { start: 1000, end: 2000 });
});

test("parseByteRange: 不正/なしは null", () => {
  assert.equal(parseByteRange(null), null);
  assert.equal(parseByteRange(""), null);
  assert.equal(parseByteRange("bytes=abc"), null);
  assert.equal(parseByteRange("bytes=-100"), null); // suffix range は非対応
});

// CORS で Drive の Content-Range/Accept-Ranges は読めない前提（null）。
// 読める Content-Length と Range から自前で Content-Range を合成する。
test("buildClientResponseInit: 206 bytes=0- は総サイズを算出し Content-Range を合成", () => {
  const h = new Headers({ "Content-Type": "video/mp4", "Content-Length": "1000" });
  const { headers, total } = buildClientResponseInit(206, h, "bytes=0-", null);
  assert.equal(total, 1000);
  assert.equal(headers["Content-Range"], "bytes 0-999/1000");
  assert.equal(headers["Accept-Ranges"], "bytes");
  assert.equal(headers["Content-Length"], "1000");
  assert.equal(headers["Content-Type"], "video/mp4");
});

test("buildClientResponseInit: 206 途中オープン端（bytes=400-）は start+CL を総サイズに", () => {
  const h = new Headers({ "Content-Length": "600" });
  const { headers, total } = buildClientResponseInit(206, h, "bytes=400-", null);
  assert.equal(total, 1000);
  assert.equal(headers["Content-Range"], "bytes 400-999/1000");
});

test("buildClientResponseInit: 206 クローズ端は既知総サイズ(knownTotal)を使う", () => {
  const h = new Headers({ "Content-Length": "101" });
  const { headers } = buildClientResponseInit(206, h, "bytes=100-200", 1000);
  assert.equal(headers["Content-Range"], "bytes 100-200/1000");
});

test("buildClientResponseInit: octet-stream は video/mp4 に補正", () => {
  const h = new Headers({ "Content-Type": "application/octet-stream", "Content-Length": "10" });
  const { headers } = buildClientResponseInit(206, h, "bytes=0-", null);
  assert.equal(headers["Content-Type"], "video/mp4");
});

test("buildClientResponseInit: 200(Range非対応)は Content-Range なし・Accept-Ranges は bytes", () => {
  const h = new Headers({ "Content-Type": "video/mp4", "Content-Length": "1000" });
  const { headers } = buildClientResponseInit(200, h, null, null);
  assert.equal(headers["Content-Range"], undefined);
  assert.equal(headers["Accept-Ranges"], "bytes");
});

// ---- 上流(Drive)の再試行 ----
// 2026-11-29: 連続シークで 403(レート制限)が返り、video が再生失敗 →
// 呼び出し側が「映像が壊れている」と誤解して次のセグメントへ飛ばしていた。

test("レート制限と一時障害は待ち直す", () => {
  assert.equal(shouldRetryUpstream(429, ""), true);
  assert.equal(shouldRetryUpstream(408, ""), true);
  assert.equal(shouldRetryUpstream(500, ""), true);
  assert.equal(shouldRetryUpstream(503, ""), true);
});

test("403 は本文の reason で見分ける(権限不足は待っても直らない)", () => {
  const rateLimited = JSON.stringify({
    error: { errors: [{ reason: "userRateLimitExceeded" }], code: 403 },
  });
  const forbidden = JSON.stringify({
    error: { errors: [{ reason: "insufficientFilePermissions" }], code: 403 },
  });
  assert.equal(shouldRetryUpstream(403, rateLimited), true);
  assert.equal(shouldRetryUpstream(403, forbidden), false);
  assert.equal(shouldRetryUpstream(403, ""), false, "reason が読めなければ待ち直さない");
});

test("成功や 404 は再試行しない", () => {
  assert.equal(shouldRetryUpstream(206, ""), false);
  assert.equal(shouldRetryUpstream(200, ""), false);
  assert.equal(shouldRetryUpstream(404, ""), false);
});

test("上流の待ち時間は少しずつ延び、範囲外でも必ず値を返す", () => {
  assert.equal(MAX_UPSTREAM_ATTEMPTS, 3);
  assert.equal(upstreamRetryDelayMs(0), 200);
  assert.equal(upstreamRetryDelayMs(1), 600);
  assert.equal(upstreamRetryDelayMs(5), 600, "上で頭打ち");
  assert.equal(upstreamRetryDelayMs(-1), 200, "負でも落ちない");
});
