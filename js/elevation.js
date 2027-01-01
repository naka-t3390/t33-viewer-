// 走行距離に対する標高の並びを作る(DOM 非依存)。描くのは elevation-chart.js。
//
// 標高は CAN の `67D`(2026-12-29 に特定。1Hz・1m 刻み)を使う。無い記録では GPS の高さで代える。
// GPS の高さは楕円体からの高さなので、この地域では標高より約 40m 大きく出る。

import { distanceMeters } from "./geo.js";

/** この間隔(秒)を超えて標高が来なければ、今の標高を「取れていない」とみなす。 */
export const ELEVATION_HOLD_SEC = 5;

/** GPS で距離を足すときの最小移動(m)。停車中の位置の揺れを距離に数えないため。 */
const MIN_MOVE_M = 5;

/** `67D` b0-1 → 標高(m)。 */
export const altitudeM = (u16) => u16 * 0.1 - 500;

/** 1 点だけ飛ぶ受信の乱れを除く。端はそのまま。 */
function median3(points) {
  return points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return p;
    const m = [points[i - 1].m, p.m, points[i + 1].m].sort((a, b) => a - b)[1];
    return { ...p, m };
  });
}

/** 車速(km/h)を積み上げた距離。[{t, km}] */
function distanceFromSpeed(speed) {
  let km = 0;
  return speed.map((p, i) => {
    if (i > 0) km += ((p.kmh + speed[i - 1].kmh) / 2) * ((p.t - speed[i - 1].t) / 3600);
    return { t: p.t, km };
  });
}

/** GPS の軌跡をたどった距離。[{t, km}] */
function distanceFromTrack(track) {
  let km = 0;
  let last = track[0];
  return track.map((p) => {
    const d = distanceMeters(last.lat, last.lon, p.lat, p.lon);
    if (d >= MIN_MOVE_M) { km += d / 1000; last = p; }
    return { t: p.t, km };
  });
}

/** 昇順の `arr` で `t` 以下の最後の位置。無ければ -1。 */
function lastIndexAt(arr, t) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].t <= t) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

/** `t` での値を両隣から直線で補う。範囲の外は端の値。 */
function valueAt(arr, t, key) {
  const i = lastIndexAt(arr, t);
  if (i < 0) return arr[0][key];
  if (i >= arr.length - 1) return arr.at(-1)[key];
  const a = arr[i];
  const b = arr[i + 1];
  return b.t === a.t ? b[key] : a[key] + (b[key] - a[key]) * ((t - a.t) / (b.t - a.t));
}

/**
 * @param {{altitude: {t:number,m:number}[], speed: {t:number,kmh:number}[]}|null} signals CAN の信号
 * @param {{t:number,lat:number,lon:number,alt?:number}[]} track GPS の軌跡
 * @returns {{source:"can"|"gps", points:{t:number,km:number,m:number}[], minM:number, maxM:number, totalKm:number}|null}
 *   標高か距離が取れなければ null
 */
export function buildElevationProfile(signals, track) {
  const gps = track || [];
  const canAlt = signals?.altitude ?? [];
  const source = canAlt.length >= 2 ? "can" : "gps";
  const alt = source === "can"
    ? median3(canAlt)
    : gps.filter((p) => Number.isFinite(p.alt)).map((p) => ({ t: p.t, m: p.alt }));
  const speed = signals?.speed ?? [];
  const dist = speed.length >= 2 ? distanceFromSpeed(speed) : gps.length >= 2 ? distanceFromTrack(gps) : [];
  if (alt.length < 2 || dist.length < 2) return null;

  const points = alt.map((p) => ({ t: p.t, km: valueAt(dist, p.t, "km"), m: p.m }));
  // 距離は 0 から始める(標高が車速より遅れて届き始めたぶんを引く)。
  const origin = points[0].km;
  for (const p of points) p.km -= origin;
  let minM = Infinity;
  let maxM = -Infinity;
  for (const p of points) { minM = Math.min(minM, p.m); maxM = Math.max(maxM, p.m); }
  return { source, points, minM, maxM, totalKm: points.at(-1).km };
}

/** 走行距離 `km` の地点を通った時刻(秒)。そこで止まっていたなら、着いた時刻。 */
export function timeAtKm(profile, km) {
  const pts = profile.points;
  const i = pts.findIndex((p) => p.km >= km);
  if (i < 0) return pts.at(-1).t;
  if (i === 0) return pts[0].t;
  const a = pts[i - 1];
  const b = pts[i];
  return a.t + (b.t - a.t) * ((km - a.km) / (b.km - a.km));
}

/** 再生位置 `t`(秒)での距離と標高。近くに標高が無ければ verified=false。 */
export function elevationAt(profile, t) {
  const pts = profile.points;
  const i = lastIndexAt(pts, t);
  const gap = Math.min(
    i >= 0 ? t - pts[i].t : Infinity,
    i + 1 < pts.length ? pts[i + 1].t - t : Infinity,
  );
  return { km: valueAt(pts, t, "km"), m: valueAt(pts, t, "m"), verified: gap <= ELEVATION_HOLD_SEC };
}
