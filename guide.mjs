// guide.mjs — 目の写り方から、声で何を案内するかを決める(画面を使わない)
export const CENTRE = 0.25;  // 目の中心が、映像の真ん中からこの割合より外れたら、動かしてもらう(外れている間は撮らない)
export const TOO_BIG = 0.6;  // 目の横幅が、映像の短い辺のこの割合より大きければ、離してもらう

const offset = (m, vw, vh) => [m.center.x / vw - 0.5, m.center.y / vh - 0.5];
// 撮ってはいけない位置か(真ん中から外れている、近すぎる)
export function misplaced(m, vw, vh) {
  const [dx, dy] = offset(m, vw, vh);
  return Math.max(Math.abs(dx), Math.abs(dy)) > CENTRE || m.rel > TOO_BIG;
}

// m: 目の位置と大きさ(映像の画素)、why: 判定の結果。返すのは voice/phrases.json の名前
// 外側カメラは自分を向いているので、絵の右側にある目は、使う人から見て左へ端末を動かすと真ん中に来る
export function where(m, vw, vh, why, opt) {
  if (!m) return "noface";
  const [dx, dy] = offset(m, vw, vh);
  if (Math.max(Math.abs(dx), Math.abs(dy)) > CENTRE) {
    if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? "left" : "right";
    return dy > 0 ? "down" : "up";
  }
  if (m.rel > TOO_BIG || why === "out") return "far";
  if (why === "small" || (why === "hold" && m.rel < opt.near)) return "near";
  if (why === "closed") return "open";
  if (why === "nocontour") return "far";   // 近すぎて輪郭が出ない時は、顔が映る所まで離してもらう
  return "still";
}

// いつ言うか: 同じ状態が少し続いたら言う。言っている間は黙り、同じことは間を空ける
export function createAnnouncer({ settle = 500, repeat = 4000, gap = 300 } = {}) {
  let pending = null, since = 0, last = null, lastAt = -Infinity, until = 0;
  return {
    reset() { pending = null; last = null; lastAt = -Infinity; until = 0; },
    spoke(t, key, ms) { last = key; lastAt = t; until = t + ms; pending = null; },
    next(t, key) {
      if (key !== pending) { pending = key; since = t; }
      if (t < until + gap || t - since < settle) return null;
      if (key === last && t - lastAt < repeat) return null;
      return key;
    },
  };
}
