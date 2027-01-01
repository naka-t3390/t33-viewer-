// 日時の入力欄。ブラウザを使わず、jump-form.js が実際に触る DOM API だけを模す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createJumpForm } from "../js/jump-form.js";

function makeEl(name) {
  const on = {};
  return {
    dataset: { jump: name }, value: "", textContent: "", hidden: false, disabled: false, attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    focus() {},
    children: [],
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(type, fn) { on[type] = fn; },
    fire: (type, e = {}) => on[type]({ preventDefault() {}, ...e }),
  };
}

const buttonsOf = (el) => el.near.children.filter((c) => typeof c !== "string");
globalThis.document = { createElement: makeEl };

function setup(onJump, currentMs = Date.parse("2026-12-29T10:02:11+09:00")) {
  const el = Object.fromEntries(["date", "time", "go", "close", "note", "near"].map((n) => [n, makeEl(n)]));
  const form = makeEl("form");
  form.querySelectorAll = () => Object.values(el);
  const button = makeEl("button");
  createJumpForm({ button, form, currentMs: () => currentMs, onJump });
  return { el, form, button };
}

test("初めは閉じていて、押すと今の再生位置が入った状態で開く", () => {
  const { el, form, button } = setup(async () => ({ ok: true }));
  assert.equal(form.hidden, true);
  button.fire("click");
  assert.equal(form.hidden, false);
  assert.deepEqual([el.date.value, el.time.value], ["2026-12-29", "10:02:11"]);
});
test("再生位置が分からなければ空のまま開く", () => {
  const { el, button } = setup(async () => ({ ok: true }), NaN);
  button.fire("click");
  assert.equal(el.date.value, "");
});
test("移動できたら閉じる。渡す時刻は日本時間", async () => {
  let got = null;
  const { el, form, button } = setup(async (ms) => { got = ms; return { ok: true }; });
  button.fire("click");
  el.time.value = "09:36:02";
  await form.fire("submit");
  assert.equal(got, Date.parse("2026-12-29T09:36:02+09:00"));
  assert.equal(form.hidden, true);
});
test("移動できなければ開いたまま理由を出し、もう一度押せる", async () => {
  const { el, form, button } = setup(async () => ({ ok: false, message: "この時刻の記録はありません" }));
  button.fire("click");
  await form.fire("submit");
  assert.equal(form.hidden, false);
  assert.equal(el.note.textContent, "この時刻の記録はありません");
  assert.equal(el.go.disabled, false);
});
test("おかしな入力では移動を呼ばない", async () => {
  let called = false;
  const { el, form, button } = setup(async () => { called = true; return { ok: true }; });
  button.fire("click");
  el.date.value = "";
  await form.fire("submit");
  assert.equal(called, false);
  assert.match(el.note.textContent, /正しく/);
});
test("探している途中で失敗しても、理由を出して操作を戻す", async () => {
  const { el, form, button } = setup(async () => { throw new Error("通信エラー"); });
  button.fire("click");
  await form.fire("submit");
  assert.match(el.note.textContent, /通信エラー/);
  assert.equal(el.go.disabled, false);
});
test("Esc で閉じる", () => {
  const { form, button } = setup(async () => ({ ok: true }));
  button.fire("click");
  form.fire("keydown", { key: "Escape" });
  assert.equal(form.hidden, true);
});
test("近い記録はボタンで出て、押すとその開始時刻へ移って閉じる", async () => {
  const near = ["07:42:20", "09:11:10"].map((t) => Date.parse(`2026-12-29T${t}+09:00`));
  const asked = [];
  const { el, form, button } = setup(async (ms) => {
    asked.push(ms);
    return near.includes(ms) ? { ok: true } : { ok: false, message: "ありません", near };
  });
  button.fire("click");
  await form.fire("submit");
  assert.deepEqual(buttonsOf(el).map((b) => b.textContent), ["07:42:20", "09:11:10"]);
  await buttonsOf(el)[1].fire("click");
  assert.equal(asked.at(-1), near[1]);
  assert.equal(el.time.value, "09:11:10");
  assert.equal(form.hidden, true);
});
test("開き直すと、前に出した近い記録は消えている", async () => {
  const { el, form, button } = setup(async () => ({ ok: false, near: [Date.parse("2026-12-29T07:42:20+09:00")] }));
  button.fire("click");
  await form.fire("submit");
  button.fire("click");
  button.fire("click");
  assert.equal(buttonsOf(el).length, 0);
});
