// check.mjs — 接写の確認で使う計算(画面を使わない)
export const isFront = (label) => /前面|内側|front|user/i.test(label);
export const isUltra = (label) => /超広角|ultra[ -]?wide/i.test(label);
// enumerateDevices の結果から、背面のカメラだけ(名前が読めるもの)
export const rearCameras = (devices) => devices.filter((d) => d.kind === "videoinput" && d.label && !isFront(d.label));
