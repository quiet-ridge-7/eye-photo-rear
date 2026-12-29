// contour.mjs — 撮れた画像の上で、瞳、黒目、まぶた(16点)、目尻と目頭を、画像処理で推定する(画面を使わない)
// 出発点は目のモデルの16点と黒目の5点。モデルの大きさは当てにならないので、黒目の中心だけを頼りに、大きさは画像から決める
// 16点の順: 0 = 目の端、1〜7 = 下まぶた、8 = 反対の端、9〜15 = 上まぶた
export const FIT = {
  work: 460,               // 画像の横幅がこの画素ぐらいになるように縮めて調べる(ざらつきも減る)
  iris: [0.055, 0.27],     // 黒目の半径の範囲(画像の横幅の何倍か)
  edge: 0.02,              // 目の端が、画像の端からこの割合より近ければ「切れている」
  pupil: [0.13, 0.5],      // 瞳の半径の範囲(黒目の半径の何倍か)
  pupilMin: 6,             // 瞳の縁の明るさの差がこれ未満なら、見分けられないとする
  dark: 0.66,              // 目頭・目尻の判定: 周りの皮膚の明るさの、この割合より暗い所は目の中
};

// 画素を k×k ずつ平均して縮め、明るさと赤の面を作る
function planes(rgba, w, h, k) {
  const W = Math.floor(w / k), H = Math.floor(h / k), gray = new Float32Array(W * H), red = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) { const p = ((y * k + j) * w + x * k + i) * 4; r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2]; }
    const n = k * k;
    gray[y * W + x] = (0.299 * r + 0.587 * g + 0.114 * b) / n; red[y * W + x] = r / n;
  }
  return { gray, red, w: W, h: H };
}
function sample(data, w, h, x, y) {
  if (x < 0 || y < 0 || x > w - 1.001 || y > h - 1.001) return NaN;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, p = y0 * w + x0;
  return data[p] * (1 - fx) * (1 - fy) + data[p + 1] * fx * (1 - fy) + data[p + w] * (1 - fx) * fy + data[p + w + 1] * fx * fy;
}
// 最小二乗で、曲線 v = c0 + c1 t + c2 t^2 (+ c3 t^3) を当てる。n は係数の数
function fitCurve(points, n) {
  const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  for (const [t, v] of points) {
    const row = [1, t, t * t, t * t * t].slice(0, n);
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i][j] += row[i] * row[j]; A[i][n] += row[i] * v; }
  }
  for (let i = 0; i < n; i++) {
    let best = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[best][i])) best = r;
    [A[i], A[best]] = [A[best], A[i]];
    for (let r = 0; r < n; r++) if (r !== i && A[i][i]) { const f = A[r][i] / A[i][i]; for (let j = i; j <= n; j++) A[r][j] -= f * A[i][j]; }
  }
  const c = A.map((row, i) => (row[i] ? row[n] / row[i] : 0));
  return (t) => c.reduceRight((sum, v) => sum * t + v, 0);
}
// 大きく外れた点(反射やしわを拾った点)を除きながら当て直す
function fitRobust(points, n, limit) {
  let list = points, f = fitCurve(list, n);
  for (let pass = 0; pass < 2; pass++) {
    const miss = list.map(([t, v]) => Math.abs(f(t) - v)), median = [...miss].sort((a, b) => a - b)[miss.length >> 1];
    const kept = list.filter((_, i) => miss[i] <= Math.max(2.5 * median, limit));
    if (kept.length < n + 3) break;
    list = kept; f = fitCurve(list, n);
  }
  return f;
}
const trimmed = (values) => {   // 大きい方と小さい方を除いた平均(反射の光やまつ毛に引っ張られない)
  values.sort((a, b) => a - b);
  const from = Math.floor(values.length * 0.2), to = Math.ceil(values.length * 0.8);
  let sum = 0;
  for (let i = from; i < to; i++) sum += values[i];
  return sum / (to - from);
};

export function refine(rgba, w, h, outline, irisPoints = null, opt = FIT) {
  const span = Math.hypot(outline[8].x - outline[0].x, outline[8].y - outline[0].y);
  if (!(span > 40)) return null;
  const k = Math.max(1, Math.floor(w / opt.work)), img = planes(rgba, w, h, k);
  const toWork = (p) => ({ x: (p.x - (k - 1) / 2) / k, y: (p.y - (k - 1) / 2) / k });
  const toFull = (p) => ({ x: p.x * k + (k - 1) / 2, y: p.y * k + (k - 1) / 2 });
  const pts = outline.map(toWork), W = span / k;
  // 目の向き: e は絵の左→右、n は下向き
  const left = pts[0].x <= pts[8].x ? pts[0] : pts[8], right = left === pts[0] ? pts[8] : pts[0];
  const length = Math.hypot(right.x - left.x, right.y - left.y);
  const e = { x: (right.x - left.x) / length, y: (right.y - left.y) / length }, n = { x: -e.y, y: e.x };
  const mean = (list) => ({ x: list.reduce((s, p) => s + p.x, 0) / list.length, y: list.reduce((s, p) => s + p.y, 0) / list.length });
  const start = irisPoints?.length ? toWork(mean(irisPoints)) : mean(pts);

  // 円の縁の、内側と外側の明るさの差(外が明るいほど大きい)
  const differences = (data, cx, cy, r, gap, directions, open) => {
    const values = [];
    for (const [ax, ay] of directions) {
      const xo = cx + ax * (r + gap), yo = cy + ay * (r + gap), xi = cx + ax * (r - gap), yi = cy + ay * (r - gap);
      if (open && (!open(xo, yo) || !open(xi, yi))) continue;
      const v = sample(data, img.w, img.h, xo, yo) - sample(data, img.w, img.h, xi, yi);
      if (v === v) values.push(v);
    }
    return values;
  };
  const direction = (deg) => { const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180); return [c * e.x + s * n.x, c * e.y + s * n.y]; };
  // 中心と半径を、大まかに探してから詰める
  const search = (score, cx, cy, shift, step, r0, r1, rstep) => {
    const scan = (x0, y0, reach, by, lo, hi, rby) => {
      let best = { score: -Infinity, x: x0, y: y0, r: (lo + hi) / 2 };
      for (let dy = -reach; dy <= reach; dy += by) for (let dx = -reach; dx <= reach; dx += by) for (let r = lo; r <= hi; r += rby) {
        const s = score(x0 + dx, y0 + dy, r);
        if (s > best.score) best = { score: s, x: x0 + dx, y: y0 + dy, r };
      }
      return best;
    };
    const rough = scan(cx, cy, shift, step, r0, r1, rstep);
    if (rough.score === -Infinity) return rough;
    const fine = scan(rough.x, rough.y, step, 0.5, Math.max(r0, rough.r - rstep), rough.r + rstep, 0.5);
    return fine.score === -Infinity ? rough : fine;
  };
  const gap = Math.max(1.5, 0.005 * img.w), around = [];
  for (let t = 0; t < 360; t += 8) around.push(direction(t));

  // 黒目: モデルの黒目の中心の近くで、左右の縁が「内が暗く、外が明るい」円
  const arcs = (from, to, by) => {   // 右側の弧と、左側の弧
    const east = [], west = [];
    for (let t = from; t <= to; t += by) { east.push(direction(t)); west.push(direction(180 - t)); }
    return [east, west];
  };
  // 片側の縁だけに合う円(黒目の中の小さい円など)は選ばないように、弱い方の側を重く見る
  const limbus = (open, sides, width = gap * 1.5) => (x, y, r) => {
    const got = sides.map((directions) => { const values = differences(img.gray, x, y, r, width, directions, open); return values.length >= directions.length * 0.4 ? trimmed(values) : null; }).filter((v) => v !== null);
    if (!got.length) return -Infinity;
    return got.length === 2 ? 0.7 * Math.min(...got) + 0.3 * Math.max(...got) : 0.8 * got[0];
  };
  let iris = search(limbus(null, arcs(-25, 45, 5)), start.x, start.y, Math.round(0.09 * img.w), 3, opt.iris[0] * img.w, opt.iris[1] * img.w, 3);
  if (iris.score === -Infinity) return null;

  // 瞳: 黒目の中の、いちばん暗い丸
  const darkness = (x, y, r) => {
    let sum = 0, count = 0;
    for (let i = 0; i < around.length; i += 3) for (const f of [0.3, 0.65]) { const v = sample(img.red, img.w, img.h, x + around[i][0] * r * f, y + around[i][1] * r * f); if (v === v) { sum += v; count++; } }
    return count ? sum / count : 255;
  };
  const found = search((x, y, r) => {
    const values = differences(img.red, x, y, r, gap, around);
    return values.length >= around.length * 0.8 ? trimmed(values) - 0.5 * darkness(x, y, r) : -Infinity;
  }, iris.x, iris.y, Math.round(0.24 * iris.r), 2, opt.pupil[0] * iris.r, opt.pupil[1] * iris.r, 2);
  let pupil = null;
  if (found.score > -Infinity) {
    const values = differences(img.red, found.x, found.y, found.r, gap, around);
    if (trimmed([...values]) >= opt.pupilMin && values.filter((v) => v > opt.pupilMin / 2).length >= values.length * 0.65) pupil = found;
  }

  // まぶた: 黒目の半径を物差しにして、明るさが変わる所に沿う放物線を探す
  const R = iris.r;
  const xy = (u, v) => ({ x: iris.x + u * e.x + v * n.x, y: iris.y + u * e.y + v * n.y });
  const uv = (p) => ({ u: (p.x - iris.x) * e.x + (p.y - iris.y) * e.y, v: (p.x - iris.x) * n.x + (p.y - iris.y) * n.y });
  const d = Math.max(1.5, 0.05 * R);
  // 上まぶたは「上が明るく、下が暗い」、下まぶたは「下が明るい」(白目の所は逆もあるので、少し認める)
  const step = (u, v, sign) => {
    const p = xy(u, v), below = sample(img.gray, img.w, img.h, p.x + n.x * d, p.y + n.y * d), above = sample(img.gray, img.w, img.h, p.x - n.x * d, p.y - n.y * d);
    if (below !== below || above !== above) return NaN;
    // 明るさの「比」で見る(皮膚どうしの境目より、暗いまつ毛の際を選ぶ)
    const change = 80 * Math.log(sign < 0 ? (above + 12) / (below + 12) : (below + 12) / (above + 12));
    return change > 0 ? change : -0.3 * change;
  };
  const columns = Array.from({ length: 29 }, (_, i) => (-1.6 + (3.2 * i) / 28) * R);
  const lid = (sign, indices) => {
    const hint = fitCurve(indices.map((i) => { const q = uv(pts[i]); return [q.u / R, q.v / R]; }), 3);
    let best = { score: -Infinity, c0: sign * 0.8, c1: 0, c2: -sign * 0.15 };
    const tried = (c0, c1, c2) => {
      let away = 0;
      const values = [];
      for (const u of columns) {
        const t = u / R, v = c0 + c1 * t + c2 * t * t, got = step(u, v * R, sign);
        if (got === got) values.push(got);
        away += Math.min(1, Math.abs(v - hint(t)));
      }
      if (values.length < columns.length * 0.5) return;
      const score = trimmed(values) - 12 * (away / columns.length) ** 2;   // 目のモデルの線から離れすぎない
      if (score > best.score) best = { score, c0, c1, c2 };
    };
    const lo = sign < 0 ? -1.45 : 0.45;
    for (let c0 = lo; c0 <= lo + 1.05; c0 += 0.05) for (let c1 = -0.3; c1 <= 0.3; c1 += 0.05) for (let m = 0.04; m <= 0.4; m += 0.03) tried(c0, c1, -sign * m);
    const parabola = (u) => (best.c0 + best.c1 * (u / R) + best.c2 * (u / R) ** 2) * R;
    // 放物線の近くで、縦ごとに一番変わる所を拾う
    const picked = [];
    for (const u of columns) {
      let top = 0, where = null;
      for (let dv = -0.14 * R; dv <= 0.14 * R; dv += 0.5) { const got = step(u, parabola(u) + dv, sign) * Math.exp(-((dv / (0.14 * R)) ** 2)); if (got > top) { top = got; where = parabola(u) + dv; } }
      if (where !== null) picked.push([u / R, where / R]);
    }
    if (picked.length < 12) return { picked: [], parabola };
    const simple = fitRobust(picked, 3, 0.02);
    return { picked, parabola: (u) => simple(u / R) * R };
  };
  const lower = lid(1, [1, 2, 3, 4, 5, 6, 7]), upper = lid(-1, [9, 10, 11, 12, 13, 14, 15]);

  // 目尻、目頭: 上下の放物線が交わる所まで。ただし、目の中の暗い部分がそこより手前で終わるなら、そこまで
  const level = (u, v) => { const p = xy(u, v); return sample(img.gray, img.w, img.h, p.x, p.y); };
  const darkest = (u) => {   // その縦の列で、まぶたの間のいちばん暗い所と、周りの皮膚との明るさの比
    const top = upper.parabola(u), bottom = lower.parabola(u), a = Math.min(top, bottom) - 0.12 * R, b = Math.max(top, bottom) + 0.12 * R;
    let low = Infinity, at = null;
    for (let v = a; v <= b; v += 1) { const g = level(u, v); if (g < low) { low = g; at = v; } }
    const skin = [a - 0.45 * R, a - 0.25 * R, b + 0.25 * R, b + 0.45 * R].map((v) => level(u, v)).filter((g) => g === g).sort((p, q) => p - q);
    return at === null || !skin.length ? null : { v: at, ratio: (low + 8) / (skin[skin.length >> 1] + 8) };
  };
  const corner = (side, seed) => {
    let cross = null, prev = lower.parabola(0) - upper.parabola(0);
    for (let u = side; Math.abs(u) <= 4 * R; u += side) {
      const open = lower.parabola(u) - upper.parabola(u);
      if (prev > 0 && open <= 0) { cross = u - side + side * (prev / (prev - open)); break; }
      prev = open;
    }
    const limit = cross ?? side * 4 * R, fallback = cross ?? uv(seed).u;
    let last = null, missed = 0, cut = false;
    for (let u = side * 1.2 * R; Math.abs(u) <= Math.abs(limit); u += side) {
      const got = darkest(u);
      if (got === null) { cut = true; break; }   // 画像の外まで目が続いている
      if (got.ratio < opt.dark) { last = { u, v: got.v }; missed = 0; } else if (++missed > 0.18 * R) break;
    }
    const meet = { u: fallback, v: (lower.parabola(fallback) + upper.parabola(fallback)) / 2, fitted: cross !== null };
    if (cut) return { ...meet, fitted: false, cut: true };
    return last && Math.abs(limit - last.u) > 0.12 * R ? { ...last, fitted: true } : meet;
  };
  const west = corner(-1, left), east = corner(1, right);
  if (!(east.u - west.u > R)) return null;
  // まぶたの曲線は、拾った点と、両端(目尻、目頭)を通るように当てる
  const through = (lidCurve) => {
    const list = lidCurve.picked.filter(([t]) => t * R > west.u + 0.15 * R && t * R < east.u - 0.15 * R);
    if (list.length < 8) return lidCurve.parabola;
    const ends = [west, east].flatMap((c) => Array.from({ length: 6 }, () => [c.u / R, c.v / R]));
    const f = fitRobust([...list, ...ends], 4, 0.04);
    return (u) => f(u / R) * R;
  };
  lower.smooth = through(lower); upper.smooth = through(upper);
  // 曲線の端を、目尻と目頭につなぐ
  const along = (lidCurve, u) => {
    const end = u < 0 ? west : east, t = Math.min(1, Math.abs(u / end.u));
    return lidCurve.smooth(u) + (end.v - lidCurve.smooth(end.u)) * t ** 4;
  };
  const flipped = left !== pts[0];   // 0番の点が絵の右側にある
  const first = flipped ? east : west, last = flipped ? west : east;
  const points = Array.from({ length: 16 }, (_, i) => {
    if (i === 0) return xy(first.u, first.v);
    if (i === 8) return xy(last.u, last.v);
    const u = i < 8 ? first.u + ((last.u - first.u) * i) / 8 : last.u + ((first.u - last.u) * (i - 8)) / 8;
    return xy(u, along(i < 8 ? lower : upper, u));
  });

  // 黒目をもう一度: まぶたの内側の縁だけで詰める
  const inside = (x, y) => { const q = uv({ x, y }); return q.u > west.u && q.u < east.u && q.v > upper.smooth(q.u) + 1 && q.v < lower.smooth(q.u) - 1; };
  const again = search(limbus(inside, arcs(-40, 60, 4), gap * 0.7), iris.x, iris.y, Math.max(2, Math.round(0.06 * R)), 1, 0.92 * R, 1.08 * R, 1);
  if (again.score > -Infinity) iris = again;

  const circle = (c) => ({ ...toFull(c), r: c.r * k });
  const full = points.map(toFull);
  const near = (p) => p.x < opt.edge * w || p.x > (1 - opt.edge) * w || p.y < opt.edge * w || p.y > h - opt.edge * w;
  const cut = !!(west.cut || east.cut) || near(full[0]) || near(full[8]);
  return { points: full, outer: full[0], inner: full[8], fitted: west.fitted && east.fitted, cut, iris: circle(iris), pupil: pupil ? circle(pupil) : null };
}
