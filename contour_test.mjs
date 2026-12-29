// 作り物の目の絵(位置が分かっている)で、合わせ直しが正しい所に寄るかを確かめる
import { refine, FIT } from "./contour.mjs";
let ng = 0;
const check = (name, cond, detail = "") => { console.log((cond ? "OK " : "NG ") + name + (cond ? "" : "  <- " + detail)); if (!cond) ng++; };
const W = 1400, H = 840;
let seed = 1;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
// 目: 中心 (700, 420)、目尻から目頭まで 700 画素。roll だけ傾ける。flip で目尻が右
function eye({ roll = 0, flip = false, plain = false } = {}) {
  const half = 350, cos = Math.cos(roll), sin = Math.sin(roll);
  const world = (u, v) => ({ x: 700 + u * cos - v * sin, y: 420 + u * sin + v * cos });
  const top = (u) => -150 * (1 - (u / half) ** 2), bottom = (u) => 100 * (1 - (u / half) ** 2);
  const iris = { u: 25, v: -10, r: 145 }, pupil = { u: 29, v: -14, r: 55 }, light = { u: -5, v: -45, r: 18 };
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = (x - 700) * cos + (y - 420) * sin, v = -(x - 700) * sin + (y - 420) * cos;
    let c = [200, 160, 135];
    if (Math.abs(u) < half && v > top(u) && v < bottom(u)) {
      c = [225, 216, 210];
      if (Math.hypot(u - iris.u, v - iris.v) < iris.r) c = [92, 55, 36];
      if (!plain && Math.hypot(u - pupil.u, v - pupil.v) < pupil.r) c = [24, 17, 14];
      if (Math.hypot(u - light.u, v - light.v) < light.r) c = [250, 250, 250];
    }
    if (Math.abs(u) < half && (Math.abs(v - top(u)) < 7 || Math.abs(v - bottom(u)) < 3)) c = [70, 45, 38];
    const p = (y * W + x) * 4, noise = (random() - 0.5) * 20;
    rgba[p] = c[0] + noise; rgba[p + 1] = c[1] + noise; rgba[p + 2] = c[2] + noise; rgba[p + 3] = 255;
  }
  const side = flip ? -1 : 1;   // 目尻(0番)は u = -side*half
  const us = [], points = [];
  for (let i = 0; i <= 8; i++) us.push(-side * half * Math.cos((i * Math.PI) / 8));
  for (let i = 0; i < 16; i++) {
    const u = i <= 8 ? us[i] : us[16 - i], v = i === 0 || i === 8 ? 0 : i < 8 ? bottom(u) : top(u);
    points.push(world(u, v));
  }
  // モデルの出す点は、少し小さく、ずれている
  const model = points.map((p) => ({ x: 700 + (p.x - 700) * 0.94 + 16, y: 420 + (p.y - 420) * 0.94 - 13 }));
  const circle = (c) => ({ ...world(c.u, c.v), r: c.r });
  const rim = [];
  for (let u = -half; u <= half; u++) rim.push(world(u, top(u)), world(u, bottom(u)));
  return { rgba, points, rim, model, iris: circle(iris), pupil: circle(pupil) };
}
const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
for (const [name, options] of [["まっすぐな目", {}], ["反対の目(目尻が右)", { flip: true }], ["傾いた目", { roll: 0.2 }]]) {
  const t = eye(options), r = refine(t.rgba, W, H, t.model);
  const before = Math.max(far(t.model[0], t.points[0]), far(t.model[8], t.points[8]));
  const corners = Math.max(far(r.outer, t.points[0]), far(r.inner, t.points[8]));
  check(name + ": 目尻と目頭が合う(前 " + before.toFixed(0) + " → 後 " + corners.toFixed(0) + " 画素)", corners <= 18 && r.fitted, JSON.stringify([r.outer, r.inner]));
  const lids = r.points.reduce((s, p, i) => s + Math.min(...t.rim.map((q) => far(p, q))), 0) / 16;
  check(name + ": まぶたの 16 点が縁に寄る(平均 " + lids.toFixed(0) + " 画素)", lids <= 9);
  check(name + ": 黒目の中心と大きさが合う(" + far(r.iris, t.iris).toFixed(1) + " / " + (r.iris.r - t.iris.r).toFixed(1) + " 画素)", far(r.iris, t.iris) <= 7 && Math.abs(r.iris.r - t.iris.r) <= 7, JSON.stringify(r.iris));
  check(name + ": 瞳の中心と大きさが合う", !!r.pupil && far(r.pupil, t.pupil) <= 7 && Math.abs(r.pupil.r - t.pupil.r) <= 7, JSON.stringify(r.pupil));
}
const half = eye(), h = refine(half.rgba, W, H, half.model, null, { ...FIT, work: 300 });
check("半分に縮めて調べても、同じように合う", Math.max(far(h.outer, half.points[0]), far(h.inner, half.points[8])) <= 18 && far(h.iris, half.iris) <= 7 && Math.abs(h.iris.r - half.iris.r) <= 7 && !!h.pupil && Math.abs(h.pupil.r - half.pupil.r) <= 7, JSON.stringify([h.outer, h.inner, h.iris, h.pupil]));
const crop = (rgba, x0, x1) => { const out = new Uint8ClampedArray((x1 - x0) * H * 4); for (let y = 0; y < H; y++) out.set(rgba.subarray((y * W + x0) * 4, (y * W + x1) * 4), y * (x1 - x0) * 4); return out; };
for (const [name, x0, x1] of [["左の端", 420, 1400], ["右の端", 0, 980]]) {
  const t = eye(), c = refine(crop(t.rgba, x0, x1), x1 - x0, H, t.model.map((p) => ({ x: p.x - x0, y: p.y })));
  check(name + "が画像の外にある時は、切れていると分かる", !!c && c.cut, JSON.stringify(c && [c.outer, c.inner]));
}
const whole = eye();
check("目が全部入っている時は、切れているとしない", refine(whole.rgba, W, H, whole.model).cut === false);
// 目のモデルが端の位置を大きく間違えても、まぶたの境目の線から端を決める
for (const k of [0.75, 1.2]) {
  const t = eye(), off = t.model.map((p) => ({ x: 700 + (p.x - 700) * k, y: p.y })), c = refine(t.rgba, W, H, off);
  const before = Math.max(far(off[0], t.points[0]), far(off[8], t.points[8])), after = Math.max(far(c.outer, t.points[0]), far(c.inner, t.points[8]));
  check("モデルの端が大きくずれていても、線から端が決まる(前 " + before.toFixed(0) + " → 後 " + after.toFixed(0) + " 画素)", after <= 18, JSON.stringify([c.outer, c.inner]));
}
const none = eye({ plain: true }), r = refine(none.rgba, W, H, none.model);
check("瞳が黒目と見分けられない時は、瞳を出さない", r.pupil === null && !!r.iris, JSON.stringify(r.pupil));
console.log(ng ? "\n失敗: " + ng : "\nすべて OK");
process.exit(ng ? 1 : 0);
