// 走行の中で、車速と標高が一番高かった所を探す(DOM 非依存)。地図の印に使う。
import { COCKPIT_COLS } from "./can-signals.js";

/** 値が一番大きい点。同じ値なら先に来たほう。1 つも無ければ null。 */
function peakOf(count, timeAt, valueAt) {
  let best = null;
  for (let i = 0; i < count; i++) {
    const value = valueAt(i);
    const t = timeAt(i);
    if (t >= 0 && Number.isFinite(value) && (best === null || value > best.value)) best = { t, value };
  }
  return best;
}

/**
 * 最高速度の時刻と値(km/h)。走っていなければ null。
 * 計器の車速と同じ信号を使い、計器の「最高」と食い違わないようにする。CAN が無ければ走行CSV の車速。
 */
export function peakSpeed(grid, samples) {
  const fromCan = grid && peakOf(
    grid.rows, (r) => r / grid.hz, (r) => grid.data[r * grid.colCount + COCKPIT_COLS.speedKmh],
  );
  const peak = fromCan || peakOf(samples.length, (i) => samples[i].t, (i) => samples[i].speed ?? NaN);
  return peak && peak.value >= 1 ? peak : null;
}

/** 最高標高の時刻と値(m)。標高が取れていなければ null。 */
export function peakElevation(profile) {
  return profile ? peakOf(profile.points.length, (i) => profile.points[i].t, (i) => profile.points[i].m) : null;
}

/** 地図の印に書く文字。 */
export function highlightLabels({ speed, elevation, elevationSource }) {
  return {
    speed: speed ? `最高速度 ${Math.round(speed.value)} km/h` : null,
    elevation: elevation
      ? `最高標高 ${Math.round(elevation.value)} m${elevationSource === "gps" ? "(GPS)" : ""}`
      : null,
  };
}
