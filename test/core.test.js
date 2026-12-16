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

test("only shortcuts that stay in their window may be followed by more input", () => {
  const { staysPut } = require("../app/commands");
  for (const platform of ["darwin", "win32", "linux"]) {
    for (const keys of [
      "enter",
      "tab",
      "shift+tab",
      "primary+a",
      "primary+c",
      "primary+v",
      "primary+shift+z",
      "primary+shift+left",
    ])
      assert.equal(staysPut(keys, platform), true, platform + " " + keys);
    // Search boxes, menus, app switchers, dialogs and new windows.
    for (const keys of [
      "meta",
      "meta+space",
      "primary+space",
      "ctrl+escape",
      "ctrl+space",
      "alt+tab",
      "alt+f",
      "alt+meta+space",
      "primary+n",
      "primary+o",
      "primary+s",
      "primary+p",
      "primary+w",
      "primary+k",
      "primary+f",
      "primary+l",
      "primary+t",
      "primary+shift+a",
      "primary+shift+v",
      "ctrl+tab",
    ])
      assert.equal(staysPut(keys, platform), false, platform + " " + keys);
  }
  for (const keys of ["meta+q", "meta+s", "meta+r", "meta+a", "meta+v"])
    assert.equal(staysPut(keys, "win32"), false, keys);
  assert.equal(staysPut("meta+a", "darwin"), true);
  assert.equal(staysPut("meta+tab", "darwin"), false);
});
