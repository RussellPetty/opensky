const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { SuperAgent, failure, keyHeader } = require("../app/super-agent");
const {
  fromPixels,
  jpegSize,
  pixelTool,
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
  assert.match(first.messages[0].content, /pixels of the latest screenshot/);
  assert.match(
    first.messages.at(-1).content[0].text,
    /Screenshot: 1440 by 900 pixels\./,
  );
  assert.equal(first.tools[0].function.name, "desktop");
  assert.equal(
    first.tools[0].function.parameters.properties.steps.items.properties.x
      .maximum,
    undefined,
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

test("pixel positions scale to the app's own range and stay inside the screen", () => {
  const size = { width: 1440, height: 900 };
  assert.deepEqual(
    fromPixels([{ action: "box", x: 720, y: 450, w: 144, h: 90 }], size),
    [{ action: "box", x: 500, y: 500, w: 100, h: 100 }],
  );
  assert.equal(
    fromPixels([{ action: "click", x: 99999, y: -5 }], size)[0].x,
    1000,
  );
  assert.equal(
    fromPixels([{ action: "click", x: 99999, y: -5 }], size)[0].y,
    0,
  );
  assert.deepEqual(fromPixels([{ action: "type", text: "hi" }], size), [
    { action: "type", text: "hi" },
  ]);
  validate(fromPixels([{ action: "click", x: 1439, y: 899 }], size));
  assert.equal(pixelTool.name, "desktop");
  assert.deepEqual(jpegSize(frame), size);
  assert.equal(jpegSize("data:image/png;base64,AAAA"), null);
  assert.equal(jpegSize("data:image/jpeg;base64,AAAA"), null);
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
  assert.match(events.at(-1)[1], /20 steps/);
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
  assert.equal(
    viatoOrigin({ VIATO_ORIGIN: "http://127.0.0.1:8787" }),
    "http://127.0.0.1:8787",
  );
  assert.equal(
    viatoOrigin({ VIATO_ORIGIN: "https://staging.viato.ai/x" }),
    "https://staging.viato.ai",
  );
  for (const bad of [
    "http://evil.example",
    "https://user:pw@viato.ai",
    "javascript:alert(1)",
    "nonsense",
  ])
    assert.equal(viatoOrigin({ VIATO_ORIGIN: bad }), "https://viato.ai");
  assert.equal(page("tokens", {}), "https://viato.ai/settings?tab=billing");
  assert.throws(() => page("https://evil.example", {}));
  assert.throws(() => page("constructor", {}));
});
