// 真上から見たスケルトンの T33 と、e-4ORCE の矢印(SVG)。
//
// **公式写真は使わない。** このビューアは公開ページなので、公表寸法をもとに図形だけで描く。
// 機械の形と置き場所は概略。型式は日産の環境仕様書の「KR15DDT-BM46-MM48」
// (エンジン - 前モーター - 後モーター)による。
//
// 値の意味は `energy-flow.js`(流れ)と `e4orce-topview.js`(四輪と荷重)が持ち、ここは描くだけ。
// 単位は cm。中心が原点、x が右、y が下(=後ろ)。

import {
  GENERATOR_PATH, FRONT_PATH, REAR_PATH, FLOW_DRIVE, FLOW_NONE, FLOW_REGEN, energyFlowStateOf, flowDots,
} from "./energy-flow.js";
import {
  e4orceStateOf, wheelForcesOf, wheelArrowOf, turnArcsOf, isTurning, innerWheelPredicate, centerOfGravityOffset,
  trailDots, CenterOfGravityTrail,
} from "./e4orce-topview.js";

const RING_R = 200;
/** 円の矢印の太さと、矢じりの長さ(度)。 */
const TURN_WIDTH = 16;
const TURN_HEAD_DEG = 9;
/** 直線の矢印の、胴の半分の幅と、矢じりの最大の長さ・半分の幅。 */
const ARROW_HALF = 8;
const ARROW_HEAD = 24;
const ARROW_HEAD_HALF = 16;
const BATTERY_MODULES = 6;
/** 電池の中で、残量の水位が上下する範囲。 */
const CHARGE = { x: -40, y: -41, w: 80, h: 94 };
/** 荷重の点が動く範囲の半径。 */
const G_TRAVEL = 24;
const TRAIL_DOTS = 12;
/** 1 本の線に同時に乗る粒の上限(いちばん長い経路 ÷ 間隔 + 余裕)。 */
const FLOW_DOTS = 8;

const COLOR = { inner: "#e69a1c", outer: "#2f86d6" };
// 青=モーターの出力、黄=エンジンの発電とモーターの回生(どちらも電池へ入る電気)
const MOTOR = { line: "#0067c5", glow: "#5ab4ff" };
const ENGINE = { line: "#d68c00", glow: "#ffcd28" };

const HALF =
  "C28-234 50-232 64-226C78-219 86-206 89-188C92-168 92-140 91-112C90-92 88-70 88-46C87-10 87 30 88 62C89 84 92 104 92 134C92 168 91 196 86 214C82 227 72 233 54 234L0 235";

const mirror = (s) => `<g>${s}</g><g transform="scale(-1 1)">${s}</g>`;
const url = (name) => `url(#sk-${name})`;
const rad = (deg) => (deg * Math.PI) / 180;
const at = (r, deg) => `${(r * Math.cos(rad(deg))).toFixed(1)} ${(r * Math.sin(rad(deg))).toFixed(1)}`;

/** 直線の矢印。短いときは矢じりも小さくして、胴を必ず残す。 */
export function arrowPath({ x, tailY, tipY }) {
  const length = Math.abs(tipY - tailY);
  const up = tipY < tailY ? -1 : 1;
  const neck = tipY - up * Math.min(ARROW_HEAD, length * 0.6);
  const wide = ARROW_HEAD_HALF * Math.min(1, 0.3 + length / 30);
  const p = (dx, y) => `${(x + dx).toFixed(1)} ${y.toFixed(1)}`;
  return `M${p(-ARROW_HALF, tailY)}L${p(-ARROW_HALF, neck)}L${p(-wide, neck)}L${p(0, tipY)}`
    + `L${p(wide, neck)}L${p(ARROW_HALF, neck)}L${p(ARROW_HALF, tailY)}Z`;
}

const neckDegOf = (arc) => arc.tipDeg - arc.direction * TURN_HEAD_DEG;

/** 円の矢印の胴。円に沿った太い線。 */
export const arcPath = (arc) =>
  `M${at(RING_R, arc.startDeg)}A${RING_R} ${RING_R} 0 0 ${arc.direction > 0 ? 1 : 0} ${at(RING_R, neckDegOf(arc))}`;

/** 円の矢印の矢じり。根元は胴とわずかに重ねて、継ぎ目を見せない。 */
export function headPath(arc) {
  const half = TURN_WIDTH * 1.2;
  const base = neckDegOf(arc) - arc.direction * 0.3;
  return `M${at(RING_R + half, base)}L${at(RING_R, arc.tipDeg)}L${at(RING_R - half, base)}Z`;
}

/** 回生中か(車輪から電池へ流れている)。黄色にする判断はここだけで行う。 */
export const isRegen = (flow) => flow !== null && flow.flow === FLOW_REGEN;

/** 四輪の速度の文字。 */
export function wheelTextsOf(state) {
  return [0, 1, 2, 3].map((i) =>
    state === null
      ? { speed: "---", verified: false }
      : { speed: state.wheelSpeedsKmh[i].toFixed(1), verified: true });
}

const DEFS = `<defs>
  <linearGradient id="sk-b" gradientUnits="userSpaceOnUse" x1="0" x2="92" y1="0" y2="0"><stop offset="0" stop-color="#eef3f6" stop-opacity=".5"/><stop offset=".7" stop-color="#dde5ea" stop-opacity=".6"/><stop offset="1" stop-color="#8fa0ac" stop-opacity=".78"/></linearGradient>
  <linearGradient id="sk-m" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7c878f"/><stop offset=".25" stop-color="#f4f6f7"/><stop offset=".55" stop-color="#b3bdc4"/><stop offset="1" stop-color="#5a656d"/></linearGradient>
  <linearGradient id="sk-n" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#6d7981"/><stop offset=".3" stop-color="#eef1f3"/><stop offset=".65" stop-color="#b9c2c8"/><stop offset="1" stop-color="#616c74"/></linearGradient>
  <linearGradient id="sk-c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#12589c"/><stop offset=".3" stop-color="#8fd0ff"/><stop offset=".6" stop-color="#2f86d6"/><stop offset="1" stop-color="#0b4680"/></linearGradient>
  <linearGradient id="sk-r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a86200"/><stop offset=".3" stop-color="#ffe08a"/><stop offset=".6" stop-color="#e69a1c"/><stop offset="1" stop-color="#8a5a00"/></linearGradient>
  <linearGradient id="sk-t" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#171b1e"/><stop offset=".5" stop-color="#4c555c"/><stop offset="1" stop-color="#171b1e"/></linearGradient>
  <linearGradient id="sk-w" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#1f6fb8"/><stop offset=".5" stop-color="#6fbdf7"/><stop offset="1" stop-color="#1f6fb8"/></linearGradient>
  <linearGradient id="sk-td" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#12589c"/><stop offset=".5" stop-color="#5ab4ff"/><stop offset="1" stop-color="#12589c"/></linearGradient>
  <linearGradient id="sk-tr" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#b87200"/><stop offset=".5" stop-color="#ffc23d"/><stop offset="1" stop-color="#b87200"/></linearGradient>
  <filter id="sk-s" x="-40%" y="-20%" width="180%" height="140%"><feGaussianBlur stdDeviation="8"/></filter>
  <filter id="sk-q" filterUnits="userSpaceOnUse" x="-120" y="-240" width="240" height="480"><feGaussianBlur stdDeviation="6"/></filter></defs>`;

// 足まわり: タイヤ・ディスク・アーム・ドライブシャフト
const axle = (y, inner) => mirror(`<path d="M${inner} ${y}H70" stroke="${url('m')}" stroke-width="1"/><rect x="${inner}" y="${y - 3}" width="${66 - inner}" height="6" rx="2" fill="${url('m')}" stroke="#4c575f" stroke-width=".7"/><rect x="${inner + 1}" y="${y - 6}" width="8" height="12" rx="2.500" fill="#2b3237"/><rect x="55" y="${y - 6}" width="8" height="12" rx="2.500" fill="#2b3237"/><path d="M36 ${y - 27}L66 ${y - 8}M36 ${y + 27}L66 ${y + 8}" stroke="#8a969e" stroke-width="4.500" stroke-linecap="round"/><path d="M36 ${y - 27}L66 ${y - 8}M36 ${y + 27}L66 ${y + 8}" stroke="#e6ebee" stroke-width="1.500" stroke-linecap="round"/><rect x="64" y="${y - 17}" width="4.500" height="34" rx="1.500" fill="${url('m')}" stroke="#4c575f" stroke-width=".7"/><rect x="69" y="${y - 36}" width="23" height="72" rx="6.500" fill="${url('t')}"/><path d="M74 ${y - 34}V${y + 34}M80.500 ${y - 35}V${y + 35}M87 ${y - 34}V${y + 34}" stroke="#0c0f11" stroke-width="1.500"/>`);

/**
 * 働いている車軸のタイヤ。モーターの出力は青、回生は黄(実車のディスプレイと同じ)。
 * 黒いタイヤの上に重ね、力が流れていない間は出さない。
 */
function tyres(key, y) {
  const one = (x, cls, fill, glow, edge) => `<g class="${cls}">`
    + `<rect x="${x - 3}" y="${y - 39}" width="29" height="78" rx="9" fill="${glow}" filter="${url("q")}"/>`
    + `<rect x="${x}" y="${y - 36}" width="23" height="72" rx="6.5" fill="${url(fill)}" stroke="${edge}" stroke-width="1.5"/>`
    + `<path d="M${x + 5} ${y - 34}V${y + 34}M${x + 11.5} ${y - 35}V${y + 35}M${x + 18} ${y - 34}V${y + 34}" stroke="${edge}" stroke-width="1.5"/></g>`;
  const both = [-92, 69].map((x) =>
    one(x, "sk-tyre-drive", "td", MOTOR.glow, "#0b4680") + one(x, "sk-tyre-regen", "tr", ENGINE.glow, "#8a5a00")).join("");
  return `<g data-sk="${key}" class="sk-tyre">${both}</g><!--${key}-->`;
}

const frame = `${mirror(`<path d="M40-196V-96C40-80 62-78 62-60V70C62 92 42 90 42 108V206" fill="none" stroke="#a9b5bd" stroke-width="7" opacity=".7"/><path d="M40-196V-96C40-80 62-78 62-60V70C62 92 42 90 42 108V206" fill="none" stroke="#eef2f4" stroke-width="3" opacity=".9"/>`)}<path d="M-40-196H40M-62-20H62M-62 62H62M-42 198H42" stroke="#b4bfc6" stroke-width="5" opacity=".6"/>`;

const L = 'fill="none" stroke="#6f7f8b"';
// 車体は線と薄いガラスだけ。中の機械が見えるようにする
const shell = `${mirror(`<path d="M0-234${HALF}Z" fill="${url('b')}"/>`)}
<path d="M-73-108C-40-121 40-121 73-108L62-44C36-51-36-51-62-44Z" fill="#7d94a3" fill-opacity=".2" ${L.replace('fill="none"', '')} stroke-width="1.600"/>
<path d="M-67 189C-40 195 40 195 67 189L73 210C40 217-40 217-73 210Z" fill="#7d94a3" fill-opacity=".28" stroke="#6f7f8b" stroke-width="1.300"/>
<path d="M-62-44C-36-51 36-51 62-44M-64 170C-40 178 40 178 64 170" ${L} stroke-width="1.500"/>
${mirror(`<path d="M0-234${HALF}" fill="none" stroke="#4f5d67" stroke-width="2.400"/><path d="M84-186C87-150 86-110 84-60C82-10 82 40 84 80C87 120 87 170 82 206" fill="none" stroke="#fff" stroke-width="2.200" opacity=".9"/>
<path d="M27-219C31-190 41-150 56-114" ${L} stroke-width="1.700"/><path d="M67-217C75-190 78-150 77-108" ${L} stroke-width="1.300"/>
<path d="M62-44C66 0 67 100 64 170L69 186" ${L} stroke-width="1.700"/><path d="M77-104C81-70 82 20 81 96C80 134 76 164 71 184" ${L} stroke-width="1.500"/><path d="M66-40L87-34M67 38L88 41M67 110L82 120" ${L} stroke-width="1.700"/>
<path d="M86-92L104-99C109-100 111-96 110-91L108-83C107-80 104-79 101-79L87-78Z" fill="#dde5ea" fill-opacity=".8" stroke="#5f6e79" stroke-width="1.600"/>
<path d="M44-229C60-227 74-219 83-203L86-190C76-206 62-216 43-221Z" fill="#fff" stroke="#4f5d67" stroke-width="1.500"/><path d="M50-225C62-222 72-215 80-203" fill="none" stroke="#5ab4ff" stroke-width="1.600"/>
<path class="sk-tail" d="M88 186C88 204 85 218 75 226L46 224L48 219L72 217C79 212 82 200 83 186Z" fill="#d3261d" fill-opacity=".85" stroke="#8f1a14"/>`)}
<path d="M-66-219C-40-227 40-227 66-219M-50 230C-20 233 20 233 50 230" ${L} stroke-width="1.400"/><path d="M-41-232L-26-220H26L41-232" fill="none" stroke="#4f5d67" stroke-width="3"/>`;

const cylinders = [14.5, 27.5, 40.5]
  .map((x) => `<circle cx="${x}" cy="-146.5" r="5.2" fill="${url("n")}" class="sk-cyl"/>`).join("");
// エンジン(3 気筒横置き)
const engine = `<g data-sk="engine" class="sk-engine">
<rect class="sk-glow" x="0" y="-168" width="54" height="56" rx="8" fill="${ENGINE.glow}" filter="${url("q")}"/>
<rect class="sk-case" x="3" y="-164" width="49" height="48" rx="5" fill="${url("m")}"/>
<rect x="7" y="-159" width="41" height="25" rx="4" fill="#353e45"/>${cylinders}
<path d="M8-128H47M8-123H47" stroke="#59656d" stroke-width="1.3"/>
<path d="M14-164V-176H42V-164M23-164V-176M33-164V-176" fill="none" stroke="#8a969e" stroke-width="4"/>
<circle cx="48" cy="-177" r="7.5" fill="${url("n")}" stroke="#4c575f"/><circle cx="48" cy="-177" r="2.5" fill="#353e45"/>
<text class="sk-code" x="24" y="-190">KR15DDT</text></g>`;

/** モーター 1 基。働いている間だけ巻線に色が付く(出力は青、回生は黄)。 */
function motor(key, code, x, y, w, h, textY) {
  const coils = Array.from({ length: Math.floor((w - 16) / 4) }, (_, k) =>
    `M${x + 10 + k * 4} ${y + 2}V${y + h - 2}`).join("");
  return `<g data-sk="${key}" class="sk-motor">
<rect class="sk-glow" x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="9" fill="${MOTOR.glow}" filter="${url("q")}"/>
<rect class="sk-glow-r" x="${x - 3}" y="${y - 3}" width="${w + 6}" height="${h + 6}" rx="9" fill="${ENGINE.glow}" filter="${url("q")}"/>
<rect class="sk-case" x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${url("m")}"/>
<rect class="sk-coil" x="${x + 8}" y="${y + 1.5}" width="${w - 16}" height="${h - 3}" fill="${url("c")}"/>
<rect class="sk-coil-r" x="${x + 8}" y="${y + 1.5}" width="${w - 16}" height="${h - 3}" fill="${url("r")}"/>
<path class="sk-wind" d="${coils}" stroke-width=".9"/>
<text class="sk-code" x="${x + w / 2}" y="${textY}">${code}</text></g>`;
}

/** 電池の水位の置き場所と数字。`level` は 0〜1、取れなければ null。 */
export function batteryViewOf(level) {
  const height = CHARGE.h * (level ?? 0);
  return { y: CHARGE.y + CHARGE.h - height, height, text: level === null ? "---" : `${Math.round(level * 100)}%` };
}

const modules = Array.from({ length: BATTERY_MODULES - 1 }, (_, k) =>
  `M${CHARGE.x} ${(CHARGE.y + (CHARGE.h * (k + 1)) / BATTERY_MODULES).toFixed(1)}h${CHARGE.w}`).join("");
// 残量は下から水位のように満ちる。区切りの線は中の電池の並びで、残量の目盛りではない
const battery = `<rect x="-46" y="-47" width="92" height="106" rx="6" fill="#f7f9fa" fill-opacity=".92" stroke="#59656d" stroke-width="2"/>
<rect x="${CHARGE.x}" y="${CHARGE.y}" width="${CHARGE.w}" height="${CHARGE.h}" rx="3" fill="#dfe6eb" stroke="#a9b5bd" stroke-width=".8"/>
<rect data-sk="charge" x="${CHARGE.x}" y="${CHARGE.y + CHARGE.h}" width="${CHARGE.w}" height="0" rx="3" fill="${url("w")}"/>
<path d="${modules}" stroke="#f7f9fa" stroke-width="2.5"/>
<rect data-sk="charge-top" x="${CHARGE.x}" y="${CHARGE.y + CHARGE.h}" width="${CHARGE.w}" height="0" fill="#0b4680"/>
<text data-sk="charge-text" class="sk-charge" x="0" y="41">---</text>`
  + mirror('<path d="M46-35h5v8h-5zM46 40h5v8h-5z" fill="#8a969e"/>');

/** 電気の通る線。流れていない間は細い灰色、流れている間は色と粒が付く。 */
function wire(key, path, color) {
  const d = `M${path.map((p) => p.join(" ")).join("L")}`;
  const dots = Array.from({ length: FLOW_DOTS }, () => '<circle r="0" fill="#fff"/>').join("");
  return `<path d="${d}" class="sk-wire0"/><path d="${d}" class="sk-wire1"/>
<g data-sk="${key}" class="sk-flow"><path d="${d}" stroke="#fff" stroke-width="10"/><path d="${d}" class="sk-flow-glow" stroke="${color.glow}" stroke-width="15" opacity=".8" filter="${url("q")}"/><path d="${d}" class="sk-flow-line" stroke="${color.line}" stroke-width="7"/><g data-sk="${key}-dots" stroke="none">${dots}</g></g>`;
}

const turn = `<g data-sk="turn" display="none">${[0, 1].map((i) =>
  `<g data-sk="turn${i}"><path fill="none" stroke="#fff" stroke-width="${TURN_WIDTH + 5}"/><path fill="none" stroke-width="${TURN_WIDTH}"/><path/></g>`).join("")}</g>`;
const arrows = [0, 1, 2, 3].map((i) =>
  `<path data-sk="arrow${i}" display="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke"/>`).join("");

const wheelTexts = [0, 1, 2, 3].map((i) => {
  const left = i % 2 === 0, x = left ? -218 : 218, y = i < 2 ? -206 : 200;
  return `<g text-anchor="${left ? "start" : "end"}"><text data-sk="speed${i}" class="sk-speed" x="${x}" y="${y}">---</text></g>`;
}).join("");

const gMeter = `<g transform="translate(-150 5)"><circle r="31" fill="#fff" stroke="#c3cbd1" stroke-width="1.5"/><path d="M-31 0H31M0-31V31" stroke="#dfe4e8"/><g data-sk="trail" fill="#d3261d">${'<circle r="0"/>'.repeat(TRAIL_DOTS)}</g><circle data-sk="g" r="7" fill="#d3261d"/><text class="sk-sub" text-anchor="middle" y="50">G</text></g>`;
const split = `<g transform="translate(152 5)" text-anchor="middle"><text class="sk-sub" y="-8">前:後</text><text data-sk="split" class="sk-split" y="13">—</text></g>`;

const shape = `M0-234${HALF}Z`;
const SVG = `<svg viewBox="-222 -246 444 492" role="img" aria-label="真上から見た T33。中のモーター、エンジン、電池の働きと、四輪の力の向き">${DEFS}
<path d="M-84-206C-50-226 50-226 84-206L92 200C60 246-60 246-92 200Z" fill="#6d7880" opacity=".28" filter="${url("s")}" transform="translate(0 7)"/>
${mirror(`<path d="${shape}" fill="#fff"/>`)}${axle(-135, 22)}${axle(135.5, 26)}${frame}${shell}${tyres("tyre-front", -135)}${tyres("tyre-rear", 135.5)}
<rect x="-24" y="-120" width="48" height="17" rx="4" fill="${url("m")}" stroke="#4c575f"/>
${motor("front", "BM46", -53, -157, 50, 36, -166)}${engine}${motor("rear", "MM48", -27, 117, 54, 37, 169)}${battery}
${wire("wire-front", FRONT_PATH, MOTOR)}${wire("wire-gen", GENERATOR_PATH, ENGINE)}${wire("wire-rear", REAR_PATH, MOTOR)}
${arrows}${turn}${wheelTexts}${gMeter}${split}</svg>`;

/** 車の図の SVG 全体。 */
export const skeletonCarSvg = () => SVG;

/**
 * `root` の中に車の図を置く。`update(sample, tMs, splitText)` を再生ループから毎フレーム呼ぶ。
 * 粒の動きも `tMs`(再生位置)で決めるので、一時停止すれば止まり、シークにも付いていく。
 */
export function createSkeletonCar(root) {
  root.innerHTML = SVG;
  const el = {};
  for (const node of root.querySelectorAll("[data-sk]")) el[node.dataset.sk] = node;
  const trail = new CenterOfGravityTrail();
  const last = new Map();

  /** 変わったときだけ書く(毎フレームの無駄な再描画を避ける)。 */
  function set(node, name, value) {
    let seen = last.get(node);
    if (!seen) last.set(node, (seen = {}));
    if (seen[name] === value) return;
    seen[name] = value;
    if (name === "text") node.textContent = value;
    else node.setAttribute(name, value);
  }
  const toggle = (node, cls, on) => node.classList.toggle(cls, on);

  /** `lit` は流れに合わせて色を付けるもの(モーター・エンジン・タイヤ)。 */
  function drawFlow(key, lit, path, flow, tMs) {
    const on = flow !== null && flow.flow !== FLOW_NONE;
    for (const node of [...lit, el[key]]) {
      toggle(node, "sk-on", on);
      toggle(node, "sk-regen", isRegen(flow));
    }
    if (!on) return;
    const dots = flowDots(path, flow, tMs / 1000);
    [...el[`${key}-dots`].children].forEach((c, i) => {
      const d = dots[i];
      set(c, "r", d ? d.radius.toFixed(2) : "0");
      if (!d) return;
      set(c, "cx", d.x.toFixed(1));
      set(c, "cy", d.y.toFixed(1));
      set(c, "opacity", d.alpha.toFixed(2));
    });
  }

  /** 前後の力。モーターの向きと大きさがそのまま読めるよう、輪の横にまっすぐ描く。 */
  function drawArrows(state, forces) {
    const isInner = state ? innerWheelPredicate(state) : null;
    for (let i = 0; i < 4; i++) {
      const node = el[`arrow${i}`];
      const arrow = state && forces ? wheelArrowOf(i, forces[i]) : null;
      set(node, "display", arrow ? "inline" : "none");
      if (!arrow) continue;
      set(node, "d", arrowPath(arrow));
      set(node, "fill", isInner(i) ? COLOR.inner : COLOR.outer);
    }
  }

  /** 旋回中の円の矢印。直線の矢印と入れ替わりで現れる。 */
  function drawTurn(arcs) {
    set(el.turn, "display", arcs ? "inline" : "none");
    if (!arcs) return;
    arcs.forEach((arc, i) => {
      const [halo, body, head] = el[`turn${i}`].children;
      const color = arc.inner ? COLOR.inner : COLOR.outer;
      const d = arcPath(arc);
      set(halo, "d", d);
      set(body, "d", d);
      set(body, "stroke", color);
      set(head, "d", headPath(arc));
      set(head, "fill", color);
    });
  }

  function drawG(state, tMs) {
    set(el.g, "display", state ? "inline" : "none");
    let dots = [];
    if (state) {
      const o = centerOfGravityOffset(state);
      set(el.g, "cx", (o.x * G_TRAVEL).toFixed(1));
      set(el.g, "cy", (o.y * G_TRAVEL).toFixed(1));
      trail.record(o, tMs);
      dots = trailDots(trail, tMs, TRAIL_DOTS);
    }
    [...el.trail.children].forEach((c, i) => {
      const d = dots[i];
      set(c, "r", d ? (2 + 4 * d.fresh).toFixed(1) : "0");
      if (!d) return;
      set(c, "cx", (d.x * G_TRAVEL).toFixed(1));
      set(c, "cy", (d.y * G_TRAVEL).toFixed(1));
      set(c, "opacity", (0.3 * d.fresh * d.fresh).toFixed(2));
    });
  }

  function update(sample, tMs, splitText) {
    const flow = energyFlowStateOf(sample);
    drawFlow("wire-front", [el.front, el["tyre-front"]], FRONT_PATH, flow.front, tMs);
    drawFlow("wire-rear", [el.rear, el["tyre-rear"]], REAR_PATH, flow.rear, tMs);
    drawFlow("wire-gen", [el.engine], GENERATOR_PATH,
      flow.generating ? { flow: FLOW_DRIVE, strength: flow.generatorStrength } : null, tMs);
    const charge = batteryViewOf(flow.batteryLevel);
    set(el.charge, "y", charge.y.toFixed(1));
    set(el.charge, "height", charge.height.toFixed(1));
    set(el["charge-top"], "y", charge.y.toFixed(1));
    set(el["charge-top"], "height", charge.height > 0 ? "2" : "0");
    set(el["charge-text"], "text", charge.text);
    toggle(root, "sk-brake", flow.brakeLight);

    const state = e4orceStateOf(sample);
    drawArrows(state, isTurning(sample) ? null : wheelForcesOf(sample));
    drawTurn(state ? turnArcsOf(sample) : null);
    drawG(state, tMs);
    wheelTextsOf(state).forEach((w, i) => {
      set(el[`speed${i}`], "text", w.speed);
      toggle(el[`speed${i}`], "sk-unverified", !w.verified);
    });
    set(el.split, "text", splitText);
  }

  return { update, reset: () => { trail.samples.length = 0; } };
}
