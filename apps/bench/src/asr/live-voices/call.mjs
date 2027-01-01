// A video call on this Mac alone, to run beside the live voices: two windows,
// each sending the other a synthetic camera and microphone over WebRTC
// (Chromium's, from Electron), nothing on the network but the loopback.
// Two sides on one machine encode and decode twice what one caller does.
//
//   npx electron call.mjs SECONDS OUT.jsonl     (from apps/desktop, which has Electron)
//
// Writes one line every 5 s and side: frames sent, received, shown and
// dropped since the last, the freezes, and what limits the encoder.
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";

const [seconds, out] = process.argv.slice(-2);
for (const [name, value] of [
  ["disable-backgrounding-occluded-windows"],
  ["disable-renderer-backgrounding"],
  ["autoplay-policy", "no-user-gesture-required"],
])
  app.commandLine.appendSwitch(name, value);
// Its profile goes with it: nothing stays in the user's library.
const folder = mkdtempSync(join(tmpdir(), "call-"));
app.setPath("userData", join(folder, "profile"));

const page = `<body style="margin:0;background:#000"><video id=v autoplay playsinline muted style="width:100%"></video><script>
const { ipcRenderer } = require("electron");
const first = location.hash === "#0";
const peer = new RTCPeerConnection();
const tell = (m) => ipcRenderer.send("signal", JSON.stringify(m));
peer.onicecandidate = ({ candidate }) => candidate && tell({ candidate });
peer.ontrack = ({ streams }) => (v.srcObject = streams[0]);
let shown = 0;
const count = () => { shown += 1; v.requestVideoFrameCallback(count); };
v.requestVideoFrameCallback(count);
const waiting = [];
ipcRenderer.on("signal", async (_, text) => {
  const m = JSON.parse(text);
  if (m.sdp) {
    await peer.setRemoteDescription(m.sdp);
    for (const c of waiting.splice(0)) await peer.addIceCandidate(c);
    if (m.sdp.type === "offer") { await media; await peer.setLocalDescription(); tell({ sdp: peer.localDescription }); }
  } else if (peer.remoteDescription) await peer.addIceCandidate(m.candidate);
  else waiting.push(m.candidate);
});
const media = (async () => {
  // A drawn picture that never rests, as a person in front of a camera, and a tone: no permission asked.
  const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 720 });
  const draw = canvas.getContext("2d");
  let n = 0;
  setInterval(() => {
    n += 1;
    draw.fillStyle = "hsl(" + (n % 360) + " 30% 40%)";
    draw.fillRect(0, 0, 1280, 720);
    for (let i = 0; i < 60; i += 1) {
      draw.fillStyle = "hsl(" + ((i * 37 + n) % 360) + " 60% 60%)";
      draw.fillRect((i * 97 + n * (1 + (i % 5))) % 1280, (i * 53 + n * (i % 3)) % 720, 40, 30);
    }
  }, 1000 / 30);
  const sound = new AudioContext();
  const tone = new OscillatorNode(sound, { frequency: 220 });
  const output = new MediaStreamAudioDestinationNode(sound);
  tone.connect(output);
  tone.start();
  const stream = new MediaStream([...canvas.captureStream(30).getTracks(), ...output.stream.getTracks()]);
  for (const track of stream.getTracks()) {
    const sender = peer.addTrack(track, stream);
    if (track.kind !== "video") continue;
    // 720p all along, as a call between two: the loopback has the room for it.
    const parameters = sender.getParameters();
    parameters.degradationPreference = "maintain-resolution";
    for (const encoding of parameters.encodings) encoding.maxBitrate = 2500000;
    await sender.setParameters(parameters);
  }
})();
ipcRenderer.on("go", async () => { await media; await peer.setLocalDescription(); tell({ sdp: peer.localDescription }); });
let last = {};
setInterval(async () => {
  const now = { shown };
  for (const s of (await peer.getStats()).values()) {
    if (s.type === "outbound-rtp" && s.kind === "video") Object.assign(now, { sent: s.framesSent, height: s.frameHeight, limit: s.qualityLimitationReason, encoding: s.totalEncodeTime });
    if (s.type === "inbound-rtp" && s.kind === "video") Object.assign(now, { received: s.framesReceived, dropped: s.framesDropped, freezes: s.freezeCount, frozen: s.totalFreezesDuration });
  }
  const line = { ...now };
  for (const k of ["shown", "sent", "received", "dropped", "freezes", "frozen", "encoding"]) line[k] = (now[k] ?? 0) - (last[k] ?? 0);
  last = now;
  ipcRenderer.send("stats", line);
}, 5000);
</script>`;

// Not awaited at the top: Electron is ready only once this module has run.
void app.whenReady().then(async () => {
  const file = join(folder, "call.html");
  writeFileSync(file, page);
  const sides = [0, 1].map(
    (side) =>
      new BrowserWindow({
        x: 40 + side * 660,
        y: 80,
        width: 640,
        height: 400,
        webPreferences: {
          nodeIntegration: true,
          contextIsolation: false,
          backgroundThrottling: false,
        },
      }),
  );
  for (const side of sides)
    side.webContents.on("console-message", ({ level, message }) => {
      if (level === "error") console.error(message);
    });
  await Promise.all(sides.map((side, index) => side.loadFile(file, { hash: String(index) })));
  const other = (sender) => sides.find((side) => side.webContents !== sender);
  ipcMain.on("signal", (event, text) => other(event.sender)?.webContents.send("signal", text));
  ipcMain.on("stats", (event, line) => {
    const side = sides.findIndex((each) => each.webContents === event.sender);
    appendFileSync(out, `${JSON.stringify({ at: Date.now(), side, ...line })}\n`);
  });
  sides[0].webContents.send("go");
  setTimeout(
    () => {
      rmSync(folder, { recursive: true, force: true });
      app.quit();
    },
    Number(seconds) * 1000,
  );
});
