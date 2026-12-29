// 画面の試験(ヘッドレス Edge)。カメラは作り物(この試験が描く目の絵)。顔の点と目のモデルも作り物。本物の映像は使わない
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".wav": "audio/wav", ".wasm": "application/wasm" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ng = 0;
const check = (name, cond, detail = "") => { console.log((cond ? "OK " : "NG ") + name + (cond ? "" : "  <- " + detail)); if (!cond) ng++; };

const server = http.createServer((req, res) => {
  const name = new URL(req.url, "http://x").pathname, file = path.join(ROOT, name === "/" ? "index.html" : name);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" }); res.end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const host = "127.0.0.1:" + server.address().port;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "rearcam_smoke_"));
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--autoplay-policy=no-user-gesture-required", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });

try {
  let port = 0, targets = null;
  for (let i = 0; i < 120 && !port; i++) { try { port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); } catch {} if (!port) await sleep(250); }
  for (let i = 0; i < 60 && !targets; i++) { try { targets = await (await fetch("http://127.0.0.1:" + port + "/json")).json(); } catch { await sleep(250); } }
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pending = new Map(), errors = [], hosts = new Set();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
    if (d.method === "Network.requestWillBeSent") { const u = new URL(d.params.request.url); if (/^https?:/.test(u.protocol)) hosts.add(u.host); }
    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === "Log.entryAdded" && d.params.entry.level === "error") errors.push(d.params.entry.text);
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => { const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(expression.slice(0, 80) + " → " + JSON.stringify(r.result.exceptionDetails.exception?.description)); return r.result.result.value; };
  await send("Runtime.enable"); await send("Page.enable"); await send("Network.enable"); await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__scene = { cx: 720, cy: 960, w: 420, open: 0.5, zoom: 1, noface: true }; window.__tracks = [];
    const devices = [["front", "前面カメラ"], ["wide", "背面カメラ"], ["ultra", "背面超広角カメラ"]];
    navigator.mediaDevices.enumerateDevices = async () => devices.map(([deviceId, label]) => ({ kind: "videoinput", deviceId, label: window.__tracks.length ? label : "" }));
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (location.search.includes("deny")) throw Object.assign(new Error("deny"), { name: "NotAllowedError" });
      if (window.__failCamera) throw Object.assign(new Error("busy"), { name: "NotReadableError" });
      if (window.__goneLens && c.video.deviceId?.exact === window.__goneLens) throw Object.assign(new Error("gone"), { name: "OverconstrainedError" });
      const k = document.createElement("canvas"); k.width = 1440; k.height = 1920; const g = k.getContext("2d");
      const draw = () => { const s = window.__scene; g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "rgb(200,160,135)"; g.fillRect(0, 0, 1440, 1920);
        g.translate(s.cx, s.cy); g.scale(s.zoom, s.zoom);
        for (const [dx, dy, r, col] of [[-190, 70, 30, "#5a3b30"], [140, 110, 22, "#7a5040"], [-80, -150, 18, "#402820"], [210, -60, 28, "#8a6050"], [40, 160, 16, "#503028"]]) { g.fillStyle = col; g.beginPath(); g.arc(dx, dy, r, 0, 7); g.fill(); }
        const hw = s.w / 2, hh = s.open * s.w / 2, lids = () => { g.beginPath(); g.moveTo(-hw, 0); g.quadraticCurveTo(0, -2 * hh, hw, 0); g.quadraticCurveTo(0, 2 * hh, -hw, 0); g.closePath(); };
        g.save(); lids(); g.fillStyle = "#e6ded8"; g.fill(); g.clip(); g.fillStyle = "#ff0000"; g.beginPath(); g.arc(0, 0, 100, 0, 7); g.fill(); g.fillStyle = "#000"; g.beginPath(); g.arc(0, 0, 40, 0, 7); g.fill(); g.restore();
        lids(); g.lineWidth = 6; g.strokeStyle = "#46281e"; g.stroke(); g.fillStyle = "#000"; for (let i = -190; i <= 190; i += 16) g.fillRect(i, -160, 6, 28); };
      draw(); setInterval(draw, 40); const s = k.captureStream(25); window.__tracks.push(...s.getTracks()); return s; };
    if (location.search.includes("fake")) window.__FACE_FAKE__ = { detectForVideo() {
      const s = window.__scene; if (s.noface) return { faceLandmarks: [] };
      const list = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 })), w = s.w * s.zoom;
      for (const ids of [[33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398]])
        ids.forEach((p, i) => { list[p] = { x: (s.cx - (w / 2) * Math.cos((i * Math.PI) / 8)) / 1440, y: (s.cy + (s.open * w / 2) * Math.sin((i * Math.PI) / 8)) / 1920 }; });
      return { faceLandmarks: [list] }; } };
    if (location.search.includes("iris=1")) window.__IRIS_FAKE__ = { async run(source, at, side, vw, vh) {
      const { fromPoints } = await import("./capture.mjs"), s = window.__scene, live = vw === 1440;   // 撮れた画像にかける時は、渡された位置のまわり
      const w = live ? s.w * s.zoom : at.width, cx = live ? s.cx : at.x, cy = live ? s.cy : at.y;
      if (!live) window.__stillIris = (window.__stillIris || 0) + 1;
      const points = Array.from({ length: 16 }, (_, i) => ({ x: cx - (w / 2) * Math.cos((i * Math.PI) / 8), y: cy + (s.open * w / 2) * Math.sin((i * Math.PI) / 8) }));
      return { ...fromPoints(points[0], points[8], points, vw, vh), irisPoints: [{ x: cx, y: cy }] }; } };
  ` });
  const open = async (query) => { await send("Page.navigate", { url: "http://" + host + "/" + query }); await sleep(1200); };
  const st = () => ev("window.__eye()");
  const said = () => ev("window.__said.join()");
  const text = (name) => ev(`document.getElementById("${name}").textContent`);
  const click = (name) => ev(`document.getElementById("${name}").click(); true`);
  const scene = (o) => ev(`Object.assign(window.__scene, ${JSON.stringify(o)}); true`);
  const until = async (expression, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expression)) return true; await sleep(100); } return false; };
  const heard = (key, ms = 9000) => until(`window.__said.includes("${key}")`, ms);
  const forget = () => ev("window.__said.length = 0; true");
  const shot = async (file) => { if (process.env.SHOT) fs.writeFileSync(path.join(process.env.SHOT, file), Buffer.from((await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).result.data, "base64")); };

  await open("?fake=1");
  await scene({ noface: false });
  await sleep(2500);
  check("T1 開くと超広角カメラが始まり、「はじめる」を押すまでは、声を出さず、撮らない", (await st()).camera && (await st()).lens === "ultra" && (await said()) === "" && (await st()).eyes.L === null && /はじめる/.test(await text("sub")), JSON.stringify([await st(), await said(), await text("sub")]));
  check("T2 背面の 2 つのカメラだけを選べて、超広角に印", await ev(`[...document.querySelectorAll("#lenses button")].map((b) => b.textContent + (b.classList.contains("on") ? "*" : "")).join() === "背面カメラ,背面超広角カメラ*"`));
  await scene({ noface: true });
  await click("start");
  check("T3 「はじめる」で、左目に向ける案内を声で言う", await heard("start_L"), await said());

  for (const [name, o, key] of [["絵の右にある目は「左に」", { cx: 1150, cy: 960 }, "left"], ["左にある目は「右に」", { cx: 290, cy: 960 }, "right"], ["下にある目は「下に」", { cx: 720, cy: 1600 }, "down"], ["上にある目は「上に」", { cx: 720, cy: 320 }, "up"]]) {
    await scene({ noface: false, open: 0.5, ...o }); await forget();
    check("T4 " + name, await heard(key), (await said()) + " / " + (await text("sub")));
  }
  await scene({ cx: 720, cy: 960, w: 200 }); await forget();
  check("T5 遠い時は「近づけて」、撮らない", await heard("near") && (await st()).eyes.L === null, await said());
  await scene({ w: 420, open: 0.1 }); await forget();
  check("T6 閉じている時は「大きく開けて」、撮らない", await heard("open") && (await st()).eyes.L === null, await said());
  await scene({ noface: true, open: 0.5, cx: 2000 }); await forget();   // 画面の外: 追っている目も見つからない
  check("T7 顔が見つからない時は、そう言う", await heard("noface", 16000), (await said()) + " / " + (await text("sub")));

  await scene({ noface: false, cx: 720, open: 0.36 }); await forget(); await sleep(3500);
  check("T23 開き具合が 0.40 に届かない時は、撮らない", (await st()).eyes.L === null && !/shutter/.test(await said()), await said());
  await ev("window.__CUT_FAKE__ = 1; true");
  await scene({ open: 0.5 }); await forget();
  check("T24 目の端が切れていたら、残さずに、声で知らせて撮り直す", await heard("cut", 9000) && (await st()).eyes.L === null && (await st()).side === "L", JSON.stringify([await st(), await said()]));
  await forget();
  const got = await until(`!!window.__eye().eyes.L`, 9000);
  check("T8 条件がそろうと、左目を撮って、シャッター音と次の案内", got && /shutter,done_L/.test(await said()) && !(await st()).contour.cut && Math.abs((await st()).eyes.L - 420) <= 14, JSON.stringify([await st(), await said()]));
  const size = await ev(`[document.getElementById("rawL").width, document.getElementById("rawL").height]`), c = (await st()).contour, d = (p, x, y) => Math.hypot(p.x - x, p.y - y);
  const left = c && (c.outer.x < c.inner.x ? c.outer : c.inner), right = c && (c.outer.x < c.inner.x ? c.inner : c.outer);
  check("T20 撮った画像は、目尻と目頭が左右の 1/6 と 5/6 の同じ高さになる", !!c && Math.abs(size[0] - 630) <= 40 && d(left, size[0] / 6, size[1] / 2) <= 1.5 && d(right, (size[0] * 5) / 6, size[1] / 2) <= 1.5, JSON.stringify([size, left, right]));
  check("T21 重ねた線の黒目と瞳が、描いた大きさで真ん中に出る", !!c && c.points.length === 16 && d(c.iris, size[0] / 2, size[1] / 2) <= 14 && Math.abs(c.iris.r - 100) <= 10 && !!c.pupil && Math.abs(c.pupil.r - 40) <= 8, JSON.stringify([size, c]));
  check("T9 案内を言い終わるまで、右目は撮らない", (await st()).side === "R" && (await st()).eyes.R === null);
  check("T10 続けて右目も撮れて、終わりの案内(カメラは撮り直しに備えて動いたまま)", await until(`!!window.__eye().eyes.R`, 15000) && await heard("done_all") && (await st()).camera && await ev(`document.getElementById("camera").hidden && !document.getElementById("retry").hidden && !document.getElementById("eyeR").hidden`), JSON.stringify([await st(), await said()]));
  check("T11 スマホの幅で、横にはみ出さない", await ev(`document.documentElement.scrollWidth <= window.innerWidth`));
  await shot("rear_eyes.png");
  await ev(`window.__saved = []; Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true }); HTMLAnchorElement.prototype.click = function () { window.__saved.push(this.download); }; true`);
  await click("saveL"); await click("saveR"); await sleep(1500);
  check("T12 保存ボタンで、左右の区別がつく名前の PNG になる", await ev(`window.__saved.length === 2 && /^eye_left_\\d{8}_\\d{6}\\.png$/.test(window.__saved[0]) && /^eye_right_/.test(window.__saved[1])`), JSON.stringify(await ev("window.__saved")));
  const tracks = await ev("window.__tracks.length");
  await scene({ noface: true }); await forget();
  await click("retry");
  const built = (await st()).built;
  check("T13 撮り直しは、カメラを開き直さずに左目から、声で案内", await heard("start_L", 3000) && (await st()).side === "L" && (await st()).eyes.L === null && (await ev("window.__tracks.length")) === tracks, JSON.stringify(await st()));

  // 撮り直しでも、もう一度撮れる。顔を探す部品は作り直す
  await scene({ noface: false, open: 0.5 });
  check("T26 撮り直しでは顔を探す部品を作り直して、もう一度撮れる", await until(`!!window.__eye().eyes.L`, 15000) && built > 1, JSON.stringify([built, await st()]));
  await open("?fake=1");
  await click("start");
  const before = (await st()).built;
  check("T27 顔が長く見つからない時は、顔を探す部品を作り直す", await until(`window.__eye().built > ${before}`, 20000), JSON.stringify([before, await st()]));

  // 近づけて顔が消える: 目を追い、目のモデルと比べられていなくても(閉じ気味だったので)撮れる
  await open("?fake=1&iris=1");
  await scene({ noface: false, open: 0.1, w: 320 });
  await click("start"); await sleep(5000);
  await scene({ noface: true, open: 0.5 });
  await ev(`new Promise((done) => { let z = 1; const id = setInterval(() => { z = Math.min(1.3, z + 0.01); window.__scene.zoom = z; if (z >= 1.3) { clearInterval(id); done(); } }, 100); })`);
  const near = await until(`!!window.__eye().eyes.L`, 9000);
  check("T14 顔が映らないほど近づいても、目を追って撮れる", near && (await st()).fix === null && Math.abs((await st()).eyes.L - 416) <= 45 && !!(await st()).contour && (await ev("window.__stillIris")) === 1, JSON.stringify([await st(), await text("sub"), await text("camInfo")]));

  // 何度撮っても端が切れる時は、撮れないままにせず、切れていると書いて残す
  await open("?fake=1");
  await ev("window.__CUT_FAKE__ = 3; true");
  await scene({ noface: false });
  await click("start");
  const kept = await until(`!!window.__eye().eyes.L`, 30000);
  check("T25 3回目も端が切れた時は、切れていると書いて残す", kept && (await said()).split(",").filter((k) => k === "cut").length === 2 && /目の端が切れています/.test(await text("shapeL")), JSON.stringify([await said(), await text("shapeL")]));

  // 画面を切り替えて戻る、カメラの不調、カメラが入れ替わる
  const hide = (hidden) => ev(`Object.defineProperty(document, "hidden", { value: ${hidden}, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); true`);
  await open("?fake=1");
  await scene({ noface: false });
  await click("start");
  await until(`!!window.__eye().eyes.L`, 15000);
  await scene({ noface: true });
  await hide(true); await forget(); await hide(false);
  check("T28 画面を切り替えて戻ると、右目の案内を声で言う", await heard("done_L", 4000) && (await st()).side === "R" && (await st()).camera, JSON.stringify([await st(), await said()]));
  await hide(true); await ev("window.__failCamera = true; true"); await hide(false); await sleep(1500);
  await ev("window.__failCamera = false; true"); await click("retry"); await sleep(1500);
  check("T29 カメラの不調の後の撮り直しでは、撮れた左目を残す", (await st()).eyes.L !== null && (await st()).camera && (await st()).side === "R", JSON.stringify(await st()));
  await ev(`window.__goneLens = "ultra"; true`); await hide(true); await hide(false); await sleep(1500);
  check("T30 覚えていたカメラが使えない時は、別の背面カメラで続ける", (await st()).camera && (await st()).lens === null, JSON.stringify([await st(), await text("sub")]));

  // 目が大きく写っても、画像に映像の外(黒い帯)が入らない
  await open("?fake=1");
  await ev("window.__CUT_FAKE__ = 3; true");   // 切り詰めずに残る画像で確かめる
  await scene({ noface: false, w: 700, open: 0.5 });
  await click("start");
  await until(`!!window.__eye().eyes.L`, 30000);
  const edges = await ev(`(() => { const c = document.getElementById("rawL"), g = c.getContext("2d"); return { w: c.width, h: c.height, left: g.getImageData(2, c.height >> 1, 1, 1).data[3], right: g.getImageData(c.width - 3, c.height >> 1, 1, 1).data[3] }; })()`);
  check("T31 目が大きく写っても、画像に黒い帯が入らない", edges.w <= 1440 && edges.left === 255 && edges.right === 255, JSON.stringify(edges));

  // 本物の顔の部品と目のモデルが読み込めて動くか(映像に顔はない)
  await open("");
  await click("start");
  check("T15 本物の顔の部品が読み込めて、映像を調べる", await until(`/顔が見つかりません/.test(document.getElementById("sub").textContent)`, 30000), await text("sub"));
  check("T16 本物の目のモデルも読み込まれる", await until(`window.__eye().iris`, 30000), await text("camInfo"));

  check("T22 本物の目のモデルは、16点と黒目の5点を出す", await ev(`(async () => { const { createIris } = await import("./iris.mjs"), c = document.createElement("canvas"); c.width = 640; c.height = 480; c.getContext("2d").fillRect(0, 0, 640, 480); const r = await (await createIris()).run(c, { x: 320, y: 240, width: 100, angle: 0 }, "R", 640, 480); return !!r && r.outline.length === 16 && r.irisPoints.length === 5; })()`));
  await open("?fake=1&deny=1");
  check("T17 カメラが許可されない時は、知らせる", await until(`/許可されていません/.test(document.getElementById("sub").textContent)`, 5000), await text("sub"));
  const real = errors.filter((e) => !/^(INFO:|[IW]\d{4} )/.test(e) && !e.includes("odml.pa.googleapis.com"));
  check("T18 画面のエラーがない", real.length === 0, real.join(" | "));
  check("T19 外部への通信がない", [...hosts].every((h) => h === host), [...hosts].join(" "));
} catch (e) {
  check("試験が最後まで進む", false, e.message);
} finally {
  try { execSync("taskkill /PID " + edge.pid + " /T /F", { stdio: "ignore" }); } catch {}
  server.closeAllConnections?.(); server.close();
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
console.log(ng ? "\n失敗: " + ng : "\nすべて OK");
process.exit(ng ? 1 : 0);
