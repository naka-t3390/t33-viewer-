// 「走行日時」を押すと開く、日時を指定して移動する小さな入力欄。
// 記録を探して開くのは呼び出し側(app.js)。ここは入力と結果の表示だけを持つ。
import { parseJumpInput, dateTextOf, timeTextOf } from "./time-jump.js";

const HTML = `
<label>日付 <input type="date" data-jump="date" required></label>
<label>時刻 <input type="time" step="1" data-jump="time" required></label>
<div class="cp-jump-actions"><button type="submit" data-jump="go">移動</button><button type="button" data-jump="close">閉じる</button></div>
<p data-jump="note" role="status"></p>
<div class="cp-jump-near" data-jump="near"></div>`;

/**
 * @param {object} o
 * @param {HTMLElement} o.button 開閉するボタン(走行日時)
 * @param {HTMLFormElement} o.form 入力欄を入れる form
 * @param {() => number} o.currentMs 今の再生位置(epoch ms。分からなければ NaN)
 * @param {(ms: number) => Promise<{ok: boolean, message?: string, near?: number[]}>} o.onJump
 *   移動する。near は近い記録の開始時刻で、押すとそこへ移るボタンになる
 */
export function createJumpForm({ button, form, currentMs, onJump }) {
  form.innerHTML = HTML;
  const el = {};
  for (const node of form.querySelectorAll("[data-jump]")) el[node.dataset.jump] = node;

  function setOpen(open) {
    form.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (!open) return;
    el.note.textContent = "";
    showNear([]);
    const ms = currentMs();
    if (Number.isFinite(ms)) {
      el.date.value = dateTextOf(ms);
      el.time.value = timeTextOf(ms);
    }
    el.time.focus();
  }

  /** 近い記録の開始時刻をボタンで並べる。空なら何も出さない。 */
  function showNear(times) {
    el.near.replaceChildren(...times.flatMap((ms, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = timeTextOf(ms);
      b.addEventListener("click", () => {
        el.date.value = dateTextOf(ms);
        el.time.value = timeTextOf(ms);
        return jump(ms);
      });
      return i === 0 ? ["近い記録の開始: ", b] : [b];
    }));
  }

  button.addEventListener("click", () => setOpen(form.hidden));
  el.close.addEventListener("click", () => { setOpen(false); button.focus(); });
  form.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { setOpen(false); button.focus(); }
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const ms = parseJumpInput(el.date.value, el.time.value);
    if (ms === null) { showNear([]); el.note.textContent = "日付と時刻を正しく入れてください"; return; }
    await jump(ms);
  });

  async function jump(ms) {
    el.go.disabled = true;
    showNear([]);
    el.note.textContent = "記録を探しています…";
    try {
      const r = await onJump(ms);
      if (r.ok) setOpen(false);
      else { el.note.textContent = r.message || "移動できませんでした"; showNear(r.near || []); }
    } catch (err) {
      el.note.textContent = `移動できませんでした: ${err && err.message ? err.message : err}`;
    } finally {
      el.go.disabled = false;
    }
  }
  setOpen(false);
}
