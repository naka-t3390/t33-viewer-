// 再生中の地図追従を、利用者が地図をドラッグしている間と、離してから一定時間だけ止める。
// 時刻は呼び出し側から渡す(テストで時計を差し替えられるように、ここでは Date を読まない)。

/** 地図を離してから追従を再開するまでの待ち時間(ミリ秒)。 */
export const FOLLOW_RESUME_DELAY_MS = 3000;

/**
 * @param {{ delayMs?: number }} [opts]
 * @returns {{
 *   dragStart(): void,
 *   dragEnd(nowMs: number): void,
 *   isHeld(nowMs: number): boolean,
 *   takeResumed(nowMs: number): boolean,
 *   clear(): void,
 * }}
 */
export function createFollowHold({ delayMs = FOLLOW_RESUME_DELAY_MS } = {}) {
  let dragging = false;
  let resumeAt = null; // 離した時刻 + 待ち時間。止めていなければ null

  /** 利用者が地図を掴んだ。離すまでは追従しない。 */
  function dragStart() {
    dragging = true;
    resumeAt = null;
  }

  /** 利用者が地図を離した。ここから delayMs 待って追従を再開する。 */
  function dragEnd(nowMs) {
    dragging = false;
    resumeAt = nowMs + delayMs;
  }

  /** いま追従を止めておくべきか。 */
  function isHeld(nowMs) {
    if (dragging) return true;
    return resumeAt !== null && nowMs < resumeAt;
  }

  /**
   * 待ち時間が明けた最初の1回だけ true を返す。呼び出し側はこれを見て
   * 「次は必ず現在位置へ寄せる」(同じ地点でも中央へ戻す)ようにする。
   */
  function takeResumed(nowMs) {
    if (dragging || resumeAt === null || nowMs < resumeAt) return false;
    resumeAt = null;
    return true;
  }

  /** 再生開始・シーク・ボタン操作など、即座に追従へ戻すとき。 */
  function clear() {
    dragging = false;
    resumeAt = null;
  }

  return { dragStart, dragEnd, isHeld, takeResumed, clear };
}
