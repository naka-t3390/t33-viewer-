// 高低差の図。車の絵の下に置く。横が走行距離、縦が標高。
// 通り過ぎた所を青、これからの所を灰色にし、今の位置に赤い線を引く。
import { elevationAt, timeAtKm } from "./elevation.js";

const W = 400;
const H = 100;
const TOP = 8; // 山の頂上が枠に付かないための余白

/** 縦の幅がこれより狭い道では、この幅で描く。平らな道の数 m の差を山のように見せないため。 */
export const MIN_SPAN_M = 50;

const HTML = `
<div class="cp-elev-head"><span>標高 <b data-el="now">---</b><em data-el="source"></em></span><span data-el="range"></span></div>
<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="走行距離に対する標高">
  <path class="cp-elev-ahead" data-el="ahead"></path>
  <svg data-el="clip" width="0" height="${H}"><path class="cp-elev-done" data-el="done"></path></svg>
  <line class="cp-elev-now" data-el="line" y1="0" y2="${H}"></line>
</svg>
<div class="cp-elev-foot"><small>0 km</small><small data-el="km"></small><small data-el="total"></small></div>`;

/** 図の塗りつぶしの形。 */
export function areaPath(profile) {
  const span = Math.max(MIN_SPAN_M, profile.maxM - profile.minM);
  const x = (km) => (profile.totalKm > 0 ? (km / profile.totalKm) * W : 0);
  // 一番低い所も少し厚みを残す(0 の高さだと線が消えて見える)。
  const y = (m) => TOP + (1 - (m - profile.minM) / span) * (H - TOP - 6);
  const line = profile.points.map((p) => `L${x(p.km).toFixed(1)},${y(p.m).toFixed(1)}`).join("");
  return `M0,${H}${line}L${W},${H}Z`;
}

export function createElevationChart(root) {
  root.innerHTML = HTML;
  const el = {};
  for (const node of root.querySelectorAll("[data-el]")) el[node.dataset.el] = node;
  let profile = null;
  let onSeek = null;

  // 押した地点を通った時刻の映像へ移る。
  const svg = root.querySelector("svg");
  svg.addEventListener("click", (e) => {
    if (!profile || !onSeek) return;
    const box = svg.getBoundingClientRect();
    onSeek(timeAtKm(profile, ((e.clientX - box.left) / box.width) * profile.totalKm));
  });

  /**
   * 図を差し替える。null なら `note`(読み込み中・データなし)だけを出す。
   * `seek(秒)` を渡すと図を押せるようになる(映像の無い記録では渡さない)。
   */
  function setProfile(next, note = "", seek = null) {
    onSeek = seek;
    profile = next && next.totalKm > 0 ? next : null;
    root.classList.toggle("cp-elev-empty", !profile);
    root.classList.toggle("cp-elev-seek", Boolean(profile && seek));
    el.source.textContent = profile && profile.source === "gps" ? "GPS" : "";
    el.source.title = "CAN の標高が無い記録です。GPS の高さは約 40m 高めに出ます";
    el.now.textContent = "---";
    const d = profile ? areaPath(profile) : "";
    el.ahead.setAttribute("d", d);
    el.done.setAttribute("d", d);
    el.range.textContent = profile ? `最高 ${Math.round(profile.maxM)} m　最低 ${Math.round(profile.minM)} m` : note;
    el.total.textContent = profile ? `${profile.totalKm.toFixed(1)} km` : "";
    el.km.textContent = "";
  }

  function update(t) {
    if (!profile) return;
    const now = elevationAt(profile, t);
    const x = ((now.km / profile.totalKm) * W).toFixed(1);
    el.clip.setAttribute("width", x);
    el.line.setAttribute("x1", x);
    el.line.setAttribute("x2", x);
    el.now.textContent = now.verified ? `${Math.round(now.m)} m` : "---";
    el.now.classList.toggle("cp-unverified", !now.verified);
    el.km.textContent = `今 ${now.km.toFixed(1)} km`;
  }

  setProfile(null);
  return { setProfile, update };
}
