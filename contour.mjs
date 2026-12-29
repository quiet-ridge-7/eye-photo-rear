// contour.mjs — 撮れた画像の上で、まぶたの縁(16点)、目尻と目頭、黒目と瞳の円を、画像処理で合わせる(画面を使わない)
// 出発点は目のモデルの点: 0 = 目尻、1〜7 = 下まぶた(目尻→目頭)、8 = 目頭、9〜15 = 上まぶた(目頭→目尻)
export const FIT = {
  work: 350,      // 目の横幅がこの画素ぐらいになるように縮めて調べる(ざらつきも減る)
  lid: 0.08,      // まぶたの縁を探す幅(目の横幅の何倍か)
  corner: 0.15,   // 目尻、目頭を、モデルの位置からこの幅の中で決める
  pupilMin: 6,    // 瞳の縁の明るさの差がこれ未満なら、見分けられないとする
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
// 重みつきの最小二乗で、曲線 v = c0 + c1 t + c2 t^2 (+ c3 t^3) を当てる。n は係数の数
function fitCurve(points, n = 4) {
  const A = Array.from({ length: n }, () => new Array(n + 1).fill(0));
  for (const [t, v, weight] of points) {
    const row = [1, t, t * t, t * t * t].slice(0, n);
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i][j] += weight * row[i] * row[j]; A[i][n] += weight * row[i] * v; }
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
// 外れた点(影や まつ毛を拾った点)を1つ除いて、当て直す
function fitLid(points, size, n = 4) {
  const first = fitCurve(points, n);
  const miss = points.map(([t, v, weight]) => (weight === 1 ? Math.abs(first(t) - v) : 0));
  const worst = miss.indexOf(Math.max(...miss)), sorted = miss.filter((v) => v > 0).sort((a, b) => a - b), median = sorted[sorted.length >> 1] ?? 0;
  return miss[worst] > Math.max(2.5 * median, 0.01 * size) ? fitCurve(points.filter((_, i) => i !== worst), n) : first;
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
  const k = Math.max(1, Math.floor(span / opt.work)), img = planes(rgba, w, h, k);
  const toWork = (p) => ({ x: (p.x - (k - 1) / 2) / k, y: (p.y - (k - 1) / 2) / k });
  const toFull = (p) => ({ x: p.x * k + (k - 1) / 2, y: p.y * k + (k - 1) / 2 });
  const pts = outline.map(toWork), a = pts[0], b = pts[8], W = span / k;
  // 目の向き: e は目尻→目頭、n は下向き
  const e = { x: (b.x - a.x) / W, y: (b.y - a.y) / W }, down = e.x >= 0 ? 1 : -1, n = { x: -e.y * down, y: e.x * down };
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const uv = (p) => ({ u: (p.x - mid.x) * e.x + (p.y - mid.y) * e.y, v: (p.x - mid.x) * n.x + (p.y - mid.y) * n.y });
  const xy = (u, v) => ({ x: mid.x + u * e.x + v * n.x, y: mid.y + u * e.y + v * n.y });

  // まぶたの縁: 出発点の上下で、明るさが一番変わる所(太い幅で探してから、細い幅で詰める)
  const d = Math.max(1.5, 0.012 * W), d2 = Math.max(1, 0.004 * W);
  const edge = (p, R) => {
    const step = (t, gap) => Math.abs(sample(img.gray, img.w, img.h, p.x + n.x * (t + gap), p.y + n.y * (t + gap)) - sample(img.gray, img.w, img.h, p.x + n.x * (t - gap), p.y + n.y * (t - gap)));
    let best = 0, score = -1;
    for (let t = -R; t <= R; t++) {
      const v = step(t, d) * Math.exp(-((t / R) ** 2));
      if (v > score) { score = v; best = t; }
    }
    let fine = best;
    for (let t = best - d, top = -1; t <= best + d; t += 0.5) { const v = step(t, d2); if (v > top) { top = v; fine = t; } }
    return { x: p.x + n.x * fine, y: p.y + n.y * fine };
  };
  const T = (u) => u / (W / 2);   // 曲線の当てはめは -1〜1 の目盛りで
  const curve = (starts, R) => {
    const f = fitLid(starts.map((p) => { const q = uv(edge(p, R)); return [T(q.u), q.v, 1]; }), W);
    return (u) => f(T(u));
  };
  // 目尻、目頭: 上下の曲線が交わる所(出発点の近くになければ、出発点のまま)
  const corner = (model, lower, upper) => {
    const uc = uv(model).u;
    let found = null;
    for (let u = uc - opt.corner * W, prev = lower(u) - upper(u); u <= uc + opt.corner * W; u++) {
      const gap = lower(u + 1) - upper(u + 1);
      if ((prev > 0) !== (gap > 0) && (found === null || Math.abs(u - uc) < Math.abs(found - uc))) found = u + prev / (prev - gap);
      prev = gap;
    }
    return found === null ? { u: uc, v: uv(model).v, fitted: false } : { u: found, v: (lower(found) + upper(found)) / 2, fitted: true };
  };
  let lower = curve([1, 2, 3, 4, 5, 6, 7].map((i) => pts[i]), opt.lid * W), upper = curve([9, 10, 11, 12, 13, 14, 15].map((i) => pts[i]), opt.lid * W);
  // 2回目: 1回目の曲線に沿って、点を増やして当て直す
  const first = [corner(a, lower, upper).u, corner(b, lower, upper).u];
  const along = (f) => Array.from({ length: 19 }, (_, i) => { const u = first[0] + (first[1] - first[0]) * (0.07 + (0.86 * i) / 18); return xy(u, f(u)); });
  lower = curve(along(lower), 0.03 * W); upper = curve(along(upper), 0.03 * W);
  // 3回目: 目尻、目頭の近くだけで当て直して交点を取る(大きく違う時は、全体の曲線の交点を使う)
  const nearby = (f, end) => {
    const list = Array.from({ length: 12 }, (_, j) => {
      const u = first[0] + (first[1] - first[0]) * (end ? 0.97 - j * 0.02 : 0.03 + j * 0.02), q = uv(edge(xy(u, f(u)), 0.02 * W));
      return [T(q.u), q.v, 1];
    });
    const g = fitLid(list, W, 3);
    return (u) => g(T(u));
  };
  const sharper = (model, end) => {
    const whole = corner(model, lower, upper), local = corner(model, nearby(lower, end), nearby(upper, end));
    return local.fitted && whole.fitted && Math.abs(local.u - whole.u) < 0.06 * W ? local : whole;
  };
  const outer = sharper(a, 0), inner = sharper(b, 1);
  const old0 = uv(a).u, old8 = uv(b).u, move = (u) => outer.u + ((u - old0) / (old8 - old0)) * (inner.u - outer.u);
  const points = pts.map((p, i) => {
    if (i === 0) return xy(outer.u, outer.v);
    if (i === 8) return xy(inner.u, inner.v);
    const u = move(uv(p).u);
    return xy(u, (i < 8 ? lower : upper)(u));
  });

  // 目の開いている所の中か(まぶたや肌の上の点は使わない)
  const from = Math.min(outer.u, inner.u), to = Math.max(outer.u, inner.u);
  const open = (x, y) => { const q = uv({ x, y }); return q.u > from && q.u < to && q.v > upper(q.u) + 1 && q.v < lower(q.u) - 1; };
  // 円の縁の、内側と外側の明るさの差(外が明るいほど大きい)
  const differences = (data, cx, cy, r, gap, directions) => {
    const values = [];
    for (const [ax, ay] of directions) {
      const xo = cx + ax * (r + gap), yo = cy + ay * (r + gap), xi = cx + ax * (r - gap), yi = cy + ay * (r - gap);
      if (!open(xo, yo) || !open(xi, yi)) continue;
      const v = sample(data, img.w, img.h, xo, yo) - sample(data, img.w, img.h, xi, yi);
      if (v === v) values.push(v);
    }
    return values;
  };
  const ring = (data, cx, cy, r, gap, directions) => {
    const values = differences(data, cx, cy, r, gap, directions);
    return values.length >= directions.length * 0.35 ? trimmed(values) : -Infinity;
  };
  const direction = (deg) => { const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180); return [c * e.x + s * n.x, c * e.y + s * n.y]; };
  // 太い幅で大まかに探してから、細い幅で詰める(太いままだと、幅の分だけ位置が決まらない)
  const search = (data, start, shift, step, r0, r1, rstep, gap, fine, directions, pull, allowed = () => true) => {
    const scan = (cx, cy, reach, by, lo, hi, rby, g) => {
      let best = { score: -Infinity, x: cx, y: cy, r: (lo + hi) / 2 };
      for (let dy = -reach; dy <= reach; dy += by) for (let dx = -reach; dx <= reach; dx += by) for (let r = lo; r <= hi; r += rby) {
        const x = cx + dx, y = cy + dy, far = Math.hypot(x - start.x, y - start.y) / shift;
        if (!allowed(x, y, r)) continue;
        const score = ring(data, x, y, r, g, directions) - pull * far * far;
        if (score > best.score) best = { score, x, y, r };
      }
      return best;
    };
    const rough = scan(start.x, start.y, shift, step, r0, r1, rstep, gap);
    if (rough.score === -Infinity) return rough;
    const reach = Math.ceil(Math.max(step, gap)), rreach = Math.ceil(Math.max(rstep, gap));
    const mid = scan(rough.x, rough.y, reach, 2, rough.r - rreach, rough.r + rreach, 2, fine);
    return mid.score === -Infinity ? rough : scan(mid.x, mid.y, 2, 0.5, mid.r - 2, mid.r + 2, 0.5, fine);
  };
  const fineGap = Math.max(1.5, 0.004 * W);

  // 黒目: まぶたに隠れにくい左右の縁だけで合わせる
  const mean = (list) => ({ x: list.reduce((sum, p) => sum + p.x, 0) / list.length, y: list.reduce((sum, p) => sum + p.y, 0) / list.length });
  const centre = irisPoints?.length ? toWork(mean(irisPoints)) : xy((outer.u + inner.u) / 2, 0);
  const sides = [];
  for (let t = -45; t <= 45; t += 5) sides.push(direction(t), direction(t + 180));
  const iris = search(img.gray, centre, 0.12 * W, Math.max(1, Math.round(0.02 * W)), 0.15 * W, 0.28 * W, Math.max(1, Math.round(0.01 * W)), Math.max(1.5, 0.015 * W), fineGap, sides, 3);
  const circle = (c) => ({ ...toFull(c), r: c.r * k });
  let pupil = null;
  if (iris.score > -Infinity) {
    const around = [];
    for (let t = 0; t < 360; t += 6) around.push(direction(t));
    const within = (x, y, r) => Math.hypot(x - iris.x, y - iris.y) + r <= 0.85 * iris.r;
    const p = search(img.red, iris, 0.3 * iris.r, Math.max(1, Math.round(0.04 * iris.r)), 0.18 * iris.r, 0.7 * iris.r, Math.max(1, Math.round(0.03 * iris.r)), Math.max(1.5, 0.05 * iris.r), fineGap, around, 0, within);
    // 黒目の縁の一部を拾わないように、円のほぼ一周で明るさが変わる時だけ、瞳とする
    const values = p.score >= opt.pupilMin ? differences(img.red, p.x, p.y, p.r, Math.max(1.5, 0.05 * iris.r), around) : [];
    if (values.length && values.filter((v) => v > opt.pupilMin / 2).length >= values.length * 0.75) pupil = circle(p);
  }
  const full = points.map(toFull);
  return { points: full, outer: full[0], inner: full[8], fitted: outer.fitted && inner.fitted, iris: iris.score > -Infinity ? circle(iris) : null, pupil };
}
