const {
  app,
  BrowserWindow,
  globalShortcut,
  dialog,
  Notification,
  ipcMain,
  screen,
  desktopCapturer,
  session,
  systemPreferences,
  safeStorage,
  clipboard,
  ClipboardItem,
  nativeImage,
  shell,
  Menu,
  Tray,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const {
  languageCatalog,
  languageCode,
  languageInstructions,
  whisperLanguage,
} = require("./languages");
const { LocalCommands, folders, programs, validate } = require("./commands");
const { SuperAgent } = require("./super-agent");
const { Pairing, me, revoke, storeKey, readKey } = require("./account");
const { page } = require("./origin");
const { Updates } = require("./updates");
const { permissions, requestMicrophone } = require("./permissions");
const { Visibility } = require("./visibility");
const {
  pointerMode,
  movedDuringAction,
  watchMovement,
  alignWindowsPointer,
} = require("./input-guard");
const name = "Viato Desktop";
let visibility;
const shortcuts = new LocalCommands();
const linux = process.platform === "linux";
const driver = linux ? require("./linux").linux() : require("./native");
// Keep overlay bounds and input transparency under XWayland. Hyprland handles
// actual input and capture, including native Wayland clients.
if (driver.hypr) app.commandLine.appendSwitch("ozone-platform", "x11");
const mac = process.platform === "darwin";
let bar,
  overlay,
  tray,
  live,
  panel,
  voice = false,
  busy = false,
  epoch = 0,
  previous,
  escapeTime = 0,
  idleTimer,
  clearMarks;
let config = {},
  configPath,
  shortcut;
const ui = (name, data) =>
  !bar.isDestroyed() && bar.webContents.send("ui", name, data);
const status = (text) => ui("status", text);
const primary = () => screen.getPrimaryDisplay();
const permissionState = () =>
  permissions(process.platform, systemPreferences, driver.hypr);
const updates = new Updates({
  app,
  dialog,
  shell,
  Notification,
  busy: () => busy || voice,
  beforeRestart: () => stop(),
  progress: (text) => {
    tray?.setToolTip(text || (voice ? listeningTip() : name));
    if (panel && !panel.isDestroyed())
      panel.webContents.send("ui", "updateProgress", text);
  },
});
ipcMain.handle("checkUpdates", () => updates.check());
// Like update checks, pointer tolerance is available without a provider.
ipcMain.handle("pointerMode", (_, mode) => {
  if (mode !== pointerMode(mode)) throw Error("Unknown pointer tolerance.");
  write({ ...config, pointerMode: mode });
});
ipcMain.handle("automaticUpdates", (_, enabled) => {
  write({ ...config, automaticUpdates: enabled === true });
  updates.schedule(config.automaticUpdates);
});
const signedIn = () => !!readKey(config, safeStorage);
function write(next) {
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
}
function settings() {
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    automaticUpdates: !!config.automaticUpdates,
    signedIn: signedIn(),
    profile: signedIn() ? config.profile || null : null,
    language: languageCode(config.language),
    languages: languageCatalog(),
    preferences: config.preferences || "",
    slow: !!config.slow,
    pointerMode: pointerMode(config.pointerMode),
    shortcut,
    autoListen: !!config.autoListen,
    onboarded: !!config.onboarded && signedIn(),
    platform: process.platform,
    hypr: !!driver.hypr,
    permissions: permissionState(),
  };
}
// Tell both windows whenever the account or preferences change.
function publish() {
  const state = settings();
  for (const win of [bar, panel])
    if (win && !win.isDestroyed())
      win.webContents.send("ui", "settings", state);
  return state;
}
const pairing = new Pairing({ open: (url) => shell.openExternal(url) });
let profileCheck = 0;
// Keep the agent name and token balance current without slowing a request.
async function refreshProfile(force = false) {
  const key = readKey(config, safeStorage);
  if (!key) return settings();
  if (!force && Date.now() - profileCheck < 45000) return settings();
  profileCheck = Date.now();
  try {
    const profile = await me(key);
    if (!profile) signOutLocally();
    else if (readKey(config, safeStorage) === key)
      write({ ...config, profile });
  } catch {
    // Offline. Keep showing the last known account.
  }
  return publish();
}
function signOutLocally() {
  const next = { ...config, autoListen: false };
  delete next.secret;
  delete next.profile;
  write(next);
  stop();
}
ipcMain.handle("signIn", async () => {
  const { key, profile } = await pairing.start();
  write({ ...storeKey(config, key, safeStorage), profile });
  profileCheck = Date.now();
  if (panel && !panel.isDestroyed()) {
    panel.show();
    panel.focus();
  }
  return publish();
});
ipcMain.handle("cancelSignIn", () => pairing.cancel());
ipcMain.handle("signOut", async () => {
  pairing.cancel();
  const key = readKey(config, safeStorage);
  signOutLocally();
  if (key) await revoke(key);
  const state = publish();
  bar.hide();
  openPanel("welcome");
  return state;
});
ipcMain.handle("account", () => refreshProfile(true));
ipcMain.handle("open", (_, target) => shell.openExternal(page(target)));
const openMicrophone = () =>
  shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  );
ipcMain.handle("permissions", async (_, action) => {
  if (action === "input" && mac) {
    systemPreferences.isTrustedAccessibilityClient(true);
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
  }
  if (action === "screen" && mac)
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  if (action === "mic" && mac)
    await requestMicrophone(systemPreferences, openMicrophone);
  if (action === "mic" && process.platform === "win32")
    shell.openExternal("ms-settings:privacy-microphone");
  if (action === "help" && linux)
    shell.openExternal(
      "https://github.com/RussellPetty/opensky/blob/main/docs/linux.md",
    );
  return permissionState();
});
ipcMain.handle("testScreen", async () => {
  if (driver.hypr) {
    const output = await driver.monitor();
    if (!(await driver.screenshot(output.name)).length)
      throw Error("No screen image from grim.");
    return true;
  }
  return false;
});
function position(height) {
  const a = primary().workArea;
  bar.setBounds({
    x: Math.round(a.x + (a.width - 520) / 2),
    y: a.y + 12,
    width: 520,
    height,
  });
}
function show() {
  if (visibility) visibility.parked = false;
  if (!bar.isFocused()) previous = driver.active?.();
  bar.show();
  bar.focus();
  ui("focus");
}
async function release() {
  if (!bar.isFocused()) return;
  if (driver.hypr) {
    await driver.release();
    return;
  }
  if (linux) {
    bar.hide();
    bar.showInactive();
    return;
  }
  bar.blur();
  if (previous) driver.focus?.(previous);
}
function watchEscape() {
  if (!globalShortcut.isRegistered("Escape"))
    globalShortcut.register("Escape", () => {
      const now = Date.now();
      if (now - escapeTime < 1000) {
        stop();
        bar.hide();
      } else {
        stop();
        watchEscape();
        setTimeout(() => {
          if (!busy && !voice) globalShortcut.unregister("Escape");
        }, 1050);
        status("Paused · Esc again to close");
      }
      escapeTime = now;
    });
}
function cancel() {
  disarm();
  epoch++;
  ui("cancel");
  if (!overlay.isDestroyed()) {
    overlay.hide();
    overlay.webContents.send("clear");
  }
}
function stop(message = "") {
  shortcuts.reset();
  clearTimeout(idleTimer);
  cancel();
  live?.close();
  live = null;
  voice = busy = false;
  visibility?.restore();
  tray?.setToolTip(name);
  globalShortcut.unregister("Escape");
  ui("reset");
  status(message);
}
function listeningTip() {
  return name + " · Listening";
}
function finish(message) {
  visibility?.restore();
  tray?.setToolTip(voice ? listeningTip() : name);
  disarm();
  busy = false;
  status(message);
  ui("busy", false);
  if (!voice) {
    globalShortcut.unregister("Escape");
    ui("release");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      live?.close();
      live = null;
    }, 90000);
  }
}
// Only monitor physical input while a model is deciding what to do.
const cursor = () =>
  driver.hypr ? driver.cursor() : screen.getCursorScreenPoint();
let monitor;
function disarm() {
  clearInterval(monitor);
  monitor = null;
}
function arm() {
  disarm();
  const moved = watchMovement(config.pointerMode);
  let reading = false;
  const id = (monitor = setInterval(
    async () => {
      if (reading) return;
      reading = true;
      let current;
      try {
        current = await cursor();
      } catch (e) {
        if (id === monitor) stop(e.message);
        return;
      } finally {
        reading = false;
      }
      if (id !== monitor) return;
      if (bar.isDestroyed()) return disarm();
      if (moved(current) || driver.typing() || bar.isFocused()) {
        live?.interrupt();
        finish("Paused · You took control");
      }
    },
    driver.hypr ? 140 : 45,
  ));
}
let requestId = 0;
const requests = new Map();
ipcMain.on("result", (_, id, value, error) => requests.get(id)?.(value, error));
async function media(kind, arg) {
  if (driver.hypr && kind !== "record") {
    const output = await driver.monitor();
    let img = nativeImage.createFromBuffer(
      await driver.screenshot(output.name),
    );
    if (img.isEmpty()) throw Error("No screen image from grim.");
    const { width, height } = img.getSize();
    if (kind === "crop") {
      const x = Math.floor((width * arg.x) / 1000),
        y = Math.floor((height * arg.y) / 1000);
      return img
        .crop({
          x,
          y,
          width: Math.max(1, Math.floor((width * arg.w) / 1000)),
          height: Math.max(1, Math.floor((height * arg.h) / 1000)),
        })
        .toDataURL();
    }
    if (Math.max(width, height) > 1440)
      img = img.resize(width >= height ? { width: 1440 } : { height: 1440 });
    return "data:image/jpeg;base64," + img.toJPEG(78).toString("base64");
  }
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(
      () => requests.get(id)?.(null, "Screen capture timed out."),
      25000,
    );
    requests.set(id, (value, error) => {
      clearTimeout(timer);
      requests.delete(id);
      if (error) reject(Error(error));
      else resolve(value);
    });
    ui("media", { id, kind, arg });
  });
}
function mark(s) {
  if (!overlay.isVisible()) overlay.setBounds(primary().bounds);
  overlay.showInactive();
  overlay.webContents.send("mark", s);
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    overlay.hide();
    overlay.webContents.send("clear");
  }, 7000);
}
async function openProgram(name) {
  if (folders.includes(name)) {
    const error = await shell.openPath(app.getPath(name));
    if (error) throw Error("Could not open the " + name + " folder.");
    return;
  }
  if (linux) return driver.launch(name);
  const target = programs[name][mac ? 0 : 1];
  if (mac) await promisify(execFile)("/usr/bin/open", ["-a", target]);
  else if (target.endsWith(".exe"))
    await new Promise((resolve, reject) => {
      const child = require("node:child_process").spawn(target, [], {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  else await shell.openExternal(target);
}
async function act(steps, localOnly = false) {
  disarm();
  if (!localOnly) shortcuts.reset();
  const token = epoch;
  const bounds = driver.hypr ? await driver.monitor() : primary().bounds;
  const mode = pointerMode(config.pointerMode);
  let last = await cursor(),
    result = "";
  const check = async () => {
    const current = await cursor();
    if (token !== epoch) throw Error("Cancelled");
    if (
      movedDuringAction(mode, last, current) ||
      bar.isFocused() ||
      driver.typing()
    )
      throw Error("Paused · You took control");
    return current;
  };
  for (const s of validate(steps)) {
    const a = s.action;
    if (token !== epoch) throw Error("Cancelled");
    const pointerInput = a.includes("click") || a === "scroll";
    let observed;
    if (!["label", "line", "box", "open", "record"].includes(a))
      observed = await check();
    status(a.replaceAll("_", " ") + "…");
    if (["label", "box", "line"].includes(a)) {
      mark(s);
      continue;
    }
    if (a === "copy_region") {
      const data = await media("crop", s);
      await check();
      const prefix = "data:image/png;base64,";
      if (!data.startsWith(prefix)) throw Error("Expected a PNG screenshot");
      const image = new Blob(
        [Buffer.from(data.slice(prefix.length), "base64")],
        {
          type: "image/png",
        },
      );
      await clipboard.write([new ClipboardItem({ "image/png": image })]);
      result = localOnly ? "Screenshot copied" : "Screenshot copied";
      continue;
    }
    if (a === "record") {
      const data = await media("record", s.seconds);
      if (token !== epoch) return;
      const file = path.join(
        app.getPath("videos"),
        "Viato-" + Date.now() + ".webm",
      );
      await fs.promises.writeFile(file, Buffer.from(data));
      result = "Saved " + file;
      continue;
    }
    if (a === "open") {
      await openProgram(s.text);
      if (!localOnly) await delay(220);
      continue;
    }
    if (a === "wait") {
      await delay(400);
      continue;
    }
    if (mac && !systemPreferences.isTrustedAccessibilityClient(false))
      throw Error("Allow Accessibility in Settings to control apps.");
    if (s.x != null && (a === "move" || pointerInput)) {
      const p = {
        x:
          bounds.x +
          Math.min(bounds.width - 1, Math.round((s.x * bounds.width) / 1000)),
        y:
          bounds.y +
          Math.min(bounds.height - 1, Math.round((s.y * bounds.height) / 1000)),
      };
      const start = last;
      const frames = config.slow ? 16 : 1;
      for (let i = 1; i <= frames; i++) {
        await check();
        last = {
          x: Math.round(start.x + ((p.x - start.x) * i) / frames),
          y: Math.round(start.y + ((p.y - start.y) * i) / frames),
        };
        await driver.move(
          mac || driver.hypr ? last : screen.dipToScreenPoint(last),
        );
        if (frames > 1) await delay(12);
      }
      if (a.includes("click")) await delay(15);
      if (
        a.includes("click") ||
        (a === "scroll" && process.platform === "win32")
      )
        observed = await check();
    }
    if (pointerInput) {
      if (visibility.park(last)) {
        await delay(35);
        observed = await check();
      }
      if (process.platform === "win32")
        alignWindowsPointer(last, observed, screen, driver.move, mode);
    }
    if (a.includes("click")) {
      await driver.click(
        last,
        a === "right_click" ? "right" : "left",
        a === "double_click" ? 2 : 1,
      );
    }
    if (a === "scroll") await driver.scroll(s.dy);
    if (a === "press") {
      // Otherwise our global stop shortcut intercepts Escape before it
      // reaches the active app (e.g. leaving a text box in Excalidraw).
      const sendEscape =
        s.text.trim().toLowerCase() === "escape" &&
        globalShortcut.isRegistered("Escape");
      if (sendEscape) globalShortcut.unregister("Escape");
      try {
        await driver.press(s.text);
      } finally {
        if (sendEscape && token === epoch && (busy || voice)) watchEscape();
      }
    }
    if (a === "type") {
      for (const chunk of linux ? [s.text] : s.text.match(/.{1,60}/gsu)) {
        await check();
        await driver.type(chunk);
        await delay(12);
      }
    }
    if (!localOnly) await delay(config.slow ? 250 : 55);
  }
  return result;
}
function connect() {
  const key = readKey(config, safeStorage);
  if (!key) {
    const e = Error("Sign in to Viato to use your Super Agent.");
    e.action = "signin";
    throw e;
  }
  clearTimeout(idleTimer);
  if (live) return live;
  let settled;
  function prepare() {
    if (visibility.park()) {
      tray.setToolTip(voice ? listeningTip() : name + " · Working");
      settled = delay(55);
    }
  }
  return (live = new SuperAgent(key, {
    prepare,
    language: languageCode(config.language),
    preferences: [languageInstructions(config.language), config.preferences]
      .filter(Boolean)
      .join("\n"),
    cancel,
    shortcuts,
    act,
    done: (message) => {
      finish(message);
      refreshProfile();
    },
    error: (message, action) => {
      if (action === "signin") signOutLocally();
      stop(message);
      if (action) ui("action", action);
      publish();
    },
    status: (text) => {
      busy = true;
      ui("busy", true);
      watchEscape();
      status(text);
    },
    frame: async () => {
      const token = epoch;
      prepare();
      await settled;
      if (token !== epoch) return "";
      return media("frame");
    },
    arm,
  }));
}
function fail(e) {
  stop(e.message);
  if (e.action) ui("action", e.action);
}
ipcMain.handle("settings", settings);
ipcMain.handle("save", (_, prefs) => {
  write({
    ...config,
    language: languageCode(prefs.language ?? config.language),
    preferences: String(prefs.preferences ?? config.preferences ?? "").slice(
      0,
      3000,
    ),
    slow: !!prefs.slow,
    autoListen: !!prefs.autoListen && signedIn(),
  });
  stop();
  return publish();
});
// Onboarding is complete once the person is signed in and has seen permissions.
ipcMain.handle("finish", (_, listen) => {
  if (!signedIn()) throw Error("Sign in to Viato first.");
  write({ ...config, onboarded: true });
  const state = publish();
  panel?.hide();
  show();
  if (listen === true) ui("listen");
  return state;
});
ipcMain.on("panel", (_, view) => openPanel(view === "account" ? view : ""));
ipcMain.on("closePanel", () => {
  pairing.cancel();
  panel?.hide();
  if (settings().onboarded) show();
});
ipcMain.on("resize", (_, h) => {
  if (bar.isDestroyed()) return;
  const height = Math.max(82, Math.min(420, Math.ceil(h)));
  const bounds = bar.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (bounds.height !== height || bounds.y !== y)
    bar.setBounds({ ...bounds, y, width: 520, height });
});
ipcMain.on("stop", () => stop());
ipcMain.on("hide", () => {
  stop();
  bar.hide();
});
ipcMain.on("audio", (_, bytes) => {
  if (voice) live?.audio(bytes);
});
ipcMain.handle("voice", async (_, automatic = false) => {
  const requested = epoch;
  if (!whisperLanguage(config.language))
    throw Error(
      "Voice isn’t available in this language yet. Type your request instead.",
    );
  if (mac)
    await requestMicrophone(
      systemPreferences,
      automatic ? null : openMicrophone,
    );
  if (requested !== epoch) return;
  let client;
  try {
    client = connect();
  } catch (e) {
    if (e.action) ui("action", e.action);
    throw e;
  }
  await release();
  if (requested !== epoch) return;
  voice = true;
  ui("busy", false);
  tray.setToolTip(listeningTip());
  watchEscape();
  status("Listening…");
  return { capture: !driver.hypr, rate: client.rate };
});
ipcMain.on("command", async (_, input) => {
  if (typeof input !== "string" || !input.trim()) return;
  const step = shortcuts.match(input, config.language);
  if (live) live.interrupt();
  else cancel();
  watchEscape();
  clearTimeout(idleTimer);
  const token = epoch;
  busy = true;
  ui("busy", true);
  try {
    await release();
    if (token !== epoch) return;

    if (step) {
      if (!["label", "open", "record", "copy_region"].includes(step.action))
        await delay(35);
      if (token !== epoch) return;
      const result = await act([step], true);
      if (token === epoch) {
        shortcuts.completed(step);
        finish(result || "Done");
      }
    } else {
      const client = connect();
      await client.ask(input).catch((e) => client.fail(e.message, e.action));
    }
  } catch (e) {
    if (token === epoch) fail(e);
  }
});
function windowFor(file, options) {
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
    ...options,
  });
  if (options.alwaysOnTop !== false) {
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file + ".html"));
  return win;
}
// Onboarding and settings share one window. It is created on first use.
const panelSize = { width: 920, height: 660 };
function openPanel(view = "") {
  stop();
  if (!panel || panel.isDestroyed()) {
    const area = primary().workArea;
    panel = windowFor("panel", {
      ...panelSize,
      x: Math.round(area.x + (area.width - panelSize.width) / 2),
      y: Math.round(area.y + Math.max(0, (area.height - panelSize.height) / 2)),
      alwaysOnTop: false,
      skipTaskbar: false,
      title: name,
      icon: path.join(__dirname, "../assets/window.png"),
    });
    panel.once("ready-to-show", () => {
      panel.show();
      panel.focus();
    });
    panel.on("closed", () => {
      pairing.cancel();
      panel = null;
    });
  } else {
    panel.show();
    panel.focus();
  }
  panelView = view;
  panel.webContents.send("ui", "view", view);
  refreshProfile();
}
let panelView = "";
ipcMain.handle("view", () => panelView);
if (!app.requestSingleInstanceLock() || process.argv.includes("--stop"))
  app.quit();
else
  app.whenReady().then(() => {
    configPath = path.join(app.getPath("userData"), "preferences.json");
    if (fs.existsSync(configPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (saved && typeof saved === "object") config = saved;
      } catch {
        console.warn("Could not read preferences. Using defaults.");
      }
    }
    session.defaultSession.setDisplayMediaRequestHandler(
      async (req, callback) => {
        const frames = [bar, panel]
          .filter((win) => win && !win.isDestroyed())
          .map((win) => win.webContents.mainFrame);
        if (!frames.includes(req.frame)) return callback({});
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: 0, height: 0 },
          });
          const video =
            sources.find((s) => s.display_id === String(primary().id)) ||
            (sources.length === 1 ? sources[0] : null);
          callback(video ? { video } : {});
        } catch {
          callback({});
        }
      },
    );
    overlay = windowFor("overlay", { focusable: false, ...primary().bounds });
    overlay.setIgnoreMouseEvents(true);
    bar = windowFor("bar", {
      width: 520,
      height: 96,
      title: name + " Bar",
      ...(mac ? { type: "panel" } : {}),
    });
    visibility = new Visibility(bar);
    position(96);
    if (process.platform === "win32")
      setInterval(() => {
        if (!bar.isFocused()) previous = driver.active();
      }, 200).unref();
    // Until setup is finished, every entry point leads to the welcome window.
    const open = () => (settings().onboarded ? show() : openPanel("welcome"));
    const toggle = () => {
      if (!settings().onboarded) return openPanel("welcome");
      if (bar.isFocused()) {
        stop();
        bar.hide();
      } else show();
    };
    shortcut = globalShortcut.register("Control+Space", toggle)
      ? "Ctrl + Space"
      : globalShortcut.register("Alt+Space", toggle)
        ? "Alt + Space"
        : "Tray only";
    tray = new Tray(
      nativeImage
        .createFromPath(path.join(__dirname, "../assets/tray.png"))
        .resize({ width: 18, height: 18 }),
    );
    tray.setToolTip(name);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Show Viato", click: open },
        { label: "Stop", click: () => stop() },
        { type: "separator" },
        {
          label: "Settings…",
          click: () => openPanel(settings().onboarded ? "" : "welcome"),
        },
        { label: "Check for Updates…", click: () => updates.check() },
        { type: "separator" },
        { label: "Quit Viato Desktop", click: () => app.quit() },
      ]),
    );
    tray.on("click", open);
    updates.schedule(config.automaticUpdates);
    app.on("activate", open);
    app.on("second-instance", (_, argv) => {
      if (argv.includes("--stop")) {
        stop();
        bar.hide();
      } else open();
    });
    screen.on("display-metrics-changed", () =>
      position(bar.getBounds().height),
    );
    bar.once("ready-to-show", open);
    bar.on("closed", () => {
      disarm();
      clearTimeout(clearMarks);
      live?.close();
      pairing.cancel();
      app.quit();
    });
    refreshProfile(true);
  });
app.on("window-all-closed", () => {});
app.on("will-quit", () => {
  live?.close();
  pairing.cancel();
  globalShortcut.unregisterAll();
});
