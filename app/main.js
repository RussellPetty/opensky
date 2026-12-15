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
// Each window may only use the channels it needs. A message from any other
// frame, or from a window that should not send it, is refused.
const BAR = () => [bar];
const PANEL = () => [panel];
const BOTH = () => [bar, panel];
const fromWindow = (event, windows) =>
  windows().some(
    (win) =>
      win &&
      !win.isDestroyed() &&
      event.senderFrame === win.webContents.mainFrame,
  );
function handle(channel, windows, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!fromWindow(event, windows)) throw Error("Not allowed.");
    return fn(event, ...args);
  });
}
function listen(channel, windows, fn) {
  ipcMain.on(channel, (event, ...args) => {
    if (fromWindow(event, windows)) fn(event, ...args);
  });
}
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
handle("checkUpdates", PANEL, () => updates.check());
// Like update checks, pointer tolerance is available without a provider.
handle("pointerMode", PANEL, (_, mode) => {
  if (mode !== pointerMode(mode)) throw Error("Unknown pointer tolerance.");
  write({ ...config, pointerMode: mode });
});
handle("automaticUpdates", PANEL, (_, enabled) => {
  write({ ...config, automaticUpdates: enabled === true });
  updates.schedule(config.automaticUpdates);
});
const signedIn = () => !!readKey(config, safeStorage);
// The bar is only usable by a signed-in person who has a Super Agent and has
// been through setup on this computer.
const ready = () => !!config.onboarded && signedIn() && !!config.profile?.ready;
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
    onboarded: ready(),
    fast: !!config.fast,
    confirm: !!config.confirm,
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
    // An answer for a key that has since been replaced says nothing about now.
    if (readKey(config, safeStorage) !== key) return publish();
    if (!profile) signOutLocally();
    else write({ ...config, profile });
  } catch {
    // Offline. Keep showing the last known account.
  }
  return publish();
}
// Everything tied to the account goes with it, so the next person to sign in
// on this computer starts clean.
function signOutLocally() {
  const next = { ...config };
  for (const key of [
    "secret",
    "secretOrigin",
    "profile",
    "preferences",
    "onboarded",
    "autoListen",
    "fast",
  ])
    delete next[key];
  write(next);
  stop();
  ui("clear");
}
let signInAttempt = 0;
function cancelSignIn() {
  signInAttempt++;
  pairing.cancel();
}
handle("signIn", PANEL, async () => {
  const attempt = ++signInAttempt;
  const { key, profile } = await pairing.start();
  try {
    // Cancelled, retried or superseded while the browser was open.
    if (attempt !== signInAttempt) throw Error("Sign-in cancelled.");
    write({ ...storeKey(config, key, safeStorage), profile });
  } catch (e) {
    // A key that was issued but not kept must not stay valid.
    revoke(key);
    throw e;
  }
  profileCheck = Date.now();
  if (panel && !panel.isDestroyed()) {
    panel.show();
    panel.focus();
  }
  return publish();
});
handle("cancelSignIn", PANEL, () => cancelSignIn());
handle("signOut", PANEL, async () => {
  cancelSignIn();
  const key = readKey(config, safeStorage);
  signOutLocally();
  const revoked = key ? await revoke(key) : true;
  const state = publish();
  bar.hide();
  openPanel("welcome");
  // Signed out here either way. Say so if Viato could not be told.
  return { ...state, revoked };
});
handle("account", PANEL, () => refreshProfile(true));
handle("open", BOTH, (_, target) => shell.openExternal(page(target)));
const openMicrophone = () =>
  shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  );
handle("permissions", PANEL, async (_, action) => {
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
let panelCaptureUntil = 0;
handle("testScreen", PANEL, async () => {
  // The permission check is about to ask for the screen. Allow it briefly.
  panelCaptureUntil = Date.now() + 15000;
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
  // The screen is only captured while a request needs it.
  if (voice) ui("idle");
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
listen("result", BAR, (_, id, value, error) => {
  if (Number.isInteger(id)) requests.get(id)?.(value, error);
});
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
// Actions that change something, as opposed to pointing things out.
const changes = (s) =>
  !["label", "box", "line", "wait", "copy_region", "record"].includes(s.action);
const describe = (s) =>
  s.action === "type"
    ? "type “" + s.text.slice(0, 60) + (s.text.length > 60 ? "…" : "") + "”"
    : ["press", "open"].includes(s.action)
      ? s.action + " " + s.text
      : s.action.replaceAll("_", " ");
let approval;
listen("approval", BAR, (_, ok) => approval?.(ok === true));
// Show what is about to happen and wait for a yes. Used when the person has
// asked to approve each action, and whenever the agent explains itself while
// acting, which is how it asks before something that cannot be undone.
async function approve(steps, said, token) {
  const planned = steps.filter(changes);
  if (!planned.length) return;
  planned.forEach((s, i) => {
    if (s.x != null)
      mark({ action: "label", x: s.x, y: s.y, text: String(i + 1) });
  });
  visibility?.restore();
  if (!bar.isVisible()) bar.showInactive();
  ui("approve", {
    said: String(said || "").slice(0, 600),
    steps: planned.map(describe).slice(0, 8),
  });
  const ok = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 120000);
    approval = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
  });
  approval = null;
  ui("approve", null);
  if (!overlay.isDestroyed()) overlay.webContents.send("clear");
  if (token !== epoch) throw Error("Cancelled");
  if (!ok) throw Error("Stopped · Nothing was changed");
  await release();
  await delay(120);
}
async function act(steps, localOnly = false, said = "") {
  disarm();
  if (!localOnly) shortcuts.reset();
  const token = epoch;
  validate(steps);
  if (steps.some((s) => s.action === "speed")) {
    // Only the person can change speed, never the agent.
    if (!localOnly || steps.length !== 1) throw Error("Unsupported action");
    const fast = steps[0].text === "fast";
    write({ ...config, fast });
    publish();
    return fast
      ? "Fast mode is on. It uses tokens at twice the rate."
      : "Back to normal speed.";
  }
  if (!localOnly && (config.confirm || said)) await approve(steps, said, token);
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
      if (!localOnly) await check();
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
      if (!localOnly) await check();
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
    // Stop may have been pressed while the pointer was moving.
    if (token !== epoch) throw Error("Cancelled");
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
      // Short pieces, so Stop and taking over cut typing off quickly.
      for (const chunk of s.text.match(/.{1,60}/gsu)) {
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
    fast: () => !!config.fast,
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
handle("settings", BOTH, settings);
handle("save", PANEL, (_, prefs) => {
  write({
    ...config,
    language: languageCode(prefs.language ?? config.language),
    preferences: String(prefs.preferences ?? config.preferences ?? "").slice(
      0,
      3000,
    ),
    slow: !!prefs.slow,
    fast: prefs.fast === undefined ? !!config.fast : prefs.fast === true,
    confirm:
      prefs.confirm === undefined ? !!config.confirm : prefs.confirm === true,
    autoListen: !!prefs.autoListen && signedIn(),
  });
  // New instructions apply from the next request. Work in progress is left
  // alone unless the person is using Settings instead of watching it.
  if (busy || voice) stop();
  else {
    live?.close();
    live = null;
  }
  return publish();
});
// Onboarding is complete once the person is signed in and has seen permissions.
handle("finish", PANEL, (_, listen) => {
  if (!signedIn()) throw Error("Sign in to Viato first.");
  if (!config.profile?.ready)
    throw Error("Create your Super Agent in Viato first.");
  write({ ...config, onboarded: true });
  const state = publish();
  panel?.hide();
  show();
  if (listen === true) ui("listen");
  return state;
});
listen("panel", BAR, (_, view) => openPanel(view === "account" ? view : ""));
listen("closePanel", PANEL, () => {
  cancelSignIn();
  panel?.hide();
  if (settings().onboarded) show();
});
listen("resize", BAR, (_, h) => {
  if (bar.isDestroyed()) return;
  const height = Math.max(82, Math.min(420, Math.ceil(h)));
  const bounds = bar.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (bounds.height !== height || bounds.y !== y)
    bar.setBounds({ ...bounds, y, width: 520, height });
});
listen("stop", BAR, () => stop());
listen("hide", BAR, () => {
  stop();
  bar.hide();
});
listen("audio", BAR, (_, bytes) => {
  // One 20 ms block of 16-bit mono audio. Anything else is dropped.
  if (voice && bytes instanceof ArrayBuffer && bytes.byteLength <= 4096)
    live?.audio(bytes);
});
handle("voice", BAR, async (_, automatic = false) => {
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
  return { rate: client.rate };
});
listen("command", BAR, async (_, input) => {
  if (typeof input !== "string" || !input.trim() || input.length > 4000) return;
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
      cancelSignIn();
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
handle("view", PANEL, () => panelView);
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
        const frames = [bar, Date.now() < panelCaptureUntil ? panel : null]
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
