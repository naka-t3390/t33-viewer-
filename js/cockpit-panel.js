// 走行中の計器。白い画面で、端末(KYV46)の白い記録画面と同じ配色と意味づけを使う。
//
// 上から: 題 → 走行日時(録画時間) → 前トルク・車速・後トルク → スケルトンの車(e-4ORCE の矢印つき)
//        → 高低差の図 → ドライブモードと e-Pedal → 数値の表
//
// 青=モーターの出力と放電、黄=エンジンの発電とモーターの回生(充電)、赤=後退や荷重の点。
// ビューアのテーマには追従させない(暗い表示を選んでも計器は白のまま。2026-12-28 の指定)。
//
// 値の意味と「取れていない値はグレー」の約束は `cockpit-model.js` が持つ。ここは描くだけ。

import { cockpitModelOf } from "./cockpit-model.js";
import { createSkeletonCar } from "./skeleton-car.js";
import { createElevationChart } from "./elevation-chart.js";
import { createJumpForm } from "./jump-form.js";

const cell = (key, label, unit, cls = "") =>
  `<div class="cp-cell ${cls}"><small>${label}</small><span class="cp-v"><b data-cp="${key}">---</b><em>${unit}</em></span></div>`;

const torque = (key, label) => `<div class="cp-torque">
  <small>${label} Nm</small><b data-cp="${key}-tq">0</b><span class="cp-kw" data-cp="${key}-kw">+0.0 kW</span>
</div>`;

const HTML = `
<div class="cp-head"><b>T33 CAN/OBD2 Monitor</b></div>
<div class="cp-date">走行日時 <button type="button" class="cp-date-btn" data-cp="date" title="日時を指定して移動">---</button> <span class="cp-clock" data-cp="clock">(0:00.0)</span>
  <form class="cp-jump" data-cp="jump" hidden></form></div>
<div class="cp-nocan" data-cp="nocan">CAN なし</div>
<div class="cp-top">
  ${torque("front", "前トルク")}
  <div class="cp-speed-box"><b class="cp-speed" data-cp="speed">0</b><small>km/h　<span data-cp="peak">最高 0</span></small></div>
  ${torque("rear", "後トルク")}
</div>
<div class="cp-car" data-cp="car"></div>
<div class="cp-elev" data-cp="elev"></div>
<div class="cp-modes">
  <span class="cp-tag" data-cp="shift">-</span><span class="cp-tag cp-lamp" data-cp="epedal">e-Pedal</span>
  <span class="cp-legend"><i class="cp-dot-motor"></i>出力<i class="cp-dot-engine"></i>発電・回生</span>
</div>
<div class="cp-grid">
  ${cell("soc", "SOC", "%", "cp-blue")}${cell("power", "電池", "kW", "cp-blue")}${cell("volt", "電圧", "V")}${cell("amp", "電流", "A")}
  ${cell("erpm", "エンジン", "rpm", "cp-amber")}${cell("load", "負荷", "")}${cell("front-rpm", "前回転", "rpm")}${cell("rear-rpm", "後回転", "rpm")}
  ${cell("coolant", "水温", "")}${cell("oil", "油温", "")}${cell("intake", "吸気", "")}${cell("steer", "舵角", "")}
</div>
`;

/** 録画の先頭からの時間。走行日時の後ろに置くので括弧をつける。`(63:11.8)`。 */
export function clockText(sec) {
  // 先に 0.1 秒へ丸める。後で丸めると 59.97 秒が「0:60.0」になる。
  const tenths = Math.round(Math.max(0, sec) * 10);
  const m = Math.floor(tenths / 600);
  const r = (tenths - m * 600) / 10;
  return `(${m}:${r < 10 ? "0" : ""}${r.toFixed(1)})`;
}

const DATE_TIME = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

/** 再生位置の実際の日時。`2026-12-28(月) 12:09:33`。起点が分からなければ ---。 */
export function driveDateText(startMs, sec) {
  if (!Number.isFinite(startMs) || !Number.isFinite(sec)) return "---";
  const p = Object.fromEntries(DATE_TIME.formatToParts(startMs + sec * 1000).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}(${p.weekday}) ${p.hour}:${p.minute}:${p.second}`;
}

/** ハンドル角。左が正(`cockpit-model.js` の約束)なので、向きは文字で書く。 */
export function steerText(deg) {
  if (!Number.isFinite(deg)) return "---";
  const n = Math.round(Math.abs(deg));
  return n === 0 ? "0°" : `${deg > 0 ? "左" : "右"}${n}°`;
}

/**
 * 出力の文字を黄色にするか。前後の kW は負が回生。
 * 後退の駆動はトルクが負でも出力は正なので、トルクの符号では決めない。
 */
export const isRegenKw = (kw) => kw.verified && Number.parseFloat(kw.text) < 0;

/** 電池の文字を黄色にするか。電池の kW は正が充電。 */
export const isChargingKw = (kw) => kw.verified && Number.parseFloat(kw.text) > 0;

/** 計器に値が無いときの案内。読んでいる途中を「なし」と出すと、記録が無いように見えてしまう。 */
export const canNoticeText = (state) =>
  state === "loading" ? "CAN 読み込み中…" : state === "failed" ? "CAN を読み込めませんでした" : "CAN なし";

/**
 * パネルを `root` の中に組み立てる。
 *
 * 返り値の `update(sample, tSec)` を再生ループから毎フレーム呼ぶ。`sample` は
 * `sampleCockpitAt` の戻り値(CAN が無い・範囲外なら null)。
 * `onJump(ms)` は走行日時から時刻が指定されたときに呼ぶ(jump-form.js)。
 */
export function createCockpitPanel(root, { onJump = async () => ({ ok: false }) } = {}) {
  root.classList.add("cockpit-panel");
  root.innerHTML = HTML;

  const el = {};
  for (const node of root.querySelectorAll("[data-cp]")) el[node.dataset.cp] = node;
  el.power.closest(".cp-cell").title = "負が放電、正が充電";
  el.soc.closest(".cp-cell").title = "電池そのものの充電率(CAN の値)。車の絵の % は実車のディスプレイの目盛りへの換算";

  const car = createSkeletonCar(el.car);
  const elevation = createElevationChart(el.elev);
  // 文字を毎フレーム書き換えると無駄な再レイアウトが起きるので、変化したときだけ書く。
  const lastText = new Map();
  let peakKmh = 0;
  let startMs = NaN;
  let lastSec = 0;
  createJumpForm({ button: el.date, form: el.jump, currentMs: () => startMs + lastSec * 1000, onJump });

  function setText(node, text) {
    if (lastText.get(node) === text) return;
    lastText.set(node, text);
    node.textContent = text;
  }

  /** `CockpitValue` を 1 つ描く。`verified` が false ならグレーにする。 */
  function setValue(node, v, suffix = "") {
    setText(node, v.text + suffix);
    node.classList.toggle("cp-unverified", !v.verified);
  }

  /** 文字は枠の**幅**に追従させる(縦に合わせると細長い枠で巨大になる)。 */
  function resize() {
    const panelW = root.clientWidth;
    if (panelW > 0) root.style.fontSize = `${Math.max(8, Math.min(18, panelW * 0.034))}px`;
  }

  /** セッションを切り替えたら最高速度と残像を捨てる。`driveStartMs` は再生 0 秒の時刻(epoch ms)。 */
  function reset(driveStartMs) {
    startMs = driveStartMs;
    peakKmh = 0;
    car.reset();
    elevation.setProfile(null, "読み込み中…");
    lastText.clear();
    setCanState("done");
  }

  function update(sample, tSec) {
    const m = cockpitModelOf(sample);
    lastSec = tSec;
    el.nocan.classList.toggle("cp-on", !m.hasCan);
    setText(el.clock, clockText(tSec));
    setText(el.date, driveDateText(startMs, tSec));

    if (m.speed.verified && m.speedKmh > peakKmh) peakKmh = m.speedKmh;
    setText(el.peak, `最高 ${Math.round(peakKmh)}`);
    setValue(el.speed, m.speed);

    setValue(el.shift, m.shift);
    el.shift.classList.toggle("cp-reverse", m.shift.text === "R");
    el.epedal.classList.toggle("cp-epedal-on", m.ePedal);

    setValue(el.volt, m.battery.volt);
    setValue(el.amp, m.battery.amp);
    setValue(el.soc, m.battery.soc);
    setValue(el.erpm, m.engineRpm);
    setValue(el.power, m.battery.power);
    el.power.classList.toggle("cp-charge", isChargingKw(m.battery.power));

    setValue(el["front-kw"], m.front.kw, " kW");
    el["front-kw"].classList.toggle("cp-charge", isRegenKw(m.front.kw));
    setValue(el["front-tq"], m.front.torque);
    setValue(el["front-rpm"], m.front.rpm);
    setValue(el["rear-kw"], m.rear.kw, " kW");
    el["rear-kw"].classList.toggle("cp-charge", isRegenKw(m.rear.kw));
    setValue(el["rear-tq"], m.rear.torque);
    setValue(el["rear-rpm"], m.rear.rpm);
    // 12bit の上限(±511.75Nm)に近い値は読み違いか飽和の疑いがあるので印を出す。
    el["front-tq"].classList.toggle("cp-saturated", m.front.saturated);
    el["rear-tq"].classList.toggle("cp-saturated", m.rear.saturated);

    setValue(el.coolant, m.coolant);
    setValue(el.oil, m.oil);
    setValue(el.intake, m.intake);
    setValue(el.load, m.load);
    const steer = m.hasCan ? sample.steeringDeg : NaN;
    setValue(el.steer, { text: steerText(steer), verified: Number.isFinite(steer) });

    car.update(sample, tSec * 1000, m.axleRatio);
    elevation.update(tSec);
  }

  /** CAN の読み込みの状態を伝える。"loading" / "failed" / "done"。値が無い間の案内の文字が変わる。 */
  function setCanState(state) {
    setText(el.nocan, canNoticeText(state));
    el.nocan.classList.toggle("cp-loading", state === "loading");
  }

  /** 高低差の図を差し替える。null なら「標高のデータなし」。`onSeek(秒)` は図を押したときに呼ぶ。 */
  function setElevation(profile, tSec, onSeek = null) {
    elevation.setProfile(profile, "標高のデータなし", onSeek);
    elevation.update(tSec);
  }

  resize();
  // セッションを開く前でも「CAN なし」の見た目で出しておく(空の箱にしない)。
  update(null, 0);
  return { update, resize, reset, setCanState, setElevation };
}
