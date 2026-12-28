// app.js — 背面カメラで、どこまで寄ってもピントが合うかを確かめる
import { rearCameras, isUltra, sharpness } from "./check.mjs";

export const VERSION = "R1";
const $ = (id) => document.getElementById(id);
const video = $("video"), crop = $("crop"), cctx = crop.getContext("2d");
const probe = document.createElement("canvas"), pctx = probe.getContext("2d", { willReadFrequently: true });
probe.width = probe.height = 240;   // くっきりさは、中央の 240 画素四方を、画素そのままで調べる

const COUNT_MS = 5000;    // ボタンを押してから撮るまで
const PICK_MS = 1500;     // 最後のこの時間の中で、一番くっきりしたコマを残す
const cam = { session: 0, stream: null, id: null, list: [], best: 0, shooting: false, audio: null, shot: null };
const say = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

// ---- カメラ ----
const stop = () => { cam.session++; cam.stream?.getTracks().forEach((t) => t.stop()); cam.stream = null; video.srcObject = null; $("shoot").disabled = true; };
async function open(id) {
  stop();
  const session = cam.session;
  say("sub", "カメラを準備しています…");
  try {
    const lens = id ? { deviceId: { exact: id } } : { facingMode: { ideal: "environment" } };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...lens, width: { ideal: 4032 }, height: { ideal: 3024 } } });
    if (session !== cam.session) { stream.getTracks().forEach((t) => t.stop()); return; }
    cam.stream = stream; cam.id = id; cam.best = 0;
    video.srcObject = stream;
    video.play().catch(() => {});
    // カメラの名前は、許可された後でないと読めない
    cam.list = rearCameras(await navigator.mediaDevices.enumerateDevices());
    if (session !== cam.session) return;
    const ultra = cam.list.find((d) => isUltra(d.label));
    if (!id && ultra) { await open(ultra.deviceId); return; }   // 最初は、超広角があればそれにする
    showLenses();
    $("shoot").disabled = false;
    say("sub", ultra ? "指や文字に数 cm まで近づけて、ピントが合うかを見てください" : "超広角カメラが見つかりません。ほかのカメラで確かめてください");
  } catch (e) {
    console.warn(e);
    if (session !== cam.session) return;
    say("sub", e.name === "NotAllowedError" ? "カメラが許可されていません。アドレス欄の設定で許可して、ページを読み込み直してください" : "カメラを使えません(" + e.name + ": " + e.message + ")");
  }
}
function showLenses() {
  const current = cam.stream?.getVideoTracks()[0]?.label || "";
  $("lenses").replaceChildren(...cam.list.map((d) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = d.deviceId === cam.id || d.label === current ? "sub on" : "sub"; b.textContent = d.label;
    b.addEventListener("click", () => { if (!cam.shooting) open(d.deviceId); });
    return b;
  }));
}

// ---- 中央の拡大と、くっきりさ ----
function centre() {
  const vw = video.videoWidth, vh = video.videoHeight, side = Math.min(crop.width, vw, vh);
  cctx.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, crop.width, crop.height);
  pctx.drawImage(video, (vw - probe.width) / 2, (vh - probe.height) / 2, probe.width, probe.height, 0, 0, probe.width, probe.height);
  return sharpness(pctx.getImageData(0, 0, probe.width, probe.height).data, probe.width, probe.height);
}
function look() {
  if (!cam.stream || cam.shooting || !video.videoWidth) return;
  const s = centre();
  cam.best = Math.max(cam.best, s);
  say("focus", "くっきりさ: " + Math.round(s) + "(このカメラの最高 " + Math.round(cam.best) + ")");
  say("info", "映像: " + video.videoWidth + " × " + video.videoHeight + " 画素 / カメラ: " + (cam.stream.getVideoTracks()[0]?.label || "不明"));
}
setInterval(look, 300);

// ---- 音 ----
function tone(freq, length, gain = 0.3) {
  const a = cam.audio;
  if (!a) return;
  const o = a.createOscillator(), g = a.createGain();
  o.frequency.value = freq; g.gain.value = gain;
  o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + length);
}

// ---- 撮る ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shoot() {
  if (!cam.stream || cam.shooting) return;
  cam.shooting = true; $("shoot").disabled = true;
  cam.audio ||= window.AudioContext ? new AudioContext() : null;   // 音は、ボタンを押した中で始める(iPhone の決まり)
  cam.audio?.resume?.();
  const session = cam.session, total = Number(window.__SHOOT_MS) || COUNT_MS, pick = Math.min(PICK_MS, total / 2);
  const hold = document.createElement("canvas"), hctx = hold.getContext("2d");
  const start = performance.now();
  let best = -1, beeped = -1;
  try {
    while (performance.now() - start < total) {
      const left = total - (performance.now() - start), second = Math.ceil(left / 1000);
      if (second !== beeped) { beeped = second; tone(660, 0.12); say("sub", "あと " + second + " 秒"); }
      if (left <= pick && video.videoWidth) {
        const s = centre();
        if (s > best) {
          best = s;
          if (hold.width !== video.videoWidth || hold.height !== video.videoHeight) { hold.width = video.videoWidth; hold.height = video.videoHeight; }
          hctx.drawImage(video, 0, 0);
        }
      }
      await sleep(left <= pick ? 120 : 200);
      if (session !== cam.session) return;
    }
    if (best < 0) { say("sub", "映像が来ていないので、撮れませんでした"); return; }
    tone(1320, 0.3, 0.5);
    cam.shot = { canvas: hold, sharp: best, time: stamp() };
    show();
    say("sub", "撮れました。下の拡大の絵で、ピントを確かめてください");
  } finally {
    cam.shooting = false; $("shoot").disabled = !cam.stream;
  }
}
const stamp = () => { const d = new Date(), two = (n) => String(n).padStart(2, "0"); return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + "_" + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()); };
function show() {
  const { canvas, sharp } = cam.shot, all = $("full"), mid = $("near");
  const k = Math.min(1, 1440 / Math.max(canvas.width, canvas.height));
  all.width = Math.round(canvas.width * k); all.height = Math.round(canvas.height * k);
  all.getContext("2d").drawImage(canvas, 0, 0, all.width, all.height);
  const side = Math.min(mid.width, canvas.width, canvas.height);
  mid.getContext("2d").drawImage(canvas, (canvas.width - side) / 2, (canvas.height - side) / 2, side, side, 0, 0, mid.width, mid.height);
  $("shotInfo").textContent = "撮った画像: " + canvas.width + " × " + canvas.height + " 画素 / くっきりさ " + Math.round(sharp);
  $("result").hidden = false;
  $("result").scrollIntoView({ block: "start" });
}
// 保存は、ボタンを押した時だけ。共有の画面が使える端末(iPhone など)では、そこから「写真」に保存できる
function save() {
  if (!cam.shot) return;
  cam.shot.canvas.toBlob(async (blob) => {
    if (!blob) return;
    const name = "closeup_" + cam.shot.time + ".jpg", file = new File([blob], name, { type: "image/jpeg" });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    const a = document.createElement("a"), url = URL.createObjectURL(blob);
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }, "image/jpeg", 0.95);
}

$("shoot").addEventListener("click", shoot);
$("save").addEventListener("click", save);
document.addEventListener("pointerdown", () => { if (cam.stream && video.paused) video.play().catch(() => {}); });
// 画面を離れたらカメラを止め、戻ったら開き直す
document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); else open(cam.id); });
$("version").textContent = "版: " + VERSION;
window.__check = () => ({ camera: !!cam.stream, id: cam.id, lenses: cam.list.map((d) => d.label), best: cam.best, shot: cam.shot && { w: cam.shot.canvas.width, h: cam.shot.canvas.height, sharp: cam.shot.sharp } });
open(null);
