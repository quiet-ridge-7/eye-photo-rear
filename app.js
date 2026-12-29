// app.js — 外側(背面)の超広角カメラで、左目、右目の順に接写する。画面が見えないので、声で案内する
import { FOLLOW, windowSize, search, crop, blend } from "./follow.mjs";
import { createJudge, measure, sharpness, EYE, JUDGE } from "./capture.mjs";
import { createIris, calibrate, correct } from "./iris.mjs";
import { rearCameras, isUltra } from "./check.mjs";
import { where, misplaced, createAnnouncer } from "./guide.mjs";
import { refine } from "./contour.mjs";
import { verdict, plan, moved } from "./align.mjs";

export const VERSION = "R9";
// ★ 仮の値(実機で調整する)。接写なので、内側カメラより近くまで寄ってもらう
const RULE = { ...JUDGE, minWidth: 0.18, near: 0.25, move: 0.15, waitNearMs: 700, waitFarMs: 2500, sharp: 0.9, open: 0.4 };
const RETRIES = 2;            // 撮ったコマが合格しない時に撮り直す回数。それでもだめな時は、理由を書いて残す
const NOFACE_MS = 10000;      // 顔がこの時間見つからなければ、顔を探す部品を作り直す
const PROBLEM = { cut: "目の端が切れています", retry: "輪郭を確かめられませんでした", near: "目が小さく写っています", far: "目が大きすぎます" };
const SAME = { width: 1, open: 0, x: 0, y: 0 };   // 目のモデルを顔の点と比べられなかった時は、そのまま使う

const $ = (id) => document.getElementById(id);
const video = $("video"), zoom = $("zoom"), zctx = zoom.getContext("2d"), inset = $("inset"), ictx = inset.getContext("2d");
const canvas = () => document.createElement("canvas");
const probe = canvas(), pctx = probe.getContext("2d", { willReadFrequently: true });
const look = canvas(), lctx = look.getContext("2d", { willReadFrequently: true });
const probeMid = canvas(), pmctx = probeMid.getContext("2d");
const lookMid = canvas(), lmctx = lookMid.getContext("2d");
const small = canvas(), sctx = small.getContext("2d");   // 全体を縮めた絵(顔を探す)
const near = canvas(), nctx = near.getContext("2d");     // 目の周りを、画素そのままで写したもの
const part = canvas(), partctx = part.getContext("2d");  // near を、small と同じ細かさに縮めたもの
look.width = lookMid.width = windowSize().w; look.height = lookMid.height = windowSize().h;
probe.width = probeMid.width = 240; probe.height = probeMid.height = Math.round(240 * RULE.ratio);
const FOCUS_WIDTH = 0.4;   // ぼけを調べる中央の四角の幅(目の横幅の何倍か)。縮めすぎると、少しのぼけが分からない
lctx.imageSmoothingQuality = lmctx.imageSmoothingQuality = "high";

const ORDER = ["L", "R"], NAME = { L: "左目", R: "右目" }, FILE = { L: "left", R: "right" };
const STALL_MS = 2500, IDLE_OFF_MS = 90000, ANALYZE_MAX = 640, FACE_RETRY_MS = 500, TRACK_MS = 100, TRACK_BOX = 2.5, TEMPLATE_MS = 150, CALIB_MS = 1000, CALIB_OPEN = 0.2;

const cam = { session: 0, side: "L", stream: null, lens: null, lenses: [], model: null, judge: createJudge(RULE), smooth: null, follow: null, best: null, tries: 0, built: 0, noFace: 0, ticks: [], cost: 0, frames: 0, shown: 0, seenShown: 0, shownAt: 0, at: -1, movedAt: 0, stalls: 0, faceAt: 0, lost: false, trackAt: 0, smallAt: -1, idle: false, offTimer: 0, busy: false, waitUntil: 0, iris: null, irisError: "", fix: null, fixAt: 0, raw: null, started: false };
const eyes = { L: null, R: null };
const nextSide = () => ORDER.find((s) => !eyes[s]) || null;
const say = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

// ---- 声と音(先に作った音声ファイルを鳴らす。自動の音声合成は使わない) ----
const announcer = createAnnouncer();
const sound = { ctx: null, phrases: null, files: {}, clips: {}, playing: null };
window.__said = [];
async function loadVoice() {
  sound.phrases = await (await fetch("./voice/phrases.json")).json();
  await Promise.all(Object.keys(sound.phrases).map(async (key) => {
    const r = await fetch("./voice/" + key + ".wav");
    if (!r.ok) throw new Error("音声が読めません(" + key + ")");
    sound.files[key] = await r.arrayBuffer();
  }));
}
let voiceLoading = null;   // 失敗した時は、次にもう一度読み込む
const voiceReady = () => (voiceLoading ||= loadVoice().catch((e) => { voiceLoading = null; throw e; }));
voiceReady().catch((e) => say("sub", e.message));
function speak(key) {
  const clip = sound.clips[key], now = performance.now();
  if (!clip) return;
  try { sound.playing?.stop(); } catch {}
  const src = sound.ctx.createBufferSource();
  src.buffer = clip; src.connect(sound.ctx.destination); src.start();
  sound.playing = src;
  announcer.spoke(now, key, clip.duration * 1000);
  window.__said.push(key);
  return clip.duration * 1000;
}
// 案内を言い、言い終わるまでは撮らない
function intro(key) { cam.waitUntil = performance.now() + (speak(key) || 0); }
// シャッターの音(短い雑音を2回)
function shutter() {
  const a = sound.ctx;
  if (!a) return;
  const n = Math.round(a.sampleRate * 0.18), buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) { const t = i / a.sampleRate, burst = t < 0.05 ? 1 - t / 0.05 : t > 0.09 && t < 0.16 ? 1 - (t - 0.09) / 0.07 : 0; d[i] = (Math.random() * 2 - 1) * burst * 0.8; }
  const src = a.createBufferSource();
  src.buffer = buf; src.connect(a.destination); src.start();
  window.__said.push("shutter");
}
// iPhone は、画面に触る前は音が出ないので、「はじめる」を押してもらう
async function begin() {
  if (cam.started) return;
  $("start").disabled = true;
  sound.ctx ||= new AudioContext();
  sound.ctx.resume();
  const quiet = sound.ctx.createBufferSource(); quiet.buffer = sound.ctx.createBuffer(1, 1, sound.ctx.sampleRate); quiet.connect(sound.ctx.destination); quiet.start();
  try {
    await voiceReady();
    for (const [key, data] of Object.entries(sound.files)) sound.clips[key] ||= await sound.ctx.decodeAudioData(data.slice(0));
  } catch (e) { console.warn(e); say("sub", "音声を準備できません: " + e.message); $("start").disabled = false; return; }
  cam.started = true;
  $("start").hidden = true;
  cam.judge.reset();
  intro("start_" + cam.side);
}

// ---- カメラ ----
async function open(lensId, again = false) {   // again: 覚えていたカメラが使えず、選び直している
  closeCamera();
  const session = cam.session;
  fresh();
  say("sub", "カメラを準備しています…");
  try {
    const lens = lensId ? { deviceId: { exact: lensId } } : { facingMode: { ideal: "environment" } };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...lens, width: { ideal: 4032 }, height: { ideal: 3024 } } });
    if (session !== cam.session) { stream.getTracks().forEach((t) => t.stop()); return; }
    cam.stream = stream;
    video.srcObject = stream;
    video.play().catch(() => {});
    cam.lenses = rearCameras(await navigator.mediaDevices.enumerateDevices());   // 名前は、許可の後で読める
    if (session !== cam.session) return;
    const ultra = cam.lenses.find((d) => isUltra(d.label));
    if (!lensId && ultra && !again) { cam.lens = ultra.deviceId; await open(ultra.deviceId); return; }
    showLenses();
    say("sub", ultra ? "" : "超広角カメラが見つかりません。近くでピントが合わないかもしれません");
    cam.movedAt = performance.now();
    watchFrames(session);
    const loop = async () => {
      if (session !== cam.session) return;
      const at = cam.at, started = performance.now();
      try { await frameStep(session); } catch (e) { console.warn(e); say("sub", "エラー: " + e.message); }
      if (cam.at !== at) cam.cost += (performance.now() - started - cam.cost) * 0.1;
      requestAnimationFrame(loop);
    };
    loop();
    newFace();
  } catch (e) {
    console.warn(e);
    if (session !== cam.session) return;
    if (lensId && !again && e.name !== "NotAllowedError") { cam.lens = null; await open(null, true); return; }
    closeCamera();
    say("guide", "カメラを使えません");
    say("sub", e.name === "NotAllowedError" ? "カメラが許可されていません。アドレス欄の設定で許可して、ページを読み込み直してください" : "ページを読み込み直してください(" + e.name + ": " + e.message + ")");
    $("retry").hidden = false;
  }
}
function closeCamera() {
  cam.session++;
  cam.stream?.getTracks().forEach((t) => t.stop());
  cam.stream = null; video.srcObject = null; cam.idle = false;
  clearTimeout(cam.offTimer);
}
function showLenses() {
  $("lenses").replaceChildren(...cam.lenses.map((d) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = d.deviceId === cam.lens ? "sub on" : "sub"; b.textContent = d.label;
    b.addEventListener("click", () => { cam.lens = d.deviceId; open(d.deviceId); });
    return b;
  }));
}
// 顔を探す部品は、撮り直し、次の目、開き直しのたびに作り直す
// (使い回すと、iPhone では、顔が見つからないままになることがある)
function newFace() {
  const gen = ++cam.built;
  if (!window.__FACE_FAKE__) try { cam.model?.close?.(); } catch (e) { console.warn(e); }
  cam.model = null;
  const made = window.__FACE_FAKE__ ? Promise.resolve(window.__FACE_FAKE__) : import("./face_setup.mjs").then((setup) => setup.createFaceLandmarker());
  made.then((model) => {
    if (gen === cam.built) cam.model = model;
    else if (!window.__FACE_FAKE__) model.close();
  }).catch((e) => {
    console.warn(e);
    if (gen !== cam.built) return;
    say("sub", "顔を探す部品を読み込めません: " + e.message);
    const session = cam.session;
    setTimeout(() => { if (session === cam.session && gen === cam.built) newFace(); }, 3000);
  });
  loadIris();
}
function loadIris() {
  if (cam.iris) return;
  const made = window.__FACE_FAKE__ ? Promise.resolve(window.__IRIS_FAKE__ || null) : createIris();
  made.then((iris) => { cam.iris = iris; cam.irisError = ""; }).catch((e) => { console.warn(e); cam.irisError = e.message; });
}
// まだ撮っていない目から撮り始める状態にする
function fresh() {
  Object.assign(cam, { side: nextSide() || "L", smooth: null, follow: null, best: null, tries: 0, noFace: 0, busy: false, at: -1, waitUntil: 0, fix: null, fixAt: 0, raw: null, faceAt: 0, lost: false, trackAt: 0, smallAt: -1, idle: false });
  copy = null;
  cam.judge.reset();
  announcer.reset();
  $("camera").hidden = false; $("retry").hidden = true; $("barFill").style.width = "0";
  say("guide", NAME[cam.side] + "を撮ります");
}

// 同じコマは1回だけ調べる
function watchFrames(session) {
  if (!video.requestVideoFrameCallback) return;
  const tick = () => { if (session !== cam.session) return; cam.shown++; video.requestVideoFrameCallback(tick); };
  video.requestVideoFrameCallback(tick);
}
function frameId(now) {
  if (cam.shown !== cam.seenShown) { cam.seenShown = cam.shown; cam.shownAt = now; }
  return cam.shown && now - cam.shownAt < 500 ? "コマ" + cam.shown : video.currentTime;
}
function stalled(now) {
  if (now - cam.movedAt < STALL_MS) return;
  cam.movedAt = now;
  cam.stalls++;
  if (cam.stalls === 1) video.play().catch(() => {});
  else if (cam.stalls <= 3) open(cam.lens);
  else say("sub", "映像が出ない時は、画面を一度タップしてください");
}

// ---- 映像の読み出し(大きな映像を何度も読むと重いので、1コマで必要な所だけ) ----
let copy = null;      // near に写した範囲(映像の中の x, y, w, h)と、どのコマか
let picture = null;   // 目を追う処理と目のモデルが読む絵: { image, 映像の中の x, y, w, h }
function area(x, y, w, h, room = 1.2) {
  if (!(copy && copy.at === cam.at && x >= copy.x && y >= copy.y && x + w <= copy.x + copy.w && y + h <= copy.y + copy.h)) {
    const cw = Math.ceil((w * room + 2) / 16) * 16, ch = Math.ceil((h * room + 2) / 16) * 16;
    if (near.width < cw || near.width > cw * 3 || near.height < ch || near.height > ch * 3) { near.width = Math.ceil(cw * 1.1); near.height = Math.ceil(ch * 1.1); }
    copy = { x: Math.floor(x + w / 2 - cw / 2), y: Math.floor(y + h / 2 - ch / 2), w: cw, h: ch, at: cam.at };
    nctx.clearRect(0, 0, near.width, near.height);
    nctx.drawImage(video, copy.x, copy.y, cw, ch, 0, 0, cw, ch);
  }
  return [near, x - copy.x, y - copy.y];
}
function shrunkNear(vw) {
  const k = small.width / vw, w = Math.max(1, Math.round(copy.w * k)), h = Math.max(1, Math.round(copy.h * k));
  if (part.width !== w || part.height !== h) { part.width = w; part.height = h; }
  partctx.clearRect(0, 0, w, h);
  partctx.drawImage(near, 0, 0, copy.w, copy.h, 0, 0, w, h);
  return { image: part, x: copy.x, y: copy.y, w: copy.w, h: copy.h };
}

// ---- 1コマ ----
async function frameStep(session) {
  if (cam.idle) return;
  const now = performance.now();
  if (video.readyState < 2 || !video.videoWidth || video.paused) return stalled(now);
  const id = frameId(now);
  if (id === cam.at) return stalled(now);
  cam.at = id; cam.movedAt = now; cam.stalls = 0; cam.frames++;
  cam.ticks.push(now);
  while (cam.ticks[0] < now - 1000) cam.ticks.shift();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!cam.model) { drawZoom(null, vw, vh); say("sub", "顔を探す部品を読み込んでいます…"); return; }
  const following = cam.lost && cam.follow && now - cam.follow.seen < FOLLOW.keepMs;
  const search_face = !following || now - cam.faceAt >= FACE_RETRY_MS;
  if (following) {
    if (now - cam.trackAt < TRACK_MS) return;
    cam.trackAt = now;
  }
  let lm = null;
  if (search_face) {
    const shrink = Math.min(1, ANALYZE_MAX / Math.max(vw, vh)), sw = Math.round(vw * shrink), sh = Math.round(vh * shrink);
    if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
    sctx.drawImage(video, 0, 0, sw, sh);
    cam.smallAt = cam.at;
    picture = { image: small, x: 0, y: 0, w: vw, h: vh };
    cam.faceAt = now;
    lm = cam.model.detectForVideo(small, now)?.faceLandmarks?.[0];
    cam.lost = !lm;
  }
  if (following) {
    const side = cam.follow.width * TRACK_BOX;
    area(cam.follow.x - side / 2, cam.follow.y - side / 2, side, side, 1);
    if (!search_face) picture = shrunkNear(vw);
  }
  let m = lm ? measure(lm, cam.side, vw, vh, RULE) : null;
  if (m) {
    remember(m, now);
    if (cam.iris && m.inside && m.open >= CALIB_OPEN && now - cam.fixAt > CALIB_MS) {
      cam.fixAt = now;
      const angle = cam.follow.angle, raw = await irisMeasure({ x: m.center.x, y: m.center.y, width: m.width, angle }, vw, vh);
      if (session !== cam.session) return;
      if (raw) { cam.fix = calibrate(m, raw, angle, cam.fix); cam.raw = raw.open; }
    }
  } else if (cam.follow && now - cam.follow.seen < FOLLOW.keepMs) {
    m = followStep(vw, vh);
    if (m && cam.iris) {
      m = await withIris(m, vw, vh);
      if (session !== cam.session) return;
    }
  }
  drawZoom(m, vw, vh);
  if (m || cam.busy || !cam.started) cam.noFace = 0;
  else if (!cam.noFace) cam.noFace = now;
  else if (now - cam.noFace > NOFACE_MS) { cam.noFace = now; cam.lost = false; cam.follow = null; newFace(); }
  if (!cam.started) { say("sub", "下の「はじめる」を押してください(声で案内します)"); return; }
  if (cam.busy || now < cam.waitUntil) return;
  let sharp = null;
  if (m?.inside && m.tracked && m.open !== null && m.open >= RULE.open * 0.9) {
    const w = m.width * FOCUS_WIDTH, h = w * RULE.ratio;
    const [image, sx, sy] = area(m.center.x - w / 2, m.center.y - h / 2, w, h);
    pmctx.clearRect(0, 0, probe.width, probe.height);
    pmctx.drawImage(image, sx, sy, w, h, 0, 0, probe.width, probe.height);
    pctx.clearRect(0, 0, probe.width, probe.height); pctx.drawImage(probeMid, 0, 0);
    sharp = sharpness(pctx.getImageData(0, 0, probe.width, probe.height).data, probe.width, probe.height);
  }
  // 真ん中から外れている間や、近すぎる間は撮らない
  const r = cam.judge.update(now, m && misplaced(m, vw, vh) ? { ...m, inside: false } : m, sharp);
  if (r.keep) cam.best = grab(m, sharp);
  const key = where(m, vw, vh, r.why, RULE);
  say("sub", sound.phrases[key]);
  $("sub").classList.toggle("warn", r.why === "closed");
  if (announcer.next(now, key)) speak(key);
  say("camInfo", "映像: " + vw + " × " + vh + " 画素 / 毎秒 " + cam.ticks.length + " コマ(処理 " + Math.round(cam.cost) + " ミリ秒)"
    + (m ? " / 目の横幅: " + Math.round(m.width) + " 画素 / 開き具合: " + (m.open === null ? "測れません" : m.open.toFixed(2)) : "")
    + (cam.irisError ? " / 目のモデル: 使えません(" + cam.irisError + ")" : cam.iris ? "" : " / 目のモデル: 読み込み中"));
  $("barFill").style.width = Math.round(r.progress * 100) + "%";
  if (r.done && cam.best) capture();
}

// ---- 顔が映らないほど近づけた後も、目を追う ----
function lookAt(x, y, width) {
  const unit = (width * RULE.view) / FOLLOW.tw, w = unit * look.width, h = unit * look.height;
  const p = picture, kx = p.image.width / p.w, ky = p.image.height / p.h;
  lmctx.clearRect(0, 0, look.width, look.height);
  lmctx.drawImage(p.image, (x - w / 2 - p.x) * kx, (y - h / 2 - p.y) * ky, w * kx, h * ky, 0, 0, look.width, look.height);
  lctx.clearRect(0, 0, look.width, look.height); lctx.drawImage(lookMid, 0, 0);
  const d = lctx.getImageData(0, 0, look.width, look.height).data, g = new Float32Array(look.width * look.height);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
  return g;
}
function remember(m, now) {
  const old = cam.follow, recent = old && now - old.made < TEMPLATE_MS;
  cam.follow = { x: m.center.x, y: m.center.y, width: m.width, angle: Math.atan2(m.b.y - m.a.y, m.b.x - m.a.x), seen: now, made: recent ? old.made : now, template: recent ? old.template : crop(lookAt(m.center.x, m.center.y, m.width), 0, 0) };
}
const inside = (x, y, width, vw, vh) => { const hw = (width * RULE.view) / 2, hh = hw * RULE.ratio; return x - hw >= 0 && x + hw <= vw && y - hh >= 0 && y + hh <= vh; };
function followStep(vw, vh) {
  const f = cam.follow, windows = FOLLOW.scales.map((scale) => ({ scale, data: lookAt(f.x, f.y, f.width * scale) }));
  const best = search(f.template, windows);
  if (best.score < FOLLOW.minScore) return null;
  const unit = (f.width * best.scale * RULE.view) / FOLLOW.tw;
  f.x += best.ox * unit; f.y += best.oy * unit; f.width *= best.scale;
  f.template = blend(f.template, crop(windows.find((w) => w.scale === best.scale).data, best.ox, best.oy));
  const dx = (Math.cos(f.angle) * f.width) / 2, dy = (Math.sin(f.angle) * f.width) / 2;
  return { a: { x: f.x - dx, y: f.y - dy }, b: { x: f.x + dx, y: f.y + dy }, center: { x: f.x, y: f.y }, width: f.width, rel: f.width / Math.min(vw, vh), open: null, inside: inside(f.x, f.y, f.width, vw, vh), tracked: true };
}
async function irisMeasure(at, vw, vh) {
  try { return await cam.iris.run(picture.image, at, cam.side, vw, vh, picture); }
  catch (e) { console.warn(e); cam.irisError = e.message; cam.iris = null; return null; }
}
async function withIris(m, vw, vh) {
  const f = cam.follow, raw = await irisMeasure({ x: f.x, y: f.y, width: f.width, angle: f.angle }, vw, vh);
  if (!raw) return m;
  const got = correct(raw, cam.fix || SAME, f.angle), grow = got.width / f.width;
  if (!(grow > 0.7 && grow < 1.4) || Math.hypot(got.center.x - f.x, got.center.y - f.y) > 0.35 * f.width) return m;
  f.seen = performance.now();
  f.x += (got.center.x - f.x) * 0.3; f.y += (got.center.y - f.y) * 0.3; f.width *= 1 + (grow - 1) * 0.3;
  return { ...m, a: got.a, b: got.b, outline: got.outline, open: got.open, center: { x: f.x, y: f.y }, width: f.width, rel: f.width / Math.min(vw, vh), inside: inside(f.x, f.y, f.width, vw, vh) };
}

// ---- 撮る ----
// 良いコマの、目のまわりを画素そのままで取っておく(何コマも重ねない)
const spare = canvas();
function grab(m, sharp) {
  const c = spare, w = Math.min(video.videoWidth, Math.round(m.width * EYE.width)), h = Math.min(video.videoHeight, Math.round(m.width * EYE.height));
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  const g = c.getContext("2d");
  g.clearRect(0, 0, w, h);
  // 映像の外にはみ出す時は、枠を内側へずらす。映像より大きい枠は、映像の大きさにする(黒い帯を入れない)
  const fit = (start, size, limit) => Math.max(0, Math.min(start, limit - size));
  const gx = fit(Math.round(m.center.x - w / 2), w, video.videoWidth), gy = fit(Math.round(m.center.y - h / 2), h, video.videoHeight);
  const [image, sx, sy] = area(gx, gy, w, h);
  g.drawImage(image, sx, sy, w, h, 0, 0, w, h);
  const origin = { x: gx, y: gy }, angle = Math.atan2(m.b.y - m.a.y, m.b.x - m.a.x);
  return { canvas: c, origin, angle, center: { x: m.center.x - gx, y: m.center.y - gy }, size: m.width, width: Math.round(m.width), open: m.open, sharp,
    outline: m.outline?.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y })) || null };
}
// 撮れた画像に目のモデルをかけて、16点と黒目の点を出し直す。使えない時は、撮った時の16点を使う
async function seedOf(image, best, side) {
  if (cam.iris) {
    try {
      const pad = canvas(), g = pad.getContext("2d"), oy = Math.round((image.width - image.height) / 2);
      pad.width = image.width; pad.height = image.height + oy * 2;
      g.drawImage(image, 0, 0, pad.width, pad.height);   // 上下の足りない所は、引き伸ばした絵で埋める
      g.drawImage(image, 0, oy);
      const got = await cam.iris.run(pad, { x: best.center.x, y: best.center.y + oy, width: best.size, angle: best.angle }, side, pad.width, pad.height);
      const local = (p) => ({ x: p.x, y: p.y - oy });
      if (got) return { outline: got.outline.map(local), irisPoints: got.irisPoints?.map(local) || null };
    } catch (e) { console.warn(e); cam.irisError = e.message; }
  }
  return best.outline ? { outline: best.outline, irisPoints: null } : null;
}
// 撮れた画像の上で、瞳、黒目、まぶた、目尻と目頭を推定する
function outlineOf(image, seed) {
  if (!seed) return null;
  try {
    const data = image.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, image.width, image.height).data;
    return refine(data, image.width, image.height, seed.outline, seed.irisPoints);
  } catch (e) { console.warn(e); return null; }
}
function drawContour(side) {
  const eye = eyes[side], c = eye.contour, out = $("line" + side);
  out.hidden = !c;
  if (!c) { $("shape" + side).textContent = "輪郭は出せませんでした"; return; }
  out.width = eye.canvas.width; out.height = eye.canvas.height;
  const g = out.getContext("2d"), size = Math.hypot(c.inner.x - c.outer.x, c.inner.y - c.outer.y), line = Math.max(1.5, size / 250);
  g.drawImage(eye.canvas, 0, 0);
  g.lineWidth = line; g.strokeStyle = "#46d6c4";
  const P = c.points, mid = (i, j) => ({ x: (P[i].x + P[j].x) / 2, y: (P[i].y + P[j].y) / 2 });
  for (const half of [[0, 1, 2, 3, 4, 5, 6, 7, 8], [8, 9, 10, 11, 12, 13, 14, 15, 0]]) {   // 目尻と目頭は、角のまま
    g.beginPath(); g.moveTo(P[half[0]].x, P[half[0]].y);
    for (let k = 1; k < 7; k++) { const q = mid(half[k], half[k + 1]); g.quadraticCurveTo(P[half[k]].x, P[half[k]].y, q.x, q.y); }
    g.quadraticCurveTo(P[half[7]].x, P[half[7]].y, P[half[8]].x, P[half[8]].y);
    g.stroke();
  }
  const dot = (p, r, color) => { g.fillStyle = color; g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.fill(); };
  P.forEach((p) => dot(p, line * 1.4, "#46d6c4"));
  for (const p of [c.outer, c.inner]) dot(p, line * 2.6, "#ffe14d");
  for (const [circle, color] of [[c.iris, "#4db8ff"], [c.pupil, "#ff8a3d"]]) {
    if (!circle) continue;
    g.strokeStyle = color; g.beginPath(); g.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2); g.stroke();
    dot(circle, line * 1.4, color);
  }
  $("shape" + side).textContent = "黒目の直径: " + (c.iris ? Math.round(2 * c.iris.r) + " 画素" : "出せません")
    + " / 瞳の直径: " + (c.pupil ? Math.round(2 * c.pupil.r) + " 画素" : "見分けられません") + (eye.note ? "(" + PROBLEM[eye.note] + ")" : "");
}
// 選んだコマを調べ、目尻と目頭がそろわなければ撮り直す。合格なら、位置をそろえて残す
function capture() {
  const best = cam.best, side = cam.side, session = cam.session;
  cam.best = null; cam.busy = true;
  say("sub", "画像を確かめています…");
  setTimeout(async () => {
    if (session !== cam.session) return;
    const out = canvas();
    out.width = best.canvas.width; out.height = best.canvas.height;
    out.getContext("2d").drawImage(best.canvas, 0, 0);
    const seed = await seedOf(out, best, side);
    if (session !== cam.session) return;
    setTimeout(() => {
      if (session !== cam.session) return;
      const contour = outlineOf(out, seed);
      if (window.__CUT_FAKE__ > 0 && contour) { window.__CUT_FAKE__--; contour.cut = true; }   // 試験用
      const problem = verdict(contour, best.size, video.videoWidth, video.videoHeight);
      cam.busy = false;
      if (problem && cam.tries < RETRIES) {
        cam.tries++;
        cam.judge.reset();
        say("sub", sound.phrases[problem]);
        intro(problem);
        $("barFill").style.width = "0";
        return;
      }
      shutter();
      // 合格していない画像は、切り詰めずに、そのままの広さで残す(目が欠けないように)
      const span = contour ? Math.hypot(contour.inner.x - contour.outer.x, contour.inner.y - contour.outer.y) : best.size;
      const kept = problem ? { canvas: out, width: Math.round(span), contour } : aligned(out, contour);
      done(side, { ...kept, open: best.open, note: problem });
    }, 0);
  }, 30);
}
// 目尻と目頭が、いつも同じ位置になるように、回して切り出す(拡大や縮小はしない)
function aligned(image, contour) {
  const p = contour && plan(contour.outer, contour.inner);
  if (!p) return { canvas: image, width: Math.round(image.width / EYE.width), contour: null };
  const out = canvas(), g = out.getContext("2d");
  out.width = p.w; out.height = p.h;
  g.translate(p.w / 2, p.h / 2); g.rotate(-p.angle); g.translate(-p.mid.x, -p.mid.y);
  g.drawImage(image, 0, 0);
  return { canvas: out, width: Math.round(p.span), contour: moved(contour, p.map) };
}
function done(side, made) {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  eyes[side] = { ...made, time: d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + "_" + two(d.getHours()) + two(d.getMinutes()) + two(d.getSeconds()) };
  showEye(side);
  const next = nextSide();
  if (next) {
    Object.assign(cam, { side: next, smooth: null, follow: null, best: null, tries: 0, noFace: 0, fix: null, raw: null, lost: false });
    cam.judge.reset();
    newFace();
    say("guide", NAME[side] + "を撮りました。次は" + NAME[next]);
    say("sub", sound.phrases["done_" + side]);
    intro("done_" + side);
    $("barFill").style.width = "0";
    return;
  }
  speak("done_all");
  cam.idle = true;
  cam.offTimer = setTimeout(() => { if (cam.idle) closeCamera(); }, IDLE_OFF_MS);
  $("camera").hidden = true; $("retry").hidden = false;
  say("guide", "撮れました"); say("sub", "");
  $("eyeL").scrollIntoView({ block: "start" });
}

// ---- 画面(撮る人には見えないので、確認用) ----
function drawZoom(m, vw, vh) {
  const W = zoom.width, H = zoom.height;
  zctx.clearRect(0, 0, W, H);
  if (!m) {
    cam.smooth = null;
    const k = Math.min(W / vw, H / vh);
    zctx.drawImage(cam.smallAt === cam.at ? small : video, (W - vw * k) / 2, (H - vh * k) / 2, vw * k, vh * k);
    inset.hidden = true;
    return;
  }
  const s = cam.smooth, mix = (old, value) => old + (value - old) * 0.35;
  cam.smooth = s ? { x: mix(s.x, m.center.x), y: mix(s.y, m.center.y), width: mix(s.width, m.width) } : { x: m.center.x, y: m.center.y, width: m.width };
  const w = cam.smooth.width * RULE.view, h = w * RULE.ratio;
  const [image, sx, sy] = area(cam.smooth.x - w / 2, cam.smooth.y - h / 2, w, h);
  zctx.drawImage(image, sx, sy, w, h, 0, 0, W, H);
  const height = Math.round((inset.width * vh) / vw), k = inset.width / vw;
  if (inset.height !== height) inset.height = height;
  inset.hidden = false;
  ictx.drawImage(small, 0, 0, inset.width, inset.height);
  ictx.strokeStyle = "#46d6c4"; ictx.lineWidth = 3;
  ictx.strokeRect((m.center.x - w / 2) * k, (m.center.y - h / 2) * k, w * k, h * k);
}
function showEye(side) {
  const eye = eyes[side], out = $("raw" + side);
  out.width = eye.canvas.width; out.height = eye.canvas.height;
  out.getContext("2d").drawImage(eye.canvas, 0, 0);
  $("info" + side).textContent = "目尻〜目頭: " + eye.width + " 画素 / " + (eye.open === null ? "開き具合は測れていません" : "開き具合 " + eye.open.toFixed(2));
  drawContour(side);
  $("eye" + side).hidden = false;
}
// 保存は、ボタンを押した時だけ
function save(side) {
  const eye = eyes[side];
  if (!eye) return;
  eye.canvas.toBlob(async (blob) => {
    if (!blob) return;
    const name = "eye_" + FILE[side] + "_" + eye.time + ".png", file = new File([blob], name, { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    const a = document.createElement("a"), url = URL.createObjectURL(blob);
    a.href = url; a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }, "image/png");
}

for (const side of ORDER) $("save" + side).addEventListener("click", () => save(side));
$("start").addEventListener("click", begin);
document.addEventListener("pointerdown", () => { if (cam.stream && video.paused) video.play().catch(() => {}); if (cam.started) sound.ctx?.resume(); });
// カメラを開き直して、今どちらの目を撮るかを声で言う
function reopen() {
  sound.ctx?.resume();
  open(cam.lens).then(() => { if (cam.started && cam.stream) intro(cam.side === "R" ? "done_L" : "start_L"); });
}
$("retry").addEventListener("click", () => {
  // 撮り終えた後の撮り直しは、両目とも消す。カメラの不調で押した時は、撮れた目を残す
  if (!nextSide()) for (const side of ORDER) { eyes[side] = null; $("eye" + side).hidden = true; }
  scrollTo(0, 0);
  if (!cam.stream || cam.stream.getVideoTracks()[0]?.readyState !== "live") { reopen(); return; }
  clearTimeout(cam.offTimer);
  fresh();
  newFace();
  cam.movedAt = performance.now();
  video.play().catch(() => {});
  if (cam.started) intro("start_L");
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) closeCamera();
  else if (nextSide()) reopen();
});
$("version").textContent = "版: " + VERSION;
window.__eye = () => ({ camera: !!cam.stream, lens: cam.lens, side: cam.side, started: cam.started, iris: !!cam.iris, fix: cam.fix, frames: cam.frames, built: cam.built, eyes: Object.fromEntries(Object.entries(eyes).map(([k, v]) => [k, v && v.width])), contour: eyes.L?.contour || null });
open(null);
