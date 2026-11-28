// module service worker。Drive への Range 中継で動画を全DLせずストリーム再生する。
import {
  isMediaPath,
  parseMediaPath,
  buildDriveMediaUrl,
  buildDriveHeaders,
  buildClientResponseInit,
  shouldRetryUpstream,
  upstreamRetryDelayMs,
  MAX_UPSTREAM_ATTEMPTS,
} from "./js/media-range.js";

let driveToken = null; // メモリ保持のみ（永続化しない）
const sizeCache = new Map(); // fileId -> 総バイト数（Content-Range 合成用）

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.type === "drive-token") {
    driveToken = data.token || null; // 空文字は無効扱い
    // MessageChannel の port があれば受領 ack を返す。app 側はこの ack を待ってから
    // video.src を張るので、SW が token 未受領で 401 を返す race（H2）を防げる。
    const port = event.ports && event.ports[0];
    if (port) port.postMessage({ type: "drive-token-ack" });
  }
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !isMediaPath(url.pathname)) return;
  event.respondWith(handleMedia(event.request, url));
});

async function handleMedia(request, url) {
  const fileId = parseMediaPath(url.pathname);
  if (!fileId) return new Response("bad media path", { status: 400 });
  if (!driveToken) {
    // トークン未受領のまま動画 fetch が来た(=結線の race)ことを画面へ知らせる。
    // これが無いと video 要素の中で無音の再生失敗になり原因が見えない。
    const all = await self.clients.matchAll();
    for (const c of all) c.postMessage({ type: "sw-media-no-token" });
    return new Response("no drive token", { status: 401 });
  }

  // 連続シークで Range 要求が束になると Drive が 403(レート制限)などを返す。
  // そのまま video へ渡すと再生失敗になり「映像が壊れている」と誤解されるので、
  // ここで数回だけ待ち直してから諦める(2026-11-29 の所有者報告)。
  let driveRes = null;
  let lastFailure = "upstream fetch failed";
  for (let attempt = 0; attempt < MAX_UPSTREAM_ATTEMPTS; attempt++) {
    if (attempt > 0) await sleep(upstreamRetryDelayMs(attempt - 1));
    let res;
    try {
      res = await fetch(buildDriveMediaUrl(fileId), {
        headers: buildDriveHeaders(request.headers.get("Range"), driveToken),
      });
    } catch (err) {
      lastFailure = "upstream fetch failed";
      continue; // 通信そのものの失敗。待って取り直す
    }
    if (res.status === 401) {
      driveToken = null;
      const all = await self.clients.matchAll();
      for (const c of all) c.postMessage({ type: "drive-401" });
      return new Response("unauthorized", { status: 401 });
    }
    if (res.ok) { driveRes = res; break; } // 200/206

    // 失敗の本文は小さい JSON。読んでから再試行の可否を決める
    // (本文を読まずに捨てると reason が判らない)。
    const text = await res.text().catch(() => "");
    if (!shouldRetryUpstream(res.status, text)) {
      return new Response(text || "upstream error", { status: res.status });
    }
    lastFailure = text || `upstream ${res.status}`;
    driveRes = null;
  }
  if (!driveRes) return new Response(lastFailure, { status: 503 });

  // CORS で隠れる Content-Range を、要求 Range と読める Content-Length から自前合成する。
  const rangeHeader = request.headers.get("Range");
  const { headers, total } = buildClientResponseInit(
    driveRes.status, driveRes.headers, rangeHeader, sizeCache.get(fileId)
  );
  if (total != null) sizeCache.set(fileId, total);

  return new Response(driveRes.body, { status: driveRes.status, headers });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
