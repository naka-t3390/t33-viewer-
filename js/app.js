import { initTheme } from "./theme.js";
import { CONFIG } from "./config.js";
import { initAuth, signIn, onTokenExpired, getToken, isGranted, silentSignIn, onTokenRefreshed } from "./auth.js";
import { findFolderId, listChildren, downloadText, downloadBlobUrl, downloadCanSignals } from "./drive.js";
import { correctTrack } from "./dead-reckoning.js";
import { selectDateFolders, partitionDateChildren, groupSessions, buildViewModel, parseSegmentedMeta, buildSegmentPlaylist, csvDurationSec, filterSessionsByDuration } from "./parse.js";
import { renderViewer, initCockpit } from "./viewer.js";
import { buildMediaUrl } from "./media-range.js";
import { buildPlayback } from "./playback.js";
import { createSessionPanel } from "./panel.js";
import { buildElevationProfile } from "./elevation.js";
import { peakSpeed, peakElevation } from "./highlights.js";
import { findSessionAt, nearbyTimes, folderNameOf, dateTextOf } from "./time-jump.js";

const $ = (id) => document.getElementById(id);
const setStatus = (msg) => { $("status").textContent = msg || ""; };
const setError = (msg) => { $("error").textContent = msg || ""; };

let dates = [];   // [{id, name, label}] 走行日（最新が先頭）
let panel = null; // createSessionPanel の戻り値
let opened = null; // 表示中の記録 {stem, startMs, viewer}
let opSeq = 0;    // 非同期レースガード：最新の操作のみ反映する連番
let swStreaming = false; // SW による動画ストリーミングが使えるか

// SW を登録して制御下に入るまで待つ。失敗時は false（全DLフォールバック）。
async function setupServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./sw.js", { type: "module" });
    await navigator.serviceWorker.ready;
    swStreaming = Boolean(navigator.serviceWorker.controller);
    // 初回訪問では ready 時点で controller が未確立(null)のため false になりがち。
    // 制御が確立したら controllerchange で true へ更新する（H1: 初回もSWストリーミング）。
    navigator.serviceWorker.addEventListener("controllerchange", () => { swStreaming = true; });
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.type === "drive-401") {
        setError("認証の有効期限が切れました。再度ログインしてください。");
      }
      if (e.data && e.data.type === "sw-media-no-token") {
        setError("動画用トークンがSWに未達です。ページを再読み込みしてください。");
      }
    });
  } catch {
    swStreaming = false; // 登録失敗時は従来方式
  }
}

// 再生直前に最新トークンを SW へ渡し、受領 ack を待つ（H2: token 未受領による 401 回避）。
// controller 不在や ack 不達でも 1.5s で解決して再生を続行する（保守的フォールバック）。
function sendTokenToSW() {
  return new Promise((resolve) => {
    const c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!c) { resolve(false); return; }
    const ch = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 1500);
    ch.port1.onmessage = (e) => {
      if (e.data && e.data.type === "drive-token-ack") { clearTimeout(timer); resolve(true); }
    };
    c.postMessage({ type: "drive-token", token: getToken() }, [ch.port2]);
  });
}

// GIS スクリプトの読込完了を待ってから初期化
function whenGisReady(cb) {
  if (window.google && google.accounts && google.accounts.oauth2) { cb(); return; }
  setTimeout(() => whenGisReady(cb), 100);
}

// ログイン後：root 直下から走行日リストだけ取得（遅延読み込みの起点）
async function loadDates() {
  setError("");
  setStatus("走行日を取得中…");
  const rootId = await findFolderId(CONFIG.ROOT_FOLDER);
  if (!rootId) {
    setStatus("");
    setError(`Drive に「${CONFIG.ROOT_FOLDER}」フォルダが見つかりません。`);
    return;
  }
  dates = selectDateFolders(await listChildren(rootId));
  if (dates.length === 0) {
    setStatus("");
    setError("走行セッションが見つかりません。");
    return;
  }
  panel.setDates(dates);
  document.getElementById("panel").classList.remove("closed");
  setStatus(`走行日 ${dates.length} 日`);
  await panel.expandDate(dates[0], { autoSelectFirst: true }); // 最新日を自動展開・先頭を自動選択
}

// 走行日の全ファイルを取得してセッションにまとめる(パネルの遅延読み込みから呼ばれる)。
async function fetchSessionsForDate(d) {
  const children = await listChildren(d.id);
  const { timeFolders, directFiles } = partitionDateChildren(children);
  let files = [...directFiles]; // 旧フラット構成の後方互換
  for (const tf of timeFolders) {
    files = files.concat(await listChildren(tf.id));
  }
  const sessions = groupSessions(files);
  const durationByStem = await fillDurations(sessions);
  return filterSessionsByDuration(sessions, durationByStem);
}

// 各セッションの実記録時間を CSV から求めてカードへ流し込む。
// 動画セグメント数からの推定はしない ―― 2026-08-15 の走行では実記録 1分50秒 の
// セッションが「約10分」と表示され、記録の区切りが読み取れなかった。
async function fillDurations(sessions) {
  const durationByStem = new Map();
  await Promise.all(sessions.map(async (s) => {
    try {
      const sec = csvDurationSec(await downloadText(s.csv));
      durationByStem.set(s.stem, sec);
      panel.setDuration(s.stem, sec);
    } catch (e) {
      // 長さが出ないだけで一覧も再生も成り立つ。全体を止める理由にはしない。
      console.warn(`記録時間を取得できません: ${s.stem}`, e);
    }
  }));
  return durationByStem;
}

const DAY_MS = 24 * 3600 * 1000;
// 動画の再生位置は端数が切り捨てられ、ちょうどを指定すると 1 秒前の表示になることがある。
const SEEK_MARGIN_MS = 50;

// 指定された日時の映像へ移る。同じ記録の中なら再生位置だけを変え、別の記録なら開き直す。
// 戻り値の message は入力欄に出す(移れなかったときは今の画面を変えない)。near は近い記録の
// 開始時刻(epoch ms)で、押すと移れるボタンになる。
async function jumpTo(targetMs) {
  if (dates.length === 0) return { ok: false, message: "先に Google でログインしてください" };
  const seq = opSeq;
  const sessionsOn = async (ms) => {
    const d = dates.find((x) => x.name === folderNameOf(ms));
    return d ? panel.expandDate(d) : [];
  };
  const sessions = await sessionsOn(targetMs);
  // 当日に無ければ、前日から日付をまたいで続いた記録を当たる。
  const hit = findSessionAt(sessions, panel.getDurations(), targetMs)
    || findSessionAt(await sessionsOn(targetMs - DAY_MS), panel.getDurations(), targetMs);
  // 探している間に利用者が別の記録を選んだら、そちらを優先する。
  if (seq !== opSeq) return { ok: false, message: "別の記録が選ばれたので、移動を取りやめました" };
  const near = nearbyTimes(sessions, targetMs);
  if (!hit) {
    const message = sessions.length ? "この時刻の記録はありません。" : `${dateTextOf(targetMs)} の記録はありません`;
    return { ok: false, message, near };
  }
  if ((hit.mp4s || []).length === 0) {
    return { ok: false, message: `${hit.timeLabel} の記録には映像がありません。`, near };
  }
  setError("");
  if (opened && opened.stem === hit.stem) {
    opened.viewer.seekToGlobal((targetMs + SEEK_MARGIN_MS - opened.startMs) / 1000, { stopsAtGap: true });
    return { ok: true };
  }
  panel.markSelected(hit.stem);
  const ok = await openSession(hit, targetMs);
  return ok ? { ok } : { ok, message: "記録を開けませんでした" };
}

// 時刻セッションを開く（パネルのカード選択と、日時の指定から呼ばれる）。
// targetMs を渡すと、その日時の位置で開く。開けたら true。
async function openSession(s, targetMs = null) {
  const seq = ++opSeq;
  opened = null;
  setError("");
  setStatus(`${s.dateLabel} ${s.timeLabel} を読み込み中…`);
  try {
    const csvText = await downloadText(s.csv);
    if (seq !== opSeq) return false;
    const kmlText = s.kml ? await downloadText(s.kml) : "";
    if (seq !== opSeq) return false;
    const jsonText = s.json ? await downloadText(s.json) : "";
    if (seq !== opSeq) return false;
    // 10分セグメント分割された連番mp4を1本のプレイリストとして扱う（H3）。
    // _video.json の集約メタがあれば絶対時刻で baseOffset を確定、無ければ
    // name 昇順＋実測 duration へフォールバック（viewer 側が累積する）。
    const mp4s = s.mp4s || [];
    const hasVideo = mp4s.length > 0;
    let playback = null;
    if (hasVideo) {
      const meta = parseSegmentedMeta(jsonText);
      const list = buildSegmentPlaylist(mp4s, meta); // [{id, name, baseOffsetSec}]
      // src の解決は buildPlayback に閉じ込める。SW ストリーミングでは
      // セグメントを解決するたびにトークンを渡し直す（SW はアイドルで停止され
      // メモリ上のトークンを失うため、10分境界の切替が 401 になるのを防ぐ）。
      playback = buildPlayback(list, {
        swStreaming,
        sendToken: sendTokenToSW,
        buildMediaUrl,
        downloadBlobUrl: (id) => downloadBlobUrl(id, (loaded, total) => {
          const pct = total ? Math.round((loaded / total) * 100) : null;
          setStatus(`動画ダウンロード中… ${pct !== null ? pct + "%" : Math.round(loaded / 1e6) + "MB"}`);
        }),
      });
    }
    const model = buildViewModel(csvText, kmlText, jsonText, hasVideo);
    const viewer = renderViewer(model, playback, targetMs === null ? null : (targetMs + SEEK_MARGIN_MS - model.startMs) / 1000);
    opened = { stem: s.stem, startMs: model.startMs, viewer };
    setStatus(`記録開始 ${s.dateLabel} ${s.timeLabel}`);
    // 生の GPS 軌跡で先に表示し、CAN による補正は裏で計算して差し替える(再生は止めない)。
    correctTrackInBackground(s, model, viewer, seq);
    return true;
  } catch (e) {
    if (seq !== opSeq) return false;
    setError(String(e.message || e));
    setStatus("");
    return false;
  }
}

// 高低差の図と、地図の最高速度・最高標高の印を出す。signals が null(CAN なし)なら GPS と走行CSV で代える。
function showElevationAndPeaks(viewer, model, signals) {
  const profile = buildElevationProfile(signals, model.track);
  viewer.setElevation(profile);
  viewer.setHighlights({
    speed: peakSpeed(signals && signals.cockpit, model.samples),
    elevation: peakElevation(profile),
    elevationSource: profile && profile.source,
  });
}

// GPS は測位を失うと最後の位置を返し続け、復帰時に数百 m 飛ぶ。シャシ系の CAN(車速・ヨーレート)は
// ほぼ毎回取れるので、これで走行経路を組み、GPS は出発位置と補正点にだけ使う(dead-reckoning.js)。
// 元の KML/CSV は変えない。補正できない・失敗したときは生の軌跡のまま。
async function correctTrackInBackground(s, model, viewer, seq) {
  if (!viewer) return;
  // CAN が無い・読めない記録では、高低差を GPS の高さで描く。
  if (!s.can) { showElevationAndPeaks(viewer, model, null); return; }
  const canCorrectTrack = model.track.length >= 2;
  if (canCorrectTrack) viewer.setCorrection({ state: "loading" });
  let hasSignals = false;
  viewer.setCanState("loading");
  try {
    const signals = await downloadCanSignals(s.can, model.startMs);
    if (seq !== opSeq) return; // その間に別のセッションへ切り替わった
    // 端末画面パネルの値(20Hz グリッド)。同じ 1 パスで作られているので追加のダウンロードは無い。
    viewer.setCanState("done");
    viewer.setCockpit(signals.cockpit);
    showElevationAndPeaks(viewer, model, signals);
    hasSignals = true;
    if (canCorrectTrack) {
      const result = correctTrack(model.track, signals);
      viewer.setCorrection(result ? { state: "ready", result } : { state: "none" });
    }
  } catch (e) {
    if (seq !== opSeq) return;
    console.warn(`CAN 信号の読み込みに失敗しました: ${s.stem}`, e);
    if (!hasSignals) {
      viewer.setCanState("failed");
      showElevationAndPeaks(viewer, model, null);
    }
    if (canCorrectTrack) viewer.setCorrection({ state: "failed" });
  }
}

function wire() {
  initAuth();
  // トークンが更新されたら(自動ログイン・401回復とも) SW にも新トークンを届ける。
  // 動画ストリーミング中のセグメント切替が古いトークンで 401 になるのを防ぐ。
  onTokenRefreshed(() => { sendTokenToSW(); });
  onTokenExpired(() => setError("認証の有効期限が切れました。再度ログインしてください。"));
  $("login").addEventListener("click", async () => {
    try {
      setError("");
      await signIn();
      $("login").textContent = "再読み込み";
      await loadDates();
    } catch (e) {
      setError(String(e.message || e));
    }
  });
  panel = createSessionPanel({
    listEl: document.getElementById("panel-list"),
    loadSessions: (d) => fetchSessionsForDate(d).catch((e) => { setError(String(e.message || e)); return []; }),
    onSelect: (s, { byUser } = {}) => {
      // 利用者が選んだら一覧を閉じ、動画に横幅を渡す(☰ 記録 でいつでも開き直せる)。
      if (byUser) document.getElementById("panel").classList.add("closed");
      openSession(s);
    },
  });
  document.getElementById("panel-toggle").addEventListener("click", () => {
    document.getElementById("panel").classList.toggle("closed");
  });
  // 端末画面は常に表示する(グラフモードは 2026-12-13 に廃止)。
  initCockpit({ onJump: jumpTo });
}

// 一度許可済みなら、ページを開いただけで無操作の再認証を試す。
// 成功: ログイン操作なしでそのまま走行日リストを表示(ボタンは再読み込みに変わる)。
// 失敗: 何も表示を変えない(従来どおりログインボタンから)。
async function tryAutoSignIn() {
  if (!isGranted()) return;
  setStatus("自動ログイン中…");
  const tok = await silentSignIn();
  if (!tok) { setStatus(""); return; }
  $("login").textContent = "再読み込み";
  await loadDates();
}

initTheme();
setupServiceWorker();
whenGisReady(() => {
  wire();
  tryAutoSignIn().catch((e) => { setStatus(""); setError(String(e.message || e)); });
});
