const { quickCommand } = require("./languages");
const { shortcut } = require("./shortcuts");
const folders = ["desktop", "downloads", "documents", "pictures", "videos"];
const programs = {
  calendar: ["Calendar", "outlookcal:"],
  mail: ["Mail", "mailto:"],
  calculator: ["Calculator", "calc.exe"],
  notes: ["Notes", "notepad.exe"],
  files: ["Finder", "explorer.exe"],
  browser: ["Safari", "https://www.google.com"],
  settings: ["System Settings", "ms-settings:"],
  music: ["Music", "spotify:"],
  camera: ["Photo Booth", "microsoft.windows.camera:"],
  spotify: ["Spotify", "spotify:"],
  chrome: ["Google Chrome", "chrome.exe"],
  slack: ["Slack", "slack:"],
  textedit: ["TextEdit", "notepad.exe"],
  notepad: ["TextEdit", "notepad.exe"],
};
const appNames = [...Object.keys(programs), ...folders];

function spoken(input) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey,? )?viato,? /, "")
    .replace(/^(?:can you |could you )/, "")
    .replace(/^please,? /, "")
    .replace(/,? please$/, "");
}
function local(input, language, platform = process.platform) {
  const literal = /^(type|label) ([\s\S]+)$/i.exec(input.trim());
  if (literal)
    return {
      action: literal[1].toLowerCase(),
      text: literal[2],
      ...(/^label$/i.test(literal[1]) ? { x: 500, y: 400 } : {}),
    };
  const text = spoken(input);
  const open = /^open (?:(?:my|the) )?([a-z]+)( folder)?$/.exec(text);
  if (
    open &&
    (folders.includes(open[1]) ||
      (!open[2] && Object.hasOwn(programs, open[1])))
  )
    return { action: "open", text: open[1] };
  const step = shortcut(text, platform);
  if (step) return step;
  // Keep punctuation keys (press primary+.) intact.
  const key =
    /^press ((?:(?:primary|ctrl|alt|shift|meta)\s*\+\s*){0,4}(?:[a-z0-9,./=-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown))$/i;
  const chord = key.exec(input.trim()) || key.exec(text);
  if (chord) return { action: "press", text: chord[1] };
  if (text === "click") return { action: "click" };
  // Speed is the person's choice: it changes what a request costs.
  if (
    /^(?:go faster|faster|fast mode|speed up)$/.test(text) ||
    /^(?:turn on |use )fast mode$/.test(text)
  )
    return { action: "speed", text: "fast" };
  if (
    /^(?:go |be )?(?:normal speed|slow down|slower|standard speed)$/.test(
      text,
    ) ||
    /^(?:turn off |stop )fast mode$/.test(text)
  )
    return { action: "speed", text: "standard" };
  const record = /^record (\d+)(?: seconds?)?$/.exec(text);
  if (record) return { action: "record", seconds: +record[1] };
  return quickCommand(input, language);
}

// Resolve a short follow-up only after a successful local scroll. Never infer
// clicks, target coordinates, or a direction from a model's previous actions.
class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  reset() {
    this.previous = null;
  }
  match(input, language) {
    const previous = this.previous;
    this.reset();
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      /^(?:a little more|a bit more|scroll a little more)$/.test(spoken(input))
    )
      return { action: "scroll", dy: previous.direction * 200 };
    return local(input, language);
  }
  completed(step) {
    if (step.action === "scroll" && step.dy)
      this.previous = { at: this.now(), direction: Math.sign(step.dy) };
  }
}
const actions = [
  "open",
  "move",
  "click",
  "double_click",
  "right_click",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
];
const number = { type: "number", minimum: 0, maximum: 1000 };
const maxSteps = 8;
const tool = {
  type: "function",
  name: "desktop",
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch.`,
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          required: ["action"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            w: number,
            h: number,
            text: {
              type: "string",
              description:
                "Literal typing, label, shortcut or app name: " +
                appNames.join(", "),
            },
            dy: {
              type: "integer",
              description: "Scroll amount. Positive down.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
          },
        },
      },
    },
  },
};
// The Super Agent's model places controls far more reliably in screenshot
// pixels than on a 0 to 1000 scale, so Viato asks it for pixels and the app
// converts. Everything after this point uses the 0 to 1000 scale.
// Positions outside the screenshot are refused, never moved to the nearest
// edge: a wrong target must not become a click somewhere else. A point must
// be on a pixel; a region may reach the far edge.
function fromPixels(steps, size) {
  if (!Array.isArray(steps)) throw Error("Unsupported tool request.");
  const number = (value) => typeof value === "number" && Number.isFinite(value);
  return steps.map((s) => {
    if (!s || typeof s !== "object" || Array.isArray(s))
      throw Error("Unsupported action");
    const out = { ...s };
    const hasPoint = s.x != null || s.y != null;
    const hasSize = s.w != null || s.h != null;
    if (hasPoint) {
      if (!number(s.x) || !number(s.y) || s.x < 0 || s.y < 0)
        throw Error("Invalid position");
      const edge = hasSize ? 0 : 1;
      if (s.x > size.width - edge || s.y > size.height - edge)
        throw Error("Invalid position");
      out.x = (s.x / size.width) * 1000;
      out.y = (s.y / size.height) * 1000;
    }
    if (hasSize) {
      if (
        !hasPoint ||
        !number(s.w) ||
        !number(s.h) ||
        s.w <= 0 ||
        s.h <= 0 ||
        s.x + s.w > size.width ||
        s.y + s.h > size.height
      )
        throw Error("Invalid region");
      // Scale the far corner, so a region flush with the edge stays inside.
      out.w = Math.min(1000, ((s.x + s.w) / size.width) * 1000) - out.x;
      out.h = Math.min(1000, ((s.y + s.h) / size.height) * 1000) - out.y;
    }
    return out;
  });
}
// The agent must say where it clicks. Only a typed "click" may use the
// pointer's current position.
function requireTargets(steps) {
  if (!Array.isArray(steps)) throw Error("Unsupported tool request.");
  for (const s of steps)
    if (
      ["click", "double_click", "right_click", "move"].includes(s?.action) &&
      (s.x == null || s.y == null)
    )
      throw Error("Invalid position");
  return steps;
}
// Width and height of a JPEG data URL, read from its frame header.
function jpegSize(url) {
  const prefix = "data:image/jpeg;base64,";
  if (typeof url !== "string" || !url.startsWith(prefix)) return null;
  const data = Buffer.from(url.slice(prefix.length), "base64");
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < data.length) {
    if (data[i] !== 0xff) return null;
    // Markers may be padded with extra 0xFF bytes.
    while (data[i + 1] === 0xff && i + 3 < data.length) i++;
    const marker = data[i + 1];
    // Markers without a length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = data.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > data.length) return null;
    // Start-of-frame markers, except the ones that are not frame headers.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      // Precision, height, width, component count, then 3 bytes per component.
      if (length < 8) return null;
      const components = data[i + 9];
      if (!components || length !== 8 + components * 3) return null;
      const height = data.readUInt16BE(i + 5);
      const width = data.readUInt16BE(i + 7);
      return width && height ? { width, height } : null;
    }
    i += 2 + length;
  }
  return null;
}
// One key, optionally with modifiers, and only keys the input driver for
// this platform can press. Checked before any step of a batch runs, so a
// batch never stops halfway on a shortcut it could not send.
const chordModifiers = ["primary", "ctrl", "alt", "shift", "meta"];
const namedKeys = [
  "enter",
  "tab",
  "backspace",
  "space",
  "escape",
  "delete",
  "home",
  "end",
  "left",
  "up",
  "down",
  "right",
  "pageup",
  "pagedown",
  "-",
  "=",
  ",",
  ".",
  "/",
];
function validChord(value, platform = process.platform) {
  if (typeof value !== "string" || value.length > 60) return false;
  const parts = value
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.pop();
  if (parts.length > 4 || parts.some((k) => !chordModifiers.includes(k)))
    return false;
  if (/^[a-z0-9]$/.test(key) || namedKeys.includes(key)) return true;
  // Mac and Windows can also press a modifier on its own, and brackets.
  return platform !== "linux" && [...chordModifiers, "[", "]"].includes(key);
}
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw Error(`Expected 1–${maxSteps} actions`);
  for (const s of steps) {
    if (s?.action === "speed" && ["fast", "standard"].includes(s.text))
      continue;
    if (!s || !actions.includes(s.action)) throw Error("Unsupported action");
    const { action: a, x, y, w, h } = s;
    if (
      ["open", "type", "press", "label"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (a === "open" && !appNames.includes(s.text))
      throw Error("Unsupported app");
    if (a === "press" && !validChord(s.text))
      throw Error("Unsupported shortcut");
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw Error("Invalid scroll amount");
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw Error("Record 1–15 seconds");
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000.0001 ||
        y + h > 1000.0001)
    )
      throw Error("Invalid region");
  }
  return steps;
}
// Whether a key press only edits or moves about in the text box it was pressed
// in. Every other key or shortcut may pick something, send something or call
// something up, and that can take a moment to show.
const editing =
  /^(?:(?:shift\+)?(?:tab|left|right|up|down|home|end|pageup|pagedown|backspace)|MAIN\+(?:[acvxz]|shift\+z)|shift\+MAIN\+z)$/;
function staysPut(value, platform = process.platform) {
  const main = platform === "darwin" ? "(?:primary|meta)" : "(?:primary|ctrl)";
  return RegExp(editing.source.replaceAll("MAIN", main)).test(
    value.toLowerCase().replace(/\s/g, ""),
  );
}
// Tab, arrows and the like, without any letter or shortcut.
const movesAbout = (value) =>
  staysPut(value) && !/(?:primary|ctrl|meta|alt)/i.test(value);
// How many of these steps may run before looking at the screen again. The rule:
// one decisive action, then look. Opening an app, a key that is not plain
// editing, or a click can lead somewhere else than expected. After a click,
// typing may follow, so a text box can be filled in, but nothing that could
// send it or that depends on the result: that takes a look at what was typed.
function beforeLooking(steps, platform = process.platform) {
  let after = "";
  for (const [index, step] of steps.entries()) {
    const { action } = step;
    if (["label", "box", "line", "wait"].includes(action)) continue;
    const click = action.includes("click");
    // Line breaks are keys too, and a single character may be a shortcut.
    const writes =
      action === "type" &&
      typedLines(step.text).length === 1 &&
      [...typedLines(step.text)[0]].length > 1;
    const edits =
      writes || (action === "press" && staysPut(step.text, platform));
    // After a click or typing only more of the same box may follow. What was
    // typed may have opened a menu, where Enter picks instead of sends.
    if (after === "start" || (after && !edits)) return index;
    if (click || writes) after = "box";
    else if (["open", "press", "type"].includes(action) && !edits)
      after = "start";
  }
  return steps.length;
}
// Whether a step types line breaks or presses Enter with another key. Both do
// different things in different apps, so someone who
// approves each action is warned about it.
const breaksLine = (step) =>
  (step.action === "type" && typedLines(step.text).length > 1) ||
  (step.action === "press" && /\+enter$/i.test(step.text.replace(/\s/g, "")));
// A draft in pieces: a line break, in a text or pressed as a key, next to other
// typing, or typing on after any kind of Enter. The person could not see the
// whole text before the first part is typed, so it has to come as one text.
// A single character pressed as a key is typing too.
const writesText = (step) =>
  step.action === "type" ||
  (step.action === "press" &&
    /^(?:shift\+)*(?:space|[^\s+])$/.test(
      step.text.toLowerCase().replace(/\s/g, ""),
    ));
function draftInPieces(steps) {
  const types = steps.flatMap((step, i) => (writesText(step) ? [i] : []));
  if (!types.length) return false;
  if (types.length > 1 && types.some((i) => breaksLine(steps[i]))) return true;
  return steps.some((step, i) => {
    if (step.action !== "press") return false;
    const keys = step.text.toLowerCase().replace(/\s/g, "");
    if (!/(?:^|\+)enter$/.test(keys)) return false;
    return (types[0] < i && types.at(-1) > i) || /(?:shift|alt)\+/.test(keys);
  });
}
const onePiece =
  "Not done: the text came in pieces. Put a text with several lines in one type action, with the line breaks inside it, and do any formatting afterwards. Fill in separate fields one at a time, each with its whole text. To send or pick something, press Enter on its own after looking at the screen.";
const lookAgain =
  "Done up to there. The rest was not done, because the screen may have changed: look at it before continuing.";
// Typed text as lines, to be joined by Shift+Enter: a plain Enter would send a
// message in many apps. No key makes a new line everywhere, so
// someone who wants to approve each action is shown such a text whole. A tab would move on to
// the next control, so it becomes spaces.
const typedLines = (text) =>
  text
    .replace(/\t/g, "    ")
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .map((line) => line.replace(/[\u0000-\u001f\u007f]/g, ""));
module.exports = {
  movesAbout,
  staysPut,
  beforeLooking,
  lookAgain,
  typedLines,
  breaksLine,
  draftInPieces,
  onePiece,
  local,
  LocalCommands,
  programs,
  folders,
  validate,
  tool,
  fromPixels,
  requireTargets,
  validChord,
  jpegSize,
  maxSteps,
};
