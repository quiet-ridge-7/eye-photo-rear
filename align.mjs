// align.mjs — 撮ったコマが使えるかを確かめ、目尻と目頭がいつも同じ位置になるように切り出す(画面を使わない)
export const ALIGN = {
  span: 2 / 3,          // 目尻〜目頭が、画像の横幅のこの割合になる
  ratio: 0.6,           // 画像の縦 ÷ 横
  small: 0.15,          // 目尻〜目頭が、映像の短い辺のこの割合より小さければ「近づけて」
  big: 0.65,            // この割合より大きければ「離して」
  believe: [0.6, 2],    // 撮る前に測った目の横幅の、この範囲に入らない結果は信じない
};

// 合格なら null。だめなら、言う言葉(voice/phrases.json の名前)
export function verdict(contour, size, vw, vh, opt = ALIGN) {
  if (!contour) return "retry";
  if (contour.cut) return "cut";
  if (contour.fitted === false) return "retry";   // まぶたの線から端が決まらなかった
  const span = Math.hypot(contour.inner.x - contour.outer.x, contour.inner.y - contour.outer.y);
  if (!(span >= opt.believe[0] * size && span <= opt.believe[1] * size)) return "retry";
  const rel = span / Math.min(vw, vh);
  return rel < opt.small ? "near" : rel > opt.big ? "far" : null;
}

// 目尻と目頭を水平にそろえる回し方。map は、元の画像の点を、切り出した画像の点に移す
export function plan(outer, inner, opt = ALIGN) {
  const [a, b] = outer.x <= inner.x ? [outer, inner] : [inner, outer];
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(span > 4)) return null;
  const angle = Math.atan2(b.y - a.y, b.x - a.x), cos = Math.cos(angle), sin = Math.sin(angle);
  const w = Math.round(span / opt.span), h = Math.round(w * opt.ratio), mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const map = (p) => ({ x: w / 2 + (p.x - mid.x) * cos + (p.y - mid.y) * sin, y: h / 2 - (p.x - mid.x) * sin + (p.y - mid.y) * cos });
  return { w, h, span, angle, mid, map };
}
export function moved(contour, map) {
  const circle = (c) => c && { ...map(c), r: c.r };
  return { ...contour, points: contour.points.map(map), outer: map(contour.outer), inner: map(contour.inner), iris: circle(contour.iris), pupil: circle(contour.pupil) };
}
