const $ = (id) => document.getElementById(id);
const reason = (e) =>
  e.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
let prefs,
  step = "signIn",
  page = "account",
  checking = false,
  signingIn = false;
const tested = new Set();

// The brand side follows the time of day, like the rest of Viato.
const hour = new Date().getHours();
document.body.className =
  hour >= 5 && hour < 12
    ? "theme-morning"
    : hour < 17 && hour >= 12
      ? "theme-afternoon"
      : hour < 20 && hour >= 17
        ? "theme-evening"
        : "theme-night";

// A small command bar that types example requests.
const examples = [
  "Open my downloads",
  "Point to the mute button",
  "Reply to this email politely",
  "Fill in this form for me",
  "Find the newest invoice",
];
(async function typewriter() {
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
    $("typed").textContent = examples[0];
    return;
  }
  for (let i = 0; ; i = (i + 1) % examples.length) {
    for (let n = 1; n <= examples[i].length; n++) {
      $("typed").textContent = examples[i].slice(0, n);
      await pause(46);
    }
    await pause(1700);
    for (let n = examples[i].length; n >= 0; n -= 2) {
      $("typed").textContent = examples[i].slice(0, n);
      await pause(18);
    }
    await pause(350);
  }
})();

const firstName = () => (prefs?.profile?.name || "").trim().split(/\s+/)[0];
const agent = () => prefs?.profile?.agent || "your Super Agent";
function problem(id, text = "") {
  $(id).hidden = !text;
  $(id).textContent = text;
}

// ---------- Onboarding ----------
const order = ["signIn", "permissions", "ready"];
function show(name) {
  step = name;
  for (const id of ["SignIn", "Agent", "Permissions", "Ready"])
    $("step" + id).hidden = id[0].toLowerCase() + id.slice(1) !== name;
  const index = name === "agent" ? 0 : order.indexOf(name);
  [...$("dots").children].forEach((dot, i) =>
    dot.classList.toggle("on", i <= index),
  );
  problem("welcomeError");
  if (name === "permissions") {
    $("permSlot").append($("perms"));
    $("hello").textContent = firstName()
      ? "Hi " + firstName() + ", you’re signed in"
      : "You’re signed in";
    $("permTitle").textContent = "Let " + agent() + " see and click";
    refreshPermissions();
  }
  if (name === "ready") {
    $("readyTitle").textContent = firstName()
      ? "You’re all set, " + firstName()
      : "You’re all set";
    $("readyShortcut").textContent = prefs.shortcut;
    $("startVoice").hidden = !ready("mic", prefs.permissions.mic);
    if ($("startVoice").hidden) $("startText").className = "btn primary";
  }
}
// Pick up wherever this account is in setup.
function resume() {
  if (!prefs.signedIn) {
    // A new account makes its own choices.
    $("autoListenFirst").checked = false;
    show("signIn");
    if (prefs.stuck)
      problem(
        "welcomeError",
        "Your last sign-out couldn’t be saved on this computer, so it may come back the next time Viato Desktop starts, and “Ask before it acts” may be off. Free up space or check the folder’s permissions, then sign in and check that setting.",
      );
    return;
  }
  // Setup was already finished for this account: nothing to walk through.
  if (prefs.onboarded) return view("");
  if (prefs.profile && !prefs.profile.ready) return show("agent");
  show(step === "ready" ? "ready" : "permissions");
}
function waiting(on) {
  signingIn = on;
  $("signInIdle").hidden = on;
  $("signInWaiting").hidden = !on;
}
let signInAttempt = 0;
async function signIn() {
  const attempt = ++signInAttempt;
  problem("welcomeError");
  waiting(true);
  try {
    const state = await viato.invoke("signIn");
    if (attempt !== signInAttempt) return;
    apply(state);
    waiting(false);
    // Signing back in after setup was already done goes straight to the bar.
    if (prefs.onboarded && prefs.profile?.ready)
      return void (await viato.invoke("finish", false));
    if ($("window").dataset.mode === "welcome") resume();
  } catch (e) {
    // "Open again" starts a new attempt, which cancels this one on purpose.
    if (attempt !== signInAttempt) return;
    waiting(false);
    if (!/cancelled/i.test(e.message)) problem("welcomeError", reason(e));
  }
}
$("signIn").onclick = signIn;
$("signInAgain").onclick = signIn;
function cancelSignIn() {
  signInAttempt++;
  waiting(false);
  viato.invoke("cancelSignIn");
}
$("signInCancel").onclick = cancelSignIn;
async function signOut() {
  const state = await viato.invoke("signOut");
  apply(state);
  view("welcome");
  if (state.stuck)
    problem(
      "welcomeError",
      "Your sign-in couldn’t be removed from this computer’s disk, so it may come back the next time Viato Desktop starts, and “Ask before it acts” may be off. Free up space or check the folder’s permissions, then sign out again and check that setting." +
        (state.revoked === false
          ? " Until then, sign this computer out from the Connect page on viato.ai."
          : ""),
    );
  else if (state.revoked === false)
    problem(
      "welcomeError",
      "You’re signed out here, but Viato couldn’t be reached to confirm it. To be sure, open the Connect page on viato.ai and sign this computer out there.",
    );
}
$("switchAccount").onclick = signOut;
$("createAgent").onclick = () => viato.invoke("open", "agent");
$("recheckAgent").onclick = async () => {
  $("recheckAgent").disabled = true;
  try {
    apply(await viato.invoke("account"));
    if (!prefs.signedIn) resume();
    else if (prefs.profile?.ready) resume();
    else
      problem(
        "welcomeError",
        "No Super Agent on this account yet. Finish creating it in Viato, then try again.",
      );
  } catch (e) {
    problem("welcomeError", reason(e));
  } finally {
    $("recheckAgent").disabled = false;
  }
};
$("permNext").onclick = () => show("ready");
async function finish(listen) {
  try {
    await viato.invoke("save", {
      account: prefs.account,
      autoListen: $("autoListenFirst").checked,
    });
    await viato.invoke("finish", listen);
  } catch (e) {
    problem("welcomeError", reason(e));
  }
}
$("startVoice").onclick = () => finish(true);
$("startText").onclick = () => finish(false);

// ---------- Permissions ----------
function ready(name, state) {
  // Never let an old successful test mask a grant that was revoked since.
  return state === "ready" || (state === "test" && tested.has(name));
}
async function refreshPermissions() {
  const p = await viato.invoke("permissions");
  prefs.permissions = p;
  $("inputName").textContent =
    prefs.platform === "darwin" ? "Accessibility" : "Desktop control";
  $("inputDetail").textContent = p.detail;
  $("screenDetail").textContent =
    p.screenDetail || "Read your screen to find the right controls.";
  for (const name of ["input", "screen", "mic"]) {
    const ok = ready(name, p[name]);
    const button = $(name + "Perm");
    button.disabled = ok || checking || p[name] === "restricted";
    button.classList.toggle("ready", ok);
    button.textContent = ok
      ? "✓ Ready"
      : p[name] === "settings"
        ? "Open Settings"
        : p[name] === "restricted"
          ? "Restricted"
          : p[name] === "help"
            ? "Set up"
            : p[name] === "allow"
              ? "Allow"
              : "Check";
  }
}
async function checkPermission(name) {
  if (prefs.permissions[name] === "help")
    return viato.invoke("permissions", "help");
  if (name === "mic" && prefs.platform === "darwin")
    return viato.invoke("permissions", "mic");
  if (name === "input") return viato.invoke("permissions", "input");
  try {
    if (name === "screen" && (await viato.invoke("testScreen"))) {
      tested.add(name);
      return;
    }
    if (name === "mic") await viato.invoke("permissions", "try-mic");
    const sample =
      name === "mic"
        ? await navigator.mediaDevices.getUserMedia({ audio: true })
        : await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
    sample.getTracks().forEach((t) => t.stop());
    tested.add(name);
  } catch (e) {
    if (
      prefs.platform === "darwin" ||
      (name === "mic" && prefs.platform === "win32")
    )
      await viato.invoke("permissions", name);
    throw Error(
      (name === "mic" ? "Microphone" : "Screen") +
        " access didn’t work. " +
        (prefs.platform === "darwin"
          ? "Allow it in System Settings, then quit and reopen Viato Desktop."
          : "Check your system’s privacy settings and try again."),
    );
  } finally {
    // What was allowed for this check ends with it.
    await viato.invoke("permissions", "done").catch(() => {});
  }
}
async function checkAccess(names) {
  if (checking) return;
  checking = true;
  const run = accessRun;
  const where =
    $("window").dataset.mode === "welcome" ? "welcomeError" : "permError";
  problem(where);
  $("checkAll").disabled = $("permNext").disabled = true;
  const errors = [];
  try {
    await refreshPermissions();
    for (const name of names) {
      if (run !== accessRun) break;
      if (ready(name, prefs.permissions[name])) continue;
      if (prefs.permissions[name] === "help" && names.length > 1) {
        errors.push(
          name === "input"
            ? prefs.permissions.detail
            : prefs.permissions.screenDetail,
        );
        continue;
      }
      try {
        await checkPermission(name);
      } catch (e) {
        errors.push(reason(e));
      }
    }
  } finally {
    checking = false;
    $("checkAll").disabled = $("permNext").disabled = false;
    await refreshPermissions();
    // A check that was called off has nothing more to say.
    if (errors.length && run === accessRun)
      problem(where, errors.filter(Boolean).join(" "));
  }
}
for (const name of ["input", "screen", "mic"])
  $(name + "Perm").onclick = () => checkAccess([name]);
$("checkAll").onclick = () => checkAccess(["input", "screen", "mic"]);
// Grants made in System Settings show up when the person comes back.
window.addEventListener("focus", () => {
  if (!prefs || checking) return;
  if (step === "permissions" || page === "permissions") {
    tested.clear();
    refreshPermissions();
  }
  if (step === "agent") $("recheckAgent").click();
});

// ---------- Settings ----------
function open(name) {
  page = name;
  for (const button of document.querySelectorAll(".side button")) {
    const on = button.dataset.page === name;
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  for (const id of ["Account", "Permissions", "Preferences", "About"])
    $("page" + id).hidden = id.toLowerCase() !== name;
  if (name === "permissions") {
    $("permHome").append($("perms"));
    problem("permError");
    refreshPermissions();
  }
  if (name === "account") viato.invoke("account").then(apply, () => {});
}
for (const button of document.querySelectorAll(".side button"))
  button.onclick = () => open(button.dataset.page);
$("addTokens").onclick = () => viato.invoke("open", "tokens");
$("openAgent").onclick = () => viato.invoke("open", "agent");
$("openHelp").onclick = () => viato.invoke("open", "help");
$("signOut").onclick = async () => {
  $("signOut").disabled = true;
  try {
    await signOut();
  } finally {
    $("signOut").disabled = false;
  }
};
let saveTimer;
// Counts changes, and remembers which ones failed to save and still have.
let edits = 0;
const unseen = new Set();
let told = -1;
let leaving = false;
let accessRun = 0;
// Settings the person has changed that are not safely stored yet. Only these
// are sent, and only these are protected from updates that arrive meanwhile.
const dirty = new Map();
const fields = {
  language: () => $("language").value,
  preferences: () => $("preferences").value,
  slow: () => $("slow").checked,
  fast: () => $("fast").checked,
  confirm: () => $("confirm").checked,
  autoListen: () => $("autoListen").checked,
};
function forgetEdits() {
  clearTimeout(saveTimer);
  saveTimer = null;
  dirty.clear();
  unseen.clear();
}
// One save at a time, each finished, with any failure shown, before the next.
let saving = Promise.resolve(true);
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  return (saving = saving.then(saveEdits));
}
async function saveEdits() {
  if (!dirty.size) return true;
  const sent = new Map(dirty);
  try {
    const next = await viato.invoke("save", {
      account: prefs.account,
      ...Object.fromEntries(
        [...sent].map(([name, edit]) => [name, edit.value]),
      ),
    });
    // A field changed again while this was saving stays pending.
    for (const [name, edit] of sent)
      if (dirty.get(name) === edit) dirty.delete(name);
    apply(next);
    // A failure stays on screen until that same setting is saved after all.
    for (const name of sent.keys()) unseen.delete(name);
    if (!unseen.size) {
      $("saved").classList.remove("bad");
      $("saved").textContent = "Saved";
      setTimeout(() => {
        if (!unseen.size) $("saved").textContent = "";
      }, 1600);
    }
    return true;
  } catch (e) {
    // Show what is really in force. A switch must never look on when it is
    // not, or come back later by itself. Written instructions are kept to retry.
    for (const [name, edit] of sent)
      if (name !== "preferences" && dirty.get(name) === edit)
        dirty.delete(name);
    for (const name of sent.keys()) unseen.add(name);
    apply(await viato.invoke("settings").catch(() => prefs));
    $("saved").classList.add("bad");
    $("saved").textContent =
      "Not saved. " + reason(e) + " The settings shown are the ones in force.";
    return false;
  }
}
function save(name) {
  edits++;
  // A fresh entry each time, so an older save never settles a newer choice.
  dirty.set(name, { value: fields[name]() });
  clearTimeout(saveTimer);
  // Protection takes effect at once. The rest waits for a pause in typing.
  if (name === "confirm") saveNow();
  else saveTimer = setTimeout(saveNow, 350);
}
for (const name of ["language", "slow", "fast", "confirm", "autoListen"])
  $(name).onchange = () => save(name);
$("preferences").oninput = () => save("preferences");
$("pointerMode").onchange = async () => {
  const select = $("pointerMode");
  try {
    await viato.invoke("pointerMode", select.value);
    prefs.pointerMode = select.value;
  } catch {
    select.value = prefs.pointerMode;
  }
};
$("automaticUpdates").onchange = async () => {
  const toggle = $("automaticUpdates");
  try {
    await viato.invoke("automaticUpdates", toggle.checked);
    prefs.automaticUpdates = toggle.checked;
  } catch {
    toggle.checked = prefs.automaticUpdates;
  }
};
$("checkUpdates").onclick = async () => {
  try {
    await viato.invoke("checkUpdates");
  } catch (e) {
    $("updateStatus").textContent = reason(e);
  }
};
$("voiceCheck").onclick = async () => {
  try {
    const seconds = await viato.invoke("voiceCheck");
    $("voiceCheckStatus").textContent = seconds
      ? `Copied the last ${Math.round(seconds)} seconds. Paste it into a message to Viato.`
      : "Copied, but voice hasn’t been on yet. Turn it on in the bar, say something, then copy again.";
  } catch (e) {
    $("voiceCheckStatus").textContent = reason(e);
  }
};
// Nothing typed in Settings is lost by closing the window.
async function close() {
  if (leaving) return;
  leaving = true;
  // A permission check still under way ends with the window.
  accessRun++;
  // Everything is saved before the window goes, including what is changed
  // while an earlier save is still running.
  let seen;
  try {
    do {
      seen = edits;
      await saveNow();
    } while (seen !== edits);
  } finally {
    leaving = false;
  }
  // Anything that failed since Settings opened is shown before they close.
  // Asking again closes.
  if (unseen.size && told !== edits) {
    told = edits;
    return;
  }
  unseen.clear();
  $("saved").textContent = "";
  $("saved").classList.remove("bad");
  if (signingIn) cancelSignIn();
  viato.send("closePanel");
}
$("close").onclick = close;
document.onkeydown = (e) => {
  if (e.key === "Escape" && !e.isComposing) close();
};

// ---------- State from the main process ----------
function apply(settings) {
  const editing = document.activeElement;
  prefs = settings;
  const profile = settings.profile;
  $("featureShortcut").textContent =
    settings.shortcut === "Tray only"
      ? "Open Viato from the tray and ask."
      : "Press " + settings.shortcut + " in any app and ask.";
  $("agentName").textContent = profile?.agent || "Not signed in";
  $("agentOwner").textContent = profile
    ? ["Super Agent", profile.email].filter(Boolean).join(" · ")
    : "Sign in to connect your Super Agent.";
  $("agentStatus").textContent = !profile
    ? "Signed out"
    : profile.ready
      ? "Connected"
      : "No agent yet";
  $("agentStatus").classList.toggle("off", !profile?.ready);
  $("balance").textContent = !profile
    ? "—"
    : profile.unlimited
      ? "Unlimited"
      : profile.tokens == null
        ? "—"
        : profile.tokens.toLocaleString("en-US");
  $("shortcut").textContent = settings.shortcut;
  $("pointerMode").value = settings.pointerMode;
  // A choice that is still being saved is never overwritten by an update that
  // happened to arrive first. Everything else follows along.
  for (const name of ["slow", "fast", "confirm", "autoListen"])
    if (!dirty.has(name)) $(name).checked = settings[name];
  $("automaticUpdates").checked = settings.automaticUpdates;
  $("updateRow").hidden = !settings.packaged;
  $("appVersion").textContent = "Viato Desktop " + settings.version;
  $("sideVersion").textContent = "Version " + settings.version;
  if (
    !dirty.has("preferences") &&
    (editing !== $("preferences") || !settings.signedIn)
  )
    $("preferences").value = settings.preferences;
  if (!$("language").options.length)
    $("language").replaceChildren(
      new Option("Automatic · Match my request", "auto"),
      ...settings.languages.map(({ id, label, native }) => {
        const text =
          !native || label === native ? label : label + " · " + native;
        return new Option(text, id);
      }),
    );
  if (!dirty.has("language") && editing !== $("language"))
    $("language").value = settings.language;
}
function view(name) {
  // Settings are only reachable once setup is complete.
  const welcome = name === "welcome" || !prefs.onboarded;
  $("window").dataset.mode = welcome ? "welcome" : "settings";
  // Onboarding is over once Settings are showing.
  if (!welcome) step = "";
  if (welcome) resume();
  else
    open(
      ["account", "permissions", "preferences", "about"].includes(name)
        ? name
        : "account",
    );
}
viato.on("ui", (name, data) => {
  if (name === "settings") {
    // The account changed underneath an unsaved edit: it belonged to the old
    // one.
    if (prefs && prefs.account !== data.account) {
      forgetEdits();
      accessRun++;
    }
    const was = prefs && [
      prefs.signedIn,
      prefs.onboarded,
      prefs.profile?.ready,
    ];
    apply(data);
    // Signed out, or the agent appeared or went away: show the right screen,
    // wherever the window happened to be.
    const now = [data.signedIn, data.onboarded, data.profile?.ready];
    if (was && was.some((value, i) => value !== now[i]) && !signingIn) {
      if (!data.onboarded) view("welcome");
      else if ($("window").dataset.mode === "welcome" && step !== "ready")
        resume();
    }
  }
  if (name === "close") close();
  if (name === "view" && prefs) view(data);
  if (name === "updateProgress") {
    $("checkUpdates").disabled = !!data;
    $("updateStatus").textContent =
      data || "Updates install only when you say so.";
  }
});
Promise.all([viato.invoke("settings"), viato.invoke("view")]).then(
  ([settings, name]) => {
    apply(settings);
    view(name);
  },
);
