const { accessSync, constants } = require("node:fs");
const path = require("node:path");
function available(file) {
  return (process.env.PATH || "").split(path.delimiter).some((dir) => {
    if (!dir) return false;
    try {
      accessSync(path.join(dir, file), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}
function permissions(
  platform,
  system,
  hypr,
  env = process.env,
  has = available,
) {
  if (platform === "darwin") {
    const mic = system.getMediaAccessStatus("microphone");
    return {
      input: system.isTrustedAccessibilityClient(false) ? "ready" : "allow",
      screen:
        system.getMediaAccessStatus("screen") === "granted" ? "ready" : "allow",
      mic:
        mic === "granted"
          ? "ready"
          : mic === "denied"
            ? "settings"
            : mic === "restricted"
              ? "restricted"
              : "allow",
      detail: "Allow Accessibility to click and type.",
    };
  }
  if (platform === "win32")
    return {
      input: "ready",
      screen: "test",
      mic: "test",
      detail: "Standard apps only. Windows protects elevated windows.",
    };
  const missing = (hypr ? ["hyprctl", "wtype", "wlrctl"] : ["xdotool"]).filter(
    (bin) => !has(bin),
  );
  const unsupported = env.WAYLAND_DISPLAY && !hypr;
  return {
    input: unsupported || missing.length ? "help" : "ready",
    screen: hypr && !has("grim") ? "help" : "test",
    mic: "test",
    detail: unsupported
      ? "Use Hyprland or an X11 session."
      : missing.length
        ? "Install " + missing.join(", ") + " and recheck."
        : hypr
          ? "Hyprland tools found. Use one display."
          : "X11 input via xdotool.",
    screenDetail:
      hypr && !has("grim") ? "Install grim to capture your display." : null,
  };
}
// Why there is no picture of the screen, in words that say what to do. macOS
// ties the permission to one copy of the app: after an update the switch can
// look on and still belong to the old copy.
function screenProblem(platform, found) {
  if (found) return "Couldn’t tell which display is your main one.";
  if (platform === "darwin")
    return "Your Mac isn’t letting Viato Desktop see your screen. In System Settings → Privacy & Security → Screen Recording, remove Viato Desktop with the – button, add it again, then quit and reopen it.";
  return "Couldn’t read your screen. Check your system’s privacy settings and try again.";
}
// macOS shows the native prompt once per app identity. After a denial
// only the user can change the switch in Privacy & Security.
async function requestMicrophone(system, openSettings) {
  const status = system.getMediaAccessStatus("microphone");
  if (status === "granted") return;
  if (status === "restricted")
    throw Error("Microphone access is restricted by this Mac’s policy.");
  if (status !== "denied" && (await system.askForMediaAccess("microphone")))
    return;
  if (status === "denied" && openSettings) await openSettings();
  throw Error(
    "Turn on Viato Desktop in System Settings → Privacy & Security → Microphone. Then quit and reopen it.",
  );
}
module.exports = { screenProblem, permissions, requestMicrophone };
