// 動画の再生エラーを「一時的な通信失敗」と「本当に壊れている」に切り分ける純ロジック。
//
// 2026-11-29 の所有者報告: スライダーを動かすと「一部の映像が壊れているため、その区間を
// スキップしました」が出る。調べると動画は無傷で(ffprobe で 601.1 秒/25.7 秒とも正常)、
// ローカル直読みでは何度シークしてもエラーにならなかった。Drive 経由のときだけ起きる。
//
// 原因は `video.onerror` が **どんなエラーでも「壊れている」と断定して次のセグメントへ
// 飛ばしていた**こと。シークで Range 要求が連発すると Drive が 403(レート制限)などを返し、
// それがそのまま再生失敗になる。一時的な失敗なら**同じ位置で読み直す**のが正しい。
//
// MediaError.code だけでは切り分けられない(Chrome は読み込み失敗も 4 で返す)ので、
// エラー時に同じ URL を 2 バイトだけ取り直した HTTP ステータスを合わせて見る。

/** 同じセグメントを同じ位置から読み直す。 */
export const RETRY_SAME = "retry-same";
/** このセグメントは諦めて次へ飛ばす。 */
export const SKIP_SEGMENT = "skip-segment";
/** もう打つ手が無い(利用者に原因を出す)。 */
export const GIVE_UP = "give-up";

/** 同じセグメントを読み直す上限。これを超えたら次へ飛ばす。 */
export const MAX_SAME_SEGMENT_RETRIES = 2;

/** MediaError.code(W3C)。 */
export const MEDIA_ERR_ABORTED = 1;
export const MEDIA_ERR_NETWORK = 2;
export const MEDIA_ERR_DECODE = 3;
export const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/**
 * 取り直した HTTP ステータスが「待てば直るかもしれない」ものか。
 *
 * 403 は Drive のレート制限(`userRateLimitExceeded`)で返ることがあり、連続シークで
 * まさにそれが起きる。権限不足の 403 と区別できないが、数回読み直して駄目なら
 * 結局次へ飛ばすので、待って直る見込みのある側に倒す。
 */
export function isTransientStatus(status) {
  if (status == null) return true; // 取り直しそのものが失敗 = 通信が落ちている
  if (status === 403 || status === 408 || status === 429) return true;
  return status >= 500 && status <= 599;
}

/** 取り直して「無い」と判った = 読み直しても無駄。 */
export function isMissingStatus(status) {
  return status === 404 || status === 410 || status === 416;
}

/**
 * エラー 1 回ぶんの処置を決める。
 *
 * @param {object} o
 * @param {number|null} o.code         MediaError.code(取れなければ null)
 * @param {number|null} o.httpStatus   同じ URL を取り直した HTTP ステータス(失敗なら null)
 * @param {number} o.retries           このセグメントを既に読み直した回数
 * @param {boolean} o.hasNextSegment   次のセグメントがあるか
 * @param {number} [o.maxRetries]
 */
export function decideVideoError({
  code,
  httpStatus,
  retries,
  hasNextSegment,
  maxRetries = MAX_SAME_SEGMENT_RETRIES,
}) {
  const broken =
    isMissingStatus(httpStatus) ||
    // バイトは取れているのにデコードできない = ファイルが壊れている
    (!isTransientStatus(httpStatus) &&
      (code === MEDIA_ERR_DECODE || code === MEDIA_ERR_SRC_NOT_SUPPORTED));

  if (!broken && retries < maxRetries) return RETRY_SAME;
  return hasNextSegment ? SKIP_SEGMENT : GIVE_UP;
}

/** 読み直しまでの待ち時間(ms)。0 始まりの試行回数。 */
export function retryDelayMs(attempt) {
  const waits = [250, 800, 1800];
  return waits[Math.min(Math.max(attempt, 0), waits.length - 1)];
}
