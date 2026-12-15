const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  Pairing,
  profile,
  me,
  revoke,
  storeKey,
  readKey,
  keyPattern,
} = require("../app/account");
const { mock } = require("../scripts/mock-viato");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from("enc:" + s),
  decryptString: (b) => b.toString().replace(/^enc:/, ""),
};
const here = "https://viato.test";
const key =
  "vsd." +
  Buffer.from("user_1").toString("base64url") +
  "." +
  "a".repeat(16) +
  "." +
  "b".repeat(64);

test("signing in opens Viato in the browser and trades the code for a device key", async () => {
  const server = mock();
  const origin = await server.listen();
  let opened;
  const pairing = new Pairing({
    origin,
    open: async (url) => {
      opened = new URL(url);
      // The browser: Viato approves and redirects back to this computer.
      await fetch(url, { redirect: "follow" });
    },
  });
  try {
    const result = await pairing.start(5000);
    assert.match(result.key, keyPattern);
    assert.equal(result.profile.agent, "Ada");
    assert.equal(result.profile.tokens, 12480);
    assert.equal(opened.origin, origin);
    assert.equal(opened.pathname, "/desktop/connect");
    // Only the hash of the verifier ever leaves the app in the browser.
    assert.match(opened.searchParams.get("challenge"), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(opened.searchParams.get("verifier"), null);
    const sent = JSON.parse(
      server.state.requests.find((r) => r.path === "/api/desktop/token").body,
    );
    assert.equal(
      crypto.createHash("sha256").update(sent.verifier).digest("base64url"),
      opened.searchParams.get("challenge"),
    );
    assert.equal((await me(result.key, fetch, origin)).agent, "Ada");
    await revoke(result.key, fetch, origin);
    assert.equal(await me(result.key, fetch, origin), null);
  } finally {
    server.close();
  }
});

test("a callback with the wrong state is refused and sign-in keeps waiting", async () => {
  const server = mock();
  const origin = await server.listen();
  const pairing = new Pairing({
    origin,
    open: async (url) => {
      const port = new URL(url).searchParams.get("port");
      const forged = await fetch(
        `http://127.0.0.1:${port}/callback?code=${"x".repeat(30)}&state=${"y".repeat(22)}`,
      );
      assert.equal(forged.status, 400);
      assert.equal((await fetch(`http://127.0.0.1:${port}/other`)).status, 404);
    },
  });
  try {
    await assert.rejects(pairing.start(400), /timed out/);
  } finally {
    server.close();
  }
});

test("cancelling ends a pending sign-in", async () => {
  const pairing = new Pairing({
    origin: "http://127.0.0.1:9",
    open: async () => {},
  });
  const pending = pairing.start(5000);
  setTimeout(() => pairing.cancel(), 30);
  await assert.rejects(pending, /cancelled/);
});

test("a response that is not a Viato device key is never stored", async () => {
  const pairing = new Pairing({
    origin: "http://viato.test",
    request: async () => Response.json({ key: "sk-something-else" }),
    open: async (url) => {
      const u = new URL(url);
      await fetch(
        `http://127.0.0.1:${u.searchParams.get("port")}/callback?code=${"c".repeat(30)}&state=${u.searchParams.get("state")}`,
      );
    },
  });
  await assert.rejects(pairing.start(3000), /couldn’t finish/);
  assert.throws(() => storeKey({}, "sk-something-else", storage), /Unexpected/);
});

test("the key is kept encrypted together with the server that issued it", () => {
  const saved = storeKey(
    { slow: true, secretOrigin: "legacy" },
    key,
    storage,
    here,
  );
  assert.equal(saved.slow, true);
  assert.equal(saved.secretOrigin, undefined);
  assert.ok(!JSON.stringify(saved).includes("b".repeat(64)));
  assert.equal(readKey(saved, storage, here), key);
  // A key issued by one server is never read for, or sent to, another, and
  // editing the preferences file cannot change which server that is.
  assert.equal(readKey(saved, storage, "http://127.0.0.1:8787"), "");
  assert.equal(
    readKey(
      { ...saved, secretOrigin: "http://127.0.0.1:8787" },
      storage,
      "http://127.0.0.1:8787",
    ),
    "",
  );
  // A key saved without its server (an older format) counts as signed out.
  const legacy = {
    secret: storage.encryptString(key).toString("base64"),
    secretOrigin: here,
  };
  assert.equal(readKey(legacy, storage, here), "");
  assert.equal(readKey({}, storage, here), "");
  assert.equal(
    readKey(
      saved,
      {
        ...storage,
        decryptString: () => {
          throw Error("locked");
        },
      },
      here,
    ),
    "",
  );
  assert.throws(
    () =>
      storeKey(
        {},
        key,
        { ...storage, isEncryptionAvailable: () => false },
        here,
      ),
    /key store/,
  );
});

test("cancelling before the browser opens never opens it", async () => {
  let opened = 0;
  const pairing = new Pairing({
    origin: "http://127.0.0.1:9",
    open: async () => opened++,
  });
  const first = assert.rejects(pairing.start(2000), /cancelled/);
  pairing.cancel();
  await first;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(opened, 0);
});

test("a key issued after cancelling is handed back even over a real connection", async () => {
  const http = require("node:http");
  const seen = [];
  let answer;
  const server = http.createServer((req, res) => {
    seen.push(req.method + " " + req.url);
    if (req.url === "/api/desktop/token") {
      // The key exists as soon as the request arrives; the reply is slow.
      answer = () => res.end(JSON.stringify({ key }));
      return;
    }
    res.end("{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const pairing = new Pairing({
    origin,
    open: async (url) => {
      const u = new URL(url);
      await fetch(
        `http://127.0.0.1:${u.searchParams.get("port")}/callback?code=${"c".repeat(30)}&state=${u.searchParams.get("state")}`,
      );
    },
  });
  const failed = assert.rejects(pairing.start(3000), /cancelled/);
  while (!answer) await new Promise((r) => setTimeout(r, 5));
  pairing.cancel();
  answer();
  await failed;
  for (let i = 0; i < 100 && !seen.includes("DELETE /api/desktop/session"); i++)
    await new Promise((r) => setTimeout(r, 10));
  server.closeAllConnections();
  server.close();
  assert.ok(seen.includes("DELETE /api/desktop/session"));
});

test("cancelling during the code exchange signs nobody in and hands the key back", async () => {
  const revoked = [];
  let release;
  const pairing = new Pairing({
    origin: "http://viato.test",
    request: async (url, init) => {
      if (url.endsWith("/api/desktop/session")) {
        revoked.push(init.headers["X-Viato-Desktop-Key"]);
        return Response.json({ ok: true });
      }
      await new Promise((resolve) => (release = resolve));
      return Response.json({ key });
    },
    open: async (url) => {
      const u = new URL(url);
      await fetch(
        `http://127.0.0.1:${u.searchParams.get("port")}/callback?code=${"c".repeat(30)}&state=${u.searchParams.get("state")}`,
      );
    },
  });
  const failed = assert.rejects(pairing.start(3000), /cancelled/);
  while (!release) await new Promise((r) => setTimeout(r, 5));
  pairing.cancel();
  release();
  await failed;
  assert.deepEqual(revoked, [key]);
});

test("starting again does not take away the new attempt's cancel", async () => {
  const pairing = new Pairing({
    origin: "http://127.0.0.1:9",
    open: async () => {},
  });
  const first = assert.rejects(pairing.start(5000), /cancelled/);
  const second = pairing.start(5000);
  await first;
  const stopped = assert.rejects(second, /cancelled/);
  pairing.cancel();
  await stopped;
});

test("a malformed callback is answered with an error, not a crash", async () => {
  const pairing = new Pairing({
    origin: "http://viato.test",
    open: async (url) => {
      const port = new URL(url).searchParams.get("port");
      for (const state of ["é".repeat(22), "x".repeat(21), "%ff".repeat(22)])
        assert.equal(
          (
            await fetch(
              `http://127.0.0.1:${port}/callback?code=${"c".repeat(30)}&state=${state}`,
            )
          ).status,
          400,
        );
    },
  });
  await assert.rejects(pairing.start(500), /timed out/);
});

test("the browser page never claims sign-in finished, and sign-out reports whether Viato confirmed it", async () => {
  const pairing = new Pairing({
    origin: "http://viato.test",
    request: async () => Response.json({ key }),
    open: async (url) => {
      const u = new URL(url);
      const page = await (
        await fetch(
          `http://127.0.0.1:${u.searchParams.get("port")}/callback?code=${"c".repeat(30)}&state=${u.searchParams.get("state")}`,
        )
      ).text();
      assert.match(page, /Go back to Viato Desktop/);
      assert.doesNotMatch(page, /You’re connected/);
    },
  });
  await pairing.start(3000);
  assert.equal(
    await revoke(key, async () => Response.json({}, { status: 200 }), here),
    true,
  );
  assert.equal(
    await revoke(key, async () => Response.json({}, { status: 401 }), here),
    true,
  );
  assert.equal(
    await revoke(key, async () => Response.json({}, { status: 500 }), here),
    false,
  );
  assert.equal(
    await revoke(
      key,
      async () => {
        throw Error("offline");
      },
      here,
    ),
    false,
  );
});

test("only known profile fields are shown, whatever the server sends", () => {
  const p = profile({
    user: { name: "J".repeat(500), email: 5 },
    agent: { name: "", ready: false },
    balance: { tokens: "12.6", unlimited: "yes" },
    extra: "<script>",
  });
  assert.equal(p.name.length, 80);
  assert.equal(p.email, "");
  assert.equal(p.agent, "Super Agent");
  assert.equal(p.ready, false);
  // No agent in the reply means no agent.
  assert.equal(profile({ agent: { name: "Ada" } }).ready, false);
  assert.equal(profile({ agent: { name: "Ada", ready: true } }).ready, true);
  assert.equal(p.tokens, 13);
  assert.equal(p.unlimited, false);
  assert.equal(profile({}).tokens, null);
});
