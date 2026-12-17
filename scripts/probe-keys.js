// Type with the app's own driver into a text box in a window, and read it back.
const { app, BrowserWindow } = require("electron");
const driver = require("../app/native");
const ffi = require("koffi");
const lib = ffi.load("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices");
const idle = lib.func("double CGEventSourceSecondsSinceLastEventType(int, uint32_t)");
const post = lib.func("void CGEventPost(int, void *)");
const keyboard = lib.func("void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log("PROBE timeout"); process.exit(1); }, 60000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ x: 100, y: 100, width: 700, height: 500 });
  await win.loadURL("data:text/html,<textarea autofocus style='width:100%;height:90%'></textarea>");
  app.focus({ steal: true });
  win.focus();
  await wait(1500);
  const js = (code) => win.webContents.executeJavaScript(code);
  await js("document.querySelector('textarea').focus()");
  console.log("PROBE window focused", win.isFocused());
  let mistaken = 0;
  const lines = ["The quick brown fox jumps over the lazy dog, ".repeat(5), "Second line: éü 你好", "Third"];
  for (const [row, line] of lines.entries()) {
    if (row) {
      if (driver.typing()) mistaken++;
      await driver.press("shift+enter");
      await wait(12);
    }
    for (const chunk of line.match(/.{1,60}/gsu)) {
      if (driver.typing()) mistaken++;
      await driver.type(chunk);
      await wait(12);
    }
  }
  console.log("PROBE own typing mistaken for the person's:", mistaken);
  await wait(800);
  const got = await js("document.querySelector('textarea').value");
  const whole = got === lines.join("\n");
  console.log("PROBE text arrived whole:", whole, got.length, JSON.stringify(got).slice(-60));
  await driver.press("primary+a");
  await wait(200);
  const picked = await js("(()=>{const t=document.querySelector('textarea');return t.selectionEnd-t.selectionStart})()");
  console.log("PROBE shortcut worked:", picked === got.length);
  const { screen } = require("electron");
  await driver.move({ x: 320, y: 300 });
  await wait(100);
  const at = screen.getCursorScreenPoint();
  console.log("PROBE pointer moved", at);
  await js("window.clicks=0;addEventListener('mousedown',()=>clicks++);0");
  await driver.click({ x: 320, y: 300 }, "left", 1);
  await wait(200);
  const clicks = await js("clicks");
  console.log("PROBE click arrived:", clicks);
  for (const tap of [1, 0]) {
    await wait(600);
    for (const down of [true, false]) post(tap, keyboard(null, 124, down));
    await wait(12);
    console.log("PROBE tap", tap, "hid idle after 12 ms", idle(1, 10).toFixed(3), "session", idle(0, 10).toFixed(3));
  }
  process.exit(!mistaken && whole && clicks === 1 && Math.abs(at.x - 320) < 2 ? 0 : 1);
}).catch((e) => { console.log("PROBE error", e.message); process.exit(1); });
