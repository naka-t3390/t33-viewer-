// 日時の指定から、その時刻を含む記録を探す(DOM・ネットワーク非依存)。
//
// 時刻はすべて日本時間で扱う。フォルダ名とファイル名が端末の現地時刻(JST)で付くため。

/** 動画 1 本の長さ(秒)。端末は 10 分ごとに区切る。 */
const SEGMENT_SEC = 600;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** `2026-12-29` と `10:02:11`(秒は省略可)を epoch ms にする。形や値がおかしければ null。 */
export function parseJumpInput(dateText, timeText) {
  const d = DATE_RE.exec(dateText || "");
  const t = TIME_RE.exec(timeText || "");
  if (!d || !t) return null;
  const sec = t[3] ?? "00";
  if (Number(t[1]) > 23 || Number(t[2]) > 59 || Number(sec) > 59) return null;
  const ms = Date.parse(`${dateText}T${t[1]}:${t[2]}:${sec}+09:00`);
  if (!Number.isFinite(ms)) return null;
  // 2 月 30 日などを翌月へ繰り越して受け付けないよう、日付が元へ戻るかで確かめる。
  return dateTextOf(ms) === dateText ? ms : null;
}

const jst = (ms) => new Date(ms + 9 * 3600 * 1000).toISOString();

/** 入力欄に入れる日付 `2026-12-29`。 */
export const dateTextOf = (ms) => jst(ms).slice(0, 10);

/** 入力欄に入れる時刻 `10:02:11`。 */
export const timeTextOf = (ms) => jst(ms).slice(11, 19);

/** 日付フォルダの名前 `20261229`。 */
export const folderNameOf = (ms) => dateTextOf(ms).replaceAll("-", "");

/** `t33_20261229_091110` から記録開始の epoch ms。形が違えば null。 */
export function sessionStartMs(stem) {
  const m = /^t33_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})$/.exec(stem || "");
  return m ? parseJumpInput(`${m[1]}-${m[2]}-${m[3]}`, `${m[4]}:${m[5]}:${m[6]}`) : null;
}

/**
 * 記録の終わり(epoch ms)。長さが分からなければ null。
 *
 * 走行CSV は動画より先に途切れることがあるので、動画の本数から言える最低限の長さ
 * (最後の 1 本を除いた分)と比べて長いほうを使う。
 */
function sessionEndMs(session, durationSec) {
  const start = sessionStartMs(session.stem);
  if (start === null) return null;
  const hasDuration = typeof durationSec === "number" && Number.isFinite(durationSec);
  const videoSec = Math.max(0, (session.mp4s || []).length - 1) * SEGMENT_SEC;
  if (!hasDuration && videoSec === 0) return null;
  return start + Math.max(hasDuration ? durationSec : 0, videoSec) * 1000;
}

/**
 * `targetMs` を含む記録。無ければ null。
 *
 * 候補は「その時刻より前に始まった中で最も新しい記録」。長さの分からない記録は、
 * 無いと決めつけずに開いてみる(映像が無ければ再生側が知らせる)。
 */
export function findSessionAt(sessions, durationByStem, targetMs) {
  let best = null;
  let bestStart = -Infinity;
  for (const s of sessions) {
    const start = sessionStartMs(s.stem);
    if (start === null || start > targetMs || start <= bestStart) continue;
    best = s;
    bestStart = start;
  }
  if (!best) return null;
  const end = sessionEndMs(best, durationByStem.get(best.stem));
  return end === null || targetMs <= end ? best : null;
}

/** `targetMs` の直前と直後に始まった、映像のある記録の開始時刻(epoch ms)。移動先の候補に出す。 */
export function nearbyTimes(sessions, targetMs) {
  const starts = sessions.filter((s) => (s.mp4s || []).length > 0).map((s) => sessionStartMs(s.stem)).filter((v) => v !== null).sort((a, b) => a - b);
  const before = starts.filter((v) => v <= targetMs).at(-1);
  const after = starts.find((v) => v > targetMs);
  return [before, after].filter((v) => v !== undefined);
}
