// 画面の試験(ヘッドレス Edge)。カメラは作り物(この試験が描く模様)。本物の映像は使わない
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EDGE = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css" };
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
const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"], { stdio: "ignore" });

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
  // カメラは 3 つ(前面、背面の広角、背面の超広角)。超広角の映像は細かい模様、広角はぼんやり
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__asked = []; window.__tracks = []; window.__tones = 0;
    { const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__tones++; return make.call(this); }; }
    const devices = [["front", "前面カメラ"], ["wide", "背面カメラ"], ["ultra", "背面超広角カメラ"]];
    navigator.mediaDevices.enumerateDevices = async () => devices.map(([deviceId, label]) => ({ kind: "videoinput", deviceId, label: window.__tracks.length ? label : "" }));
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (location.search.includes("deny")) throw Object.assign(new Error("deny"), { name: "NotAllowedError" });
      window.__asked.push(c.video);
      const lens = c.video.deviceId?.exact || "wide", k = document.createElement("canvas"); k.width = 1440; k.height = 1920; const g = k.getContext("2d");
      const draw = () => { g.fillStyle = "#b08070"; g.fillRect(0, 0, 1440, 1920); const step = lens === "ultra" ? 8 : 120; g.fillStyle = lens === "ultra" ? "#000" : "#a07868"; for (let x = 0; x < 1440; x += step) g.fillRect(x, 0, step / 2, 1920); g.fillStyle = "#ff0000"; g.fillRect(700, 940, 40, 40); };
      draw(); setInterval(draw, 40); const s = k.captureStream(25);
      Object.defineProperty(s.getVideoTracks()[0], "label", { value: devices.find((d) => d[0] === lens)[1] });
      window.__tracks.push(...s.getTracks()); return s; };
  ` });
  const open = async (query) => { await send("Page.navigate", { url: "http://" + host + "/" + query }); await sleep(900); };
  const st = () => ev("window.__check()");
  const text = (name) => ev(`document.getElementById("${name}").textContent`);
  const until = async (expression, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expression)) return true; await sleep(100); } return false; };
  const shot = async (file) => { if (process.env.SHOT) fs.writeFileSync(path.join(process.env.SHOT, file), Buffer.from((await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true })).result.data, "base64")); };

  await open("");
  check("T1 開くと背面カメラが始まり、超広角に切り替わる", await until(`window.__check().id === "ultra" && !document.getElementById("shoot").disabled`) && await ev(`window.__asked[0].facingMode.ideal === "environment" && window.__asked[1].deviceId.exact === "ultra" && window.__tracks[0].readyState === "ended"`), JSON.stringify([await st(), await ev("window.__asked")]));
  await sleep(900);
  const ultra = Number(((await text("focus")).match(/くっきりさ: (\d+)/) || [])[1]);
  check("T2 くっきりさと、映像の大きさ、カメラの名前を出す", ultra > 100 && /1440 × 1920/.test(await text("info")) && /背面超広角/.test(await text("info")), (await text("focus")) + " / " + (await text("info")));
  check("T3 背面の 2 つのカメラだけを選べて、今のものに印", await ev(`[...document.querySelectorAll("#lenses button")].map((b) => b.textContent + (b.classList.contains("on") ? "*" : "")).join() === "背面カメラ,背面超広角カメラ*"`));
  const centre = await ev(`[...document.getElementById("crop").getContext("2d").getImageData(300, 300, 1, 1).data]`);
  check("T4 中央を画素そのままで拡大する", centre[0] > 200 && centre[1] < 60, JSON.stringify(centre));
  await ev(`document.querySelectorAll("#lenses button")[0].click(); true`);
  await until(`window.__check().id === "wide" && !document.getElementById("shoot").disabled`); await sleep(900);
  const wide = Number(((await text("focus")).match(/くっきりさ: (\d+)/) || [])[1]);
  check("T5 カメラを切り替えると、前のカメラは止まり、ぼんやりした映像は数字が小さい", wide < ultra / 4 && await ev(`window.__tracks.filter((t) => t.readyState === "live").length === 1`), ultra + " → " + wide);
  await ev(`document.querySelectorAll("#lenses button")[1].click(); true`);
  await until(`window.__check().id === "ultra" && !document.getElementById("shoot").disabled`); await sleep(500);
  await ev(`window.__SHOOT_MS = 2000; document.getElementById("shoot").click(); true`); await sleep(400);
  check("T6 「5秒後に撮る」を押すと、残りの秒を出し、すぐには撮らない", /あと \d 秒/.test(await text("sub")) && (await st()).shot === null, await text("sub"));
  check("T7 時間が来ると、映像の画素のまま撮れて、表示する", await until(`!!window.__check().shot`, 6000) && (await st()).shot.w === 1440 && (await st()).shot.h === 1920 && (await st()).shot.sharp > 100 && await ev(`!document.getElementById("result").hidden`), JSON.stringify(await st()));
  check("T8 秒ごとの音と、撮った時の音を鳴らす", (await ev("window.__tones")) >= 3, String(await ev("window.__tones")));
  check("T9 スマホの幅で、横にはみ出さない", await ev(`document.documentElement.scrollWidth <= window.innerWidth`));
  await shot("rear_result.png");
  await ev(`window.__saved = []; Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true }); HTMLAnchorElement.prototype.click = function () { window.__saved.push(this.download); }; document.getElementById("save").click(); true`); await sleep(1500);
  check("T10 保存ボタンで JPEG になる", await ev(`window.__saved.length === 1 && /^closeup_\\d{8}_\\d{6}\\.jpg$/.test(window.__saved[0])`), JSON.stringify(await ev("window.__saved")));
  await open("?deny=1");
  check("T11 カメラが許可されない時は、知らせる", await until(`/許可されていません/.test(document.getElementById("sub").textContent)`, 5000), await text("sub"));
  const real = errors.filter((e) => !/^(INFO:|[IW]\d{4} )/.test(e));
  check("T12 画面のエラーがない", real.length === 0, real.join(" | "));
  check("T13 外部への通信がない", [...hosts].every((h) => h === host), [...hosts].join(" "));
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
