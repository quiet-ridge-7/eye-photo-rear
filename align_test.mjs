import { verdict, plan, moved } from "./align.mjs";
let ng = 0;
const check = (name, cond, detail = "") => { console.log((cond ? "OK " : "NG ") + name + (cond ? "" : "  <- " + detail)); if (!cond) ng++; };
const eye = (span, cut = false) => ({ cut, outer: { x: 1000 - span / 2, y: 500 }, inner: { x: 1000 + span / 2, y: 500 } });
check("A1 合格", verdict(eye(900), 800, 3024, 4032) === null);
check("A2 輪郭が出ない時は、撮り直し", verdict(null, 800, 3024, 4032) === "retry");
check("A3 端が切れていたら、そう言う", verdict(eye(900, true), 800, 3024, 4032) === "cut");
check("A4 小さい時は「近づけて」、大きすぎる時は「離して」", verdict(eye(400), 400, 3024, 4032) === "near" && verdict(eye(2400), 1800, 3024, 4032) === "far");
check("A5 撮る前の大きさと違いすぎる結果は信じない", verdict(eye(300), 800, 3024, 4032) === "retry" && verdict(eye(1900), 800, 3024, 4032) === "retry");
check("A7 線から端が決まらなかった時は、撮り直し", verdict({ ...eye(900), fitted: false }, 800, 3024, 4032) === "retry");
const near = (p, x, y) => Math.abs(p.x - x) < 1 && Math.abs(p.y - y) < 1;
for (const [name, a, b] of [["傾いていても", { x: 200, y: 300 }, { x: 800, y: 420 }], ["目尻が右でも", { x: 800, y: 380 }, { x: 200, y: 300 }]]) {
  const p = plan(a, b), c = moved({ points: [a, b], outer: a, inner: b, iris: { x: 500, y: 350, r: 90 }, pupil: null }, p.map);
  const [l, r] = c.outer.x < c.inner.x ? [c.outer, c.inner] : [c.inner, c.outer];
  check("A6 " + name + "、目尻と目頭は左右の 1/6 と 5/6 の同じ高さになる(裏返さない)", near(l, p.w / 6, p.h / 2) && near(r, (p.w * 5) / 6, p.h / 2) && (a.x < b.x) === (c.outer.x < c.inner.x) && c.iris.r === 90, JSON.stringify([p.w, p.h, l, r]));
}
console.log(ng ? "\n失敗: " + ng : "\nすべて OK");
process.exit(ng ? 1 : 0);
