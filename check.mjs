// check.mjs — 接写の確認で使う計算(画面を使わない)
export const isFront = (label) => /前面|内側|front|user/i.test(label);
export const isUltra = (label) => /超広角|ultra[ -]?wide/i.test(label);
// enumerateDevices の結果から、背面のカメラだけ(名前が読めるもの)
export const rearCameras = (devices) => devices.filter((d) => d.kind === "videoinput" && d.label && !isFront(d.label));

// くっきりさ: 明るさの、隣との差の変化(ラプラシアン)の分散。ぶれ・ピンぼけがあると小さくなる
export function sharpness(rgba, w, h) {
  if (w < 3 || h < 3) return 0;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
  let sum = 0, sq = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, v = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
    sum += v; sq += v * v;
  }
  const n = (w - 2) * (h - 2);
  return sq / n - (sum / n) ** 2;
}
