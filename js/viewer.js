import { highlightLabels } from "./highlights.js";
import { getThemeColors, onThemeChange } from "./theme.js";
import { segmentAtGlobalTime } from "./parse.js";
import { createFollowHold } from "./follow-hold.js";
import {
  decideVideoError, retryDelayMs,
  RETRY_SAME, SKIP_SEGMENT,
} from "./video-error.js";
import { createSessionLifecycle } from "./lifecycle.js";
import { headingAt, distanceMeters, nearestPassTime } from "./geo.js";
import { trackToFeatures } from "./dead-reckoning.js";
import { sampleCockpitAt } from "./can-signals.js";
import { createCockpitPanel } from "./cockpit-panel.js";

// 非SW フォールバック時の blob URL。次セグメント読込・セッション切替の前に解放する。
let activeObjectUrl = null;
function revokeActiveObjectUrl() {
  if (activeObjectUrl) { URL.revokeObjectURL(activeObjectUrl); activeObjectUrl = null; }
}

// 全画面(ネイティブコントロール)から通常表示へ戻ると、Chrome が動画フレームを
// 全画面時の配置のまま合成し続け、上に黒帯・下寄せの表示ずれが出ることがある。
// 復帰時に一度 reflow を挟んで再表示し、object-fit:contain の中央配置を回復する
// (display の切替は再生を止めない)。登録はモジュール読込時の1回だけ。
function repaintVideoAfterFullscreen() {
  if (document.fullscreenElement || document.webkitFullscreenElement) return; // 入る側は対象外
  const video = document.getElementById("video");
  if (!video || video.style.display === "none") return;
  requestAnimationFrame(() => {
    video.style.display = "none";
    void video.offsetHeight; // 強制 reflow
    video.style.display = "";
  });
}
document.addEventListener("fullscreenchange", repaintVideoAfterFullscreen);
document.addEventListener("webkitfullscreenchange", repaintVideoAfterFullscreen);

// ソート済み配列 arr で t に最近傍の index（タイは下側）。
function nearest(arr, t) {
  let lo = 0, hi = arr.length - 1;
  if (hi < 0) return -1;
  if (t <= arr[0]) return 0;
  if (t >= arr[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < t) lo = mid + 1; else hi = mid;
  }
  return (lo > 0 && arr[lo] - t > t - arr[lo - 1]) ? lo - 1 : lo;
}

// セッション再描画ごとの使い捨てリソース(マップ/RAFループ/resizeリスナ)を
// 一元管理する。前回分を必ず破棄してから作り直すので、再描画しても
// 「already initialized」やループ/リスナの多重化が起きない。
let currentThemeCallback = null;
onThemeChange((colors) => {
  if (currentThemeCallback) currentThemeCallback(colors);
});

const lifecycle = createSessionLifecycle({
  win: window,
  raf: (cb) => requestAnimationFrame(cb),
  caf: (id) => cancelAnimationFrame(id),
});

// ─── 端末画面(縦型)パネル ───
// 動画の右に常に出す(2026-12-13 にグラフモードを廃止)。パネルの DOM は
// セッションをまたいで使い回し、セッション切替では reset() だけ呼ぶ。
let cockpitPanel = null;

function cockpitEl() {
  return document.getElementById("cockpit");
}

/** 端末画面を表示しているか(幅の狭い画面などで隠れている間は描かない)。 */
export function isCockpitVisible() {
  const el = cockpitEl();
  return Boolean(el) && !el.classList.contains("hidden");
}

/** 端末画面を 1 度だけ組み立てる。セッションを開く前から空の箱にならないように先に作る。 */
export function initCockpit(options) {
  const root = cockpitEl();
  if (root && !cockpitPanel) cockpitPanel = createCockpitPanel(root, options);
  if (cockpitPanel) cockpitPanel.resize();
}

/**
 * @param {number|null} [startAtSec] この位置(再生 0 秒からの秒)で開く。省略すると先頭。
 */
export function renderViewer(model, playback, startAtSec = null) {
  const { warnings } = model;
  // 表示中の軌跡。生の GPS で始まり、CAN による補正が済めば差し替わる(setCorrection)。
  let track = model.track;
  const video = document.getElementById("video");

  document.getElementById("warnings").textContent = (warnings || []).join("  /  ");

  // 端末画面パネルは DOM を使い回す。セッションが変わったら PEAK と残像だけ捨てる。
  const cockpitRoot = cockpitEl();
  if (cockpitRoot) {
    if (!cockpitPanel) cockpitPanel = createCockpitPanel(cockpitRoot);
    cockpitPanel.reset(model.startMs);
  }

  // 前セッションの blob を解放してから、この世代の再生状態を構築する。
  revokeActiveObjectUrl();
  const segments = playback ? playback.segments : [];
  // baseOffsets[i] = セグメント i のグローバル開始秒。数値なら確定、null は
  // loadedmetadata の実測 duration で順次確定する（メタ無しフォールバック）。
  const baseOffsets = segments.map((s) => s.baseOffsetSec);
  let currentSeg = 0;
  let pendingSeek = null;      // loadedmetadata 後に適用するローカルシーク秒
  let pendingAutoplay = false; // loadedmetadata 後に自動再生するか
  let stopAtGap = false;       // 時刻指定で開いた: 映像の無い時刻なら次へ進めず止める
  let lastAutoplay = false;    // 直近 loadSegment の autoplay 意図(エラー時スキップで引き継ぐ)
  let segRetries = 0;          // 今のセグメントを同じ位置から読み直した回数
  let lastLocalTime = 0;       // 直近の再生位置(読み直しをここから再開する)
  let retryTimer = null;       // 読み直しの待ちタイマー(新しい判断が出たら取り消す)
  // 動画まわりで出した案内。再生が戻ったら消す。ただし「スキップした」は
  // 実際に映像が欠けたという消えない事実なので、残す(sticky)。
  let videoNoticeShown = false;

  const errorEl = () => document.getElementById("error");
  function setVideoNotice(text, sticky = false) {
    errorEl().textContent = text;
    videoNoticeShown = !sticky;
  }
  function clearVideoNotice() {
    if (!videoNoticeShown) return;
    errorEl().textContent = "";
    videoNoticeShown = false;
  }
  function cancelRetry() {
    if (retryTimer == null) return;
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  /**
   * 同じ URL を 2 バイトだけ取り直して HTTP ステータスを見る。
   * MediaError.code だけでは通信の失敗とファイルの破損を区別できない
   * (Chrome は読み込み失敗も code=4 で返す)。取れなければ null。
   */
  async function probeStatus(src) {
    if (!src) return null;
    try {
      const r = await fetch(src, { headers: { Range: "bytes=0-1" } });
      return r.status;
    } catch {
      return null;
    }
  }

  // 全体タイムライン上の現在時刻（秒）= 現セグメントの開始オフセット + ローカル再生位置。
  function globalTime() {
    const base = baseOffsets[currentSeg];
    return (base == null ? 0 : base) + (video.currentTime || 0);
  }

  /**
   * 指定された時刻がこの映像の終わりより後なら、終わりの手前で止めて知らせる。
   * 黙って次の映像へ進むと、指定した時刻の映像だと思って見てしまう。
   */
  function holdBeforeGap(localTime) {
    if (!Number.isFinite(video.duration) || localTime <= video.duration + 1) return false;
    video.pause();
    video.currentTime = Math.max(0, video.duration - 0.1);
    setVideoNotice("指定した時刻は映像がありません。直前の映像の終わりを表示しています", true);
    return true;
  }

  async function loadSegment(i, localTime, autoplay) {
    if (i < 0 || i >= segments.length) return;
    // 先に決まっていた読み直しは、この読み込みで置き換わる。
    // 取り消さないと、別のセグメントを前のセグメントの再生位置で開いてしまう。
    cancelRetry();
    currentSeg = i;
    lastAutoplay = autoplay;
    lastLocalTime = localTime || 0;
    revokeActiveObjectUrl();
    pendingSeek = localTime;
    pendingAutoplay = autoplay;
    const src = await playback.resolveSrc(i);
    if (playback.isBlob) activeObjectUrl = src;
    video.src = src;
    video.load();
  }

  video.onloadedmetadata = () => {
    // 次セグメントの baseOffset が未確定なら、今のセグメントの実測 duration で確定する。
    const next = currentSeg + 1;
    if (next < baseOffsets.length && baseOffsets[next] == null && Number.isFinite(video.duration)) {
      const cur = baseOffsets[currentSeg] == null ? 0 : baseOffsets[currentSeg];
      baseOffsets[next] = cur + video.duration;
    }
    if (pendingSeek != null) {
      if (stopAtGap && holdBeforeGap(pendingSeek)) pendingAutoplay = false;
      else { try { video.currentTime = pendingSeek; } catch { /* 範囲外は無視 */ } }
      pendingSeek = null;
      stopAtGap = false;
    }
    if (pendingAutoplay) {
      // 自動再生をブラウザに拒否されると、次セグメントの先頭で静止したまま何も起きない。
      // 握り潰すと利用者からは「10分ちょうどで止まった」としか見えず原因が追えないので、
      // 何が起きたかと復帰方法を画面に出す（10分境界をまたぐ唯一の自動遷移点）。
      video.play().catch((e) => {
        setVideoNotice(
          `続きの再生がブラウザに止められました（${e && e.name ? e.name : "NotAllowedError"}）。` +
          `再生ボタンを押すと ${currentSeg + 1} 本目から続きます。`
        );
      });
      pendingAutoplay = false;
    }
  };
  // 再生できるところまで戻ったら、読み直しの案内を消して回数も戻す。
  video.oncanplay = () => {
    segRetries = 0;
    clearVideoNotice();
  };
  // 読み直しはここから再開する(エラー時点の currentTime は 0 に戻っていることがある)。
  video.ontimeupdate = () => {
    if (video.currentTime > 0) lastLocalTime = video.currentTime;
  };
  video.onplay = () => {
    onVideoPlay();
  };
  video.onended = () => {
    // 次セグメントがあれば先頭から自動再生し、10分境界をまたいで連続再生する（H3）。
    if (currentSeg + 1 < segments.length) loadSegment(currentSeg + 1, 0, true);
  };
  // 再生失敗の処置。**どんなエラーでも「壊れている」と決めつけない。**
  //
  // スリープ/Doze/切断で moov 未書き込みの mp4 は 0バイト(HTTP 416)や再生不可(DEMUXER)に
  // なる。0バイトは buildSegmentPlaylist が事前除外するが、moov 無しの破損は再生して
  // みないと分からないので、その場合だけ次セグメントへ飛ばして連続再生を続ける。
  //
  // 一方、シークを続けると Drive が 403(レート制限)などを返し、同じく再生失敗になる。
  // ここを区別せずに飛ばしていたため、無傷の映像で「一部の映像が壊れているため、その区間を
  // スキップしました」が出ていた(2026-11-29 の所有者報告)。通信側なら**同じ位置で読み直す**。
  video.onerror = async () => {
    const me = video.error;
    const code = me ? me.code : null;
    const src = video.currentSrc;
    const httpStatus = await probeStatus(src);
    const action = decideVideoError({
      code,
      httpStatus,
      retries: segRetries,
      hasNextSegment: currentSeg + 1 < segments.length,
    });

    if (action === RETRY_SAME) {
      segRetries += 1;
      const at = lastLocalTime;
      const seg = currentSeg;
      setVideoNotice(`映像の読み込みに失敗したので、同じ位置から読み直しています（${segRetries} 回目）`);
      cancelRetry();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        loadSegment(seg, at, lastAutoplay);
      }, retryDelayMs(segRetries - 1));
      return;
    }
    if (action === SKIP_SEGMENT) {
      segRetries = 0;
      // 映像が実際に欠けたという事実なので、再生が戻っても消さない。
      setVideoNotice("一部の映像が壊れているため、その区間をスキップしました", true);
      loadSegment(currentSeg + 1, 0, lastAutoplay);
      return;
    }
    // 打つ手なし。原因切り分け用に MediaError と実 HTTP を出す。
    setVideoNotice(
      `動画を再生できません: MediaError code=${code == null ? "?" : code}` +
      `${me && me.message ? ` (${me.message})` : ""}` +
      ` / HTTP ${httpStatus == null ? "取得失敗" : httpStatus}`,
      true
    );
  };

  if (segments.length > 0) {
    video.style.display = "";
    // 初期表示は頭出しだけ（自動再生しない）。時刻指定なら初めからその位置で開く
    // （先頭を開いてから移ると、先頭の読み込みが後から位置を 0 へ戻すことがある）。
    const first = startAtSec == null
      ? { index: 0, localTime: 0 }
      : segmentAtGlobalTime(segments, startAtSec);
    stopAtGap = startAtSec != null;
    loadSegment(first.index, first.localTime, false);
  } else {
    video.onloadedmetadata = null;
    video.onended = null;
    video.onerror = null;
    video.oncanplay = null;
    video.ontimeupdate = null;
    video.removeAttribute("src");
    video.style.display = "none";
  }

  // 地図: MapLibre GL + OpenFreeMap ベクタータイル（実緯度経度）
  let trackTimes = track.map((p) => p.t);
  let lmap = null, lmarker = null;
  // CAN による補正の受け口。軌跡なしセッション(地図なし)では何もしない。
  let setCorrection = () => {};
  // 最高速度・最高標高の印の受け口。同じく地図が無ければ何もしない。
  let setHighlights = () => {};
  // ヘッドアップ(進行方向を上)および動画再生中の自車追従の状態。
  // applyMapView(t) / onVideoPlay() / onSeek() は地図生成時に実体を差し込む(軌跡なしでは no-op)。
  let applyMapView = () => {};
  let onVideoPlay = () => {};
  let onSeek = () => {};
  const mapEl = document.getElementById("map");
  if (track.length && window.maplibregl) {
    mapEl.classList.remove("nomap");
    mapEl.innerHTML = "";
    // MapLibre は [lon, lat] 順(Leaflet と逆)なので注意。
    const boundsOf = (pts) => pts.reduce(
      (b, c) => b.extend(c),
      new maplibregl.LngLatBounds(pts[0], pts[0])
    );
    let lnglats = track.map((p) => [p.lon, p.lat]);
    let bounds = boundsOf(lnglats);
    // 前回マップを破棄してから新規生成。ベクタータイルなので回転しても文字は常に正立。
    const initialColors = getThemeColors();
    lmap = lifecycle.replaceMap(() => new maplibregl.Map({
      container: mapEl,
      style: initialColors.mapStyle,
      bounds,
      fitBoundsOptions: { padding: 24 },
      attributionControl: { compact: true },
    }));
    lmap.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    lmap.addControl(new maplibregl.ScaleControl({ unit: "metric" }));

    // 軌跡は est(推定)の連なりごとに別の線にする。GPS が取れず CAN から推定した区間は破線。
    const trackData = () => ({ type: "FeatureCollection", features: trackToFeatures(track) });
    function updateTrackLayer() {
      if (!lmap || !lmap.isStyleLoaded()) return;
      if (!lmap.getSource("track")) {
        lmap.addSource("track", { type: "geojson", data: trackData() });
      }
      const color = getThemeColors().track;
      if (!lmap.getLayer("track-line")) {
        lmap.addLayer({
          id: "track-line", type: "line", source: "track",
          filter: ["!=", ["get", "est"], true],
          paint: { "line-color": color, "line-width": 4 },
        });
      } else {
        lmap.setPaintProperty("track-line", "line-color", color);
      }
      if (!lmap.getLayer("track-line-est")) {
        lmap.addLayer({
          id: "track-line-est", type: "line", source: "track",
          filter: ["==", ["get", "est"], true],
          paint: { "line-color": color, "line-width": 4, "line-dasharray": [1.5, 1.5] },
        });
      } else {
        lmap.setPaintProperty("track-line-est", "line-color", color);
      }
    }
    // 表示する軌跡を差し替える(生 GPS ⇔ CAN 補正)。動画の再生は止めない。
    function applyTrack(next) {
      track = next;
      trackTimes = track.map((p) => p.t);
      lnglats = track.map((p) => [p.lon, p.lat]);
      bounds = boundsOf(lnglats);
      const src = lmap && lmap.getSource("track");
      if (src) src.setData(trackData());
      lastAppliedJ = null; // ヘッドアップの追従を取り直す
      lastAppliedBearing = null;
      placeHighlights(); // 軌跡が動いたぶん、印も線の上へ置き直す
    }
    // 最高速度と最高標高の印。時刻で持ち、その時刻の軌跡の上に置く。
    let highlights = []; // [{t, marker}]
    function placeHighlights() {
      for (const h of highlights) {
        const p = track[nearest(trackTimes, h.t)];
        h.marker.setLngLat([p.lon, p.lat]);
      }
    }
    setHighlights = ({ speed, elevation, elevationSource }) => {
      for (const h of highlights) h.marker.remove();
      const text = highlightLabels({ speed, elevation, elevationSource });
      const make = (peak, label, kind, anchor) => {
        const el = document.createElement("div");
        el.className = `peak-marker peak-${kind}`;
        el.textContent = label;
        return { t: peak.t, marker: new maplibregl.Marker({ element: el, anchor }) };
      };
      // 2 つが近くても文字が重ならないよう、速度は上、標高は下に出す。
      highlights = [];
      if (speed) highlights.push(make(speed, text.speed, "speed", "bottom"));
      if (elevation) highlights.push(make(elevation, text.elevation, "elevation", "top"));
      placeHighlights();
      for (const h of highlights) h.marker.addTo(lmap);
    };
    lmap.on("load", updateTrackLayer);
    lmap.on("style.load", updateTrackLayer);
    // 自車マーカー(DOM要素。見た目は CSS .car-marker)
    const carEl = document.createElement("div");
    carEl.className = "car-marker";
    lmarker = new maplibregl.Marker({ element: carEl }).setLngLat(lnglats[0]).addTo(lmap);

    // --- ノースアップ(再生中は自車中央追従) ⇔ ヘッドアップ(進行方向を上) 切替 ---
    const MIN_MOVE_M = 5; // これ未満の移動は停車とみなし直前の方位を保持する
    let headUp = false;
    let followDuringPlay = true; // 再生中は赤いポッチを常に中央に置いてスクロールする
    let lastBearing = 0;  // 最後に確定した進行方位(停車中の保持用)
    // 直前にカメラへ適用した自車位置(track index)と方位。ここが変わらない限り
    // jumpTo しない。毎フレーム jumpTo すると進行中のズーム操作(ホイール/ピンチ/±)を
    // 打ち消して「拡大縮小が効かない」状態になるため。zoom は一切指定せず、
    // 現在の縮尺を常に維持する(ノースアップ⇔ヘッドアップで縮尺を共有)。
    let lastAppliedJ = null;
    let lastAppliedBearing = null;
    // 利用者が地図をドラッグして周りを見ている間と、離してから3秒間は追従しない。
    // dragstart/dragend は利用者の操作でだけ出る(jumpTo や fitBounds では出ない)。
    const followHold = createFollowHold();
    lmap.on("dragstart", () => followHold.dragStart());
    lmap.on("dragend", () => followHold.dragEnd(performance.now()));

    const isVideoPlaying = () => !!(video && !video.paused && !video.ended);

    function carLngLatAt(t) {
      const j = nearest(trackTimes, t);
      return j >= 0 ? [track[j].lon, track[j].lat] : lnglats[0];
    }
    // ノースアップ時の再生中追従: 向きと縮尺は維持し、現在位置(赤いポッチ)を中央へ。
    function applyFollow(t) {
      if (lmap.isZooming && lmap.isZooming()) return;
      const j = nearest(trackTimes, t);
      if (j === lastAppliedJ) return;
      lastAppliedJ = j;
      lmap.jumpTo({ center: carLngLatAt(t) });
    }
    // 自車中心・進行方向を上。bearing は MapLibre ネイティブ機能(文字は正立のまま)。
    function applyHeadUp(t) {
      if (lmap.isZooming && lmap.isZooming()) return;
      const j = nearest(trackTimes, t);
      if (j >= 0) {
        const b = headingAt(track, j, MIN_MOVE_M);
        if (b != null) lastBearing = b; // 停車中(null)は直前の向きを維持
      }
      if (j === lastAppliedJ && lastBearing === lastAppliedBearing) return;
      lastAppliedJ = j;
      lastAppliedBearing = lastBearing;
      lmap.jumpTo({ center: carLngLatAt(t), bearing: lastBearing });
    }
    // update() から毎フレーム呼ばれる。ヘッドアップ時は常時追従+回転、
    // ノースアップ時は動画再生中のみ自車を中央に置いてスクロールする。
    applyMapView = (t) => {
      const now = performance.now();
      if (followHold.isHeld(now)) return;
      if (followHold.takeResumed(now)) {
        // 同じ地点のままでも、ずらされた地図を中央へ戻す。
        lastAppliedJ = null;
        lastAppliedBearing = null;
      }
      if (headUp) {
        applyHeadUp(t);
      } else if (followDuringPlay && isVideoPlaying()) {
        applyFollow(t);
      }
    };
    onVideoPlay = () => {
      followHold.clear();
      followDuringPlay = true;
      lastAppliedJ = null; // 再生開始直後に必ず現在位置を中央へ寄せる
      applyMapView(globalTime());
    };
    onSeek = () => {
      followHold.clear();
      followDuringPlay = true;
      lastAppliedJ = null;
    };

    // ボタン群(全体を表示 / 進行方向を上)。地図の子ではなく #map 直下の素の DOM。
    const NorthLabel = "⬆ 北を上";
    const HeadLabel = "⬆ 進行方向を上";
    const btns = document.createElement("div");
    btns.className = "map-btns";
    const fitBtn = document.createElement("button");
    fitBtn.type = "button";
    fitBtn.className = "fit-btn";
    fitBtn.textContent = "全体を表示";
    const headBtn = document.createElement("button");
    headBtn.type = "button";
    headBtn.className = "fit-btn headup-btn";
    headBtn.textContent = HeadLabel; // 押すとヘッドアップへ。既定はノースアップ。
    btns.appendChild(fitBtn);
    btns.appendChild(headBtn);
    mapEl.appendChild(btns);

    // 北を上へ戻す: 回転のみ解除し、縮尺と中心は維持する(縮尺はモード間で共有)。
    function toNorthUp() {
      headUp = false;
      headBtn.classList.remove("active");
      headBtn.textContent = HeadLabel;
      lastAppliedJ = null;
      lastAppliedBearing = null;
      lmap.jumpTo({ bearing: 0 });
    }
    // 全体を表示: こちらだけが縮尺を変える(北を上に戻して軌跡全体へフィット)。
    // 再生中でも全体を見渡せるよう追従を一時解除する(再度再生/シーク/進行方向を上 で復帰)。
    fitBtn.addEventListener("click", () => {
      followHold.clear();
      followDuringPlay = false;
      toNorthUp();
      lmap.fitBounds(bounds, { padding: 24 });
    });
    headBtn.addEventListener("click", () => {
      followHold.clear();
      if (headUp) { toNorthUp(); return; }
      followDuringPlay = true;
      headUp = true;
      headBtn.classList.add("active");
      headBtn.textContent = NorthLabel; // 次に戻せる状態を表示
      lastAppliedJ = null; // 前回セッションの適用済み状態を破棄して必ず初回適用する
      lastAppliedBearing = null;
      applyHeadUp(globalTime());
    });

    // --- 軌跡のクリックで、その地点を通った時刻へ動画を飛ばす ---
    // 許容範囲は画面上のピクセルで決める。メートルで固定すると、広域表示では
    // 軌跡を押しても届かず、拡大時は離れた場所でも反応してしまうため。
    const CLICK_RADIUS_PX = 40;
    lmap.on("click", (e) => {
      if (!segments.length) return; // 動画なしセッションは飛び先がない
      // クリック点から CLICK_RADIUS_PX だけ横の点を緯度経度へ戻し、実距離に換算する。
      const edge = lmap.unproject([e.point.x + CLICK_RADIUS_PX, e.point.y]);
      const radiusM = distanceMeters(e.lngLat.lat, e.lngLat.lng, edge.lat, edge.lng);
      const t = nearestPassTime(
        track, { lat: e.lngLat.lat, lon: e.lngLat.lng }, radiusM, globalTime()
      );
      if (t !== null) seekToGlobal(t);
    });
    // 軌跡の上ではカーソルを指マークにして、押せることを示す。
    for (const layer of ["track-line", "track-line-est"]) {
      lmap.on("mouseenter", layer, () => { lmap.getCanvas().style.cursor = "pointer"; });
      lmap.on("mouseleave", layer, () => { lmap.getCanvas().style.cursor = ""; });
    }
  } else {
    lifecycle.replaceMap(null); // 軌跡なしセッション: 前回マップがあれば破棄する
    mapEl.classList.add("nomap");
  }

  // 端末画面パネル用の 20Hz グリッド。CAN を読み終わってから流し込まれる。
  let cockpitGrid = null;
  function setCockpit(grid) {
    cockpitGrid = grid || null;
    if (cockpitPanel && isCockpitVisible()) {
      cockpitPanel.update(sampleCockpitAt(cockpitGrid, globalTime()), globalTime());
    }
  }
  /** CAN を読み始めた("loading")・読めなかった("failed")・読み終えた("done")を計器へ伝える。 */
  function setCanState(state) {
    if (cockpitPanel) cockpitPanel.setCanState(state);
  }
  currentThemeCallback = (colors) => {
    if (lmap) {
      lmap.setStyle(colors.mapStyle);
    }
  };
  function fit() {
    if (lmap) lmap.resize();
    if (cockpitPanel) cockpitPanel.resize();
  }

  function update() {
    const t = globalTime();
    if (lmarker) {
      const j = nearest(trackTimes, t);
      if (j >= 0) lmarker.setLngLat([track[j].lon, track[j].lat]);
    }
    applyMapView(t); // ヘッドアップ時または動画再生中は自車を中央へ追従
    // 端末画面は表示しているときだけ描く(隠れている間は CPU を使わない)。
    // 地図のマーカーと同じ t を渡すので、必ず同じ時刻を指す。
    if (cockpitPanel && isCockpitVisible()) {
      cockpitPanel.update(sampleCockpitAt(cockpitGrid, t), t);
    }
    // 再スケジュールは lifecycle.restartLoop が一元管理する(多重ループ防止)。
  }

  /** 高低差の図を差し替える。CAN を読み終えたとき(無ければ GPS で)呼ばれる。 */
  function setElevation(profile) {
    if (!cockpitPanel) return;
    const seek = (t) => {
      setVideoNotice(""); // 前の場所で出した「映像がありません」を残さない
      seekToGlobal(t, { stopsAtGap: true });
    };
    cockpitPanel.setElevation(profile, globalTime(), segments.length > 0 ? seek : null);
  }

  // グローバル時刻(秒)へ移動する。地図・高低差の図のクリックと、時刻の指定から呼ばれる。
  // 再生状態は変えない ―― 再生中なら移動先から再生が続き、一時停止中は止まったまま。
  // stopsAtGap: 映像の無い時刻なら、次の映像へ進めずに止めて知らせる(時刻の指定のとき)。
  function seekToGlobal(target, { stopsAtGap = false } = {}) {
    onSeek();
    stopAtGap = stopsAtGap;
    if (segments.length > 1) {
      // 確定済み baseOffsets で対象セグメントとローカル時刻を求め、跨ぎシークする。
      const playlist = baseOffsets.map((b) => ({ baseOffsetSec: b }));
      const { index, localTime } = segmentAtGlobalTime(playlist, target);
      if (index >= 0 && index !== currentSeg) { loadSegment(index, localTime, !video.paused); return; }
      if (index >= 0) { seekWithin(localTime); return; }
    }
    seekWithin(target); // 単一セグメント（従来動作）
  }
  function seekWithin(localTime) {
    // まだ開いている途中なら、開き終わったときの位置を差し替える。
    if (pendingSeek != null) { pendingSeek = localTime; return; }
    const held = stopAtGap && holdBeforeGap(localTime);
    stopAtGap = false;
    if (!held) video.currentTime = localTime;
  }

  lifecycle.bindResize(fit); // window への登録は1度だけ。常に最新の fit を呼ぶ
  fit();

  lifecycle.restartLoop(update); // 前回セッションのループを止めてから開始する
  // seekToGlobal は本番では地図のクリックから呼ばれる。外へも出しておくと、
  // 開発ハーネスが動画要素を直接触らずに(= currentSeg を壊さずに)時刻を指定できる。
  return { setCorrection, setCanState, setCockpit, setElevation, setHighlights, seekToGlobal };
}
