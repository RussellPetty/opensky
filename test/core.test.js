const test = require("node:test");
const assert = require("node:assert/strict");
const { validate, local } = require("../app/commands");
test("fast path uses exact commands and preserves literal content", () => {
  assert.equal(local("Open my Calendar").text, "calendar");
  assert.equal(local("type Hi, Viato!").text, "Hi, Viato!");
  assert.equal(local("scroll up 200").dy, -200);
  assert.equal(local("open mail and find lunch"), undefined);
  assert.equal(local("open constructor"), undefined);
});
test("reject malformed actions before executing a batch", () => {
  for (const step of [
    { action: "shell" },
    { action: "open", text: "__proto__" },
    { action: "move", x: -1, y: 0 },
    { action: "click", x: 3 },
    { action: "box", x: 900, y: 30, w: 200, h: 5 },
    { action: "type", text: "" },
    { action: "scroll", dy: Infinity },
    { action: "record", seconds: 60 },
  ])
    assert.throws(() => validate([{ action: "click" }, step]));
  validate([local("screenshot"), local("record 3")]);
});

test("only keys that leave everything where it was may be followed by more", () => {
  const { staysPut } = require("../app/commands");
  for (const platform of ["darwin", "win32", "linux"]) {
    for (const keys of [
      "tab",
      "shift+tab",
      "down",
      "shift+left",
      "backspace",
      "primary+a",
      "primary+c",
      "primary+v",
      "primary+x",
      "primary+z",
      "primary+shift+z",
    ])
      assert.equal(staysPut(keys, platform), true, platform + " " + keys);
    for (const keys of [
      // May pick, send or press something.
      "enter",
      "shift+enter",
      "x",
      "shift+r",
      "/",
      "primary+enter",
      "space",
      "escape",
      // Search boxes, menus, switchers, dialogs, other pages and windows.
      "meta",
      "meta+space",
      "primary+space",
      "ctrl+escape",
      "ctrl+tab",
      "alt+tab",
      "alt+f",
      "alt+meta+space",
      "primary+b",
      "primary+down",
      "primary+f",
      "primary+i",
      "primary+k",
      "primary+l",
      "primary+left",
      "primary+n",
      "primary+o",
      "primary+s",
      "primary+t",
      "primary+u",
      "primary+w",
      "primary+y",
      "primary+shift+a",
      "primary+shift+v",
    ])
      assert.equal(staysPut(keys, platform), false, platform + " " + keys);
  }
  assert.equal(staysPut("meta+a", "darwin"), true);
  for (const keys of ["meta+a", "meta+v", "meta+q", "meta+r"])
    assert.equal(staysPut(keys, "win32"), false, keys);
});

test("one decisive action, then the agent looks again", () => {
  const { beforeLooking } = require("../app/commands");
  const type = { action: "type", text: "hi" };
  const press = (text) => ({ action: "press", text });
  const click = { action: "click", x: 1, y: 1 };
  const wait = { action: "wait" };
  const copy = { action: "copy_region", x: 1, y: 1, w: 1, h: 1 };
  const open = { action: "open", text: "notes" };
  const runs = (...steps) => beforeLooking(steps, "darwin");
  // A text box can be filled in, but sending it takes another look.
  assert.equal(runs(click, type, press("tab"), type), 4);
  assert.equal(runs(click, type, press("enter")), 2);
  assert.equal(runs(click, type, click), 2);
  assert.equal(runs(click, copy), 1);
  assert.equal(runs(type, press("enter")), 1);
  assert.equal(runs(press("enter"), type), 1);
  // Waiting is kept, so the next look is at what came up.
  assert.equal(runs(press("enter"), wait, copy), 2);
  assert.equal(runs(press("primary+k"), type), 1);
  assert.equal(runs(open, wait, type), 2);
  assert.equal(runs(press("primary+a"), press("primary+c")), 2);
  assert.equal(runs(open), 1);
  // Line breaks and single characters are keys an app may act on.
  const lines = { action: "type", text: "a b\nc" };
  assert.equal(runs(click, lines, type), 1);
  assert.equal(runs(lines, type), 1);
  assert.equal(runs(click, { action: "type", text: "R" }), 1);
  assert.equal(runs({ action: "type", text: "R" }, copy), 1);
  assert.equal(runs(click, press("shift+delete")), 1);
});
test("line breaks are typed as lines, never as a key that sends", () => {
  const { typedLines } = require("../app/commands");
  assert.deepEqual(typedLines("a\r\nb\n\nc\rd\te\u0007"), [
    "a",
    "b",
    "",
    "c",
    "d    e",
  ]);
});

test("line breaks and Enter with another key are asked about first", () => {
  const { breaksLine, LocalCommands } = require("../app/commands");
  const type = (text) => ({ action: "type", text });
  const press = (text) => ({ action: "press", text });
  for (const step of [
    type("a\nb"),
    type("a\u2028b"),
    press("shift+enter"),
    press("Primary + Enter"),
  ])
    assert.equal(breaksLine(step), true, step.text);
  for (const step of [type("a b"), press("enter"), press("tab")])
    assert.equal(breaksLine(step), false, step.text);
  // A built-in command stays on this computer, line breaks or not.
  assert.equal(
    new LocalCommands().match("type Hold\u2028To Tuesday").action,
    "type",
  );
});

test("a draft in pieces is refused, sending and picking are not", () => {
  const { draftInPieces } = require("../app/commands");
  const type = (text) => ({ action: "type", text });
  const press = (text) => ({ action: "press", text });
  const click = { action: "click", x: 1, y: 1 };
  const pieces = [
    [click, type("a"), press("shift+enter"), type("b")],
    [type("a"), press("primary+b"), press("Shift + Enter"), type("b")],
    [type("a"), press("shift+enter"), press("tab"), type("b")],
    [type("a"), press("shift+enter")],
    [type("a"), press("enter"), type("b")],
    [type("a"), press("primary+enter"), type("b")],
    [type("a"), type("\nb")],
    [press("1"), press("shift+enter"), press("2")],
    [press("shift+shift+a"), press("enter"), press("b")],
    [press("shift+a"), press("enter"), type("b")],
    [type("a\n"), { action: "wait" }, type("b")],
  ];
  for (const steps of pieces) assert.equal(draftInPieces(steps), true);
  for (const steps of [
    [type("a\nb")],
    [type("a"), press("enter")],
    [press("enter"), type("a")],
    [press("shift+enter")],
    [type("a"), press("primary+enter")],
    [type("a"), press("tab"), type("b")],
  ])
    assert.equal(draftInPieces(steps), false);
});
test("what was typed is looked at before Enter or a click", () => {
  const { beforeLooking } = require("../app/commands");
  const at = { action: "type", text: "@" };
  const type = (text) => ({ action: "type", text });
  const enter = { action: "press", text: "enter" };
  const wait = { action: "wait" };
  const click = { action: "click", x: 1, y: 1 };
  assert.equal(beforeLooking([at, wait, type("Alex"), enter]), 2);
  assert.equal(beforeLooking([type("@Alex"), enter]), 1);
  assert.equal(beforeLooking([type("hello"), click]), 1);
  assert.equal(beforeLooking([click, type("R"), wait, type("reply")]), 1);
  assert.equal(beforeLooking([enter]), 1);
});

test("where the bar can be left out of pictures it stays, small, while the agent works", () => {
  const { Visibility } = require("../app/visibility");
  const calls = [];
  const win = {
    visible: true,
    isVisible: () => win.visible,
    isFocused: () => false,
    isDestroyed: () => false,
    getBounds: () => ({ x: 100, y: 10, width: 240, height: 60 }),
    hide: () => (win.visible = false),
    showInactive: () => (win.visible = true),
  };
  const visibility = new Visibility(win, (on) => calls.push(on));
  assert.equal(visibility.park(), true);
  assert.equal(visibility.park(), false);
  assert.deepEqual([calls, win.visible], [[true], true]);
  // A click underneath it: out of the way, and back for the next look.
  assert.equal(visibility.park({ x: 500, y: 500 }), false);
  assert.equal(visibility.park({ x: 120, y: 20 }), true);
  assert.equal(win.visible, false);
  // Not while the pointer rests there: a menu may be open under it.
  let pointer = { x: 120, y: 20 };
  visibility.pointer = () => pointer;
  visibility.park();
  assert.equal(win.visible, false);
  pointer = { x: 700, y: 560 };
  visibility.back();
  assert.equal(win.visible, true);
  visibility.restore();
  assert.deepEqual(calls, [true, false]);
  // Without that it hides, as before.
  const hiding = new Visibility(win);
  assert.equal(hiding.park(), true);
  assert.equal(win.visible, false);
  hiding.restore();
  assert.equal(win.visible, true);
});
