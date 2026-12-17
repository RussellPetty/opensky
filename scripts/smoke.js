// Launches the real app against the stand-in Viato server and walks through
// setup, a local command, a Super Agent request and sign-out.
process.on("uncaughtException", (e) => {
  console.error(e);
  process.exitCode = 1;
});
setTimeout(() => {
  console.error("Smoke timeout");
  process.exit(1);
}, 120000).unref();
const { app, BrowserWindow, shell, safeStorage } = require("electron");
const { setTimeout: wait } = require("node:timers/promises");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mock } = require("./mock-viato");

const dir = fs.mkdtempSync(
  path.join(require("node:os").tmpdir(), "viato-test-"),
);
app.setPath("userData", dir);
delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
// CI machines have no unlocked key store. The app itself requires one.
if (!safeStorage.isEncryptionAvailable() || process.platform === "linux") {
  safeStorage.isEncryptionAvailable = () => true;
  safeStorage.encryptString = (text) => Buffer.from("test:" + text);
  safeStorage.decryptString = (data) => data.toString().replace(/^test:/, "");
}
const server = mock({
  script: [
    [{ action: "label", x: 400, y: 300, text: "Right here" }],
    "I pointed to it for you.",
  ],
});
const opened = [];
// Everything the app sends to the desktop on Linux, in order.
const sentKeys = [];
let front = "";
if (process.platform === "linux") {
  const child = require("node:child_process");
  const { promisify } = require("node:util");
  const original = child.execFile;
  const note = (file, args) => {
    if (file === "xdotool" && ["type", "key", "click"].includes(args?.[0]))
      sentKeys.push(args.join(" "));
  };
  child.execFile = (file, args, ...rest) => {
    note(file, args);
    return original(file, args, ...rest);
  };
  child.execFile[promisify.custom] = (file, args, ...rest) => {
    note(file, args);
    // Another window in front, as the window manager would report it.
    if (front && file === "xdotool" && args?.[0] === "getactivewindow")
      return Promise.resolve({ stdout: front, stderr: "" });
    return original[promisify.custom](file, args, ...rest);
  };
}

(async () => {
  process.env.VIATO_ORIGIN = await server.listen();
  // Stand in for the browser: load the page and follow Viato's redirect back.
  shell.openExternal = async (url) => {
    opened.push(url);
    if (url.includes("/desktop/connect"))
      await fetch(url, { redirect: "follow" });
  };
  require("../app/main");
  await app.whenReady();

  const find = async (file) => {
    for (let i = 0; i < 240; i++) {
      const win = BrowserWindow.getAllWindows().find(
        (w) => w.webContents.getURL().endsWith(file) && w.isVisible(),
      );
      if (win) return win;
      await wait(50);
    }
    throw Error("Window did not appear: " + file);
  };
  const run = (win, code) => win.webContents.executeJavaScript(code);
  const chatCount = () =>
    server.state.requests.filter((r) => r.path.includes("/chat/")).length;
  const until = async (win, code) => {
    for (let i = 0; i < 240; i++) {
      if (await run(win, code)) return;
      await wait(50);
    }
    throw Error(
      "Timeout waiting for " +
        code +
        "\n" +
        (await run(win, "document.body.innerText")),
    );
  };

  // First launch: only the welcome window, no command bar, nothing configured.
  const panel = await find("panel.html");
  await until(
    panel,
    '$("window").dataset.mode==="welcome" && !$("stepSignIn").hidden',
  );
  assert.equal(
    BrowserWindow.getAllWindows().some(
      (w) => w.webContents.getURL().endsWith("bar.html") && w.isVisible(),
    ),
    false,
  );
  assert.equal(
    await run(panel, 'viato.invoke("settings").then((s)=>s.signedIn)'),
    false,
  );
  assert.equal(
    server.state.requests.length,
    0,
    "nothing is sent before sign-in",
  );
  console.log("Welcome shown");

  // Sign in through the browser hand-off.
  await run(panel, '$("signIn").click()');
  await until(panel, '!$("stepPermissions").hidden');
  assert.match(await run(panel, '$("permTitle").textContent'), /Ada/);
  const connect = new URL(
    opened.find((url) => url.includes("/desktop/connect")),
  );
  assert.equal(connect.origin, process.env.VIATO_ORIGIN);
  const saved = JSON.parse(
    fs.readFileSync(path.join(dir, "preferences.json"), "utf8"),
  );
  assert.ok(
    saved.secret && !JSON.stringify(saved).includes("vsd."),
    "the key is stored encrypted",
  );
  console.log("Signed in");

  // Permissions, then finish setup by typing.
  await run(panel, '$("permNext").click()');
  await until(panel, '!$("stepReady").hidden');
  await run(panel, '$("startText").click()');
  const bar = await find("bar.html");
  await until(
    bar,
    '$("agent").textContent==="Ada" && $("tokens").textContent.includes("12,480")',
  );
  assert.equal(panel.isVisible(), false);
  console.log("Bar ready");

  // A built-in command runs here and never reaches Viato.
  const before = server.state.requests.length;
  const overlay = BrowserWindow.getAllWindows().find((w) =>
    w.webContents.getURL().endsWith("overlay.html"),
  );
  await run(bar, 'input.value="label Hello"; $("command").requestSubmit()');
  await until(
    overlay,
    'document.querySelector(".label")?.textContent==="Hello"',
  );
  assert.equal(
    server.state.requests.slice(before).filter((r) => r.path.includes("/chat/"))
      .length,
    0,
  );
  console.log("Local command stayed local");

  // Right after setup the app's own window was in front. A command must still
  // hand the keyboard back instead of reading that as the person taking over.
  let allowed = true;
  if (process.platform === "darwin") {
    allowed =
      require("electron").systemPreferences.isTrustedAccessibilityClient(false);
    // The check that input only reaches the window in the screenshot. A second
    // look at the same window has to give the same answer.
    const { execFileSync } = require("node:child_process");
    const front = () => require("../app/native").front();
    const letters = ["one", "two"].map((name) => {
      const file = path.join(dir, name + ".txt");
      fs.writeFileSync(file, name);
      return file;
    });
    const look = async (file) => {
      execFileSync("/usr/bin/open", ["-a", "TextEdit", file]);
      await wait(3000);
      // A busy app may take a few tries, as it would in frontWindow().
      for (let i = 1; i <= 20; i++) {
        const seen = front();
        if (allowed ? /:\d+$/.test(seen) : seen) {
          if (i > 1) console.log("Answered on try", i);
          return seen;
        }
        console.log("Not yet:", seen, require("../app/native").frontError);
        await wait(500);
      }
      return "";
    };
    const first = await look(letters[0]);
    assert.match(first, allowed ? /^\d+:\d+$/ : /^\d+:-$/);
    assert.equal(front(), first);
    if (allowed) {
      const second = await look(letters[1]);
      console.log("Two windows of one app:", first, second);
      assert.match(second, /^\d+:\d+$/);
      assert.equal(second.split(":")[0], first.split(":")[0]);
      assert.notEqual(second, first);
    }
    console.log("The window in front is known; Accessibility", allowed);
  }
  if (process.platform !== "linux") {
    const { app: electronApp } = require("electron");
    await run(bar, "input.focus()");
    bar.focus();
    await wait(300);
    const focused = () =>
      BrowserWindow.getAllWindows()
        .filter((w) => w.isFocused())
        .map((w) => w.webContents.getURL().split("/").at(-1));
    console.log("Before the command: focused", focused());
    await run(bar, 'input.value="scroll down"; $("command").requestSubmit()');
    await wait(1500);
    const said = await run(bar, '$("answer").textContent');
    console.log("After the command: focused", focused(), "| said:", said);
    if (allowed) assert.equal(said, "Done");
    else assert.match(said, /Allow Accessibility/);
    assert.equal(bar.isFocused(), false);
    console.log("A command after setup was not mistaken for taking over");
  }

  // Requests to the agent need a screenshot. Hosted Mac and Windows runners
  // have no screen-recording grant, so that part runs where a display is ours.
  if (process.platform === "linux" || process.env.SMOKE_SCREEN) {
    // A real request: screenshot out, an on-screen label back, then the answer.
    await run(
      bar,
      'input.value="Point to the save button"; $("command").requestSubmit()',
    );
    await until(
      overlay,
      '[...document.querySelectorAll(".label")].some((el)=>el.textContent==="Right here")',
    );
    await until(bar, '$("answer").textContent==="I pointed to it for you."');
    const steps = server.state.requests.filter(
      (r) => r.path === "/api/desktop/chat/completions",
    );
    assert.equal(steps.length, 2);
    const first = JSON.parse(steps[0].body);
    assert.ok(steps.every((r) => /^vsd\./.test(r.key)));
    assert.match(
      first.messages.at(-1).content[0].text,
      /Point to the save button\nScreenshot: \d+ by \d+ pixels\./,
    );
    assert.match(
      first.messages.at(-1).content[1].image_url.url,
      /^data:image\/jpeg;base64,/,
    );
    assert.equal(JSON.parse(steps[1].body).task, first.task);
    console.log("Super Agent request completed");

    // Voice, as the microphone delivers it: 20 ms blocks at their real pace. A
    // second of speech, then quiet, has to come back as a request and an answer.
    {
      const { systemPreferences } = require("electron");
      const status =
        systemPreferences.getMediaAccessStatus?.bind(systemPreferences);
      if (status)
        systemPreferences.getMediaAccessStatus = (kind) =>
          kind === "microphone" ? "granted" : status(kind);
      const speak = (level, blocks) =>
        run(
          bar,
          `(async () => {
            for (let n = 0; n < ${blocks}; n++) {
              const block = new Int16Array(320).fill(${level});
              // Speech is never one even tone.
              if (${level} && n % 7 === 6) block.fill(300);
              viato.send("audio", block.buffer);
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
          })()`,
        );
      const heard = () =>
        server.state.requests.filter((r) => r.path.endsWith("/transcribe"))
          .length;
      const asked = chatCount();
      server.state.heard = "What is on the screen?";
      server.state.script.push("A desktop.");
      // Started from the bar, with the bar in front, as a click on the
      // microphone leaves it.
      bar.show();
      bar.focus();
      await wait(300);
      await run(bar, 'viato.invoke("voice").then(() => 0)');
      await wait(400);
      await speak(0, 25);
      await speak(8000, 50);
      await speak(0, 60);
      for (let i = 0; i < 100 && chatCount() === asked; i++) await wait(100);
      const said = await run(bar, '$("answer").textContent');
      console.log(
        "Voice: transcriptions",
        heard(),
        "| requests to the agent",
        chatCount() - asked,
        "| bar says:",
        JSON.stringify(said),
      );
      assert.equal(
        chatCount() - asked,
        1,
        "a spoken request reaches the agent",
      );
      await until(bar, '$("answer").textContent==="A desktop."');
      // And again, without starting over: listening goes on.
      server.state.heard = "And now?";
      server.state.script.push("Still a desktop.");
      await speak(0, 60);
      await speak(8000, 40);
      await speak(0, 60);
      await until(bar, '$("answer").textContent==="Still a desktop."');
      await run(bar, 'viato.send("stop")');
      await wait(300);
      // The voice check: how loud it was and what was made of it, and nothing
      // of what was said.
      assert.ok((await run(panel, 'viato.invoke("voiceCheck")')) > 3);
      const check = await require("electron").clipboard.readText();
      assert.match(check, /voice check/);
      assert.match(
        check,
        /\d+s sound noticed\n[\d.]+s sent\n[\d.]+s read: words/,
      );
      assert.ok(!check.includes("screen") && !check.includes("And now"));
      console.log("Spoken requests were heard and answered");
    }

    // "Go faster" is handled here and switches later requests to Fast mode.
    await run(bar, 'input.value="go faster"; $("command").requestSubmit()');
    await until(
      bar,
      '$("answer").textContent.includes("Fast mode is on") && !$("fast").hidden',
    );
    server.state.script.push("Quick answer.");
    await run(bar, 'input.value="What is this?"; $("command").requestSubmit()');
    await until(bar, '$("answer").textContent==="Quick answer."');
    assert.equal(
      JSON.parse(
        server.state.requests.findLast((r) => r.path.includes("/chat/")).body,
      ).fast,
      true,
    );
    await run(bar, 'input.value="normal speed"; $("command").requestSubmit()');
    await until(bar, '$("fast").hidden');
    console.log("Fast mode switched by command");
    // The system refuses a picture: say what to do, and lead to the page for it.
    const { desktopCapturer } = require("electron");
    const { getSources } = desktopCapturer;
    const before = server.state.requests.length;
    desktopCapturer.getSources = async () => {
      throw Error("Failed to get sources.");
    };
    await run(bar, 'input.value="What is this?"; $("command").requestSubmit()');
    await until(bar, '!$("action").hidden');
    assert.equal(
      await run(bar, '$("answer").textContent'),
      require("../app/permissions").screenProblem(process.platform, 0),
    );
    assert.equal(await run(bar, '$("action").textContent'), "Check access");
    assert.equal(
      server.state.requests
        .slice(before)
        .filter((r) => r.path.includes("completions")).length,
      0,
    );
    desktopCapturer.getSources = getSources;
    await run(bar, '$("dismiss").click()');
    console.log("A refused screen says what to do");
    // The screen does not open the first time: it is tried again by itself.
    let hung = 0;
    const listings = [];
    desktopCapturer.getSources = (options) => {
      listings.push(JSON.stringify(options));
      return hung++ ? getSources(options) : new Promise(() => {});
    };
    server.state.script.push("Second try.");
    await run(bar, 'input.value="What is this?"; $("command").requestSubmit()');
    await until(bar, '$("answer").textContent==="Second try."');
    desktopCapturer.getSources = getSources;
    assert.equal(hung, 2);
    assert.notEqual(listings[0], listings[1]);
    console.log("A screen that did not open was opened again");

    // Moving the mouse while the agent is only thinking is not taking over.
    // Coming back to the bar is.
    if (process.platform === "linux") {
      server.state.delay = 1500;
      server.state.script.push("Still here.");
      await run(
        bar,
        'input.value="Think about it"; $("command").requestSubmit()',
      );
      await wait(700);
      for (const x of [300, 500, 700]) {
        require("node:child_process").execFileSync("xdotool", [
          "mousemove",
          String(x),
          "600",
        ]);
        await wait(120);
      }
      await until(
        bar,
        '/Still here|took control/.test($("answer").textContent)',
      );
      assert.equal(await run(bar, '$("answer").textContent'), "Still here.");
      server.state.delay = 0;
      console.log("Moving the mouse while it thinks is fine");
      server.state.delay = 1500;
      server.state.script.push("Too late.");
      await run(bar, 'input.value="Think again"; $("command").requestSubmit()');
      await wait(700);
      bar.show();
      bar.focus();
      await until(bar, '$("answer").textContent==="Paused"');
      await wait(1500);
      assert.equal(await run(bar, '$("answer").textContent'), "Paused");
      server.state.delay = 0;
      server.state.script.length = 0;
      console.log("Coming back to the bar pauses it");
    }

    // Nothing stands between a request and the work: the whole batch runs, also
    // when the agent says something along the way or types several lines.
    const chats = () =>
      server.state.requests.filter((r) => r.path.includes("/chat/")).length;
    let count = chats();
    sentKeys.length = 0;
    server.state.script.push(
      {
        say: "I’ll fill this in now.",
        steps: [
          { action: "press", text: "tab" },
          { action: "type", text: "First line\nSecond line" },
          { action: "press", text: "enter" },
        ],
      },
      "Filled in.",
    );
    const timed = Date.now();
    await run(bar, 'input.value="Fill it in"; $("command").requestSubmit()');
    await until(
      bar,
      '!$("approve").hidden || $("answer").textContent.endsWith("Filled in.")',
    );
    assert.equal(await run(bar, '$("approve").hidden'), true);
    assert.equal(chats() - count, 2);
    if (process.platform === "linux")
      assert.deepEqual(
        sentKeys.map((keys) => keys.replace(/ --\S+( -$)?/g, "")),
        ["key Tab", "type 0", "key shift+Return", "type 0", "key Return"],
      );
    console.log(
      "The work was done without asking, three steps and the look after in",
      Date.now() - timed,
      "ms",
    );
    // A question is the exception: what came with it waits for the answer.
    count = chats();
    sentKeys.length = 0;
    server.state.script.push({
      say: "This sends it to Sam. Shall I?",
      steps: [{ action: "press", text: "enter" }],
    });
    await run(bar, 'input.value="Send it"; $("command").requestSubmit()');
    await until(bar, '$("answer").textContent.includes("Shall I?")');
    assert.equal(chats() - count, 1);
    assert.deepEqual(sentKeys, []);
    console.log("A question waited for the answer");
    // Taking over in the middle of a batch stops what is left of it.
    if (process.platform === "linux") {
      const pointer = (x) =>
        require("node:child_process").execFileSync("xdotool", [
          "mousemove",
          String(x),
          "500",
        ]);
      pointer(300);
      server.state.script.push({
        steps: [
          ...Array(4).fill({ action: "wait" }),
          { action: "press", text: "enter" },
        ],
      });
      await run(
        bar,
        'input.value="Wait, then go"; $("command").requestSubmit()',
      );
      await until(bar, '/wait/.test($("answer").textContent)');
      await wait(300);
      pointer(600);
      await wait(60);
      pointer(300); // back again: it was still the person's hand
      await until(bar, '$("answer").textContent.includes("took control")');
      await wait(1700);
      assert.deepEqual(sentKeys, []);
      console.log("Taking over stopped the rest of the batch");
      // Another window came up while it was thinking: look again, do not act.
      front = "41";
      server.state.delay = 600;
      server.state.script.push(
        { steps: [{ action: "press", text: "enter" }] },
        "Looked again.",
      );
      count = chats();
      await run(bar, 'input.value="Go on"; $("command").requestSubmit()');
      for (let i = 0; chats() === count && i < 100; i++) await wait(50);
      front = "42";
      await until(bar, '$("answer").textContent==="Looked again."');
      assert.deepEqual(sentKeys, []);
      front = "";
      server.state.delay = 0;
      console.log("A window that came to the front was looked at first");
    }
    const askFirst = (on) =>
      run(
        panel,
        `viato.invoke("save", { account: prefs.account, confirm: ${on} })`,
      );
    await askFirst(true);

    // With “Ask before it acts” on, nothing happens until
    // the person says yes. Saying no ends the request with nothing changed.
    const asked = server.state.requests.length;
    server.state.script.push({
      say: "I’ll send this email now.",
      steps: [{ action: "press", text: "tab" }],
    });
    await run(bar, 'input.value="Send it"; $("command").requestSubmit()');
    await until(
      bar,
      '!$("approve").hidden && $("approveSaid").textContent.includes("send this email")',
    );
    assert.equal(await run(bar, '$("approveSteps").textContent'), "press tab");
    await run(bar, '$("approveNo").click()');
    await until(
      bar,
      '$("approve").hidden && $("answer").textContent.includes("were not run")',
    );
    assert.equal(
      server.state.requests
        .slice(asked)
        .filter((r) => r.path.includes("/chat/")).length,
      1,
    );
    console.log("Approval was asked and declined");

    // Text with line breaks is shown whole, even without a word of
    // explanation. The warning has to be in sight, and
    // all of the text has to have been, before it can be approved.
    const visible = (id) =>
      `(()=>{const r=$("${id}").getBoundingClientRect();` +
      `const at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);` +
      `return r.height>0&&r.top>=0&&r.bottom<=innerHeight&&$("${id}").contains(at)})()`;
    server.state.script.push({
      say: Array(12).fill("Here is why I am doing this.").join("\n"),
      steps: [
        {
          action: "type",
          text: Array(12).fill("A line of the letter.").join("\n"),
        },
      ],
    });
    await run(bar, 'input.value="Draft a reply"; $("command").requestSubmit()');
    await until(
      bar,
      `!$("approve").hidden && ${visible("stop")} && ${visible("approveWarning")} && ${visible("approveYes")} && ${visible("approveNo")}`,
    );
    assert.equal(await run(bar, '$("approveYes").disabled'), true);
    // Jumping to the end is not reading.
    for (const id of ["approveSaid", "approveSteps"])
      await run(bar, `$("${id}").scrollTop = 1e6`);
    await wait(200);
    assert.equal(await run(bar, '$("approveYes").disabled'), true);
    for (const id of ["approveSaid", "approveSteps"])
      for (let at = 0; at <= 600; at += 60) {
        await run(bar, `$("${id}").scrollTop = ${at}`);
        await wait(40);
      }
    await until(bar, '!$("approveYes").disabled');
    if (process.env.SMOKE_SHOT)
      fs.writeFileSync(
        process.env.SMOKE_SHOT,
        (await bar.webContents.capturePage()).toPNG(),
      );
    await run(bar, '$("approveNo").click()');
    await until(bar, '$("approve").hidden');
    // The same without a word from the agent, and for a built-in command,
    // which still stays on this computer.
    const asks = `!$("approve").hidden && !$("approveWarning").hidden`;
    server.state.script.push({
      steps: [{ action: "press", text: "shift+enter" }],
    });
    await run(bar, 'input.value="New line"; $("command").requestSubmit()');
    await until(bar, asks + ' && $("approveSaid").textContent===""');
    await run(bar, '$("approveNo").click()');
    await until(bar, '$("approve").hidden');
    // A draft in pieces is refused before its first line is typed. Sent again
    // as one text, it is shown whole.
    server.state.script.push(
      {
        steps: [
          { action: "type", text: "First line" },
          { action: "press", text: "shift+enter" },
          { action: "type", text: "Second line" },
        ],
      },
      // Trying again in pieces is shown first as well, down to a plain Enter.
      { steps: [{ action: "press", text: "enter" }] },
    );
    sentKeys.length = 0;
    await run(bar, 'input.value="Two lines"; $("command").requestSubmit()');
    await until(
      bar,
      asks +
        ' && $("approveSteps").textContent==="press enter" && $("approveWarning").textContent.includes("part of a longer text")',
    );
    const refusal = JSON.parse(
      server.state.requests.findLast((r) => r.path.includes("/chat/")).body,
    ).messages.findLast((m) => m.role === "tool");
    assert.match(refusal.content, /came in pieces/);
    await run(bar, '$("approveNo").click()');
    await until(bar, '$("approve").hidden');
    server.state.script.push({
      steps: [{ action: "type", text: "First line\nSecond line" }],
    });
    await run(bar, 'input.value="Two lines"; $("command").requestSubmit()');
    await until(
      bar,
      asks +
        ' && /First line\\nSecond line/.test($("approveSteps").textContent)',
    );
    await run(bar, '$("approveNo").click()');
    await until(bar, '$("approve").hidden');
    const sent = server.state.requests.length;
    await run(
      bar,
      'input.value="type Hold\\u2028Review"; $("command").requestSubmit()',
    );
    await until(bar, asks);
    await run(bar, '$("approveNo").click()');
    await until(bar, '$("approve").hidden');
    assert.equal(server.state.requests.length, sent);
    // Put off until after a click, a text with line breaks is remembered too.
    server.state.script.push({
      steps: [
        { action: "click", x: 20, y: 20 },
        { action: "type", text: "Hi Sam,\nHere are the edits." },
      ],
    });
    await run(bar, 'input.value="Write to Sam"; $("command").requestSubmit()');
    await until(
      bar,
      '!$("approve").hidden && $("approveSteps").textContent==="click" && $("approveWarning").textContent.includes("part of a longer text")',
    );
    await run(bar, '$("approveNo").click()');
    await until(bar, '$("approve").hidden');
    assert.deepEqual(sentKeys, [], "nothing was typed before a yes");
    console.log("Text with line breaks was shown first, all of it");

    // Saying yes runs the step and the request carries on.
    server.state.script.push(
      {
        say: "I’ll move to the next field.",
        steps: [{ action: "press", text: "tab" }],
      },
      "Moved on.",
    );
    await run(bar, 'input.value="Next field"; $("command").requestSubmit()');
    await until(bar, '!$("approve").hidden');
    await run(bar, '$("approveYes").click()');
    await until(
      bar,
      '$("approve").hidden && $("answer").textContent==="Moved on."',
    );
    if (process.platform === "linux")
      assert.ok(
        sentKeys.some((sent) => sent.startsWith("key ")),
        "an approved key press is recorded",
      );
    console.log("Approval was given and the step ran");
    await askFirst(false);

    // Out of tokens: a clear message and a button to fix it.
    server.state.status = 402;
    await run(
      bar,
      'input.value="What is on my screen?"; $("command").requestSubmit()',
    );
    await until(
      bar,
      '$("answer").textContent.includes("out of tokens") && !$("action").hidden',
    );
    assert.equal(
      await run(bar, '$("action").textContent.trim()'),
      "Add tokens",
    );
    await run(bar, '$("action").click()');
    await wait(200);
    assert.ok(opened.some((url) => url.endsWith("/settings?tab=billing")));
    server.state.status = 200;

    // The agent was deleted in Viato: the bar gives way to the screen that
    // says how to get it back, and comes back once there is one again.
    server.state.status = 403;
    server.state.code = "no_agent";
    server.state.agent = null;
    await run(bar, 'input.value="What is this?"; $("command").requestSubmit()');
    await until(panel, '!$("stepAgent").hidden');
    assert.equal(bar.isVisible(), false);
    server.state.status = 200;
    server.state.agent = "Ada";
    // A check that the window started by itself may still be under way.
    await until(panel, '!$("recheckAgent").disabled');
    await run(panel, '$("recheckAgent").click()');
    await until(panel, '$("window").dataset.mode==="settings"');
    await run(panel, 'viato.send("closePanel")');
    await find("bar.html");
    console.log("Recovered from a missing agent");
  }

  // Settings, then sign out: the key is revoked and setup starts over.
  await run(bar, '$("gear").click()');
  const settings = await find("panel.html");
  await until(
    settings,
    '$("window").dataset.mode==="settings" && $("agentName").textContent==="Ada"',
  );
  await run(
    settings,
    "document.querySelector('[data-page=\"preferences\"]').click()",
  );
  await until(settings, '$("language").options.length>150');
  // A save that fails is shown as it really is, and never comes back later.
  const file = path.join(dir, "preferences.json");
  const keep = fs.writeFileSync;
  fs.writeFileSync = () => {
    throw Error("disk full");
  };
  await run(settings, '$("fast").click()');
  await until(
    settings,
    '$("saved").textContent.includes("Not saved") && !$("fast").checked && !dirty.size',
  );
  // The failure is visible from any page, and closing shows it once more
  // before the window goes.
  await run(
    settings,
    "document.querySelector('[data-page=\"permissions\"]').click(); close()",
  );
  await wait(300);
  assert.equal(settings.isVisible(), true);
  assert.equal(
    await run(
      settings,
      '$("saved").offsetParent !== null && !$("fast").checked',
    ),
    true,
  );
  fs.writeFileSync = keep;
  // Once that same setting saves, the warning is gone.
  await run(settings, '$("fast").click()');
  await until(settings, '$("saved").textContent === "Saved" && !unseen.size');
  await run(settings, '$("fast").click()');
  await until(settings, "!dirty.size && !saveTimer");
  // Closing the window from the system saves what was just changed first.
  await run(settings, '$("slow").click()');
  settings.close();
  for (let i = 0; i < 40 && settings.isVisible(); i++) await wait(50);
  if (settings.isVisible()) settings.close();
  for (let i = 0; i < 40 && settings.isVisible(); i++) await wait(50);
  assert.equal(settings.isDestroyed(), false);
  assert.equal(settings.isVisible(), false);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).slow, true);
  await run(bar, '$("gear").click()');
  await find("panel.html");
  await run(settings, '$("slow").click()');
  await until(settings, "!dirty.size && !saveTimer");
  assert.ok(!JSON.parse(fs.readFileSync(file, "utf8")).fast);

  // An account update that lands while a choice is being saved never undoes it.
  await run(
    settings,
    '$("confirm").click(); viato.invoke("account"); $("slow").click()',
  );
  await until(
    settings,
    'viato.invoke("settings").then((s)=>s.confirm && s.slow && $("confirm").checked && !dirty.size)',
  );
  await run(
    settings,
    '$("pointerMode").value="controller"; $("pointerMode").onchange()',
  );
  await until(
    settings,
    'viato.invoke("settings").then((s)=>s.pointerMode==="controller")',
  );
  await run(
    settings,
    'document.querySelector(\'[data-page="account"]\').click(); $("signOut").click()',
  );
  await until(
    settings,
    '$("window").dataset.mode==="welcome" && !$("stepSignIn").hidden',
  );
  assert.equal(server.state.keys.size, 0, "the device key was revoked");
  // Asking before acting protects this computer, whoever signs in next.
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, "preferences.json"), "utf8"))
      .confirm,
    true,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, "preferences.json"), "utf8"))
      .secret,
    undefined,
  );
  assert.equal(bar.isVisible(), false);
  console.log("Signed out");

  server.close();
  app.exit(0);
})().catch((e) => {
  console.error(e);
  app.exit(1);
});
