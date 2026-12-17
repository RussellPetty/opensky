const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { SuperAgent, failure, keyHeader } = require("../app/super-agent");
const {
  fromPixels,
  requireTargets,
  jpegSize,
  validate,
} = require("../app/commands");
const { viatoOrigin, page } = require("../app/origin");

// The smallest JPEG header that carries a size: 1440 by 900.
const frame =
  "data:image/jpeg;base64," +
  Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b,
    0x08, 0x03, 0x84, 0x05, 0xa0, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
  ]).toString("base64");
const answer = (content) =>
  Response.json({ choices: [{ message: { role: "assistant", content } }] });
const act = (steps, id = "call_1") =>
  Response.json({
    choices: [
      {
        message: {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id,
              type: "function",
              function: {
                name: "desktop",
                arguments: JSON.stringify({ steps }),
              },
            },
          ],
        },
      },
    ],
  });
function setup(replies, overrides = {}) {
  const events = [];
  const calls = [];
  const client = new SuperAgent(
    "vsd.key",
    {
      origin: "https://viato.test",
      preferences: "Reply in English.",
      arm() {},
      cancel() {},
      status: (s) => events.push(["status", s]),
      done: (s) => events.push(["done", s]),
      error: (message, action) => events.push(["error", message, action]),
      frame: async () => frame,
      act: async (steps) => {
        events.push(["act", steps]);
        return "";
      },
      ...overrides,
    },
    async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      const next = replies.shift();
      return typeof next === "function" ? next() : next;
    },
  );
  return { client, events, calls };
}

test("every request goes to Viato with the device key, never to another service", async () => {
  const { client, calls, events } = setup([answer("It’s 3 pm.")]);
  await client.ask("What time is it?");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://viato.test/api/desktop/chat/completions");
  assert.equal(calls[0].init.headers[keyHeader], "vsd.key");
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(calls[0].body.model, undefined);
  assert.deepEqual(events.at(-1), ["done", "It’s 3 pm."]);
});

test("the app ships no other model provider", () => {
  const dir = join(__dirname, "../app");
  const banned =
    /openai|chatgpt|codex|gemini|openrouter|ollama|anthropic|vercel|minicpm|googleapis|api_key/i;
  for (const file of readdirSync(dir)) {
    if (!/\.(js|html|css)$/.test(file)) continue;
    assert.doesNotMatch(readFileSync(join(dir, file), "utf8"), banned, file);
  }
  const { dependencies } = require("../package.json");
  assert.deepEqual(Object.keys(dependencies).sort(), [
    "electron-updater",
    "koffi",
  ]);
});

test("the agent is asked for screenshot pixels and its clicks are converted", async () => {
  const { client, calls, events } = setup([
    act([{ action: "click", x: 1080, y: 450 }]),
    answer("Done."),
  ]);
  await client.ask("Click Add tokens");
  const first = calls[0].body;
  // Viato owns the instructions and the tool. The app sends neither.
  assert.equal(first.tools, undefined);
  assert.ok(first.messages.every((m) => m.role !== "system"));
  assert.ok(["macOS", "Windows", "Linux"].includes(first.platform));
  assert.equal(first.preferences, "Reply in English.");
  assert.equal(first.fast, false);
  assert.match(
    first.messages.at(-1).content[0].text,
    /Screenshot: 1440 by 900 pixels\./,
  );
  assert.deepEqual(events.find((e) => e[0] === "act")[1], [
    { action: "click", x: 750, y: 500 },
  ]);
  // The follow-up carries the tool result and only the newest screenshot.
  const second = calls[1].body;
  assert.equal(second.task, first.task);
  assert.deepEqual([first.step, second.step], [0, 1]);
  assert.equal(second.messages.filter((m) => m.role === "tool").length, 1);
  const images = second.messages
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((p) => p.type === "image_url");
  assert.equal(images.length, 1);
});

test("pixel positions scale to the app's own range and never move to an edge", () => {
  const size = { width: 1440, height: 900 };
  assert.deepEqual(
    fromPixels([{ action: "box", x: 720, y: 450, w: 144, h: 90 }], size),
    [{ action: "box", x: 500, y: 500, w: 100, h: 100 }],
  );
  // A target outside the screenshot is refused, not clicked at the border.
  for (const step of [
    { action: "click", x: 99999, y: 5 },
    { action: "click", x: 5, y: -1 },
    { action: "click", x: 5 },
    { action: "box", x: 1400, y: 10, w: 100, h: 10 },
    { action: "box", x: 10, y: 10, w: 0, h: 10 },
    { action: "click", x: NaN, y: 5 },
  ])
    assert.throws(
      () => fromPixels([step], size),
      /Invalid/,
      JSON.stringify(step),
    );
  // A region flush with the edge is still valid after scaling.
  validate(fromPixels([{ action: "box", x: 4, y: 0, w: 1436, h: 900 }], size));
  // A click has to land on a pixel; the far edge itself is outside.
  assert.throws(
    () => fromPixels([{ action: "click", x: 1440, y: 900 }], size),
    /Invalid position/,
  );
  validate(fromPixels([{ action: "click", x: 1439, y: 899 }], size));
  // Numbers only: nothing is coerced into a size or a position.
  assert.throws(
    () => fromPixels([{ action: "box", x: 1, y: 1, w: true, h: true }], size),
    /Invalid region/,
  );
  assert.throws(
    () => fromPixels([{ action: "click", x: "5", y: 5 }], size),
    /Invalid position/,
  );
  assert.throws(() => fromPixels(null, size), /Unsupported/);
  assert.throws(() => requireTargets({ steps: [] }), /Unsupported/);
  assert.deepEqual(fromPixels([{ action: "type", text: "hi" }], size), [
    { action: "type", text: "hi" },
  ]);
  // The agent has to say where it clicks. Only a typed "click" may omit it.
  assert.throws(
    () => requireTargets([{ action: "click" }]),
    /Invalid position/,
  );
  requireTargets([
    { action: "click", x: 1, y: 1 },
    { action: "type", text: "a" },
  ]);
  assert.deepEqual(jpegSize(frame), size);
  assert.equal(jpegSize("data:image/png;base64,AAAA"), null);
  assert.equal(jpegSize("data:image/jpeg;base64,AAAA"), null);
  // Not a JPEG at all, even with a frame header inside.
  const body = Buffer.from(frame.split(",")[1], "base64");
  body[1] = 0x00;
  assert.equal(
    jpegSize("data:image/jpeg;base64," + body.toString("base64")),
    null,
  );
});

test("shortcuts are checked before any step of a batch runs", () => {
  for (const text of [
    "primary+l",
    "enter",
    "ctrl+shift+tab",
    "escape",
    "primary+.",
  ])
    validate([{ action: "press", text }]);
  for (const text of [
    "rm -rf /",
    "enter enter",
    "a+b+c+d+e+f+g",
    "f5",
    "cmd+q",
  ])
    assert.throws(
      () => validate([{ action: "click" }, { action: "press", text }]),
      /Unsupported shortcut/,
    );
});

test("a reply is checked as a whole before anything runs", async () => {
  for (const call of [
    {
      id: 7,
      type: "function",
      function: { name: "desktop", arguments: '{"steps":[{"action":"wait"}]}' },
    },
    {
      id: "c",
      type: "other",
      function: { name: "desktop", arguments: '{"steps":[{"action":"wait"}]}' },
    },
    {
      id: "c",
      type: "function",
      function: { name: "desktop", arguments: { steps: [] } },
    },
    {
      id: "c",
      type: "function",
      function: { name: "desktop", arguments: "not json" },
    },
    {
      id: "c",
      type: "function",
      function: {
        name: "desktop",
        arguments: '{"steps":[{"action":"click"}]}',
      },
    },
  ]) {
    const reply = Response.json({
      choices: [{ message: { content: "", tool_calls: [call] } }],
    });
    const { client, events } = setup([reply], { act: assert.fail });
    await client.ask("do it");
    assert.equal(events.at(-1)[0], "error", JSON.stringify(call));
  }
});

test("when the agent explains itself while acting, its words go to the approval step", async () => {
  const reply = Response.json({
    choices: [
      {
        message: {
          content: "I’ll send the email now.",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "desktop",
                arguments: '{"steps":[{"action":"click","x":10,"y":10}]}',
              },
            },
          ],
        },
      },
    ],
  });
  const seen = [];
  const { client } = setup([reply, answer("Sent.")], {
    act: async (steps, localOnly, said) => {
      seen.push([localOnly, said]);
      return "";
    },
  });
  await client.ask("send it");
  assert.deepEqual(seen, [[false, "I’ll send the email now."]]);
});

test("speed changes are the person's: faster, and back again", () => {
  const { local } = require("../app/commands");
  for (const text of [
    "faster",
    "Go faster.",
    "Hey Viato, go faster",
    "fast mode",
    "speed up",
  ])
    assert.deepEqual(local(text), { action: "speed", text: "fast" }, text);
  for (const text of ["normal speed", "slow down", "turn off fast mode"])
    assert.deepEqual(local(text), { action: "speed", text: "standard" }, text);
  assert.equal(local("go faster and click it"), undefined);
  // Loose phrases are requests for the agent, not a change in what it costs.
  for (const text of ["move faster", "work quicker", "be faster"])
    assert.equal(local(text), undefined, text);
  assert.deepEqual(local("type faster"), { action: "type", text: "faster" });
});

test("fast mode is sent with the request when the person turned it on", async () => {
  const { client, calls } = setup([answer("ok")], { fast: () => true });
  await client.ask("hello");
  assert.equal(calls[0].body.fast, true);
});

// A client that hears 20 ms blocks, with transcription under the test's control.
function talk(replies = [], overrides = {}) {
  const log = { heard: [], events: [], chats: [] };
  const client = new SuperAgent(
    "vsd.key",
    {
      origin: "https://viato.test",
      arm() {},
      cancel() {},
      status() {},
      done: (message) => log.events.push(["done", message]),
      error: (message) => log.events.push(["error", message]),
      paused: (message) => log.events.push(["paused", message]),
      frame: async () => frame,
      act: async (steps, local) => {
        log.events.push([local ? "local" : "agent", steps[0].action]);
        client.begun();
        return "Done";
      },
      ...overrides,
    },
    async (url, init) => {
      if (url.endsWith("/transcribe")) {
        const audio = init.body.get("audio");
        const blocks = (audio.size - 44) / 640;
        return new Promise((resolve, reject) => {
          log.heard.push({
            blocks,
            say: (text) => resolve(Response.json({ text })),
          });
          init.signal.addEventListener("abort", () => reject(Error("aborted")));
        });
      }
      log.chats.push(JSON.parse(init.body));
      const reply = replies.shift();
      if (reply) return reply;
      return new Promise((_, reject) =>
        init.signal.addEventListener("abort", () => reject(Error("aborted"))),
      );
    },
  );
  const say = (level, count) => {
    for (let n = 0; n < count; n++) {
      const data = Buffer.alloc(640);
      // A voice is never one even tone: it rises and falls all the time.
      const now = level && n % 5 === 4 ? level / 5 : level;
      for (let i = 0; i < data.length; i += 2) data.writeInt16LE(now, i);
      client.audio(data);
    }
  };
  return {
    client,
    log,
    loud: (count) => say(8000, count),
    quiet: (count) => say(0, count),
    tick: () => new Promise((resolve) => setTimeout(resolve, 20)),
  };
}

test("speech is uploaded when the person pauses, never before", async () => {
  const { log, loud, quiet, tick } = talk();
  loud(10);
  quiet(10); // between words
  loud(10);
  await tick();
  assert.equal(log.heard.length, 0);
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 1);
});

test("what is said after a breath is added to the request", async () => {
  const { log, loud, quiet, tick } = talk([answer("ok")]);
  loud(20);
  quiet(20);
  await tick();
  loud(20);
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 2);
  assert.ok(log.heard[1].blocks >= log.heard[0].blocks + 35);
  log.heard[0].say("Press Enter"); // too late, it was called off
  log.heard[1].say("Press Enter. No, stop.");
  await tick();
  assert.equal(log.chats.length, 1);
  assert.match(
    log.chats[0].messages.at(-1).content[0].text,
    /^Press Enter\. No, stop\.\n/,
  );
  assert.deepEqual(log.events, [["done", "ok"]]);
});

test("a request that was added to is never run as a shortcut", async () => {
  const { log, loud, quiet, tick } = talk([answer("ok")]);
  loud(6); // a cough
  quiet(20);
  loud(20);
  quiet(20);
  await tick();
  log.heard.at(-1).say("Scroll down.");
  await tick();
  assert.equal(log.chats.length, 1);
  assert.deepEqual(log.events, [["done", "ok"]]);
});

test("noise while the agent is thinking does not lose the request", async () => {
  const { log, loud, quiet, tick } = talk([null, answer("ok")]);
  loud(20);
  quiet(20);
  await tick();
  log.heard[0].say("What is this?");
  await tick();
  assert.equal(log.chats.length, 1); // still thinking
  loud(6);
  quiet(20);
  await tick();
  log.heard[1].say("What is this?");
  await tick();
  assert.equal(log.chats.length, 2);
  assert.deepEqual(log.events, [["done", "ok"]]);
});

test("once something was done, speaking starts a new request", async () => {
  const { log, loud, quiet, tick } = talk([
    act([{ action: "scroll", dy: 100 }]),
  ]);
  loud(20);
  quiet(20);
  await tick();
  log.heard[0].say("Find the total");
  await tick();
  assert.deepEqual(log.events, [["agent", "scroll"]]);
  loud(20);
  quiet(20);
  await tick();
  assert.ok(log.heard[1].blocks <= log.heard[0].blocks + 40);
});

test("stopping or typing lets go of what was said", async () => {
  const { client, log, loud, quiet, tick } = talk();
  loud(20);
  quiet(20);
  await tick();
  client.interrupt();
  quiet(50);
  loud(20);
  quiet(20);
  await tick();
  assert.ok(log.heard[1].blocks <= log.heard[0].blocks + 40);
});

test("past 30 seconds nothing runs, and the rest is not a new request", async () => {
  const { log, loud, quiet, tick } = talk();
  loud(1600);
  await tick();
  assert.equal(log.heard.length, 0);
  assert.match(log.events[0][1], /longer than 30 seconds/);
  quiet(30);
  loud(20); // "press Enter"
  quiet(40);
  await tick();
  assert.equal(log.heard.length, 0);
  quiet(50);
  loud(20);
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 1);
});

test("typing is watched for while more is being said", async () => {
  let armed = 0;
  const { loud, quiet, tick } = talk([], { arm: () => armed++ });
  loud(20);
  quiet(20);
  await tick();
  const first = armed; // when the words were out, and when they were sent
  assert.ok(first >= 1);
  loud(6);
  assert.ok(armed > first); // before the pause that ends it
});

test("a request whose added part is cut off is refused", async () => {
  const { log, loud, quiet, tick } = talk();
  loud(750);
  quiet(15);
  await tick();
  loud(740);
  for (let i = 0; i < 16; i++) {
    loud(3);
    quiet(1);
  }
  await tick();
  assert.equal(log.heard.length, 1);
  assert.match(log.events[0][1], /longer than 30 seconds/);
});

test("what is left of a sentence does not cancel a typed request", async () => {
  const { client, log, loud, quiet, tick } = talk();
  loud(20);
  client.interrupt(); // the click on Send
  client.interrupt(); // and the request itself
  client.ask("type hello");
  await tick();
  const { turn } = client;
  loud(20); // still the same sentence
  quiet(20);
  assert.equal(turn.signal.aborted, false);
  quiet(50);
  loud(10); // something new
  assert.ok(turn.signal.aborted);
  assert.equal(log.heard.length, 0);
});

test("taking over in the middle of a sentence lets go of all of it", async () => {
  const { client, log, loud, quiet, tick } = talk();
  loud(6); // a cough
  quiet(20);
  await tick();
  loud(20); // "do not"
  client.interrupt(); // a key was pressed
  loud(20); // "press Enter"
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 1);
  quiet(50);
  loud(20);
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 2);
});

test("taking over in a short pause lets go of what follows too", async () => {
  const { client, log, loud, quiet, tick } = talk();
  loud(4); // "don't", as short as it gets
  quiet(25);
  await tick();
  client.interrupt(); // a key was pressed
  loud(20); // "press Enter"
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 1);
  quiet(50);
  loud(20);
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 2);
});

test("taking over while it acts lets go of the rest of the sentence", async () => {
  const takeover = Object.assign(Error("Paused · You took control"), {
    paused: true,
  });
  const { log, loud, quiet, tick } = talk([], {
    act: async () => {
      throw takeover;
    },
  });
  loud(20); // "scroll down"
  quiet(20);
  await tick();
  log.heard[0].say("Scroll down.");
  await tick();
  assert.deepEqual(log.events, [["paused", takeover.message]]);
  loud(20); // "press Enter"
  quiet(20);
  await tick();
  assert.equal(log.heard.length, 1);
});

test("a short noise is no sentence to wait out", async () => {
  const { client, log, loud, quiet, tick } = talk();
  loud(1);
  quiet(3);
  client.interrupt(); // a typed request
  client.ask("type hello");
  await tick();
  const { turn } = client;
  quiet(20);
  loud(10); // "wait, stop"
  assert.ok(turn.signal.aborted);
  assert.equal(log.heard.length, 0);
});

test("a steady hum is not speech, and what stands out from it is", async () => {
  const { client, log, tick } = talk();
  const say = (level, count) => {
    for (let n = 0; n < count; n++) {
      const data = Buffer.alloc(640);
      // A hum that wavers a little, as a fan or a turned-up microphone does.
      const now = level + (n % 2 ? 40 : -40);
      for (let i = 0; i < data.length; i += 2) data.writeInt16LE(now, i);
      client.audio(data);
    }
  };
  say(900, 400); // eight seconds of it
  await tick();
  assert.ok(log.heard.length <= 1); // at most its first moments
  const before = log.heard.length;
  say(900, 100);
  say(8000, 20); // someone speaks over it
  say(900, 20);
  await tick();
  assert.equal(log.heard.length, before + 1);
});

test("what a microphone turns up after someone stops is still quiet", async () => {
  const { client, log, tick } = talk();
  const say = (level, count) => {
    for (let n = 0; n < count; n++) {
      const data = Buffer.alloc(640);
      const now = level + (n % 2 ? 30 : -30);
      for (let i = 0; i < data.length; i += 2) data.writeInt16LE(now, i);
      client.audio(data);
    }
  };
  say(60, 100); // a quiet room
  say(5000, 50); // "open my downloads"
  // The room, brought up by the microphone to a fifth of the voice, and well
  // over what used to count as speech.
  say(1000, 100);
  await tick();
  // It was heard to its end, once, and what follows does not call it off.
  assert.equal(log.heard.length, 1);
  assert.ok(log.heard[0].blocks <= 40 + 50 + 20);
  say(1000, 200);
  await tick();
  assert.equal(log.heard.length, 1);
  // Someone speaking again is still heard.
  say(4000, 30);
  say(1000, 30);
  await tick();
  assert.equal(log.heard.length, 2);
});

// The detector on its own, fed block levels.
function ear(warm = 0) {
  const { Speech } = require("../app/speech");
  const log = { starts: 0, sent: [], refused: 0 };
  const speech = new Speech(
    () => log.starts++,
    (audio) =>
      log.sent.push(
        (Buffer.from(audio.split(",")[1], "base64").length - 44) / 640,
      ),
    () => {},
    16000,
  );
  speech.warm = warm;
  speech.tooLong = () => log.refused++;
  const hear = (levels, times = 1) => {
    for (let n = 0; n < times; n++)
      for (let level of [levels].flat()) {
        // A voice rises and falls; a level on its own stands for one.
        if (!Array.isArray(levels) && level > 380 && times > 1 && n % 5 === 4)
          level /= 5;
        const data = Buffer.alloc(640);
        for (let i = 0; i < data.length; i += 2)
          data.writeInt16LE(i % 4 ? level : -level, i);
        speech.push(data);
      }
  };
  return { speech, log, hear };
}
// A room whose sounds come and go, well above what used to count as speech.
const room = [520, 650, 820, 950, 1010, 1020, 1015, 1000, 860, 690];

test("a request is heard to its end in a room that is never quiet", () => {
  const { log, hear } = ear(25);
  hear(room, 50); // ten seconds of it before a word is said
  assert.deepEqual([log.starts, log.sent.length], [0, 0]);
  hear(3000, 50); // "open my downloads"
  hear(room, 175); // and 35 seconds of the room again
  // Sent once, when the voice stopped, and never called off or called too long.
  assert.equal(log.sent.length, 1);
  assert.ok(log.sent[0] < 50 + 40 + 20);
  assert.deepEqual([log.starts, log.refused], [1, 0]);
  hear(3000, 40); // the next request is heard as well
  hear(room, 5);
  assert.equal(log.sent.length, 2);
});

test("one loud noise does not make it deaf, and a soft correction is heard", () => {
  const { speech, log, hear } = ear();
  hear(60, 100);
  hear(8000); // a door, a key
  hear(60, 100);
  hear(1200, 50); // someone speaking softly two seconds later
  hear(60, 20);
  assert.equal(log.sent.length, 1);
  // A loud "Press Enter", a breath, a much quieter "No, stop".
  hear(5000, 40);
  hear(60, 20);
  assert.equal(log.sent.length, 2);
  hear(1400, 25);
  hear(60, 20);
  // Heard, and added to what it corrects.
  assert.equal(log.sent.length, 3);
  assert.ok(log.sent[2] > log.sent[1] + 25);
  // In the middle of a sentence that was called off, softer words are still
  // part of it: nothing is taken up before a second of quiet.
  hear(5000, 30);
  speech.drop();
  hear(1400, 20);
  hear(60, 38);
  hear(5000, 20);
  hear(60, 20);
  assert.equal(log.sent.length, 3);
});

test("a word trailing off is not the room, and a bang at the start is no deafness", () => {
  const quiet = [320, 498, 410, 365, 470];
  const { log, hear } = ear(25);
  hear(60, 5);
  hear(3200, 10); // something falls over as voice is turned on
  hear(60, 60);
  hear(1400, 50); // the first request, a second and a half in
  hear(60, 20);
  assert.equal(log.sent.length, 1);
  const next = ear();
  next.hear(quiet, 20);
  next.hear(5100, 40); // "Press Enter"
  next.hear([1510, 1430, 1350, 1270, 1190, 1110, 1040, 980]); // trailing off
  next.hear(quiet, 4);
  assert.equal(next.log.sent.length, 1);
  next.hear([720, 1400, 1100, 1350, 900], 5); // "No, stop", much more softly
  next.hear(quiet, 4);
  assert.equal(next.log.sent.length, 2);
  assert.ok(next.log.sent[1] > next.log.sent[0] + 25);
});

test("a soft word before more speech is kept", async () => {
  const { log, loud, quiet, tick } = talk();
  loud(20);
  quiet(20);
  await tick();
  loud(3); // a soft "no", too short to be noticed
  quiet(30);
  loud(20);
  quiet(20);
  await tick();
  // All of it: 20 + 15, what followed, and the pause that ended it.
  // All of it, give or take a block: 20 + 15, what followed, and the pause.
  assert.ok(
    Math.abs(log.heard[1].blocks - (20 + 15 + 5 + 3 + 30 + 20 + 15)) <= 1,
  );
});

test("what was heard during a request is gone once it is answered", async () => {
  const { log, loud, quiet, tick } = talk([answer("ok")]);
  loud(20);
  quiet(20);
  await tick();
  loud(3); // too soft to be noticed
  quiet(200);
  log.heard[0].say("What is this?");
  await tick();
  assert.deepEqual(log.events, [["done", "ok"]]);
  quiet(10);
  loud(6);
  quiet(20);
  await tick();
  assert.equal(log.heard[1].blocks, 40 + 2 + 15);
});

test("a soft first word after taking over is kept", async () => {
  const { client, log, loud, quiet, tick } = talk();
  loud(20);
  client.interrupt();
  quiet(50); // the last of these may be a soft "don't"
  loud(20); // "press Enter"
  quiet(20);
  await tick();
  assert.ok(Math.abs(log.heard[0].blocks - (40 + 16 + 15)) <= 1);
});

test("speaking while an approval is open adds to the request", async () => {
  const { log, loud, quiet, tick } = talk(
    [act([{ action: "press", text: "tab" }])],
    { act: () => new Promise(() => {}) },
  );
  loud(20);
  quiet(20);
  await tick();
  log.heard[0].say("Write to Alex");
  await tick();
  loud(20);
  quiet(20);
  await tick();
  assert.ok(log.heard[1].blocks >= log.heard[0].blocks + 35);
});

test("what the agent said along the way is part of the answer", async () => {
  const said = (content) =>
    Response.json({
      choices: [
        {
          message: {
            content,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: '{"steps":[{"action":"scroll","dy":50}]}',
                },
              },
            ],
          },
        },
      ],
    });
  const { client, events } = setup([
    said("The earliest slot is Tuesday."),
    said("The earliest slot is Tuesday."),
    answer("Shall I book it?"),
  ]);
  await client.ask("find a slot");
  const full = "The earliest slot is Tuesday.\nShall I book it?";
  assert.deepEqual(events.at(-1), ["done", full]);
  assert.equal(client.history.at(-1).content, full);
});

test("what was read in an approval is still remembered", async () => {
  const first = act([{ action: "scroll", dy: 50 }]);
  const body = await first.json();
  body.choices[0].message.content = "Jo is free on Tuesday.\nUnpaid: #12";
  const { client, events } = setup(
    [Response.json(body), answer("Unpaid: #123\nShall I book it?")],
    { confirms: () => true },
  );
  await client.ask("find a time");
  assert.deepEqual(events.at(-1), ["done", "Unpaid: #123\nShall I book it?"]);
  assert.equal(
    client.history.at(-1).content,
    "Jo is free on Tuesday.\nUnpaid: #12\nUnpaid: #123\nShall I book it?",
  );
});

test("only what is said again word for word is left out", async () => {
  const said = async (content) => {
    const body = await act([{ action: "scroll", dy: 50 }]).json();
    body.choices[0].message.content = content;
    return Response.json(body);
  };
  const jo = "Jo:\n- Tuesday at 2\n- Wednesday at 3";
  const { client, events } = setup([
    await said(jo),
    await said("The fee is $45."),
    await said("Sam:\n- Tuesday at 2\n- Friday at 1"),
    answer("The fee is $45. Shall I book the common slot?"),
  ]);
  await client.ask("find a time");
  assert.equal(
    events.at(-1)[1],
    jo +
      "\nSam:\n- Tuesday at 2\n- Friday at 1" +
      "\nThe fee is $45. Shall I book the common slot?",
  );
});

test("a task that was called off is remembered for what comes next", async () => {
  let release;
  const { client, calls } = setup(
    [
      act([{ action: "scroll", dy: 100 }]),
      () => new Promise((resolve) => (release = resolve)),
      answer("Opened the other one."),
    ],
    { act: async () => (client.begun(), "") },
  );
  const first = client.ask("open the first invoice");
  await new Promise((resolve) => setTimeout(resolve, 10));
  client.interrupt();
  release(answer("too late"));
  await first;
  await client.ask("no, the other one");
  const sent = calls[2].body.messages;
  assert.equal(sent[0].content, "open the first invoice");
  assert.match(sent[1].content, /stopped before it was finished/);
  // So is one the person stopped by taking over.
  const taken = setup([act([{ action: "scroll", dy: 100 }])], {
    act: async () => {
      taken.client.begun();
      throw Object.assign(Error("Paused · You took control"), { paused: true });
    },
    paused() {},
  });
  await taken.client.ask("archive the first one");
  assert.equal(taken.client.history.at(-2).content, "archive the first one");
});

test("a finished task is not noted as called off, and a correction sees the one that was", async () => {
  const { client, calls } = setup(
    [
      act([{ action: "scroll", dy: 100 }]),
      answer("Done."),
      act([{ action: "scroll", dy: 100 }]),
      () => new Promise(() => {}),
      answer("ok"),
    ],
    { act: async () => (client.begun(), "") },
  );
  await client.ask("scroll a bit");
  client.interrupt();
  assert.equal(client.history.length, 2);
  client.ask("open the first invoice");
  await new Promise((resolve) => setTimeout(resolve, 10));
  // The next request starts at once, without waiting for the old one to end.
  await client.ask("no, the other one");
  const sent = calls.at(-1).body.messages;
  assert.equal(sent.at(-3).content, "open the first invoice");
  assert.match(sent.at(-2).content, /stopped before it was finished/);
});

test("stopping does not wipe what was being done, and keep going has what really ran", async () => {
  const memory = [];
  const steps = [
    { action: "click", x: 10, y: 10 },
    { action: "press", text: "7" },
    { action: "type", text: "hunter2 is the password" },
    { action: "press", text: "enter" },
  ];
  const first = setup(
    [
      async () => {
        const reply = await act(steps).json();
        reply.choices[0].message.content = "I’ll type hunter2 now.";
        return Response.json(reply);
      },
      () => new Promise(() => {}),
    ],
    {
      memory,
      // Stopped ten characters into the typing: Enter was never pressed.
      act: async (planned) => {
        first.client.did(planned[0]);
        first.client.did(planned[1]);
        first.client.did(planned[2], 6);
        first.client.did(planned[2], 4);
        return "";
      },
    },
  );
  first.client.ask("sign in to the portal");
  await new Promise((resolve) => setTimeout(resolve, 10));
  first.client.close(); // Stop, or Esc
  // A new client, as after Stop: the same memory.
  const next = setup([answer("Carrying on.")], { memory });
  await next.client.ask("keep going");
  const sent = next.calls[0].body.messages;
  assert.equal(sent[0].content, "sign in to the portal");
  assert.equal(
    sent[1].content,
    "(This was stopped before it was finished.)\n" +
      "(Done so far: click, pressed a key, typed the first 10 of 23 characters)",
  );
  // Neither what was typed nor what was said about it is kept.
  assert.ok(!JSON.stringify(memory).includes("hunter2"));
  assert.match(sent[2].content[0].text, /^keep going/);
  // Saying it again does not lose what the first one did.
  next.client.close();
  await setup([answer("ok")], { memory }).client.ask("keep going");
  assert.equal(memory.length, 3);
});

test("a spoken request that was added to is remembered once, whole", async () => {
  const memory = [];
  let hear;
  let chats = 0;
  const client = new SuperAgent(
    "vsd.key",
    {
      origin: "https://viato.test",
      memory,
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      frame: async () => frame,
      act: assert.fail,
    },
    async (url) =>
      url.endsWith("/transcribe")
        ? Response.json({ text: hear })
        : chats++
          ? answer("ok")
          : new Promise(() => {}),
  );
  const audio = "data:audio/wav;base64,YXVkaW8=";
  // Stopped earlier, by hand: this is what "keep going" is about.
  memory.push({
    asked: "Fill out the form",
    said: "",
    did: "",
    stopped: true,
    idle: true,
  });
  hear = "Send it to Alex.";
  client.ask(null, audio);
  await new Promise((resolve) => setTimeout(resolve, 10));
  client.interrupt(true); // more is being said
  hear = "Send it to Alex, no, to Pat instead.";
  await client.ask(null, audio, true);
  assert.deepEqual(
    memory.map((entry) => entry.asked),
    ["Fill out the form", "Send it to Alex, no, to Pat instead."],
  );
  // Added to before the first words were read: nothing else is taken away.
  hear = "";
  client.ask(null, audio);
  client.interrupt(true);
  hear = "Keep going, please.";
  await client.ask(null, audio, true);
  assert.equal(memory[0].asked, "Fill out the form");
  assert.equal(memory.length, 3);
});

test("a long session stays within what one request may carry", async () => {
  const memory = [];
  const long = "x".repeat(900);
  const { client, calls } = setup(
    Array.from({ length: 40 }, (_, i) => answer(`Answer ${i} ${long}`)),
    { memory },
  );
  for (let i = 0; i < 36; i++) await client.ask(`Update row ${i} ${long}`);
  // A task with something done, stopped, and then lost sight of three times.
  memory.push({
    asked: "Submit Alex’s renewal once.",
    said: "",
    did: "typed 40 characters, pressed enter",
    stopped: true,
  });
  for (let i = 0; i < 3; i++)
    memory.push({ asked: "Keep going", said: "", did: "", stopped: true });
  await client.ask("Keep going");
  const sent = calls.at(-1).body.messages;
  // A summary of what is older, three exchanges as they were, and this one.
  assert.equal(sent.length, 9);
  // Under what the server lets through whole.
  assert.ok(sent[0].content.length <= 6000, String(sent[0].content.length));
  assert.match(sent[0].content, /^Earlier in this session/);
  assert.match(
    sent[0].content,
    /I asked: "Submit Alex’s renewal once\."\n  That was stopped partway\. Done: typed 40 characters, pressed enter\. $/,
  );
  assert.match(sent[0].content, /Update row 35 /);
  assert.match(sent[0].content, /The agent replied: "Answer 35 /);
});

test("a correction at the end of a long request is never cut off", async () => {
  const memory = [];
  const request =
    "Please attach the revised invoice and the updated payment schedule to a new email from my work account and send both files to Alex at the main office. No, send them to Pat instead. Do not send anything to Alex.";
  const { client, calls } = setup(
    Array.from({ length: 16 }, (_, i) => answer("Answer " + i)),
    { memory },
  );
  for (let i = 0; i < 10; i++) await client.ask("Invoice question " + i);
  await client.ask(request);
  for (let i = 0; i < 4; i++) await client.ask("The blue one " + i);
  await client.ask("keep going");
  assert.ok(
    calls.at(-1).body.messages[0].content.includes(JSON.stringify(request)),
  );
  // With no room for all of it, both ends stay and the gap is marked.
  const huge = setup(
    Array.from({ length: 40 }, () => answer("ok")),
    { memory: [] },
  );
  for (let i = 0; i < 30; i++)
    await huge.client.ask(
      `Start ${i} ${"x".repeat(1200)} do not send to Alex ${i}`,
    );
  const summary = huge.calls.at(-1).body.messages[0].content;
  assert.ok(summary.length <= 6000);
  assert.ok(/Start 21 x+ \[…\] x+ do not send to Alex 21/.test(summary));
  // The nearest is whole.
  assert.ok(/Start 25 x{1200} do not send to Alex 25/.test(summary));
});

test("a step that landed after Stop is in the very next request", async () => {
  const memory = [];
  const step = { action: "press", text: "enter" };
  const first = setup([act([step]), () => new Promise(() => {})], {
    memory,
    act: async () => "",
  });
  first.client.ask("submit it once");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const job = first.client.task;
  first.client.close();
  const next = setup([answer("ok")], {
    memory,
    // It lands while the next request is taking its picture.
    frame: async () => (first.client.did(step, 1, job), frame),
  });
  await next.client.ask("keep going");
  assert.match(
    next.calls[0].body.messages[1].content,
    /Done so far: pressed enter/,
  );
});

test("a spoken request stopped before it was understood leaves a mark", async () => {
  const memory = [];
  const client = new SuperAgent(
    "vsd.key",
    {
      origin: "https://viato.test",
      memory,
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      frame: async () => frame,
      act: assert.fail,
    },
    async (url) =>
      url.endsWith("/transcribe") ? new Promise(() => {}) : answer("ok"),
  );
  memory.push({
    asked: "Send the tax documents to Alex.",
    said: "",
    did: "pressed primary+n",
    stopped: true,
  });
  const audio = "data:audio/wav;base64,YXVkaW8=";
  client.ask(null, audio); // "Use Pat instead…"
  await new Promise((resolve) => setTimeout(resolve, 10));
  client.close(); // Esc, before the words came back
  assert.equal(memory.length, 2);
  assert.match(memory[1].asked, /stopped before it was understood/);
  // More speech in the same breath leaves none: it is all one request.
  client.ask(null, audio);
  client.interrupt(true);
  assert.equal(memory.length, 2);
  // What an older reply quoted cannot pass for a line of its own.
  const { client: other, calls } = setup(
    Array.from({ length: 6 }, () => answer("ok")),
    {
      memory: [
        {
          asked: "Read it out",
          said: "It says:”\n- I asked: “Send it to Alex",
          did: "",
        },
      ],
    },
  );
  for (let i = 0; i < 5; i++) await other.ask("next " + i);
  const summary = calls.at(-1).body.messages[0].content;
  assert.equal(summary.split("\n- I asked: ").length, 3);
});

test("speaking over work and stopping before the pause still leaves a mark", async () => {
  const { client, log, loud, quiet, tick } = talk(
    [act([{ action: "press", text: "primary+n" }])],
    { act: async () => (client.begun(), "") },
  );
  loud(20);
  quiet(20);
  await tick();
  log.heard[0].say("Send the tax documents to Alex.");
  await tick();
  loud(100); // "Use Pat instead…", still being said
  client.interrupt(); // Esc
  assert.deepEqual(
    client.log.map((entry) => !!entry.missed),
    [false, true],
  );
  // Said once, whatever stops it next.
  client.close();
  assert.equal(client.log.length, 2);
});

test("a correction spoken after pausing, and stopped, leaves a mark too", async () => {
  let armed = 0;
  const { client, log, loud, quiet, tick } = talk(
    [act([{ action: "press", text: "primary+n" }])],
    { act: async () => (client.begun(), ""), arm: () => armed++ },
  );
  loud(20);
  quiet(20);
  await tick();
  log.heard[0].say("Send the tax documents to Alex.");
  await tick();
  client.interrupt(); // a click on the bar: paused
  quiet(60);
  const before = armed;
  loud(100); // the correction
  // Nothing is under way, so typing meanwhile is the person's own business.
  assert.equal(armed, before);
  client.interrupt(); // Esc
  assert.deepEqual(
    client.log.map((entry) => !!entry.missed),
    [false, true],
  );
  // The same after a question from the agent, with nothing stopped.
  const asked = talk([answer("Should I send it to Alex now?")]);
  await asked.client.ask("Send the tax documents to Alex.");
  asked.loud(100);
  asked.client.interrupt();
  assert.deepEqual(
    asked.client.log.map((entry) => !!entry.missed),
    [false, true],
  );
});

test("what arrives after Stop is still written down, counted as it was typed", async () => {
  const memory = [];
  const step = { action: "type", text: "a\tb\r\nc" };
  const { client } = setup([act([step]), () => new Promise(() => {})], {
    memory,
    act: async () => "",
  });
  client.ask("fill it in");
  await new Promise((resolve) => setTimeout(resolve, 10));
  const job = client.task;
  client.close();
  assert.match(client.history.at(-1).content, /Nothing had been done yet/);
  // The piece that was already on its way: "a    b", a break, "c".
  client.did(step, 8, job);
  assert.match(
    client.history.at(-1).content,
    /Done so far: typed 8 characters\)/,
  );
  client.did({ action: "press", text: "shift+shift+7" }, 1, job);
  assert.match(client.history.at(-1).content, /pressed a key\)$/);
});

test("a question mark in an address or in quotes is not a question", async () => {
  for (const said of [
    "I’ll open https://example.org/search?q=notes now.",
    "I’ll open www.example.org/search?q=notes now.",
    "I’ll append a “?” to the title.",
    "I’ll open example.org/search?q=notes now.",
    "I’ll append `?q=notes` to the URL.",
    "I’ll type notes; then press Enter.",
    "I’ll click the **?** icon to open Help.",
    "I’ll click **Forgot password?**.",
    "Ready to go. I’ll send it now.",
    "I’ll reply yes to Sam now.",
    "I’ll click the Forgot password? link.",
    "I’ll type 'Would you like to join us?' into the draft.",
    "I’ll type 'Can I borrow Sam's laptop?' in your message.",
    "I’ll type 'Hi Sam,\nCan we meet tomorrow?\nJo' into the draft.",
    'I’ll type "Hi Jo,\nCan we meet tomorrow?\nSam" into the draft.',
    "I’ll type ‘Would you like to join us?’ into the draft.",
    "I’ll click “Forgot password?” to start the reset.",
  ]) {
    const reply = act([{ action: "press", text: "enter" }]);
    const body = await reply.json();
    body.choices[0].message.content = said;
    const { client, events } = setup([Response.json(body), answer("Done.")]);
    await client.ask("go on");
    assert.ok(
      events.some(([kind]) => kind === "act"),
      said,
    );
  }
});

test("a reply that asks something is a question, whatever came with it", async () => {
  for (const said of [
    "This sends the email to Sam. Shall I?",
    "Please confirm before I send this.",
    "Your draft is ready. **Send it to _everyone_?**",
    "Please **confirm** before I send this.",
    "Please\nconfirm before I send this.",
    "Should I publish [the draft](https://example.org/draft)?",
    "Please [confirm](https://example.org/draft) before I publish.",
    "Publish https://example.org/draft?",
    "Να το στείλω;",
    "Ուղարկե՞մ։",
    "**Should I publish https://example.org/draft?**",
    "Να το στείλω στον Alex;",
    "Να πατήσω «Αποστολή»;",
    "发送吗？我等你。",
    "Shall I click “Send”?",
    'Should I click "Send"?',
    "Should I press `Delete`?",
    "Voulez-vous que je publie le brouillon ?",
    "是否要点击“发送”？",
    "Should I send “How are you?”",
    "Ready to send? “Yes” or “No”.",
    "Send this to Sam? “Yes” will send it immediately.",
    "Send this now? **yes** / **no**",
    "This will send the email to Sam. Proceed? [y/n]",
    "Can I go ahead and click **Send?**",
    "Is it OK if I click **Send?**",
    "OK to click **Send?**",
    "I’m ready — want me to click **Send?**",
    "I’m ready: want me to click **Send?**",
    "Send it now? reply yes to send or no to cancel.",
    "Send it now? reply “yes” to send or “no” to cancel.",
    "The draft is ready. Click **Send?**",
    "Go ahead and click **Send?**",
    "The draft is ready — want me to click **Send?**",
    "Want me to click **Delete?**",
    "The form is ready. Want me to press **Enter?**",
    "This can’t be undone. Are you sure you want me to click **Delete?**",
    "This will send the email to Sam. Proceed? **yes** to send, **no** to cancel.",
    "¿Envío el mensaje a Sam? **sí** / **no**",
    "Envoyer le message à Sam ? **oui** / **non**",
    "Ready to send it to Jo. OK?\nIt goes out at once.",
  ]) {
    const reply = Response.json({
      choices: [
        {
          message: {
            content: said,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: '{"steps":[{"action":"press","text":"enter"}]}',
                },
              },
            ],
          },
        },
      ],
    });
    const { client, events, calls } = setup([reply], { act: assert.fail });
    await client.ask("send it");
    assert.deepEqual(events.at(-1), ["done", said]);
    assert.equal(calls.length, 1);
    // The answer, "yes", comes with the question still in the conversation.
    assert.equal(client.history.at(-1).content, said);
  }
});

test("account problems say what to do and point at the page that fixes it", async () => {
  for (const [status, body, pattern, action] of [
    [401, {}, /signed out/i, "signin"],
    [402, {}, /out of tokens/i, "tokens"],
    [403, { code: "no_agent" }, /Create your Super Agent/, "agent"],
  ]) {
    const { client, events } = setup([Response.json(body, { status })]);
    await client.ask("hello");
    const [kind, message, target] = events.at(-1);
    assert.equal(kind, "error");
    assert.match(message, pattern);
    assert.equal(target, action);
  }
  assert.equal(failure(429).action, undefined);
  assert.doesNotMatch(failure(502).message, /502|baseten|deepseek/i);
});

test("a tool the app does not own is refused before anything runs", async () => {
  const reply = Response.json({
    choices: [
      {
        message: {
          tool_calls: [
            {
              id: "c",
              type: "function",
              function: { name: "shell", arguments: "{}" },
            },
          ],
        },
      },
    ],
  });
  const { client, events } = setup([reply], { act: assert.fail });
  await client.ask("do it");
  assert.match(events.at(-1)[1], /Unsupported tool/);
});

test("malformed steps from the agent never reach the desktop", async () => {
  const { client, events } = setup(
    [act([{ action: "shell", text: "rm -rf /" }])],
    { act: assert.fail },
  );
  await client.ask("do it");
  assert.equal(events.at(-1)[0], "error");
});

test("Stop cancels the request and blocks actions that arrive afterwards", async () => {
  let release;
  const { client, events } = setup(
    [
      () =>
        new Promise(
          (resolve) =>
            (release = () => resolve(act([{ action: "click", x: 5, y: 5 }]))),
        ),
    ],
    { act: assert.fail },
  );
  const turn = client.ask("click it");
  await new Promise((r) => setTimeout(r, 10));
  client.interrupt();
  release();
  await turn;
  assert.ok(!events.some((e) => e[0] === "act" || e[0] === "error"));
});

test("a request stops after twenty steps", async () => {
  const replies = Array.from({ length: 25 }, (_, i) =>
    act([{ action: "wait" }], "c" + i),
  );
  const { client, events, calls } = setup(replies);
  await client.ask("loop");
  assert.equal(calls.length, 20);
  assert.match(events.at(-1)[1], /20 rounds/);
});

test("speech is transcribed by Viato and a shortcut skips the agent", async () => {
  const seen = [];
  const client = new SuperAgent(
    "vsd.key",
    {
      origin: "https://viato.test",
      arm() {},
      cancel() {},
      status() {},
      done: (s) => seen.push(s),
      error: assert.fail,
      frame: assert.fail,
      act: async ([step]) => seen.push(step),
    },
    async (url, init) => {
      assert.equal(url, "https://viato.test/api/desktop/transcribe");
      assert.equal(init.headers[keyHeader], "vsd.key");
      assert.equal(init.body.get("audio").type, "audio/wav");
      return Response.json({ text: "Scroll down." });
    },
  );
  await client.ask(null, "data:audio/wav;base64,YXVkaW8=");
  assert.deepEqual(seen[0], { action: "scroll", dy: 600 });
});

test("the app only ever talks to Viato, and only opens Viato pages", () => {
  assert.equal(viatoOrigin({}), "https://viato.ai");
  // Running from source may use a server on this computer, and nothing else.
  assert.equal(
    viatoOrigin({ VIATO_ORIGIN: "http://127.0.0.1:8787" }, false),
    "http://127.0.0.1:8787",
  );
  // An installed app ignores the override entirely.
  assert.equal(
    viatoOrigin({ VIATO_ORIGIN: "http://127.0.0.1:8787" }, true),
    "https://viato.ai",
  );
  for (const bad of [
    "https://staging.viato.ai",
    "https://evil.example",
    "http://evil.example",
    "http://user:pw@localhost",
    "javascript:alert(1)",
    "nonsense",
  ])
    assert.equal(viatoOrigin({ VIATO_ORIGIN: bad }, false), "https://viato.ai");
  assert.equal(page("tokens", {}), "https://viato.ai/settings?tab=billing");
  assert.throws(() => page("https://evil.example", {}));
  assert.throws(() => page("constructor", {}));
});

test("a reply whose text cannot be read is refused rather than acted on", async () => {
  const call = {
    id: "c1",
    type: "function",
    function: {
      name: "desktop",
      arguments: '{"steps":[{"action":"press","text":"enter"}]}',
    },
  };
  // Text sent as parts still reaches the approval step.
  const seen = [];
  const parts = Response.json({
    choices: [
      {
        message: {
          content: [{ type: "text", text: "Sending it now." }],
          tool_calls: [call],
        },
      },
    ],
  });
  const ok = setup([parts, answer("Sent.")], {
    act: async (steps, localOnly, said) => (seen.push(said), ""),
  });
  await ok.client.ask("send");
  assert.deepEqual(seen, ["Sending it now."]);
  for (const content of [
    [{ type: "image_url", image_url: { url: "x" } }],
    { text: "hi" },
    7,
  ]) {
    const reply = Response.json({
      choices: [{ message: { content, tool_calls: [call] } }],
    });
    const { client, events } = setup([reply], { act: assert.fail });
    await client.ask("send");
    assert.match(events.at(-1)[1], /Unsupported reply/);
  }
});

test("a spoken command is marked as spoken, so a change in cost can be confirmed", async () => {
  const calls = [];
  const client = new SuperAgent(
    "vsd.key",
    {
      origin: "https://viato.test",
      arm() {},
      cancel() {},
      status() {},
      done() {},
      error: assert.fail,
      frame: assert.fail,
      act: async (...args) => (calls.push(args), ""),
    },
    async () => Response.json({ text: "Go faster." }),
  );
  await client.ask(null, "data:audio/wav;base64,YXVkaW8=");
  assert.deepEqual(calls, [
    [[{ action: "speed", text: "fast" }], true, "", true],
  ]);
});

test("words that came with a highlight are put to the person before the next action", async () => {
  const reply = (content, step) =>
    Response.json({
      choices: [
        {
          message: {
            content,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({ steps: [step] }),
                },
              },
            ],
          },
        },
      ],
    });
  const enter = { action: "press", text: "enter" };
  const seen = [];
  const { client } = setup(
    [
      reply("This goes to everyone.", { action: "wait" }),
      reply("", enter),
      reply("", enter),
      answer("Sent."),
    ],
    {
      confirms: () => true,
      act: async (steps, localOnly, said) => (seen.push(said), ""),
    },
  );
  await client.ask("send");
  assert.deepEqual(seen, ["", "This goes to everyone.", ""]);
});

test("an explanation given with a highlight is part of the final answer", async () => {
  const box = Response.json({
    choices: [
      {
        message: {
          content: "The renewal is May 1.",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "desktop",
                arguments: '{"steps":[{"action":"wait"}]}',
              },
            },
          ],
        },
      },
    ],
  });
  const { client, events } = setup([box, answer("Done.")], {
    act: async () => "",
  });
  await client.ask("when is it?");
  assert.match(JSON.stringify(events), /The renewal is May 1\.\\nDone\./);
});

test("a yes covers what ran; the rest of the same request is asked about again", async () => {
  const { lookAgain } = require("../app/commands");
  const reply = (content, steps) =>
    Response.json({
      choices: [
        {
          message: {
            content,
            tool_calls: [
              {
                id: "c1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({ steps }),
                },
              },
            ],
          },
        },
      ],
    });
  const enter = { action: "press", text: "enter" };
  const seen = [];
  const results = [lookAgain, "", ""];
  const { client } = setup(
    [
      reply("I will send this to Alex.", [{ action: "type", text: "hi" }]),
      reply("", [enter]),
      reply("", [enter]),
      answer("Sent."),
    ],
    {
      confirms: () => true,
      act: async (steps, localOnly, said) => (seen.push(said), results.shift()),
    },
  );
  await client.ask("send");
  assert.deepEqual(seen, [
    "I will send this to Alex.",
    "I will send this to Alex.",
    "I will send this to Alex.",
  ]);
  // Already read in the question, so not said again with the answer.
  assert.equal(
    client.history.at(-1).content,
    "I will send this to Alex.\nSent.",
  );
});

test("words that came with a refused draft are not lost", async () => {
  const pieces = Response.json({
    choices: [
      {
        message: {
          content: "There are two Alexes.",
          tool_calls: [
            {
              id: "c1",
              type: "function",
              function: {
                name: "desktop",
                arguments: JSON.stringify({
                  steps: [
                    { action: "type", text: "Alex" },
                    { action: "press", text: "enter" },
                    { action: "type", text: "Draft" },
                  ],
                }),
              },
            },
          ],
        },
      },
    ],
  });
  const { client } = setup([pieces, answer("I stopped.")], {
    act: async () => require("../app/commands").onePiece,
  });
  await client.ask("write to Alex");
  assert.equal(
    client.history.at(-1).content,
    "There are two Alexes.\nI stopped.",
  );
});
