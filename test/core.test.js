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
      "x",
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
