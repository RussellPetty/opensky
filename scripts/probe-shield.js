// Is a window with content protection left out of what getDisplayMedia sees?
const { app, BrowserWindow, session, desktopCapturer, screen } = require("electron");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log("SHIELD timeout"); process.exit(1); }, 90000);
app.whenReady().then(async () => {
  session.defaultSession.setDisplayMediaRequestHandler(async (req, callback) => {
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
    callback({ video: sources[0] });
  });
  const display = screen.getPrimaryDisplay();
  const marked = new BrowserWindow({ x: 200, y: 200, width: 300, height: 200, frame: false, transparent: true, hasShadow: false, alwaysOnTop: true, show: false, ...(process.platform === "darwin" ? { type: "panel" } : {}) });
  marked.setAlwaysOnTop(true, "floating");
  await marked.loadURL("data:text/html,<body style='margin:0;background:rgb(255,0,255)'>");
  marked.showInactive();
  const eye = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await eye.loadFile(require("node:path").join(__dirname, "..", "app", "overlay.html")).catch(() => eye.loadURL("about:blank"));
  const look = (at) => eye.webContents.executeJavaScript(`(async () => {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const v = document.createElement("video"); v.muted = true; v.srcObject = s; await v.play();
    await new Promise((r) => setTimeout(r, 1200));
    const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0);
    const x = Math.round(${at.x} * v.videoWidth), y = Math.round(${at.y} * v.videoHeight);
    const d = [...c.getContext("2d").getImageData(x, y, 1, 1).data];
    s.getTracks().forEach((t) => t.stop());
    return [v.videoWidth, v.videoHeight, ...d];
  })()`, true);
  const at = { x: 350 / display.bounds.width, y: 300 / display.bounds.height };
  for (const on of [false, true, false]) {
    marked.setContentProtection(on);
    await wait(700);
    const seen = await look(at);
    const magenta = seen[2] > 200 && seen[3] < 80 && seen[4] > 200;
    console.log("SHIELD protection", on, "window in the picture:", magenta, JSON.stringify(seen));
  }
  process.exit(0);
}).catch((e) => { console.log("SHIELD error", e.message); process.exit(1); });
