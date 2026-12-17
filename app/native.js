// Bind once. No shell or helper process on the input path.
const ffi = require("koffi");
const { windowsTyping } = require("./input-guard");
const mac = process.platform === "darwin";
const keys = {
  enter: [36, 13],
  tab: [48, 9],
  space: [49, 32],
  escape: [53, 27],
  backspace: [51, 8],
  delete: [117, 46],
  left: [123, 37],
  right: [124, 39],
  down: [125, 40],
  up: [126, 38],
  home: [115, 36],
  end: [119, 35],
  pageup: [116, 33],
  pagedown: [121, 34],
  primary: [55, 17],
  ctrl: [59, 17],
  shift: [56, 16],
  alt: [58, 18],
  meta: [55, 91],
  "-": [27, 189],
  "=": [24, 187],
  ",": [43, 188],
  ".": [47, 190],
  "/": [44, 191],
  "[": [33, 219],
  "]": [30, 221],
};
[
  0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32,
  9, 13, 7, 16, 6,
].forEach((code, i) => (keys[String.fromCharCode(97 + i)] = [code, 65 + i]));
[29, 18, 19, 20, 21, 23, 22, 26, 28, 25].forEach(
  (code, i) => (keys[i] = [code, 48 + i]),
);

function quartz() {
  const lib = ffi.load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  const point = ffi.struct("SkyPoint", { x: "double", y: "double" });
  const mouse = lib.func("CGEventCreateMouseEvent", "void *", [
    "void *",
    "int",
    point,
    "int",
  ]);
  const wheel = lib.func(
    "void *CGEventCreateScrollWheelEvent(void *, int, uint32_t, ...)",
  );
  const keyboard = lib.func(
    "void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)",
  );
  const unicode = lib.func(
    "void CGEventKeyboardSetUnicodeString(void *, unsigned long, const void *)",
  );
  const flags = lib.func("void CGEventSetFlags(void *, uint64_t)");
  const field = lib.func(
    "void CGEventSetIntegerValueField(void *, int, int64_t)",
  );
  const post = lib.func("void CGEventPost(int, void *)");
  const release = lib.func("void CFRelease(void *)");
  const idle = lib.func(
    "double CGEventSourceSecondsSinceLastEventType(int, uint32_t)",
  );
  // Into the person's session, past the point where the keyboard itself is
  // counted. Otherwise our own typing looks like theirs (see `typing`).
  const emit = (e) => {
    post(1, e);
    release(e);
  };
  // Which window is in front. Objective-C calls need one signature per shape.
  ffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
  const objc = ffi.load("/usr/lib/libobjc.A.dylib");
  const named = objc.func("void *objc_getClass(const char *)");
  const selector = objc.func("void *sel_registerName(const char *)");
  const object = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
  const integer = objc.func("objc_msgSend", "int", ["void *", "void *"]);
  const workspace = object(named("NSWorkspace"), selector("sharedWorkspace"));
  const frontmost = selector("frontmostApplication");
  const processId = selector("processIdentifier");
  const application = lib.func("void *AXUIElementCreateApplication(int)");
  const patience = lib.func(
    "int AXUIElementSetMessagingTimeout(void *, float)",
  );
  const attribute = lib.func(
    "int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)",
  );
  const same = lib.func("bool CFEqual(void *, void *)");
  const string = lib.func(
    "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
  );
  const focusedWindow = string(null, "AXFocusedWindow", 0x08000100);
  // The last window seen, kept so it can be compared, and its number.
  let known = null,
    count = 0;
  // The app's focused window: a number that changes when the window does, "-"
  // when the app has none, "?" when it has windows but does not say which one,
  // "" when there is no answer.
  function windowOf(pid) {
    const app = application(pid);
    if (!app) return "";
    try {
      patience(app, 0.25);
      const out = [null];
      const code = attribute(app, focusedWindow, out);
      // No window, or Accessibility not allowed (then nothing is sent at all).
      if (code === -25212 || code === -25211) return "-";
      if (code === -25205 || code === -25208) return "?";
      if (code || !out[0]) {
        driver.frontError = code;
        return "";
      }
      if (known && same(known, out[0])) release(out[0]);
      else {
        if (known) release(known);
        known = out[0];
        count++;
      }
      return String(count);
    } finally {
      release(app);
    }
  }
  return {
    front() {
      const app = object(workspace, frontmost);
      const pid = app ? integer(app, processId) : 0;
      // One of our own windows needs no closer look, and asking ourselves
      // would wait for an answer only we can give.
      if (pid === process.pid) return "own";
      const window = pid > 0 ? windowOf(pid) : "";
      return window && pid + ":" + window;
    },
    // Longer than the time between two looks, late ones included, so no key
    // falls in between. Our own keys are not counted here (see `emit`).
    typing: () => idle(1, 10) < 0.075,
    move: (p) => emit(mouse(null, 5, p, 0)),
    click(p, button, count) {
      const right = button === "right";
      for (let i = 1; i <= count; i++)
        for (const type of right ? [3, 4] : [1, 2]) {
          const e = mouse(null, type, p, +right);
          field(e, 1, i);
          emit(e);
        }
    },
    scroll: (dy) => emit(wheel(null, 0, 1, "int", -dy)),
    key(code, down, mask) {
      const e = keyboard(null, code, down);
      flags(e, mask);
      emit(e);
    },
    type(value) {
      for (const chunk of value.match(/.{1,12}/gsu) || []) {
        for (const down of [true, false]) {
          const e = keyboard(null, 0, down);
          flags(e, 0);
          unicode(e, chunk.length, Buffer.from(chunk, "utf16le"));
          emit(e);
        }
      }
    },
  };
}
function windows() {
  const lib = ffi.load("user32.dll");
  const move = lib.func("int SetCursorPos(int, int)");
  const mouse = lib.func(
    "void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)",
  );
  const send = lib.func("uint32_t SendInput(uint32_t, const void *, int)");
  const active = lib.func("void *GetForegroundWindow()");
  const focus = lib.func("int SetForegroundWindow(void *)");
  const held = lib.func("int16_t GetAsyncKeyState(int)");
  function key(code, down, unicode = false) {
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1);
    b.writeUInt16LE(code, unicode ? 10 : 8);
    b.writeUInt32LE((unicode ? 4 : 0) | (down ? 0 : 2), 12);
    if (!send(1, b, 40)) throw Error("Windows blocked input to this window.");
  }
  return {
    active,
    focus,
    typing: (except) => windowsTyping(held, except),
    enterDown: () => held(13) < 0,
    move: (p) => {
      if (!move(p.x, p.y)) throw Error("Windows could not move the pointer.");
    },
    click(p, button, count) {
      const flag = button === "right" ? 8 : 2;
      for (let i = 0; i < count; i++) {
        mouse(flag, 0, 0, 0, 0);
        mouse(flag * 2, 0, 0, 0, 0);
      }
    },
    scroll: (dy) => mouse(2048, 0, 0, -dy >>> 0, 0),
    key: (code, down) => key(code, down),
    type(value) {
      for (let i = 0; i < value.length; i++)
        for (const down of [true, false]) key(value.charCodeAt(i), down, true);
    },
  };
}
const driver = mac ? quartz() : windows();
driver.press = (value) => {
  const chord = value
    .toLowerCase()
    .split("+")
    .map((s) => s.trim());
  const modifiers = {
    primary: 1 << 20,
    meta: 1 << 20,
    shift: 1 << 17,
    ctrl: 1 << 18,
    alt: 1 << 19,
  };
  if (
    chord.length > 5 ||
    chord.some(
      (k, i) =>
        !Object.hasOwn(keys, k) ||
        (i < chord.length - 1 && !Object.hasOwn(modifiers, k)),
    )
  )
    throw Error("Unsupported shortcut");
  let mask = 0;
  const held = [];
  try {
    for (const k of chord) {
      mask |= modifiers[k] || 0;
      driver.key(keys[k][mac ? 0 : 1], true, mask);
      held.unshift(k);
    }
  } finally {
    for (const k of held) {
      mask &= ~(modifiers[k] || 0);
      driver.key(keys[k][mac ? 0 : 1], false, mask);
    }
  }
};
module.exports = driver;
