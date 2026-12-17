const $ = (id) => document.getElementById(id);
const input = $("prompt");
let prefs, wording;
let voice = false,
  busy = false,
  stream,
  context,
  starting = null,
  shown = 0,
  approvalId = 0,
  recorder,
  display,
  opening,
  pendingAction,
  version = 0;
const video = document.createElement("video");
video.muted = true;
const measure = () =>
  viato.send(
    "resize",
    document.querySelector("main").offsetHeight +
      (document.body.classList.contains("mini") ? 22 : 36),
  );
new ResizeObserver(measure).observe(document.querySelector("main"));

const actions = {
  signin: "Sign in",
  tokens: "Add tokens",
  agent: "Open Viato",
  screen: "Check access",
};
function apply(settings) {
  prefs = settings;
  const entry = settings.languages.find((l) => l.id === settings.language);
  wording = entry?.status;
  input.lang = $("answer").lang = entry?.id || "";
  const profile = settings.profile;
  const agent = profile?.agent || "your Super Agent";
  input.placeholder =
    entry?.examples && entry.id !== "en"
      ? "“" + entry.examples[0] + "”"
      : "Ask " + agent + " to do something…";
  $("agent").textContent = profile ? profile.agent : "Not signed in";
  $("fast").hidden = !profile || !settings.fast;
  $("identity").classList.toggle("offline", !profile);
  const tokens = $("tokens");
  tokens.textContent = !profile
    ? ""
    : profile.unlimited
      ? "Unlimited tokens"
      : profile.tokens == null
        ? ""
        : profile.tokens.toLocaleString("en-US") +
          (profile.tokens === 1 ? " token" : " tokens");
  tokens.classList.toggle(
    "low",
    !!profile &&
      !profile.unlimited &&
      profile.tokens != null &&
      profile.tokens < 100,
  );
  refresh();
}
function refresh() {
  const text = !!input.value.trim();
  $("go").classList.toggle("text", text);
  $("go").classList.toggle("voice", voice && !text);
  $("go").title = text ? "Send" : voice ? "End voice" : "Start voice";
  $("go").setAttribute("aria-label", $("go").title);
  $("stop").hidden = !busy && !voice;
  $("gear").hidden = busy || voice;
  $("progress").hidden = !busy;
  $("state").textContent = busy
    ? wording?.working || "Working"
    : voice
      ? wording?.listening || "Listening"
      : "";
  $("identity").classList.toggle("listening", voice && !busy);
}
function status(text) {
  // Listening is already shown beside the agent's name.
  if (text === "Listening…") text = "";
  $("doing").textContent = text || wording?.working || "Working";
  $("response").hidden = !text;
  $("answer").textContent = wording && text === "Done" ? wording.done : text;
  $("answer").scrollTop = $("answer").scrollHeight;
  if (!text) action();
}
function action(name) {
  pendingAction = Object.hasOwn(actions, name || "") ? name : null;
  $("action").hidden = !pendingAction;
  $("action").textContent = pendingAction ? actions[pendingAction] : "";
}
$("action").onclick = () => {
  const name = pendingAction;
  // The instructions stay in sight while they are followed.
  if (name === "screen") return viato.send("screenAccess");
  status("");
  if (name === "signin") viato.send("panel", "account");
  else viato.invoke("open", name);
};
const reason = (e) =>
  e.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
function fail(e) {
  status(reason(e));
}
input.oninput = refresh;
$("dismiss").onclick = () => status("");
$("gear").onclick = () => viato.send("panel");
// The screen is captured only while a request needs it. `shown` counts
// captures, so one that was cancelled while it was still starting is closed
// the moment it arrives instead of being left running.
function dropDisplay() {
  if (recorder?.state === "recording") recorder.stop();
  shown++;
  display?.getTracks().forEach((t) => t.stop());
  display = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  opening = null;
}
// Saying yes means having seen all of it. What does not fit has to be scrolled
// through, in any order: jumping past a part leaves it unread.
const readParts = [$("approveSaid"), $("approveSteps")];
const seen = new Map();
function markRead() {
  let all = true;
  for (const part of readParts) {
    const ranges = [...(seen.get(part) || [])];
    ranges.push([part.scrollTop, part.scrollTop + part.clientHeight]);
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const [from, to] of ranges) {
      const last = merged.at(-1);
      if (last && from <= last[1] + 2) last[1] = Math.max(last[1], to);
      else merged.push([from, to]);
    }
    seen.set(part, merged);
    const [from, to] = merged[0];
    if (from > 2 || to < part.scrollHeight - 2) all = false;
  }
  $("approveYes").disabled = !all;
  $("approveYes").textContent = all ? "Go ahead" : "Scroll to read it all";
}
// Enter says yes when it is let go, so it never reaches the app underneath.
let enterDown = false;
$("approveYes").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  if (!event.repeat) enterDown = true;
});
$("approveYes").addEventListener("keyup", (event) => {
  if (event.key !== "Enter" || !enterDown) return;
  enterDown = false;
  $("approveYes").click();
});
$("approveYes").addEventListener("blur", () => (enterDown = false));
for (const part of readParts) {
  part.tabIndex = 0;
  part.addEventListener("scroll", markRead);
}
function approval(plan) {
  $("approve").hidden = !plan;
  approvalId = plan?.id || 0;
  if (!plan) return;
  $("approveSaid").textContent = plan.said;
  $("approveSteps").replaceChildren(
    ...plan.steps.map((text) => {
      const item = document.createElement("li");
      item.textContent = text;
      return item;
    }),
  );
  $("approveWarning").hidden = !plan.warning;
  $("approveWarning").textContent = plan.warning || "";
  seen.clear();
  for (const part of readParts) {
    part.scrollTop = 0;
  }
  markRead();
  // The safe answer has the focus, so a stray Enter never says yes.
  $("approveNo").focus();
}
$("approveYes").onclick = () => viato.send("approval", approvalId, true);
$("approveNo").onclick = () => viato.send("approval", approvalId, false);
function release() {
  version++;
  shown++;
  if (recorder?.state === "recording") recorder.stop();
  display?.getTracks().forEach((t) => t.stop());
  display = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  opening = null;
}
function reset() {
  release();
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = busy = false;
  // A start that is still waiting on a permission prompt no longer counts.
  starting = null;
  refresh();
}
async function startVoice(automatic) {
  const v = version;
  const session = await viato.invoke("voice", automatic);
  if (v !== version || !session) return;
  voice = true;
  refresh();
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  if (v !== version) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  stream.getAudioTracks()[0].onended = () => {
    if (stream === mic) viato.send("stop");
  };
  context = new AudioContext({ sampleRate: session.rate });
  await context.audioWorklet.addModule("audio.js");
  if (v !== version) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.port.onmessage = (e) => {
    if (voice && v === version) viato.send("audio", e.data);
  };
  // The worklet writes no output, so nothing is played back. It still has to
  // reach the destination for the browser to keep pulling audio through it.
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  await context.resume();
}
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (input.value.trim()) {
    status("");
    viato.send("command", input.value);
    input.value = "";
    refresh();
  } else if (voice) viato.send("stop");
  else await beginVoice();
};
async function beginVoice(automatic = false) {
  // One start at a time, so every microphone that opens is one Stop closes.
  if (starting || voice) return;
  const mine = (starting = {});
  const requested = version;
  try {
    await startVoice(automatic);
  } catch (e) {
    // Stop can close the AudioContext while addModule is still loading.
    // A cancelled start must never shut down the next recording.
    if (requested !== version) return;
    viato.send("stop");
    setTimeout(() => fail(e), 60);
  } finally {
    if (starting === mine) starting = null;
  }
}
addEventListener("pointerdown", () => viato.send("touched"));
$("stop").onclick = () => viato.send("stop");
document.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") viato.send("hide");
};
function capture() {
  if (opening) return opening;
  const mine = shown;
  opening = (async () => {
    const s = await navigator.mediaDevices
      .getDisplayMedia({ video: { frameRate: 24 }, audio: false })
      // The app knows what to say about it.
      .catch(() => {
        throw Error("refused");
      });
    const stale = () => {
      if (mine === shown) return false;
      s.getTracks().forEach((t) => t.stop());
      return true;
    };
    if (stale()) throw Error("Cancelled");
    display = s;
    s.getVideoTracks()[0].onended = () => {
      if (s === display) viato.send("stop");
    };
    video.srcObject = s;
    await video.play();
    if (stale()) {
      if (display === s) display = null;
      throw Error("Cancelled");
    }
  })();
  return opening;
}
const frameCanvas = document.createElement("canvas");
// Whether the screen has stopped changing: a small copy of it is compared with
// the one before, some thirty times a second. Never opens the screen itself.
async function still(most) {
  if (!display || !video.videoWidth) return "closed";
  const mine = shown;
  const small = document.createElement("canvas");
  small.width = 64;
  small.height = 36;
  const pen = small.getContext("2d", { willReadFrequently: true });
  const look = () => {
    pen.drawImage(video, 0, 0, 64, 36);
    return pen.getImageData(0, 0, 64, 36).data;
  };
  const began = performance.now();
  let last = look(),
    changed = 0;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 35));
    if (mine !== shown || !display) return "closed";
    const now = performance.now(),
      next = look();
    // Against the picture as it was when it last changed, so that something
    // fading or sliding in a little at a time adds up.
    // Counted by place, so that a small part of the screen changing a little
    // is seen as well as all of it changing a lot.
    let moved = 0;
    for (let i = 0; i < next.length; i += 4)
      if (
        Math.abs(next[i] - last[i]) +
          Math.abs(next[i + 1] - last[i + 1]) +
          Math.abs(next[i + 2] - last[i + 2]) >
        12
      )
        moved++;
    if (moved >= 12) {
      changed = now;
      last = next;
    }
    if (now - began >= most) return "most";
    // Something happened and has come to rest, or nothing is going to.
    if (changed ? now - changed >= 80 : now - began >= 120)
      return changed ? "settled" : "unchanged";
  }
}
// A picture is asked for after a look at which window is in front, and has to
// be newer than that look. So it waits for a frame taken since it was asked
// for. A screen that sends none at all for a moment has not changed, and the
// frame there is counts. Says whether the frame is known to be that new: one
// that is not gets taken again before anything is done because of it.
function fresh(quiet = 90) {
  const asked = performance.now();
  return new Promise((resolve) => {
    let handle,
      stale = false;
    const end = (sure) => {
      clearTimeout(idle);
      clearTimeout(most);
      video.cancelVideoFrameCallback(handle);
      resolve(sure);
    };
    // How long nothing has to come before the screen is taken to be at rest.
    const idle = setTimeout(() => end(!stale), quiet);
    const most = setTimeout(() => end(false), 400);
    const next = (now, frame) => {
      // Without a time of its own, a frame is taken to be a little older than
      // its arrival.
      if ((frame.captureTime ?? now - 60) >= asked) return end(true);
      // One from before: the screen is changing, so wait for the next.
      // Frames are coming, so a newer one will: it is waited for as long as
      // there is.
      stale = true;
      clearTimeout(idle);
      handle = video.requestVideoFrameCallback(next);
    };
    handle = video.requestVideoFrameCallback(next);
  });
}
async function media(kind, arg, id) {
  if (kind === "still") return "data:image/still," + (await still(arg));
  const mine = shown;
  await capture();
  // Cancelled while the screen was being opened.
  if (mine !== shown || !display) throw Error("Cancelled");
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(display, { mimeType: "video/webm" });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      viato.send("recording", id);
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  const sure = await fresh(kind === "frame" && arg > 0 ? arg : 90);
  if (mine !== shown || !display) throw Error("Cancelled");
  const { videoWidth: w, videoHeight: h } = video;
  const c = kind === "crop" ? document.createElement("canvas") : frameCanvas;
  const r = kind === "crop" ? arg : { x: 0, y: 0, w: 1000, h: 1000 };
  const scale = kind === "crop" ? 1 : Math.min(1, 1440 / Math.max(w, h));
  const width = Math.max(1, Math.round(((w * r.w) / 1000) * scale));
  const height = Math.max(1, Math.round(((h * r.h) / 1000) * scale));
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  c.getContext("2d").drawImage(
    video,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  // Marked when it may be from before it was asked for.
  return (
    (kind === "crop" ? c.toDataURL() : c.toDataURL("image/jpeg", 0.78)) +
    (sure ? "" : "#old")
  );
}
viato.on("ui", async (name, data) => {
  switch (name) {
    case "settings":
      apply(data);
      break;
    case "idle":
      dropDisplay();
      break;
    case "mini":
      document.body.classList.toggle("mini", data === true);
      // Said even when the height is what it was: the window may not be.
      requestAnimationFrame(measure);
      break;
    case "approve":
      approval(data);
      break;
    case "clear":
      input.value = "";
      status("");
      approval(null);
      refresh();
      break;
    case "listen":
      beginVoice();
      break;
    case "action":
      action(data);
      break;
    case "focus":
      input.focus();
      break;
    case "status":
      status(data);
      break;
    case "busy":
      busy = data;
      if (busy) action();
      refresh();
      break;
    case "reset":
      approval(null);
      reset();
      break;
    case "release":
      release();
      break;
    case "cancel":
      // Also ends a capture or recording that has not started yet.
      dropDisplay();
      break;
    case "media":
      try {
        viato.send(
          "result",
          data.id,
          await media(data.kind, data.arg, data.id),
        );
      } catch (e) {
        viato.send("result", data.id, null, e.message);
      }
  }
});
viato
  .invoke("settings")
  .then(async (saved) => {
    apply(saved);
    if (saved.onboarded && saved.autoListen) await beginVoice(true);
  })
  .catch(fail);
input.focus();
