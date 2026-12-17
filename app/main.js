const {
  app,
  autoUpdater,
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
const {
  LocalCommands,
  folders,
  programs,
  validate,
  beforeLooking,
  movesAbout,
  lookAgain,
  typedLines,
  breaksLine,
  draftInPieces,
  onePiece,
} = require("./commands");
const { level } = require("./speech");
const { SuperAgent } = require("./super-agent");
const { Pairing, me, revoke, storeKey, readKey } = require("./account");
const { page } = require("./origin");
const { Updates } = require("./updates");
const {
  permissions,
  requestMicrophone,
  screenProblem,
} = require("./permissions");
const { Visibility } = require("./visibility");
const {
  pointerMode,
  movedDuringAction,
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
    stuck,
    account,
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
// In memory first: losing the agent closes the bar to this account even if the
// preferences file cannot be written.
function remember(profile) {
  config = { ...config, profile };
  try {
    write(config);
  } catch (e) {
    console.warn("Could not save preferences.", e.message);
  }
}
let profileCheck = 0;
// Counts account checks and losses of the agent. Only the latest counts.
let profileTurn = 0;
let profileSeen = 0;
// Keep the agent name and token balance current without slowing a request.
async function refreshProfile(force = false) {
  const key = readKey(config, safeStorage);
  if (!key) return settings();
  if (!force && Date.now() - profileCheck < 45000) return settings();
  profileCheck = Date.now();
  const turn = ++profileTurn;
  try {
    const profile = await me(key);
    // An answer for a key that has since been replaced says nothing about now.
    if (readKey(config, safeStorage) !== key) return publish();
    // Answers can arrive out of order. One older than what is known is stale.
    if (!profile) signOutLocally();
    else if (turn > profileSeen) {
      profileSeen = turn;
      const was = ready();
      remember(profile);
      // The agent went away: nothing may keep running for this account.
      if (was && !ready()) {
        // Hidden for a moment to take a picture still counts as in use.
        const watching = bar.isVisible() || visibility.parked;
        stop();
        bar.hide();
        // Never just vanish: show how to get the agent back.
        if (watching) openPanel("welcome");
      }
    }
  } catch {
    // Offline. Keep showing the last known account.
  }
  return publish();
}
// Everything tied to the account goes with it, so the next person to sign in
// on this computer starts clean. "Ask before it acts" protects the computer,
// so it stays on whoever signs in.
function withoutAccount(current) {
  const next = { ...current };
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
  return next;
}
// What was asked and done this session. It stays through Stop and pauses, and
// goes with the account.
const memory = [];
function signOutLocally() {
  account++;
  // Nothing still under way is written down after this.
  if (live?.task) live.task.noted = true;
  if (live) live.unheard = false;
  memory.length = 0;
  // Nor is what was being written in the bar left for the next person.
  ui("clear");
  profileSeen = ++profileTurn;
  endPanelChecks();
  // In memory first: signed out means signed out, even if the disk is full.
  config = withoutAccount(config);
  stuck = false;
  try {
    write(config);
  } catch {
    // Take the old file away and try once more: the sign-in must not come
    // back at the next start, and "Ask before it acts" must not be lost.
    try {
      fs.rmSync(configPath, { force: true });
      write(config);
    } catch (e) {
      stuck = true;
      console.warn("Could not save the sign-out.", e.message);
    }
  }
  stop();
  ui("clear");
  if (stuck) {
    // The person has to know, even when nobody pressed Sign out.
    bar.hide();
    openPanel("welcome");
  }
}
let signInAttempt = 0;
// Counts sign-ins and sign-outs, so a setting saved for one account can never
// land on the next.
let account = 0;
// A sign-out that could not be written to disk, however it came about.
let stuck = false;
function cancelSignIn() {
  endPanelChecks();
  signInAttempt++;
  pairing.cancel();
}
handle("signIn", PANEL, async () => {
  const attempt = ++signInAttempt;
  const { key, profile } = await pairing.start();
  try {
    // Cancelled, retried or superseded while the browser was open.
    if (attempt !== signInAttempt) throw Error("Sign-in cancelled.");
    // A new sign-in never inherits another account's instructions or setup,
    // however the previous one ended.
    live?.close();
    live = null;
    write({ ...storeKey(withoutAccount(config), key, safeStorage), profile });
    // Signed in: nothing is remembered from whoever was here before, and what
    // they were writing in the bar is not left for the next person. Not sooner:
    // a sign-in that fails leaves the one who is here as they were.
    memory.length = 0;
    ui("clear");
    account++;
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
const openScreenAccess = () =>
  shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  );
// What a permission check in the panel may use, and until when.
let panelMicUntil = 0;
let panelScreenUntil = 0;
const endPanelChecks = () => (panelMicUntil = panelScreenUntil = 0);
handle("permissions", PANEL, async (_, action) => {
  // The panel is about to try the microphone. Allow that, briefly.
  if (action === "done") {
    endPanelChecks();
    return permissionState();
  }
  if (action === "try-mic") {
    panelMicUntil = Date.now() + 15000;
    return permissionState();
  }
  if (action === "input" && mac) {
    systemPreferences.isTrustedAccessibilityClient(true);
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
  }
  if (action === "screen" && mac) openScreenAccess();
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
handle("testScreen", PANEL, async () => {
  // The permission check is about to ask for the screen. Allow it briefly.
  panelScreenUntil = Date.now() + 15000;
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
// The window to hand the keyboard back to (Windows). Never one of ours: right
// after setup, the setup window just hidden can still count as in front.
function noteFront() {
  const front = driver.active?.();
  previous = null;
  if (!front) return;
  const address = BigInt(require("koffi").address(front));
  const ours = BrowserWindow.getAllWindows().some((win) => {
    const handle = win.getNativeWindowHandle();
    return (
      (handle.length === 8
        ? handle.readBigUInt64LE()
        : BigInt(handle.readUInt32LE())) === address
    );
  });
  if (!ours) previous = front;
}
function show() {
  visibility?.restore();
  if (!bar.isFocused()) noteFront();
  bar.show();
  bar.focus();
  ui("focus");
  // Asking for the bar means wanting something else, whatever had the focus.
  if (busy && !approval) pause("Paused");
}
// Any window of ours that would receive keys, the bar or Settings.
const ownFocus = () =>
  [bar, panel].some(
    (win) => win && !win.isDestroyed() && win.isVisible() && win.isFocused(),
  );
// Hand the keyboard back to the app the person was using. Cancelled work must
// not move the focus or hide anything, so the request is checked at each wait.
let away = false;
async function release(token) {
  if (token !== epoch) return;
  // Until the focus is gone, having it is not the person coming back.
  away = false;
  if (ownFocus()) await letGo(token);
  if (token === epoch) away = !ownFocus();
}
async function letGo(token) {
  if (mac) {
    bar.blur();
    await delay(30);
    if (token !== epoch || !ownFocus()) return;
    // After setup or Settings the whole app is active on a Mac, and blur alone
    // hands the focus straight back. Step behind the app the person was using,
    // then show our windows again without taking the focus.
    app.hide();
    await delay(60);
    app.show();
    await delay(30);
    return;
  }
  if (!bar.isFocused()) return;
  if (driver.hypr) return driver.release();
  if (linux) {
    bar.hide();
    bar.showInactive();
    return;
  }
  bar.blur();
  if (previous) driver.focus?.(previous);
}
// The person took over. Voice stays on, so they can simply say the next thing.
function pause(message) {
  if (voice) voiceCheck.events.push([voiceCheck.blocks, "paused: " + message]);
  if (live) live.interrupt();
  else cancel();
  finish(message);
}
// Coming back to one of our windows while something is pending means they want
// something else. Answering a question in the bar is the exception.
function cameBack() {
  if (busy && away && !approval) {
    pause("Paused");
    // They came to say something else.
    ui("focus");
  }
}
function takeover(message = "Paused · You took control") {
  return Object.assign(Error(message), { paused: true });
}
// The Enter that sent a request may still be down for a moment.
let submitted = 0;
function typing() {
  if (submitted) {
    if (Date.now() - submitted < 1500 && driver.enterDown?.())
      return driver.typing(13);
    submitted = 0;
  }
  return driver.typing();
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
  submitted = 0;
  // A screenshot or recording still on its way is no longer wanted.
  for (const request of [...requests.values()])
    request.settle(null, "Cancelled");
  // A question still on screen is answered no.
  if (approval) settleApproval(approval.id, false);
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
  submitted = 0;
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
      // The conversation is over, so no question from it stays on screen.
      if (!busy) status("");
    }, 600000);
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
// While the agent is only thinking, moving the mouse changes nothing. Typing
// means the person is busy, and coming back to one of our windows means they
// want something else: both pause it. Focus left over from setup or from
// sending the request is not coming back, so it has to be gone once first.
// Once it acts, act() checks the pointer and the window in front as well.
function arm() {
  disarm();
  const id = (monitor = setInterval(() => {
    if (id !== monitor) return;
    if (bar.isDestroyed()) return disarm();
    if (!ownFocus()) away = true;
    else if (away) return cameBack();
    if (typing()) pause("Paused · You started typing");
  }, 45));
}
let requestId = 0;
const requests = new Map();
// The ones that need the screen opened. Watching it come to rest never does.
const capturing = () =>
  [...requests].filter(([, r]) => r.kind !== "still").map(([id]) => id);
// The header of a WebM file: its signature, then the document type by name.
const isWebm = (data) => {
  const head = Buffer.from(data, 0, Math.min(64, data.byteLength));
  return head.readUInt32BE(0) === 0x1a45dfa3 && head.includes("webm");
};
listen("recording", BAR, (_, id) => {
  const request = requests.get(id);
  if (request?.kind !== "record") return;
  request.started = true;
  live?.begun();
});
listen("result", BAR, (_, id, value, error) => {
  const request = Number.isInteger(id) && requests.get(id);
  if (!request) return;
  if (value == null && request.late)
    return request.settle(null, notOpened, "", true);
  if (value == null && error === "refused" && !request.trouble)
    Object.assign(request, {
      trouble: screenProblem(process.platform, 0),
      action: "screen",
    });
  if (value == null)
    return request.settle(
      null,
      request.trouble ||
        (typeof error === "string" && error ? error : "Screen capture failed."),
      request.action,
    );
  // A recording is raw bytes; a screenshot or crop is an image data URL.
  const expected =
    request.kind === "record"
      ? value instanceof ArrayBuffer &&
        value.byteLength > 4 &&
        value.byteLength < 200_000_000 &&
        isWebm(value)
      : typeof value === "string" &&
        value.length < 30_000_000 &&
        value.startsWith("data:image/");
  request.settle(
    expected ? value : null,
    expected ? "" : "Unexpected screen data.",
  );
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
  // Opening the screen again can hang, on a Mac most of all. Start it afresh
  // once before giving up.
  const token = epoch;
  try {
    return await capture(kind, arg, 5000);
  } catch (e) {
    if (!e.late || token !== epoch) throw e;
    console.warn("The screen did not open. Trying again.");
    ui("idle");
    return capture(kind, arg, 15000);
  }
}
let listed = 0;
const notOpened =
  "Your screen didn’t open. Try again, or quit and reopen Viato Desktop.";
function capture(kind, arg, patience) {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    const late = () => {
      const request = requests.get(id);
      if (!request) return;
      // Once it has been recorded it takes as long as it takes, up to a point,
      // and is never recorded a second time.
      if (request.started && !request.extended) {
        request.extended = true;
        timer = setTimeout(late, 60000);
      } else request.settle(null, notOpened, "", !request.started);
    };
    let timer = setTimeout(late, patience);
    requests.set(id, {
      kind,
      patience,
      settle: (value, error, action, late = false) => {
        clearTimeout(timer);
        requests.delete(id);
        if (error) reject(Object.assign(Error(error), { action, late }));
        else resolve(value);
      },
    });
    ui("media", { id, kind, arg });
  });
}
function mark(s, ttl = 7000) {
  if (!overlay.isVisible()) overlay.setBounds(primary().bounds);
  overlay.showInactive();
  overlay.webContents.send("mark", s);
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    overlay.hide();
    overlay.webContents.send("clear");
  }, ttl);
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
// Everything except pointing things out needs a yes when approval is on:
// input, opening apps, recording the screen and writing to the clipboard.
const points = (s) => ["label", "box", "line"].includes(s.action);
const changes = (s) => !["label", "box", "line", "wait"].includes(s.action);
const describe = (s) =>
  s.action === "type"
    ? "type “" + typedLines(s.text).join("\n") + "”"
    : ["press", "open"].includes(s.action)
      ? s.action + " " + s.text
      : s.action === "scroll"
        ? "scroll " + (s.dy < 0 ? "up " : "down ") + Math.abs(s.dy)
        : s.action === "record"
          ? "record the screen for " + s.seconds + " seconds"
          : s.action === "copy_region"
            ? "copy part of the screen to the clipboard"
            : s.action.replaceAll("_", " ");
// One approval at a time. Each has its own id, so a late answer or an old
// timer can never settle a newer question.
let approval = null,
  approvalId = 0;
function settleApproval(id, value) {
  if (!approval || approval.id !== id) return;
  // The Enter that sent the request has long been let go.
  submitted = 0;
  const { timer, resolve } = approval;
  approval = null;
  clearTimeout(timer);
  ui("approve", null);
  resolve(value);
}
listen("approval", BAR, (_, id, ok) => settleApproval(id, ok === true));
let seenWindow = null;
// What is in front: the window, or on a Mac the app. Throws when there is no
// answer: input is then not sent anywhere.
async function frontWindow(check) {
  // There is briefly no front window while one hands over to another.
  for (let attempt = 0; attempt < 4; attempt++) {
    // Whoever is waiting for it still notices the person taking over.
    for (let i = 0; attempt && i < 2; i++) {
      await delay(40);
      await check?.();
    }
    const id = await frontWindowNow();
    if (id) return id;
  }
  throw Error(
    "Couldn’t tell which window is in front. Click the one you want, then ask again.",
  );
}
async function frontWindowNow() {
  if (mac || driver.hypr) {
    try {
      const front = await driver.front();
      return front ? "front:" + front : "";
    } catch {
      return "";
    }
  }
  if (process.platform === "win32") {
    try {
      const front = driver.active();
      return front ? String(require("koffi").address(front)) : "";
    } catch {
      return "";
    }
  }
  const ask = async (command) => {
    const { stdout } = await promisify(execFile)("xdotool", [command], {
      timeout: 1000,
    });
    return /^\d+$/.test(stdout.trim()) ? command + ":" + stdout.trim() : "";
  };
  try {
    return await ask("getactivewindow");
  } catch (e) {
    if (e.code === "ENOENT")
      throw Error("Install xdotool to use this command.");
    // Only a desktop that never publishes the active window falls back to the
    // keyboard focus. Elsewhere "none" means none.
    if (!/support _NET_ACTIVE_WINDOW/i.test(e.stderr || "")) return "";
    return ask("getwindowfocus").catch(() => "");
  }
}
// Show what is about to happen and wait for a yes. Only used when the person has
// asked to approve each action, and before Fast mode is turned on by voice.
async function approve(plan, token) {
  // The same number marks the spot and the line that describes it. A part of
  // the screen about to be copied is outlined in full.
  for (const { step: s, number } of plan.marks)
    mark(
      s.action === "copy_region"
        ? { action: "box", x: s.x, y: s.y, w: s.w, h: s.h, text: number }
        : { action: "label", x: s.x, y: s.y, text: number },
      130000,
    );
  const pointer = plan.scrolls ? await cursor() : null;
  if (token !== epoch) throw Error("Cancelled");
  visibility?.restore();
  if (!bar.isVisible()) bar.showInactive();
  away = false;
  const id = ++approvalId;
  const ok = await new Promise((resolve) => {
    approval = {
      id,
      resolve,
      timer: setTimeout(() => settleApproval(id, false), 120000),
    };
    ui("approve", {
      id,
      said: plan.said,
      steps: plan.steps,
      warning: plan.warning || "",
    });
  });
  if (!overlay.isDestroyed()) {
    overlay.hide();
    overlay.webContents.send("clear");
  }
  if (token !== epoch) throw Error("Cancelled");
  if (!ok) throw Error("Stopped · The remaining actions were not run");
  // Answering with the mouse put the bar in front. Step back, give the focus
  // to the app underneath, and keep the bar out of any picture being taken.
  await release(token);
  if (token !== epoch) throw Error("Cancelled");
  visibility?.park();
  await delay(140);
  if (token !== epoch) throw Error("Cancelled");
  if (pointer) {
    // A scroll without a position means "where the pointer was".
    await driver.move(
      mac || driver.hypr ? pointer : screen.dipToScreenPoint(pointer),
    );
    await delay(20);
  }
  return pointer;
}
// What was in front and where the pointer was when the person finished talking.
// Turning speech into text takes a moment, and "click" means that spot.
const heard = async () => {
  // Said with the bar in front: it is meant for whatever is underneath once
  // the bar has stepped back, which only happens if there is a command.
  const own = ownFocus();
  away = !own;
  // Read together, and once: a window that answers later may be another one.
  const [pointer, window] = await Promise.all([
    cursor(),
    frontWindowNow().catch(() => ""),
  ]);
  return { pointer, window: own ? null : window || "unknown" };
};
// The request that had line breaks.
let linesIn = -1;
// The request where a text with line breaks was refused or put off. What comes
// after may be only part of it, and there is no telling when it is complete.
let held = -1;
// Where and when the last click went.
let clicked = { x: -1, y: -1, at: 0 };
// Until when another window may still come up after a click or shortcut: the next
// step waits for that. And until when what is on the screen may still be changing
// after anything at all was done: the next picture waits for that.
let calmAt = 0;
let drawnAt = 0;
// Wait for the screen to stop changing, until `until` at the latest. What was
// done usually shows within a fraction of the time allowed for it, and waiting
// out the rest is what makes working slow. Where the screen cannot be watched
// the whole time is waited.
async function still(until) {
  const left = until - Date.now();
  if (left <= 0) return;
  if (driver.hypr || bar.isDestroyed()) return delay(left);
  // No longer than the wait it stands in for, whatever becomes of the watching.
  const seen = await Promise.race([
    capture("still", left, left + 5000).catch(() => ""),
    delay(left + 60).then(() => ""),
  ]);
  // Not being watched: nothing was learned, so the time is waited out.
  if (!seen || seen.endsWith(",closed"))
    await delay(Math.max(0, until - Date.now()));
  // Only then is the newest picture known to be of the screen at rest.
  return /,(?:settled|unchanged)$/.test(seen);
}
// `spoken` is set for a built-in command that came from speech: what heard()
// saw at the time. The work is simply done, the whole batch at once. Only
// someone who turned on "Ask before it acts" is shown each part of it first.
async function act(steps, localOnly = false, said = "", spoken = null) {
  // Told as each thing has really been done, for the record of the session. It
  // goes to the request this is for, even when that has been stopped meanwhile:
  // what was already on its way still arrives.
  const worker = localOnly ? null : live;
  const job = worker?.task;
  const made = (step, amount) => {
    if (job) worker.did(step, amount, job);
  };
  disarm();
  if (!localOnly) shortcuts.reset();
  // Back in the bar since the last look: this is no longer wanted.
  if (away && ownFocus()) {
    pause("Paused");
    throw Error("Cancelled");
  }
  const token = epoch;
  // Only what will run now is shown for approval. The rest waits for a new look.
  const all = validate(steps);
  // With approval on, a request that has line breaks, carried out or not, comes
  // with a warning from then on, and a draft in pieces is refused: it could not
  // be read whole before the first part is typed.
  const pieces = config.confirm && !localOnly && draftInPieces(all);
  if (pieces || all.some(breaksLine)) linesIn = epoch;
  if (pieces) {
    held = epoch;
    return onePiece;
  }
  // A recording is followed by another look, so nothing after it is asked about.
  const recording = all.findIndex((s) => s.action === "record") + 1;
  steps = config.confirm
    ? all.slice(0, Math.min(beforeLooking(all), recording || all.length))
    : all;
  const waiting = steps.length < all.length;
  if (!localOnly && all.slice(steps.length).some(breaksLine)) held = epoch;
  if (steps.some((s) => s.action === "speed")) {
    // Only the person can change speed, never the agent.
    if (!localOnly || steps.length !== 1) throw Error("Unsupported action");
    const fast = steps[0].text === "fast";
    // Something heard is not proof the person meant to pay more: ask.
    if (fast && spoken && !config.fast)
      await approve(
        {
          said: "Turn on Fast mode? It uses tokens at twice the rate.",
          steps: [],
          marks: [],
          scrolls: false,
        },
        token,
      );
    live?.begun();
    write({ ...config, fast });
    publish();
    return fast
      ? "Fast mode is on. It uses tokens at twice the rate."
      : "Back to normal speed.";
  }
  const planned = steps.filter(changes);
  let restored = null;
  // Some Mac apps do not say which of their windows is in front, or that they
  // have one. Without that the person has to look before anything is sent.
  const unsure =
    config.confirm &&
    // Without Accessibility no input is sent, but pictures can be taken.
    (!mac ||
      systemPreferences.isTrustedAccessibilityClient(false) ||
      planned.some((s) => ["record", "copy_region"].includes(s.action))) &&
    /:[?-]$/.test(String(localOnly ? spoken?.window : seenWindow)) &&
    planned.some((step) => step.action !== "open");
  const broken =
    config.confirm &&
    (planned.some(breaksLine) ||
      (!localOnly && linesIn === epoch && planned.length > 0));
  // A built-in command is for the window it was given in, also after a question.
  const origin = localOnly
    ? (spoken?.window ??
      // Asked about with the bar in front: it is for what is underneath.
      (broken ? (await release(epoch), await frontWindow()) : undefined))
    : seenWindow;
  if (token !== epoch) throw Error("Cancelled");
  if (unsure || broken || (config.confirm && !localOnly && planned.length))
    restored = await approve(
      {
        said: String(said || ""),
        warning: [
          broken &&
            held === epoch &&
            "This may be part of a longer text. Check that nothing is missing.",
          planned.some(breaksLine) &&
            "Line breaks are typed as Shift + Enter, and Enter with another key depends on the app. Most apps start a new line. A spreadsheet moves to another cell, a chat may send, and a notebook or terminal may run the line.",
        ]
          .filter(Boolean)
          .join(" "),
        steps: planned.map(describe),
        marks: planned
          .map((step, i) => ({ step, number: String(i + 1) }))
          .filter(({ step }) => step.x != null),
        // These mean "where the pointer was", so it is put back afterwards.
        scrolls: planned.some(
          (s) =>
            s.x == null &&
            (s.action === "scroll" || s.action.includes("click")),
        ),
      },
      token,
    );
  const mode = pointerMode(config.pointerMode);
  // Where the pointer was left. Unknown until the first step is prepared.
  let last = null;
  const check = async () => {
    const current = await cursor();
    if (token !== epoch) throw Error("Cancelled");
    if (
      (last && movedDuringAction(mode, last, current)) ||
      ownFocus() ||
      typing()
    )
      throw takeover();
    return current;
  };
  // Input goes to the window in the screenshot or nowhere. If another one has
  // come to the front, the agent is told to look again.
  let expected = origin;
  const moved = async () => {
    if (!expected) return false;
    return (await frontWindow(check)) !== expected;
  };
  // The agent is told to look again. A spoken command has nobody to tell but
  // the person.
  const switched = async (message) => {
    // Taking over comes before everything else.
    await check();
    if (token !== epoch) throw Error("Cancelled");
    if (localOnly)
      throw takeover("Paused · A different window came to the front");
    return message;
  };
  // Never act with one of our own windows in front.
  await release(token);
  // Waiting between steps, the person can take over like at any other time.
  const rest = async (ms) => {
    const step = driver.hypr ? 140 : 40;
    for (let left = ms; left > 0; left -= step) {
      await delay(Math.min(step, left));
      await check();
    }
  };
  const during = async (work) => {
    let over = false;
    const end = () => (over = true);
    work.then(end, end);
    while (!over) {
      await Promise.race([work.catch(() => {}), delay(40)]);
      if (!over) await check();
    }
    return work;
  };
  if (token !== epoch) throw Error("Cancelled");
  // Opening an app needs no particular window to be in front. Anything else is
  // for the window it was seen in.
  const first = steps.find((s) => changes(s) || (!localOnly && points(s)));
  if (first && first.action !== "open" && (await moved()))
    return switched(
      "Not done: a different window came to the front first. Look at the new screen before deciding what to do.",
    );
  const stoppedEarly =
    "Stopped partway: a different window came to the front. Look at the new screen before continuing.";
  const bounds = driver.hypr ? await driver.monitor() : primary().bounds;
  // After an approval the pointer was put back; moving it since is taking over.
  last = restored || (await cursor());
  let result = "";
  if (token !== epoch) throw Error("Cancelled");
  // A spoken "click" means the spot where the pointer was at the time.
  if (
    spoken?.pointer &&
    steps.some(
      (s) =>
        s.x == null && (s.action.includes("click") || s.action === "scroll"),
    )
  ) {
    if (movedDuringAction(mode, spoken.pointer, last))
      throw takeover("Paused · The pointer moved. Say it again.");
    last = spoken.pointer;
  }
  // The system moves the pointer a moment after it is asked to. Until then it
  // may still be where it was; anywhere else is the person's hand.
  const arrive = async (from, exact = false) => {
    for (let i = 0; ; i++) {
      const at = await cursor();
      if (token !== epoch) throw Error("Cancelled");
      if (ownFocus() || typing()) throw takeover();
      if (Math.abs(at.x - last.x) <= 1 && Math.abs(at.y - last.y) <= 1) return;
      if (
        movedDuringAction(mode, from, at) &&
        movedDuringAction(mode, last, at)
      )
        throw takeover();
      if (i === 12) {
        const stuck = at.x === from.x && at.y === from.y;
        if (exact || stuck || movedDuringAction(mode, last, at))
          throw takeover("Paused · The pointer didn’t move");
        return;
      }
      await delay(10);
    }
  };
  // A batch is for one window from start to finish. When a click or shortcut
  // leads to another one, the checks above stop and the agent looks again.
  for (const s of steps) {
    const a = s.action;
    if (token !== epoch) throw Error("Cancelled");
    if (!localOnly && a !== "wait" && calmAt > Date.now()) {
      await during(still(calmAt));
      // Taking over in its last moment counts too.
      await check();
    }
    const pointerInput = a.includes("click") || a === "scroll";
    if (
      (pointerInput ||
        (!localOnly && points(s)) ||
        ["move", "press", "type", "record", "copy_region"].includes(a)) &&
      (await moved())
    )
      return switched(stoppedEarly);
    let observed;
    if (!["label", "line", "box", "open", "record"].includes(a))
      observed = await check();
    if (token !== epoch) throw Error("Cancelled");
    status(a.replaceAll("_", " ") + "…");
    if (["label", "box", "line"].includes(a)) {
      mark(s);
      live?.begun();
      made(s);
      continue;
    }
    if (a === "copy_region") {
      if (!localOnly && drawnAt > Date.now()) await during(still(drawnAt));
      if (token !== epoch) throw Error("Cancelled");
      // The bar had the keyboard when this was asked for: out of the picture now.
      if (visibility.park()) await delay(55);
      if (token !== epoch) throw Error("Cancelled");
      // The window it is of, looked at as late as can be, and time for the
      // frames to catch up with that look. A picture that may still be older
      // is taken once more, and then not used.
      let data = "";
      for (let attempt = 0; ; attempt++) {
        if (await moved()) return switched(stoppedEarly);
        await check();
        await rest(150);
        data = await during(media("crop", s));
        if (!data.endsWith("#old")) break;
        if (attempt)
          throw Error(
            "Couldn’t get a current picture of the screen. Try again.",
          );
      }
      await check();
      if (await moved()) return switched(stoppedEarly);
      const prefix = "data:image/png;base64,";
      if (!data.startsWith(prefix)) throw Error("Expected a PNG screenshot");
      const image = new Blob(
        [Buffer.from(data.slice(prefix.length), "base64")],
        {
          type: "image/png",
        },
      );
      await check();
      live?.begun();
      const copying = clipboard.write([
        new ClipboardItem({ "image/png": image }),
      ]);
      copying.then(
        () => made(s),
        () => {},
      );
      await during(copying);
      result = localOnly ? "Screenshot copied" : "Screenshot copied";
      continue;
    }
    if (a === "record") {
      if (!localOnly) await check();
      if (visibility.park()) await delay(55);
      if (token !== epoch) throw Error("Cancelled");
      // begun() is called when the recording has really started.
      const work = media("record", s.seconds);
      const started = () => !!requests.get(requestId)?.started;
      let over = false;
      work.then(
        () => (over = true),
        () => (over = true),
      );
      // Until it records, the person can still take over.
      while (!over && !started()) {
        await Promise.race([work.catch(() => {}), delay(40)]);
        if (!over && !started()) await check();
      }
      const data = await work;
      if (token !== epoch) return;
      const file = path.join(
        app.getPath("videos"),
        "Viato-" + Date.now() + ".webm",
      );
      await fs.promises.writeFile(file, Buffer.from(data));
      result = "Saved " + file;
      made(s);
      // The person may well have used the computer meanwhile: look again.
      if (!localOnly && s !== steps.at(-1))
        return [result, lookAgain].join(". ");
      continue;
    }
    if (a === "open") {
      if (localOnly) {
        live?.begun();
        await openProgram(s.text);
        continue;
      }
      await check();
      const before = await frontWindowNow();
      await check();
      live?.begun();
      // Written down when it has opened, also if the wait for it is given up.
      const opening = openProgram(s.text);
      opening.then(
        () => made(s),
        () => {},
      );
      await during(opening);
      // Give it a moment to come to the front. How long it takes to be ready is
      // anyone's guess, so nothing is sent to it before it has been seen.
      for (let i = 0; i < 8; i++) {
        await rest(120);
        if ((await frontWindowNow()) !== before) break;
      }
      drawnAt = Date.now() + 600;
      const next = steps[steps.indexOf(s) + 1];
      if (next && next.action !== "open") {
        // Waiting was asked for, so it is done before looking.
        for (const { action } of steps.slice(steps.indexOf(s) + 1)) {
          if (action !== "wait") break;
          await rest(400);
        }
        return lookAgain;
      }
      await rest(220);
      continue;
    }
    if (a === "wait") {
      await rest(400);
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
        const from = last;
        last = {
          x: Math.round(start.x + ((p.x - start.x) * i) / frames),
          y: Math.round(start.y + ((p.y - start.y) * i) / frames),
        };
        await driver.move(
          mac || driver.hypr ? last : screen.dipToScreenPoint(last),
        );
        await arrive(from, a === "move" && i === frames);
        // Hovering needs what is underneath to feel the pointer.
        if (a === "move" && i === frames && visibility.park(last))
          await delay(35);
        if (a === "move" && i === frames) {
          live?.begun();
          made(s);
        }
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
      if (token !== epoch) throw Error("Cancelled");
      if (visibility.park(last)) await delay(35);
      // Last look before acting: the right window is still in front, and the
      // person has not moved the pointer or pressed Stop meanwhile.
      if (await moved()) return switched(stoppedEarly);
      observed = await check();
      if (process.platform === "win32")
        alignWindowsPointer(last, observed, screen, driver.move, mode);
      else {
        // A nudge too small to count as taking over must not shift the
        // target. Put the pointer back, then look at everything once more.
        const off = (by) =>
          Math.abs(observed.x - last.x) > by ||
          Math.abs(observed.y - last.y) > by;
        for (let i = 0; i < 3 && off(0); i++) {
          await driver.move(
            mac || driver.hypr ? last : screen.dipToScreenPoint(last),
          );
          await arrive(observed);
          if (await moved()) return switched(stoppedEarly);
          observed = await check();
        }
        // One pixel is rounding on a scaled display.
        if (off(1)) throw takeover();
      }
    }
    if (a.includes("click")) {
      // Two clicks of their own on one spot are not a double click.
      const again =
        clicked.x === last.x && clicked.y === last.y && a === "click"
          ? clicked.at + 550 - Date.now()
          : 0;
      if (again > 0) await rest(again);
      clicked = { ...last, at: Date.now() };
      live?.begun();
      await driver.click(
        last,
        a === "right_click" ? "right" : "left",
        a === "double_click" ? 2 : 1,
      );
      made(s);
    }
    if (a === "scroll") {
      live?.begun();
      await driver.scroll(s.dy);
      made(s);
    }
    if (a === "press") {
      // Otherwise our global stop shortcut intercepts Escape before it
      // reaches the active app (e.g. leaving a text box in Excalidraw).
      const sendEscape =
        s.text.trim().toLowerCase() === "escape" &&
        globalShortcut.isRegistered("Escape");
      if (sendEscape) globalShortcut.unregister("Escape");
      try {
        live?.begun();
        await driver.press(s.text);
        made(s);
      } finally {
        if (sendEscape && token === epoch && (busy || voice)) watchEscape();
      }
    }
    if (a === "type") {
      // Short pieces, so Stop and taking over cut typing off quickly.
      for (const [row, line] of typedLines(s.text).entries()) {
        if (row) {
          if (await moved()) return switched(stoppedEarly);
          await check();
          live?.begun();
          await driver.press("shift+enter");
          made(s, 1);
          await delay(12);
        }
        for (const chunk of line.match(/.{1,60}/gsu) || []) {
          if (await moved()) return switched(stoppedEarly);
          await check();
          live?.begun();
          await driver.type(chunk);
          made(s, [...chunk].length);
          await delay(12);
        }
      }
    }
    // Whatever was done may bring up a search box, a list of suggestions or
    // another window. That takes a moment, and neither the next step nor the next
    // picture may come before it. Only keys that just move about are quick.
    drawnAt = Date.now() + 600;
    if (!(a === "press" && movesAbout(s.text))) calmAt = drawnAt;
    visibility.back();
    if (!localOnly) await rest(config.slow ? 250 : 55);
  }
  return waiting ? [result, lookAgain].filter(Boolean).join(". ") : result;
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
    memory,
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
      if (action === "agent" && config.profile) {
        profileSeen = ++profileTurn;
        remember({ ...config.profile, ready: false });
      }
      stop(message);
      if (action) ui("action", action);
      publish();
      if (action === "agent") {
        bar.hide();
        openPanel("welcome");
      }
    },
    paused: (message) => {
      cancel();
      finish(message);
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
      // The actions that come back are meant for the window in this picture.
      // Questions still work without it; acting needs an answer (see act).
      // The picture counts for the window that was there before the screen was
      // watched coming to rest, and is still there after it is taken.
      const inFront = () => frontWindow().catch(() => "unknown");
      let front = await inFront();
      if (token !== epoch) return "";
      await still(drawnAt);
      if (token !== epoch) return "";
      // Something else may have come to the front meanwhile, and gone again.
      const since = await inFront();
      if (token !== epoch) return "";
      front = since;
      const plain = (picture) => picture.replace(/#old$/, "");
      for (let attempt = 0; ; attempt++) {
        if (token !== epoch) return "";
        // The newest picture of a running capture can be from just before.
        // Watched until it came to rest: the newest picture is that one.
        // Frames reach the app a moment after they are taken, so the newest one
        // can be from before that look. Time for it to catch up, every time:
        // the picture is also checked for being newer, but that cannot be
        // known for a screen that is sending nothing.
        await delay(150);
        // And one more look at the window, right before the picture.
        const now = await inFront();
        if (token !== epoch) return "";
        if (now !== front) {
          seenWindow = "changed";
          front = now;
          if (attempt === 2) return media("frame").then(plain);
          continue;
        }
        // A screen that sends nothing is only taken to be at rest once the time
        // it always had has passed since the last thing was done.
        const quiet = Math.max(90, Math.min(400, drawnAt + 150 - Date.now()));
        const taken = await media("frame", quiet);
        const picture = plain(taken);
        const after = await inFront();
        if (token !== epoch) return "";
        // Only a picture known to be newer than the look at the window stands
        // for that window. Otherwise it is taken again.
        const sure = after === front && taken === picture;
        seenWindow = sure ? after : "changed";
        if (sure || attempt === 2) return picture;
        front = after;
        await delay(150);
      }
    },
    arm,
    heard,
    trace: (what) => voiceCheck.events.push([voiceCheck.blocks, what]),
    confirms: () => !!config.confirm,
  }));
}
function fail(e) {
  stop(e.message);
  if (e.action) ui("action", e.action);
}
handle("settings", BOTH, settings);
handle("save", PANEL, (_, prefs) => {
  // Turning on "Ask before it acts" protects the computer, not an account, so
  // it counts even if the account is just being signed out.
  if (prefs?.confirm === true && !config.confirm)
    write({ ...config, confirm: true });
  // Preferences belong to an account. Nothing is kept for nobody.
  if (!signedIn()) throw Error("Sign in to Viato first.");
  if (!prefs || typeof prefs !== "object" || prefs.account !== account)
    throw Error("Your account changed. Nothing was saved.");
  // Only what the person changed is sent, so nothing else is overwritten.
  const next = { ...config };
  if (prefs.language !== undefined)
    next.language = languageCode(prefs.language);
  if (typeof prefs.preferences === "string")
    next.preferences = prefs.preferences.slice(0, 3000);
  for (const name of ["slow", "fast", "confirm", "autoListen"])
    if (typeof prefs[name] === "boolean") next[name] = prefs[name];
  write(next);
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
  endPanelChecks();
  write({ ...config, onboarded: true });
  const state = publish();
  panel?.hide();
  show();
  if (listen === true) ui("listen");
  return state;
});
listen("panel", BAR, (_, view) => openPanel(view === "account" ? view : ""));
// On a Mac straight to the switch itself: the app may be told all is well.
listen("screenAccess", BAR, () => {
  if (mac) openScreenAccess();
  else openPanel("permissions");
});
listen("closePanel", PANEL, () => {
  cancelSignIn();
  panel?.hide();
  if (settings().onboarded) show();
});
// While the agent works the bar is a small strip that says what it is doing.
let mini = false;
const barWidth = () => (mini ? 240 : 520);
function shrink(on) {
  mini = on;
  ui("mini", on);
  const bounds = bar.getBounds();
  const width = barWidth();
  bar.setBounds({
    ...bounds,
    x: across(bounds, width),
    width,
    ...(on ? { height: 60 } : {}),
  });
}
// Centered where it was, and never off the side of the screen.
function across(bounds, width) {
  const area = screen.getDisplayMatching(bounds).workArea;
  const x = Math.round(bounds.x + (bounds.width - width) / 2);
  return Math.max(area.x, Math.min(x, area.x + area.width - width));
}
listen("resize", BAR, (_, h) => {
  if (bar.isDestroyed() || typeof h !== "number" || !Number.isFinite(h)) return;
  const height = Math.max(mini ? 40 : 82, Math.min(680, Math.ceil(h)));
  const bounds = bar.getBounds();
  const width = barWidth();
  const area = screen.getDisplayMatching(bounds).workArea;
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (bounds.height !== height || bounds.y !== y || bounds.width !== width)
    bar.setBounds({
      x: across(bounds, width),
      y,
      width,
      height,
    });
});
listen("stop", BAR, () => stop());
// A click on the bar is never an accident, even while the focus is on its way
// back to another app.
listen("touched", BAR, () => {
  if (busy && !approval) {
    pause("Paused");
    ui("focus");
  }
});
listen("hide", BAR, () => {
  stop();
  bar.hide();
});
// For finding out why voice does not work on someone's computer: how loud the
// last minute was, and what the app made of it. Loudness only. No sound and no
// words are kept, and it goes nowhere unless the person copies it themselves.
const voiceCheck = { blocks: 0, levels: [], events: [] };
function voiceCheckText() {
  const { blocks, levels, events } = voiceCheck;
  const first = blocks - levels.length;
  // The loudest of every five blocks: one number for each tenth of a second.
  const tenths = [];
  for (let i = 0; i < levels.length; i += 5)
    tenths.push(Math.round(Math.max(...levels.slice(i, i + 5))));
  const at = (block) => ((block - first) / 50).toFixed(1) + "s";
  return [
    `${name} ${app.getVersion()} voice check, ${process.platform} ${process.getSystemVersion()}`,
    `Loudness for each tenth of a second, the last ${(levels.length / 50).toFixed(0)} seconds (0 to 32768; speech counts from 380):`,
    tenths.join(" ") || "(nothing heard: voice was not on)",
    "What the app made of it:",
    events
      .filter(([block]) => block >= first)
      .map(([block, what]) => `${at(block)} ${what}`)
      .join("\n") || "(nothing)",
  ].join("\n");
}
handle("voiceCheck", PANEL, async () => {
  await clipboard.writeText(voiceCheckText());
  return voiceCheck.levels.length / 50;
});
listen("audio", BAR, (_, bytes) => {
  // One 20 ms block of 16-bit mono audio. Anything else is dropped.
  if (voice && bytes instanceof ArrayBuffer && bytes.byteLength <= 4096) {
    voiceCheck.blocks++;
    voiceCheck.levels.push(level(Buffer.from(bytes)));
    voiceCheck.levels.splice(0, voiceCheck.levels.length - 3000);
    voiceCheck.events.splice(0, voiceCheck.events.length - 200);
    live?.audio(bytes);
  }
});
handle("voice", BAR, async (_, automatic = false) => {
  if (!ready()) throw Error("Finish setting up Viato Desktop first.");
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
  await release(epoch);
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
  // The bar only works for a signed-in person with a Super Agent.
  if (!ready()) return openPanel("welcome");
  const step = shortcuts.match(input, config.language);
  away = false;
  if (live) live.interrupt();
  else cancel();
  submitted = driver.enterDown?.() ? Date.now() : 0;
  watchEscape();
  clearTimeout(idleTimer);
  const token = epoch;
  const who = account;
  busy = true;
  ui("busy", true);
  try {
    await release(epoch);
    // Someone else signed in meanwhile: this was not theirs to ask.
    if (token !== epoch || who !== account) return;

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
    if (token !== epoch) return;
    if (e.paused) pause(e.message);
    else fail(e);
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
    panel.on("focus", cameBack);
    panel.once("ready-to-show", () => {
      panel.show();
      panel.focus();
    });
    // Closing from the taskbar, dock or keyboard goes the same way as the
    // window's own button, so nothing just changed is lost.
    panel.on("close", (event) => {
      if (quitting || panel.webContents.isCrashed()) return;
      event.preventDefault();
      panel.webContents.send("ui", "close");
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
let quitting = false;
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
    // The microphone, while listening or checking access. Screen pictures have
    // their own handler below. Nothing else, and never the camera.
    session.defaultSession.setPermissionRequestHandler(
      (contents, permission, callback, details) => {
        const from = (win) =>
          win && !win.isDestroyed() && win.webContents === contents;
        const camera = details?.mediaTypes?.includes("video");
        if (permission === "media")
          return callback(
            !camera &&
              ((from(bar) && voice) ||
                (from(panel) && Date.now() < panelMicUntil)),
          );
        callback(
          permission === "display-capture" &&
            ((from(bar) && capturing().length > 0) ||
              (from(panel) && Date.now() < panelScreenUntil)),
        );
      },
    );
    session.defaultSession.setDisplayMediaRequestHandler(
      async (req, callback) => {
        // The bar may capture only while a screenshot or recording is wanted,
        // and only for that one. The panel only during a permission check.
        const wanted = capturing();
        const until = panelScreenUntil;
        const allowed = () =>
          (!bar.isDestroyed() &&
            req.frame === bar.webContents.mainFrame &&
            wanted.some((id) => requests.has(id))) ||
          (!!panel &&
            !panel.isDestroyed() &&
            req.frame === panel.webContents.mainFrame &&
            panelScreenUntil === until &&
            Date.now() < until);
        if (!allowed()) return callback(null);
        const refuse = (found, cause) => {
          console.warn(
            "No picture of the screen.",
            found,
            cause?.message || "",
          );
          // The page only learns that it was refused, not why.
          if (!bar.isDestroyed() && req.frame === bar.webContents.mainFrame)
            for (const id of wanted)
              if (requests.has(id))
                Object.assign(requests.get(id), {
                  trouble: screenProblem(process.platform, found),
                  // Permission is not the problem when there are displays.
                  action: found ? undefined : "screen",
                });
          callback(null);
        };
        try {
          // The list of screens can fail to come. Until this is answered no
          // other try can start, so it is given up in time for one.
          const patience = Math.max(
            5000,
            ...wanted.map((id) => requests.get(id)?.patience ?? 0),
          );
          let timer;
          const sources = await Promise.race([
            desktopCapturer.getSources({
              types: ["screen"],
              // Never the same twice in a row: Electron answers equal questions
              // together, so a second try would wait for the first.
              thumbnailSize: { width: ++listed % 1000, height: 0 },
            }),
            new Promise(
              (resolve) => (timer = setTimeout(resolve, patience - 1000)),
            ),
          ]).finally(() => clearTimeout(timer));
          if (!sources) {
            for (const id of wanted)
              if (requests.has(id)) requests.get(id).late = true;
            return callback(null);
          }
          const video =
            sources.find((s) => s.display_id === String(primary().id)) ||
            (sources.length === 1 ? sources[0] : null);
          // Stop may have come in while the screens were being listed.
          if (!video) return refuse(sources.length);
          callback(allowed() ? { video } : null);
        } catch (cause) {
          refuse(0, cause);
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
    // Mac and Windows can leave a window out of every picture of the screen, so
    // the bar can stay in sight while the agent looks. Elsewhere it hides.
    const unseen = mac || process.platform === "win32";
    if (unseen) bar.setContentProtection(true);
    visibility = new Visibility(bar, unseen ? shrink : null, () =>
      screen.getCursorScreenPoint(),
    );
    // Back in sight as soon as the pointer has moved off its place.
    if (unseen) setInterval(() => busy && visibility.back(), 400).unref();
    position(96);
    if (process.platform === "win32")
      setInterval(() => {
        if (!bar.isFocused()) noteFront();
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
    bar.on("focus", cameBack);
    bar.on("closed", () => {
      quitting = true;
      disarm();
      clearTimeout(clearMarks);
      live?.close();
      pairing.cancel();
      app.quit();
    });
    refreshProfile(true);
  });
app.on("window-all-closed", () => {});
app.on("before-quit", () => (quitting = true));
// An update that is really being installed closes the windows first. One that
// fails never gets here, and the app carries on as before.
autoUpdater.on("before-quit-for-update", () => (quitting = true));
app.on("will-quit", () => {
  live?.close();
  pairing.cancel();
  globalShortcut.unregisterAll();
});
